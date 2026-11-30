// Proofs of goals the atomic prover (prove.ts) cannot do on its own, typically goals
// translated into another encoding of the data (goals.ts):
//
//   (p? ↦ d?) ∉ { _x ∈ dom allergic; _y ∈ DRUG | _y ∈ allergic(_x) . _x ↦ _y }
//   dom { … } ⊆ patients,   { … } ∩ { … } = ∅,   landing′⁻¹ = landing⁻¹ ∪ {a? ↦ r?}
//
// The method is natural deduction, kept small:
//
//   * membership in a set comprehension is unfolded: (a ↦ b) ∈ { x ∈ X; y ∈ Y | P . x ↦ y }
//     iff a ∈ X ∧ b ∈ Y ∧ P[a, b]  (otherwise: ∃ x ∈ X; y ∈ Y | P . e = x ↦ y);
//   * ∀ goals, and statements about whole sets (A ⊆ B, A = B, A ∩ B = ∅, A = ∅), are shown
//     for an arbitrary element: fresh names, the element's membership assumed;
//   * known ∀ facts (the invariant) are used at the names in play once these are shown to
//     be in the bound set, and known implications once their assumption is shown;
//   * case splits: on a disjunction or a union among the assumptions, and on whether an
//     element is the point where an operation changes a function (f′ = f ∖ {a ↦ f(a)} ∪ {a ↦ e}).
//
// Each step is a law of logic or set theory, and an application f(x) is only used where
// it is defined (x ∈ dom f, or a fact of the spec applies f at x: a line with an undefined
// application never holds), so a proof found is always correct. The premises of a proof
// are the spec's lines that were used (an instance cites its ∀ fact); local assumptions
// are not premises. A work budget keeps it fast; running out just means "no proof".

import type { Term, VarDecl } from '../ast';
import { children, freeVars, mapTerm, substitute } from '../print';
import { Prover, dedupe, type Atom, type Premise } from './prove';
import type { LawEnv } from './rewrite';
import { conjuncts, isEmptySet, key, mk, pairParts, SPAN0 } from './terms';

export interface Fact {
  term: Term;
  premises: Premise[];
  /** For an instance of a ∀ fact: which one (to apply it once). */
  instance?: string;
}

export interface GoalEnv {
  /** What is known in the step (lines, invariant, frame, derived facts), with support. */
  facts: Fact[];
  /** Declared set of each variable in scope (decorated names). */
  decls: ReadonlyMap<string, Term>;
  givenSets: ReadonlySet<string>;
  laws: LawEnv;
}

type Proof = Premise[] | null;

/** Work budget of one goal, in proof steps. */
const BUDGET = 6000;
/** Nesting of case splits. */
const MAX_SPLITS = 3;
/** Names tried per bound variable when a known ∀ fact is used. */
const MAX_INSTANCES = 64;

const and = (ts: Term[]): Term =>
  ts.length === 0 ? { kind: 'bool', value: true, span: SPAN0 } : ts.reduce((a, b) => ({ kind: 'logic', op: '∧', left: a, right: b, span: SPAN0 }));
const or = (ts: Term[]): Term =>
  ts.length === 0 ? { kind: 'bool', value: false, span: SPAN0 } : ts.reduce((a, b) => ({ kind: 'logic', op: '∨', left: a, right: b, span: SPAN0 }));
const app = (fn: Term, arg: Term): Term => ({ kind: 'apply', fn, arg, span: SPAN0 });
const neg = (t: Term): Term => (t.kind === 'num' ? { ...t, value: -t.value } : t.kind === 'unop' && t.op === 'neg' ? t.arg : { kind: 'unop', op: 'neg', arg: t, span: SPAN0 });
const FALSE: Term = { kind: 'bool', value: false, span: SPAN0 };

/** The negation, pushed inwards where that is plain logic. */
export function negate(t: Term): Term {
  switch (t.kind) {
    case 'bool':
      return { ...t, value: !t.value };
    case 'not':
      return t.arg;
    case 'rel': {
      const flip: Partial<Record<string, string>> = { '=': '≠', '≠': '=', '∈': '∉', '∉': '∈', '<': '≥', '≥': '<', '>': '≤', '≤': '>' };
      const op = flip[t.op];
      return op ? { ...t, op: op as typeof t.op } : { kind: 'not', arg: t, span: SPAN0 };
    }
    case 'logic':
      if (t.op === '∧') return { ...t, op: '∨', left: negate(t.left), right: negate(t.right) };
      if (t.op === '∨') return { ...t, op: '∧', left: negate(t.left), right: negate(t.right) };
      if (t.op === '⇒') return { ...t, op: '∧', left: t.left, right: negate(t.right) };
      return { kind: 'not', arg: t, span: SPAN0 };
    case 'quant':
      return { ...t, q: t.q === '∀' ? '∃' : '∀', body: negate(t.body) };
    default:
      return { kind: 'not', arg: t, span: SPAN0 };
  }
}

interface Binder {
  name: string;
  dom: Term;
}
const bindersOf = (decls: VarDecl[]): Binder[] => decls.flatMap((d) => d.names.map((n) => ({ name: n.name, dom: d.type })));

/** A ∀ / ∃ term over binders. */
function quant(q: '∀' | '∃', bs: Binder[], body: Term, pred?: Term): Term {
  const decls: VarDecl[] = bs.map((b) => ({ kind: 'var', names: [{ name: b.name, base: b.name, decoration: '', span: SPAN0 }], type: b.dom, span: SPAN0, sep: '∈' }));
  return { kind: 'quant', q, decls, ...(pred ? { pred } : {}), body, span: SPAN0 };
}

/**
 * e ∈ { D | P . E } as a predicate: a ∧ of memberships and P when e matches the shape
 * of E (bound names, maplets / tuples of them, -x), else ∃ D | P . e = E.
 */
export function unfoldMember(e: Term, c: Extract<Term, { kind: 'setComp' }>): Term {
  const bs = bindersOf(c.decls);
  const pattern: Term = c.expr ?? (bs.length === 1 ? mk.name(bs[0].name) : { kind: 'tuple', elems: bs.map((b) => mk.name(b.name)), span: SPAN0 });
  const sub = new Map<string, Term>();
  const bound = new Set(bs.map((b) => b.name));
  const match = (p: Term, x: Term): boolean => {
    if (p.kind === 'name' && bound.has(p.name)) {
      if (sub.has(p.name)) return key(sub.get(p.name)!) === key(x);
      sub.set(p.name, x);
      return true;
    }
    if (p.kind === 'unop' && p.op === 'neg' && p.arg.kind === 'name' && bound.has(p.arg.name)) return match(p.arg, neg(x));
    const pp = pairParts(p);
    const xp = pairParts(x);
    if (pp && xp) return match(pp[0], xp[0]) && match(pp[1], xp[1]);
    if (p.kind === 'tuple' && x.kind === 'tuple' && p.elems.length === x.elems.length) return p.elems.every((q, i) => match(q, x.elems[i]));
    return false;
  };
  // the element's free names must not be captured by the binders
  const capture = [...freeVars(e)].some((n) => bound.has(n));
  if (!capture && match(pattern, e) && bs.every((b) => sub.has(b.name))) {
    // binder domains may mention earlier binders
    const parts = bs.map((b) => mk.rel('∈', sub.get(b.name)!, substitute(b.dom, sub)));
    return and([...parts, ...(c.pred ? [substitute(c.pred, sub)] : [])]);
  }
  return quant('∃', bs, mk.rel('=', e, pattern), c.pred);
}

// ── the proof context ──────────────────────────────────────────────────────────

