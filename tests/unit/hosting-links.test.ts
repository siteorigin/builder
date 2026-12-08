/**
 * The hosting links a project folder already holds (#4561): what Vercel's, Netlify's and Wrangler's link files name,
 * read from the project's root alone (never through a link, never past a link file's size), and what each comes to
 * against the sites the connected accounts list: one with one click, an ambiguous or incomplete one for the author to
 * choose or confirm, never taken on its own.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostingSite } from '@shared/hosting';
import {
  HOSTING_LINK_MAX_BYTES,
  linkHintOf,
  matchHostingLink,
  parseJsonc,
  readHostingLinks,
  topLevelTomlStrings,
  type HostingLinkListing
} from '../../src/main/hosting/links';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-hosting-links-')));
  dirs.push(d);
  return d;
};
const put = (dir: string, rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

describe('reading a link file', () => {
  it('takes Vercel’s project, team and name, and Netlify’s site', () => {
    expect(linkHintOf('.vercel/project.json', '{"projectId":"prj_abc","orgId":"team_xyz","projectName":"bookshop"}')).toEqual({
      provider: 'vercel',
      file: '.vercel/project.json',
      kind: 'site',
      siteId: 'prj_abc',
      siteName: 'bookshop',
      accountId: 'team_xyz'
    });
    // An older CLI writes no name.
    expect(linkHintOf('.vercel/project.json', '{"projectId":"prj_abc","orgId":"team_xyz"}')).not.toHaveProperty('siteName');
    expect(linkHintOf('.netlify/state.json', '{"siteId":"3f1c0b52-1d6e-4f6a-9b1e-7d2c8a0e5f11"}')).toEqual({
      provider: 'netlify',
      file: '.netlify/state.json',
      kind: 'site',
      siteId: '3f1c0b52-1d6e-4f6a-9b1e-7d2c8a0e5f11'
    });
  });

  it('takes a Wrangler file’s name and account, a Pages project when it names its build folder and a Worker otherwise', () => {
    const toml = [
      '# Bookshop',
      'name = "bookshop" # the Worker',
      "account_id = 'acc_123'",
      'main = "src/index.ts"',
      '',
      '[env.staging]',
      'name = "bookshop-staging"',
      'account_id = "acc_other"'
    ].join('\n');
    expect(linkHintOf('wrangler.toml', toml)).toEqual({
      provider: 'cloudflare',
      file: 'wrangler.toml',
      kind: 'worker',
      siteId: 'bookshop',
      siteName: 'bookshop',
      accountId: 'acc_123'
    });
    expect(linkHintOf('wrangler.toml', 'name = "shop-pages"\npages_build_output_dir = "./build"')).toMatchObject({
      kind: 'pages',
      siteId: 'shop-pages'
    });
    const jsonc = `{
      // Wrangler's own JSONC: comments and trailing commas
      "name": "shop//worker", /* a block comment */
      "account_id": "acc_9",
      "vars": { "A": "1", },
    }`;
    expect(linkHintOf('wrangler.jsonc', jsonc)).toMatchObject({ kind: 'worker', siteName: 'shop//worker', accountId: 'acc_9' });
    expect(linkHintOf('wrangler.json', '{"name":"p","pages_build_output_dir":"dist"}')).toMatchObject({ kind: 'pages' });
  });

  it('passes over a file that names no target or can’t be parsed', () => {
    expect(linkHintOf('.vercel/project.json', '{"orgId":"team_xyz"}')).toBeNull();
    expect(linkHintOf('.vercel/project.json', '{"projectId":"two\\nlines"}')).toBeNull();
    expect(linkHintOf('.netlify/state.json', '[]')).toBeNull();
    expect(linkHintOf('.netlify/state.json', '{"siteId":42}')).toBeNull();
    expect(linkHintOf('wrangler.toml', '[env.production]\nname = "only-in-a-table"')).toBeNull();
    expect(linkHintOf('wrangler.toml', 'name = """multi\nline"""')).toBeNull();
    expect(linkHintOf('wrangler.json', '{"name": ')).toBeNull();
  });

  it('parses JSONC and the top level of TOML as Wrangler does for the fields it needs', () => {
    expect(parseJsonc('{"a": "x // not a comment", /* c */ "b": [1, 2,],}')).toEqual({ a: 'x // not a comment', b: [1, 2] });
    expect(topLevelTomlStrings('a = "one \\"two\\""\n"b" = \'lit\\eral\'\nc = 3\n[t]\nd = "x"')).toEqual({
      a: 'one "two"',
      b: 'lit\\eral'
    });
  });
});

describe('the link files in a project folder', () => {
  it('reads each one at the project’s root, a bad one leaving the others', async () => {
    const dir = temp();
    put(dir, '.vercel/project.json', '{"projectId":"prj_1","orgId":"team_1"}');
    put(dir, '.netlify/state.json', 'not json');
    put(dir, 'wrangler.jsonc', '{ "name": "w", }');
    expect((await readHostingLinks(dir)).map((h) => [h.file, h.siteId])).toEqual([
      ['.vercel/project.json', 'prj_1'],
      ['wrangler.jsonc', 'w']
    ]);
    expect(await readHostingLinks(join(dir, 'missing'))).toEqual([]);
  });

  it('never reads one through a link, or one larger than a link file is', async () => {
    const dir = temp();
    const outside = temp();
    put(outside, 'project.json', '{"projectId":"prj_out","orgId":"team_out"}');
    put(outside, 'state.json', '{"siteId":"site-out"}');
    // A folder that is a link out of the project, and a file that is a link.
    symlinkSync(outside, join(dir, '.vercel'));
    mkdirSync(join(dir, '.netlify'));
    symlinkSync(join(outside, 'state.json'), join(dir, '.netlify/state.json'));
    put(dir, 'wrangler.toml', `name = "big"\n# ${'x'.repeat(HOSTING_LINK_MAX_BYTES)}`);
    expect(await readHostingLinks(dir)).toEqual([]);
  });
});

