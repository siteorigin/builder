/**
 * What the WordPress imports could not bring, as the migration scorecard lists it (#5797): each page and entry with its
 * shortcodes or its missing pictures and files, from a migration record, and no list at all when nothing was lost.
 * Marking one, and going to it, is tested in a real browser (wordpress-migration-health-browser.test.ts).
 */
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import {
  migrationCleanup,
  type MigrationCleanup,
  type MigrationCleanupRow,
  type WordpressMigrationItem
} from '@shared/wordpress-migration';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PATH = '../../src/renderer/src/panels/health/MigrationCleanup';
let Cleanup: FunctionComponent<{ rows: MigrationCleanupRow[]; readOnly: boolean; said: () => void; leaving: () => void }>;
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test' }
  };
  ({ MigrationCleanup: Cleanup } = (await import(/* @vite-ignore */ PATH)) as { MigrationCleanup: typeof Cleanup });
}, 60_000);

const start = createStarterState('business', 'Harbour Pottery', false);
const home = { kind: 'page' as const, pageId: start.site.homePageId };
const rowsOf = (items: WordpressMigrationItem[], resolved: MigrationCleanup[]) =>
  migrationCleanup(
    applyOperations(start, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'Kiln day', draft: false },
      {
        type: 'wordpressMigration.record',
        batch: {
          id: 'wm_aaaa1111',
          importedAt: '2026-12-01T10:00:00.000Z',
          items,
          urls: [{ kind: 'page', from: '/', status: 'matched', to: '/' }]
        }
      } as EditOperation,
      ...resolved.map((what): EditOperation => ({
        type: 'wordpressMigration.resolve',
        batchId: 'wm_aaaa1111',
        key: items[0].key,
        what,
        resolved: true
      }))
    ]).state
  );
/** The list as it reads, its markup taken out. */
const shown = (items: WordpressMigrationItem[], { readOnly = false, resolved = [] as MigrationCleanup[] } = {}) =>
  renderToStaticMarkup(createElement(Cleanup, { rows: rowsOf(items, resolved), readOnly, said: () => {}, leaving: () => {} }));
const words = (html: string) =>
  html
    .replace(/<svg.*?<\/svg>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'");

describe('what a WordPress import could not bring, in its scorecard (#5797)', () => {
  it('names each page’s and entry’s shortcodes, pictures and files, with the way to it and its mark', () => {
    const html = shown([
      { key: 'wp:2', target: home, seo: {}, shortcodes: ['contact-form-7', 'gallery'] },
      {
        key: 'wp:3',
        target: { kind: 'entry', collectionId: 'posts', entryId: 'en_kiln' },
        seo: {},
        shortcodes: ['map'],
        missing: [
          { ref: 'attachment:42', reason: 'missing' },
          { ref: 'https://old.example/kiln.jpg', reason: 'download-failed' },
          { ref: 'prices.pdf', reason: 'not-found', file: true }
        ]
      }
    ]);
    const text = words(html);
    expect(html.match(/class="health-row/g)).toHaveLength(3);
    expect(text).toContain('To do 3');
    expect(text).toContain('Resolved 0');
    expect(text).toContain('Lost the shortcodes [contact-form-7], [gallery].');
    expect(text).toContain('Kiln day EntryLost the shortcode [map].');
    expect(text).toContain('2 pictures and 1 file are missing.');
    expect(text).toContain('Its featured picture (attachment 42) was not included in the import.');
    expect(text).toContain('https://old.example/kiln.jpg could not be downloaded.');
    expect(text).toContain('prices.pdf was not among the import’s files.');
    expect(text).toContain('Some pictures or files couldn’t be brought');
    expect(text.match(/Open page/g)).toHaveLength(1);
    expect(text.match(/Open entry/g)).toHaveLength(2);
    expect(text.match(/Mark resolved/g)).toHaveLength(3);
  });

  it('counts down to nothing as each is resolved', () => {
    const text = words(
      shown([{ key: 'wp:2', target: home, seo: {}, shortcodes: ['gallery'], missing: [{ ref: 'a.jpg', reason: 'refused' }] }], {
        resolved: ['shortcodes', 'missing']
      })
    );
    expect(text).toContain('To do 0');
    expect(text).toContain('Resolved 2');
    expect(text).toContain('Nothing is left to do.');
  });

  it('can be read but not marked read-only, and is not there when the import brought everything', () => {
    const text = words(shown([{ key: 'wp:2', target: home, seo: {}, shortcodes: ['gallery'] }], { readOnly: true }));
    expect(text).toContain('Open page');
    expect(text).not.toContain('Mark resolved');
    // It says nothing of pictures an import lost none of.
    expect(text).toContain('A plugin’s shortcodes don’t work outside WordPress');
    expect(text).not.toContain('pictures or files');
    expect(shown([{ key: 'wp:2', target: home, seo: {} }])).toBe('');
  });
});
