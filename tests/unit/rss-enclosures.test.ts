/**
 * Podcast episodes in the RSS feed (#2207): a collection's audio field holds each entry's recording, which its layout
 * can play and the feed carries as the item's enclosure, so podcast apps can subscribe to the site's feed.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { recordTemplate } from '@engine/collection-layouts';
import { generateRssFeed, RSS_PATH } from '@generator/rss';
import { GenerationCache } from '@generator/cache';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { createStarterState } from '@catalogue/starters';
import { entryFieldValue, entryValuePresent } from '@shared/entry-fields';
import { sha } from '../../src/main/project/fsutil';
import { pruneWebsiteAssets, shipFeedSizes } from '../../src/main/export';
import { fieldValue as syncedValue } from '../../src/main/sources/mapping';
import { run, seoSite } from './fixtures/seo-site';
import { assertWellFormed } from './fixtures/xml';

const SITE = 'https://example.com/studio';
const EPISODE: AssetRecord = {
  id: 'a_ep1',
  name: 'Episode one',
  file: 'static/assets/episode-one-1a2b3c4d.mp3',
  mime: 'audio/mpeg',
  bytes: 48213,
  hash: 'h1',
  kind: 'audio',
  duration: 61,
  originalName: 'Episode one.mp3',
  createdAt: ''
};
const PHOTO = 'img_bowls';

/** The seo site with a recording in its library and an audio field (and a second one) on its posts. */
function podcastSite(): ProjectState {
  const { state } = seoSite();
  state.assets.assets[EPISODE.id] = structuredClone(EPISODE);
  const fields = {
    ...state.collections.posts.settings.fields,
    episode: { type: 'audio', label: 'Episode' },
    bonus: { type: 'audio', label: 'Bonus' }
  };
  return run(state, { type: 'collection.update', collectionId: 'posts', fields } as EditOperation);
}