interface Ctx {
  env: GoalEnv;
  /** Atomic facts (as the prover takes them), local assumptions included. */
  ground: Fact[];
  /** ∀ facts and implications, used once their bound names / assumption are shown. */
  rules: Fact[];
  /** Disjunctions among the assumptions (for case splits). */
  cases: Term[];
  /** Names that stand for arbitrary elements, and other names to use ∀ facts at. */
  consts: Term[];
  /** All names in use (fresh names avoid them). */
  names: Set<string>;
  budget: { left: number };
  splits: number;
  /** Trying one side of a disjunction: no case splits there (they belong to the whole). */
  noSplit?: boolean;
  /** The given set a fresh element name belongs to, where known (shared). */
  carriers: Map<string, string>;
  prover?: Prover;
  byKey?: Map<string, Fact>;
  /** Work the case splits of this proof may still add to the budget (shared). */
  reserve: { left: number };
  /** Numbers for fresh names (one counter per proof, so that results never depend on earlier proofs). */
  ids: { next: number };
  /** Memberships tried for the ∀ facts (in this context's facts). */
  memMemo?: Map<string, Proof>;
  /**
   * Passed on (copied) to the contexts derived from this one, which only add facts:
   * memberships proved, and rule instances whose conclusion was added (both stay true there).
   */
  proved: Map<string, Premise[]>;
  applied: Set<string>;
}

function proverOf(cx: Ctx): Prover {
  if (!cx.prover) {
    const atoms: Atom[] = cx.ground.map((f) => ({ term: f.term, reason: '', src: 'own', premises: f.premises }));
    cx.prover = new Prover({ atoms, decls: cx.env.decls, givenSets: cx.env.givenSets, laws: cx.env.laws, budget: cx.budget });
  }
  return cx.prover;
}

function lookup(cx: Ctx, t: Term): Fact | undefined {
  if (!cx.byKey) {
    cx.byKey = new Map();
    for (const f of [...cx.ground, ...cx.rules]) if (!cx.byKey.has(key(f.term))) cx.byKey.set(key(f.term), f);
  }
  return cx.byKey.get(key(t));
}

const isFunctionName = (cx: Ctx, t: Term): t is Extract<Term, { kind: 'name' }> => t.kind === 'name' && cx.env.laws.isFunction(t.name);

/** A declared set/relation-valued name (ℙ X, X ↔ Y, X ⇸ Y, X → Y). */
function isSetName(cx: Ctx, t: Term): boolean {
  if (t.kind !== 'name') return false;
  const d = cx.env.decls.get(t.name);
  return !!d && ((d.kind === 'unop' && d.op === 'ℙ') || (d.kind === 'binop' && (d.op === '↔' || d.op === '⇸' || d.op === '→')));
}

/** A term whose value is a set (by its form). */
function setLike(cx: Ctx, t: Term): boolean {
  switch (t.kind) {
    case 'setComp':
    case 'setDisplay':
    case 'emptyset':
    case 'cross':
      return true;
    case 'unop':
      return t.op === 'dom' || t.op === 'ran' || t.op === 'ℙ';
    case 'binop':
      return t.op === '∪' || t.op === '∩' || t.op === '∖' || t.op === '..';
    case 'name':
      return isSetName(cx, t);
    default:
      return false;
  }
}

function fresh(cx: Ctx, base: string, set?: Term): string {
  let n: string;
  do n = `${base}§${cx.ids.next++}`;
  while (cx.names.has(n));
  cx.names.add(n);
  const c = set && carrierOf(cx, set);
  if (c) cx.carriers.set(n, c);
  return n;
}

/** The given set (or number set) the elements of `set` belong to, if it can be read off. */
function carrierOf(cx: Ctx, set: Term): string | null {
  const d = (n: string) => cx.env.decls.get(n);
  if (set.kind === 'name') {
    if (cx.env.givenSets.has(set.name)) return set.name;
    const t = d(set.name);
    return t && t.kind === 'unop' && t.op === 'ℙ' ? carrierOf(cx, t.arg) : null;
  }
  if (set.kind === 'builtinSet') return 'ℤ';
  if (set.kind === 'unop' && (set.op === 'dom' || set.op === 'ran') && set.arg.kind === 'name') {
    const t = d(set.arg.name);
    if (t && t.kind === 'binop' && (t.op === '↔' || t.op === '⇸' || t.op === '→')) return carrierOf(cx, set.op === 'dom' ? t.left : t.right);
  }
  return null;
}

/** The given set a term belongs to, if known (fresh names, declared inputs and variables). */
function carrierOfElem(cx: Ctx, t: Term): string | null {
  if (t.kind !== 'name') return null;
  const c = cx.carriers.get(t.name);
  if (c) return c;
  const d = cx.env.decls.get(t.name);
  return d ? carrierOf(cx, d) : null;
}

/** Names worth using ∀ facts at: inputs, outputs and fresh element names. */
function isConstCandidate(cx: Ctx, t: Term): boolean {
  if (t.kind !== 'name') return false;
  if (t.name.includes('§')) return true;
  const d = cx.env.decls.get(t.name);
  return !!d && (d.kind === 'name' || d.kind === 'builtinSet') && /[?!]$/.test(t.name);
}

function child(cx: Ctx): Ctx {
  // (the caches are copied, not shared: a sibling context must not see what another case proved)
  return { ...cx, ground: [...cx.ground], rules: [...cx.rules], cases: [...cx.cases], consts: [...cx.consts], prover: undefined, byKey: undefined, memMemo: undefined, proved: new Map(cx.proved), applied: new Set(cx.applied) };
}

