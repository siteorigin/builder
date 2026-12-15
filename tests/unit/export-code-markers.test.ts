/**
 * #1076: the editor's markers in a code component's Svelte (shared/code-markers.ts) are taken out of both exports,
 * whoever owns the component: a theme's code, written to a generated file, as well as a project component's own
 * source, and the copy of a contact form that declares its WebMCP tool. The editable project keeps every one.
 */
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', pick: null as null | (() => Promise<string>) }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () => (env.pick ? { canceled: false, filePaths: [await env.pick()] } : { canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true })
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
// The website build, without SvelteKit: Home rendered on the server from the staged copy's own files, the components
// it places with them, as the static site ships it.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  // The project's website tools are set up, so the website is built (#1395).
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    const { serverHtml } = await import('./generated-site');
    const files = new Map(filesIn(join(dir, 'src')).map((f) => [`src/${f}`, readFileSync(join(dir, 'src', f), 'utf8')]));
    mkdirSync(join(dir, 'build'), { recursive: true });
    const page = (body: string) => `<!doctype html><html lang="en" dir="ltr"><body>${body}</body></html>`;
    writeFileSync(join(dir, 'build/index.html'), page(await serverHtml(files, 'export-markers-')));
    writeFileSync(join(dir, 'build/404.html'), page(await serverHtml(files, 'export-markers-', 'src/routes/404.html/+page.svelte')));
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
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { webMcpFormFile } = await import('@generator/index');
const { defFile } = await import('@shared/component-paths');
const { editedGeneratedFile, stripCodeMarkers } = await import('../../src/main/export');
const { restoreCodeMarkers } = await import('../../src/main/project/held-code-markers');
const { componentDocPath, readState } = await import('../../src/main/project/documents');
const { sha } = await import('../../src/main/project/fsutil');
const { removeRendered } = await import('./generated-site');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-markers-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.pick = null;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => removeRendered());

/** The element the form's code is marked at, with WebMCP on or off: the WebMCP copy of the code keeps the mark too. */
const marked = () => {
  const part = 'body';
  return { part, element: `<div class="so-form__${part}">`, marker: `data-so-part="${part}"` };
};

/** A project whose Home places the theme's contact form, its code marking an element as the editor's preview does. */
async function projectWithThemeForm(webmcp: boolean) {
  const { element, marker: MARKER } = marked();
  let state = createStarterState('blank', 'Bookshop', false);
  state.site.baseUrl = 'https://books.example';
  const home = { kind: 'page' as const, id: state.site.homePageId };
  // Connected, so it can send and, with WebMCP on, declares its tool.
  state = applyOperations(state, [
    { type: 'node.insert', newNodeId: 'n_form', owner: home, componentId: 'contact.form' },
    { type: 'instance.setProp', owner: home, nodeId: 'n_form', prop: 'endpoint', value: 'https://forms.test/f/abc' },
    ...(webmcp ? [{ type: 'site.update' as const, webmcp: true }] : [])
  ]).state;
  const form = Object.values(state.components).find((d) => d.componentId === 'contact.form')!;
  expect(form).toMatchObject({ kind: 'code', owner: 'theme' });
  expect(form.source).toContain(element);
  form.source = form.source!.replace(element, element.replace('>', ` ${MARKER}>`));
  const dir = temp('project');
  await (await ProjectSession.create(dir, state)).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  const def = c.snapshot()!.state.components[form.id];
  // The editable project's generated files carry the marker, so the editor finds it there.
  const files = [defFile(def), ...(webmcp ? [webMcpFormFile(def)] : [])];
  for (const f of files) expect(readFileSync(join(dir, f), 'utf8')).toContain(MARKER);
  return { c, dir, files, form: form.id };
}

