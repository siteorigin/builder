/**
 * Delete project, offered when a project just made from a WordPress site can't read that site (#4106): it closes the
 * project and moves its folder to the Trash, but only the folder this app made for that start, while it is the one open.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PostImportPreview } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { editorView } from './editor-feed';
import { partOf } from './controller-parts';
import { bakeryExport, bakeryItem } from './fixtures/posts-import/bakery-export';

/** A character the preview refuses in a folder's path that this system lets a folder's name have: Windows allows no “?”. */

const trash = vi.hoisted(() => ({ items: [] as string[], fails: null as Error | null, before: null as null | ((path: string) => void) }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  dialog: {},
  shell: {
    trashItem: async (path: string) => {
      trash.before?.(path);
      if (trash.fails) throw trash.fails;
      const { rmSync } = await import('node:fs');
      trash.items.push(path);
      rmSync(path, { recursive: true, force: true });
    }
  }
}));
// `atTrust` runs as the new project is trusted, once it holds its lock and before the switch to it: the last point an
// attempt can still be called off or fail, since its website tools are set up once the editor has it (#3830).
const settings = vi.hoisted(() => ({
  removed: [] as string[],
  recentsFail: false,
  recents: 0,
  atTrust: null as null | ((dir: string) => Promise<void> | void)
}));
vi.mock('../../src/main/settings', () => ({
  addRecent: async () => {
    settings.recents++;
    if (settings.recentsFail) throw new Error('EACCES: permission denied, open settings.json');
  },
  setRecentThemeReleases: async () => undefined,
  renameRecent: async () => {
    if (settings.recentsFail) throw new Error('EACCES: permission denied, open settings.json');
  },
  removeRecent: async (dir: string) => {
    settings.removed.push(dir);
  },
  isTrusted: async () => true,
  trust: async (dir: string) => {
    await settings.atTrust?.(dir);
  },
  loadSettings: async () => ({ settings: { developerMode: false } })
}));
// The website tools install stands in for npm: by default it finishes at once; a test can make it wait for Cancel,
// fail, or write into the folder while it runs. A creation stages its install beside the project (stageDependencies);
// here the install runs in the project when it is moved in, once the project is locked, as npm did there. `staged`
// records each creation's staging: what the project held when it began, and whether it was discarded.
const deps = vi.hoisted(() => ({
  run: null as null | ((dir: string, signal?: AbortSignal, onLine?: (l: string) => void) => Promise<void>),
  previewFails: false,
  // Whether the tools are found set up: by default, once an install into the folder has finished.
  ready: null as boolean | null,
  installed: new Set<string>(),
  installs: 0,
  starts: 0,
  staged: [] as Array<{ dir: string; held: string[]; discarded: boolean; files: Record<string, string> }>,
  discard: null as null | (() => Promise<void>),
  atInstall: null as null | { manifest: boolean; lock: boolean },
  onStage: null as null | (() => void),
  // The site's document as each preview server found it when it started.
  startedWith: [] as string[]
}));
vi.mock('../../src/main/runtime/manager', async () => {
  const { existsSync, readdirSync } = await import('node:fs');
  const prepareDependencies = async (dir: string, onLine: (l: string) => void, signal?: AbortSignal) => {
    // npm never starts once its install has been called off.
    if (signal?.aborted) throw new Error('Canceled');
    deps.installs++;
    // What the project held as its install began: its manifest, and its lock taken.
    deps.atInstall = { manifest: existsSync(`${dir}/siteorigin.project.json`), lock: existsSync(`${dir}/.siteorigin/lock.json`) };
    const run = deps.run;
    deps.run = null;
    await run?.(dir, signal, onLine);
    deps.installed.add(dir);
  };
  return {
    nativeCheckStuck: () => false,
    dependenciesReady: async (dir: string) => deps.ready ?? deps.installed.has(dir),
    prepareDependencies,
    previewOutputReady: async () => {},
    seedUnderWay: () => false,
    stageDependencies: (dir: string, files: Record<string, string>, signal?: AbortSignal) => {
      const staged = { dir, held: readdirSync(dir).sort(), discarded: false, files };
      deps.staged.push(staged);
      deps.onStage?.();
      return {
        adopt: (onLine: (l: string) => void) => prepareDependencies(dir, onLine, signal),
        discard: async () => {
          staged.discarded = true;
          await deps.discard?.();
        }
      };
    },
    buildProject: async () => ({ ok: true, logs: [] }),
    DevServer: class {
      status = { state: 'idle' };
      constructor(private dir: string) {}
      onStatus() {}
      onPublished() {}
      onGone() {}
      notifyRevision() {}
      async start() {
        const { readFileSync } = await import('node:fs');
        deps.startedWith.push(readFileSync(`${this.dir}/siteorigin/site.json`, 'utf8'));
        deps.starts++;
        if (!deps.previewFails) return;
        // It got as far as writing its own output into the project.
        const { mkdirSync, writeFileSync } = await import('node:fs');
        mkdirSync(`${this.dir}/.svelte-kit`, { recursive: true });
        writeFileSync(`${this.dir}/.svelte-kit/tsconfig.json`, '{}');
        throw new Error('The preview could not start.');
      }
      async stop() {}
    }
  };
});
// The import reader, read here rather than in its own process.
vi.mock('../../src/main/posts-import/process', async () => {
  const { readWordPress } = await import('../../src/main/posts-import/wxr');
  type Read = typeof import('../../src/main/posts-import/process').postReader.read;
  const read = async (...[, file, pages, known, withPages, postTypes, opts]: Parameters<Read>) =>
    structuredClone(await readWordPress(file, pages, undefined, known, withPages, postTypes, undefined, opts?.keeping));
  return { postReader: { read, stop: () => undefined }, archivePictures: { stop: () => undefined }, stopPostReads: () => undefined };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];

afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  deps.installed.clear();
  deps.staged = [];
  settings.removed = [];
  trash.items = [];
  trash.fails = null;
  trash.before = null;
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function setup() {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'so-wp-discard-')));
  dirs.push(parent);
  const sent: string[] = [];
  const view = editorView();
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, p: unknown) => {
        sent.push(channel);
        view(channel, p as never);
      }
    }
  };
  const c = new Controller(() => win as never);
  controllers.push(c);
  return { c, parent, dir: join(parent, 'meadow-studio'), sent };
}

