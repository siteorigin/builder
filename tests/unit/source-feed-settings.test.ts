/**
 * A blog or news feed's settings (#4557): the kind offered by its label, its count of items and where its addresses
 * come from checked as a source's settings are, the dialog's form saving them, and the feeds a website names checked
 * as they cross from the worker.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import { copyFeedChoice, isFeedChoice } from '@shared/feed-source';
import { SOURCE_ADAPTERS, sourceDocProblem, sourceEndpoint } from '@shared/sources';
import { ADAPTER_IDS, addressProblem, sourceDraft, sourceForm } from '../../src/renderer/src/lib/sources';
import { CONNECT_SOURCE_ARGS } from '../../src/agent/source-tools';
import { shownFeeds } from '../../src/main/sources/sync';
import { asksForSource } from '../../src/agent/tools';

function project() {
  return applyOperations(createStarterState('blank', 'Blog', false), [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts', route: '/posts/' } as EditOperation
  ]).state;
}

const doc = (config: Record<string, unknown>) => ({
  schemaVersion: 1,
  id: 'blog',
  name: 'Blog',
  adapter: 'feed',
  collectionId: 'posts',
  config
});

describe('a feed’s settings (#4557)', () => {
  it('is offered as a kind of source, read by its own mapping', () => {
    expect(ADAPTER_IDS).toContain('feed');
    expect(SOURCE_ADAPTERS.feed.label).toBe('Blog or news feed (RSS/Atom)');
    expect(SOURCE_ADAPTERS.feed.defaults).toMatchObject({
      externalId: 'id',
      title: 'title',
      slug: 'slug',
      author: 'author',
      updatedAt: 'updated',
      body: 'content',
      bodyFormat: 'html'
    });
  });

  it('checks how many items it keeps and where its addresses come from', () => {
    const url = 'https://blog.example.com/feed/';
    expect(sourceDocProblem(doc({ url }))).toBeNull();
    expect(sourceDocProblem(doc({ url, maxItems: 10, slugFrom: 'guid' }))).toBeNull();
    expect(sourceDocProblem(doc({ url, maxItems: 200, slugFrom: 'title' }))).toBeNull();
    expect(sourceDocProblem(doc({ url, maxItems: 9 }))).toMatch(/from 10 to 200/);
    expect(sourceDocProblem(doc({ url, maxItems: 201 }))).toMatch(/from 10 to 200/);
    expect(sourceDocProblem(doc({ url, maxItems: 20.5 }))).toMatch(/from 10 to 200/);
    expect(sourceDocProblem(doc({ url, slugFrom: 'date' }))).toMatch(/link, the GUID or the title/);
    expect(sourceDocProblem(doc({ url: 'javascript:alert(1)' }))).toMatch(/not a web address/);
    expect(sourceEndpoint({ adapter: 'feed', config: { url } })).toMatchObject({ host: 'blog.example.com' });
  });

  it('saves what the dialog’s form says', () => {
    const s = project();
    const form = {
      ...sourceForm(s, s.collections.posts.settings, undefined),
      adapter: 'feed' as const,
      url: ' https://blog.example.com/ '
    };
    expect(addressProblem(form)).toBeNull();
    expect(sourceDraft(form, 'posts')).toMatchObject({ adapter: 'feed', config: { url: 'https://blog.example.com/' } });
    // The defaults are left unsaid.
    const defaults = sourceDraft({ ...form, maxItems: '50', slugFrom: 'link' }, 'posts');
    expect(typeof defaults === 'object' && defaults.config).toEqual({ url: 'https://blog.example.com/' });
    const draft = sourceDraft({ ...form, maxItems: '25', slugFrom: 'title' }, 'posts');
    expect(typeof draft === 'object' && draft.config).toEqual({ url: 'https://blog.example.com/', maxItems: 25, slugFrom: 'title' });
    expect(sourceDraft({ ...form, maxItems: '5' }, 'posts')).toMatch(/from 10 to 200/);
    expect(sourceDraft({ ...form, maxItems: '1e2' }, 'posts')).toMatch(/from 10 to 200/);
    // Opened again, a saved feed's settings are its form's.
    const saved = applyOperations(s, [
      {
        type: 'source.upsert',
        sourceId: 'blog',
        name: 'Blog',
        adapter: 'feed',
        collectionId: 'posts',
        config: { url: 'https://blog.example.com/feed/', maxItems: 25, slugFrom: 'guid' }
      } as EditOperation
    ]).state;
    expect(sourceForm(saved, saved.collections.posts.settings, saved.sources!.blog)).toMatchObject({ maxItems: '25', slugFrom: 'guid' });
  });

  it('takes the feeds a website names only as they should be', () => {
    const choice = { page: 'https://blog.example.com/', feeds: [{ url: 'https://blog.example.com/feed/', format: 'rss', title: 'Posts' }] };
    expect(isFeedChoice(choice)).toBe(true);
    expect(copyFeedChoice({ ...choice, extra: 1 } as never)).toEqual(choice);
    expect(isFeedChoice({ ...choice, feeds: [] })).toBe(false);
    // Only addresses a source's settings could keep.
    expect(isFeedChoice({ ...choice, feeds: [{ url: 'https://user:pw@blog.example.com/feed/', format: 'rss' }] })).toBe(false);
    expect(isFeedChoice({ ...choice, feeds: [{ url: 'https://blog.example.com/feed/#x', format: 'rss' }] })).toBe(false);
    expect(isFeedChoice({ ...choice, feeds: [{ url: 'https://blog.example.com/feed/', format: 'rss', title: 'x'.repeat(201) }] })).toBe(
      false
    );
    expect(isFeedChoice({ ...choice, feeds: [{ url: 'javascript:alert(1)', format: 'rss' }] })).toBe(false);
    expect(isFeedChoice({ ...choice, feeds: [{ url: 'https://x.example/', format: 'json' }] })).toBe(false);
    expect(
      isFeedChoice({ ...choice, feeds: Array.from({ length: 21 }, (_, i) => ({ url: `https://x.example/${i}`, format: 'rss' })) })
    ).toBe(false);
  });

  it('never shows a website’s feeds that spell a secret, escaped or not', () => {
    const choice = (path: string) => ({
      page: 'https://blog.example.com/',
      feeds: [{ url: `https://blog.example.com/${path}`, format: 'rss' as const }]
    });
    expect(shownFeeds(choice('feed/'), ['garden-note'])).toEqual({ feeds: choice('feed/') });
    expect(shownFeeds(choice('garden-note/feed'), ['garden-note'])).toEqual({});
    expect(shownFeeds(choice('%67arden-note/feed'), ['garden-note'])).toEqual({});
    // A byte that reads as no character leaves the rest of its run read.
    expect(shownFeeds(choice('%FF%67arden-note/feed'), ['garden-note'])).toEqual({});
    // Nor a secret holding U+FEFF, spelled escaped.
    expect(shownFeeds(choice('%67arden%EF%BB%BFnote'), ['garden\uFEFFnote'])).toEqual({});
  });

  it('is one the assistant can connect, and asks about by name', () => {
    const args = {
      collectionId: 'posts',
      adapter: 'feed',
      settings: { url: 'https://blog.example.com/feed/', maxItems: 30, slugFrom: 'title' }
    };
    expect(CONNECT_SOURCE_ARGS.safeParse(args).success).toBe(true);
    expect(CONNECT_SOURCE_ARGS.safeParse({ ...args, settings: { ...args.settings, maxItems: 500 } }).success).toBe(false);
    expect(CONNECT_SOURCE_ARGS.safeParse({ ...args, settings: { ...args.settings, maxItems: 20.5 } }).success).toBe(false);
    expect(asksForSource('Syndicate the RSS from our old blog into Posts')).toBe(true);
    expect(asksForSource('Pull in our podcast episodes')).toBe(true);
  });
});