describe('a theme code component’s editor markers', () => {
  for (const webmcp of [false, true]) {
    const { part, marker: MARKER } = marked();

    it(`never reach the built website${webmcp ? ', the form’s WebMCP copy included' : ''}, while the project keeps them`, async () => {
      const { c, dir, files } = await projectWithThemeForm(webmcp);
      const r = await c.buildStaticTo(join(temp('out'), 'site'));
      expect(r.message).not.toMatch(/Editor-only/);
      expect(r.ok).toBe(true);
      const html = readFileSync(join(r.path!, 'index.html'), 'utf8');
      expect(html).toContain(`so-form__${part}`);
      expect(html).not.toContain('data-so-part');
      if (webmcp) expect(html).toContain('toolname=');
      for (const f of files) expect(readFileSync(join(dir, f), 'utf8')).toContain(MARKER);
    });

    it(`are left out of the source export${webmcp ? ', the form’s WebMCP copy included' : ''}, which still reopens without conflicts`, async () => {
      const { c, dir, files, form } = await projectWithThemeForm(webmcp);
      expect(readFileSync(join(dir, files[0]), 'utf8')).toContain('so_text');
      const out = join(temp('out'), 'handoff');
      const r = await c.exportSourceTo(out);
      expect(r.ok).toBe(true);
      for (const f of files) {
        const copied = readFileSync(join(out, f), 'utf8');
        expect(copied).toContain(`class="so-form__${part}"`);
        expect(copied).not.toContain('data-so-part');
        // Nor the hook the text markers were written through, which nothing reads without them (#1538).
        expect(copied).not.toContain('so_text');
      }
      if (webmcp) expect(readFileSync(join(out, files[1]), 'utf8')).toContain('toolname=');
      // The manifest lists the cleaned files as they are, so the copy reads as SiteOrigin Studio left it.
      expect(await editedGeneratedFile(out)).toBeNull();
      const manifest = JSON.parse(readFileSync(join(out, 'siteorigin/generated-manifest.json'), 'utf8')) as {
        files: Record<string, string>;
      };
      for (const f of files) expect(manifest.files[f]).toBe(sha(readFileSync(join(out, f))));
      // The theme's canonical code keeps the marker, for the copy to write back when it is opened.
      expect(readFileSync(join(out, componentDocPath(form)), 'utf8')).toContain(`data-so-part=\\"${part}\\"`);
      for (const f of files) expect(readFileSync(join(dir, f), 'utf8')).toContain(MARKER);
    });
  }

  for (const webmcp of [false, true])
    it(`stay in the theme’s canonical code of a published-content-only copy${webmcp ? ', the form’s WebMCP copy included' : ''}, which writes them back when opened (#6515)`, async () => {
      const { part, marker: MARKER } = marked();
      const { c, files, form } = await projectWithThemeForm(webmcp);
      const out = join(temp('out'), 'handoff');
      const r = await c.exportSourceTo(out, 'folder', undefined, { publishedOnly: true });
      expect(r.ok, r.message).toBe(true);
      // The canonical code keeps every marker, text markers included, so the recipient can type over the theme's text.
      const doc = readFileSync(join(out, componentDocPath(form)), 'utf8');
      expect(doc).toContain(`data-so-part=\\"${part}\\"`);
      expect(doc).toContain('data-so-text');
      // The generated website source carries none, and is listed as it is, so the copy reopens without conflicts.
      for (const f of files) {
        const generated = readFileSync(join(out, f), 'utf8');
        expect(generated).toContain(`class="so-form__${part}"`);
        expect(generated).not.toContain('data-so-part');
        expect(generated).not.toContain('so_text');
      }
      expect(await editedGeneratedFile(out)).toBeNull();
      await c.close();
      const reopened = new Controller(() => null);
      reopened.send = () => undefined;
      partOf(reopened, 'runtime').startRuntime = async () => undefined;
      controllers.push(reopened);
      expect((await reopened.trustAndOpen(out)).ok).toBe(true);
      await vi.waitFor(() => expect(reopened.snapshot()).not.toBeNull());
      expect(reopened.snapshot()!.conflicts).toEqual([]);
      for (const f of files) await vi.waitFor(() => expect(readFileSync(join(out, f), 'utf8')).toContain(MARKER));
      expect(readFileSync(join(out, files[0]), 'utf8')).toContain('data-so-text');
    });
});

describe('a project code component’s editor markers', () => {
  it('are left out of its own source in both exports, while the project keeps them', async () => {
    let state = createStarterState('blank', 'Bookshop', false);
    state.site.baseUrl = 'https://books.example';
    const created = applyOperations(state, [
      { type: 'component.createCode', name: 'Total', source: '<output class="amount" data-so-part="total">Total: 10</output>\n' }
    ]);
    state = applyOperations(created.state, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: created.state.site.homePageId },
        definitionId: created.results[0].definitionId as string
      }
    ]).state;
    const def = created.state.components[created.results[0].definitionId as string];
    const dir = temp('project');
    await (await ProjectSession.create(dir, state)).close();
    const c = new Controller(() => null);
    c.send = () => undefined;
    partOf(c, 'runtime').startRuntime = async () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
    const built = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(built.ok).toBe(true);
    const html = readFileSync(join(built.path!, 'index.html'), 'utf8');
    expect(html).toContain('Total: 10');
    expect(html).not.toContain('data-so-part');
    const out = join(temp('out'), 'handoff');
    expect((await c.exportSourceTo(out)).ok).toBe(true);
    expect(readFileSync(join(out, def.sourcePath!), 'utf8')).toBe('<output class="amount">Total: 10</output>\n');
    expect(await editedGeneratedFile(out)).toBeNull();
    expect(readFileSync(join(dir, def.sourcePath!), 'utf8')).toContain('data-so-part="total"');
  });
});

