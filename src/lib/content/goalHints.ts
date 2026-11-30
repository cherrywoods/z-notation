// Hints for the checker's automatic goals (the template goals bring their own, see
// templates/*.json). Shown below the caveat of an open goal when the student keeps
// hovering it. Z between backticks.

import type { GoalStatus } from '../z/goals';

/** The hint for an open automatic goal, or undefined for other goals. */
export function autoGoalHint(g: GoalStatus): string | undefined {
  const example = g.evidence?.kind === 'counterexample';
  if (g.auto === 'states')
    return example
      ? 'One of your invariant lines asks for more than the requirements do. Find the one this example breaks and check which requirement it comes from.'
      : 'This is checked once your state has the variables the goals above ask for.';
  if (g.auto === 'runs')
    return example
      ? 'Find the line this case breaks. It\'s either a precondition the requirements don\'t ask for, or the after-state you describe would break the invariant here.'
      : 'This is checked once your state is complete and this operation has its inputs and outputs.';
  return undefined;
}