/** The context with `ts` assumed (premises: `ps`, none for a local assumption). */
function assume(cx: Ctx, ts: Term[], ps: Premise[] = []): Ctx {
  const out = child(cx);
  const added: Fact[] = [];
  const queue: Fact[] = ts.map((term) => ({ term, premises: ps }));
  let guard = 0;
  while (queue.length && guard++ < 200) {
    const f = queue.shift()!;
    const t = f.term;
    if (lookupLocal(out, t)) continue;
    const push = (...more: Term[]) => queue.push(...more.map((term) => ({ term, premises: f.premises })));
    if (t.kind === 'bool' && t.value) continue;
    if (t.kind === 'logic' && t.op === '∧') {
      push(...conjuncts(t));
      continue;
    }
    if (t.kind === 'not') {
      const n = negate(t.arg);
      if (n.kind !== 'not') push(n);
      else out.ground.push(f);
      continue;
    }
    if (t.kind === 'logic' && t.op === '∨') {
      out.cases.push(t);
      continue;
    }
    if ((t.kind === 'logic' && (t.op === '⇒' || t.op === '⇔')) || (t.kind === 'quant' && t.q === '∀')) {
      out.rules.push(f);
      continue;
    }
    if (t.kind === 'quant' && t.q === '∃') {
      // an arbitrary witness, under a fresh name
      const bs = bindersOf(t.decls);
      const sub = new Map(bs.map((b) => [b.name, mk.name(fresh(out, b.name, b.dom))] as const));
      for (const b of bs) {
        const c = sub.get(b.name)!;
        out.consts.push(c);
        push(mk.rel('∈', c, substitute(b.dom, sub)));
      }
      if (t.pred) push(substitute(t.pred, sub));
      push(substitute(t.body, sub));
      continue;
    }
    if (t.kind === 'rel') {
      // a comprehension applied at t (an encoded function): a fresh name w with (t ↦ w) in it
      const capp = findApp(t, (fn) => fn.kind === 'setComp');
      if (capp) {
        const w = mk.name(fresh(out, 'w'));
        out.consts.push(w);
        const k = key(capp);
        queue.unshift(
          { term: mk.rel('∈', mk.bin('↦', capp.arg, w), capp.fn), premises: f.premises },
          { term: mapTerm(t, (x) => (key(x) === k ? w : undefined)), premises: f.premises },
        );
        continue;
      }
      out.ground.push(f);
      added.push(f);
      // f(x) in a fact that holds is defined: x ∈ dom f, f(x) ∈ ran f
      for (const a of appsIn(t)) {
        if (!isFunctionName(out, a.fn)) continue;
        push(mk.rel('∈', a.arg, mk.unop('dom', a.fn)), mk.rel('∈', a, mk.unop('ran', a.fn)));
      }
      const { op, left: x, right: S } = t;
      if (op === '∈') {
        if (S.kind === 'setComp') push(unfoldMember(x, S));
        else if (S.kind === 'binop' && S.op === '∩') push(mk.rel('∈', x, S.left), mk.rel('∈', x, S.right));
        else if (S.kind === 'binop' && S.op === '∖') push(mk.rel('∈', x, S.left), mk.rel('∉', x, S.right));
        else if (S.kind === 'binop' && S.op === '∪') out.cases.push(or([mk.rel('∈', x, S.left), mk.rel('∈', x, S.right)]));
        else if (S.kind === 'setDisplay' && S.elems.length === 1) push(mk.rel('=', x, S.elems[0]));
        else if (S.kind === 'setDisplay' && S.elems.length > 1) out.cases.push(or(S.elems.map((e) => mk.rel('=', x, e))));
        else if (S.kind === 'unop' && (S.op === 'dom' || S.op === 'ran')) {
          const R = S.arg;
          const i = S.op === 'dom' ? 0 : 1;
          const d = (T: Term): Term => mk.unop(S.op as 'dom' | 'ran', T);
          if (R.kind === 'setComp') {
            // x ∈ dom { … . a ↦ b }: some element of the comprehension has x as its first part
            if (hasPair(out, R, x, i)) continue;
            const y = mk.name(fresh(out, 'y'));
            out.consts.push(y);
            push(mk.rel('∈', S.op === 'dom' ? mk.bin('↦', x, y) : mk.bin('↦', y, x), R));
          } else if (R.kind === 'binop' && R.op === '∪') out.cases.push(or([mk.rel('∈', x, d(R.left)), mk.rel('∈', x, d(R.right))]));
          else if (R.kind === 'binop' && (R.op === '∖' || R.op === '∩')) push(mk.rel('∈', x, d(R.left)));
          else if (R.kind === 'setDisplay') {
            const ends = R.elems.flatMap((e) => (pairParts(e) ? [pairParts(e)![i]] : []));
            if (ends.length === 1) push(mk.rel('=', x, ends[0]));
            else if (ends.length > 1) out.cases.push(or(ends.map((e) => mk.rel('=', x, e))));
          } else {
            for (const def of definitions(out, R)) queue.push({ term: mk.rel('∈', x, d(def.term)), premises: dedupe([...f.premises, ...def.premises]) });
            // x ∈ ran R: some w with (w ↦ x) ∈ R (x ∈ dom f of a function needs none: f(x))
            if (R.kind === 'name' && relationLike(out, R) && (S.op === 'ran' || !isFunctionName(out, R)) && x.kind !== 'apply' && !hasPair(out, R, x, i)) {
              const w = mk.name(fresh(out, 'w', mk.unop(S.op === 'ran' ? 'dom' : 'ran', R)));
              out.consts.push(w);
              push(mk.rel('∈', S.op === 'ran' ? mk.bin('↦', w, x) : mk.bin('↦', x, w), R));
            }
          }
          for (const def of definitions(out, S)) queue.push({ term: mk.rel('∈', x, def.term), premises: dedupe([...f.premises, ...def.premises]) });
        } else {
          // what the set is known to equal (f′ = f ∪ {a ↦ b}, units! = { … }, f′(x) = f(x))
          for (const d of definitions(out, S)) queue.push({ term: mk.rel('∈', x, d.term), premises: dedupe([...f.premises, ...d.premises]) });
          const pp = pairParts(x);
          if (pp && S.kind === 'name' && relationLike(out, S)) {
            // (a ↦ b) ∈ R: a ∈ dom R, b ∈ ran R; for a function also f(a) = b
            push(mk.rel('∈', pp[0], mk.unop('dom', S)), mk.rel('∈', pp[1], mk.unop('ran', S)));
            if (isFunctionName(out, S)) push(mk.rel('=', pp[1], app(S, pp[0])));
          }
        }
      } else if (op === '∉' && S.kind === 'setComp') push(negate(unfoldMember(x, S)));
      else if (op === '∉' && S.kind === 'setDisplay') push(...S.elems.map((e) => mk.rel('≠', x, e)));
      else if (op === '≠' && pairParts(x) && pairParts(S)) {
        // pairs differ in a part
        const [a, b] = [pairParts(x)!, pairParts(S)!];
        out.cases.push(or([mk.rel('≠', a[0], b[0]), mk.rel('≠', a[1], b[1])]));
      }
      else if (op === '=') {
        const a = pairParts(x);
        const b = pairParts(S);
        if (a && b) push(mk.rel('=', a[0], b[0]), mk.rel('=', a[1], b[1]));
        for (const [l, r] of [
          [x, S],
          [S, x],
        ]) {
          // g = … ∪ {a ↦ e} for a function g: g(a) = e and a ∈ dom g
          if (isFunctionName(out, l)) {
            for (const part of unionParts(r)) {
              if (part.kind !== 'setDisplay') continue;
              for (const el of part.elems) {
                const pp = pairParts(el);
                if (pp) push(mk.rel('=', app(l, pp[0]), pp[1]), mk.rel('∈', pp[0], mk.unop('dom', l)));
              }
            }
          }
          // what is known to be in one side is in the other
          if (r.kind !== 'name' && (setLike(out, r) || r.kind === 'apply')) {
            for (const g of out.ground) {
              const m = g.term;
              if (m.kind === 'rel' && m.op === '∈' && key(m.right) === key(l)) queue.push({ term: mk.rel('∈', m.left, r), premises: dedupe([...f.premises, ...g.premises]) });
            }
          }
        }
      }
      continue;
    }
    out.ground.push(f);
    added.push(f);
  }
  // fresh names and inputs in the new facts: the ∀ facts may say something about them
  for (const f of added) for (const n of freeVars(f.term)) {
    const t = mk.name(n);
    if (isConstCandidate(out, t) && !out.consts.some((c) => key(c) === key(t))) out.consts.push(t);
  }
  // x = a or x ≠ a for a point a where a function changes: its value at x
  let res = out;
  for (const f of added) {
    const t = f.term;
    if (t.kind === 'rel' && (t.op === '=' || t.op === '≠') && t.left.kind === 'name' && t.right.kind === 'name') {
      res = withPointValues(res, t, false);
      res = withPointValues(res, { ...t, left: t.right, right: t.left }, false);
    }
  }
  return forward(res);
}

function lookupLocal(cx: Ctx, t: Term): boolean {
  const k = key(t);
  return cx.ground.some((f) => key(f.term) === k);
}

/** Equations `S = E` known for a term S (E not a name): what S is defined as. */
function definitions(cx: Ctx, S: Term): Fact[] {
  const out: Fact[] = [];
  const k = key(S);
  for (const f of cx.ground) {
    const t = f.term;
    if (t.kind !== 'rel' || t.op !== '=') continue;
    if (key(t.left) === k && t.right.kind !== 'name') out.push({ term: t.right, premises: f.premises });
    else if (key(t.right) === k && t.left.kind !== 'name') out.push({ term: t.left, premises: f.premises });
  }
  return out;
}

/**
 * Use the rules: a ∀ fact at the names in play (each shown to be in its bound set), an
 * implication once its assumption is shown. Two rounds.
 */
function forward(cx: Ctx): Ctx {
  let cur = cx;
  for (let round = 0; round < 2; round++) {
    const derived: Fact[] = [];
    for (const r of cur.rules) {
      for (const inst of instances(cur, r)) {
        if (cur.budget.left <= 0) return cur;
        const { term: t, premises } = inst;
        const done = () => inst.instance && cur.applied.add(inst.instance);
        const body = t.kind === 'logic' && t.op === '⇒' ? t : null;
        if (!body) {
          if (!lookupLocal(cur, t)) derived.push(inst);
          done();
          continue;
        }
        if (lookupLocal(cur, body.right)) continue;
        const ante = shallow(cur, body.left);
        if (ante) {
          derived.push({ term: body.right, premises: dedupe([...premises, ...ante]) });
          done();
          continue;
        }
        // the other way round: not the conclusion, so not the assumption
        const notAnte = negate(body.left);
        if (lookupLocal(cur, notAnte)) continue;
        const notConcl = shallow(cur, negate(body.right));
        if (notConcl) derived.push({ term: notAnte, premises: dedupe([...premises, ...notConcl]) });
      }
    }
    if (!derived.length) break;
    let next = child(cur);
    for (const d of derived) next = assumeOnly(next, d);
    cur = next;
  }
  return cur;
}

