/**
 * Where the site is published, in the handover note (#2655): validated, kept through edits of the note, said in the
 * README's handover section and the welcome card's seen-state, and matched against a host's sites by name, so the next
 * owner reconnects the same site. Never an ID or a token.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostingSite } from '@shared/hosting';
import type { HandoverPublication, ProjectState } from '@shared/types';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }));

const { SCHEMA_VERSION } = await import('@shared/types');
const { handoverPublication, handoverPublicationOf, handoverSeenText, publicationSummary, publishedSiteIn } =
  await import('@shared/handover-note');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { projectHandover } = await import('../../src/main/handover');
const { stateToDocs, readState } = await import('../../src/main/project/documents');
const { handoverUnseen, markHandoverDocSeen } = await import('../../src/renderer/src/lib/handover-seen');

const onTearDown: Array<() => void> = [];
afterEach(() => onTearDown.splice(0).forEach((f) => f()));
const PUBLISHED: HandoverPublication = {
  provider: 'netlify',
  kind: 'site',
  siteName: 'harbour-pottery',
  accountName: 'Harbour Team',
  url: 'https://harbour-pottery.netlify.app/'
};
const fresh = () => createStarterState('business', 'Harbour Pottery', false);
const withNote = (published?: HandoverPublication, note = ''): ProjectState => ({
  ...fresh(),
  handover: { schemaVersion: SCHEMA_VERSION, note, ...(published ? { published } : {}) }
});
const site = (id: string, name: string, accountId: string, kind: HostingSite['kind'] = 'site'): HostingSite => ({
  id,
  name,
  accountId,
  kind,
  url: null
});

describe('the record of where the site is published', () => {
  it('keeps only the names and the address, and refuses what is not one', () => {
    expect(handoverPublicationOf({ ...PUBLISHED, accountId: 'team_1', siteId: 'site-1', token: 'secret-token' })).toEqual(PUBLISHED);
    expect(handoverPublicationOf({ provider: 'netlify', kind: 'site', siteName: 'x' })).toEqual({
      provider: 'netlify',
      kind: 'site',
      siteName: 'x'
    });
    for (const bad of [
      { ...PUBLISHED, url: 'https://user:pw@x.test/' },
      { ...PUBLISHED, url: 'https://x.test/?sig=abc' },
      null,
      [],
      'netlify',
      { ...PUBLISHED, provider: 'ftp' },
      { ...PUBLISHED, kind: 'worker' },
      { ...PUBLISHED, siteName: '' },
      { ...PUBLISHED, accountName: 7 },
      { ...PUBLISHED, url: 'a\nb' },
      { ...PUBLISHED, url: 'https://x.test/\nmore' }
    ])
      expect(handoverPublicationOf(bad)).toBeNull();
    expect(handoverPublication({ schemaVersion: SCHEMA_VERSION, note: '' })).toBeNull();
    // The deployments the project put live there (#3070): each once, never more than eight, each a line of text.
    expect(handoverPublicationOf({ ...PUBLISHED, deployIds: ['dpl_1', 'dpl_2', 'dpl_1'] })).toEqual({
      ...PUBLISHED,
      deployIds: ['dpl_1', 'dpl_2']
    });
    for (const deployIds of ['dpl_1', [7], [''], ['a\nb'], Array.from({ length: 9 }, (_, i) => `dpl_${i}`)])
      expect(handoverPublicationOf({ ...PUBLISHED, deployIds })).toBeNull();
    expect(publicationSummary({ ...PUBLISHED, deployIds: ['dpl_1'] })).not.toContain('dpl_1');
    expect(publicationSummary(PUBLISHED)).toBe(
      'Netlify, account Harbour Team, site harbour-pottery (https://harbour-pottery.netlify.app/)'
    );
    expect(publicationSummary({ provider: 'cloudflare', kind: 'pages', siteName: 'shop' })).toBe('Cloudflare, Pages project shop');
    // The author's own web server (#2659): its folder by its public address, never the server, user or folder path.
    const folder: HandoverPublication = {
      provider: 'web-server',
      kind: 'folder',
      siteName: 'harbourpottery.test/shop',
      url: 'https://harbourpottery.test/shop/'
    };
    expect(
      handoverPublicationOf({ ...folder, server: { host: 'ftp.harbourpottery.test', username: 'harbour', folder: '/public_html/shop' } })
    ).toEqual(folder);
    expect(handoverPublicationOf({ ...folder, kind: 'site' })).toBeNull();
    expect(publicationSummary(folder)).toBe('Web server, Folder harbourpottery.test/shop (https://harbourpottery.test/shop/)');
  });

  it('is kept when the note is edited or cleared, and a note of nothing else is no document without it', () => {
    const edited = applyOperations(withNote(PUBLISHED, 'Hi'), [{ type: 'handover.update', note: 'Hello' }]).state;
    expect(edited.handover).toEqual({ schemaVersion: SCHEMA_VERSION, note: 'Hello', published: PUBLISHED });
    const cleared = applyOperations(edited, [{ type: 'handover.update', note: '  ' }]).state;
    expect(cleared.handover).toEqual({ schemaVersion: SCHEMA_VERSION, note: '', published: PUBLISHED });
    expect(applyOperations(withNote(undefined, 'Hi'), [{ type: 'handover.update', note: '' }]).state.handover).toBeUndefined();
  });

  it('is written to the handover document and read back, and a bad one never stops the project', async () => {
    const docs = stateToDocs(withNote(PUBLISHED));
    expect(JSON.parse(docs.get('siteorigin/handover.json')!)).toMatchObject({ note: '', published: PUBLISHED });
    const dir = mkdtempSync(join(tmpdir(), 'so-handover-published-'));
    onTearDown.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const [path, text] of docs) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const read = async (published: unknown) => {
      writeFileSync(join(dir, 'siteorigin/handover.json'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, note: '', published }));
      return readState(dir);
    };
    expect((await read(PUBLISHED)).handover?.published).toEqual(PUBLISHED);
    // A record that is not as the app writes it never stops the project: it is read as stored and used as none.
    expect(handoverPublication((await read({ provider: 'netlify' })).handover)).toBeNull();
    expect(handoverPublication((await read({ ...PUBLISHED, url: 'https://x.test/?sig=1' })).handover)).toBeNull();
  });
});

describe('the README’s handover section', () => {
  const trees = (s: ProjectState) => s.site.pageOrder.map((id) => ({ tree: s.pages[id], label: s.pages[id].title }));

  it('names the host, account, site and address when the project is published, and nothing of the kind when it is not', () => {
    const s = withNote(PUBLISHED);
    const text = projectHandover(s, trees(s));
    expect(text).toContain('- Published at: Netlify, account Harbour Team, site harbour-pottery (https://harbour-pottery.netlify.app/).');
    expect(text).toContain('invite whoever takes over');
    expect(projectHandover(fresh(), trees(fresh()))).not.toContain('Published at');
    // Given directly, as an export that has just read the project's own target does.
    expect(projectHandover(fresh(), trees(fresh()), null, PUBLISHED)).toContain('Published at: Netlify');
  });
});

describe('the welcome card on this computer', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k)
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('greets a handover that only says where the site is published, once, and again when that changes', () => {
    const doc = withNote(PUBLISHED).handover;
    expect(handoverUnseen(doc)).toBe(true);
    markHandoverDocSeen(doc);
    expect(handoverUnseen(doc)).toBe(false);
    expect(handoverUnseen({ ...doc!, published: { ...PUBLISHED, siteName: 'another' } })).toBe(true);
    expect(handoverSeenText({ schemaVersion: SCHEMA_VERSION, note: 'Hi' })).toBe('Hi');
    expect(handoverUnseen({ schemaVersion: SCHEMA_VERSION, note: '' })).toBe(false);
  });
});

describe('finding the named site among a host’s', () => {
  const sites = [
    site('a', 'harbour-pottery', 'acct_1'),
    site('b', 'harbour-pottery', 'acct_2'),
    site('c', 'harbour-docs', 'acct_2'),
    site('d', 'harbour-pottery', 'acct_2', 'pages')
  ];
  const accounts = new Map([
    ['acct_1', 'Ada'],
    ['acct_2', 'Harbour Team']
  ]);

  it('matches by name, kind and account name', () => {
    expect(publishedSiteIn(PUBLISHED, 'netlify', sites, accounts)?.id).toBe('b');
    expect(publishedSiteIn({ ...PUBLISHED, accountName: 'Ada' }, 'netlify', sites, accounts)?.id).toBe('a');
    expect(publishedSiteIn({ ...PUBLISHED, kind: 'pages', provider: 'cloudflare' }, 'cloudflare', sites, accounts)?.id).toBe('d');
  });

  it('marks none when the same name is in two accounts and the note names neither, unless its address tells them apart', () => {
    const twin = [
      { ...site('a', 'harbour-pottery', 'acct_1'), url: 'https://a.netlify.app/' },
      { ...site('b', 'harbour-pottery', 'acct_2'), url: 'https://b.netlify.app/' }
    ];
    const bare = { provider: 'netlify' as const, kind: 'site' as const, siteName: 'harbour-pottery' };
    expect(publishedSiteIn(bare, 'netlify', twin, accounts)).toBeNull();
    expect(publishedSiteIn({ ...bare, url: 'https://b.netlify.app/' }, 'netlify', twin, accounts)?.id).toBe('b');
  });

  it('marks none for a lone match of the name alone when its address is on another host', () => {
    const lone = [{ ...site('a', 'harbour-pottery', 'acct_1'), url: 'https://other.example.com/' }];
    const bare = {
      provider: 'netlify' as const,
      kind: 'site' as const,
      siteName: 'harbour-pottery',
      url: 'https://harbour-pottery.netlify.app/'
    };
    expect(publishedSiteIn(bare, 'netlify', lone, accounts)).toBeNull();
    expect(publishedSiteIn({ ...bare, accountName: 'Ada' }, 'netlify', lone, accounts)?.id).toBe('a');
    expect(publishedSiteIn(bare, 'netlify', [site('a', 'harbour-pottery', 'acct_1')], accounts)?.id).toBe('a');
  });

  it('finds none when the host, the kind, the name or the account differs, or nothing was published', () => {
    expect(publishedSiteIn(PUBLISHED, 'vercel', sites, accounts)).toBeNull();
    expect(publishedSiteIn({ ...PUBLISHED, siteName: 'gone' }, 'netlify', sites, accounts)).toBeNull();
    expect(publishedSiteIn({ ...PUBLISHED, accountName: 'Somebody Else' }, 'netlify', sites, accounts)).toBeNull();
    expect(publishedSiteIn(null, 'netlify', sites, accounts)).toBeNull();
  });
});