describe('what a link comes to against the connected accounts', () => {
  const site = (id: string, accountId: string, kind: HostingSite['kind'] = 'site', name = id): HostingSite => ({
    id,
    name,
    accountId,
    kind,
    url: null
  });
  const listing = (connectionId: string, sites: HostingSite[], partial = false): HostingLinkListing => ({
    connectionId,
    accounts: [...new Set(sites.map((s) => s.accountId))].map((id) => ({ id, name: `${id} name` })),
    sites,
    ...(partial ? { partial: true } : {})
  });
  const vercel = linkHintOf('.vercel/project.json', '{"projectId":"prj_1","orgId":"team_1","projectName":"shop"}')!;
  const cfNoAccount = linkHintOf('wrangler.toml', 'name = "shop"')!;
  const cfAccount = linkHintOf('wrangler.toml', 'name = "shop"\naccount_id = "acc_b"')!;

  it('imports one site with one click when the file names its account', () => {
    const r = matchHostingLink(vercel, 'full', [listing('hc_a', [site('prj_1', 'team_1', 'site', 'shop'), site('prj_2', 'team_1')])]);
    expect(r).toEqual({
      hint: vercel,
      state: 'ready',
      targets: [
        {
          provider: 'vercel',
          accountId: 'team_1',
          accountName: 'team_1 name',
          kind: 'site',
          siteId: 'prj_1',
          siteName: 'shop',
          mode: 'full',
          connectionId: 'hc_a'
        }
      ]
    });
    // In another team than the file names: not the linked project.
    expect(matchHostingLink(vercel, 'static', [listing('hc_a', [site('prj_1', 'team_2')])]).state).toBe('not-found');
  });

  it('asks the author to choose or confirm when the file doesn’t settle which site, never choosing on its own', () => {
    // A Worker named so in two accounts, and the file names neither.
    const two = matchHostingLink(cfNoAccount, 'full', [
      listing('hc_a', [site('shop', 'acc_a', 'worker')]),
      listing('hc_b', [site('shop', 'acc_b', 'worker'), site('shop', 'acc_b', 'pages')])
    ]);
    expect(two.state).toBe('confirm');
    expect(two.targets.map((t) => [t.connectionId, t.accountId, t.kind])).toEqual([
      ['hc_a', 'acc_a', 'worker'],
      ['hc_b', 'acc_b', 'worker']
    ]);
    // One found, but the file names no account: confirmed, not taken.
    expect(matchHostingLink(cfNoAccount, 'full', [listing('hc_a', [site('shop', 'acc_a', 'worker')])]).state).toBe('confirm');
    // The account named settles it.
    expect(
      matchHostingLink(cfAccount, 'full', [
        listing('hc_a', [site('shop', 'acc_a', 'worker')]),
        listing('hc_b', [site('shop', 'acc_b', 'worker')])
      ])
    ).toMatchObject({ state: 'ready', targets: [{ accountId: 'acc_b', connectionId: 'hc_b' }] });
  });

  it('says when its host isn’t connected, the site isn’t found or couldn’t all be read, or it takes the other way of publishing', () => {
    expect(matchHostingLink(vercel, 'static', [])).toMatchObject({ state: 'not-connected', targets: [] });
    expect(matchHostingLink(vercel, 'static', [listing('hc_a', [])])).toMatchObject({ state: 'not-found' });
    expect(matchHostingLink(vercel, 'static', [listing('hc_a', [], true)])).toMatchObject({ state: 'unchecked' });
    expect(matchHostingLink(vercel, 'static', [null])).toMatchObject({ state: 'unchecked' });
    // A Worker takes a full site alone.
    expect(matchHostingLink(cfAccount, 'static', [listing('hc_b', [site('shop', 'acc_b', 'worker')])])).toMatchObject({
      state: 'other-mode',
      targets: []
    });
  });
});