/** Assume without forward chaining (forward does the rounds). */
function assumeOnly(cx: Ctx, f: Fact): Ctx {
  const saved = cx.rules;
  const r = assume({ ...cx, rules: [] }, [f.term], f.premises);
  return { ...r, rules: [...saved, ...r.rules] };
}

/** Instances of a rule at the names in play (∀ x ∈ D | P . Q → (P ⇒ Q)[x := c] for c ∈ D). */
function* instances(cx: Ctx, r: Fact): Generator<Fact> {
  const t = r.term;
  if (t.kind !== 'quant') {
    if (t.kind === 'logic' && t.op === '⇔') {
      yield { term: { ...t, op: '⇒' }, premises: r.premises };
      yield { term: { ...t, op: '⇒', left: t.right, right: t.left }, premises: r.premises };
    } else yield r;
    return;
  }
  const bs = bindersOf(t.decls);
  if (bs.length > 3) return;
  const body: Term = t.pred ? { kind: 'logic', op: '⇒', left: t.pred, right: t.body, span: SPAN0 } : t.body;
  let count = 0;
  const rk = key(t);
  const go = function* (i: number, sub: Map<string, Term>, ps: Premise[]): Generator<Fact> {
    if (i === bs.length) {
      const ik = `${rk}@${bs.map((b) => key(sub.get(b.name)!)).join(',')}`;
      if (cx.applied.has(ik)) return;
      yield { term: substitute(body, sub), premises: dedupe([...r.premises, ...ps]), instance: ik };
      return;
    }
    // the latest names first: the elements of the goal at hand
    const dom = substitute(bs[i].dom, sub);
    const cd = carrierOf(cx, dom);
    for (const c of [...cx.consts].reverse()) {
      // (not an element of another given set)
      const cc = carrierOfElem(cx, c);
      if (cd && cc && cd !== cc) continue;
      if (count++ > MAX_INSTANCES || cx.budget.left-- <= 0) return;
      const mk2 = `${key(c)}∈${key(dom)}`;
      cx.memMemo ??= new Map();
      let m: Proof | undefined = cx.proved.get(mk2) ?? cx.memMemo.get(mk2);
      if (m === undefined) {
        m = proverOf(cx).mem(c, dom);
        if (m) cx.proved.set(mk2, m);
        else cx.memMemo.set(mk2, m);
      }
      if (!m) continue;
      yield* go(i + 1, new Map(sub).set(bs[i].name, c), [...ps, ...m]);
    }
  };
  yield* go(0, new Map(), []);
}

/** A cheap proof of an assumption (atoms and ∧ only, no splits): for forward chaining. */
function shallow(cx: Ctx, t: Term): Proof {
  const out: Premise[] = [];
  for (const c of conjuncts(t)) {
    const p = atom(cx, c, true);
    if (!p) return null;
    out.push(...p);
  }
  return out;
}

// ── proving ────────────────────────────────────────────────────────────────────

/** Premises proving `goal` from the facts of `env`, or null. */
export function proveDeep(goal: Term, env: GoalEnv): Premise[] | null {
  const base = baseContext(env);
  const names = new Set(base.names);
  for (const n of freeVars(goal)) names.add(n);
  const fresh = (): Ctx => ({ ...base, names, carriers: new Map(base.carriers), budget: { left: BUDGET }, reserve: { left: RESERVE }, prover: undefined, byKey: undefined, memMemo: undefined, proved: new Map(base.proved), applied: new Set(base.applied), ids: { next: base.ids.next } });
  // separate obligations get their own budgets: the parts of ∧ / ∨, the two inclusions of a set equation
  const top = (t: Term, depth: number): Proof => {
    if (depth < 3 && t.kind === 'logic' && (t.op === '∧' || t.op === '∨')) {
      const l = top(t.left, depth + 1);
      if (t.op === '∨') return l ?? top(t.right, depth + 1);
      const r = l && top(t.right, depth + 1);
      return l && r ? [...l, ...r] : null;
    }
    if (t.kind === 'rel' && t.op === '=' && (setLike(base, t.left) || setLike(base, t.right)) && !isEmptySet(t.left) && !isEmptySet(t.right)) {
      const direct = atom(fresh(), t, true);
      if (direct) return direct;
      const l = prove(fresh(), mk.rel('⊆', t.left, t.right));
      const r = l && prove(fresh(), mk.rel('⊆', t.right, t.left));
      return l && r ? [...l, ...r] : null;
    }
    return prove(fresh(), t);
  };
  const p = top(goal, 0);
  return p && dedupe(p);
}

/** Work budget of breaking the step's facts down (once per step, shared by its goals). */
const SETUP_BUDGET = 3000;
const baseCache = new Map<string, Ctx>();

/** The step's facts, broken down like assumptions (with their own premises), and the ∀ facts used at its inputs and outputs. */
function baseContext(env: GoalEnv): Ctx {
  const k = JSON.stringify([env.facts.map((f) => key(f.term)), [...env.decls].map(([n, d]) => `${n}:${key(d)}`), [...env.givenSets]]);
  const hit = baseCache.get(k);
  if (hit && hit.env === env) return hit;
  if (hit) return { ...hit, env };
  const names = new Set<string>();
  for (const f of env.facts) for (const n of freeVars(f.term)) names.add(n);
  for (const n of env.decls.keys()) names.add(n);
  let cx: Ctx = { env, ground: [], rules: [], cases: [], consts: [], names, budget: { left: SETUP_BUDGET }, reserve: { left: 0 }, splits: 0, carriers: new Map(), proved: new Map(), applied: new Set(), ids: { next: 0 } };
  // inputs and outputs are names to use the ∀ facts at
  for (const n of names) if (isConstCandidate(cx, mk.name(n))) cx.consts.push(mk.name(n));
  for (const f of env.facts) cx = assumeOnly(cx, f);
  // (disjunctions among the spec's facts are not split on: only local ones)
  cx.cases = [];
  cx = forward(cx);
  baseCache.set(k, cx);
  if (baseCache.size > 200) baseCache.delete(baseCache.keys().next().value!);
  return cx;
}

function prove(cx: Ctx, t: Term): Proof {
  if (cx.budget.left-- <= 0) return null;
  const known = lookup(cx, t);
  if (known) return known.premises;
  const p = proveStep(cx, t);
  if (p) return p;
  return cx.noSplit ? null : split(cx, t);
}

function proveStep(cx: Ctx, t: Term): Proof {
  switch (t.kind) {
    case 'bool':
      return t.value ? [] : contradiction(cx);
    case 'logic': {
      if (t.op === '∧') {
        const out: Premise[] = [];
        for (const c of conjuncts(t)) {
          const p = prove(cx, c);
          if (!p) return null;
          out.push(...p);
        }
        return out;
      }
      if (t.op === '∨') {
        const one = { ...cx, noSplit: true };
        return prove(one, t.left) ?? prove(one, t.right);
      }
      if (t.op === '⇒') return prove(assume(cx, [t.left]), t.right);
      // ⇔
      const l = prove(assume(cx, [t.left]), t.right);
      const r = l && prove(assume(cx, [t.right]), t.left);
      return l && r ? [...l, ...r] : null;
    }
    case 'not': {
      const n = negate(t.arg);
      return n.kind === 'not' ? null : prove(cx, n);
    }
    case 'quant': {
      const bs = bindersOf(t.decls);
      if (t.q === '∀') {
        const sub = new Map(bs.map((b) => [b.name, mk.name(fresh(cx, b.name, b.dom))] as const));
        // the conditions first: their pairs make witnesses for the ranges unnecessary
        let body = t.body;
        const conds: Term[] = t.pred ? [substitute(t.pred, sub)] : [];
        while (body.kind === 'logic' && body.op === '⇒') {
          conds.push(substitute(body.left, sub));
          body = body.right;
        }
        const pre = { ...child(cx), noSplit: false };
        pre.consts.push(...sub.values());
        const local = assume(pre, [...conds, ...bs.map((b) => mk.rel('∈', sub.get(b.name)!, substitute(b.dom, sub)))]);
        return prove(local, substitute(body, sub));
      }
      return witness(cx, bs, t.pred ? and([t.pred, t.body]) : t.body);
    }
    case 'rel':
      return atom(cx, t, false);
    default:
      return null;
  }
}

