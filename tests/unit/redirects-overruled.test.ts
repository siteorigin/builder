/**
 * An old address something else has now (#6014): a tag renamed and its old name used again gives the old address to the
 * new tag's archive. The Redirects list, Test an address, what the website is built with and what changed since the last
 * publish agree on which of the two visitors get, as entries are filed there, made drafts and restored.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { publishedState, websiteRedirects } from '@engine/published-state';
import { generateProject } from '@generator/index';
import { generateHostRedirects, generateHtaccess } from '@generator/host-redirects';
import { createRedirectTracer } from '@generator/redirect-trace';
import { holderName } from '@shared/redirects';
import { withPublished } from '@shared/published';
import { deliveredEntries } from '@shared/collections';
import { deliveredArchives } from '@shared/archives';
import { changedParts } from '../../src/renderer/src/lib/published-changes';
import { unexportedSentences } from '../../src/renderer/src/lib/unexported';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }));
const { unexportedChanges, websitePrint, websitePrintFor } = await import('../../src/main/later-edits');
const { printDigest, samePrint } = await import('../../src/main/editorial/deploy');

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PANEL_PATH = '../../src/renderer/src/panels/RedirectsManager';
let RedirectsFields: (props: { state: ProjectState; problems: [] }) => ReturnType<typeof createElement>;
beforeAll(async () => {
  ({ RedirectsFields } = (await import(/* @vite-ignore */ PANEL_PATH)) as { RedirectsFields: typeof RedirectsFields });
});

const run = (s: ProjectState, ...ops: EditOperation[]) => ops.reduce((was, op) => applyOperations(was, [op]).state, s);
const exported = (s: ProjectState): ProjectState => {
  const live = publishedState(s);
  return { ...s, published: withPublished(s.published, live, deliveredEntries(live), deliveredArchives(live)) ?? s.published };
};
const entry = (entryId: string, over: Record<string, unknown>) =>
  ({ type: 'entry.update', collectionId: 'posts', entryId, ...over }) as EditOperation;
const CITY = '/blog/tag/city/';
const MAIN = '/blog/tag/main-gallery/';

/** City published, renamed to Main Gallery and published again, then a new City nothing is filed under. */
function reused(): ProjectState {
  const post = (entryId: string, title: string, tags: string[]) =>
    ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId,
      title,
      publishedAt: '2026-04-01',
      draft: false,
      body: [`${title}.`],
      terms: { tags }
    }) as EditOperation;
  const s = run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'City' },
    post('en_show', 'Show', ['city']),
    post('en_directions', 'Directions', [])
  );
  return run(
    exported(
      run(exported(s), { type: 'collection.renameTerm', collectionId: 'posts', taxonomyId: 'tags', termId: 'city', label: 'Main Gallery' })
    ),
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'City' }
  );
}
const assigned = (s: ProjectState) => run(s, entry('en_directions', { terms: { tags: ['city'] } }));

