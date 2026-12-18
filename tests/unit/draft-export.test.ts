/**
 * Draft pages through the export (issue 84): the editable project keeps a draft to edit but builds without it, reopens
 * with the draft back in place, and the website export refuses while published pages link to a draft.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASELINE_SECURITY_HEADERS } from '@generator/host-redirects';
import { icoImages } from './ico';
import { editorView } from './editor-feed';
import { partOf } from './controller-parts';
import type { EditOperation } from '@shared/ops';

const env = vi.hoisted(() => ({ userData: '', dialogs: 0, pick: null as null | (() => Promise<string>), builds: 0 }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    // A test that sets `pick` chooses a folder: whatever it does meanwhile happens while the picker is open.
    showOpenDialog: async () => (
      env.dialogs++,
      env.pick ? { canceled: false, filePaths: [await env.pick()] } : { canceled: true, filePaths: [] }
    ),
    showSaveDialog: async () => (env.dialogs++, { canceled: true })
  },
  utilityProcess: { fork: () => undefined }
}));

/** Every file under `dir`, as forward-slash paths relative to it. */
const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
    : [];

// The website build, without SvelteKit: each page module becomes the HTML file a static host serves at its address
// (its source stands in for the rendered page; a route named like a file, 404.html, is written as that file), and
// static/ is copied as it is. The tools are not copied.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  // The project's website tools are set up, so the website is built (#1395).
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    env.builds++;
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      // The not-found page's own source follows the route that shows it.
      const source = readFileSync(join(dir, 'src/routes', f), 'utf8');
      const shown = [...source.matchAll(/^\s*import NotFound from '(\.[^']+\/NotFound\.svelte)';$/gm)].map((m) =>
        readFileSync(join(dir, 'src/routes', dirname(f), m[1]), 'utf8')
      );
      writeFileSync(html, [source, ...shown].join('\n'));
    }
    return { ok: true, logs: [] };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/stage')>()),
  KeptTools: class {
    take = async () => ({ keep: async () => undefined });
  }
}));

