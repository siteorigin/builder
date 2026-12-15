/**
 * Remark42 comments (#5800, shared/comments-remark42.ts): the settings it takes, the author's own server it loads from
 * as the assistant's review (down to an AI batch at commit), consent, hidden windows and the handover README have it,
 * and its client in the website and not in the editor. How it mounts and changes threads in a browser is
 * remark42-comments-browser.test.ts.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { CollectionComments, ProjectState } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { commentHostChange, commentHostText } = await import('@engine/comment-review');
const { formRoutingReview } = await import('@engine/form-routing');
const { RUNTIME_DIR, generateProject } = await import('@generator/index');
const { commentClientFile, commentConsentHosts, commentServices } = await import('@generator/comments');
const { checkCollectionComments, commentAdapter, commentAdapters, commentOrigins, forgetCommentHosts, rememberCommentHosts } =
  await import('@shared/comments');
const { draftNewComments } = await import('@shared/content');
const { quietRequest } = await import('@shared/integrations');
const { projectHandover } = await import('../../src/main/handover');
const { ProjectSession } = await import('../../src/main/project/session');

const HOST = 'https://remark42.example.org';
const OTHER = 'https://comments.example.net';
const on = (settings: Record<string, string> = {}): CollectionComments => ({
  provider: 'remark42',
  enabled: true,
  clickToLoad: true,
  settings: { host: HOST, siteId: 'blog', ...settings }
});
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const update = (value: CollectionComments | null) =>
  ({ type: 'collection.update', collectionId: 'journal', comments: value }) as EditOperation;
const journal = (value: CollectionComments | null): ProjectState => apply(createStarterState('journal', 'Studio', false), [update(value)]);

const dirs: string[] = [];
beforeEach(() => {
  env.userData = realpathSync(mkdtempSync(join(tmpdir(), 'so-remark42-')));
  dirs.push(env.userData);
});
afterEach(() => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  forgetCommentHosts();
});

describe('Remark42’s settings', () => {
  it('is offered after Cusdis, so turning comments on still starts with a provider that needs no server', () => {
    expect(commentAdapters().map((a) => a.id)).toEqual(['cusdis', 'remark42', 'hyvor-talk', 'giscus', 'disqus']);
    expect(draftNewComments()?.provider).toBe('cusdis');
    expect(commentAdapter('remark42')?.origins).toEqual([]);
  });

  it('need the author’s server as its https origin, and a Site ID as the server lists it', () => {
    expect(checkCollectionComments(on())).toEqual({ ok: true, value: on() });
    expect(checkCollectionComments(on({ host: ' https://Remark42.Example.org/ ', siteId: ' My_site.v2-1 ', theme: 'dark' }))).toEqual({
      ok: true,
      value: on({ siteId: 'My_site.v2-1', theme: 'dark' })
    });
    // It has no hosted service to fall back on.
    expect(checkCollectionComments(on({ host: '' }))).toEqual({
      ok: false,
      message: 'Remark42 needs its Server address.',
      field: 'settings.host'
    });
    expect(checkCollectionComments(on({ siteId: ' ' }))).toEqual({
      ok: false,
      message: 'Remark42 needs its Site ID.',
      field: 'settings.siteId'
    });
    for (const host of [
      'http://remark42.example.org',
      `${HOST}/remark42`,
      `${HOST}/web/embed.js`,
      `${HOST}?site=blog`,
      'https://user:pass@remark42.example.org',
      'https://localhost',
      'https://10.0.0.2',
      'https://remark42.local',
      'remark42.example.org'
    ])
      expect(checkCollectionComments(on({ host }))).toEqual({
        ok: false,
        message:
          'Enter the https:// address your own Remark42 is served from, such as https://comments.example.com, with no path after it.',
        field: 'settings.host'
      });
    for (const siteId of ['my site', 'blog,news', 'blog"', 'b/log', 'x'.repeat(65)])
      expect(checkCollectionComments(on({ siteId }))).toMatchObject({ ok: false, field: 'settings.siteId' });
  });

  it('take the three themes and no other', () => {
    for (const theme of ['auto', 'light', 'dark'])
      expect(checkCollectionComments(on({ theme }))).toEqual({ ok: true, value: on({ theme }) });
    expect(checkCollectionComments(on({ theme: 'sepia' }))).toEqual({
      ok: false,
      message: 'Remark42’s Theme is one of auto, light, dark.',
      field: 'settings.theme'
    });
  });
});

describe('where Remark42 loads from', () => {
  it('is the author’s server alone, and nothing while comments are off or can’t be used', () => {
    expect(commentOrigins(on())).toEqual([HOST]);
    expect(commentOrigins({ ...on(), enabled: false })).toEqual([]);
    expect(commentOrigins(on({ siteId: 'my site' }))).toEqual([]);
    expect(commentServices(journal(on()))).toEqual([{ provider: 'remark42', name: 'Remark42', origins: [HOST] }]);
  });

  it('asks visitors again when the server changes, and not when only its theme does', () => {
    const asked = commentConsentHosts(journal(on()));
    expect(commentConsentHosts(journal(on({ host: OTHER })))).not.toEqual(asked);
    expect(commentConsentHosts(journal(on({ theme: 'dark' })))).toEqual(asked);
  });

  it('is the author’s to allow when the assistant points it at a server, or at another one', () => {
    const none = journal(null);
    const change = commentHostChange(none, journal(on()))!;
    expect(change.added).toEqual([{ collection: 'Journal', provider: 'Remark42', hosts: [HOST] }]);
    expect(commentHostText(change)).toBe(
      `Comments on Journal entries load Remark42 from ${HOST}, whose code can run in the browser of any visitor who opens one.`
    );
    expect(commentHostChange(journal(on()), journal(on({ host: OTHER })))?.added).toEqual([
      { collection: 'Journal', provider: 'Remark42', hosts: [OTHER] }
    ]);
    // The same server with another Site ID or theme, or comments turned off, loads nothing new.
    expect(commentHostChange(journal(on()), journal(on({ siteId: 'news', theme: 'dark' })))).toBeNull();
    expect(commentHostChange(journal(on()), journal({ ...on(), enabled: false }))).toBeNull();
  });

  it('is refused in an AI batch until the author allows that server, and lands once they do', async () => {
    const AI = { label: 'AI', source: 'ai', collectionWrite: { kind: 'schema', collectionId: 'journal', action: 'update' } } as const;
    const s = await ProjectSession.create(join(env.userData, 'project'), journal(null));
    const batch = { operations: [update(on())] };
    const refused = await s.apply(batch, AI);
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe('SCOPE_MISMATCH');
    const review = formRoutingReview(refused.error)!;
    expect(review.comments).toEqual({ added: [{ collection: 'Journal', provider: 'Remark42', hosts: [HOST] }] });
    expect(s.state.collections.journal.settings.comments).toBeUndefined();
    const grant = s.grantFormRouting(review.id)!;
    expect((await s.apply(batch, { ...AI, formRouting: grant })).ok).toBe(true);
    expect(s.state.collections.journal.settings.comments).toEqual(on());
    // Another server is asked about again, and nothing of it saved until then; the author's own edit never is.
    const revision = s.revision;
    const moved = await s.apply({ operations: [update(on({ host: OTHER }))] }, AI);
    expect(moved.ok).toBe(false);
    expect(formRoutingReview(moved.error)?.comments).toEqual({ added: [{ collection: 'Journal', provider: 'Remark42', hosts: [OTHER] }] });
    expect([s.revision, s.state.collections.journal.settings.comments]).toEqual([revision, on()]);
    expect((await s.apply({ operations: [update(on({ host: OTHER }))] }, { label: 'Change Journal settings' })).ok).toBe(true);
    expect(s.state.collections.journal.settings.comments).toEqual(on({ host: OTHER }));
    await s.close();
  });

  it('is left out of SiteOrigin Studio’s hidden windows once a build has it, the script, its frame and its API alike', () => {
    const requests = [
      [`${HOST}/web/embed.js`, 'script'],
      [`${HOST}/web/iframe.html?site_id=blog`, 'subFrame'],
      [`${HOST}/api/v1/find?site=blog`, 'xhr']
    ] as const;
    for (const [url, type] of requests) expect(quietRequest(url, type)).toBe(false);
    rememberCommentHosts(journal(on()).collections);
    for (const [url, type] of requests) expect(quietRequest(url, type)).toBe(true);
    expect(quietRequest('https://remark42.example.org:8443/web/embed.js', 'script')).toBe(false);
  });

  it('is said in the handover README with the author’s server, and nothing of its Site ID', () => {
    const readme = (s: ProjectState) =>
      projectHandover(
        s,
        s.site.pageOrder.map((id) => ({ tree: s.pages[id], label: s.pages[id].title }))
      );
    const text = readme(journal(on({ siteId: 'private-site-7' })));
    expect(text).toContain(`- Journal: Remark42, self-hosted at \`${HOST}\`\n`);
    expect(text).not.toContain('private-site-7');
    expect(readme(journal({ ...on(), enabled: false }))).not.toContain('Remark42');
  });
});

describe('Remark42 in the generated project', () => {
  const file = `${RUNTIME_DIR}/${commentClientFile('remark42')}`;

  it('is its client in the website, given each entry’s canonical address, and nothing of it in the editor', () => {
    const s = apply(journal(on({ theme: 'dark' })), [{ type: 'site.update', baseUrl: 'https://studio.example/blog' }]);
    const files = generateProject(s);
    const client = files.get(file);
    expect(client).toContain(commentAdapter('remark42')!.client);
    expect(client).toContain("'/web/embed.js'");
    const pages = [...files.values()].filter((v): v is string => typeof v === 'string' && v.includes('<So_CommentRegion'));
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      expect(page).toMatch(/load=\{\(\) => import\("[^"]*\/comment-remark42\.js"\)\}/);
      expect(page).toContain(`settings={${JSON.stringify({ host: HOST, siteId: 'blog', theme: 'dark' })}}`);
      expect(page).toMatch(/url=\{"https:\/\/studio\.example\/blog\/[^"]+"\}/);
    }
    const editor = generateProject(s, { instrument: true });
    expect(editor.has(file)).toBe(false);
    expect([...editor.values()].filter((v) => typeof v === 'string' && (v.includes(HOST) || v.includes('embed.js')))).toEqual([]);
  });

  it('is a module that does nothing as it loads', async () => {
    const source = commentAdapter('remark42')!.client;
    const before = Object.keys(globalThis);
    const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
    expect(Object.keys(module)).toEqual(['mount']);
    expect(Object.keys(globalThis)).toEqual(before);
  });
});
