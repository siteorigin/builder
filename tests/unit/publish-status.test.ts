/**
 * Which target the editor speaks of, and what it says of it, when a project has a host, a Git repository or both
 * (#2649), and what Versions calls what was published.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VERSION_NAME_MAX } from '@shared/version-review';
import {
  previewStatus,
  publishSlot,
  publishStatus,
  publishVersionName,
  readPublishRecords,
  writePublishRecords,
  type PublishRecord,
  type PublishTargets
} from '../../src/main/publish-status';

const print = { site: { h: 'one' } };
const targets: PublishTargets = {
  host: { bindingId: 'hb_1', provider: 'cloudflare', label: 'Cloudflare', siteName: 'bookshop', url: null, last: null },
  git: { bindingId: 'rb_1', url: 'https://github.com/books/site.git', branch: 'main', last: null }
};
const record = (over: Partial<PublishRecord> = {}): PublishRecord => ({
  bindingId: 'rb_1',
  dir: '/p',
  publishedAt: '2026-05-02T10:00:00.000Z',
  url: 'https://github.com/books/site.git',
  delivery: 'abc',
  print,
  authored: 'x',
  ...over
});
const status = (t: PublishTargets, records: Parameters<typeof publishStatus>[1], now = print, authored: string | null = 'x') =>
  publishStatus(t, records, '/p', () => now, authored);

describe('publishStatus', () => {
  it('says nothing without a bound target, and speaks of the host while neither target has been published to', () => {
    expect(status({ host: null, git: null }, { git: record() })).toBeNull();
    expect(status(targets, {})).toEqual({
      state: 'never',
      by: 'host',
      host: 'Cloudflare',
      site: 'bookshop',
      address: 'bookshop',
      hostTarget: { bindingId: 'hb_1', host: 'Cloudflare', site: 'bookshop', provider: 'cloudflare', state: 'never' }
    });
  });

  it('speaks of the target published to most recently', () => {
    expect(status(targets, { git: record() })).toMatchObject({ state: 'live', by: 'git', site: 'github.com/books/site', branch: 'main' });
    const host = record({ bindingId: 'hb_1', url: 'https://books.example/', delivery: 'd1', publishedAt: '2026-05-03T10:00:00.000Z' });
    expect(status(targets, { git: record(), host })).toMatchObject({ by: 'host', site: 'books.example', publishedAt: host.publishedAt });
    const newer = record({ publishedAt: '2026-05-04T10:00:00.000Z' });
    expect(status(targets, { git: newer, host })).toMatchObject({ by: 'git', publishedAt: newer.publishedAt });
    // Publish changes still goes to the host while the Git repository was published to last (#2650).
    expect(status(targets, { git: newer, host })?.hostTarget).toEqual({
      bindingId: 'hb_1',
      host: 'Cloudflare',
      site: 'bookshop',
      provider: 'cloudflare',
      state: 'live',
      publishedAt: host.publishedAt,
      entries: {}
    });
    // Which entries the host doesn't have as they are now: new to it, changed since, or gone from it.
    const then = { site: { h: 'one' }, 'entry:gone': { h: '1' }, 'entry:edited': { h: '1' }, 'entry:same': { h: '1' } };
    const now = { site: { h: 'one' }, 'entry:edited': { h: '2' }, 'entry:same': { h: '1' }, 'entry:added': { h: '1' } };
    expect(status(targets, { host: record({ ...host, print: then }) }, now)?.hostTarget).toMatchObject({
      state: 'changes',
      entries: { gone: 'removed', edited: 'changed', added: 'new' }
    });
    // Unknown with no record of what was delivered there.
    expect(status(targets, { git: newer })?.hostTarget).not.toHaveProperty('entries');
    expect(status({ ...targets, host: null }, { git: newer })?.hostTarget).toBeUndefined();
  });

  it('carries the preview kept at the host, before a first publish live, beside a live address, and after a newer Git publish (#6991)', () => {
    const preview = { url: 'https://dpl_2--bookshop.netlify.app/', createdAt: '2026-05-05T09:00:00.000Z' };
    const built = { deployId: 'dpl_2', day: '2026-05-05', at: 1_777_971_600_000 };
    const withPreview: PublishTargets = { ...targets, host: { ...targets.host!, preview: { ...preview, ...built } } };
    expect(status(withPreview, {})?.hostTarget).toEqual({
      bindingId: 'hb_1',
      host: 'Cloudflare',
      site: 'bookshop',
      provider: 'cloudflare',
      state: 'never',
      preview
    });
    const live = { ...withPreview, host: { ...withPreview.host!, url: 'https://books.example/' } };
    const host = record({ bindingId: 'hb_1', url: 'https://books.example/', delivery: 'd1', publishedAt: '2026-05-03T10:00:00.000Z' });
    expect(status(live, { host })?.hostTarget).toMatchObject({ state: 'live', url: 'https://books.example/', preview });
    const newer = record({ publishedAt: '2026-05-04T10:00:00.000Z' });
    expect(status(live, { host, git: newer })).toMatchObject({ by: 'git', hostTarget: { preview } });
    // A Git repository published to since, before any publish live at the host: still offered.
    expect(status(withPreview, { git: newer })).toMatchObject({ by: 'git', hostTarget: { state: 'never', preview } });
    // None kept: none said.
    expect(status(targets, {})?.hostTarget).not.toHaveProperty('preview');
  });

  it('names the saved version the publish target has now, only from a delivery it says it has (#4216)', () => {
    const at = '2026-05-03T10:00:00.000Z';
    const hostRecord = record({ bindingId: 'hb_1', url: 'https://books.example/', delivery: 'd1', publishedAt: at, version: 'vhost0001' });
    const gitRecord = record({ publishedAt: '2026-05-04T10:00:00.000Z', delivery: 'c1', version: 'vgit00001' });
    const bound: PublishTargets = {
      host: { ...targets.host!, url: 'https://books.example/', last: { delivery: 'd1', at } },
      git: { ...targets.git!, last: { delivery: 'c1', at: gitRecord.publishedAt } }
    };
    // The host's, whatever a Git repository was published to since: Publish changes goes there.
    expect(status(bound, { host: hostRecord, git: gitRecord })).toMatchObject({
      by: 'git',
      liveVersion: { id: 'vhost0001', by: 'host', site: 'books.example' }
    });
    // The host's full site, its own target (#2530), as well as its static one.
    expect(status(bound, { hostFull: hostRecord })?.liveVersion).toMatchObject({ id: 'vhost0001', by: 'host' });
    // The repository's while no host is bound.
    expect(status({ ...bound, host: null }, { host: hostRecord, git: gitRecord })?.liveVersion).toEqual({
      id: 'vgit00001',
      by: 'git',
      site: 'github.com/books/site'
    });
    // Edits since leave it where it is: the target still has that version.
    expect(status(bound, { host: hostRecord }, { site: { h: 'two' } })).toMatchObject({
      state: 'changes',
      liveVersion: { id: 'vhost0001' }
    });
    // Not known: a publish since that was never heard to finish, one not listed yet, none listed, a delivery the
    // target has that the record doesn't describe (a rollback, a publish elsewhere), or a target that says of none.
    for (const records of [
      { host: { ...hostRecord, unconfirmed: true as const } },
      { host: { ...hostRecord, unlisted: true as const } },
      { host: { ...hostRecord, version: undefined } },
      { host: { ...hostRecord, delivery: 'd0' } },
      { host: { ...hostRecord, dir: '/elsewhere' } },
      { host: { ...hostRecord, bindingId: 'hb_2' } }
    ])
      expect(status(bound, records)).not.toHaveProperty('liveVersion');
    expect(status({ ...bound, host: { ...bound.host!, last: null } }, { host: hostRecord })).not.toHaveProperty('liveVersion');
    // A host bound but not published to: the repository's version is not said to be what visitors get.
    expect(status({ ...bound, host: { ...bound.host!, last: null } }, { git: gitRecord })).not.toHaveProperty('liveVersion');
  });

  it('keeps the version a record names when it is written and read back (#4216)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-publish-records-'));
    try {
      const path = join(dir, 'publish-history.json');
      const host = record({ bindingId: 'hb_1', version: 'vhost0001' });
      const hostFull = record({ bindingId: 'hb_1', delivery: 'd2', version: 'vfull0001' });
      const git = record({ version: 'vgit00001' });
      expect(await writePublishRecords(path, { host, hostFull, git })).toBe(true);
      expect((await readPublishRecords(path)).records).toEqual({ host, hostFull, git });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says the host’s own state and last publish, whatever a Git repository published to since says (#2898)', () => {
    const host = record({ bindingId: 'hb_1', url: 'https://books.example/', delivery: 'd1', publishedAt: '2026-05-03T10:00:00.000Z' });
    const git = record({ publishedAt: '2026-05-04T10:00:00.000Z' });
    // Both up to date: the host is too, at its own time.
    expect(status(targets, { git, host })).toMatchObject({
      by: 'git',
      state: 'live',
      hostTarget: { state: 'live', publishedAt: host.publishedAt }
    });
    // Git given edits the host never had: the host has changes, though Git is live.
    const later = { site: { h: 'two' } };
    expect(status(targets, { git: record({ publishedAt: git.publishedAt, print: later }), host }, later)).toMatchObject({
      by: 'git',
      state: 'live',
      hostTarget: { state: 'changes', publishedAt: host.publishedAt }
    });
    // A bound host never published to, while Git is live: never, with no time.
    const never = status(targets, { git });
    expect(never).toMatchObject({ by: 'git', state: 'live', hostTarget: { state: 'never' } });
    expect(never?.hostTarget).not.toHaveProperty('publishedAt');
  });

  it('keeps the static site’s and the full site’s host records apart, speaking of the one bound now (#2530)', () => {
    const pages = record({
      bindingId: 'hb_pages',
      url: 'https://books.pages.dev/',
      delivery: 'p1',
      publishedAt: '2026-05-03T10:00:00.000Z'
    });
    const worker = record({
      bindingId: 'hb_worker',
      url: 'https://books.team.workers.dev/',
      delivery: 'w1',
      publishedAt: '2026-05-04T10:00:00.000Z',
      print: { site: { h: 'two' } }
    });
    const at = (bindingId: string): PublishTargets => ({
      host: { bindingId, provider: 'cloudflare', label: 'Cloudflare', siteName: 'books', url: null, last: null },
      git: null
    });
    // The Worker was published later, with other content: the Pages project still holds what the website is now.
    expect(status(at('hb_pages'), { host: pages, hostFull: worker })).toMatchObject({
      state: 'live',
      by: 'host',
      site: 'books.pages.dev',
      publishedAt: pages.publishedAt
    });
    expect(status(at('hb_worker'), { host: pages, hostFull: worker })).toMatchObject({
      state: 'changes',
      site: 'books.team.workers.dev',
      publishedAt: worker.publishedAt
    });
    expect(publishSlot('host', 'full')).toBe('hostFull');
    expect(publishSlot('host', 'static')).toBe('host');
    expect(publishSlot('git', 'full')).toBe('git');
  });

  it('counts a record only for the binding and the folder it was made through', () => {
    expect(status(targets, { git: record({ bindingId: 'rb_old' }) })).toMatchObject({ state: 'never' });
    expect(status(targets, { git: record({ dir: '/copy' }) })).toMatchObject({ state: 'never' });
  });

  it('calls it changed for other content, other hand-written files, a publish left unconfirmed, or a later delivery with no record', () => {
    expect(status(targets, { git: record() }, { site: { h: 'two' } })).toMatchObject({ state: 'changes' });
    expect(status(targets, { git: record() }, print, 'y')).toMatchObject({ state: 'changes' });
    // Files that could not be read, then or now, say nothing.
    expect(status(targets, { git: record() }, print, null)).toMatchObject({ state: 'live' });
    expect(status(targets, { git: record({ unconfirmed: true }) })).toMatchObject({ state: 'changes' });
    const later = { ...targets, git: { ...targets.git!, last: { delivery: 'def', at: '2026-05-04T10:00:00.000Z' } } };
    expect(status(later, { git: record() })).toMatchObject({ state: 'changes', publishedAt: '2026-05-04T10:00:00.000Z' });
    // One the binding knows of from before the record, and one with no record at all.
    const earlier = { ...targets, git: { ...targets.git!, last: { delivery: 'def', at: '2026-05-01T10:00:00.000Z' } } };
    expect(status(earlier, { git: record() })).toMatchObject({ state: 'live', publishedAt: '2026-05-02T10:00:00.000Z' });
    expect(status(later, {})).toMatchObject({ state: 'changes', publishedAt: '2026-05-04T10:00:00.000Z' });
    // A host's later delivery is spoken of at its own address.
    const moved = {
      host: { ...targets.host!, url: 'https://new.example/', last: { delivery: 'd2', at: '2026-05-06T10:00:00.000Z' } },
      git: null
    };
    expect(status(moved, { host: record({ bindingId: 'hb_1', url: 'https://old.example/', delivery: 'd1' }) })).toMatchObject({
      site: 'new.example',
      address: 'https://new.example/'
    });
    // The same delivery heard of again later (a push with nothing to send) keeps the record's time.
    const again = { ...targets, git: { ...targets.git!, last: { delivery: 'abc', at: '2026-05-04T10:00:00.000Z' } } };
    expect(status(again, { git: record() })).toMatchObject({ state: 'live', publishedAt: '2026-05-02T10:00:00.000Z' });
  });

  it('names a version by where it went, never longer than a version name may be', () => {
    expect(publishVersionName('Cloudflare', 'https://example.com/', 'host')).toBe('Published to Cloudflare, example.com');
    expect(publishVersionName('Git', 'https://github.com/books/site.git', 'git')).toBe('Published to Git, github.com/books/site');
    expect(publishVersionName('Git', `https://git.example/${'a'.repeat(200)}.git`, 'git')).toHaveLength(VERSION_NAME_MAX);
  });

  it('says what changed since the last publish there, and where History stood as it was taken (#5310)', () => {
    const then = {
      site: { h: 'one' },
      'page:home': { h: '1', n: 'Home' },
      'page:old': { h: '1', n: 'Old offer' },
      'entry:e1': { h: '1', n: 'Hello', c: 'blog' },
      styles: { h: 's' }
    };
    const now = {
      site: { h: 'two' },
      'page:home': { h: '2', n: 'Home' },
      'page:new': { h: '1', n: 'Contact' },
      'entry:e1': { h: '1', n: 'Hello', c: 'blog' },
      styles: { h: 's' }
    };
    const history = { id: 'h1', revision: 7 };
    const host = record({ bindingId: 'hb_1', url: 'https://books.example/', delivery: 'd1', print: then, history });
    const said = status(targets, { host }, now);
    const changes = {
      pages: [
        { id: 'home', title: 'Home' },
        { id: 'old', title: 'Old offer', removed: true },
        { id: 'new', title: 'Contact', added: true }
      ],
      entries: [],
      shared: [{ kind: 'site' }]
    };
    expect(said).toMatchObject({ state: 'changes', by: 'host', changes, history });
    expect(said?.hostTarget).toMatchObject({ state: 'changes', changes, history });
    // The hand-written files changed alone: said as such, with nothing else.
    expect(status(targets, { host: record({ ...host, print: now }) }, now, 'y')?.hostTarget?.changes).toEqual({
      pages: [],
      entries: [],
      shared: [],
      authored: true
    });
    // Hand-written files not known now, or then: nothing said of them.
    expect(status(targets, { host: record({ ...host, print: now }) }, now, null)?.hostTarget).not.toHaveProperty('changes');
    expect(status(targets, { host: record({ ...host, print: now, authored: null }) }, now, 'y')?.hostTarget).not.toHaveProperty('changes');
    // Up to date: nothing changed, and History is still marked.
    const live = status(targets, { host: record({ ...host, print: now }) }, now)?.hostTarget;
    expect(live).toMatchObject({ state: 'live', history });
    expect(live).not.toHaveProperty('changes');
    // Nothing applied as it was taken: marked before every change.
    expect(status(targets, { host: { ...host, history: null } }, now)?.hostTarget?.history).toBeNull();
    // Unknown when what is there may not be what the record says: a publish since not heard to finish, a later delivery.
    const unsure = status(targets, { host: { ...host, unconfirmed: true } }, now)?.hostTarget;
    expect(unsure).not.toHaveProperty('changes');
    expect(unsure).not.toHaveProperty('history');
    const later = { ...targets, host: { ...targets.host!, last: { delivery: 'd2', at: '2026-06-01T10:00:00.000Z' } } };
    expect(status(later, { host }, now)?.hostTarget).not.toHaveProperty('changes');
    // A host bound and a Git repository published to since: the host's changes, whatever the repository has.
    const git = record({ publishedAt: '2026-06-02T10:00:00.000Z', print: now, history: { id: 'h9', revision: 9 } });
    const both = status(targets, { host, git }, now);
    expect(both).toMatchObject({ by: 'git', state: 'live', history: { id: 'h9', revision: 9 } });
    expect(both).not.toHaveProperty('changes');
    expect(both?.hostTarget).toMatchObject({ state: 'changes', changes, history });
  });

  it('keeps where History stood when a record is written and read back (#5310)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-publish-records-'));
    try {
      const path = join(dir, 'publish-history.json');
      const host = record({ bindingId: 'hb_1', history: { id: 'habc', revision: 12 } });
      const git = record({ history: null });
      expect(await writePublishRecords(path, { host, git })).toBe(true);
      expect((await readPublishRecords(path)).records).toEqual({ host, git });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('previewStatus (#6977)', () => {
  const at = {
    url: 'https://dpl_9--bookshop.netlify.app/',
    createdAt: '2026-05-02T10:00:00.000Z',
    deployId: 'dpl_9',
    day: '2026-05-02',
    at: 1_777_716_000_000
  };
  const host = { ...targets.host!, preview: at };
  const made = record({ bindingId: 'hb_1', delivery: 'dpl_9' });
  const since = (records: Parameters<typeof previewStatus>[1], now: typeof print = print, authored: string | null = 'x', dir = '/p') =>
    previewStatus(host, records, dir, () => now, authored);

  it('compares the preview the target keeps with its own record, as of the day and moment it was built for', () => {
    expect(since({ preview: made })).toEqual({ deployId: 'dpl_9', state: 'same' });
    expect(since({ preview: made }, { site: { h: 'two' } })).toEqual({ deployId: 'dpl_9', state: 'changes' });
    expect(since({ preview: made }, print, 'y')).toEqual({ deployId: 'dpl_9', state: 'changes' });
    const asked: unknown[] = [];
    previewStatus(host, { preview: made }, '/p', (p) => (asked.push(p), print), 'x');
    expect(asked).toEqual([at]);
  });

  it('never claims a match it can’t see, nor a change from another preview’s record', () => {
    const unknown = { deployId: 'dpl_9', state: 'unknown' };
    const other = { site: { h: 'two' } };
    expect(since({}, other)).toEqual(unknown);
    // A publish to the live site says nothing of the preview.
    expect(since({ host: made }, other)).toEqual(unknown);
    expect(since({ preview: { ...made, delivery: 'dpl_8' } }, other)).toEqual(unknown);
    expect(since({ preview: { ...made, bindingId: 'hb_2' } }, other)).toEqual(unknown);
    expect(since({ preview: made }, other, 'x', '/copy')).toEqual(unknown);
    // Hand-written files that can't be read leave a match unknown, and a change seen elsewhere a change.
    expect(since({ preview: made }, print, null)).toEqual(unknown);
    expect(since({ preview: { ...made, authored: null } })).toEqual(unknown);
    expect(since({ preview: made }, other, null)).toEqual({ deployId: 'dpl_9', state: 'changes' });
    expect(since({ preview: { ...made, authored: null } }, other)).toEqual({ deployId: 'dpl_9', state: 'changes' });
    expect(since({ preview: { ...made, authored: null } }, other, null)).toEqual({ deployId: 'dpl_9', state: 'changes' });
  });

  it('is nothing without a preview, and its record is kept with the others', async () => {
    expect(previewStatus(targets.host, { preview: made }, '/p', () => print, 'x')).toBeUndefined();
    expect(previewStatus(null, { preview: made }, '/p', () => print, 'x')).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), 'preview-record-'));
    try {
      const path = join(dir, 'publish-history.json');
      expect(await writePublishRecords(path, { git: record(), preview: made })).toBe(true);
      expect(await readPublishRecords(path)).toEqual({ records: { git: record(), preview: made } });
      expect(await writePublishRecords(path, { git: record(), preview: { ...made, delivery: '' } })).toBe(true);
      expect(await readPublishRecords(path)).toEqual({ records: { git: record() } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