/** Where the WordPress site each project starts from would be: never there, so reading it fails. */
const site = (parent: string) => join(parent, 'gone.daf');

const opts = (parent: string, wordpressStart = true) => ({
  name: 'Meadow Studio',
  parentDir: parent,
  starter: 'business' as const,
  sampleImages: false,
  ...(wordpressStart ? { wordpressStart: site(parent) } : {})
});

const REFUSED = { ok: false, message: 'That project can’t be deleted from here, so nothing was deleted.' };

/** The editor reads the site a project was made from for its review, as it does once the project opens. */
async function readSite(c: InstanceType<typeof Controller>, opening: string, path: string) {
  const r = await c.reviewContentImport(opening, { collectionId: null, pages: true }, { path });
  expect(r.ok).toBe(false);
}

/** A project made from a WordPress site that then couldn't be read. */
async function failedStart() {
  const t = setup();
  const made = await t.c.create(opts(t.parent));
  expect(made.ok).toBe(true);
  await readSite(t.c, made.workspaceKey!, site(t.parent));
  return { ...t, opening: made.workspaceKey! };
}

const staged = (parent: string) => readdirSync(parent).filter((n) => n.includes('.deleting-'));

describe('Delete project after a WordPress start that can’t be read (#4106)', () => {
  it('closes the project, moves the folder it made to the Trash and takes it off Recent projects', async () => {
    const { c, parent, dir, sent, opening } = await failedStart();
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(await c.discardWordPressStart(opening)).toEqual({ ok: true });
    expect(trash.items).toHaveLength(1);
    expect(trash.items[0]).toMatch(/[/\\]\.meadow-studio\.deleting-[0-9a-f]{8}$/);
    expect(existsSync(dir)).toBe(false);
    expect(staged(parent)).toEqual([]);
    expect(settings.removed).toEqual([dir]);
    expect(sent).toContain('project:closed');
    // Asked again, there is nothing of it left to delete.
    expect(await c.discardWordPressStart(opening)).toEqual(REFUSED);
  });

  it('deletes nothing before its site has failed to be read, nor for another site’s read, another project or opening', async () => {
    const { c, parent, dir } = setup();
    const made = await c.create(opts(parent));
    expect(await c.discardWordPressStart(made.workspaceKey!)).toEqual(REFUSED);
    // Another file's read failing is not the start's.
    await readSite(c, made.workspaceKey!, join(parent, 'other.daf'));
    expect(await c.discardWordPressStart(made.workspaceKey!)).toEqual(REFUSED);
    const plain = setup();
    const notWordPress = await plain.c.create(opts(plain.parent, false));
    await readSite(plain.c, notWordPress.workspaceKey!, site(plain.parent));
    expect(await plain.c.discardWordPressStart(notWordPress.workspaceKey!)).toEqual(REFUSED);
    const other = await failedStart();
    expect(await other.c.discardWordPressStart(`${other.opening}-not`)).toEqual(REFUSED);
    expect(await other.c.discardWordPressStart(made.workspaceKey!)).toEqual(REFUSED);
    expect(trash.items).toEqual([]);
    for (const d of [dir, plain.dir, other.dir]) expect(existsSync(join(d, 'siteorigin.project.json'))).toBe(true);
  });

  it('never deletes a folder the author made, empty, for the project', async () => {
    const { c, parent, dir } = setup();
    mkdirSync(dir);
    const made = await c.create(opts(parent));
    expect(made.ok).toBe(true);
    await readSite(c, made.workspaceKey!, site(parent));
    expect(await c.discardWordPressStart(made.workspaceKey!)).toEqual(REFUSED);
    expect(trash.items).toEqual([]);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('keeps the project when the author keeps editing', async () => {
    const { c, dir, opening } = await failedStart();
    const lifecycle = partOf<{ mayLeave: () => Promise<boolean> }>(c, 'lifecycle');
    lifecycle.mayLeave = async () => false;
    expect(await c.discardWordPressStart(opening)).toEqual({ ok: false });
    expect(trash.items).toEqual([]);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('deletes nothing once another app has taken the project over', async () => {
    const { c, dir, opening } = await failedStart();
    vi.spyOn(ProjectSession.prototype, 'stillOwner').mockResolvedValue(false);
    expect(await c.discardWordPressStart(opening)).toEqual(REFUSED);
    vi.restoreAllMocks();
    expect(trash.items).toEqual([]);
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
  });

  it('leaves the folder where it was moved when the Trash refuses and something new is at its path', async () => {
    const { c, parent, dir, opening } = await failedStart();
    trash.before = () => mkdirSync(dir);
    trash.fails = new Error('The Trash is not available.');
    const r = await c.discardWordPressStart(opening);
    const [aside] = staged(parent);
    expect(aside).toBeDefined();
    expect(r).toEqual({
      ok: false,
      message: `The project was closed, but its folder couldn’t be moved to the Trash: The Trash is not available. It is still in ${join(parent, aside)}.`
    });
    // The new folder is left as it is, and the project is whole where it was moved.
    expect(readdirSync(dir)).toEqual([]);
    expect(existsSync(join(parent, aside, 'siteorigin.project.json'))).toBe(true);
  });

  it('puts the folder back and says where it is when the Trash refuses', async () => {
    const { c, parent, dir, opening } = await failedStart();
    trash.fails = new Error('The Trash is not available.');
    expect(await c.discardWordPressStart(opening)).toEqual({
      ok: false,
      message: `The project was closed, but its folder couldn’t be moved to the Trash: The Trash is not available. It is still in ${dir}.`
    });
    expect(existsSync(join(dir, 'siteorigin.project.json'))).toBe(true);
    expect(staged(parent)).toEqual([]);
    expect(settings.removed).toEqual([]);
  });

  it('leaves a folder put in its place, or opened by another app, once the project has closed', async () => {
    for (const change of ['swapped', 'locked'] as const) {
      const { c, parent, dir, opening } = await failedStart();
      const lifecycle = partOf<{ close: () => Promise<void> }>(c, 'lifecycle');
      const real = lifecycle.close.bind(lifecycle);
      lifecycle.close = async () => {
        lifecycle.close = real;
        await real();
        if (change === 'swapped') {
          renameSync(dir, `${dir}-moved`);
          mkdirSync(dir);
        } else {
          mkdirSync(join(dir, '.siteorigin'), { recursive: true });
          writeFileSync(join(dir, '.siteorigin', 'lock.json'), '{}');
        }
      };
      const r = await c.discardWordPressStart(opening);
      expect(r, change).toEqual({
        ok: false,
        message: `The project was closed, but the folder in ${dir} is not only the one made for it any more, so it was left as it is.`
      });
      expect(trash.items, change).toEqual([]);
      expect(existsSync(dir), change).toBe(true);
      expect(staged(parent), change).toEqual([]);
    }
  });
});

describe('the tagline and language of the export a project was made from (#5966)', () => {
  const TAGLINE = 'Ateliers de boulangerie artisanale sur le quai du Cap.';
  /** A project made from the bakery's export. */
  async function started() {
    const t = setup();
    const file = join(t.parent, 'export.xml');
    writeFileSync(file, bakeryExport());
    expect((await t.c.create({ ...opts(t.parent), wordpressStart: file })).ok).toBe(true);
    const key = t.c.snapshot()!.workspaceKey;
    const review = async (path = file) => {
      const r = await t.c.reviewContentImport(key, { collectionId: null, pages: true }, { path });
      if (!r.ok || r.kind !== 'posts') throw new Error(('message' in r && r.message) || 'no review');
      return r.preview;
    };
    const site = () => {
      const { name, description, language } = t.c.snapshot()!.state.site;
      return { name, description, language };
    };
    return { ...t, file, key, review, site };
  }
  const ticked = (p: PostImportPreview) => p.settings?.map((x) => [x.key, x.chosen]);

  it('come with its posts and pages into the new project, which keeps its name, and go again with one undo', async () => {
    const { c, file, key, review, site } = await started();
    const before = site();
    const p = await review();
    expect(p.settings).toEqual([
      { key: 'tagline', value: TAGLINE, now: before.description, chosen: true },
      { key: 'language', value: 'fr-FR', now: before.language ?? '', chosen: true }
    ]);
    // Replace Home reads the review again, with what is ticked, from the site kept rather than the export.
    writeFileSync(file, bakeryExport({ description: 'Autre chose.', language: 'de-DE' }));
    const again = await c.refreshPostImport(p.id, key, ['post'], undefined, 'replace', [], undefined, {
      settings: ['tagline', 'language']
    });
    if (!again.ok) throw new Error(again.message);
    const r = await c.commitPostImport(again.preview.id, key, false);
    expect(r).toMatchObject({ ok: true, imported: 1 });
    expect(site()).toEqual({ name: 'Meadow Studio', description: TAGLINE, language: 'fr-FR' });
    expect((await c.stepHistory(r.entryId!, 'undo', { revision: r.revision }, key)).ok).toBe(true);
    expect(site()).toEqual(before);
  });

  it('are left unticked once the author has set their own, and for any other export', async () => {
    const { c, parent, review } = await started();
    const other = join(parent, 'other.xml');
    writeFileSync(other, bakeryExport());
    expect(ticked(await review(other))).toEqual([
      ['tagline', false],
      ['language', false]
    ]);
    expect((await c.apply({ operations: [{ type: 'site.update', description: 'Pain et café.' }] })).ok).toBe(true);
    expect(ticked(await review())).toEqual([
      ['tagline', false],
      ['language', true]
    ]);
  });

  it('are the author’s to keep: one left out stays so, and an import of the same export after it ticks neither', async () => {
    const { c, key, review, site } = await started();
    const before = site();
    const p = await review();
    const again = await c.refreshPostImport(p.id, key, ['post'], undefined, false, [], undefined, { settings: ['language'] });
    if (!again.ok) throw new Error(again.message);
    expect(ticked(again.preview)).toEqual([
      ['tagline', false],
      ['language', true]
    ]);
    expect((await c.commitPostImport(again.preview.id, key, false)).ok).toBe(true);
    expect(site()).toEqual({ ...before, language: 'fr-FR' });
    expect((await review()).settings).toEqual([
      expect.objectContaining({ key: 'tagline', now: before.description, chosen: false }),
      expect.objectContaining({ key: 'language', same: true, chosen: false })
    ]);
  });

  it('are never carried by a review read again over a value set since it was shown', async () => {
    const { c, key, review, site } = await started();
    const p = await review();
    expect((await c.apply({ operations: [{ type: 'site.update', description: 'Pain et café.' }] })).ok).toBe(true);
    const again = await c.refreshPostImport(p.id, key, ['post'], undefined, 'replace', [], undefined, {
      settings: ['tagline', 'language']
    });
    if (!again.ok) throw new Error(again.message);
    expect(again.preview.settings).toEqual([
      { key: 'tagline', value: TAGLINE, now: 'Pain et café.', chosen: false },
      expect.objectContaining({ key: 'language', chosen: true })
    ]);
    expect((await c.commitPostImport(again.preview.id, key, false)).ok).toBe(true);
    expect(site()).toMatchObject({ description: 'Pain et café.', language: 'fr-FR' });
  });

  it('are offered when the author had made the project’s folder, empty', async () => {
    const t = setup();
    mkdirSync(t.dir);
    const file = join(t.parent, 'export.xml');
    writeFileSync(file, bakeryExport());
    expect((await t.c.create({ ...opts(t.parent), wordpressStart: file })).ok).toBe(true);
    const r = await t.c.reviewContentImport(t.c.snapshot()!.workspaceKey, { collectionId: null, pages: true }, { path: file });
    expect(r).toMatchObject({ ok: true, kind: 'posts', preview: { settings: [{ chosen: true }, { chosen: true }] } });
  });
});

describe('the starter’s sample content a project made from a WordPress site lets go of with its import (#6130)', () => {
  /** A project made from the bakery's export (`xml`), with what its header, footer and pages show. */
  async function started(xml = bakeryExport()) {
    const t = setup();
    const file = join(t.parent, 'export.xml');
    writeFileSync(file, xml);
    expect((await t.c.create({ ...opts(t.parent), wordpressStart: file })).ok).toBe(true);
    const key = t.c.snapshot()!.workspaceKey;
    const review = async (path = file) => {
      const r = await t.c.reviewContentImport(key, { collectionId: null, pages: true }, { path });
      if (!r.ok || r.kind !== 'posts') throw new Error(('message' in r && r.message) || 'no review');
      return r.preview;
    };
    /** Reads the review again with the old front page put on Home (`replace`: in place of its sections). */
    const homeAs = async (p: PostImportPreview, intoHome: boolean | 'replace', replaceStarter: string[] = []) => {
      const again = await t.c.refreshPostImport(p.id, key, ['post'], undefined, intoHome, replaceStarter);
      if (!again.ok) throw new Error(again.message);
      return again.preview;
    };
    const state = () => t.c.snapshot()!.state;
    const shell = (part: 'header' | 'footer') => {
      const tree = state().site.shell[part];
      return (tree.nodes[tree.rootIds[0]] as { props: Record<string, unknown> }).props;
    };
    const site = () => ({
      routes: state()
        .site.pageOrder.map((id) => state().pages[id].route)
        .sort(),
      menu: (shell('header').links as Array<{ label: string }>).map((l) => l.label),
      footerLinks: (shell('footer').links as Array<{ label: string }>).map((l) => l.label),
      action: { label: shell('header').ctaLabel, link: shell('header').ctaLink },
      contact: (shell('footer').contact as Array<{ label: string }>).map((c) => c.label)
    });
    return { ...t, file, key, review, homeAs, state, site };
  }
  const SAMPLE_DETAILS = ['hello@example.com', '+1 555 0134', '12 Harbor Lane, Millbrook'];

  it('takes the untouched starter pages, the header’s button to them and the sample contact details away, and one Undo brings them back', async () => {
    const { c, key, review, homeAs, site, state } = await started();
    const before = site();
    expect(before).toMatchObject({ routes: ['/', '/about/', '/contact/'], contact: SAMPLE_DETAILS, action: { label: 'Book a call' } });
    const p = await homeAs(await review(), 'replace');
    expect(p.starterContent).toEqual({
      pages: [
        { title: 'About', route: '/about/' },
        { title: 'Contact', route: '/contact/' }
      ],
      buttons: [{ label: 'Book a call', route: '/contact/' }],
      contact: SAMPLE_DETAILS,
      kept: []
    });
    const r = await c.commitPostImport(p.id, key, false, 'skip', { removeStarterContent: true });
    expect(r).toMatchObject({ ok: true, imported: 1 });
    expect(site()).toEqual({
      routes: ['/', '/inscriptions/'],
      menu: ['Home'],
      footerLinks: ['Home'],
      action: { label: '', link: { type: 'none', target: '' } },
      contact: []
    });
    // The starter's marks of the pages that went go with them.
    expect(Object.keys(state().manifest.starterPages ?? {})).toEqual([]);
    expect((await c.stepHistory(r.entryId!, 'undo', { revision: r.revision }, key)).ok).toBe(true);
    expect(site()).toEqual(before);
  });

  it('goes from a language’s own header and footer too, made in the same import (#6312)', async () => {
    const { museumExport } = await import('./fixtures/posts-import/polylang-menus');
    const { c, key, review, site, state } = await started(museumExport());
    const again = await c.refreshPostImport((await review()).id, key, [], undefined, 'replace');
    if (!again.ok) throw new Error(again.message);
    const p = again.preview;
    const [english, french] = p.menus!;
    const r = await c.commitPostImport(p.id, key, false, 'skip', {
      removeStarterContent: true,
      menus: { header: english.id, languages: [{ language: 'fr-FR', header: french.id, footer: english.id }] }
    });
    expect(r).toMatchObject({ ok: true });
    expect(site().routes).not.toContain('/contact/');
    const copy = (part: 'header' | 'footer') => {
      const { rootIds, nodes } = state().site.shell[part];
      return nodes[rootIds.find((id) => nodes[id].language === 'fr-fr')!] as unknown as { props: Record<string, unknown> };
    };
    expect(copy('header').props).toMatchObject({ ctaLabel: '', ctaLink: { type: 'none' } });
    expect((copy('header').props.links as unknown[]).length).toBe(5);
    expect(copy('footer').props.contact).toEqual([]);
  });

  it('stays when the author keeps it', async () => {
    const { c, key, review, homeAs, site } = await started();
    const before = site();
    const p = await homeAs(await review(), 'replace');
    expect(p.starterContent).toBeDefined();
    expect((await c.commitPostImport(p.id, key, false)).ok).toBe(true);
    expect(site()).toMatchObject({ ...before, routes: ['/', '/about/', '/contact/', '/inscriptions/'] });
  });

  it('keeps a starter page something that stays leads to, and says what', async () => {
    const { c, key, review, homeAs, site } = await started();
    // Home keeps its sections, below the old front page whose title it takes: its buttons still lead to the starter's pages.
    const p = await homeAs(await review(), true);
    const samples = p.starterContent!;
    expect(samples.kept.length).toBeGreaterThan(0);
    expect([...samples.kept, ...samples.pages].map((k) => k.route).sort()).toEqual(['/about/', '/contact/']);
    for (const k of samples.kept) expect(k.reason).toMatch(/^“[^”]+” on Accueil leads to it$/);
    expect(samples.contact).toEqual(SAMPLE_DETAILS);
    expect((await c.commitPostImport(p.id, key, false, 'skip', { removeStarterContent: true })).ok).toBe(true);
    const after = site();
    for (const k of samples.kept) expect(after.routes).toContain(k.route);
    expect(after.contact).toEqual([]);
  });

  it('never takes a page the author has changed, and keeps the starter’s page a link on it leads to', async () => {
    const { c, key, review, homeAs, state, site } = await started();
    const about = state().site.pageOrder.find((id) => state().pages[id].route === '/about/')!;
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: about, title: 'Our story' }] })).ok).toBe(true);
    const p = await homeAs(await review(), 'replace');
    // Its “Contact the studio” keeps the starter's Contact, and the header's button to it stays with it.
    expect(p.starterContent).toEqual({
      pages: [],
      buttons: [],
      contact: SAMPLE_DETAILS,
      kept: [{ title: 'Contact', route: '/contact/', reason: '“Contact the studio” on Our story leads to it' }]
    });
    expect((await c.commitPostImport(p.id, key, false, 'skip', { removeStarterContent: true })).ok).toBe(true);
    const contactId = state().site.pageOrder.find((id) => state().pages[id].route === '/contact/');
    expect(site()).toMatchObject({
      routes: ['/', '/about/', '/contact/', '/inscriptions/'],
      action: { label: 'Book a call', link: { type: 'page', target: contactId } },
      contact: []
    });
  });

  it('keeps every link of a header the author has changed, with the pages they lead to', async () => {
    const { c, key, review, homeAs, state, site } = await started();
    const header = state().site.shell.header;
    const links = (header.nodes[header.rootIds[0]] as unknown as { props: { links: Array<{ label: string }> } }).props.links;
    const renamed = links.map((l) => (l.label === 'About' ? { ...l, label: 'Meet the team' } : l));
    const owner = { kind: 'shell', id: 'header' };
    expect(
      (await c.apply({ operations: [{ type: 'instance.setProp', owner, nodeId: header.rootIds[0], prop: 'links', value: renamed }] })).ok
    ).toBe(true);
    const p = await homeAs(await review(), 'replace');
    expect(p.starterContent).toMatchObject({ pages: [], buttons: [], contact: SAMPLE_DETAILS });
    expect(p.starterContent!.kept).toContainEqual({
      title: 'About',
      route: '/about/',
      reason: '“Meet the team” in the header leads to it'
    });
    expect((await c.commitPostImport(p.id, key, false, 'skip', { removeStarterContent: true })).ok).toBe(true);
    expect(site()).toMatchObject({ routes: ['/', '/about/', '/contact/', '/inscriptions/'], menu: ['Home', 'Meet the team', 'Contact'] });
  });

  /** The shared footer's tagline in the project `state` reads. */
  const footerTagline = (state: () => ProjectState) => {
    const tree = state().site.shell.footer;
    return (tree.nodes[tree.rootIds[0]] as unknown as { props: { tagline?: string } }).props.tagline;
  };

  it('clears the footer’s tagline that still says the starter’s business once the old site’s blank one clears the description', async () => {
    const { c, key, review, homeAs, state } = await started(bakeryExport({ description: '' }));
    const said = footerTagline(state);
    expect(said).toMatch(/interior design/);
    const p = await homeAs(await review(), 'replace');
    expect(p.starterContent!.tagline).toBe(said);
    expect((await c.commitPostImport(p.id, key, false, 'skip', { removeStarterContent: true })).ok).toBe(true);
    expect(state().site.description).toBe('');
    expect(footerTagline(state)).toBe('');
    // Kept, it stays with the rest.
    const kept = await started(bakeryExport({ description: '' }));
    const q = await kept.homeAs(await kept.review(), 'replace');
    expect((await kept.c.commitPostImport(q.id, kept.key, false)).ok).toBe(true);
    expect(kept.state().site.description).toBe('');
    expect(footerTagline(kept.state)).toBe(said);
  });

  it('clears the footer’s sample tagline when the author cleared the description before the import', async () => {
    const { c, key, review, homeAs, state } = await started();
    const said = footerTagline(state);
    expect((await c.apply({ operations: [{ type: 'site.update', description: '' }] })).ok).toBe(true);
    expect(footerTagline(state)).toBe(said);
    const p = await homeAs(await review(), 'replace');
    expect(p.starterContent!.tagline).toBe(said);
    expect((await c.commitPostImport(p.id, key, false, 'skip', { removeStarterContent: true })).ok).toBe(true);
    expect(footerTagline(state)).toBe('');
  });

  it('ends with the first import, of the site’s settings alone too, as the starter’s settings do (#5966)', async () => {
    const { c, key, review } = await started();
    const p = await review();
    // The language alone, its tagline left as the starter's.
    const alone = await c.refreshPostImport(p.id, key, ['post'], undefined, false, [], undefined, {
      settings: ['language'],
      content: false
    });
    if (!alone.ok) throw new Error(alone.message);
    // Nothing comes to take it away with: none is offered, and the settings come alone.
    expect(alone.preview.starterContent).toBeUndefined();
    expect((await c.commitPostImport(alone.preview.id, key, false, 'skip', { removeStarterContent: true })).ok).toBe(true);
    const next = await review();
    expect(next.starterContent).toBeUndefined();
    expect(next.settings).toContainEqual(expect.objectContaining({ key: 'tagline', chosen: false }));
  });

  it('takes nothing away with a way of importing the review never offered it for', async () => {
    const { c, key, review, homeAs, site } = await started();
    const p = await homeAs(await review(), 'replace');
    expect(p.update).toBeUndefined();
    expect((await c.commitPostImport(p.id, key, false, 'update', { removeStarterContent: true })).ok).toBe(true);
    expect(site().routes).toEqual(['/', '/about/', '/contact/', '/inscriptions/']);
  });

  it('is offered only in a project just made from that site, before anything is imported into it', async () => {
    const { c, key, parent, review, homeAs } = await started();
    const other = join(parent, 'other.xml');
    writeFileSync(other, bakeryExport());
    expect((await review(other)).starterContent).toBeUndefined();
    const p = await homeAs(await review(), 'replace');
    expect((await c.commitPostImport(p.id, key, false)).ok).toBe(true);
    // Read again, the export's posts and pages can be updated: neither way offers it.
    const again = await review();
    expect(again.update).toBeDefined();
    expect(again.starterContent).toBeUndefined();
    expect(again.update!.starterContent).toBeUndefined();
  });

  it('keeps the starter’s page an imported page’s link leads to once imported', async () => {
    // The old site had no page at /contact/: its link there leads to the starter's Contact once imported.
    const xml = bakeryExport({
      items: [
        bakeryItem(1, 'page', 'Accueil', '/', 'Bienvenue au fournil.'),
        bakeryItem(
          2,
          'page',
          'Inscriptions',
          '/inscriptions/',
          'Réservez par <a href="https://pain.example/contact/">notre formulaire</a>.'
        ),
        bakeryItem(3, 'post', 'Le levain', '/blog/levain/', 'Nourrir son levain.')
      ].join('\n')
    });
    const { c, key, review, homeAs, site } = await started(xml);
    const p = await homeAs(await review(), 'replace');
    expect(p.starterContent).toMatchObject({
      pages: [{ title: 'About', route: '/about/' }],
      buttons: [],
      kept: [{ title: 'Contact', route: '/contact/', reason: '“notre formulaire” on Inscriptions leads to it' }]
    });
    expect((await c.commitPostImport(p.id, key, false, 'skip', { removeStarterContent: true })).ok).toBe(true);
    expect(site().routes).toEqual(['/', '/contact/', '/inscriptions/']);
  });

  it('leaves a starter page an imported page can take the place of to that choice (#3097)', async () => {
    const xml = bakeryExport({
      items: [
        bakeryItem(1, 'page', 'Accueil', '/', 'Bienvenue au fournil.'),
        bakeryItem(2, 'page', 'À propos', '/about/', 'Notre histoire.'),
        bakeryItem(3, 'post', 'Le levain', '/blog/levain/', 'Nourrir son levain.')
      ].join('\n')
    });
    const { review, homeAs } = await started(xml);
    // Both pages kept: the starter's About stays, and its own button keeps the starter's Contact too.
    const both = await homeAs(await review(), 'replace');
    expect(both.starterPages).toEqual([expect.objectContaining({ route: '/about/', into: false })]);
    expect(both.starterContent).toMatchObject({ pages: [], kept: [{ title: 'Contact', route: '/contact/' }] });
    expect(both.starterContent!.kept[0].reason).toMatch(/ on About leads to it$/);
    // The imported page in its place: About's sections go, and Contact with nothing left leading to it.
    const replaced = await homeAs(both, 'replace', [both.starterPages![0].key]);
    expect(replaced.starterContent).toMatchObject({ pages: [{ title: 'Contact', route: '/contact/' }], kept: [] });
  });
});