/** ∃ x ∈ D . P: a name in play that is in D and makes P true. */
function witness(cx: Ctx, bs: Binder[], body: Term): Proof {
  // f(t) for a bound y in (t ↦ y) ∈ f with f a function (the only possible witness)
  const apps = new Map<string, Term[]>();
  const walk = (t: Term) => {
    if (t.kind === 'rel' && t.op === '∈' && isFunctionName(cx, t.right)) {
      const pp = pairParts(t.left);
      if (pp && pp[1].kind === 'name') {
        const list = apps.get(pp[1].name) ?? [];
        list.push(app(t.right, pp[0]));
        apps.set(pp[1].name, list);
      }
    }
    if (t.kind === 'logic') {
      walk(t.left);
      walk(t.right);
    }
  };
  walk(body);
  const go = (i: number, sub: Map<string, Term>, ps: Premise[]): Proof => {
    if (i === bs.length) {
      const p = prove(cx, substitute(body, sub));
      return p && [...ps, ...p];
    }
    for (const c of [...(apps.get(bs[i].name) ?? []).map((a) => substitute(a, sub)), ...candidates(cx)]) {
      if (cx.budget.left <= 0) return null;
      const m = prove(cx, mk.rel('∈', c, substitute(bs[i].dom, sub)));
      if (!m) continue;
      const r = go(i + 1, new Map(sub).set(bs[i].name, c), [...ps, ...m]);
      if (r) return r;
    }
    return null;
  };
  return go(0, new Map(), []);
}

/** Terms to try as witnesses: the names in play and the elements of the facts. */
function candidates(cx: Ctx): Term[] {
  const out = new Map<string, Term>();
  for (const c of cx.consts) out.set(key(c), c);
  for (const f of cx.ground) {
    const t = f.term;
    if (t.kind === 'rel' && t.op === '∈') {
      out.set(key(t.left), t.left);
      const pp = pairParts(t.left);
      if (pp) for (const p of pp) out.set(key(p), p);
    }
  }
  return [...out.values()].slice(0, 12);
}

function atom(cx: Ctx, t: Extract<Term, { kind: 'rel' }> | Term, cheap: boolean): Proof {
  if (t.kind !== 'rel') return cheap ? (lookup(cx, t)?.premises ?? null) : prove(cx, t);
  const known = lookup(cx, t);
  if (known) return known.premises;
  const pr = proverOf(cx);
  const { op, left: a, right: b } = t;
  switch (op) {
    case '∈': {
      const direct = pr.mem(a, b);
      if (direct || cheap) return direct;
      return member(cx, a, b);
    }
    case '∉': {
      const direct = pr.notMem(a, b);
      if (direct || cheap) return direct;
      return notMember(cx, a, b);
    }
    case '⊆':
      return pr.sub(a, b) ?? (cheap ? null : elementwise(cx, a, 'sub', b));
    case '=': {
      if (key(a) === key(b)) return [];
      const e = pr.eq(a, b);
      if (e || cheap) return e;
      const pa = pairParts(a);
      const pb = pairParts(b);
      if (pa && pb) return prove(cx, and([mk.rel('=', pa[0], pb[0]), mk.rel('=', pa[1], pb[1])]));
      if (isEmptySet(b) && setLike(cx, a)) return elementwise(cx, a, 'empty');
      if (isEmptySet(a) && setLike(cx, b)) return elementwise(cx, b, 'empty');
      if (setLike(cx, a) || setLike(cx, b)) {
        // a ∩ b = ∅ written the usual way
        if (isEmptySet(b) && a.kind === 'binop' && a.op === '∩') return elementwise(cx, a.left, 'disjoint', a.right);
        const l = elementwise(cx, a, 'sub', b);
        const r = l && elementwise(cx, b, 'sub', a);
        return l && r ? [...l, ...r] : null;
      }
      return linear(cx, t) ?? contradiction(assume(cx, [mk.rel('≠', a, b)]), true);
    }
    case '≠': {
      if (cheap) return null;
      const pa = pairParts(a);
      const pb = pairParts(b);
      if (pa && pb) return prove(cx, or([mk.rel('≠', pa[0], pb[0]), mk.rel('≠', pa[1], pb[1])]));
      // a = b would contradict what is known
      const local = assume(cx, [mk.rel('=', a, b)]);
      return contradiction(local, true);
    }
    case '<':
    case '≤':
    case '>':
    case '≥':
      return compare(cx, t as Extract<Term, { kind: 'rel' }>);
    default:
      return null;
  }
}

const FLIPPED: Record<string, string> = { '<': '>', '>': '<', '≤': '≥', '≥': '≤' };

/**
 * A comparison from a known one whose sides equal the goal's by the equations
 * (balance′(a?) ≥ -overdraft′(a?) with balance′(a?) = balance(a?) - amount?), or a
 * strict one for a non-strict goal.
 */
function compare(cx: Ctx, t: Extract<Term, { kind: 'rel' }>): Proof {
  const pr = proverOf(cx);
  const weaker: Record<string, string> = { '<': '≤', '>': '≥' };
  for (const f of cx.ground) {
    const k = f.term;
    if (k.kind !== 'rel' || !(k.op in FLIPPED)) continue;
    for (const [op, l, r] of [
      [k.op, k.left, k.right],
      [FLIPPED[k.op], k.right, k.left],
    ] as [string, Term, Term][]) {
      if (op !== t.op && weaker[op] !== t.op) continue;
      const a = pr.eq(t.left, l);
      const b = a && pr.eq(t.right, r);
      if (a && b) return [...f.premises, ...a, ...b];
    }
  }
  return linear(cx, t);
}

// ── linear arithmetic ────────────────────────────────────────────────────────────

/** Σ cᵢ·tᵢ + k over atomic terms tᵢ (by key). */
interface Lin {
  c: Map<string, { t: Term; c: number }>;
  k: number;
}

function lin(t: Term): Lin | null {
  if (t.kind === 'num') return { c: new Map(), k: t.value };
  if (t.kind === 'unop' && t.op === 'neg') {
    const a = lin(t.arg);
    return a && scale(a, -1);
  }
  if (t.kind === 'binop' && (t.op === '+' || t.op === '-')) {
    const a = lin(t.left);
    const b = lin(t.right);
    return a && b ? plus(a, t.op === '+' ? b : scale(b, -1)) : null;
  }
  if (t.kind === 'binop' && t.op === '*') {
    const a = lin(t.left);
    const b = lin(t.right);
    if (a && b && a.c.size === 0) return scale(b, a.k);
    if (a && b && b.c.size === 0) return scale(a, b.k);
    return null;
  }
  if (t.kind === 'binop' || t.kind === 'rel' || t.kind === 'logic') return null;
  return { c: new Map([[key(t), { t, c: 1 }]]), k: 0 };
}
const scale = (a: Lin, f: number): Lin => ({ c: new Map([...a.c].map(([k, v]) => [k, { t: v.t, c: v.c * f }])), k: a.k * f });
function plus(a: Lin, b: Lin): Lin {
  const c = new Map(a.c);
  for (const [k, v] of b.c) {
    const s = (c.get(k)?.c ?? 0) + v.c;
    if (Math.abs(s) < 1e-12) c.delete(k);
    else c.set(k, { t: v.t, c: s });
  }
  return { c, k: a.k + b.k };
}

/** `L op R` as `D ⋈ 0` with ⋈ one of = ≠ ≤ <. */
function form(t: Term): { d: Lin; op: '=' | '≠' | '≤' | '<' } | null {
  if (t.kind !== 'rel') return null;
  const l = lin(t.left);
  const r = lin(t.right);
  if (!l || !r) return null;
  switch (t.op) {
    case '=':
    case '≠':
    case '≤':
    case '<':
      return { d: plus(l, scale(r, -1)), op: t.op };
    case '≥':
      return { d: plus(r, scale(l, -1)), op: '≤' };
    case '>':
      return { d: plus(r, scale(l, -1)), op: '<' };
    default:
      return null;
  }
}