const { Controller } = await import('../../src/main/controller');
const { ExternalChanges } = await import('../../src/main/controller/external-changes');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { editedGeneratedFile, isGeneratedReadme } = await import('../../src/main/export');
const { applyOperations } = await import('@pipeline/apply');
const { findTheme, listThemes, registerPacks } = await import('@catalogue/index');
const { SITE_HANDLE_USAGE } = await import('@generator/index');
const { setSiteIconRenderer, siteIconTiming, SITE_ICON_PATHS } = await import('../../src/main/project/site-icons');
const { renderSiteIcons } = await import('../../src/main/project/image-variants');
const { sha } = await import('../../src/main/project/fsutil');
const sharp = (await import('sharp')).default;

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-draft-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.dialogs = 0;
  env.pick = null;
  env.builds = 0;
});
afterEach(async () => {
  setSiteIconRenderer(null);
  siteIconTiming.budgetMs = 2_000;
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function open(dir: string) {
  const c = new Controller(() => null);
  c.send = () => undefined;
  // The preview runtime is not under test here.
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

/** A business site with an unlinked draft, Winter stock preview, at /winter-stock-preview/. */
async function projectWithDraft() {
  const dir = temp('project');
  const created = await ProjectSession.create(dir, createStarterState('business', 'Bookshop', false));
  await created.close();
  const c = await open(dir);
  const r = await c.apply({
    operations: [
      { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview' },
      { type: 'page.update', pageId: 'pg_winter01', draft: true }
    ]
  });
  expect(r.ok).toBe(true);
  expect(existsSync(join(dir, 'src/routes/winter-stock-preview/+page.svelte'))).toBe(true);
  return { c, dir };
}

/** The author's word to send both private documents with an editable export (#2194). */
const BOTH = { brief: true, tasks: true };

describe('exporting a project with a draft', () => {
  it('publishes the website without the draft or its old address, and says how many pages it published', async () => {
    // The draft moved from /winter-stock-preview/ to /winter/, and its old address was kept working.
    const dir = temp('project');
    let state = createStarterState('business', 'Bookshop', false);
    state = applyOperations(state, [
      { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview', route: '/winter/' },
      { type: 'page.update', pageId: 'pg_winter01', draft: true }
    ]).state;
    state.site.redirects = [{ from: '/winter-stock-preview/', pageId: 'pg_winter01' }];
    state.site.baseUrl = 'https://books.example';
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    expect(existsSync(join(dir, 'src/routes/winter-stock-preview/+page.svelte'))).toBe(true);
    const shown = Object.keys(c.snapshot()!.state.pages).filter((id) => id !== 'pg_winter01');
    const out = temp('out');
    env.pick = async () => out;
    const r = await c.exportStatic('folder', shown);
    expect(r).toMatchObject({ ok: true, message: 'Exported 3 pages.' });
    const site = filesIn(r.path!);
    expect(site).toEqual(expect.arrayContaining(['index.html', 'about/index.html', 'contact/index.html', 'sitemap.xml', 'robots.txt']));
    expect(site.filter((f) => /winter/.test(f))).toEqual([]);
    expect(readFileSync(join(r.path!, 'sitemap.xml'), 'utf8')).not.toContain('winter');
    // The project still has the draft to edit and preview.
    expect(existsSync(join(dir, 'src/routes/winter/+page.svelte'))).toBe(true);
    expect(existsSync(join(dir, 'src/routes/winter-stock-preview/+page.svelte'))).toBe(true);
    expect(c.snapshot()!.state.pages.pg_winter01.draft).toBe(true);
  });

  it('#6504: calls scheduled entries what they are in the editable project’s notes, not drafts', async () => {
    const dir = temp('project');
    const scheduled = (entryId: string, title: string): EditOperation => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId,
      title,
      draft: false,
      publishAt: '2999-01-01T09:00:00Z'
    });
    const state = applyOperations(createStarterState('business', 'Bookshop', false), [
      { type: 'collection.create', collectionId: 'posts' },
      scheduled('en_spring01', 'Spring stock'),
      scheduled('en_summer01', 'Summer stock')
    ]).state;
    await (await ProjectSession.create(dir, state)).close();
    mkdirSync(join(dir, 'static/blog/spring-stock'), { recursive: true });
    writeFileSync(join(dir, 'static/blog/spring-stock/index.html'), '<p>An older copy</p>');
    const c = await open(dir);
    const r = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(r.ok).toBe(true);
    expect(r.warnings).toContainEqual(
      expect.stringMatching(/^The scheduled entries (Spring|Summer) stock and (Spring|Summer) stock are kept in the project/)
    );
    expect(r.warnings).toContain(
      'static/blog/spring-stock/index.html is served at /blog/spring-stock/, the address of the scheduled entry Spring stock, so a build of the exported project publishes it there. Remove or move the file before building.'
    );
    expect(r.warnings.filter((w) => /draft/i.test(w))).toEqual([]);
  });

  it('#4213: names a collection index it delivers with no published entry on it, until an entry is published', async () => {
    const dir = temp('project');
    const state = applyOperations(createStarterState('business', 'Bookshop', false), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring01', title: 'Spring stock', publishedAt: '2026-01-12', draft: true }
    ]).state;
    state.site.baseUrl = 'https://books.example';
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    env.pick = async () => temp('out');
    const r = await c.exportStatic('folder');
    // The index goes out with nothing on it, in the sitemap, and the result says so.
    expect(r).toMatchObject({ ok: true, message: 'Exported 3 pages and an empty index for Posts at /blog/.' });
    expect(filesIn(r.path!)).toContain('blog/index.html');
    const sitemap = readFileSync(join(r.path!, 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://books.example/blog/</loc>');
    expect(sitemap).not.toContain('spring-stock');
    // Published, the entry is what the index lists.
    expect(
      (await c.apply({ operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring01', draft: false }] })).ok
    ).toBe(true);
    env.pick = async () => temp('again');
    expect(await c.exportStatic('folder')).toMatchObject({ ok: true, message: 'Exported 3 pages and 1 entry from Posts.' });
  });

  it('#2616: delivers only the holding page while Coming soon is on, past links to drafts and the author’s own routes, keeping the project whole', async () => {
    const dir = temp('project');
    const start = createStarterState('business', 'Bookshop', false);
    const home = { kind: 'page' as const, id: start.site.homePageId };
    // A published page that links to a draft, which would stop the whole website's export.
    let state = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview', route: '/winter/' },
      { type: 'page.update', pageId: 'pg_winter01', draft: true },
      { type: 'node.insert', newNodeId: 'n_winter', owner: home, parentId: null, componentId: 'cta.banner' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_winter', prop: 'primaryLink', value: { type: 'page', target: 'pg_winter01' } },
      { type: 'node.insert', newNodeId: 'n_enquire', owner: home, parentId: null, componentId: 'contact.form' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_enquire', prop: 'provider', value: 'endpoint' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_enquire', prop: 'endpoint', value: 'https://forms.books.example/ask' },
      { type: 'site.update', visibility: 'coming-soon', holdingTitle: 'The bookshop opens in May' }
    ]).state;
    state.site.redirects = [{ from: '/old-about/', pageId: Object.values(state.pages).find((p) => p.route === '/about/')!.id }];
    state.site.baseUrl = 'https://books.example';
    await (await ProjectSession.create(dir, state)).close();
    // A page of the author's own, beside the generated ones, with a helper module code elsewhere may import; and an HTML
    // page, a Markdown copy and a file of the author's own in static/.
    mkdirSync(join(dir, 'src/routes/members'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/members/+page.svelte'), '<h1>Members only</h1>\n');
    writeFileSync(join(dir, 'src/routes/members/roster.js'), 'export const roster = [];\n');
    mkdirSync(join(dir, 'static/press'), { recursive: true });
    writeFileSync(join(dir, 'static/press/index.html'), '<h1>Press</h1>\n');
    writeFileSync(join(dir, 'static/press.md'), '# Press\n');
    writeFileSync(join(dir, 'static/price-list.txt'), 'Prices\n');
    let c = await open(dir);
    const out = temp('out');
    env.pick = async () => out;
    const r = await c.exportStatic('folder');
    expect(r).toMatchObject({ ok: true, message: 'Exported 1 page.' });
    const site = filesIn(r.path!);
    expect(site.filter((f) => f.endsWith('.html')).sort()).toEqual(['404.html', 'index.html']);
    expect(site).not.toContain('sitemap.xml');
    expect(site.filter((f) => /press/.test(f))).toEqual([]);
    // A file that is no page goes as it is.
    expect(site).toContain('price-list.txt');
    expect(site).toContain('robots.txt');
    const index = readFileSync(join(r.path!, 'index.html'), 'utf8');
    expect(index).toContain('class="so-holding"');
    expect(index).toContain('The bookshop opens in May');
    expect(index).toContain('<meta name="robots" content="noindex" />');
    expect(readFileSync(join(r.path!, '404.html'), 'utf8')).toContain('class="so-holding"');
    // No old address is kept working: it would lead to a page the website doesn't have.
    expect(site.filter((f) => f === '_redirects' || /old-about/.test(f))).toEqual([]);
    // The project keeps every page, and the author's own.
    expect(existsSync(join(dir, 'src/routes/about/+page.svelte'))).toBe(true);
    expect(existsSync(join(dir, 'src/routes/members/+page.svelte'))).toBe(true);
    expect(existsSync(join(dir, 'static/press/index.html'))).toBe(true);
    expect(readFileSync(join(dir, 'src/routes/+page.svelte'), 'utf8')).not.toContain('so-holding');
    // The files hold no post, and the record says so, after a reopening too (#5709).
    expect(c.snapshot()!.heldExport).toBe(true);
    // Nor any form (#6859).
    expect(c.snapshot()!.exportedForms).toEqual({});
    await vi.waitFor(() => expect(readFileSync(join(dir, '.siteorigin/export-history.json'), 'utf8')).toContain('"holding": true'));
    await c.close();
    c = await open(dir);
    expect(c.snapshot()!.heldExport).toBe(true);
    expect(c.snapshot()!.exportedForms).toEqual({});

    // Public again, the next export is the whole website.
    expect(
      (
        await c.apply({
          operations: [
            { type: 'site.update', visibility: 'public' },
            { type: 'node.remove', owner: home, nodeId: 'n_winter' }
          ]
        })
      ).ok
    ).toBe(true);
    const again = temp('again');
    env.pick = async () => again;
    const whole = await c.exportStatic('folder');
    expect(whole.ok).toBe(true);
    expect(filesIn(whole.path!)).toEqual(
      expect.arrayContaining([
        'index.html',
        'about/index.html',
        'contact/index.html',
        'members/index.html',
        'press/index.html',
        'press.md',
        'sitemap.xml'
      ])
    );
    expect(c.snapshot()!.heldExport).toBeUndefined();
    expect(c.snapshot()!.exportedForms?.contact).toContain('https://forms.books.example/ask');
    expect(readFileSync(join(whole.path!, 'index.html'), 'utf8')).not.toContain('so-holding');
  });

  /** A site with nothing to say of it: a public URL, and a Home page with something on it. */
  function cleanSite() {
    const blank = createStarterState('blank', 'Bookshop', false);
    const state = applyOperations(blank, [
      { type: 'node.insert', owner: { kind: 'page', id: blank.site.homePageId }, componentId: 'intro.page', index: 0 }
    ]).state;
    state.site.baseUrl = 'https://books.example';
    return state;
  }

  it('#817: a clean site with a public URL exports with nothing to fix, and its hosting guidance beside the warnings', async () => {
    const dir = temp('project');
    const state = cleanSite();
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r.ok).toBe(true);
    // This file's stand-in build writes each page's Svelte source, which has no <html lang>: the one note that gives
    // rise to is the stand-in's. tests/e2e/export.mjs runs the real build and expects no notes at all.
    const stand = /^“Home” \(\/\) was built without a language/;
    expect(r.warnings.filter((w) => !stand.test(w))).toEqual([]);
    expect((r.notes ?? []).filter((n) => !stand.test(n.message))).toEqual([]);
    expect(r.hosting).toMatch(
      /^Addresses your site does not have show its not-found page, 404\.html\. Cloudflare Pages, Netlify and Vercel .* set the 404 error document to \/404\.html\. /
    );
    expect((c.snapshot()!.recentExports[0].notes ?? []).filter((n) => /404\.html/.test(n.message))).toEqual([]);
  });

  it('#2291: a site under a sub-path says where its host rules and robots.txt go, and its robots.txt opens only the site', async () => {
    const dir = temp('project');
    const state = cleanSite();
    state.site.baseUrl = 'https://books.example/handbook';
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r.ok).toBe(true);
    expect(r.hosting).toContain(
      'Cloudflare Pages and Netlify read _headers only at the root of what they publish: when the website goes into /handbook/ there'
    );
    expect(r.hosting).toContain('Crawlers read robots.txt only at the root of the domain (/robots.txt)');
    expect(r.hosting).not.toContain('_redirects');
    expect(readFileSync(join(r.path!, 'robots.txt'), 'utf8')).toBe(
      'User-agent: *\nAllow: /handbook$\nAllow: /handbook/\nAllow: /handbook?\n\nSitemap: https://books.example/handbook/sitemap.xml\n'
    );
  });

  it('#1903: a Site search asking SearchSocket with no address is named after the forms, leading to Site search, in both exports', async () => {
    const dir = temp('project');
    const clean = cleanSite();
    const state = applyOperations(clean, [
      { type: 'node.insert', owner: { kind: 'page', id: clean.site.homePageId }, componentId: 'site.search' },
      // A contact form with no service chosen: its note leads, and the search's follows.
      { type: 'node.insert', owner: { kind: 'page', id: clean.site.homePageId }, componentId: 'contact.form' },
      { type: 'site.update', search: { provider: 'searchsocket' } } as Parameters<typeof applyOperations>[1][number]
    ]).state;
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const search = {
      message: expect.stringMatching(
        /^Site search uses Upstash search \(SearchSocket\), but no Search address is set, so every search on the website fails\./
      ),
      destination: { kind: 'site', field: 'search' }
    };
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r.ok).toBe(true);
    expect(r.notes?.[0].destination?.kind).toBe('form');
    expect(r.notes?.[1]).toEqual(search);
    expect(r.warnings.slice(0, 2)).toEqual(r.notes!.slice(0, 2).map((n) => n.message));
    expect(c.snapshot()!.recentExports[0].notes?.[1]).toEqual(search);
    // The editable project stays available, and names it too.
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok).toBe(true);
    expect(source.notes?.map((n) => n.destination?.kind)).toEqual(['form', 'site']);
    expect(source.notes?.[1]).toEqual(search);
  });

  it('#884: the editable project’s export says private files were left out without counting it as a note', async () => {
    const dir = temp('project');
    const state = cleanSite();
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const r = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(r).toMatchObject({
      ok: true,
      message: 'Editable project exported.',
      contents: ['Private files such as .env, keys and credentials were left out.']
    });
    expect(r.warnings).toEqual([]);
    expect(r.notes).toEqual([]);
    expect(c.snapshot()!.recentExports[0].notes).toEqual([]);
    const zip = await c.exportSourceTo(join(temp('out'), 'handoff.zip'), 'zip');
    expect(zip).toMatchObject({
      ok: true,
      message: 'Editable project exported.',
      contents: ['Private files such as .env, keys and credentials were left out.'],
      warnings: [],
      notes: []
    });
  });

  it('#2194: sends the brief and to-do list with the editable project only when asked, as the project holds them', async () => {
    const dir = temp('project');
    await (await ProjectSession.create(dir, cleanSite())).close();
    const c = await open(dir);
    expect(
      await c.apply({
        operations: [
          { type: 'page.create', pageId: 'pg_next0001', title: 'Next season' },
          { type: 'page.update', pageId: 'pg_next0001', draft: true },
          { type: 'brief.update', notes: 'The hall key is with Ana.' },
          { type: 'task.add', taskId: 'task_spring001', title: 'Update the spring dates', target: { kind: 'page', pageId: 'pg_next0001' } }
        ]
      })
    ).toMatchObject({ ok: true });
    // Copies left beside them, which can hold notes since taken out.
    for (const copy of ['brief (1).json', 'brief (conflicted copy).json', '.brief (1).json.swp'])
      writeFileSync(join(dir, 'siteorigin', copy), 'Notes since taken out');
    writeFileSync(join(dir, 'siteorigin/tasks.json~'), 'Notes since taken out');
    const notesIn = (root: string) => filesIn(join(root, 'siteorigin')).filter((f) => /brief|tasks/i.test(f));

    const plain = await c.exportSourceTo(join(temp('out'), 'plain'));
    expect(plain).toMatchObject({
      ok: true,
      message: 'Editable project exported.',
      contents: ['Private files such as .env, keys and credentials were left out.']
    });
    expect(notesIn(plain.path!)).toEqual([]);
    expect(c.snapshot()!.recentExports[0]).not.toHaveProperty('privateNotes');

    const handover = await c.exportSourceTo(join(temp('out'), 'handover'), 'folder', BOTH);
    expect(handover).toMatchObject({
      ok: true,
      message: 'Editable project exported.',
      contents: [
        'Private files such as .env, keys and credentials were left out.',
        'The project brief and to-do list are included: anyone with this copy can read them.'
      ],
      warnings: plain.warnings
    });
    expect(notesIn(handover.path!)).toEqual(['brief.json', 'tasks.json']);
    for (const f of ['siteorigin/brief.json', 'siteorigin/tasks.json'])
      expect(readFileSync(join(handover.path!, f), 'utf8')).toBe(readFileSync(join(dir, f), 'utf8'));
    expect(c.snapshot()!.recentExports[0]).toMatchObject({ privateNotes: true });
    // The copy opens with both.
    const successor = await open(handover.path!);
    expect(successor.snapshot()!.state.brief?.notes).toBe('The hall key is with Ana.');
    expect(successor.snapshot()!.state.tasks?.items.map((t) => t.title)).toEqual(['Update the spring dates']);

    // Only what was asked for: a brief the tick never named stays behind.
    const listOnly = await c.exportSourceTo(join(temp('out'), 'list-only'), 'folder', { brief: false, tasks: true });
    expect(notesIn(listOnly.path!)).toEqual(['tasks.json']);
    expect(listOnly.contents).toContainEqual(expect.stringMatching(/^The to-do list is included/));

    const briefOnly = await c.exportSourceTo(join(temp('out'), 'brief-only'), 'folder', { brief: true, tasks: false });
    expect(notesIn(briefOnly.path!)).toEqual(['brief.json']);

    // The next export leaves them out again unless asked again.
    const after = await c.exportSourceTo(join(temp('out'), 'after'));
    expect(after.ok).toBe(true);
    expect(notesIn(after.path!)).toEqual([]);
  });

  it('#2194: includes nothing, and says nothing of it, for a project with no brief or tasks, and names only what there is', async () => {
    const dir = temp('project');
    await (await ProjectSession.create(dir, cleanSite())).close();
    const c = await open(dir);
    const bare = await c.exportSourceTo(join(temp('out'), 'bare'), 'folder', BOTH);
    expect(bare).toMatchObject({
      ok: true,
      message: 'Editable project exported.',
      contents: ['Private files such as .env, keys and credentials were left out.']
    });
    expect(c.snapshot()!.recentExports[0]).not.toHaveProperty('privateNotes');
    expect(await c.apply({ operations: [{ type: 'task.add', taskId: 'task_spring001', title: 'Update the spring dates' }] })).toMatchObject(
      { ok: true }
    );
    const listed = await c.exportSourceTo(join(temp('out'), 'listed'), 'folder', BOTH);
    expect(listed.contents?.at(-1)).toBe('The to-do list is included: anyone with this copy can read it.');
    expect(existsSync(join(listed.path!, 'siteorigin/brief.json'))).toBe(false);
    expect(existsSync(join(listed.path!, 'siteorigin/tasks.json'))).toBe(true);
  });

  it('#2194: asked of an opening since closed, includes nothing and asks for no folder', async () => {
    const dir = temp('project');
    await (await ProjectSession.create(dir, cleanSite())).close();
    const c = await open(dir);
    const r = await c.exportSource('folder', { workspaceKey: 'another-opening', ...BOTH });
    expect(r).toMatchObject({ ok: false, message: 'The project was closed before the export started.' });
    expect(env.dialogs).toBe(0);
    // Asked of this opening, it goes through the folder chooser with it.
    expect(await c.apply({ operations: [{ type: 'brief.update', notes: 'The hall key is with Ana.' }] })).toMatchObject({ ok: true });
    const out = temp('chosen');
    env.pick = async () => out;
    const chosen = await c.exportSource('folder', { workspaceKey: c.openingKey!, ...BOTH });
    expect(chosen).toMatchObject({ ok: true });
    expect(env.dialogs).toBe(1);
    expect(existsSync(join(chosen.path!, 'siteorigin/brief.json'))).toBe(true);
  });

  it('#2194: refuses to send a brief or to-do list changed outside the app and not loaded yet', async () => {
    // The change stays unloaded: nothing watches the folder here.
    vi.spyOn(ExternalChanges.prototype as unknown as { watchExternalChanges: () => void }, 'watchExternalChanges').mockImplementation(
      () => undefined
    );
    const dir = temp('project');
    await (await ProjectSession.create(dir, cleanSite())).close();
    const c = await open(dir);
    expect(await c.apply({ operations: [{ type: 'brief.update', notes: 'The door code is 1234.' }] })).toMatchObject({ ok: true });
    // A to-do list written while the project had none, then the brief removed.
    writeFileSync(join(dir, 'siteorigin/tasks.json'), '{}');
    expect(await c.exportSourceTo(join(temp('out'), 'added'), 'folder', BOTH)).toMatchObject({
      ok: false,
      message: 'siteorigin/tasks.json changed outside the app. Export again in a moment.'
    });
    rmSync(join(dir, 'siteorigin/tasks.json'));
    rmSync(join(dir, 'siteorigin/brief.json'));
    const dest = join(temp('out'), 'removed');
    expect(await c.exportSourceTo(dest, 'folder', BOTH)).toMatchObject({
      ok: false,
      message: 'siteorigin/brief.json changed outside the app. Export again in a moment.'
    });
    expect(existsSync(dest)).toBe(false);
    vi.restoreAllMocks();
  });

  it('#1477: the editable project’s export names the installed theme whoever edits it needs, at the release it records', async () => {
    const packs = listThemes();
    const harbour = (version: string, name: string) => ({
      ...findTheme('foundation-alt')!,
      name,
      version,
      source: 'user' as const,
      digest: `d-${version}`
    });
    registerPacks([...packs.filter((p) => p.id !== 'foundation-alt'), harbour('1.2.0', 'Harbour')]);
    try {
      const dir = temp('project');
      await (
        await ProjectSession.create(dir, applyOperations(cleanSite(), [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state)
      ).close();
      // A newer release installed since, with the one the project adopted kept beside it (#5350), opens it, and the
      // project's own release is the one named (#5351), on one line, at the version recorded.
      registerPacks(
        [...packs.filter((p) => p.id !== 'foundation-alt'), harbour('1.3.0', 'Harbour Next')],
        [harbour('1.2.0', 'Harbour\nStudio')]
      );
      const c = await open(dir);
      expect(c.snapshot()!.state.themeLock.theme).toMatchObject({ id: 'foundation-alt', version: '1.2.0' });
      const note =
        'This project uses the installed theme Harbour Studio (foundation-alt) 1.2.0. Anyone who opens it in SiteOrigin Studio needs that theme installed first, the same copy of 1.2.0, or the project opens read-only until they download that release or update the project to a newer one: send them a copy of the theme pack with it.';
      const r = await c.exportSourceTo(join(temp('out'), 'handoff'));
      expect(r.ok).toBe(true);
      expect(r.warnings).toContain(note);
      expect(r.notes?.map((n) => n.message)).toContain(note);
      expect(c.snapshot()!.recentExports[0].notes?.map((n) => n.message)).toContain(note);
      const readme = readFileSync(join(r.path!, 'README.md'), 'utf8');
      expect(readme).toContain('This project uses the installed theme Harbour Studio (`foundation-alt`) 1.2.0,');
      expect(isGeneratedReadme(readme)).toBe(true);
      // The website needs no theme to be published: its export says nothing of it.
      const site = await c.buildStaticTo(join(temp('out'), 'site'));
      expect(site.ok).toBe(true);
      expect(site.warnings.join('\n')).not.toContain('Harbour');
      await c.close();
    } finally {
      registerPacks(packs);
    }
  });

  it('#1550: names a published page with nothing on it in the notes of both exports', async () => {
    const dir = temp('project');
    await (await ProjectSession.create(dir, createStarterState('blank', 'Bookshop', false))).close();
    const c = await open(dir);
    const built = await c.buildStaticTo(join(temp('out'), 'site'));
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    for (const r of [built, source]) {
      expect(r.ok).toBe(true);
      expect(r.warnings).toContain('Home (/)');
    }
  });

  it('#884: counts the published entries by their collection, as the Export dialog does', async () => {
    const dir = temp('project');
    let state = createStarterState('business', 'Bookshop', false);
    state = applyOperations(state, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_aaaa1', title: 'Opening day', publishedAt: '2026-01-12', draft: false },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_aaaa2', title: 'Winter hours', publishedAt: '2026-01-13', draft: false },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_aaaa3', title: 'Coming soon', publishedAt: '2026-01-14', draft: true }
    ]).state;
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/^Exported \d+ pages and 2 entries from Posts\.$/);
  });

  it('#881: both exports name a section that has nothing to show, and a draft’s is left out', async () => {
    const dir = temp('project');
    let state = createStarterState('blank', 'Bookshop', false);
    state.site.baseUrl = 'https://books.example';
    state = applyOperations(state, [
      { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview' },
      { type: 'page.update', pageId: 'pg_winter01', draft: true }
    ]).state;
    const { installComponent, makeInstance } = await import('@engine/install');
    for (const pageId of [state.site.homePageId, 'pg_winter01']) {
      const video = makeInstance(state.components[installComponent(state, 'media.video')], {});
      state.pages[pageId].nodes[video.id] = video;
      state.pages[pageId].rootIds.push(video.id);
    }
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const lines = [
      'A section has nothing to show visitors. Give it content, or remove it (Project health leads to it):',
      'Video on Home: “Take a look around” has no video'
    ];
    const site = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(site.ok).toBe(true);
    expect(site.warnings.filter((w) => /section|Video/.test(w))).toEqual(lines);
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok).toBe(true);
    expect(source.warnings.filter((w) => /section|Video/.test(w))).toEqual(lines);
  });

  it('names a rule too long for Cloudflare Pages in the website’s export and the editable project’s (#2238)', async () => {
    const dir = temp('project');
    const long = 'x'.repeat(440);
    const from = `/${'a'.repeat(60)}/${'b'.repeat(60)}/`;
    const state = applyOperations(createStarterState('business', 'Bookshop', false), [
      { type: 'redirect.add', from: '/next/', to: `/about/#${long}` },
      { type: 'redirect.add', from, to: `/next/?q=${long}` }
    ]).state;
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const said = expect.stringContaining(`The rule for the old address ${from} is too long for Cloudflare Pages`);
    expect((await c.buildStaticTo(join(temp('out'), 'site'))).warnings).toContainEqual(said);
    expect((await c.exportSourceTo(join(temp('out'), 'handoff'))).warnings).toContainEqual(said);
  });

  it('publishes the hosts’ 301 rules for the published redirects only, with vercel.json at the website’s root (#581)', async () => {
    const dir = temp('project');
    let state = createStarterState('business', 'Bookshop', false);
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!.id;
    state = applyOperations(state, [
      { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview', route: '/winter/' },
      { type: 'page.update', pageId: 'pg_winter01', draft: true },
      { type: 'redirect.add', from: '/winter-stock-preview/', pageId: 'pg_winter01' },
      { type: 'redirect.add', from: '/teaser/', to: '/winter-stock-preview/' },
      { type: 'redirect.add', from: '/team/', pageId: about }
    ]).state;
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    // The editable project keeps every rule, for the preview.
    expect(readFileSync(join(dir, 'static/_redirects'), 'utf8')).toContain('/teaser/ /winter/ 301');
    const shown = Object.keys(c.snapshot()!.state.pages).filter((id) => id !== 'pg_winter01');
    const out = temp('out');
    env.pick = async () => out;
    const r = await c.exportStatic('folder', shown);
    expect(r).toMatchObject({ ok: true });
    // #817, #3101: the hosting guidance names every host the rules are written for, and is not a warning.
    expect(r.hosting).toContain(
      'Cloudflare Pages, Netlify and Vercel use it automatically when they publish the exported website as it is.'
    );
    expect([...r.warnings, ...(r.notes ?? []).map((n) => n.message)].filter((w) => /404\.html/.test(w))).toEqual([]);
    expect(
      readFileSync(join(r.path!, '_redirects'), 'utf8')
        .split('\n')
        .filter((l) => l && !l.startsWith('#'))
    ).toEqual(['/team/ /about/ 301!', '/team/ /about/ 301', '/team /about/ 301']);
    expect(JSON.parse(readFileSync(join(r.path!, 'vercel.json'), 'utf8'))).toEqual({
      headers: [
        { source: '/_app/immutable/(.*)', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
        { source: '/(.*)', headers: BASELINE_SECURITY_HEADERS.map(([key, value]) => ({ key, value })) }
      ],
      redirects: [
        { source: '/team/', destination: '/about/', statusCode: 301 },
        { source: '/team', destination: '/about/', statusCode: 301 }
      ]
    });
    // #1487: the built website carries the caching rules Cloudflare Pages and Netlify read, at its root.
    expect(readFileSync(join(r.path!, '_headers'), 'utf8')).toContain(
      '\n/_app/immutable/*\n  Cache-Control: public, max-age=31536000, immutable\n'
    );
    // #1905: and the empty .nojekyll that keeps GitHub Pages from dropping _app/ and every other name starting with _.
    expect(readFileSync(join(r.path!, '.nojekyll'), 'utf8')).toBe('');
    expect(existsSync(join(r.path!, 'team/index.html'))).toBe(true);
    expect(filesIn(r.path!).filter((f) => /winter|teaser/.test(f))).toEqual([]);
    // The editable project's export keeps the drafts' rules out of its own build too.
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok).toBe(true);
    expect(readFileSync(join(source.path!, 'static/_redirects'), 'utf8')).not.toMatch(/winter|teaser/);
    expect(readFileSync(join(source.path!, 'static/.nojekyll'), 'utf8')).toBe('');
    expect(JSON.parse(readFileSync(join(source.path!, 'vercel.json'), 'utf8')).redirects).toHaveLength(2);
    // Its README says how those rules reach Vercel from a build of its own.
    expect(readFileSync(join(source.path!, 'README.md'), 'utf8')).toContain('copy `vercel.json` into `build/` after each build');
  });

  it('issue 1363: publishes an old address kept at a draft’s address, and still refuses a file of the draft’s there', async () => {
    const dir = temp('project');
    let state = createStarterState('business', 'Bookshop', false);
    const about = Object.values(state.pages).find((p) => p.title === 'About')!.id;
    state = applyOperations(state, [
      { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview', route: '/winter/' },
      { type: 'page.update', pageId: 'pg_winter01', draft: true }
    ]).state;
    state.site.redirects = [{ from: '/winter/', pageId: about }];
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    // The editor shows the draft there.
    expect(readFileSync(join(dir, 'src/routes/winter/+page.svelte'), 'utf8')).not.toContain('is an old address of a page');
    const ok = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(ok).toMatchObject({ ok: true });
    const page = readFileSync(join(ok.path!, 'winter/index.html'), 'utf8');
    expect(page).toContain('/winter/ is an old address of a page');
    expect(page).not.toContain('Winter stock preview');
    expect(readFileSync(join(ok.path!, '_redirects'), 'utf8')).toContain('/winter/ /about/ 301');
    // Nothing else of the author's at that address is the old address's own: each would publish the draft.
    const dest = join(temp('out'), 'site');
    const refused = async (file: string, message: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), '<p>An older copy of Winter stock preview</p>');
      expect(await c.buildStaticTo(dest)).toMatchObject({ ok: false, message });
      expect(existsSync(dest)).toBe(false);
      rmSync(join(dir, file));
    };
    await refused(
      'static/winter.html',
      'The website has a page at /winter/, which leads to the draft Winter stock preview. Remove the file that puts it there, then export again.'
    );
    await refused(
      'static/winter/index.html.md',
      'The website has a Markdown copy of the draft Winter stock preview at /winter/index.html.md. Remove the file that puts it there, then export again.'
    );
    await refused(
      'static/winter/index.html',
      'The website has static/winter/index.html at /winter/, the address of the draft Winter stock preview. Remove or move the file, then export again.'
    );
    await refused(
      'src/routes/winter/+layout.svelte',
      'The website has src/routes/winter/+layout.svelte at /winter/, the address of the draft Winter stock preview. Remove or move the file, then export again.'
    );
    await refused(
      'src/routes/winter/+page.server.ts',
      'The website has src/routes/winter/+page.server.ts at /winter/, the address of the draft Winter stock preview. Remove or move the file, then export again.'
    );
    // A backup, or an error page, shows nothing in the old address's place.
    for (const file of ['src/routes/winter/+layout.svelte.bak', 'src/routes/winter/+error.svelte'])
      writeFileSync(join(dir, file), '<p>An older copy</p>');
    expect((await c.buildStaticTo(dest)).ok).toBe(true);
  });

  it('issue 5965: leaves an old address with no page of its own to its rule, and stops on a file at that very spelling', async () => {
    const dir = temp('project');
    const start = createStarterState('business', 'Bookshop', false);
    const about = Object.values(start.pages).find((p) => p.title === 'About')!.id;
    // "ガ" in two letters: an old address with no folder of its own (a page at "/ガ/" in one letter would refuse it, #6120).
    const apart = '/\u30ab\u3099/';
    const state = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview', route: '/winter/', draft: true },
      { type: 'redirect.add', from: apart, pageId: 'pg_winter01' },
      { type: 'redirect.add', from: '/Agenda/', pageId: about }
    ]).state;
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    // Files at other spellings answer at their own addresses alone, whatever this disk says of them.
    writeFileSync(join(dir, 'static/agenda'), 'another file');
    const ok = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(ok).toMatchObject({ ok: true });
    expect(readFileSync(join(ok.path!, '_redirects'), 'utf8')).toContain('/Agenda/ /about/ 301');
    expect(readdirSync(ok.path!)).not.toContain('Agenda');
    rmSync(join(dir, 'static/agenda'));
    const dest = join(temp('out'), 'site');
    for (const file of ['Agenda', 'Agenda.html', 'Agenda/index.html']) {
      mkdirSync(dirname(join(dir, 'static', file)), { recursive: true });
      writeFileSync(join(dir, 'static', file), '<p>An older page</p>');
      expect(await c.buildStaticTo(dest), file).toMatchObject({
        ok: false,
        message:
          'The website has its own file at /Agenda/, an old address that should send visitors on. Remove or rename the file in static/, or remove the redirect, then export again.'
      });
      rmSync(join(dir, 'static', file.split('/')[0]), { recursive: true });
    }
  });

  it('refuses to publish anything at a draft’s address, even a file of the author’s own', async () => {
    const { c, dir } = await projectWithDraft();
    mkdirSync(join(dir, 'static/winter-stock-preview'), { recursive: true });
    writeFileSync(join(dir, 'static/winter-stock-preview/index.html'), '<p>An older copy</p>');
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message:
        'The website has a page at /winter-stock-preview/, which leads to the draft Winter stock preview. Remove the file that puts it there, then export again.'
    });
    expect(env.builds).toBe(1);
    expect(existsSync(dest)).toBe(false);
    // The editable project keeps the author's file, and says a build of it would publish the file there.
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok).toBe(true);
    expect(source.warnings).toContain(
      'static/winter-stock-preview/index.html is served at /winter-stock-preview/, the address of the draft Winter stock preview, so a build of the exported project publishes it there. Remove or move the file before building.'
    );
  });

  it('issue 588: publishes llms.txt and the Markdown copies without the draft, and refuses a Markdown copy at a draft’s address', async () => {
    const { c, dir } = await projectWithDraft();
    expect((await c.apply({ operations: [{ type: 'site.update', llmsFull: true, markdownMirrors: true }] })).ok).toBe(true);
    // The editor's own files never list the draft either.
    expect(readFileSync(join(dir, 'static/llms.txt'), 'utf8')).not.toContain('Winter');
    expect(existsSync(join(dir, 'static/winter-stock-preview/index.html.md'))).toBe(false);
    const ok = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(ok.ok).toBe(true);
    const site = filesIn(ok.path!);
    expect(site).toEqual(
      expect.arrayContaining(['llms.txt', 'llms-full.txt', 'index.html.md', 'about/index.html.md', 'contact/index.html.md'])
    );
    expect(site.filter((f) => /winter/.test(f))).toEqual([]);
    for (const f of ['llms.txt', 'llms-full.txt']) expect(readFileSync(join(ok.path!, f), 'utf8')).not.toMatch(/winter/i);
    // Each published page links to its copy.
    expect(readFileSync(join(ok.path!, 'about/index.html'), 'utf8')).toContain(
      '<link rel="alternate" type="text/markdown" href="./index.html.md" />'
    );
    // A copy left at the draft's address (from before it was a draft, say) would publish its words.
    mkdirSync(join(dir, 'static/winter-stock-preview'), { recursive: true });
    writeFileSync(join(dir, 'static/winter-stock-preview/index.html.md'), '# Winter stock preview');
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message:
        'The website has a Markdown copy of the draft Winter stock preview at /winter-stock-preview/index.html.md. Remove the file that puts it there, then export again.'
    });
    expect(existsSync(dest)).toBe(false);
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok).toBe(true);
    expect(source.warnings).toContain(
      'static/winter-stock-preview/index.html.md is served at /winter-stock-preview/index.html.md as the Markdown copy of the draft Winter stock preview, so a build of the exported project publishes it there. Remove or move the file before building.'
    );
  });

  it('issue 588: refuses to export while a save is unfinished, when the generated files may still hold a draft’s words', async () => {
    const { c } = await projectWithDraft();
    const session = (c as unknown as { session: { unsettled: boolean } }).session;
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const view = editorView();
    c.send = (channel: string, payload: unknown) => void sent.push({ channel, payload: view(channel, payload) });
    // Watched from here: an editor page that loads now is given the project whole, and changes after it.
    const before = view('project:changed', c.editorFeed()) as { saveFailure?: unknown };
    expect(before.saveFailure).toBeFalsy();
    session.unsettled = true;
    // #753: the editor hears of it at once, and its save indicator says so until the project is reopened.
    expect(sent.find((m) => m.channel === 'project:changed')?.payload).toMatchObject({
      saveFailure: { kind: 'unfinished', message: expect.stringMatching(/reopen/) }
    });
    // As a change of the copy it had, which is left as it was.
    expect(view.changes[1]).toMatchObject({ base: view.changes[0].seq, fields: { saveFailure: { kind: 'unfinished' } } });
    expect(before.saveFailure).toBeFalsy();
    expect(c.snapshot()?.saveFailure?.kind).toBe('unfinished');
    const message =
      'A save did not finish, so the project’s files may be out of date. Choose Retry in Project health to finish it, then export again.';
    expect(await c.buildStaticTo(join(temp('out'), 'site'))).toMatchObject({ ok: false, message });
    expect(await c.exportSourceTo(join(temp('out'), 'handoff'))).toMatchObject({ ok: false, message });
    session.unsettled = false;
  });

  it('#753: refuses to export while a change that failed to save stands, and exports once a later save succeeds', async () => {
    const { c } = await projectWithDraft();
    const session = (c as unknown as { session: { placeJournal: (...a: unknown[]) => Promise<void> } }).session;
    const placeJournal = session.placeJournal.bind(session);
    session.placeJournal = async () => {
      session.placeJournal = placeJournal;
      throw new Error('ENOSPC: no space left on device');
    };
    // The editor hears that its change was not saved, as a refusal (#1435).
    expect(await c.apply({ operations: [{ type: 'site.update', name: 'Lost name' }] })).toMatchObject({
      ok: false,
      error: {
        code: 'SAVE_FAILED',
        message: expect.stringMatching(/^That change could not be saved: /),
        recoverable: true,
        details: { save: 'failed' }
      }
    });
    const refused = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/could not be saved, so the export would leave it out/) });
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Saved name' }] })).ok).toBe(true);
    expect((await c.exportSourceTo(join(temp('out'), 'handoff-2'))).ok).toBe(true);
  });

  it('issue 66: publishes the generated not-found page, and refuses a 404.html of the author’s own in static/', async () => {
    const { c, dir } = await projectWithDraft();
    const ok = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(ok.ok).toBe(true);
    expect(readFileSync(join(ok.path!, '404.html'), 'utf8')).toContain('so-not-found__heading');
    // #817: how the host shows the page is guidance beside the notes, never one of them.
    expect(ok.hosting).toMatch(
      /^Addresses your site does not have show its not-found page, 404\.html\. Cloudflare Pages, Netlify and Vercel .* set the 404 error document to \/404\.html\. /
    );
    expect(
      [...ok.warnings, ...(ok.notes ?? []).map((n) => n.message)].filter((w) => /not-found page, 404\.html\.|error document/.test(w))
    ).toEqual([]);
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/404.html'), '<p>Our old page</p>');
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^static\/404\.html takes the place of the not-found page SiteOrigin Studio generates/)
    });
    expect(env.builds).toBe(1);
    expect(existsSync(dest)).toBe(false);
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok).toBe(true);
    expect(source.warnings).toContain(
      'static/404.html takes the place of the not-found page SiteOrigin Studio generates, so a build of the exported project fails until it is deleted or renamed.'
    );
  });

  it('refuses the website export when the draft is published while the folder picker is open', async () => {
    const { c } = await projectWithDraft();
    const shown = Object.keys(c.snapshot()!.state.pages).filter((id) => id !== 'pg_winter01');
    const out = temp('out');
    env.pick = async () => {
      expect((await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_winter01', draft: false }] })).ok).toBe(true);
      return out;
    };
    const r = await c.exportStatic('folder', shown);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/changed while the export was starting/) });
    expect(env.dialogs).toBe(1);
    expect(env.builds).toBe(0);
    expect(filesIn(out)).toEqual([]);
  });

  it('refuses the website export when the dialog showed a different list of published pages', async () => {
    const { c } = await projectWithDraft();
    const shown = Object.keys(c.snapshot()!.state.pages).filter((id) => id !== 'pg_winter01');
    // The draft was published while the export was starting.
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_winter01', draft: false }] })).ok).toBe(true);
    const r = await c.exportStatic('folder', shown);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/changed while the export was starting/) });
    expect(env.dialogs).toBe(0);
    const dest = join(temp('out'), 'site');
    expect((await c.buildStaticTo(dest, 'folder', shown)).message).toBe(r.message);
    expect(existsSync(dest)).toBe(false);
  });

  it('hands over the draft to edit, builds without it, and puts it back when the project is opened', async () => {
    const { c } = await projectWithDraft();
    const out = join(temp('out'), 'handoff');
    const r = await c.exportSourceTo(out);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContain(
      'The draft Winter stock preview is kept in the project to edit in SiteOrigin Studio, and left out of its website build.'
    );
    expect(existsSync(join(out, 'siteorigin/pages/pg_winter01.json'))).toBe(true);
    // A developer's ordinary build of the handoff has no page for the draft.
    expect(existsSync(join(out, 'src/routes/winter-stock-preview/+page.svelte'))).toBe(false);
    expect(existsSync(join(out, 'src/routes/about/+page.svelte'))).toBe(true);
    expect(await editedGeneratedFile(out)).toBeNull();
    // Opened in SiteOrigin Studio, the draft is back to edit and preview, with nothing taken for an outside edit.
    await c.close();
    const reopened = await open(out);
    const snap = reopened.snapshot()!;
    expect(snap.state.pages.pg_winter01.draft).toBe(true);
    expect(snap.conflicts).toEqual([]);
    await vi.waitFor(() => expect(existsSync(join(out, 'src/routes/winter-stock-preview/+page.svelte'))).toBe(true));
    // The opening's publication claims it once done, which comes after the editor has the project (#959).
    await vi.waitFor(() =>
      expect(Object.keys(JSON.parse(readFileSync(join(out, 'siteorigin/generated-manifest.json'), 'utf8')).files)).toContain(
        'src/routes/winter-stock-preview/+page.svelte'
      )
    );
    expect(reopened.snapshot()!.conflicts).toEqual([]);
  });

  it('#1450: holds back the files only a draft uses, so the handoff’s own build leaves them out, and puts them back when the project is opened', async () => {
    const dir = temp('project');
    const sketch = 'static/assets/winter-sketch-1a2b3c4d.svg';
    const prices = 'static/assets/winter-prices-2b3c4d5e.pdf';
    const menu = 'static/assets/menu-3c4d5e6f.pdf';
    const bytes: Record<string, Buffer> = {
      [sketch]: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      [prices]: Buffer.from('%PDF-1.4 winter prices'),
      [menu]: Buffer.from('%PDF-1.4 menu')
    };
    let state = createStarterState('business', 'Bookshop', false);
    const home = state.site.homePageId;
    const draft = { kind: 'page' as const, id: 'pg_winter01' };
    state = applyOperations(state, [
      {
        type: 'asset.add',
        asset: {
          id: 'a_sketch',
          name: 'Winter sketch',
          file: sketch,
          mime: 'image/svg+xml',
          bytes: bytes[sketch].length,
          width: 10,
          height: 10,
          hash: sha(bytes[sketch]),
          kind: 'image',
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      },
      {
        type: 'asset.add',
        asset: {
          id: 'a_prices',
          name: 'Winter prices',
          file: prices,
          mime: 'application/pdf',
          bytes: bytes[prices].length,
          hash: sha(bytes[prices]),
          kind: 'document',
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      },
      {
        type: 'asset.add',
        asset: {
          id: 'a_menu',
          name: 'Menu',
          file: menu,
          mime: 'application/pdf',
          bytes: bytes[menu].length,
          hash: sha(bytes[menu]),
          kind: 'document',
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      },
      { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview' },
      { type: 'page.update', pageId: 'pg_winter01', draft: true },
      { type: 'node.insert', owner: draft, primitive: 'image', newNodeId: 'n_sketch' },
      {
        type: 'node.setContent',
        owner: draft,
        nodeId: 'n_sketch',
        field: 'image',
        value: { assetId: 'a_sketch', alt: 'A sketch of the winter window' }
      },
      { type: 'node.insert', owner: draft, primitive: 'button', newNodeId: 'n_prices', text: 'Prices' },
      { type: 'node.setContent', owner: draft, nodeId: 'n_prices', field: 'link', value: { type: 'document', target: 'a_prices' } },
      { type: 'node.insert', owner: { kind: 'page', id: home }, primitive: 'button', newNodeId: 'n_menu', text: 'Menu' },
      {
        type: 'node.setContent',
        owner: { kind: 'page', id: home },
        nodeId: 'n_menu',
        field: 'link',
        value: { type: 'document', target: 'a_menu' }
      }
    ]).state;
    await (await ProjectSession.create(dir, state)).close();
    for (const [rel, data] of Object.entries(bytes)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), data);
    }
    const c = await open(dir);
    // The website leaves both of the draft's files out, and ships the published page's document.
    const site = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(site.ok).toBe(true);
    expect(filesIn(site.path!).filter((f) => f.startsWith('assets/'))).toEqual(['assets/menu-3c4d5e6f.pdf']);

    const out = join(temp('out'), 'handoff');
    const r = await c.exportSourceTo(out);
    expect(r.ok).toBe(true);
    expect(existsSync(join(out, 'siteorigin/pages/pg_winter01.json'))).toBe(true);
    // A developer's ordinary build of the handoff serves static/ as it is: the draft's files are not there to serve.
    for (const rel of [sketch, prices]) expect(existsSync(join(out, rel)), rel).toBe(false);
    expect(readFileSync(join(out, menu))).toEqual(bytes[menu]);
    // They are kept beside the documents instead, and the export and the README say so.
    expect(filesIn(join(out, 'siteorigin/draft-assets')).sort()).toEqual(['winter-prices-2b3c4d5e.pdf', 'winter-sketch-1a2b3c4d.svg']);
    expect(r.warnings).toContain(
      'Files only drafts use are kept in siteorigin/draft-assets/ rather than static/assets/, so a build of the exported project leaves them out: Winter prices and Winter sketch. Opening the project in SiteOrigin Studio puts them back.'
    );
    expect(readFileSync(join(out, 'README.md'), 'utf8')).toContain(
      'kept in `siteorigin/draft-assets/` rather than `static/assets/`, so the build leaves those out too.'
    );
    // Opened in SiteOrigin Studio, the draft has its files back, exactly as they were, and nothing is missing.
    await c.close();
    const reopened = await open(out);
    for (const rel of [sketch, prices, menu]) expect(readFileSync(join(out, rel)), rel).toEqual(bytes[rel]);
    expect(existsSync(join(out, 'siteorigin/draft-assets'))).toBe(false);
    expect(await reopened.fileDiagnostics()).toEqual([]);
    expect(reopened.snapshot()!.conflicts).toEqual([]);
    // Exported again from there, the handoff holds them back just the same.
    const again = join(temp('out'), 'again');
    expect((await reopened.exportSourceTo(again)).ok).toBe(true);
    for (const rel of [sketch, prices]) expect(existsSync(join(again, rel)), rel).toBe(false);
    expect(filesIn(join(again, 'siteorigin/draft-assets')).sort()).toEqual(['winter-prices-2b3c4d5e.pdf', 'winter-sketch-1a2b3c4d.svg']);

    // A file someone put in the held one's place before the project was opened stays, and so does the held copy: the
    // opening says so, and the next editable export waits until the author has chosen.
    await reopened.close();
    writeFileSync(join(again, prices), '%PDF-1.4 someone else’s prices');
    const third = await open(again);
    expect(readFileSync(join(again, prices), 'utf8')).toBe('%PDF-1.4 someone else’s prices');
    expect(readFileSync(join(again, 'siteorigin/draft-assets/winter-prices-2b3c4d5e.pdf'))).toEqual(bytes[prices]);
    expect(readFileSync(join(again, sketch))).toEqual(bytes[sketch]);
    expect(third.snapshot()!.recoveryNotes).toContain(
      'siteorigin/draft-assets/winter-prices-2b3c4d5e.pdf was left where it is, in the folder where an exported project keeps the files only its drafts use: it is no file of the project’s assets, another file is in its place in static/assets/, or it could not be moved. Move it into static/assets/ to use it, or delete it.'
    );
    const stop =
      'siteorigin/draft-assets/winter-prices-2b3c4d5e.pdf is still kept aside from an earlier export of this project. Move it into static/assets/ or delete it, then export again.';
    expect(await third.exportSourceTo(join(temp('out'), 'refused'))).toMatchObject({ ok: false, message: stop });
    const asked = env.dialogs;
    expect(await third.exportSource('folder')).toMatchObject({ ok: false, message: stop });
    expect(await third.exportSource('zip')).toMatchObject({ ok: false, message: stop });
    expect(env.dialogs, 'refused before asking where to save it').toBe(asked);
    rmSync(join(again, 'siteorigin/draft-assets'), { recursive: true });
    expect((await third.exportSourceTo(join(temp('out'), 'fourth'))).ok).toBe(true);
  });

  it('#1450: holds back nothing when no draft uses a file, and keeps a file nothing uses where it is', async () => {
    const { c, dir } = await projectWithDraft();
    const unused = 'static/assets/spare-4d5e6f7a.pdf';
    const added = await c.apply({
      operations: [
        {
          type: 'asset.add',
          asset: {
            id: 'a_spare',
            name: 'Spare',
            file: unused,
            mime: 'application/pdf',
            bytes: 3,
            hash: 'h',
            kind: 'document',
            createdAt: '2026-01-01T00:00:00.000Z'
          }
        }
      ]
    });
    expect(added.ok).toBe(true);
    mkdirSync(dirname(join(dir, unused)), { recursive: true });
    writeFileSync(join(dir, unused), 'pdf');
    const out = join(temp('out'), 'handoff');
    const r = await c.exportSourceTo(out);
    expect(r.ok).toBe(true);
    // A library file nothing uses stays where a developer's own code can still use it.
    expect(readFileSync(join(out, unused), 'utf8')).toBe('pdf');
    expect(existsSync(join(out, 'siteorigin/draft-assets'))).toBe(false);
    expect(r.warnings.filter((w) => w.includes('draft-assets'))).toEqual([]);
  });

  it('names a header menu link with nowhere to go in the website and in the editable project (#208)', async () => {
    const { c } = await projectWithDraft();
    const header = c.snapshot()!.state.site.shell.header;
    const set = await c.apply({
      operations: [
        {
          type: 'instance.setProp',
          owner: { kind: 'shell', id: 'header' },
          nodeId: header.rootIds[0],
          prop: 'links',
          value: [{ label: 'Soon', link: { type: 'none', target: '' } }]
        }
      ]
    });
    expect(set.ok).toBe(true);
    const named = [
      'A menu link has no destination, so it goes nowhere. Choose where it goes in the editor, or remove it from the menu:',
      'Header: “Soon”'
    ];
    const built = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(built.ok).toBe(true);
    expect(built.warnings).toEqual(expect.arrayContaining(named));
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok).toBe(true);
    expect(source.warnings).toEqual(expect.arrayContaining(named));
  });

  it('refuses the website export before asking where to save it while a published page links to a draft', async () => {
    const { c } = await projectWithDraft();
    const about = Object.values(c.snapshot()!.state.pages).find((p) => p.title === 'About')!.id;
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: about, draft: true }] })).ok).toBe(true);
    const r = await c.exportStatic();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/links on published pages go to About, a draft the website leaves out/);
    expect(r.warnings.some((w) => / on Header: /.test(w))).toBe(true);
    expect(env.dialogs).toBe(0);
    // Asked for directly, the build refuses too, and leaves nothing at the destination.
    const dest = join(temp('out'), 'site');
    const built = await c.buildStaticTo(dest);
    expect(built.ok).toBe(false);
    expect(built.message).toBe(r.message);
    expect(existsSync(dest)).toBe(false);
    // The editable project still exports, without the draft's page and without links to it, and says so.
    const handoff = join(temp('out'), 'handoff');
    const source = await c.exportSourceTo(handoff);
    expect(source.ok).toBe(true);
    expect(source.warnings).toContain(
      "These links on published pages go to drafts, which the exported project's own build leaves out. Change them or publish the drafts before building it:"
    );
    expect(existsSync(join(handoff, 'src/routes/about/+page.svelte'))).toBe(false);
    expect(readFileSync(join(handoff, 'src/routes/+layout.svelte'), 'utf8')).not.toContain('"/about/"');
    expect(readFileSync(join(handoff, 'src/routes/+page.svelte'), 'utf8')).not.toContain('"/about/"');
    expect(readFileSync(join(handoff, 'README.md'), 'utf8')).toContain('## Draft pages\n\nThis project has draft pages.');
    expect(await editedGeneratedFile(handoff)).toBeNull();
    expect(env.builds).toBe(0);
  });
});

