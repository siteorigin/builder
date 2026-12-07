// Which language the Inspector's prose fields are typed in (#2215): the selection's page, its header version, or the
// site's for what pages of every language share.
import { beforeAll, describe, expect, it } from 'vitest';
import type { ElementRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const CONTENT_LANGUAGE_PATH = '../../src/renderer/src/lib/content-language';
type Of = (
  state: Pick<ProjectState, 'site' | 'pages'>,
  selection: ElementRef | null,
  pageId: string | null,
  everywhere?: boolean
) => { lang: string; dir: string };
let contentLanguageOf: Of;
beforeAll(async () => {
  ({ contentLanguageOf } = (await import(/* @vite-ignore */ CONTENT_LANGUAGE_PATH)) as { contentLanguageOf: Of });
});

function project() {
  const s0 = createStarterState('business', 'Test Studio', false);
  const r = applyOperations(s0, [
    { type: 'page.create', pageId: 'pg_ar', title: 'من نحن', route: '/ar/' },
    { type: 'page.update', pageId: 'pg_ar', language: 'ar' },
    { type: 'shell.localize', part: 'header', language: 'ar' }
  ]);
  const arHeader = (r.results[2] as { nodeIds: string[] }).nodeIds[0];
  return {
    state: r.state,
    home: r.state.site.homePageId,
    arHeader,
    sharedHeader: r.state.site.shell.header.rootIds.find((id) => id !== arHeader)!
  };
}

describe('the language of what the Inspector shows (#2215)', () => {
  const { state, home, arHeader, sharedHeader } = project();
  const on = (kind: ElementRef['owner']['kind'], id: string, nodeId = 'n', instancePath: string[] = []): ElementRef => ({
    owner: { kind, id },
    instancePath,
    nodeId
  });
  const ar = { lang: 'ar', dir: 'rtl' };
  const en = { lang: 'en', dir: 'ltr' };

  it('is the selection’s page’s, whichever page the canvas shows, and the page shown with nothing selected', () => {
    expect(contentLanguageOf(state, on('page', 'pg_ar'), home)).toEqual(ar);
    expect(contentLanguageOf(state, on('page', home), 'pg_ar')).toEqual(en);
    expect(contentLanguageOf(state, null, 'pg_ar')).toEqual(ar);
    expect(contentLanguageOf(state, null, null)).toEqual(en);
    // A page in the site's language runs the way the site chose.
    expect(contentLanguageOf({ ...state, site: { ...state.site, direction: 'rtl' } }, on('page', home), home)).toEqual({
      lang: 'en',
      dir: 'rtl'
    });
  });

  it('is a header version’s own language, for its part and anything inside a placement in it', () => {
    expect(contentLanguageOf(state, on('shell', 'header', arHeader), 'pg_ar')).toEqual(ar);
    expect(contentLanguageOf(state, on('shell', 'header', 'inner', [arHeader]), 'pg_ar')).toEqual(ar);
    expect(contentLanguageOf(state, on('shell', 'header', sharedHeader), 'pg_ar')).toEqual(en);
  });

  it('is the site’s for what pages of every language share: a design, a layout, or a component edited everywhere', () => {
    expect(contentLanguageOf(state, on('component', 'def'), 'pg_ar')).toEqual(en);
    expect(contentLanguageOf(state, on('template', 'posts'), 'pg_ar')).toEqual(en);
    expect(contentLanguageOf(state, on('page', 'pg_ar'), 'pg_ar', true)).toEqual(en);
  });
});