/** The words of the list's row for an old address. */
const rowText = (state: ProjectState, from: string) =>
  renderToStaticMarkup(createElement(RedirectsFields, { state, problems: [] }))
    .split('data-row="')
    .find((part) => part.startsWith(`${from}"`))!
    .replace(/<button.*$/s, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ');

/**
 * Where City's address sends visitors (null: its own archive, listing Directions), asked of the list, the tester and the
 * files the website is built with, which must all say the same.
 */
function redirects(s: ProjectState): string | null {
  const live = publishedState(s);
  const trace = createRedirectTracer(s)(CITY)!;
  const to = websiteRedirects(s).live.find((r) => r.from === CITY)?.to ?? null;
  const page = generateProject(live).get('src/routes/blog/tag/city/+page.svelte')!;
  const hosts = [generateHostRedirects(live) ?? '', generateHtaccess(live) ?? ''];
  expect(rowText(s, CITY).includes('Not in use')).toBe(to === null);
  if (to === null) {
    expect(trace).toMatchObject({ hops: [], end: { kind: 'archive', to: CITY } });
    expect(page).toContain('Directions');
    for (const rules of hosts) expect(rules).not.toContain('blog/tag/city');
  } else {
    expect(trace).toMatchObject({ hops: [{ from: CITY, to }], landing: to, temporary: false });
    expect(page).toContain(to);
    expect(page).not.toContain('Directions');
    expect(hosts[0]).toContain(`${CITY} ${to} 301`);
    expect(hosts[1]).toContain('blog/tag/city');
  }
  return to;
}

describe('a tag using an old tag’s address again', () => {
  it('leaves the redirect working until a published post is filed under it, and again once none is', () => {
    const s = reused();
    expect(redirects(s)).toBe(MAIN);
    expect(rowText(s, CITY)).toContain('Recorded when it moved, permanent (301)');
    const taken = assigned(s);
    expect(redirects(taken)).toBeNull();
    const drafted = run(taken, entry('en_directions', { draft: true }));
    expect(redirects(drafted)).toBe(MAIN);
    expect(redirects(run(drafted, entry('en_directions', { draft: false })))).toBeNull();
    expect(redirects(run(taken, entry('en_directions', { terms: { tags: [] } })))).toBe(MAIN);
  });

  it('says in the list what visitors see there and why, never promising a redirect', () => {
    const text = rowText(assigned(reused()), CITY);
    expect(text).toContain('would send visitors to');
    expect(text).toContain(
      'Not in use: visitors see the “City” archive of Posts at this address, which takes precedence. The redirect stays saved for when nothing else is here.'
    );
    expect(text).toMatch(/permanent \(301\) when in use/);
    // The redirect is kept for when the address is free, so it is no fault.
    expect(validateState(assigned(reused())).filter((d) => d.code.startsWith('REDIRECT'))).toEqual([]);
  });

  it('is said before the next publish, once', () => {
    const before = websitePrint(reused());
    const after = assigned(reused());
    const changes = unexportedChanges(before, websitePrint(after))!;
    expect(changes.shared).toContainEqual({ kind: 'address', route: CITY, name: 'the “City” archive of Posts' });
    expect(changedParts(changes)[0]).toEqual({
      key: `address:${CITY}`,
      label: CITY,
      kind: 'Visitors see the “City” archive of Posts here, not its redirect',
      target: { kind: 'redirect', from: CITY }
    });
    expect(unexportedSentences({ ...changes, path: '/out', format: 'folder', exportedAt: '2026-12-01T10:00:00.000Z' }).changed).toMatch(
      /^Changed since then: what visitors see at \/blog\/tag\/city\/ \(the “City” archive of Posts, not its redirect\)/
    );
    // Published so, the next change does not say it again.
    const later = run(after, entry('en_show', { title: 'Showing' }));
    expect(unexportedChanges(websitePrint(after), websitePrint(later))!.shared).toEqual([]);
    // Nothing filed there any more: the address redirects again, which is no takeover.
    expect(unexportedChanges(websitePrint(after), before)!.shared.filter((p) => p.kind === 'address')).toEqual([]);
  });

  it('is said when only the day gives the new tag its archive, with nothing edited', async () => {
    const s = run(
      assigned(reused()),
      { type: 'collection.update', collectionId: 'posts', fields: { on: { type: 'date', label: 'On' } } } as unknown as EditOperation,
      entry('en_show', { values: { on: '2026-03-01' } }),
      entry('en_directions', { values: { on: '2026-03-10' } }),
      { type: 'collection.update', collectionId: 'posts', archiveDates: { field: 'field.on', show: 'past' } } as unknown as EditOperation
    );
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 2, 10, 12));
      expect(redirects(s)).toBe(MAIN);
      const then = websitePrint(s);
      expect(unexportedChanges(then, websitePrint(s))).toBeNull();
      vi.setSystemTime(new Date(2026, 2, 11, 12));
      expect(redirects(s)).toBeNull();
      const now = websitePrint(s);
      // As a preview built the day before has it (#6977), however often the two are asked in turn.
      for (let i = 0; i < 2; i++) {
        expect(websitePrintFor(s, '2026-03-10', new Date(2026, 2, 10, 12).getTime())).toEqual(then);
        expect(websitePrint(s)).toEqual(now);
      }
      expect(unexportedChanges(then, now)).toEqual({
        pages: [],
        entries: [],
        shared: [{ kind: 'address', route: CITY, name: 'the “City” archive of Posts' }]
      });
      // Given back on another day, it is no takeover; and the project is the same one throughout.
      expect(unexportedChanges(now, then)).toBeNull();
      expect(samePrint(then, now)).toBe(true);
      expect(await printDigest(then)).toBe(await printDigest(now));
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing while the website is a holding page, which answers every address', () => {
    const held = (s: ProjectState) => run(s, { type: 'site.update', visibility: 'coming-soon' } as EditOperation);
    const before = websitePrint(held(reused()));
    const after = websitePrint(held(assigned(reused())));
    expect(unexportedChanges(before, after)!.shared.filter((p) => p.kind === 'address')).toEqual([]);
    // Opened to visitors, the address is taken over with it.
    expect(unexportedChanges(after, websitePrint(assigned(reused())))!.shared).toContainEqual(
      expect.objectContaining({ kind: 'address', route: CITY })
    );
  });

  it('takes over only the pages the new archive has', () => {
    const later = `${CITY}page/2/`;
    const s = structuredClone(assigned(reused()));
    s.site.redirects!.push({ from: later, to: MAIN, archiveOf: 'posts', grouping: 'tags' });
    const { live, overruled } = websiteRedirects(s);
    expect(live.map((r) => [r.from, r.to])).toEqual([[later, MAIN]]);
    expect(overruled.map((o) => o.from)).toEqual([CITY]);
    expect(rowText(s, later)).not.toContain('Not in use');
    // Once it has a second page too, that is named as such.
    const two = run(
      s,
      { type: 'collection.update', collectionId: 'posts', pageSize: 1 } as EditOperation,
      entry('en_show', { terms: { tags: ['city', 'main-gallery'] } })
    );
    expect(rowText(two, later)).toContain('visitors see page 2 of the “City” archive of Posts at this address');
  });
});

