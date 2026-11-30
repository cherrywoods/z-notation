// No proof of something false. For the references, the variants (testing/variants.ts) and
// their mutants (one predicate line left out), every goal the checker proves is evaluated
// on valid examples of its step from the example generator: it must hold in each (or be
// undefined there, e.g. an application outside its domain in a step the goal doesn't
// apply to). A failure means an unsound proof rule.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SpecDoc } from '../spec/model';
import { TOPICS, goalsOf, referenceSpecOf } from '../spec/topics';
import { evalPred, type Env } from './eval';
import { exampleOperation, exampleState, universeFor } from './generate';
import { useWorkClock } from './gen/clock';
import { checkGoals } from './goals';
import { analyseSpec } from './index';
import { parseTerm } from './parser';
import { VARIANTS, variantSpec } from './testing/variants';
import type { Value } from './values';

beforeAll(() => useWorkClock(true));
afterAll(() => useWorkClock(false));

const SEEDS = [1, 2, 3];

/** The spec with one predicate line of one schema left out, for every line. */
function mutants(spec: SpecDoc): SpecDoc[] {
  const out: SpecDoc[] = [];
  for (const s of [spec.state, ...spec.operations]) {
    const lines = s.preds.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = structuredClone(spec);
      const t = [m.state, ...m.operations].find((x) => x.id === s.id)!;
      t.preds = lines.filter((_, j) => j !== i).join('\n');
      out.push(m);
    }
  }
  return out;
}

/** Valid examples of a step as environments (state: the state; operations: everything). */
function examples(spec: SpecDoc, stepId: string): Env[] {
  const an = analyseSpec(spec);
  const out: Env[] = [];
  for (const seed of SEEDS) {
    if (stepId === 'state') {
      const ex = exampleState(spec, an, seed);
      if (ex.ok) out.push(new Map(ex.vars.map((v) => [v.name, v.value] as [string, Value])));
    } else if (stepId !== 'types' && stepId !== 'init') {
      const ex = exampleOperation(spec, an, stepId, seed, 'applicable');
      if (ex.ok && ex.status === 'applicable') out.push(new Map([...ex.before, ...ex.inputs, ...ex.after, ...ex.outputs].map((v) => [v.name, v.value] as [string, Value])));
    }
  }
  return out;
}

/** "step: goal: proved statement" for each proof that is false in a valid example. */
function unsound(spec: SpecDoc, topic: string): string[] {
  const an = analyseSpec(spec);
  if (an.diagnostics.some((d) => d.severity === 'error')) return [];
  const r = checkGoals(spec, an, referenceSpecOf(topic)!, goalsOf(topic)!);
  const bad: string[] = [];
  for (const [step, gs] of Object.entries(r)) {
    const proved = gs.filter((g) => !g.auto && g.evidence?.kind === 'proof');
    if (!proved.length) continue;
    const envs = examples(spec, step);
    const u = universeFor(spec, an, 1);
    for (const g of proved) {
      const d = g.evidence!.kind === 'proof' ? g.evidence!.derivation : null;
      const text = d?.kind === 'facts' ? d.conclusion : null;
      const t = text ? parseTerm(text).term : null;
      if (!t) continue;
      for (const env of envs) {
        let holds: boolean | null;
        try {
          holds = evalPred(t, env, u);
        } catch {
          holds = null; // undefined there, or names the example doesn't have
        }
        if (holds === false) bad.push(`${step}: ${g.text}: ${text}`);
      }
    }
  }
  return [...new Set(bad)];
}

const BASES: [string, string, SpecDoc][] = [
  ...TOPICS.map((t) => [t.id, 'reference', referenceSpecOf(t.id)!] as [string, string, SpecDoc]),
  ...VARIANTS.map((v) => [v.topic, v.label, variantSpec(v)] as [string, string, SpecDoc]),
];

describe('proved goals hold in every valid example', () => {
  it.each(BASES.map(([topic, label, spec]) => [`${topic}: ${label}`, topic, spec] as [string, string, SpecDoc]))(
    '%s and its mutants',
    (_, topic, spec) => {
      const found = [spec, ...mutants(spec)].flatMap((m) => unsound(m, topic));
      expect(found).toEqual([]);
    },
    120_000,
  );
});
