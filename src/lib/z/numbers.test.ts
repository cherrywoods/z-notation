// Rational and real numbers (ℚ, ℝ, `/`, decimal literals) across the engine: exact
// values, evaluation, types, examples and sound inference.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SpecDoc } from '../spec/model';
import type { Term } from './ast';
import { EvalError, evalPred, evalPredChecked, evalTerm, makeUniverse, type Env } from './eval';
import { exampleOperation, exampleState } from './generate';
import { useWorkClock } from './gen/clock';
import { analyseSpec } from './index';
import { infer } from './infer';
import { parseTerm } from './parser';
import { printTerm } from './print';
import { typeToString } from './types';
import { arith, compareValues, formatNum, int, isNum, mkSet, numFromDecimal, printValue, ratio, valueEquals, type Value } from './values';

beforeAll(() => useWorkClock(true));
afterAll(() => useWorkClock(false));

const T = (s: string): Term => {
  const r = parseTerm(s);
  if (!r.term) throw new Error(`${s}: ${r.diagnostics[0]?.message}`);
  return r.term;
};
const u = makeUniverse({ ACCOUNT: ['acc1', 'acc2'] }, { intMin: -3, intMax: 6 });
const ev = (s: string, env: Env = new Map()) => printValue(evalTerm(T(s), env, u));
const holds = (s: string, env: Env = new Map()) => evalPred(T(s), env, u);

describe('exact numbers', () => {
  it('keeps fractions in lowest terms; whole results are whole numbers', () => {
    expect(ratio(6, 4)).toEqual({ k: 'rat', n: 3, d: 2 });
    expect(ratio(6, -3)).toEqual(int(-2));
    expect(valueEquals(arith('*', ratio(1, 3), int(3)), int(1))).toBe(true);
  });

  it('prints finite decimals as decimals, other fractions as a / b', () => {
    expect(formatNum(ratio(5, 2))).toBe('2.5');
    expect(formatNum(ratio(-1, 8))).toBe('-0.125');
    expect(formatNum(ratio(1, 3))).toBe('1/3');
    expect(formatNum(ratio(-7, 6))).toBe('-7/6');
    expect(formatNum(numFromDecimal('36.50')!)).toBe('36.5');
  });

  it('orders whole numbers and fractions together', () => {
    const s = mkSet([int(2), ratio(1, 2), int(-1), ratio(5, 2), int(0)]);
    expect(printValue(s)).toBe('{-1, 0, 0.5, 2, 2.5}');
    expect(compareValues(ratio(1, 3), ratio(1, 2))).toBeLessThan(0);
  });
});

describe('evaluation', () => {
  it('computes exactly: 0.1 + 0.2 = 0.3 and (1 / 3) * 3 = 1', () => {
    expect(ev('0.1 + 0.2')).toBe('0.3');
    expect(holds('0.1 + 0.2 = 0.3')).toBe(true);
    expect(ev('(1 / 3) * 3')).toBe('1');
    expect(ev('7 / 2')).toBe('3.5');
    expect(ev('1 / 3 + 1 / 6')).toBe('0.5');
    expect(ev('-(1 / 3)')).toBe('-1/3');
    expect(holds('1 / 3 < 0.34 ∧ 0.33 < 1 / 3')).toBe(true);
  });

  it('knows which numbers are in ℕ, ℤ, ℚ and ℝ', () => {
    expect(holds('2.5 ∈ ℝ ∧ 2.5 ∈ ℚ ∧ 2 ∈ ℝ')).toBe(true);
    expect(holds('2.5 ∉ ℤ ∧ 0.5 ∉ ℕ ∧ 6 / 3 ∈ ℕ')).toBe(true);
    expect(holds('ℕ ⊆ ℝ ∧ ℤ ⊆ ℚ ∧ ℚ ⊆ ℝ')).toBe(true);
    expect(holds('ℝ ⊆ ℤ')).toBe(false);
  });

  it('division by zero is undefined; div and mod need whole numbers', () => {
    expect(() => evalTerm(T('1 / 0'), new Map(), u)).toThrow(EvalError);
    expect(() => evalTerm(T('1 / 0'), new Map(), u)).toThrow('division by zero');
    expect(() => evalTerm(T('2.5 div 2'), new Map(), u)).toThrow('‘2.5’ = 2.5 is not a whole number');
    expect(() => evalTerm(T('1 .. 2.5'), new Map(), u)).toThrow('is not a whole number');
    expect(ev('7 div 2')).toBe('3');
  });

  it('quantifiers over ℝ try fractions, not only whole numbers', () => {
    // 0.5 is a counterexample: exactly false
    expect(evalPredChecked(T('∀ x ∈ ℝ . x > 0 ⇒ x ≥ 1'), new Map(), u)).toEqual({ value: false, bounded: false });
    expect(evalPredChecked(T('∃ x ∈ ℝ . 0 < x ∧ x < 1'), new Map(), u)).toEqual({ value: true, bounded: false });
    // the same over ℤ holds for every number tried (a bounded verdict)
    expect(evalPredChecked(T('∀ x ∈ ℤ . x > 0 ⇒ x ≥ 1'), new Map(), u)).toEqual({ value: true, bounded: true });
    // fractions of the spec and their halves are tried too
    const env: Env = new Map<string, Value>([['t', numFromDecimal('0.1')!]]);
    expect(holds('∃ x ∈ ℝ . 0 < x ∧ x < t', env)).toBe(true);
  });

  it('a comprehension over ℝ is never equal to a finite set', () => {
    expect(holds('{ x ∈ ℝ | 0 < x ∧ x < 2 } = {1}')).toBe(false);
    expect(holds('1.5 ∈ { x ∈ ℝ | 0 < x ∧ x < 2 }')).toBe(true);
  });
});