/** Is the term a whole number by its form or declaration (#S, n : ℕ, f(x) with f : X ⇸ ℤ)? */
function wholeNumber(cx: Ctx, t: Term): boolean {
  const whole = (d: Term | undefined) => d?.kind === 'builtinSet' && (d.set === 'ℕ' || d.set === 'ℕ₁' || d.set === 'ℤ');
  if (t.kind === 'unop' && t.op === '#') return true;
  if (t.kind === 'name') return whole(cx.env.decls.get(t.name));
  if (t.kind === 'apply' && t.fn.kind === 'name') {
    const d = cx.env.decls.get(t.fn.name);
    return d?.kind === 'binop' && (d.op === '⇸' || d.op === '→') && whole(d.right);
  }
  return false;
}

/** For whole numbers, D < 0 is D + 1 ≤ 0. */
function tighten(cx: Ctx, f: { d: Lin; op: '=' | '≠' | '≤' | '<' }): { d: Lin; op: '=' | '≠' | '≤' | '<' } {
  if (f.op !== '<' || !Number.isInteger(f.d.k) || ![...f.d.c.values()].every((v) => Number.isInteger(v.c) && wholeNumber(cx, v.t))) return f;
  return { d: { c: f.d.c, k: f.d.k + 1 }, op: '≤' };
}

/**
 * A (non-)equation or comparison that follows from one known fact by arithmetic:
 * the goal is c times the fact plus a constant that only makes it weaker
 * (free! + #registered = capacity gives free! = capacity - #registered;
 * #registered + 1 ≤ capacity gives #registered < capacity).
 */
function linear(cx: Ctx, t: Term): Proof {
  const g0 = form(t);
  if (!g0 || g0.d.c.size === 0) return null;
  const g = tighten(cx, g0);
  for (const f of cx.ground) {
    const e0 = form(f.term);
    if (!e0 || e0.d.c.size === 0 || e0.op === '≠') continue;
    const e = tighten(cx, e0);
    // D = c·E + k
    const [ka, va] = [...g.d.c][0];
    const ea = e.d.c.get(ka);
    if (!ea) continue;
    const c = va.c / ea.c;
    // the same terms, each with c times the fact's coefficient
    if (g.d.c.size !== e.d.c.size || [...g.d.c].some(([k2, v]) => !e.d.c.has(k2) || Math.abs(e.d.c.get(k2)!.c * c - v.c) > 1e-9)) continue;
    const k = g.d.k - c * e.d.k;
    let ok = false;
    if (e.op === '=') {
      // D = k exactly
      ok = g.op === '=' ? Math.abs(k) < 1e-9 : g.op === '≠' ? Math.abs(k) > 1e-9 : g.op === '≤' ? k <= 1e-9 : k < -1e-9;
    } else if (c > 0) {
      // D ≤ k (E ≤ 0), D < k (E < 0)
      ok = g.op === '≤' ? k <= 1e-9 : g.op === '<' ? (e.op === '<' ? k <= 1e-9 : k < -1e-9) : false;
    }
    if (ok) return f.premises;
  }
  return null;
}

/** x ∈ S beyond the atomic prover: comprehensions, displays, unions, definitions, functions. */
function member(cx: Ctx, x: Term, S: Term): Proof {
  if (S.kind === 'setComp') return prove(cx, unfoldMember(x, S));
  if (S.kind === 'setDisplay') {
    for (const e of S.elems) {
      const p = prove(cx, mk.rel('=', x, e));
      if (p) return p;
    }
    return null;
  }
  if (S.kind === 'binop' && S.op === '∪') return prove(cx, or([mk.rel('∈', x, S.left), mk.rel('∈', x, S.right)]));
  // (a ↦ b) ∈ X × Y
  if (S.kind === 'cross' && S.elems.length === 2 && pairParts(x)) {
    const [a, b] = pairParts(x)!;
    return prove(cx, and([mk.rel('∈', a, S.elems[0]), mk.rel('∈', b, S.elems[1])]));
  }
  // R ∈ X ↔ Y / X ⇸ Y / X → Y: by the definitions of relations and functions
  if (S.kind === 'binop' && (S.op === '↔' || S.op === '⇸' || S.op === '→')) {
    const parts: Term[] = [mk.rel('⊆', mk.unop('dom', x), S.left), mk.rel('⊆', mk.unop('ran', x), S.right)];
    if (S.op !== '↔') {
      const [a, b, c] = ['a', 'b', 'c'].map((n) => fresh(cx, n));
      const body: Term = { kind: 'logic', op: '⇒', left: and([mk.rel('∈', mk.bin('↦', mk.name(a), mk.name(b)), x), mk.rel('∈', mk.bin('↦', mk.name(a), mk.name(c)), x)]), right: mk.rel('=', mk.name(b), mk.name(c)), span: SPAN0 };
      parts.push(quant('∀', [{ name: a, dom: mk.unop('dom', x) }, { name: b, dom: mk.unop('ran', x) }, { name: c, dom: mk.unop('ran', x) }], body));
    }
    if (S.op === '→') parts.push(mk.rel('⊆', S.left, mk.unop('dom', x)));
    return prove(cx, and(parts));
  }
  if (S.kind === 'binop' && S.op === '∩') return prove(cx, and([mk.rel('∈', x, S.left), mk.rel('∈', x, S.right)]));
  if (S.kind === 'binop' && S.op === '∖') return prove(cx, and([mk.rel('∈', x, S.left), mk.rel('∉', x, S.right)]));
  if (S.kind === 'unop' && (S.op === 'dom' || S.op === 'ran') && S.arg.kind === 'setComp') {
    const m = endMember(x, S.op, S.arg);
    return m && prove(cx, m);
  }
  // f(t) ∈ ran f where t ∈ dom f
  if (S.kind === 'unop' && S.op === 'ran' && x.kind === 'apply' && key(x.fn) === key(S.arg) && isFunctionName(cx, S.arg)) {
    return prove(cx, mk.rel('∈', x.arg, mk.unop('dom', S.arg)));
  }
  if (S.kind === 'name') {
    for (const d of definitions(cx, S)) {
      const p = prove(cx, mk.rel('∈', x, d.term));
      if (p) return [...d.premises, ...p];
    }
    // (a ↦ b) ∈ f: a ∈ dom f and b = f(a)
    const pp = pairParts(x);
    if (pp && isFunctionName(cx, S)) {
      const f = app(S, pp[0]);
      const dom = prove(cx, mk.rel('∈', pp[0], mk.unop('dom', S)));
      const eq = dom && prove(cx, mk.rel('=', pp[1], f));
      if (dom && eq) return [...dom, ...eq];
    }
  }
  return null;
}

/**
 * x ∈ dom { D | P . a ↦ b } (or ran) as a predicate: some binding of D with P and a = x
 * (a bound name a is x itself).
 */
function endMember(x: Term, op: 'dom' | 'ran', C: Extract<Term, { kind: 'setComp' }>): Term | null {
  const pp = C.expr ? pairParts(C.expr) : null;
  if (!pp) return null;
  const end = pp[op === 'dom' ? 0 : 1];
  const bs = bindersOf(C.decls);
  const b = end.kind === 'name' ? bs.find((x2) => x2.name === end.name) : undefined;
  if (b && !freeVars(x).has(b.name) && !bs.some((o) => o !== b && freeVars(o.dom).has(b.name))) {
    const sub = new Map([[b.name, x]]);
    const rest = bs.filter((o) => o !== b);
    const body = and([mk.rel('∈', x, b.dom), ...(C.pred ? [substitute(C.pred, sub)] : [])]);
    return rest.length ? quant('∃', rest, body) : body;
  }
  return quant('∃', bs, mk.rel('=', x, end), C.pred);
}

