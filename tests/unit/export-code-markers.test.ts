/**
 * #1076: the editor's markers in a code component's Svelte (shared/code-markers.ts) are taken out of both exports,
 * whoever owns the component: a theme's code, written to a generated file, as well as a project component's own
 * source, and the copy of a contact form that declares its WebMCP tool. The editable project keeps every one.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
const { editedGeneratedFile } = await import('../../src/main/export');
const { componentDocPath } = await import('../../src/main/project/documents');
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
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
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
      // The manifest lists the cleaned files as they are, so the copy reads as SiteOrigin Builder left it.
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
    partOf(c, 'lifecycle').startRuntime = async () => undefined;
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