describe('what else can have an old address', () => {
  const withRedirects = (s: ProjectState, redirects: ProjectState['site']['redirects']): ProjectState => ({
    ...s,
    site: { ...s.site, redirects }
  });

  it('names a published entry, and a draft one that keeps visitors from finding anything', () => {
    const s = withRedirects(reused(), [{ from: '/blog/directions/', to: '/about/', custom: true }]);
    expect(rowText(s, '/blog/directions/')).toContain('Not in use: visitors see “Directions” at this address');
    const drafted = run(s, entry('en_directions', { draft: true }));
    expect(rowText(drafted, '/blog/directions/')).toContain(
      'Not in use: the draft “Directions” has this address, so visitors see the not-found page'
    );
    expect(createRedirectTracer(drafted)('/blog/directions/')).toMatchObject({ hops: [], end: { kind: 'entry', draft: true } });
    expect(Object.keys(websitePrint(drafted)).filter((k) => k.startsWith('taken:'))).toEqual([]);
    const scheduled = run(s, entry('en_directions', { draft: false, publishAt: '2999-01-01T09:00:00.000Z' }));
    expect(rowText(scheduled, '/blog/directions/')).toMatch(
      /Not in use: “Directions” is scheduled at this address, so visitors see the not-found page until the first publish after .*2999/
    );
  });

  it('gives the address back to an archive where the redirect there leads to a draft page', () => {
    const s = withRedirects(
      run(
        reused(),
        { type: 'page.create', pageId: 'pg_draft01', title: 'Plans' },
        { type: 'page.update', pageId: 'pg_draft01', draft: true }
      ),
      [{ from: '/blog/', pageId: 'pg_draft01', custom: true }]
    );
    expect(createRedirectTracer(s)('/blog/')).toMatchObject({ hops: [], end: { kind: 'archive', to: '/blog/' } });
    const { live, overruled } = websiteRedirects(s);
    expect(live).toEqual([]);
    expect(overruled.map((o) => [o.from, holderName(s, o.by)])).toEqual([['/blog/', 'the index of Posts']]);
    expect(rowText(s, '/blog/')).toContain('Not in use: visitors see the index of Posts');
    // With no archive there, it waits for the draft as any other does.
    const away = withRedirects(s, [{ from: '/old-plans/', pageId: 'pg_draft01', custom: true }]);
    expect(createRedirectTracer(away)('/old-plans/')).toMatchObject({ end: { kind: 'page', draft: true } });
    expect(websiteRedirects(away).overruled).toEqual([]);
  });

  it('sends another old address leading there to what has it now', () => {
    const s = run(assigned(reused()), { type: 'redirect.add', from: '/old-city/', to: CITY });
    expect(websiteRedirects(s).live.map((r) => [r.from, r.to, r.hops])).toContainEqual(['/old-city/', CITY, 0]);
  });
});
