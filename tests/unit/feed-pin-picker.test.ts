/**
 * A Featured post's pinned entry in the Inspector (#3142): chosen by title from the collection's published entries,
 * with Automatic first; a pin that cannot show stays selected and says why.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryQuery } from '@shared/entry-feed';

type FeedQueryFieldProps = {
  prop: string;
  label: string;
  value: unknown;
  query: unknown;
  state: ProjectState;
  onChange: (v: string) => void;
};
interface EditorsModule {
  FeedQueryField(props: FeedQueryFieldProps): unknown;
  FEED_QUERY_PICKS: readonly string[];
}
/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const EDITORS_PATH = '../../src/renderer/src/panels/PropEditors';
let editors: EditorsModule;

beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test' }
  };
  editors = (await import(/* @vite-ignore */ EDITORS_PATH)) as EditorsModule;
});

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const post = (entryId: string, title: string, publishedAt: string, extra: Record<string, unknown> = {}): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title,
    publishedAt,
    draft: false,
    body: [`${title}.`],
    ...extra
  }) as EditOperation;

/** A blog of two published posts and a draft, with a Featured post on Home pinned to `entry`. */
function placed(entry: string) {
  let s = run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' } as EditOperation,
    post('en_kiln', 'New kiln', '2026-04-01'),
    post('en_open', 'Open studio', '2026-02-20'),
    post('en_plans', 'Secret plans', '2026-05-01', { draft: true })
  );
  const home = s.site.homePageId;
  const r = applyOperations(s, [
    { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'blog.featured', props: { entry } }
  ]);
  s = r.state;
  const n = s.pages[home].nodes[r.results[0].nodeId as string] as InstanceNode;
  return { s, def: s.components[n.definitionId], props: n.props as Record<string, unknown> };
}

const render = (entry: string) => {
  const { s, def, props } = placed(entry);
  return renderToStaticMarkup(
    createElement(editors.FeedQueryField as never, {
      prop: 'entry',
      label: 'Pinned entry',
      value: props.entry ?? '',
      query: entryQuery(def.properties, props),
      state: s,
      onChange: () => undefined
    })
  );
};
const options = (html: string) => [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1], m[2]]);

describe('the pinned entry picker', () => {
  it('is one of the feed settings chosen by name', () => {
    expect(editors.FEED_QUERY_PICKS).toContain('entry');
  });

  it('offers Automatic, then the collection’s published entries by title, never a draft', () => {
    const html = render('');
    expect(html).toContain('data-feed-pick="entry"');
    const listed = options(html);
    expect(listed[0]).toEqual(['', 'Automatic']);
    expect(listed.map(([v]) => v)).toEqual(['', 'en_kiln', 'en_open']);
    expect(listed[1][1]).toContain('New kiln');
    expect(html).not.toContain('Secret plans');
  });

  it('keeps a pin that cannot show selected, saying why', () => {
    const draft = render('en_plans');
    expect(options(draft).at(-1)).toEqual(['en_plans', '“Secret plans” (draft)']);
    expect(draft).toMatch(/<option value="en_plans" selected="">/);
    expect(draft).toContain('It cannot show here');
    const gone = render('en_gone');
    expect(options(gone).at(-1)).toEqual(['en_gone', '“en_gone” (no longer exists)']);
    expect(gone).toMatch(/<option value="en_gone" selected="">/);
    // A pin that shows says the category and tag no longer choose, and they say so too.
    const shown = render('en_open');
    expect(shown).toMatch(/<option value="en_open" selected="">/);
    expect(shown).toContain('whatever the category and tag');
    expect(shown).not.toContain('It cannot show here');
    const { s, def, props } = placed('en_open');
    const category = renderToStaticMarkup(
      createElement(editors.FeedQueryField as never, {
        prop: 'category',
        label: 'Category',
        value: '',
        query: entryQuery(def.properties, props),
        state: s,
        onChange: () => undefined
      })
    );
    expect(category).toContain('Applies only while Pinned entry is Automatic.');
  });
});