// ── a spec with real numbers ───────────────────────────────────────────────────

const BANK: SpecDoc = {
  topicId: 'bank-real',
  title: 'Bank',
  given: '[ACCOUNT]',
  pools: { ACCOUNT: ['acc1', 'acc2', 'acc3'] },
  state: {
    id: 'state',
    role: 'state',
    name: 'Bank',
    decls: 'balance : ACCOUNT ⇸ ℝ\nrate : ℚ',
    preds: '∀ a ∈ dom balance . balance(a) ≥ -100\nrate > 0\nrate < 0.1',
  },
  init: null,
  operations: [
    {
      id: 'op-interest',
      role: 'operation',
      opKind: 'query',
      name: 'Interest',
      decls: 'ΞBank\na? : ACCOUNT\ninterest! : ℝ',
      preds: 'a? ∈ dom balance\ninterest! = balance(a?) * rate',
    },
    {
      id: 'op-deposit',
      role: 'operation',
      opKind: 'update',
      name: 'Deposit',
      decls: 'ΔBank\na? : ACCOUNT\namount? : ℝ',
      preds: 'a? ∈ dom balance\namount? > 0\nbalance′ = (balance ∖ {a? ↦ balance(a?)}) ∪ {a? ↦ balance(a?) + amount?}\nrate′ = rate',
    },
    {
      id: 'op-split',
      role: 'operation',
      opKind: 'update',
      name: 'Split',
      decls: 'ΔBank\na? : ACCOUNT\nhalf! : ℝ',
      preds: 'a? ∈ dom balance\nhalf! = balance(a?) / 2\nbalance′ = balance\nrate′ = rate',
    },
  ],
};

