/**
 * The note under a synced collection's head (#1859): when the editor last brought its entries in, a failed sync since
 * then with why and when the last one succeeded, until a sync succeeds again, and a way to try again; before its first
 * sync, that it is only connected.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SourceSyncStatus } from '@shared/api';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const NOTE_PATH = '../../src/renderer/src/panels/SourceSyncNote';
type Props = {
  name: string | undefined;
  attached: boolean;
  orphaned?: boolean;
  syncing: boolean;
  status: SourceSyncStatus | undefined;
  canSync: boolean;
  missingPictures?: { records: number; titles: readonly string[] };
  cooldown?: number;
  onSync?: () => void;
};
let SourceSyncNote: FunctionComponent<Props>;
let SourceStaleBadge: FunctionComponent<{ status: SourceSyncStatus | undefined; attached: boolean }>;

beforeAll(async () => {
  ({ SourceSyncNote, SourceStaleBadge } = (await import(/* @vite-ignore */ NOTE_PATH)) as {
    SourceSyncNote: typeof SourceSyncNote;
    SourceStaleBadge: typeof SourceStaleBadge;
  });
});

const OK = '2026-11-28T09:30:00.000Z';
const FAILED = '2026-11-29T14:05:00.000Z';
const html = (p: Partial<Props>) =>
  renderToStaticMarkup(
    createElement(SourceSyncNote, {
      name: 'Stock API',
      attached: true,
      syncing: false,
      status: undefined,
      canSync: true,
      onSync: () => {},
      ...p
    })
  );
const text = (markup: string) => markup.replace(/<[^>]+>/g, '');

