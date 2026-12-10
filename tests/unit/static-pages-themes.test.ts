/**
 * Pages served as plain HTML from any theme's sections (#3810, #4980): the generator passes the code each loaded
 * release records as checked in its `pack.json`, not a list of Foundation's own, and takes that record only from a
 * release the app ships or one SiteOrigin signed. Here a third theme records its own section, code no other theme ships.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { ThemePack } from '@catalogue/pack';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { staticHtmlVerdict } from '@generator/static-pages';
import { sha256Hex } from '@shared/sha256';
import { withoutCodeMarkers } from '../../src/main/codecheck';
import { restorePacks } from './fixtures/packs';

/** Hero (split) as the third theme ships it: its own code, which Foundation's record does not hold. */
const signalSource = (foundation: string) => `${foundation}\n<!-- Signal's split hero -->\n`;

/** The third theme, loaded from `where`, recording its split hero as checked. */
let signal: (where: Pick<ThemePack, 'source' | 'signed'>) => ThemePack;
let releases: ThemePack[];
/** The third theme's split hero without the editor's markers. */
let unmarkedSignal: string;
beforeAll(async () => {
  releases = listThemes();
  const foundation = findTheme('foundation')!;
  const source = signalSource(foundation.components.find((c) => c.componentId === 'hero.split')!.source!);
  unmarkedSignal = await withoutCodeMarkers(source);
  expect(unmarkedSignal).not.toBe(source);
  const row = { check: 'static' as const, shipped: sha256Hex(source), unmarked: sha256Hex(unmarkedSignal) };
  signal = (where) => ({
    ...foundation,
    id: 'signal',
    name: 'Signal',
    devOnly: undefined,
    digest: '0'.repeat(64),
    source: where.source,
    // Foundation's committed release is signed (#5459): Signal is signed only where a case says so.
    signed: where.signed ? true : undefined,
    staticHtml: { 'hero.split': row }
  });
  registerPacks([...releases, signal({ source: 'bundled' })]);
});
afterAll(() => restorePacks());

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

const blocked = (s: ProjectState) => {
  const v = staticHtmlVerdict(s, LANDING);
  return v.static ? null : v;
};

describe('plain-HTML pages from any theme whose word the app takes', () => {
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

  it('passes a site’s own theme’s section by the record of its SiteOrigin-signed installed release, never an unsigned or development one’s', () => {
    const onSignal = (state: ProjectState): ProjectState => ({ ...state, site: { ...state.site, themeId: 'signal' } });
    const page = onSignal(landing(signalSource));
    try {
      registerPacks([...releases, signal({ source: 'user', signed: true })]);
      expect(blocked(page)).toBeNull();
      // As both exports ship it, without the editor's markers, too.
      const def = Object.values(page.components).find((c) => c.source?.includes('Signal'))!;
      expect(blocked({ ...page, components: { ...page.components, [def.id]: { ...def, source: unmarkedSignal } } })).toBeNull();
      // Only the site's own theme's: the same signed release vouches for nothing on a site made with Foundation, as
      // the standalone sync, which has only the shipped themes and the site's own, would not either.
      expect(blocked(landing(signalSource))).toMatchObject({ blocker: 'code', name: 'Split hero' });
      // An unsigned installed release claims the same record, and its pages keep their scripts.
      registerPacks([...releases, signal({ source: 'user' })]);
      expect(blocked(page)).toMatchObject({ blocker: 'code', name: 'Split hero' });
      // So does a theme author's development release, trusted for its own code but not for plain HTML.
      registerPacks([...releases, signal({ source: 'dev' })]);
      expect(blocked(page)).toMatchObject({ blocker: 'code', name: 'Split hero' });
      // Foundation's own sections still pass by its record, whichever theme the site is made with.
      expect(blocked(onSignal(landing((shipped) => shipped)))).toBeNull();
    } finally {
      registerPacks([...releases, signal({ source: 'bundled' })]);
    }
  });

  it('passes nothing once no loaded release records the code: the record is the loaded releases’, not a list kept here', () => {
    try {
      registerPacks(releases.map((p) => ({ ...p, staticHtml: undefined })));
      expect(blocked(landing((shipped) => shipped))).toMatchObject({ blocker: 'code' });
    } finally {
      registerPacks([...releases, signal({ source: 'bundled' })]);
    }
  });
});