// #6503: a section made unique has no other copy of its code than its own file, whose markers the export takes out.
describe('a section made unique, in an exported project opened again', () => {
  const HELD = 'siteorigin/code-markers.json';
  const open = async (dir: string) => {
    const c = new Controller(() => null);
    c.send = () => undefined;
    partOf(c, 'runtime').startRuntime = async () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
    return c;
  };

  /** A project whose Home places the theme's contact form, made unique, exported to a new folder. */
  async function handedOver(options: { publishedOnly?: boolean } = {}) {
    let state = createStarterState('blank', 'Bookshop', false);
    state.site.baseUrl = 'https://books.example';
    const home = { kind: 'page' as const, id: state.site.homePageId };
    const made = applyOperations(state, [
      { type: 'node.insert', newNodeId: 'n_form', owner: home, componentId: 'contact.form' },
      { type: 'node.insert', newNodeId: 'n_theme', owner: home, componentId: 'contact.form' },
      { type: 'component.makeUnique', owner: home, nodeId: 'n_form', name: 'Lead story' }
    ]);
    state = made.state;
    const id = made.results[2].definitionId as string;
    const def = state.components[id];
    expect(def).toMatchObject({ kind: 'code', owner: 'project' });
    expect(def.source).toContain(`data-so-text={so_text?.('heading')}`);
    const dir = temp('project');
    await (await ProjectSession.create(dir, state)).close();
    const c = await open(dir);
    const out = join(temp('out'), 'handoff');
    expect((await c.exportSourceTo(out, 'folder', undefined, options)).ok).toBe(true);
    // What the recipient may build carries no marker, nor the hook they were written through.
    const file = def.sourcePath!;
    const exported = readFileSync(join(out, file), 'utf8');
    expect(exported).not.toMatch(/data-so-|so_text/);
    const theme = Object.values(state.components).find((d) => d.componentId === 'contact.form' && d.owner === 'theme')!;
    return { c, dir, out, id, file, source: def.source!, exported, theme };
  }

  for (const publishedOnly of [false, true])
    it(`can be typed over on the canvas again${publishedOnly ? ', exported with published content only' : ''}`, async () => {
      const { c, dir, out, id, file, source, theme } = await handedOver({ publishedOnly });
      expect(await ProjectSession.previewBeforeOpen(out)).toMatch(/markers/);
      const copy = await open(out);
      expect(copy.snapshot()!.state.components[id].source).toBe(source);
      expect(readFileSync(join(out, file), 'utf8')).toBe(source);
      // As the theme's own section beside it can, whose code the copy's documents hold.
      expect(copy.snapshot()!.state.components[theme.id].source).toBe(theme.source);
      await vi.waitFor(() => expect(readFileSync(join(out, defFile(theme)), 'utf8')).toContain('data-so-text'));
      // Put back for good: nothing is held any more, and the copy opens the same again.
      expect(existsSync(join(out, HELD))).toBe(false);
      await vi.waitFor(async () => expect(await editedGeneratedFile(out)).toBeNull());
      await copy.close();
      expect((await open(out)).snapshot()!.state.components[id].source).toBe(source);
      // The project exported never had a file of its own for it.
      expect(existsSync(join(dir, HELD))).toBe(false);
      expect(c.snapshot()!.state.components[id].source).toBe(source);
    });

  it('keeps the code a developer changed before it was opened as they wrote it', async () => {
    const { out, id, file, exported } = await handedOver();
    const edited = `${exported}\n<!-- Ours -->\n`;
    writeFileSync(join(out, file), edited);
    const copy = await open(out);
    expect(JSON.stringify(copy.snapshot())).toContain('The code of Lead story was changed after this project was exported');
    expect(copy.snapshot()!.state.components[id].source).toBe(edited);
    expect(readFileSync(join(out, file), 'utf8')).toBe(edited);
    expect(existsSync(join(out, HELD))).toBe(false);
  });

  it('gets its markers back from a checkout that gave the file Windows line endings', async () => {
    const { out, id, file, source, exported } = await handedOver();
    writeFileSync(join(out, file), exported.replace(/\n/g, '\r\n'));
    const crlf = source.replace(/\n/g, '\r\n');
    expect((await open(out)).snapshot()!.state.components[id].source).toBe(crlf);
    expect(readFileSync(join(out, file), 'utf8')).toBe(crlf);
  });

  it('keeps them for a later opening while its file is in conflict, or one that only looks at the project', async () => {
    const { out, id, file, source, exported } = await handedOver();
    const state = await readState(out);
    const waiting = await restoreCodeMarkers(out, state, new Set([file]));
    expect(waiting).toEqual({ state, changed: [] });
    const looked = await ProjectSession.openReadOnly(out, { reason: 'Open elsewhere.' } as Parameters<
      typeof ProjectSession.openReadOnly
    >[1]);
    expect(looked.state.components[id].source).toBe(exported);
    await looked.close();
    expect(readFileSync(join(out, file), 'utf8')).toBe(exported);
    expect((await open(out)).snapshot()!.state.components[id].source).toBe(source);
  });

  it('are handed on by an export of a copy whose file could not be written when it was opened', async () => {
    const { out, id, file, source, exported } = await handedOver();
    const crlf = (text: string) => text.replace(/\n/g, '\r\n');
    writeFileSync(join(out, file), crlf(exported));
    // A file with more than one name is never replaced (atomicWrite).
    linkSync(join(out, file), join(temp('other'), 'same.svelte'));
    const copy = await open(out);
    expect(copy.snapshot()!.state.components[id].source).toBe(crlf(exported));
    expect(existsSync(join(out, HELD))).toBe(true);
    const again = join(temp('out'), 'again');
    expect((await copy.exportSourceTo(again)).ok).toBe(true);
    expect((await open(again)).snapshot()!.state.components[id].source).toBe(crlf(source));
  });

  it('leaves a copy of the held file out of a published-only export', async () => {
    const { c, dir, source, file } = await handedOver();
    const stray = 'siteorigin/code-markers (1).json';
    writeFileSync(join(dir, stray), JSON.stringify({ schemaVersion: 1, sources: { [file]: source } }));
    // Data of the author's own that only shares a word with it stays.
    const own = 'siteorigin/map-markers.json';
    writeFileSync(join(dir, own), JSON.stringify({ schemaVersion: 1, places: [] }));
    const again = join(temp('out'), 'again');
    expect((await c.exportSourceTo(again, 'folder', undefined, { publishedOnly: true })).ok).toBe(true);
    expect(existsSync(join(again, stray))).toBe(false);
    expect(existsSync(join(again, own))).toBe(true);
  });

  it('opens whatever the held file says, and puts back only the exported code with its markers', async () => {
    const { out, id, file, source, exported } = await handedOver();
    const held = JSON.parse(readFileSync(join(out, HELD), 'utf8')) as { schemaVersion: number; sources: Record<string, unknown> };
    expect(held.sources).toEqual({ [file]: source });
    for (const text of [
      'not json',
      'null',
      JSON.stringify({ ...held, sources: null }),
      JSON.stringify({ ...held, schemaVersion: held.schemaVersion + 1 }),
      JSON.stringify({ ...held, sources: { [file]: 3 } }),
      JSON.stringify({ ...held, sources: { [file]: `${source}<p>Other code</p>`, '../outside.svelte': source } })
    ]) {
      writeFileSync(join(out, HELD), text);
      const copy = await open(out);
      expect(copy.snapshot()!.state.components[id].source).toBe(exported);
      expect(existsSync(join(out, HELD))).toBe(false);
      await copy.close();
    }
  });

  it('is held in no website build, nor an older one in a later export', async () => {
    const { c, dir, id, file, source } = await handedOver();
    writeFileSync(join(dir, HELD), JSON.stringify({ schemaVersion: 1, sources: { 'src/lib/siteorigin/custom/Gone-1.svelte': 'old' } }));
    const stage = temp('stage');
    mkdirSync(join(stage, 'siteorigin'));
    writeFileSync(join(stage, HELD), '{}');
    await stripCodeMarkers(stage, c.snapshot()!.state);
    expect(existsSync(join(stage, HELD))).toBe(false);
    const again = join(temp('out'), 'again');
    expect((await c.exportSourceTo(again)).ok).toBe(true);
    expect((JSON.parse(readFileSync(join(again, HELD), 'utf8')) as { sources: unknown }).sources).toEqual({ [file]: source });
    expect(c.snapshot()!.state.components[id].source).toBe(source);
    const built = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(built.ok).toBe(true);
    expect(filesIn(built.path!).filter((f) => f.includes('code-markers'))).toEqual([]);
    expect(readFileSync(join(built.path!, 'index.html'), 'utf8')).not.toContain('data-so-');
  });
});