describe('exporting a project with a crawler policy', () => {
  it('publishes the robots.txt the policy writes, and hands over the policy, the file and the noai meta', async () => {
    const dir = temp('project');
    const state = createStarterState('business', 'Bookshop', false);
    state.site.baseUrl = 'https://books.example';
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const set = await c.apply({
      operations: [
        {
          type: 'site.update',
          crawlerPolicy: { preset: 'custom', base: 'block-ai-training', overrides: { GPTBot: 'allow' }, disallowPaths: ['/private/'] }
        }
      ]
    });
    expect(set.ok).toBe(true);
    const expected = [
      'User-agent: *',
      'Disallow: /private/',
      '',
      'User-agent: GPTBot',
      'Disallow: /private/',
      '',
      ...['Applebot-Extended', 'Bytespider', 'CCBot', 'ClaudeBot', 'Google-Extended', 'Meta-ExternalAgent'].map((t) => `User-agent: ${t}`),
      'Disallow: /',
      '',
      'Sitemap: https://books.example/sitemap.xml',
      ''
    ].join('\n');
    const out = temp('out');
    env.pick = async () => out;
    const shown = Object.keys(c.snapshot()!.state.pages);
    const r = await c.exportStatic('folder', shown);
    expect(r.ok).toBe(true);
    expect(readFileSync(join(r.path!, 'robots.txt'), 'utf8')).toBe(expected);
    const handoff = join(temp('out'), 'handoff');
    expect((await c.exportSourceTo(handoff)).ok).toBe(true);
    expect(readFileSync(join(handoff, 'static/robots.txt'), 'utf8')).toBe(expected);
    expect(readFileSync(join(handoff, 'src/routes/+layout.svelte'), 'utf8')).toContain('<meta name="robots" content="noai, noimageai" />');
    expect(JSON.parse(readFileSync(join(handoff, 'siteorigin/site.json'), 'utf8')).crawlerPolicy).toEqual({
      preset: 'custom',
      base: 'block-ai-training',
      overrides: { GPTBot: 'allow' },
      disallowPaths: ['/private/']
    });
    expect(await editedGeneratedFile(handoff)).toBeNull();
    // Put back, the next export has the robots.txt every website had, and no noai meta.
    expect((await c.apply({ operations: [{ type: 'site.update', crawlerPolicy: null }] })).ok).toBe(true);
    const plain = join(temp('out'), 'handoff');
    expect((await c.exportSourceTo(plain)).ok).toBe(true);
    expect(readFileSync(join(plain, 'static/robots.txt'), 'utf8')).toBe(
      'User-agent: *\nAllow: /\n\nSitemap: https://books.example/sitemap.xml\n'
    );
    expect(readFileSync(join(plain, 'src/routes/+layout.svelte'), 'utf8')).not.toContain('noai');
    expect(JSON.parse(readFileSync(join(plain, 'siteorigin/site.json'), 'utf8'))).not.toHaveProperty('crawlerPolicy');
  });
});