/** x ∉ S beyond the atomic prover. */
function notMember(cx: Ctx, x: Term, S: Term): Proof {
  if (S.kind === 'setComp') return prove(cx, negate(unfoldMember(x, S)));
  if (S.kind === 'unop' && (S.op === 'dom' || S.op === 'ran') && S.arg.kind === 'setComp') {
    const m = endMember(x, S.op, S.arg);
    if (m) {
      const p = prove(cx, negate(m));
      if (p) return p;
    }
  }
  // dom (A ∖ B) ⊆ dom A, dom (A ∩ B) ⊆ dom A (and so for ran)
  if (S.kind === 'unop' && (S.op === 'dom' || S.op === 'ran') && S.arg.kind === 'binop' && (S.arg.op === '∖' || S.arg.op === '∩')) {
    const p = prove(cx, mk.rel('∉', x, mk.unop(S.op, S.arg.left)));
    if (p) return p;
  }
  if (S.kind === 'setDisplay') return prove(cx, and(S.elems.map((e) => mk.rel('≠', x, e))));
  if (S.kind === 'binop' && S.op === '∪') return prove(cx, and([mk.rel('∉', x, S.left), mk.rel('∉', x, S.right)]));
  if (S.kind === 'binop' && S.op === '∩') return prove(cx, or([mk.rel('∉', x, S.left), mk.rel('∉', x, S.right)]));
  if (S.kind === 'binop' && S.op === '∖') return prove(cx, or([mk.rel('∉', x, S.left), mk.rel('∈', x, S.right)]));
  if (S.kind === 'name') {
    for (const d of definitions(cx, S)) {
      const p = prove(cx, mk.rel('∉', x, d.term));
      if (p) return [...d.premises, ...p];
    }
    // (a ↦ b) ∉ f: a ∉ dom f, or f(a) ≠ b where f(a) is defined
    const pp = pairParts(x);
    if (pp && isFunctionName(cx, S)) {
      const outside = prove(cx, mk.rel('∉', pp[0], mk.unop('dom', S)));
      if (outside) return outside;
      const dom = prove(cx, mk.rel('∈', pp[0], mk.unop('dom', S)));
      const ne = dom && prove(cx, mk.rel('≠', app(S, pp[0]), pp[1]));
      if (dom && ne) return [...dom, ...ne];
    }
  }
  // x ∈ S would contradict what is known
  return contradiction(assume(cx, [mk.rel('∈', x, S)]), true);
}

/**
 * A statement about all elements of A (A ⊆ B, A ∩ B = ∅, A = ∅), shown for an arbitrary
 * element: the element's membership is assumed under fresh names.
 */
function elementwise(cx: Ctx, A: Term, mode: 'sub' | 'disjoint' | 'empty', B?: Term): Proof {
  if (cx.budget.left-- <= 0) return null;
  const goalFor = (e: Term): Term => (mode === 'sub' ? mk.rel('∈', e, B!) : mode === 'disjoint' ? mk.rel('∉', e, B!) : FALSE);
  if (isEmptySet(A)) return [];
  if (A.kind === 'binop' && A.op === '∪') {
    const l = elementwise(cx, A.left, mode, B);
    const r = l && elementwise(cx, A.right, mode, B);
    return l && r ? [...l, ...r] : null;
  }
  if (A.kind === 'setDisplay') {
    const out: Premise[] = [];
    for (const e of A.elems) {
      const p = prove(cx, goalFor(e));
      if (!p) return null;
      out.push(...p);
    }
    return out;
  }
  let elem: Term;
  let assumed: Term[];
  const fresh2 = (base: string) => mk.name(fresh(cx, base));
  const comp = A.kind === 'setComp' ? A : A.kind === 'unop' && (A.op === 'dom' || A.op === 'ran') && A.arg.kind === 'setComp' ? A.arg : null;
  if (comp) {
    const bs = bindersOf(comp.decls);
    const sub = new Map(bs.map((b) => [b.name, mk.name(fresh(cx, b.name, b.dom))] as const));
    const pattern = comp.expr ?? (bs.length === 1 ? mk.name(bs[0].name) : { kind: 'tuple' as const, elems: bs.map((b) => mk.name(b.name)), span: SPAN0 });
    const e = substitute(pattern, sub);
    assumed = [...bs.map((b) => mk.rel('∈', sub.get(b.name)!, substitute(b.dom, sub))), ...(comp.pred ? [substitute(comp.pred, sub)] : [])];
    if (A.kind === 'unop') {
      const pp = pairParts(e);
      if (!pp) return null;
      elem = A.op === 'dom' ? pp[0] : pp[1];
    } else elem = e;
  } else if (A.kind === 'unop' && (A.op === 'dom' || A.op === 'ran')) {
    const R = A.arg.kind === 'name' ? cx.env.decls.get(A.arg.name) : undefined;
    const sides = R && R.kind === 'binop' ? [R.left, R.right] : [undefined, undefined];
    const [u, v] = [mk.name(fresh(cx, 'u', sides[0])), mk.name(fresh(cx, 'v', sides[1]))];
    assumed = [mk.rel('∈', mk.bin('↦', u, v), A.arg)];
    elem = A.op === 'dom' ? u : v;
  } else {
    // pairs, if either side is a set of pairs
    const pairs = relationLike(cx, A) || (B !== undefined && relationLike(cx, B));
    elem = pairs ? mk.bin('↦', fresh2('u'), fresh2('v')) : fresh2('e');
    assumed = [mk.rel('∈', elem, A)];
  }
  const pre = { ...child(cx), noSplit: false };
  for (const n of freeVars(elem)) if (n.includes('§')) pre.consts.push(mk.name(n));
  return prove(assume(pre, assumed), goalFor(elem));
}

/** Is the value of `t` a set of pairs (by its form or declaration)? */
function relationLike(cx: Ctx, t: Term): boolean {
  if (t.kind === 'name') {
    const d = cx.env.decls.get(t.name);
    return !!d && d.kind === 'binop' && (d.op === '↔' || d.op === '⇸' || d.op === '→');
  }
  if (t.kind === 'setComp') {
    const e = t.expr;
    return !!e && !!pairParts(e);
  }
  if (t.kind === 'setDisplay') return t.elems.length > 0 && t.elems.every((e) => !!pairParts(e));
  if (t.kind === 'binop' && (t.op === '∪' || t.op === '∩' || t.op === '∖')) return relationLike(cx, t.left) || relationLike(cx, t.right);
  return false;
}

/**
 * The assumptions contradict each other: one of them is false by the others.
 * `localOnly`: only check the most recent assumptions (after assuming the opposite).
 */
function contradiction(cx: Ctx, localOnly = false): Proof {
  const pr = proverOf(cx);
  // the latest facts: the assumptions and what was derived from them
  const facts = cx.ground.slice(localOnly ? -8 : -30);
  for (const f of facts) {
    if (cx.budget.left-- <= 0) return null;
    const t = f.term;
    if (t.kind !== 'rel') continue;
    let p: Proof = null;
    if (t.op === '∈') p = pr.notMem(t.left, t.right);
    else if (t.op === '∉') p = pr.mem(t.left, t.right);
    else if (t.op === '=') p = lookup(cx, mk.rel('≠', t.left, t.right))?.premises ?? null;
    else if (t.op === '≠') p = key(t.left) === key(t.right) ? [] : pr.eq(t.left, t.right);
    if (p) return [...f.premises, ...p];
  }
  return null;
}

// ── case splits ────────────────────────────────────────────────────────────────

/** Prove `t` in each case of a disjunction among the assumptions, or of a point split. */
function split(cx: Ctx, t: Term): Proof {
  if (cx.splits >= MAX_SPLITS || cx.budget.left <= 0) return null;
  // whether an element is the point where a function changes, then the disjunctions
  for (const [x, a] of pointSplits(cx, t)) {
    const rest = { ...child(cx), splits: cx.splits + 1 };
    const p = eachCase(rest, [mk.rel('=', x, a), mk.rel('≠', x, a)], t);
    if (p) return p;
  }
  for (const [i, c] of cx.cases.entries()) {
    const rest = { ...child(cx), cases: cx.cases.filter((_, j) => j !== i), splits: cx.splits + 1 };
    const p = eachCase(rest, c.kind === 'logic' && c.op === '∨' ? disjuncts(c) : [c], t);
    if (p) return p;
  }
  return null;
}

