/**
 * A starting point without covers, drawn as its pages (StarterPicture.tsx): only the blank site, or a page with nothing
 * on it, is pictured as the empty page waiting for its first section (#5895).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PackTree, SiteKit } from '@catalogue/content';
import type { ThemePack } from '@catalogue/pack';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PICTURE_PATH = '../../src/renderer/src/components/StarterPicture';
const EMPTY = 'Your first section';
type Props = { starter: string; siteName: string; themeId: string; covers: readonly unknown[]; homeOnly?: boolean };
let StarterPicture: FunctionComponent<Props>;
let original: ThemePack;
let before: ThemePack[];

/** Foundation with a Journal kit whose Home is `tree`, as a release that carries no covers has it. */
const install = (tree: PackTree, extra: Partial<ThemePack> = {}, others: object[] = []) => {
  const journal = original.siteKits!.find((k) => k.id === 'journal')!;
  const kit = { ...journal, covers: undefined, pages: [{ key: 'home', title: 'Home', route: '/', tree }, ...others] } as SiteKit;
  registerPacks([{ ...original, ...extra, siteKits: [kit] }, ...before.slice(1)]);
};
const draw = (starter: string, homeOnly = true) =>
  renderToStaticMarkup(createElement(StarterPicture, { starter, siteName: 'Harbour $& Co', themeId: 'foundation', covers: [], homeOnly }));
const elements = {
  rootIds: ['story'],
  nodes: {
    story: { id: 'story', kind: 'element', tag: 'section', children: ['title', 'picture'] },
    title: { id: 'title', kind: 'text', tag: 'h1', text: 'Notes from {siteName}' },
    picture: { id: 'picture', kind: 'image', image: { $item: 'featuredImage' } }
  }
} as unknown as PackTree;

beforeAll(async () => {
  original = getTheme('foundation');
  before = [original, ...listThemes().filter((t) => t.id !== original.id)];
  ({ StarterPicture } = (await import(/* @vite-ignore */ PICTURE_PATH)) as { StarterPicture: typeof StarterPicture });
});
afterAll(() => registerPacks(before));

describe('a kit without covers', () => {
  it('whose Home is built from basic elements shows what it holds, on a card and as its pages', () => {
    install(elements);
    for (const homeOnly of [true, false]) {
      const html = draw('journal', homeOnly);
      expect(html).toContain('Notes from Harbour $&amp; Co');
      expect(html).toContain('mark picture');
      expect(html).not.toContain(EMPTY);
    }
    // Nothing is fetched for a sketch, so the card isn't held as loading.
    expect(draw('journal')).not.toContain('data-loading');
  });

  it('whose sections have no thumbnails still shows sections', () => {
    install({ rootIds: ['a'], nodes: { a: { id: 'a', kind: 'instance', componentId: 'cta.banner', props: {} } } } as unknown as PackTree, {
      previews: undefined
    });
    const html = draw('journal');
    expect(html).toContain('sheet-sketch');
    expect(html).not.toContain(EMPTY);
  });

  it('whose Home holds nothing a sketch can show still looks filled', () => {
    install({ rootIds: ['s'], nodes: { s: { id: 's', kind: 'element', tag: 'section', children: [] } } } as unknown as PackTree);
    const html = draw('journal');
    expect(html).toContain('mark heading');
    expect(html).not.toContain(EMPTY);
  });

  it('is the empty page only where its Home holds nothing, as the blank site is', () => {
    install({ rootIds: [], nodes: {} });
    expect(draw('journal')).toContain(EMPTY);
    expect(draw('blank')).toContain(EMPTY);
    // Its one page has no menu to itself (#6866).
    expect(draw('blank')).not.toContain('Home');
    // A card's one picture is then of a page the kit fills; the pages drawn together still show Home as it is.
    install({ rootIds: [], nodes: {} }, {}, [{ key: 'about', title: 'About', route: '/about/', tree: elements }]);
    expect(draw('journal')).not.toContain(EMPTY);
    expect(draw('journal')).toContain('Notes from');
    expect(draw('journal', false)).toContain(EMPTY);
    expect(draw('journal', false)).toContain('Notes from');
  });
});
