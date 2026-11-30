// Every template must analyse without errors — both as shown to students (hidden
// lines removed) and as the full intended spec (hidden lines included).
import { describe, expect, it } from 'vitest';
import { analyseSpec } from '../z/index';
import { TOPICS, createSpec } from './topics';
import type { SpecDoc } from './model';
import { visibleDiagnostics } from './helpers';

const raw = import.meta.glob('/templates/*.json', { eager: true, import: 'default' }) as Record<string, any>;

function fullSpec(id: string): SpecDoc {
  const t = Object.entries(raw).find(([p]) => p.endsWith(`/${id}.json`))![1];
  const spec = createSpec(id);
  const all = (lines: { text: string }[] = []) => lines.map((l) => l.text).join('\n');
  spec.given = `[${t.givenSets.map((g: { name: string }) => g.name).join(', ')}]`;
  spec.state.decls = all(t.state.declarations);
  spec.state.preds = all(t.state.predicates);
  if (spec.init && t.init) {
    spec.init.decls = all(t.init.declarations);
    spec.init.preds = all(t.init.predicates);
  }
  t.operations.forEach((op: any, i: number) => {
    spec.operations[i].decls = all(op.declarations);
    spec.operations[i].preds = all(op.predicates);
  });
  return spec;
}

const errorsOf = (spec: SpecDoc) =>
  visibleDiagnostics(spec, analyseSpec(spec).diagnostics)
    .filter((d) => d.severity === 'error')
    .map((d) => `${d.section.schemaId}:${d.section.part} ${d.message}`);

describe('templates', () => {
  it('there are ten', () => expect(TOPICS.length).toBe(10));
  for (const t of TOPICS) {
    it(`${t.id}: bare start shows no errors`, () => expect(errorsOf(createSpec(t.id))).toEqual([]));
    it(`${t.id}: full spec has no errors`, () => expect(errorsOf(fullSpec(t.id))).toEqual([]));
    it(`${t.id}: every goal has a hint`, () => {
      const g = Object.entries(raw).find(([p]) => p.endsWith(`/${t.id}.json`))![1].goals;
      const all: { text: string; hint?: string }[] = [g.types, g.state, g.init, ...Object.values(g.ops ?? {})].flat().filter(Boolean);
      for (const goal of all) {
        expect(goal.hint, goal.text).toBeTruthy();
        // Z snippets between backticks come in pairs
        expect(goal.hint!.split('`').length % 2, goal.hint).toBe(1);
      }
    });
  }
});
