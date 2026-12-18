/**
 * The editable project exported with published content only (#2140): the handoff holds what the website publishes and
 * nothing the author kept back. No draft page or entry, no library file the website leaves out, no uncropped original
 * of a cropped picture, and no photo that says where it was taken. It opens in SiteOrigin Studio with nothing missing.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import { geotaggedJpeg } from './fixtures/photos';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', dialogs: 0 }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () => (env.dialogs++, { canceled: true, filePaths: [] }),
    showSaveDialog: async () => (env.dialogs++, { canceled: true })
  },
  utilityProcess: { fork: () => undefined }
}));

const { Controller, sourceExportOptions } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { sha } = await import('../../src/main/project/fsutil');

const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
    : [];

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-pubonly-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.dialogs = 0;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function open(dir: string) {
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

const CROPPED = 'static/assets/team-5e6f7a8b.svg';
const ORIGINAL = 'static/assets/team-1a2b3c4d.svg';
const PHOTO = 'static/assets/porch-6a7b8c9d.jpg';
const SKETCH = 'static/assets/winter-sketch-2b3c4d5e.svg';
const SPARE = 'static/assets/spare-3c4d5e6f.pdf';
const MENU = 'static/assets/menu-4d5e6f7a.pdf';

/**
 * A business site whose home page shows a cropped picture (its uncropped original kept for the crop, #1932) and a photo
 * that records where it was taken, and links to a menu; a draft page shows a sketch; a draft entry beside a published
 * one; and a PDF nothing uses.
 */