describe('a spec with ℚ and ℝ', () => {
  const an = analyseSpec(BANK);

  it('type checks: numbers of all number sets mix', () => {
    expect(an.diagnostics.map((d) => d.message)).toEqual([]);
    const v = an.byId.state.vars.find((x) => x.name === 'balance')!;
    expect(typeToString(v.type, { relations: true })).toBe('ACCOUNT ↔ ℝ');
    const r = an.byId.state.vars.find((x) => x.name === 'rate')!;
    expect(typeToString(r.type)).toBe('ℚ');
  });

  it('still reports type errors with numbers', () => {
    const bad = analyseSpec({ ...BANK, state: { ...BANK.state, preds: 'rate = dom balance' } });
    expect(bad.diagnostics.map((d) => d.message)).toEqual([
      'Both sides of ‘=’ must have the same type, but ‘rate’ is a number and ‘dom balance’ is a set of ACCOUNT.',
    ]);
  });

  it('generates states that satisfy the invariant, with fractions where they fit', () => {
    let fractions = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const ex = exampleState(BANK, an, seed);
      expect(ex.ok, `seed ${seed}`).toBe(true);
      if (!ex.ok) continue;
      expect(ex.checks.every((c) => c.result === true), `seed ${seed}`).toBe(true);
      const rate = ex.vars.find((x) => x.name === 'rate')!.value;
      // 0 < rate < 0.1: only a fraction fits
      expect(rate.k).toBe('rat');
      const bal = ex.vars.find((x) => x.name === 'balance')!.value;
      if (bal.k === 'set' && bal.elems.some((p) => p.k === 'tuple' && p.elems[1].k === 'rat')) fractions++;
    }
    expect(fractions).toBeGreaterThan(0);
  });

  it('computes outputs and after-states exactly', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const q = exampleOperation(BANK, an, 'op-interest', seed, 'applicable');
      expect(q.ok && q.status, `seed ${seed}`).toBe('applicable');
      if (!q.ok) continue;
      const out = q.outputs.find((x) => x.name === 'interest!')!;
      expect(out.status).toBe('computed');
      const env = new Map<string, Value>([...q.before, ...q.inputs].map((x) => [x.name, x.value]));
      expect(valueEquals(out.value, evalTerm(T('balance(a?) * rate'), env, makeUniverse(BANK.pools)))).toBe(true);

      const s = exampleOperation(BANK, an, 'op-split', seed, 'applicable');
      expect(s.ok && s.status, `seed ${seed}`).toBe('applicable');
      if (s.ok) expect(isNum(s.outputs[0].value)).toBe(true);
    }
    const d = exampleOperation(BANK, an, 'op-deposit', 3, 'applicable');
    expect(d.ok && d.status).toBe('applicable');
  });

  it('shows a blocked case', () => {
    const b = exampleOperation(BANK, an, 'op-deposit', 1, 'blocked');
    expect(b.ok && b.status).toBe('blocked');
  });
});

describe('inference stays sound with fractions', () => {
  const spec = (decls: string, preds: string): SpecDoc => ({
    ...BANK,
    state: { ...BANK.state, decls, preds },
    operations: [],
  });
  const flags = (s: SpecDoc) => {
    const an = analyseSpec(s);
    expect(an.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
    return infer(s, an, { strict: true }).redundant.map((d) => s.state.preds.slice(d.from, d.to));
  };

  it('does not claim that a real number is whole', () => {
    expect(flags(spec('x : ℝ\nn : ℕ', 'x ∈ ℤ\nx + n ∈ ℤ\nn ∈ ℝ'))).toEqual(['n ∈ ℝ']);
    expect(flags(spec('x : ℝ', 'x ∈ ℝ'))).toEqual(['x ∈ ℝ']);
  });

  it('whole-number specs keep their facts', () => {
    expect(flags(spec('n : ℕ\nm : ℤ', 'n + m ∈ ℤ\nn ∈ ℤ'))).toEqual(['n + m ∈ ℤ', 'n ∈ ℤ']);
  });
});

describe('printing', () => {
  it('prints / like * and decimals as written', () => {
    expect(printTerm(T('x = (a + b) / 2'))).toBe('x = (a + b) / 2');
    expect(printTerm(T('x = a / (b * c)'))).toBe('x = a / (b * c)');
    expect(printTerm(T('t > 36.5'))).toBe('t > 36.5');
    expect(printTerm(T('t ∈ ℝ ∖ ℚ'))).toBe('t ∈ ℝ ∖ ℚ');
  });
});

describe('arithmetic in goal proofs', () => {
  // v = balance′(u) says nothing about balance(u): the terms must be the same, not only the shape
  it('never mixes up different terms of the same shape', async () => {
    const { proveGoal } = await import('./infer');
    const { referenceSpecOf } = await import('../spec/topics');
    const s = structuredClone(referenceSpecOf('bank-account')!);
    const w = s.operations.find((o) => o.name === 'Withdraw')!;
    w.preds = w.preds.replace('balance′ = (balance ∖ {a? ↦ balance(a?)}) ∪ {a? ↦ balance(a?) - amount?}', 'balance′(a?) = balance(a?) - amount?');
    const an = analyseSpec(s);
    expect(proveGoal(s, an, w.id, T('balance′ = balance ∖ {a? ↦ balance(a?)} ∪ {a? ↦ balance(a?) - amount?}'))).toBeNull();
    expect(proveGoal(s, an, w.id, T('balance′(a?) + amount? = balance(a?)'))).not.toBeNull();
    expect(proveGoal(s, an, w.id, T('balance′(a?) = balance(a?)'))).toBeNull();
  });
});