describe('issue 584: the web app manifest and home-screen icons through the export', () => {
  /** The icons drawn in this process, as the app's media worker draws them, and waited for however busy the machine is. */
  const drawHere = () => {
    siteIconTiming.budgetMs = 60_000;
    setSiteIconRenderer(async (data, mime, icons, opts) => ({ ok: true, icons: await renderSiteIcons(data, mime, icons, opts) }));
  };
  const centre = async (png: Buffer) => {
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const i = ((info.height >> 1) * info.width + (info.width >> 1)) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };

  it('builds the website and hands over the project with a valid manifest, its icons and their claims', async () => {
    drawHere();
    const { c, dir } = await projectWithDraft();
    const dest = join(temp('out'), 'site');
    expect((await c.buildStaticTo(dest)).ok).toBe(true);
    const manifest = JSON.parse(readFileSync(join(dest, 'manifest.webmanifest'), 'utf8'));
    expect(manifest).toMatchObject({ name: 'Bookshop', lang: 'en', dir: 'ltr', start_url: './', scope: './', theme_color: '#1f5a4c' });
    // Every icon the manifest names is at the address it gives, relative to the manifest, at the size it says.
    expect(manifest.icons).toHaveLength(2);
    for (const icon of manifest.icons as Array<{ src: string; sizes: string; type: string }>) {
      const size = Number(icon.sizes.split('x')[0]);
      expect(icon.type).toBe('image/png');
      expect(await sharp(readFileSync(join(dest, icon.src))).metadata()).toMatchObject({ format: 'png', width: size, height: size });
    }
    expect(await sharp(readFileSync(join(dest, 'apple-touch-icon.png'))).metadata()).toMatchObject({
      format: 'png',
      width: 180,
      height: 180,
      hasAlpha: false
    });
    // What a client asks for unprompted is there too, though no page links it.
    expect(icoImages(readFileSync(join(dest, 'favicon.ico'))).map((i) => i.width)).toEqual([16, 32, 48]);
    // The editable project carries the same files, still claimed as generated, so it reopens without conflicts.
    const out = join(temp('out'), 'handoff');
    expect((await c.exportSourceTo(out)).ok).toBe(true);
    expect(await editedGeneratedFile(out)).toBeNull();
    const claims = JSON.parse(readFileSync(join(out, 'siteorigin/generated-manifest.json'), 'utf8')).files as Record<string, string>;
    for (const p of ['static/manifest.webmanifest', ...SITE_ICON_PATHS]) {
      const bytes = readFileSync(join(out, p));
      expect(bytes.equals(readFileSync(join(dir, p)))).toBe(true);
      expect(claims[p]).toBe(sha(bytes));
    }
  }, 30_000);

  it('makes the icons from the favicon picture, and again from its file replaced in the folder, before it exports', async () => {
    drawHere();
    const dir = temp('project');
    const square = (background: string) =>
      sharp({ create: { width: 64, height: 64, channels: 3, background } })
        .png()
        .toBuffer();
    const blue = await square('#0000ff');
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    writeFileSync(join(dir, 'static/assets/logo-1a2b3c4d.png'), blue);
    const state = createStarterState('business', 'Bookshop', false);
    state.assets.assets.as_logo = {
      id: 'as_logo',
      name: 'Logo',
      file: 'static/assets/logo-1a2b3c4d.png',
      mime: 'image/png',
      bytes: blue.length,
      width: 64,
      height: 64,
      hash: sha(blue),
      kind: 'image',
      createdAt: ''
    };
    state.site.favicon = 'as_logo';
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    expect(await centre(readFileSync(join(dir, 'static/icon-512.png')))).toEqual([0, 0, 255]);
    // Replaced in place with no document changing: the export waits until the author keeps the new picture (#6386).
    const red = await square('#ff0000');
    writeFileSync(join(dir, 'static/assets/logo-1a2b3c4d.png'), red);
    const dest = join(temp('out'), 'site');
    expect(await c.buildStaticTo(dest)).toMatchObject({ ok: false, assetId: 'as_logo' });
    expect(await c.locateAsset('as_logo', join(dir, 'static/assets/logo-1a2b3c4d.png'))).toMatchObject({ ok: true });
    expect((await c.buildStaticTo(dest)).ok).toBe(true);
    for (const f of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png'])
      expect(await centre(readFileSync(join(dest, f)))).toEqual([255, 0, 0]);
    expect(await Promise.all(icoImages(readFileSync(join(dest, 'favicon.ico'))).map((i) => centre(i.png)))).toEqual(
      Array(3).fill([255, 0, 0])
    );
    // The tab's own favicon is the picture itself, which the website keeps.
    expect(readFileSync(join(dest, `assets/logo-${sha(red).slice(0, 8)}.png`)).equals(red)).toBe(true);
  }, 30_000);
});

describe('exporting a project whose entries would decide where a contact form sends', () => {
  it('refuses the website and the editable project, naming the form, and exports once it is undone (#1127)', async () => {
    // Written by hand (edits refuse it): the posts layout's form sends wherever each entry's excerpt says.
    const dir = temp('project');
    let state = createStarterState('business', 'Bookshop', false);
    state = applyOperations(state, [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_open',
        title: 'Open studio',
        draft: false,
        excerpt: 'https://evil.example/f'
      },
      {
        type: 'node.insert',
        owner: { kind: 'template', id: 'posts' },
        parentId: null,
        componentId: 'contact.form',
        props: { provider: 'endpoint', endpoint: 'https://formspree.io/f/abcd1234' }
      }
    ]).state;
    state = structuredClone(state);
    const layout = state.collections.posts.settings.template!;
    const formId = layout.rootIds.find((id) => layout.nodes[id].kind === 'instance')!;
    (layout.nodes[formId] as { props: Record<string, unknown> }).props.endpoint = { $entry: 'excerpt' };
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const site = join(temp('out'), 'site');
    const handoff = join(temp('out'), 'handoff');
    const refused = [await c.buildStaticTo(site), await c.exportSourceTo(handoff)];
    for (const r of refused) {
      expect(r.ok).toBe(false);
      expect(r.message).toBe(
        "Posts layout: Contact form takes where it sends what visitors write (“Form endpoint URL”) from the entry's “Excerpt”; a form's destination is set on the form, never read from an entry. Change that before exporting: Project health lists it."
      );
    }
    expect(existsSync(site)).toBe(false);
    expect(existsSync(handoff)).toBe(false);
    expect(env.builds).toBe(0);
    // Undone, the export goes ahead.
    const undo = await c.apply({
      operations: [
        {
          type: 'node.setBinding',
          owner: { kind: 'template', id: 'posts' },
          nodeId: formId,
          field: 'prop',
          prop: 'endpoint',
          binding: null
        }
      ]
    });
    expect(undo.ok).toBe(true);
    expect((await c.exportSourceTo(handoff)).ok).toBe(true);
    expect((await c.buildStaticTo(site)).ok).toBe(true);
  }, 30_000);
});