async function privateProject(
  opts: { draftLink?: boolean; contentMode?: boolean; publishPostsLive?: boolean; files?: Record<string, string | Buffer> } = {}
) {
  const dir = temp('project');
  const svg = (label: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><title>${label}</title></svg>`);
  const bytes: Record<string, Buffer> = {
    [CROPPED]: svg('cropped'),
    [ORIGINAL]: svg('the whole picture, with the confidential whiteboard'),
    [PHOTO]: geotaggedJpeg(),
    [SKETCH]: svg('sketch'),
    [SPARE]: Buffer.from('%PDF-1.4 spare'),
    [MENU]: Buffer.from('%PDF-1.4 menu')
  };
  const record = (
    id: string,
    name: string,
    file: string,
    mime: string,
    kind: AssetRecord['kind'],
    extra: Partial<AssetRecord> = {}
  ): AssetRecord => ({
    id,
    name,
    file,
    mime,
    bytes: bytes[file].length,
    hash: sha(bytes[file]),
    kind,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra
  });
  let state: ProjectState = createStarterState('business', 'Bookshop', false);
  const home = { kind: 'page' as const, id: state.site.homePageId };
  const draft = { kind: 'page' as const, id: 'pg_winter01' };
  state = applyOperations(state, [
    {
      type: 'asset.add',
      asset: record('a_team', 'Team photo', CROPPED, 'image/svg+xml', 'image', {
        width: 10,
        height: 10,
        edit: {
          rotate: 90,
          source: {
            file: ORIGINAL,
            mime: 'image/svg+xml',
            bytes: bytes[ORIGINAL].length,
            hash: sha(bytes[ORIGINAL]),
            width: 20,
            height: 20
          }
        }
      })
    },
    { type: 'asset.add', asset: record('a_porch', 'Porch', PHOTO, 'image/jpeg', 'image', { width: 4, height: 3 }) },
    { type: 'asset.add', asset: record('a_sketch', 'Winter sketch', SKETCH, 'image/svg+xml', 'image', { width: 10, height: 10 }) },
    { type: 'asset.add', asset: record('a_spare', 'Spare', SPARE, 'application/pdf', 'document') },
    { type: 'asset.add', asset: record('a_menu', 'Menu', MENU, 'application/pdf', 'document') },
    { type: 'node.insert', owner: home, primitive: 'image', newNodeId: 'n_team' },
    { type: 'node.setContent', owner: home, nodeId: 'n_team', field: 'image', value: { assetId: 'a_team', alt: 'The team' } },
    { type: 'node.insert', owner: home, primitive: 'image', newNodeId: 'n_porch' },
    { type: 'node.setContent', owner: home, nodeId: 'n_porch', field: 'image', value: { assetId: 'a_porch', alt: 'The porch' } },
    { type: 'node.insert', owner: home, primitive: 'button', newNodeId: 'n_menu', text: 'Menu' },
    { type: 'node.setContent', owner: home, nodeId: 'n_menu', field: 'link', value: { type: 'document', target: 'a_menu' } },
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
    { type: 'collection.create', collectionId: 'books' },
    { type: 'entry.create', collectionId: 'books', entryId: 'en_live1', title: 'Out now', publishedAt: '2026-01-12', draft: false },
    {
      type: 'entry.create',
      collectionId: 'books',
      entryId: 'en_draft1',
      title: 'Coming in spring',
      publishedAt: '2026-01-13',
      draft: true
    },
    ...(opts.draftLink
      ? [
          { type: 'node.insert' as const, owner: home, primitive: 'button' as const, newNodeId: 'n_soon', text: 'Soon' },
          {
            type: 'node.setContent' as const,
            owner: home,
            nodeId: 'n_soon',
            field: 'link' as const,
            value: { type: 'page' as const, target: 'pg_winter01' }
          }
        ]
      : [])
  ]).state;
  if (opts.contentMode) state = { ...state, manifest: { ...state.manifest, editingMode: 'content' } };
  if (opts.publishPostsLive) state = { ...state, manifest: { ...state.manifest, publishPostsLive: true } };
  // The draft was published once: an earlier export delivered its address.
  state = { ...state, published: { pages: { '/': state.site.homePageId, '/winter-stock-preview/': 'pg_winter01' }, entries: {} } };
  await (await ProjectSession.create(dir, state)).close();
  for (const [rel, data] of [...Object.entries(bytes), ...Object.entries(opts.files ?? {})]) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), data);
  }
  return { dir, bytes, c: await open(dir) };
}

describe('exporting the editable project with published content only (#2140)', () => {
  it('leaves out drafts, unused and draft-only files, the uncropped original and photo locations, and opens with nothing missing', async () => {
    const { dir, bytes, c } = await privateProject({ files: { 'images/team-outing.jpg': geotaggedJpeg() } });
    const out = join(temp('out'), 'handoff');
    const r = await c.exportSourceTo(out, 'folder', undefined, { publishedOnly: true });
    expect(r.ok, r.message).toBe(true);
    expect(r.contents?.join(' ')).toContain('Drafts, unused library files and the originals of cropped or rotated images were left out');

    // No draft page, its generated route, or a word of the draft entry anywhere in the handoff.
    expect(existsSync(join(out, 'siteorigin/pages/pg_winter01.json'))).toBe(false);
    expect(existsSync(join(out, 'src/routes/winter-stock-preview'))).toBe(false);
    for (const rel of filesIn(out).filter((f) => !f.startsWith('node_modules/'))) {
      const text = readFileSync(join(out, rel), 'latin1');
      expect(text.includes('Coming in spring'), rel).toBe(false);
      expect(text.includes('Winter stock preview'), rel).toBe(false);
      expect(text.includes('confidential whiteboard'), rel).toBe(false);
      expect(text.includes('pg_winter01'), rel).toBe(false);
      expect(text.includes('en_draft1'), rel).toBe(false);
    }
    // Only the files the website uses, cropped as it shows them; nothing held aside for an opening to put back.
    expect(filesIn(join(out, 'static/assets')).sort()).toEqual(['menu-4d5e6f7a.pdf', 'porch-6a7b8c9d.jpg', 'team-5e6f7a8b.svg']);
    expect(existsSync(join(out, 'siteorigin/draft-assets'))).toBe(false);
    expect(readFileSync(join(out, CROPPED))).toEqual(bytes[CROPPED]);
    // Nor does one of the author's own outside src/ and static/.
    expect(readFileSync(join(out, 'images/team-outing.jpg'), 'latin1')).not.toContain('Shot at 12 Main St');
    // The photo no longer says where it was taken; the author's own keeps it.
    const photo = readFileSync(join(out, PHOTO), 'latin1');
    expect(photo).not.toContain('Shot at 12 Main St');
    expect(photo).not.toContain('GPSLatitude');
    expect(readFileSync(join(dir, PHOTO))).toEqual(bytes[PHOTO]);
    expect(r.warnings.filter((w) => w.startsWith('The exported project leaves out where'))).toEqual([
      'The exported project leaves out where these photos were taken: Porch and images/team-outing.jpg. The originals in your project keep their locations.'
    ]);
    // The library lists what it ships, with no crop to go back to.
    const library = (JSON.parse(readFileSync(join(out, 'siteorigin/assets.json'), 'utf8')) as { assets: Record<string, AssetRecord> })
      .assets;
    expect(Object.keys(library).sort()).toEqual(['a_menu', 'a_porch', 'a_team']);
    expect(library.a_team.edit).toBeUndefined();
    expect(library.a_porch.hash).toBe(sha(readFileSync(join(out, PHOTO))));
    // The README says nothing of drafts it does not have.
    expect(readFileSync(join(out, 'README.md'), 'utf8')).not.toContain('draft');

    // The author's project is as it was.
    for (const rel of [ORIGINAL, SKETCH, SPARE]) expect(readFileSync(join(dir, rel)), rel).toEqual(bytes[rel]);
    expect(existsSync(join(dir, 'siteorigin/pages/pg_winter01.json'))).toBe(true);

    // Opened in SiteOrigin Studio, the handoff has its published pages and entries, and nothing is missing or changed.
    await c.close();
    const reopened = await open(out);
    const state = reopened.snapshot()!.state;
    expect(Object.hasOwn(state.pages, 'pg_winter01')).toBe(false);
    expect(Object.keys(state.collections.books.entries)).toEqual(['en_live1']);
    expect(await reopened.fileDiagnostics()).toEqual([]);
    expect(reopened.snapshot()!.conflicts).toEqual([]);
    expect(existsSync(join(out, ORIGINAL))).toBe(false);
  });

  it('leaves out an unused sample picture the starter gave, and keeps its record of the ones the website shows (#6514)', async () => {
    const { dir, bytes, c } = await privateProject();
    // The starter recorded its sample pictures by asset ID: the porch is on the home page, the spare one nowhere.
    const manifestPath = join(dir, 'siteorigin.project.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectState['manifest'];
    const pictures = { a_porch: sha(bytes[PHOTO]), a_spare: sha(bytes[SPARE]) };
    writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, starterSite: { content: 'x', components: 'y', pictures } }, null, 2)}\n`);
    await c.close();
    const c2 = await open(dir);
    const out = join(temp('out'), 'handoff');
    const r = await c2.exportSourceTo(out, 'folder', undefined, { publishedOnly: true });
    expect(r.ok, r.message).toBe(true);

    expect(existsSync(join(out, SPARE))).toBe(false);
    const library = (JSON.parse(readFileSync(join(out, 'siteorigin/assets.json'), 'utf8')) as { assets: Record<string, AssetRecord> })
      .assets;
    expect(Object.keys(library).sort()).toEqual(['a_menu', 'a_porch', 'a_team']);
    const handed = JSON.parse(readFileSync(join(out, 'siteorigin.project.json'), 'utf8')) as ProjectState['manifest'];
    expect(handed.starterSite?.pictures).toEqual({ a_porch: pictures.a_porch });
    for (const rel of filesIn(out).filter((f) => !f.startsWith('node_modules/')))
      expect(readFileSync(join(out, rel), 'latin1').includes('a_spare'), rel).toBe(false);

    // The sender keeps both, and the starter's record of them.
    expect(readFileSync(join(dir, SPARE))).toEqual(bytes[SPARE]);
    expect(Object.hasOwn(c2.snapshot()!.state.assets.assets, 'a_spare')).toBe(true);
    expect(c2.snapshot()!.state.manifest.starterSite?.pictures).toEqual(pictures);
  });

  it('stops for a picture whose original is damaged or changed, rather than handing it over as the one recorded (#6386)', async () => {
    const { c, dir } = await privateProject();
    const other = Buffer.concat([geotaggedJpeg(), Buffer.from([0])]);
    for (const [bytes, how] of [
      [Buffer.alloc(0), 'damaged'],
      [other, 'changed']
    ] as const) {
      writeFileSync(join(dir, PHOTO), bytes);
      const out = join(temp('out'), 'handoff');
      const r = await c.exportSourceTo(out, 'folder', undefined, { publishedOnly: true });
      expect(r).toMatchObject({
        ok: false,
        assetId: 'a_porch',
        message: `Porch has a ${how} original file (porch-6a7b8c9d.jpg) in the project folder, and the website uses it. Locate the original or choose another picture in Assets, then export again.`
      });
      expect(existsSync(out)).toBe(false);
      // The author's file is left as it is.
      expect(readFileSync(join(dir, PHOTO)).equals(bytes)).toBe(true);
    }
  });

  it('leaves out a copy an editor left beside a draft’s document, and keeps data of the author’s own', async () => {
    const { c, dir } = await privateProject();
    writeFileSync(join(dir, 'siteorigin/pages/pg_winter01.json.bak'), readFileSync(join(dir, 'siteorigin/pages/pg_winter01.json')));
    writeFileSync(join(dir, 'siteorigin/pages/Winter copy.json'), readFileSync(join(dir, 'siteorigin/pages/pg_winter01.json')));
    writeFileSync(join(dir, 'siteorigin/catalog.json'), '{"books":[]}');
    writeFileSync(join(dir, 'siteorigin/assets-catalog.json'), '{"books":[]}');
    writeFileSync(join(dir, 'siteorigin/Copy of brief.json'), JSON.stringify({ schemaVersion: 1, description: 'Our secret winter plans' }));
    const complete = join(temp('out'), 'complete');
    expect((await c.exportSourceTo(complete, 'folder')).ok).toBe(true);
    // The complete export copies it as the project has it.
    expect(existsSync(join(complete, 'siteorigin/pages/pg_winter01.json.bak'))).toBe(true);
    const out = join(temp('out'), 'handoff');
    expect((await c.exportSourceTo(out, 'folder', undefined, { publishedOnly: true })).ok).toBe(true);
    expect(filesIn(join(out, 'siteorigin')).filter((f) => f.includes('pg_winter01') || f.includes('Winter copy'))).toEqual([]);
    expect(readFileSync(join(out, 'siteorigin/catalog.json'), 'utf8')).toBe('{"books":[]}');
    expect(readFileSync(join(out, 'siteorigin/assets-catalog.json'), 'utf8')).toBe('{"books":[]}');
    expect(existsSync(join(out, 'siteorigin/Copy of brief.json'))).toBe(false);
  });

  it('stops, delivering nothing, when the website uses a cropped picture’s original by its path', async () => {
    const { c, bytes } = await privateProject({ files: { 'static/extra.css': `.hero { background: url(/assets/team-1a2b3c4d.svg); }\n` } });
    // A record nothing uses that holds the same file does not make it a picture of the website's own.
    const dup = {
      id: 'a_dup',
      name: 'Team again',
      file: ORIGINAL,
      mime: 'image/svg+xml',
      bytes: bytes[ORIGINAL].length,
      hash: sha(bytes[ORIGINAL]),
      kind: 'image' as const,
      width: 20,
      height: 20,
      createdAt: '2026-01-01T00:00:00.000Z'
    };
    expect((await c.apply({ operations: [{ type: 'asset.add', asset: dup }] })).ok).toBe(true);
    const out = join(temp('out'), 'handoff');
    const r = await c.exportSourceTo(out, 'folder', undefined, { publishedOnly: true });
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toBe(
      'The website uses the original of Team photo from before it was cropped or rotated (static/assets/team-1a2b3c4d.svg), so the published content would still carry it. Change what uses team-1a2b3c4d.svg to the edited picture, then export again.'
    );
    expect(existsSync(out)).toBe(false);
  });

  it('stops, delivering nothing, when a route file of the author’s own answers at a draft’s address', async () => {
    const { c } = await privateProject({
      files: { 'src/routes/winter-stock-preview/+server.js': 'export const GET = () => new Response("Winter prices");\n' }
    });
    const out = join(temp('out'), 'handoff');
    const r = await c.exportSourceTo(out, 'folder', undefined, { publishedOnly: true });
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(
      /^src\/routes\/winter-stock-preview\/\+server\.js answers at \/winter-stock-preview\/, the address of the draft .*so the published content would still carry it\. Remove or move the file, then export again\.$/
    );
    expect(existsSync(out)).toBe(false);
  });

  it('keeps everything in the complete export, as before', async () => {
    const { c } = await privateProject();
    const out = join(temp('out'), 'handoff');
    const r = await c.exportSourceTo(out, 'folder');
    expect(r.ok, r.message).toBe(true);
    expect(existsSync(join(out, 'siteorigin/pages/pg_winter01.json'))).toBe(true);
    expect(readFileSync(join(out, PHOTO), 'latin1')).toContain('Shot at 12 Main St');
    expect(readFileSync(join(out, SPARE), 'utf8')).toBe('%PDF-1.4 spare');
    expect(filesIn(join(out, 'siteorigin/draft-assets')).sort()).toEqual(['team-1a2b3c4d.svg', 'winter-sketch-2b3c4d5e.svg']);
  });

  it('keeps updating the live site when publishing posts (#3069), as Content mode is kept', async () => {
    const { c } = await privateProject({ publishPostsLive: true });
    const out = join(temp('out'), 'handoff');
    expect((await c.exportSourceTo(out, 'folder', undefined, { publishedOnly: true })).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(out, 'siteorigin.project.json'), 'utf8')).publishPostsLive).toBe(true);
  });

  it('keeps Content mode, as every editable project does', async () => {
    const { c } = await privateProject({ contentMode: true });
    const out = join(temp('out'), 'handoff');
    expect((await c.exportSourceTo(out, 'folder', undefined, { publishedOnly: true })).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(out, 'siteorigin.project.json'), 'utf8')).editingMode).toBe('content');
    // Off, it stays off: nothing turns it on for whoever receives the project.
    expect(JSON.parse(readFileSync(join(out, 'siteorigin.project.json'), 'utf8'))).not.toHaveProperty('publishPostsLive');
  });

  it('stops before asking where to save it while a published page links to a draft, and the complete export still goes', async () => {
    const { c } = await privateProject({ draftLink: true });
    const asked = env.dialogs;
    const r = await c.exportSource('folder', undefined, { publishedOnly: true });
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toContain('Winter stock preview');
    expect(env.dialogs).toBe(asked);
    const direct = join(temp('out'), 'handoff');
    expect(await c.exportSourceTo(direct, 'folder', undefined, { publishedOnly: true })).toMatchObject({ ok: false, message: r.message });
    expect(existsSync(direct)).toBe(false);
    expect((await c.exportSourceTo(join(temp('out'), 'complete'), 'folder')).ok).toBe(true);
  });

  it('carries the brief and to-do list its author asked for alongside the published content only (#2194)', async () => {
    const { c } = await privateProject();
    const home = c.snapshot()!.state.site.homePageId;
    expect(
      await c.apply({
        operations: [
          { type: 'brief.update', notes: 'The hall key is with Ana.' },
          { type: 'task.add', taskId: 'task_menu0001', title: 'Update the menu', target: { kind: 'page', pageId: home } }
        ]
      })
    ).toMatchObject({ ok: true });
    const out = join(temp('out'), 'handoff');
    const r = await c.exportSourceTo(out, 'folder', { brief: true, tasks: true }, { publishedOnly: true });
    expect(r.ok, r.message).toBe(true);
    expect(r.contents?.join(' ')).toContain('Drafts, unused library files and the originals of cropped or rotated images were left out');
    expect(r.contents).toContain('The project brief and to-do list are included: anyone with this copy can read them.');
    expect(existsSync(join(out, 'siteorigin/pages/pg_winter01.json'))).toBe(false);
    expect(c.snapshot()!.recentExports[0]).toMatchObject({ privateNotes: true });
    const successor = await open(out);
    expect(successor.snapshot()!.state.brief?.notes).toBe('The hall key is with Ana.');
    expect(successor.snapshot()!.state.tasks?.items.map((t) => t.title)).toEqual(['Update the menu']);
    // Not asked for, they stay behind as ever.
    const bare = join(temp('out'), 'bare');
    expect((await c.exportSourceTo(bare, 'folder', undefined, { publishedOnly: true })).ok).toBe(true);
    expect(filesIn(join(bare, 'siteorigin')).filter((f) => /brief|tasks/i.test(f))).toEqual([]);
  });

  it('reads the options the renderer sends, refusing malformed ones rather than exporting everything', () => {
    expect(sourceExportOptions(undefined)).toEqual({});
    expect(sourceExportOptions({})).toEqual({});
    expect(sourceExportOptions({ publishedOnly: true })).toEqual({ publishedOnly: true });
    expect(sourceExportOptions({ publishedOnly: false })).toEqual({});
    expect(sourceExportOptions(null)).toEqual({});
    // The design it was asked for on (#5406), as a whole count.
    expect(sourceExportOptions({ publishedOnly: true, designSeen: 3 })).toEqual({ publishedOnly: true, designSeen: 3 });
    expect(sourceExportOptions({ designSeen: 0 })).toEqual({ designSeen: 0 });
    // The copy alone in Content mode (#6992), with or without the other options.
    expect(sourceExportOptions({ lockDesign: true })).toEqual({ lockDesign: true });
    expect(sourceExportOptions({ lockDesign: false })).toEqual({});
    expect(sourceExportOptions({ publishedOnly: true, lockDesign: true, designSeen: 2 })).toEqual({
      publishedOnly: true,
      lockDesign: true,
      designSeen: 2
    });
    for (const bad of [
      'published',
      1,
      [],
      new Map([['publishedOnly', true]]),
      { publishedOnly: 'yes' },
      { publishedOnly: true, extra: 1 },
      { lockDesign: 'yes' },
      { lockDesign: 1 },
      { lockDesign: null },
      { designSeen: -1 },
      { designSeen: '3' }
    ])
      expect(sourceExportOptions(bad), String(bad)).toBeNull();
  });
});
