// A small, sound prover for set membership and inclusion goals
//   x ∈ T,  x ∉ T,  A ⊆ B
// from a list of atomic premises (preconditions, invariant lines, …) and the
// declarations. It chains through equations (substitution of equals), inclusions,
// ∪ / ∩ / ∖, dom / ran of unions and set displays, and total functions (f : X → Y
// gives dom f = X). The result is the list of premises used, in reading order
// (e.g. `book? ∈ onLoan` [precondition], `onLoan = dom borrower` [invariant before]).
//
// Iterative deepening keeps derivations as short as possible; every rule is a valid
// law of set theory, so a found derivation is always correct.

import type { Derivation } from '../../spec/model';
import { numberSubset, type Term } from '../ast';
import { freeVars, mentionsFractions, printTerm } from '../print';
import { rewriteOnce, type LawEnv } from './rewrite';
import { isEmptySet, key, mk, pairParts, replaceSub, view } from './terms';

/** Where a premise comes from (used to word messages; not part of the output). */
export type PremiseSource = 'own' | 'inv' | 'decl' | 'xi' | 'frame' | 'law';

export interface Premise {
  text: string;
  reason: string;
  src: PremiseSource;
  /** For an inferred fact (a guarantee, a derived effect): how it was inferred. */
  derivation?: Derivation;
}

export interface Atom {
  term: Term;
  reason: string;
  src: PremiseSource;
  /**
   * What to cite when the atom is used, if not the atom itself: the ∀ invariant an
   * instance comes from, or nothing for a local assumption of a proof (∀ x ∈ S . …).
   */
  premises?: Premise[];
}

export interface ProverEnv {
  atoms: Atom[];
  /** Declared set of each variable in scope (decorated name → e.g. `BOOK ⇸ MEMBER`). */
  decls: ReadonlyMap<string, Term>;
  givenSets: ReadonlySet<string>;
  /** For the rewrite laws (e.g. which names are functions). */
  laws?: LawEnv;
  /** A work budget shared with the caller: each search step costs one unit; none left, no proof. */
  budget?: { left: number };
}

interface Pair {
  a: Term;
  b: Term;
  ka: string;
  kb: string;
  /** The premises to cite for it. */
  p: Premise[];
}

const MAX_DEPTH = 3;

export const premiseOf = (a: Atom): Premise => ({ text: printTerm(a.term), reason: a.reason, src: a.src });
export const declPremise = (name: string, declared: Term): Premise => ({
  text: `${name} : ${printTerm(declared)}`,
  reason: 'declaration',
  src: 'decl',
});

/** `dom f = X` for a total function f : X → Y. */
export const totalPremise = (f: string, X: Term): Premise => ({
  text: `dom ${f} = ${printTerm(X)}`,
  reason: `${f} is total (→)`,
  src: 'decl',
});