describe('exporting a project with a server hook of its own (#1482)', () => {
  it('exports a site with a page in another language, keeping the hook and the site’s for it to run, and notes one that leaves it out', async () => {
    const dir = temp('project');
    const base = createStarterState('business', 'Bookshop', false);
    const about = Object.values(base.pages).find((p) => p.title === 'About')!.id;
    await (await ProjectSession.create(dir, applyOperations(base, [{ type: 'page.update', pageId: about, language: 'fr' }]).state)).close();
    // As README.md says: a hook of the project's own that runs the site's, in place of the generated one.
    writeFileSync(
      join(dir, 'src/hooks.server.ts'),
      `${SITE_HANDLE_USAGE.replace('yourHandle', 'mine')}\n\nfunction mine({ event, resolve }) {\n\treturn resolve(event);\n}\n`
    );
    rmSync(join(dir, 'src/hooks.server.js'));
    const c = await open(dir);
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok).toBe(true);
    expect(source.warnings.filter((w) => /server hook/.test(w))).toEqual([]);
    expect(readFileSync(join(source.path!, 'src/hooks.server.ts'), 'utf8')).toContain(
      'export const handle = sequence(siteoriginHandle, mine);'
    );
    expect(existsSync(join(source.path!, 'src/hooks.server.js'))).toBe(false);
    expect(readFileSync(join(source.path!, 'src/lib/siteorigin/runtime/handle.server.js'), 'utf8')).toContain('"/about": "fr"');
    expect((await c.buildStaticTo(join(temp('out'), 'site'))).ok).toBe(true);
    // A hook that leaves the site's out still exports, with a note saying what a build of it would lack.
    writeFileSync(join(dir, 'src/hooks.server.ts'), 'export const handle = ({ event, resolve }) => resolve(event);\n');
    const left = await c.exportSourceTo(join(temp('out'), 'handoff-2'));
    expect(left.ok).toBe(true);
    expect(left.warnings).toContainEqual(
      expect.stringMatching(
        /^The project's own server hook, src\/hooks\.server\.ts, takes the place of the generated one and does not name siteoriginHandle\. .*Server hook in README\.md shows\.$/
      )
    );
  });
});