const disjuncts = (t: Term): Term[] => (t.kind === 'logic' && t.op === '∨' ? [...disjuncts(t.left), ...disjuncts(t.right)] : [t]);

/**
 * Work each case of a split may use at least (a case sets up its own facts); topped up
 * from the proof's reserve, so a proof never does more than BUDGET + RESERVE.
 */
const CASE_BUDGET = 4000;
const RESERVE = 16000;

function eachCase(cx: Ctx, cases: Term[], t: Term): Proof {
  const out: Premise[] = [];
  for (const c of cases) {
    // a slice of its own (a long first case must not starve the second), from the reserve
    const take = Math.min(CASE_BUDGET, cx.reserve.left);
    if (take <= 0) return null;
    cx.reserve.left -= take;
    const budget = { left: take };
    const local = assume({ ...cx, budget }, [c]);
    let p = contradiction(local, true);
    if (!p) {
      // in the case x = a, the point's value is known: rewrite f(x) to f(a)
      p = prove(withPointValues(local, c), t);
    }
    cx.reserve.left += Math.max(0, budget.left); // (what it didn't use)
    if (!p) return null;
    out.push(...p);
  }
  return out;
}

/**
 * Where to split on x = a: x a fresh element name applied by a function f′ whose value
 * is known to change at a (f′ = f ∖ {a ↦ f(a)} ∪ {a ↦ e}, f′ = f ∪ {a ↦ e}, f′(a) = e),
 * or compared to a by a ∀ fact (∀ b ∈ … | b ≠ a . …).
 */
function pointSplits(cx: Ctx, t: Term): [Term, Term][] {
  const pts = new Map<string, Term>();
  for (const f of [...cx.ground, ...cx.rules]) {
    collectPoints(cx, f.term, pts);
  }
  const elems = new Map<string, Term>();
  const walk = (x: Term) => {
    if (x.kind === 'name' && x.name.includes('§')) elems.set(key(x), x);
    children(x).forEach(walk);
  };
  walk(t);
  for (const f of cx.ground) if (f.premises.length === 0) walk(f.term);
  const out: [Term, Term][] = [];
  for (const x of elems.values()) {
    for (const a of pts.values()) {
      if (key(x) === key(a)) continue;
      const [cx1, ca] = [carrierOfElem(cx, x), carrierOfElem(cx, a)];
      if (cx1 && ca && cx1 !== ca) continue;
      if (lookup(cx, mk.rel('=', x, a)) || lookup(cx, mk.rel('≠', x, a))) continue;
      out.push([x, a]);
    }
  }
  return out.slice(0, 4);
}

function collectPoints(cx: Ctx, t: Term, out: Map<string, Term>): void {
  // f′ = … ∪ {a ↦ e} for a function f′ (a relation has no single value at a)
  if (t.kind === 'rel' && t.op === '=') {
    for (const [side, other] of [
      [t.left, t.right],
      [t.right, t.left],
    ]) {
      // f′(a) = e
      if (side.kind === 'apply' && side.fn.kind === 'name' && side.fn.name.endsWith('′')) out.set(key(side.arg), side.arg);
      if (!isFunctionName(cx, other)) continue;
      for (const op of unionParts(side)) {
        if (op.kind === 'setDisplay') for (const e of op.elems) {
          const pp = pairParts(e);
          if (pp) out.set(key(pp[0]), pp[0]);
        }
      }
    }
  }
  // ∀ b ∈ … | b ≠ a . …
  if (t.kind === 'quant') {
    const bound = new Set(bindersOf(t.decls).map((b) => b.name));
    const ante = t.pred ? conjuncts(t.pred) : t.body.kind === 'logic' && t.body.op === '⇒' ? conjuncts(t.body.left) : [];
    for (const c of ante) {
      if (c.kind !== 'rel' || c.op !== '≠') continue;
      for (const [x, a] of [
        [c.left, c.right],
        [c.right, c.left],
      ]) {
        if (x.kind === 'name' && bound.has(x.name) && ![...freeVars(a)].some((n) => bound.has(n))) out.set(key(a), a);
      }
    }
  }
}

const unionParts = (t: Term): Term[] => (t.kind === 'binop' && t.op === '∪' ? [...unionParts(t.left), ...unionParts(t.right)] : [t]);

/**
 * In the case x = a (or x ≠ a), what a changed function is at x: f′(x) = e at the point,
 * f′(x) = f(x) elsewhere (only where f′(x) or f(x) is defined).
 */
function withPointValues(cx: Ctx, c: Term, chain = true): Ctx {
  if (c.kind !== 'rel' || (c.op !== '=' && c.op !== '≠')) return cx;
  const [x, a] = [c.left, c.right];
  const extra: Fact[] = [];
  for (const f of cx.ground) {
    const t = f.term;
    if (t.kind !== 'rel' || t.op !== '=') continue;
    for (const [g, U] of [
      [t.left, t.right],
      [t.right, t.left],
    ]) {
      if (g.kind !== 'name' || !cx.env.laws.isFunction(g.name)) continue;
      const parts = unionParts(U);
      const point = parts.find((p) => p.kind === 'setDisplay' && p.elems.length === 1 && pairParts(p.elems[0]) && key(pairParts(p.elems[0])![0]) === key(a));
      if (!point) continue;
      const e = pairParts((point as Extract<Term, { kind: 'setDisplay' }>).elems[0])![1];
      if (c.op === '=') {
        extra.push({ term: mk.rel('=', app(g, x), e), premises: f.premises }, { term: mk.rel('∈', x, mk.unop('dom', g)), premises: f.premises });
        continue;
      }
      // elsewhere: the rest of the union, without the pair at a
      const others = parts.filter((p) => p !== point);
      for (const o of others) {
        const base = o.kind === 'binop' && o.op === '∖' ? o.left : o;
        if (base.kind !== 'name' || !cx.env.laws.isFunction(base.name)) continue;
        const defined = proverOf(cx).mem(x, mk.unop('dom', base)) ?? proverOf(cx).mem(x, mk.unop('dom', g));
        if (defined) extra.push({ term: mk.rel('=', app(g, x), app(base, x)), premises: dedupe([...f.premises, ...defined]) });
        // x ∈ dom g ⇔ x ∈ dom base away from the point
        extra.push({ term: { kind: 'logic', op: '⇔', left: mk.rel('∈', x, mk.unop('dom', g)), right: mk.rel('∈', x, mk.unop('dom', base)), span: SPAN0 }, premises: f.premises });
      }
    }
  }
  let out = cx;
  for (const f of extra) if (!lookupLocal(out, f.term)) out = assumeOnly(out, f);
  return extra.length && chain ? forward(out) : out;
}

/** The applications in a term (not below binders). */
function appsIn(t: Term, out: Extract<Term, { kind: 'apply' }>[] = []): Extract<Term, { kind: 'apply' }>[] {
  if (t.kind === 'apply') out.push(t);
  if (t.kind === 'quant' || t.kind === 'setComp') return out;
  for (const c of children(t)) appsIn(c, out);
  return out;
}

/** The first application whose function satisfies `p` (not below binders). */
function findApp(t: Term, p: (fn: Term) => boolean): Extract<Term, { kind: 'apply' }> | null {
  return appsIn(t).find((a) => p(a.fn)) ?? null;
}

/** Is there a known pair in R with x as its first (i = 0) or second (i = 1) part? */
function hasPair(cx: Ctx, R: Term, x: Term, i: number): boolean {
  const kR = key(R);
  const kx = key(x);
  return cx.ground.some((f) => {
    const t = f.term;
    if (t.kind !== 'rel' || t.op !== '∈' || key(t.right) !== kR) return false;
    const pp = pairParts(t.left);
    return !!pp && key(pp[i]) === kx;
  });
}
