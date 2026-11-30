// Correct solutions written differently from the references, the way students write
// them: functions to sets instead of relations, the inverse relation, ∀-style
// invariants, pointwise updates, outputs by application. Every goal must be achieved,
// and as many as possible with a proof (a hollow "held in the examples" mark on a
// correct solution is what this file keeps rare).

import { describe, expect, it } from 'vitest';
import { goalsOf, referenceSpecOf } from '../spec/topics';
import { checkGoals, type GoalStatus } from './goals';
import { analyseSpec } from './index';
import { VARIANTS, variantSpec, type Variant } from './testing/variants';

/** Each goal as `step: text` with its mark: ✓ proved or stated, ○ only in examples, · not achieved. */
export function marks(v: Variant): string[] {
  const spec = variantSpec(v);
  const an = analyseSpec(spec);
  const r = checkGoals(spec, an, referenceSpecOf(v.topic)!, goalsOf(v.topic)!);
  const mark = (g: GoalStatus) => (!g.achieved ? '·' : g.evidence?.kind === 'examples' ? '○' : '✓');
  return Object.entries(r).flatMap(([step, gs]) => gs.map((g) => `${mark(g)} ${step}: ${g.text}`));
}

/**
 * Goals that stay "held in the examples" (hollow) on a correct solution, and why.
 * Keep this list short: each entry is a proof the engine can't find (yet).
 */
const HOLLOW: Record<string, string[]> = {
  // A function to sets has two readings as a relation (x ↦ ∅, or no x at all), so the
  // student's lines can't be put into the reference's terms: checked on examples.
  'medication: functions to sets of drugs': ['op-view-prescriptions: Runs whenever it should', 'op-prescribe: Runs whenever it should'],
  'access-control: functions to sets of roles': ['op-list-permissions: Runs whenever it should', 'op-assign-role: Runs whenever it should'],
};

describe('correct solutions written differently', () => {
  it.each(VARIANTS.map((v) => [`${v.topic}: ${v.label}`, v] as [string, Variant]))('%s', (name, v) => {
    expect(analyseSpec(variantSpec(v)).diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
    const m = marks(v);
    expect(m.filter((x) => x.startsWith('·'))).toEqual([]);
    expect(m.filter((x) => x.startsWith('○')).map((x) => x.slice(2))).toEqual(HOLLOW[name] ?? []);
  });
});
