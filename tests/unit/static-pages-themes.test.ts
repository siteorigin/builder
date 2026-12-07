/**
 * Pages served as plain HTML from any bundled theme's sections (#3810): the generator passes the code each bundled
 * release's lock records as checked (`npm run build:packs` writes it), not a list of Foundation's own. Here the lock
 * also records a third theme, whose section is code no other theme ships.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { withoutCodeMarkers } from '../../src/main/codecheck';

/** Hero (split) as the third theme ships it: its own code, which Foundation's record does not hold. */
const signalSource = (foundation: string) => `${foundation}\n<!-- Signal's split hero -->\n`;

vi.mock('../../resources/packs.lock.json', async (importOriginal) => {
  const { readFileSync } = await import('node:fs');
  const { sha256Hex } = await import('@shared/sha256');
  const { withoutCodeMarkers: unmark } = await import('../../src/main/codecheck');
  const lock = ((await importOriginal()) as { default: { packs: Record<string, unknown> } }).default;
  const pack = JSON.parse(readFileSync('resources/packs/foundation/pack.json', 'utf8')) as {
    components: Array<{ componentId: string; source: string }>;
  };
  const source = signalSource(pack.components.find((c) => c.componentId === 'hero.split')!.source);
  const row = { check: 'static', shipped: sha256Hex(source), unmarked: sha256Hex(await unmark(source)) };
  return {
    default: { ...lock, packs: { ...lock.packs, signal: { version: '0.1.0', digest: '0'.repeat(64), staticHtml: { 'hero.split': row } } } }
  };
});

const LANDING = 'pg_landing';
const page = (id: string) => ({ kind: 'page' as const, id });
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** A plain-HTML landing page with Foundation's centred hero and a split hero whose code is `source(shipped)`. */
function landing(source: (shipped: string) => string): ProjectState {
  let s = createStarterState('business', 'Plain Studio', false);
  s = run(s, { type: 'page.create', pageId: LANDING, title: 'Landing', route: '/landing/' });
  s = run(s, { type: 'node.insert', owner: page(LANDING), componentId: 'hero.centered', index: 0 } as EditOperation);
  s = run(s, { type: 'node.insert', owner: page(LANDING), componentId: 'hero.split', index: 1 } as EditOperation);
  s = run(s, { type: 'page.update', pageId: LANDING, showHeader: false, preferStaticHtml: true });
  const split = Object.values(s.pages[LANDING].nodes).find(
    (n) => n.kind === 'instance' && s.components[n.definitionId].componentId === 'hero.split'
  ) as InstanceNode;
  const def = s.components[split.definitionId];
  return { ...s, components: { ...s.components, [def.id]: { ...def, source: source(def.source!) } } };
}

// Setup loaded the generator before this file's mock of the lock: load it again, reading the mocked lock.
let staticHtmlVerdict: typeof import('@generator/static-pages').staticHtmlVerdict;
beforeAll(async () => {
  vi.resetModules();
  ({ staticHtmlVerdict } = await import('@generator/static-pages'));
});

const blocked = (s: ProjectState) => {
  const v = staticHtmlVerdict(s, LANDING);
  return v.static ? null : v;
};

describe('plain-HTML pages from any bundled theme', () => {
  it('passes a section of another theme by the code its release records, with or without the editor’s markers', async () => {
    expect(blocked(landing((shipped) => shipped))).toBeNull();
    expect(blocked(landing(signalSource))).toBeNull();
    const marked = landing(signalSource);
    const def = Object.values(marked.components).find((c) => c.source?.includes('Signal'))!;
    const unmarked = await withoutCodeMarkers(def.source!);
    expect(unmarked).not.toBe(def.source);
    expect(blocked({ ...marked, components: { ...marked.components, [def.id]: { ...def, source: unmarked } } })).toBeNull();
  });

  it('keeps the scripts of a page with that theme’s code changed, or code no theme records', () => {
    expect(blocked(landing((shipped) => `${signalSource(shipped)}<!-- edited -->\n`))).toMatchObject({
      blocker: 'code',
      name: 'Split hero'
    });
    expect(blocked(landing((shipped) => `${shipped}\n<!-- Nobody's split hero -->\n`))).toMatchObject({ blocker: 'code' });
  });
});