const update = (values: Record<string, unknown>): EditOperation =>
  ({ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', values }) as EditOperation;

/** The enclosure lines of the feed, which is checked well-formed first. */
function enclosures(s: ProjectState): string[] {
  const xml = generateRssFeed(s)!;
  expect(assertWellFormed(xml)).toBe('rss');
  return [...xml.matchAll(/<enclosure [^>]*\/>/g)].map((m) => m[0]);
}

describe('an audio field', () => {
  it('is a field type a collection takes, with no recording until an entry chooses one', () => {
    const s = podcastSite();
    expect(s.collections.posts.settings.fields.episode).toEqual({ type: 'audio', label: 'Episode', default: { url: '' } });
    const { state } = seoSite();
    expect(() =>
      run(state, {
        type: 'collection.update',
        collectionId: 'posts',
        fields: { episode: { type: 'audio', label: 'Episode', default: { url: 'https://cdn.example.com/a.mp3' } } }
      } as EditOperation)
    ).toThrow(/plays nothing until an entry chooses one/);
  });

  it('takes a library recording or an https:// address, and refuses a picture or another kind of address', () => {
    const s = podcastSite();
    expect(run(s, update({ episode: { assetId: EPISODE.id } })).collections.posts.entries.en_spring.values.episode).toEqual({
      assetId: EPISODE.id
    });
    expect(
      run(s, update({ episode: { url: 'https://cdn.example.com/ep1.mp3' } })).collections.posts.entries.en_spring.values.episode
    ).toEqual({ url: 'https://cdn.example.com/ep1.mp3' });
    expect(() => run(s, update({ episode: { assetId: PHOTO } }))).toThrow(/is not a recording/);
    expect(() => run(s, update({ episode: { url: 'http://cdn.example.com/ep1.mp3' } }))).toThrow(/https/);
  });

  it('counts as a use of its recording, which can then be neither removed nor left behind by a replacement', () => {
    const s = run(podcastSite(), update({ episode: { assetId: EPISODE.id } }));
    expect(() => run(s, { type: 'asset.remove', assetId: EPISODE.id } as EditOperation)).toThrow(/This recording is used 1 time/);
    const other = { ...structuredClone(EPISODE), id: 'a_ep2', file: 'static/assets/episode-two-2b3c4d5e.mp3', hash: 'h2' };
    s.assets.assets[other.id] = other;
    const replaced = run(s, { type: 'asset.replace', assetId: EPISODE.id, withAssetId: other.id } as EditOperation);
    expect(replaced.collections.posts.entries.en_spring.values.episode).toEqual({ assetId: other.id });
  });

  it('is filled by a sync from a record’s https:// address, and emptied by an empty one', () => {
    expect(syncedValue(' https://cdn.example.com/ep1.mp3 ', 'audio')).toEqual({ url: 'https://cdn.example.com/ep1.mp3' });
    expect(syncedValue({ url: 'https://cdn.example.com/ep1.mp3' }, 'audio')).toEqual({ url: 'https://cdn.example.com/ep1.mp3' });
    expect(syncedValue('', 'audio')).toEqual({ url: '' });
    expect(syncedValue({ url: '' }, 'audio')).toEqual({ url: '' });
    expect(syncedValue('http://cdn.example.com/ep1.mp3', 'audio')).toBeUndefined();
  });

  it('reads as the recording it plays, and as none when it can’t play one', () => {
    const s = run(podcastSite(), update({ episode: { assetId: EPISODE.id } }));
    const read = (state: ProjectState) =>
      entryFieldValue(
        { state, collection: state.collections.posts, entry: state.collections.posts.entries.en_spring, neighbours: {} },
        'field.episode'
      );
    expect(read(s)).toEqual({ assetId: EPISODE.id });
    expect(entryValuePresent(read(s))).toBe(true);
    // Not set, or a recording gone from the library: the player is left out.
    expect(entryValuePresent(read(podcastSite()))).toBe(false);
    const gone = structuredClone(s);
    delete gone.assets.assets[EPISODE.id];
    expect(read(gone)).toEqual({ url: '' });
    expect(entryValuePresent(read(gone))).toBe(false);
    // Project health says why.
    expect(
      validateState(gone).some(
        (d) => d.code === 'ASSET_MISSING' && d.message.includes('Episode plays a recording that is not in the library')
      )
    ).toBe(true);
  });

  it('is played by the theme’s audio player in a record’s layout, while the entry has a recording', () => {
    const s = podcastSite();
    const tree = recordTemplate(s, { fields: s.collections.posts.settings.fields, hasBody: true, taxonomies: {} });
    const players = Object.values(tree.nodes).flatMap((n) => (n.kind === 'instance' && n.props.audio !== undefined ? [n] : []));
    expect(
      players.every((n) => s.components[n.definitionId]?.componentId === 'block.audio' || n.definitionId.endsWith('block.audio'))
    ).toBe(true);
    expect(players.map((n) => [n.name, n.props.audio, n.when])).toEqual([
      ['Episode', { $entry: 'field.episode' }, { $entry: 'field.episode' }],
      ['Bonus', { $entry: 'field.bonus' }, { $entry: 'field.bonus' }]
    ]);
  });
});

describe('a structured collection of episodes', () => {
  it('plays each episode’s own recording on its page, installs the theme’s player, and lists it in the feed it opts into', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    s.assets.assets[EPISODE.id] = structuredClone(EPISODE);
    s = run(
      s,
      { type: 'site.update', baseUrl: SITE },
      {
        type: 'collection.create',
        collectionId: 'episodes',
        name: 'Episodes',
        kind: 'structured',
        hasBody: true,
        rss: true,
        pages: { detail: true, archive: true },
        route: '/episodes/',
        fields: { recording: { type: 'audio', label: 'Recording' } }
      },
      {
        type: 'entry.create',
        collectionId: 'episodes',
        entryId: 'en_episode',
        title: 'Building with light',
        draft: false,
        publishedAt: '2026-10-20',
        values: { recording: { assetId: EPISODE.id } }
      },
      {
        type: 'entry.create',
        collectionId: 'episodes',
        entryId: 'en_soonish',
        title: 'Coming soon',
        draft: false,
        publishedAt: '2026-10-27'
      }
    );
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    const files = generateProject(publishedState(s));
    const page = (slug: string) => files.get(`src/routes/episodes/${slug}/+page.svelte`)!;
    expect(page('building-with-light')).toContain('/assets/episode-one-1a2b3c4d.mp3');
    // An episode without a recording has no player at all.
    expect(page('coming-soon')).not.toContain('<audio');
    expect(page('coming-soon')).not.toContain('Recording');
    expect(enclosures(s)).toEqual([`<enclosure url="${SITE}/assets/episode-one-1a2b3c4d.mp3" length="48213" type="audio/mpeg"/>`]);
  });
});

describe('the RSS feed’s enclosures', () => {
  it('carries a post’s library recording at its address on the website, with its size and type', () => {
    const s = run(podcastSite(), update({ episode: { assetId: EPISODE.id } }));
    expect(enclosures(s)).toEqual([`<enclosure url="${SITE}/assets/episode-one-1a2b3c4d.mp3" length="48213" type="audio/mpeg"/>`]);
    // On the post's own item.
    expect(/<item>(?:(?!<\/item>)[\s\S])*Spring pottery classes(?:(?!<\/item>)[\s\S])*<enclosure /.test(generateRssFeed(s)!)).toBe(true);
  });

  it('carries an https:// address as given, with the type its file name says and a size not known', () => {
    const s = run(podcastSite(), update({ episode: { url: 'https://cdn.example.com/shows/ep1.m4a?token=a&b=2' } }));
    expect(enclosures(s)).toEqual(['<enclosure url="https://cdn.example.com/shows/ep1.m4a?token=a&amp;b=2" length="0" type="audio/mp4"/>']);
    // An address whose file name says no audio type is no episode a podcast app can tell is audio.
    expect(enclosures(run(podcastSite(), update({ episode: { url: 'https://cdn.example.com/stream?id=1' } })))).toEqual([]);
    // An Opus file is Ogg audio, and an escaped dot still names the file's type.
    expect(enclosures(run(podcastSite(), update({ episode: { url: 'https://cdn.example.com/talk.opus' } })))).toEqual([
      '<enclosure url="https://cdn.example.com/talk.opus" length="0" type="audio/ogg"/>'
    ]);
    expect(enclosures(run(podcastSite(), update({ episode: { url: 'https://cdn.example.com/episode%2Ewav' } })))).toEqual([
      '<enclosure url="https://cdn.example.com/episode%2Ewav" length="0" type="audio/wav"/>'
    ]);
  });

  it('takes the first audio field, in the collection’s order, that plays a recording', () => {
    // Given in the other order: the collection's order decides.
    const both = run(podcastSite(), update({ bonus: { assetId: EPISODE.id }, episode: { url: 'https://cdn.example.com/ep1.mp3' } }));
    expect(enclosures(both)).toEqual(['<enclosure url="https://cdn.example.com/ep1.mp3" length="0" type="audio/mpeg"/>']);
    const bonusOnly = run(podcastSite(), update({ bonus: { assetId: EPISODE.id } }));
    expect(enclosures(bonusOnly)).toEqual([`<enclosure url="${SITE}/assets/episode-one-1a2b3c4d.mp3" length="48213" type="audio/mpeg"/>`]);
    const gone = structuredClone(both);
    gone.collections.posts.entries.en_spring.values.episode = { url: '' };
    expect(enclosures(gone)).toEqual([`<enclosure url="${SITE}/assets/episode-one-1a2b3c4d.mp3" length="48213" type="audio/mpeg"/>`]);
  });

  it('has none for a post without a recording, and none for a draft', () => {
    expect(enclosures(podcastSite())).toEqual([]);
    const draft = run(podcastSite(), update({ episode: { assetId: EPISODE.id } }), {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      draft: true
    } as EditOperation);
    expect(generateRssFeed(draft) ?? '').not.toContain('<enclosure');
  });

  it('is made again when the recording’s file changes, in a cached run as in a fresh one', () => {
    const s = run(podcastSite(), update({ episode: { assetId: EPISODE.id } }));
    const cache = new GenerationCache();
    expect(generateProject(publishedState(s), {}, cache).get(RSS_PATH)).toContain('length="48213"');
    const relinked = run(s, {
      type: 'asset.relink',
      assetId: EPISODE.id,
      file: 'static/assets/episode-one-9f8e7d6c.mp3',
      mime: 'audio/mpeg',
      bytes: 50000,
      hash: 'h9'
    } as EditOperation);
    const cached = generateProject(publishedState(relinked), {}, cache).get(RSS_PATH);
    expect(cached).toContain(`<enclosure url="${SITE}/assets/episode-one-9f8e7d6c.mp3" length="50000" type="audio/mpeg"/>`);
    expect(cached).toBe(generateProject(publishedState(relinked)).get(RSS_PATH));
  });
});

describe('the feed an export ships', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  /** A staged copy with the generated feed, listed in its manifest, and the recording's file as cleaning left it. */
  function staged(s: ProjectState, shipped: number) {
    dir = mkdtempSync(join(tmpdir(), 'so-feed-'));
    const xml = generateRssFeed(s)!;
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    mkdirSync(join(dir, 'siteorigin'), { recursive: true });
    writeFileSync(join(dir, RSS_PATH), xml);
    writeFileSync(join(dir, EPISODE.file), Buffer.alloc(shipped));
    writeFileSync(join(dir, 'siteorigin/generated-manifest.json'), JSON.stringify({ files: { [RSS_PATH]: sha(xml) } }));
    return xml;
  }

  it('says each episode’s size as its cleaned recording ships, and lists the feed as the copy has it', async () => {
    const s = run(podcastSite(), update({ episode: { assetId: EPISODE.id } }));
    const xml = staged(s, 47000);
    await shipFeedSizes(dir, s);
    const now = readFileSync(join(dir, RSS_PATH), 'utf8');
    expect(now).toBe(xml.replace('length="48213"', 'length="47000"'));
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/generated-manifest.json'), 'utf8')).files[RSS_PATH]).toBe(sha(now));
  });

  it.each([true, false])(
    'keeps a published entry’s recording whether or not the feed names it (in the feed: %s), and leaves out one nothing uses',
    async (inFeed) => {
      // A post's layout that plays no recording: the feed, or the entry itself, is what keeps it.
      const s = run(podcastSite(), update({ episode: { assetId: EPISODE.id } }), {
        type: 'collection.update',
        collectionId: 'posts',
        rss: inFeed
      } as EditOperation);
      expect(generateRssFeed(s) === null).toBe(!inFeed);
      const unused = { ...structuredClone(EPISODE), id: 'a_unused', file: 'static/assets/unused-5e6f7a8b.mp3', hash: 'h3' };
      s.assets.assets[unused.id] = unused;
      dir = mkdtempSync(join(tmpdir(), 'so-feed-'));
      for (const [path, text] of generateProject(publishedState(s))) {
        mkdirSync(join(dir, path, '..'), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
      mkdirSync(join(dir, 'static/assets'), { recursive: true });
      for (const a of [EPISODE, unused]) writeFileSync(join(dir, a.file), Buffer.alloc(16));
      const omitted = await pruneWebsiteAssets(dir, s);
      expect(omitted.map((a) => a.id)).toContain('a_unused');
      expect(omitted.map((a) => a.id)).not.toContain(EPISODE.id);
    }
  );

  it('leaves a feed of the author’s own as it is', async () => {
    const s = run(podcastSite(), update({ episode: { assetId: EPISODE.id } }));
    const xml = staged(s, 47000);
    const own = xml.replace('<channel>', '<channel><!-- mine -->');
    writeFileSync(join(dir, RSS_PATH), own);
    await shipFeedSizes(dir, s);
    expect(readFileSync(join(dir, RSS_PATH), 'utf8')).toBe(own);
  });
});