describe('a synced collection’s note', () => {
  it('says when its entries were last synced and what that sync changed, with Sync now still on the note (#3064)', () => {
    const m = html({ status: { lastSuccessAt: OK } });
    expect(m).toContain(`<time dateTime="${OK}">`);
    expect(text(m)).toMatch(/^Synced from Stock API: its entries are changed there\. Last synced on .+\.Sync now$/);
    expect(m).toMatch(/<button[^>]*>Sync now<\/button>/);
    expect(m).not.toMatch(/<button[^>]*disabled/);
    const counts = { created: 2, updated: 1, unchanged: 5, unpublished: 1, removed: 0, kept: 0, images: 0 };
    expect(text(html({ status: { lastSuccessAt: OK, lastCounts: counts } }))).toMatch(
      /Last synced on .+: 2 added, 1 changed, 1 made a draft; 5 unchanged\.Sync now$/
    );
    expect(
      text(html({ status: { lastSuccessAt: OK, lastCounts: { ...counts, created: 0, updated: 0, unpublished: 0, unchanged: 1 } } }))
    ).toMatch(/Last synced on .+: 1 entry unchanged\.Sync now$/);
    // A failure since keeps what the last success changed beside it.
    expect(text(html({ status: { lastSuccessAt: OK, lastCounts: counts, lastFailure: { at: FAILED, code: 'network' } } }))).toMatch(
      /The last sync that succeeded was on .+: 2 added, 1 changed, 1 made a draft; 5 unchanged\.Try again$/
    );
  });

  it('names the entries synced without a picture, from the entries, until a sync brings it (#6238)', () => {
    const counts = { created: 0, updated: 0, unchanged: 107, unpublished: 0, removed: 0, kept: 0, images: 0 };
    const one = { records: 1, titles: ['The cafe at No. 17'] };
    const m = html({ status: { lastSuccessAt: OK, lastCounts: counts }, missingPictures: one });
    expect(m).toContain('is-missing');
    expect(m).toContain('data-testid="source-sync-missing-pictures"');
    expect(text(m)).toMatch(
      /Last synced on .+: 107 entries unchanged\. “The cafe at No\. 17” was synced without a picture that could not be brought in, and is marked “Missing picture” in the list\. Each sync tries again while the source still has its record: if it is still left out, check it loads at the source and is a JPEG, PNG, WebP, GIF or AVIF image\.Sync now$/
    );
    // More than it names: how many more, all marked in the list.
    expect(text(html({ status: { lastSuccessAt: OK }, missingPictures: { records: 5, titles: ['A', 'B', 'C'] } }))).toContain(
      '“A”, “B”, “C” and 2 more were synced without pictures that could not be brought in, and are marked “Missing picture” in the list.'
    );
    // A failure since keeps them beside the last success.
    const failed = html({
      status: { lastSuccessAt: OK, lastCounts: counts, lastFailure: { at: FAILED, code: 'network' } },
      missingPictures: one
    });
    expect(failed).toContain('is-failed');
    expect(text(failed)).toMatch(
      /The last sync that succeeded was on .+: 107 entries unchanged\. “The cafe at No\. 17” was synced without/
    );
    // A first sync on this computer that failed, with no success here to show: still named, as the entries say it.
    const firstFailed = text(html({ status: { lastFailure: { at: FAILED, code: 'unapproved' } }, missingPictures: one }));
    expect(firstFailed).toMatch(/Its entries are from an earlier sync\. “The cafe at No\. 17” was synced without a picture/);
    // Opened where no sync has run (the status is this computer's): still named, as the entries say it.
    expect(text(html({ status: undefined, missingPictures: one }))).toMatch(
      /^Synced from Stock API: its entries are changed there\. “The cafe at No\. 17” was synced without a picture/
    );
    // Without any, the note is the plain one; a collection only connected has no entries to name.
    const plain = html({ status: { lastSuccessAt: OK, lastCounts: counts } });
    expect(plain).not.toContain('is-missing');
    expect(plain).not.toContain('Missing picture');
    expect(html({ attached: false, missingPictures: one })).not.toContain('Missing picture');
  });

  it('keeps a failed sync, why it failed and when the last one succeeded, with a way to try again', () => {
    const m = html({ status: { lastSuccessAt: OK, lastFailure: { at: FAILED, code: 'network' } } });
    expect(m).toContain('is-failed');
    expect(m).toContain(`<time dateTime="${FAILED}">`);
    expect(m).toContain(`<time dateTime="${OK}">`);
    expect(text(m)).toMatch(
      /^The last sync from Stock API failed on .+\. The source could not be reached, or did not send its records\. The last sync that succeeded was on .+\.Try again$/
    );
  });

  it('says a sync that found no records was held back, and that its entries stayed (#6231)', () => {
    expect(text(html({ status: { lastSuccessAt: OK, lastFailure: { at: FAILED, code: 'no-records' } } }))).toMatch(
      /^The last sync from Stock API was held back on .+\. It sent no records, so the entries it brought before were kept\. The last sync that succeeded was on .+\.Try again$/
    );
  });

  it('says a failure with no success behind it, and a code it has no words for as a read that failed', () => {
    expect(text(html({ status: { lastFailure: { at: FAILED, code: 'something-new' } } }))).toContain(
      'The source could not be read. Its entries are from an earlier sync.'
    );
    // Connected, its first sync failed: it has nothing from the source yet.
    expect(text(html({ attached: false, status: { lastFailure: { at: FAILED, code: 'unapproved' } } }))).toMatch(
      /^The first sync from Stock API failed on .+\. Its settings need saving again in Source settings before it signs in\. It has no entries from the source yet\.Try again$/
    );
  });

  it('stacks the sync button below the note’s words so they keep its width, failed or not (#3187, #6174)', () => {
    const css = readFileSync(resolve('src/renderer/src/panels/PostsPanel.css'), 'utf8');
    expect(css).toMatch(/\.posts-source-note\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.posts-source-note > \.posts-source-text\s*\{[^}]*flex:\s*1 1 calc\(100% -/);
  });

  it('asks for a first sync of a source only connected, and says so while one runs', () => {
    expect(text(html({ attached: false }))).toBe('Connected to Stock API. Its entries come in with its first sync.Sync now');
    expect(text(html({ syncing: true, status: { lastFailure: { at: FAILED, code: 'network' } } }))).toBe('Syncing from Stock API…');
  });

  it('says an orphaned collection can only be detached, with no sync status or retry', () => {
    const m = html({ name: undefined, orphaned: true, status: undefined, onSync: undefined });
    expect(text(m)).toBe('The source these entries were synced from is no longer in the project. Detach the collection to edit them here.');
    expect(m).not.toContain('<button');
  });

  it('counts down the seconds before it may sync again, and waits till then (#4558)', () => {
    const m = html({ status: { lastSuccessAt: OK }, cooldown: 24 });
    expect(m).toMatch(/<button[^>]*disabled=""[^>]*>Sync again in 24 seconds<\/button>/);
    expect(text(html({ status: { lastSuccessAt: OK }, cooldown: 1 }))).toMatch(/Sync again in 1 second$/);
    expect(text(html({ status: { lastSuccessAt: OK, lastFailure: { at: FAILED, code: 'network' } }, cooldown: 0 }))).toMatch(/Try again$/);
  });

  it('offers no retry where the project cannot sync, and holds it while another sync runs', () => {
    const failed: SourceSyncStatus = { lastFailure: { at: FAILED, code: 'network' } };
    expect(html({ status: failed, onSync: undefined })).not.toContain('<button');
    expect(html({ status: failed, canSync: false })).toMatch(/<button[^>]*disabled=""/);
  });
});

describe('a synced collection’s Not updated badge (#4558)', () => {
  const badge = (status: SourceSyncStatus | undefined, attached = true) =>
    renderToStaticMarkup(createElement(SourceStaleBadge, { status, attached }));

  it('shows while its last sync failed, saying when it last synced and why the sync since failed', () => {
    const m = badge({ lastSuccessAt: OK, lastFailure: { at: FAILED, code: 'network' } });
    expect(text(m)).toBe('Not updated');
    expect(m).toContain('tabindex="0"');
    expect(m).toMatch(
      /aria-description="Last synced on [^"]+\. The sync on [^"]+ failed\. The source could not be reached, or did not send its records\."/
    );
    expect(badge({ lastSuccessAt: OK, lastFailure: { at: FAILED, code: 'no-records' } })).toMatch(
      /The sync on [^"]+ was held back\. It sent no records, so the entries it brought before were kept\."/
    );
    expect(badge({ lastFailure: { at: FAILED, code: 'auth' } })).toMatch(
      /aria-description="Its entries are from an earlier sync\. The sync on [^"]+ failed\. The source refused its credentials\."/
    );
  });

  it('is not there once a sync succeeds, nor for a collection only connected', () => {
    expect(badge({ lastSuccessAt: OK })).toBe('');
    expect(badge(undefined)).toBe('');
    expect(badge({ lastFailure: { at: FAILED, code: 'network' } }, false)).toBe('');
  });
});