/** Remove repeated premises (same text and reason), keeping the first. */
export function dedupe(ps: Premise[]): Premise[] {
  const seen = new Set<string>();
  return ps.filter((p) => {
    const k = `${p.text}\u0000${p.reason}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

type Proof = Premise[] | null;

export class Prover {
  private eqs: Pair[] = [];
  private subs: Pair[] = [];
  private mems: Pair[] = []; // a = element, b = set
  private notmems: Pair[] = [];

  constructor(private env: ProverEnv) {
    for (const atom of env.atoms) {
      const v = view(atom.term);
      if (!v) continue;
      const p = atom.premises ?? [premiseOf(atom)];
      const pair = (a: Term, b: Term): Pair => ({ a, b, ka: key(a), kb: key(b), p });
      if (v.k === 'eq') this.eqs.push(pair(v.a, v.b));
      else if (v.k === 'sub') this.subs.push(pair(v.a, v.b));
      else if (v.k === 'mem') this.mems.push(pair(v.x, v.s));
      else this.notmems.push(pair(v.x, v.s));
    }
  }

  /** Premises showing x ∈ T, or null. */
  mem(x: Term, T: Term): Premise[] | null {
    return this.deepen((d) => this.m(x, key(x), T, d, new Set()));
  }

  /** Premises showing x ∉ T, or null. */
  notMem(x: Term, T: Term): Premise[] | null {
    return this.deepen((d) => this.n(x, key(x), T, d, new Set()));
  }

  /** Premises showing A ⊆ B, or null. */
  sub(A: Term, B: Term): Premise[] | null {
    return this.deepen((d) => this.s(A, B, d, new Set()));
  }

  private deepen(f: (d: number) => Proof): Premise[] | null {
    for (let d = 0; d <= MAX_DEPTH; d++) {
      const r = f(d);
      // facts first (in the order they are used), general laws last
      if (r) return dedupe([...r.filter((p) => p.src !== 'law'), ...r.filter((p) => p.src === 'law')]);
    }
    return null;
  }

  private decl(name: string): Term | undefined {
    return this.env.decls.get(name);
  }

  /** `x ∈ X` for a whole given set X: by the declaration of x, or by its type. */
  private typing(x: Term, X: Term): Premise {
    const dt = x.kind === 'name' ? this.decl(x.name) : undefined;
    const byDecl = x.kind === 'name' && dt && key(dt) === key(X);
    return { text: printTerm(mk.rel('∈', x, X)), reason: byDecl ? `declaration of ${printTerm(x)}` : 'by its type', src: 'decl' };
  }

  /**
   * Is T a whole given set (or ℝ), so that every well-typed element (of `x`) belongs to
   * it? ℤ counts too while no number can be a fraction: nothing in scope is declared
   * with ℚ or ℝ, and `x` has no `/` or decimal number.
   */
  private isCarrier(T: Term, x: Term): boolean {
    if (T.kind === 'name') return this.env.givenSets.has(T.name);
    if (T.kind !== 'builtinSet') return false;
    if (T.set === 'ℝ') return true;
    return T.set === 'ℤ' && !mentionsFractions(x) && !this.fractionsInScope();
  }

  private fractionsMemo: boolean | undefined;
  private fractionsInScope(): boolean {
    return (this.fractionsMemo ??= [...this.env.decls.values()].some(mentionsFractions));
  }

  /** One step with a rewrite law (dom (R ∪ S) = …), shown as a premise. */
  private lawStep(T: Term): [Term, Premise] | null {
    const r = rewriteOnce(T, this.env.laws);
    return r ? [r.term, { text: r.law.statement, reason: r.law.reason, src: 'law' }] : null;
  }

  /**
   * Rewrite T with an equation (either direction), for the next search level. Never
   * from a constant (with `count = 0`, every 0 would become `count`).
   */
  private *rewrites(T: Term): Generator<[Term, Premise[]]> {
    for (const e of this.eqs) {
      for (const [from, kFrom, to] of [
        [e.b, e.kb, e.a],
        [e.a, e.ka, e.b],
      ] as [Term, string, Term][]) {
        if (freeVars(from).size === 0) continue;
        const T2 = replaceSub(T, kFrom, to);
        if (T2) yield [T2, e.p];
      }
    }
  }

  // ── x ∈ T ────────────────────────────────────────────────────────────────────

  private m(x: Term, kx: string, T: Term, d: number, path: Set<string>): Proof {
    if (this.env.budget && this.env.budget.left-- <= 0) return null;
    const kT = key(T);
    const goal = `∈${kx}|${kT}`;
    if (path.has(goal)) return null;
    path = new Set(path).add(goal);

    for (const a of this.mems) if (a.ka === kx && a.kb === kT) return a.p;
    if (T.kind === 'setDisplay' && T.elems.some((e) => key(e) === kx)) return [];
    if (this.isCarrier(T, x)) return [this.typing(x, T)]; // true by typing
    if (x.kind === 'name') {
      const dt = this.decl(x.name);
      if (dt && key(dt) === kT) return [declPremise(x.name, dt)];
      // n : ℕ gives n ∈ ℤ (ℕ₁ ⊆ ℕ ⊆ ℤ ⊆ ℚ ⊆ ℝ)
      if (dt?.kind === 'builtinSet' && T.kind === 'builtinSet' && numberSubset(dt.set, T.set)) return [declPremise(x.name, dt)];
    }

    if (T.kind === 'binop') {
      if (T.op === '∪') return this.m(x, kx, T.left, d, path) ?? this.m(x, kx, T.right, d, path);
      if (T.op === '∩') {
        const l = this.m(x, kx, T.left, d, path);
        const r = l && this.m(x, kx, T.right, d, path);
        return l && r ? [...l, ...r] : null;
      }
      if (T.op === '∖') {
        const l = this.m(x, kx, T.left, d, path);
        const r = l && this.n(x, kx, T.right, d, path);
        return l && r ? [...l, ...r] : null;
      }
    }
    if (T.kind === 'unop' && (T.op === 'dom' || T.op === 'ran')) {
      const R = T.arg;
      const i = T.op === 'dom' ? 0 : 1;
      if (
        R.kind === 'setDisplay' &&
        R.elems.some((e) => {
          const p = pairParts(e);
          return !!p && key(p[i]) === kx;
        })
      ) {
        return [];
      }
      if (R.kind === 'binop' && R.op === '∪') {
        return this.m(x, kx, { ...T, arg: R.left }, d, path) ?? this.m(x, kx, { ...T, arg: R.right }, d, path);
      }
      if (T.op === 'dom' && R.kind === 'name') {
        // f : X → Y  gives  dom f = X
        const dt = this.decl(R.name);
        if (dt && dt.kind === 'binop' && dt.op === '→') {
          const rest = this.m(x, kx, dt.left, d, path);
          if (rest) return [totalPremise(R.name, dt.left), ...rest];
        }
      }
    }
    const law = this.lawStep(T);
    if (law) {
      const r = this.m(x, kx, law[0], d, path);
      if (r) return [...r, law[1]];
    }
    if (d <= 0) return null;
    for (const [T2, p] of this.rewrites(T)) {
      const r = this.m(x, kx, T2, d - 1, path);
      if (r) return [...r, ...p];
    }
    for (const s of this.subs) {
      if (s.kb !== kT) continue;
      const r = this.m(x, kx, s.a, d - 1, path);
      if (r) return [...r, ...s.p];
    }
    // the element by an equation (v = cleared(u), cleared(u) ∈ S)
    for (const [x2, p] of this.rewrites(x)) {
      const r = this.m(x2, key(x2), T, d - 1, path);
      if (r) return [...r, ...p];
    }
    return null;
  }

  // ── x ∉ T ────────────────────────────────────────────────────────────────────

  private n(x: Term, kx: string, T: Term, d: number, path: Set<string>): Proof {
    if (this.env.budget && this.env.budget.left-- <= 0) return null;
    const kT = key(T);
    const goal = `∉${kx}|${kT}`;
    if (path.has(goal)) return null;
    path = new Set(path).add(goal);

    for (const a of this.notmems) if (a.ka === kx && a.kb === kT) return a.p;
    if (isEmptySet(T)) return [];
    if (T.kind === 'binop') {
      if (T.op === '∪') {
        const l = this.n(x, kx, T.left, d, path);
        const r = l && this.n(x, kx, T.right, d, path);
        return l && r ? [...l, ...r] : null;
      }
      if (T.op === '∩') return this.n(x, kx, T.left, d, path) ?? this.n(x, kx, T.right, d, path);
      if (T.op === '∖') return this.n(x, kx, T.left, d, path) ?? this.m(x, kx, T.right, d, path);
    }
    if (T.kind === 'unop' && (T.op === 'dom' || T.op === 'ran')) {
      const R = T.arg;
      if (isEmptySet(R)) return [];
      if (R.kind === 'binop' && R.op === '∪') {
        const l = this.n(x, kx, { ...T, arg: R.left }, d, path);
        const r = l && this.n(x, kx, { ...T, arg: R.right }, d, path);
        return l && r ? [...l, ...r] : null;
      }
      // dom (R ∖ S) ⊆ dom R, dom (R ∩ S) ⊆ dom R and dom S (and so for ran)
      if (R.kind === 'binop' && (R.op === '∖' || R.op === '∩')) {
        const r = this.n(x, kx, { ...T, arg: R.left }, d, path) ?? (R.op === '∩' ? this.n(x, kx, { ...T, arg: R.right }, d, path) : null);
        if (r) return r;
      }
    }
    const law = this.lawStep(T);
    if (law) {
      const r = this.n(x, kx, law[0], d, path);
      if (r) return [...r, law[1]];
    }
    if (d <= 0) return null;
    for (const [T2, p] of this.rewrites(T)) {
      const r = this.n(x, kx, T2, d - 1, path);
      if (r) return [...r, ...p];
    }
    // T ⊆ S and x ∉ S
    for (const s of this.subs) {
      if (s.ka !== kT) continue;
      const r = this.n(x, kx, s.b, d - 1, path);
      if (r) return [...r, ...s.p];
    }
    // the element by an equation
    for (const [x2, p] of this.rewrites(x)) {
      const r = this.n(x2, key(x2), T, d - 1, path);
      if (r) return [...r, ...p];
    }
    // T ∩ U = ∅ and x ∈ U
    for (const e of this.eqs) {
      const [I, E] = isEmptySet(e.b) ? [e.a, e.b] : [e.b, e.a];
      if (!isEmptySet(E) || I.kind !== 'binop' || I.op !== '∩') continue;
      for (const [A, B] of [
        [I.left, I.right],
        [I.right, I.left],
      ]) {
        if (key(A) !== kT) continue;
        const r = this.m(x, kx, B, d - 1, path);
        if (r) return [...r, ...e.p];
      }
    }
    return null;
  }

  /** Premises showing a = b (the same term after rewriting with the equations), or null. */
  eq(a: Term, b: Term): Premise[] | null {
    const go = (t: Term, target: string, d: number, seen: Set<string>): Proof => {
      const kt = key(t);
      if (kt === target) return [];
      if (seen.has(kt) || d <= 0) return null;
      if (this.env.budget && this.env.budget.left-- <= 0) return null;
      seen = new Set(seen).add(kt);
      for (const [t2, p] of this.rewrites(t)) {
        const r = go(t2, target, d - 1, seen);
        if (r) return [...p, ...r];
      }
      return null;
    };
    const [ka, kb] = [key(a), key(b)];
    for (let d = 0; d <= MAX_DEPTH; d++) {
      const r = go(a, kb, d, new Set()) ?? go(b, ka, d, new Set());
      if (r) return dedupe(r);
    }
    return null;
  }

  // ── A ⊆ B ────────────────────────────────────────────────────────────────────

  private s(A: Term, B: Term, d: number, path: Set<string>): Proof {
    if (this.env.budget && this.env.budget.left-- <= 0) return null;
    const kA = key(A);
    const kB = key(B);
    if (kA === kB) return [];
    const goal = `⊆${kA}|${kB}`;
    if (path.has(goal)) return null;
    path = new Set(path).add(goal);

    if (isEmptySet(A)) return [];
    for (const s of this.subs) if (s.ka === kA && s.kb === kB) return s.p;
    for (const e of this.eqs) if ((e.ka === kA && e.kb === kB) || (e.ka === kB && e.kb === kA)) return e.p;
    const dp = this.declSub(A, kB);
    if (dp) return [dp];
    if (this.isCarrier(B, A)) return [{ text: `${printTerm(A)} ⊆ ${printTerm(B)}`, reason: 'by its type', src: 'decl' }];

    if (A.kind === 'binop') {
      if (A.op === '∪') {
        const l = this.s(A.left, B, d, path);
        const r = l && this.s(A.right, B, d, path);
        return l && r ? [...l, ...r] : null;
      }
      if (A.op === '∩') return this.s(A.left, B, d, path) ?? this.s(A.right, B, d, path);
      if (A.op === '∖') return this.s(A.left, B, d, path);
    }
    if (B.kind === 'binop') {
      if (B.op === '∪') return this.s(A, B.left, d, path) ?? this.s(A, B.right, d, path);
      if (B.op === '∩') {
        const l = this.s(A, B.left, d, path);
        const r = l && this.s(A, B.right, d, path);
        return l && r ? [...l, ...r] : null;
      }
    }
    if (A.kind === 'setDisplay') {
      const out: Premise[] = [];
      for (const e of A.elems) {
        const r = this.m(e, key(e), B, d, path);
        if (!r) return null;
        out.push(...r);
      }
      return out;
    }
    if (A.kind === 'unop' && (A.op === 'dom' || A.op === 'ran') && A.arg.kind === 'binop' && A.arg.op === '∪') {
      const l = this.s({ ...A, arg: A.arg.left }, B, d, path);
      const r = l && this.s({ ...A, arg: A.arg.right }, B, d, path);
      return l && r ? [...l, ...r] : null;
    }
    if (A.kind === 'unop' && (A.op === 'dom' || A.op === 'ran') && A.arg.kind === 'binop' && (A.arg.op === '∖' || A.arg.op === '∩')) {
      const R = A.arg;
      const r = this.s({ ...A, arg: R.left }, B, d, path) ?? (R.op === '∩' ? this.s({ ...A, arg: R.right }, B, d, path) : null);
      if (r) return r;
    }
    // A ⊆ X = dom f for a total function f : X → Y
    if (B.kind === 'unop' && B.op === 'dom' && B.arg.kind === 'name') {
      const dt = this.decl(B.arg.name);
      if (dt && dt.kind === 'binop' && dt.op === '→') {
        const r = this.s(A, dt.left, d, path);
        if (r) return [...r, totalPremise(B.arg.name, dt.left)];
      }
    }
    if (d <= 0) return null;
    for (const [A2, p] of this.rewrites(A)) {
      const r = this.s(A2, B, d - 1, path);
      if (r) return [...r, ...p];
    }
    for (const [B2, p] of this.rewrites(B)) {
      const r = this.s(A, B2, d - 1, path);
      if (r) return [...r, ...p];
    }
    // A ⊆ C ⊆ B
    for (const s of this.subs) {
      if (s.ka !== kA) continue;
      const r = this.s(s.b, B, d - 1, path);
      if (r) return [...s.p, ...r];
    }
    return null;
  }

  /** A ⊆ B directly from a declaration: S : ℙ B, dom f / ran f with f : B ⇸ Y / X ⇸ B. */
  declSub(A: Term, kB: string): Premise | null {
    if (A.kind === 'name') {
      const dt = this.decl(A.name);
      if (dt && dt.kind === 'unop' && dt.op === 'ℙ' && key(dt.arg) === kB) return declPremise(A.name, dt);
    }
    if (A.kind === 'unop' && (A.op === 'dom' || A.op === 'ran') && A.arg.kind === 'name') {
      const dt = this.decl(A.arg.name);
      if (dt && dt.kind === 'binop' && (dt.op === '↔' || dt.op === '⇸' || dt.op === '→')) {
        const side = A.op === 'dom' ? dt.left : dt.right;
        if (key(side) === kB) return declPremise(A.arg.name, dt);
      }
    }
    return null;
  }
}
