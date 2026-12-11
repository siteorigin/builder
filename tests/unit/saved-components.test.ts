/**
 * The personal component library (#372): a component saved from one project is kept on this computer and inserted
 * into another in one click, imported and placed as one change that one Undo takes back. Listing never reads a
 * package; a saved component that would bring code into the project open is marked so Insert hides it without
 * Developer mode, and inserting one always asks first, whatever its card says.
 */
import { SCHEMA_VERSION } from '@shared/types';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedInsertPlace } from '@shared/api';

/** A stand-in for Electron's utility process (the preview's worker) that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({
  userData: '',
  answers: [] as number[],
  asked: [] as string[],
  onAsk: null as null | (() => void),
  open: ''
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showSaveDialog: async () => ({ canceled: true }),
    // The file the chooser picks, when a test names one.
    showOpenDialog: async () => (env.open ? { canceled: false, filePaths: [env.open] } : { canceled: true, filePaths: [] }),
    showMessageBox: async (_w: unknown, o: { message: string }) => {
      env.asked.push(o.message);
      env.onAsk?.();
      return { response: env.answers.shift() ?? 0 };
    }
  },
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { codeBrought, packagedDefinitions } = await import('@engine/component-package');
const { ProjectSession } = await import('../../src/main/project/session');
const { buildComponentPackage, preparePackageImport, readComponentPackage } = await import('../../src/main/project/component-package');
const { Controller } = await import('../../src/main/controller');
const { updateSettings } = await import('../../src/main/settings');
const store = await import('../../src/main/saved-components');
const { describeOps } = await import('@agent/report');
const { defFile } = await import('@shared/component-paths');

type Session = InstanceType<typeof ProjectSession>;
const openFile = fsp.open.bind(fsp);
const readFile = fsp.readFile.bind(fsp);

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  env.answers = [];
  env.asked = [];
  env.onAsk = null;
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const ok = <T extends { ok: boolean; error?: { message: string } }>(r: T): T => {
  expect(r.ok, r.error?.message).toBe(true);
  return r;
};
const home = (s: { state: { site: { homePageId: string } } }) => ({ kind: 'page' as const, id: s.state.site.homePageId });
const blank = (name: string, themeId?: string) => {
  const st = createStarterState('blank', name, false);
  return themeId ? applyOperations(st, [{ type: 'theme.apply', themeId }]).state : st;
};

/** A "Pricing card" section of the project's own holding a "Plan title" heading component, on a blank site's home page. */
async function pricingCard(): Promise<{ s: Session; rootId: string; childId: string }> {
  const s = await ProjectSession.create(tmp('so-lib-src-'), blank('Source'));
  const owner = home(s);
  const section = ok(
    await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
  ).results![0].nodeId as string;
  const heading = ok(
    await s.apply(
      { operations: [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'heading', text: 'Pro plan' }] },
      { label: 'Fill' }
    )
  ).results![0].nodeId as string;
  const childId = ok(
    await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: heading, name: 'Plan title' }] }, { label: 'Create' })
  ).results![0].definitionId as string;
  const rootId = ok(
    await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Pricing card' }] }, { label: 'Create' })
  ).results![0].definitionId as string;
  return { s, rootId, childId };
}

/** What saving a component writes, as the controller makes it. */
async function saveInput(s: Session, defId: string) {
  const { text, pkg } = await buildComponentPackage(s.dir, s.state, defId, 'SiteOrigin Builder test');
  return {
    text,
    name: s.state.components[defId].name,
    role: 'section' as const,
    definitions: packagedDefinitions(pkg.definitions),
    from: 'Source',
    origin: { projectId: s.state.manifest.projectId, definitionId: defId }
  };
}

/** A stand-in for a thumbnail: what is checked of one is that it is a PNG. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a thumbnail')]);

/** Everything one import-and-place must leave as it was when it is refused, or put back when it is undone. */
const documents = (s: Session) =>
  structuredClone({ components: s.state.components, tokens: s.state.tokens, assets: s.state.assets, pages: s.state.pages });

describe('the personal library on disk', () => {
  it('saves, lists by name without reading packages, replaces a component saved again, and removes', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId, childId } = await pricingCard();
    const first = await store.saveToLibrary(root, await saveInput(s, rootId));
    expect(first.replaced).toBe(false);
    const title = await store.saveToLibrary(root, { ...(await saveInput(s, childId)), role: 'element' });
    expect((await store.listSaved(root)).map((c) => [c.name, c.role])).toEqual([
      ['Plan title', 'element'],
      ['Pricing card', 'section']
    ]);
    // Renamed and saved again, it replaces its earlier copy rather than adding another.
    ok(await s.apply({ operations: [{ type: 'component.rename', definitionId: rootId, name: 'Pro card' }] }, { label: 'Rename' }));
    const again = await store.saveToLibrary(root, await saveInput(s, rootId));
    expect(again).toMatchObject({ replaced: true, card: { id: first.card.id, name: 'Pro card' } });
    expect((await store.listSaved(root)).map((c) => c.name)).toEqual(['Plan title', 'Pro card']);
    // The package is the file Export writes, read back through the package checks.
    expect(again.card.digest).not.toBe(first.card.digest);
    expect((await readComponentPackage(store.savedPackagePath(root, again.card))).definitions.find((d) => d.id === rootId)?.name).toBe(
      'Pro card'
    );
    // Listing reads cards alone, never a package (which may hold megabytes of images).
    const opened: string[] = [];
    const open = vi
      .spyOn(fsp, 'open')
      .mockImplementation(((...args: Parameters<typeof fsp.open>) => (opened.push(String(args[0])), openFile(...args))) as typeof fsp.open);
    const read = vi
      .spyOn(fsp, 'readFile')
      .mockImplementation(
        ((...args: Parameters<typeof fsp.readFile>) => (opened.push(String(args[0])), readFile(...args))) as typeof fsp.readFile
      );
    writeFileSync(store.savedPackagePath(root, title.card), 'not a package');
    expect((await store.listSaved(root)).map((c) => c.name)).toEqual(['Plan title', 'Pro card']);
    open.mockRestore();
    read.mockRestore();
    expect(opened.filter((f) => f.endsWith('.socomponent.json'))).toEqual([]);
    expect(opened.filter((f) => f.endsWith('.card.json'))).toHaveLength(2);
    // A copy saved since the list was shown is never the one removed.
    expect(await store.removeSaved(root, again.card.id, first.card.digest)).toBe('changed');
    expect(await store.removeSaved(root, title.card.id, title.card.digest)).toBe('removed');
    expect(await store.removeSaved(root, title.card.id)).toBe('gone');
    expect((await store.listSaved(root)).map((c) => c.name)).toEqual(['Pro card']);
    // Only the copy its card names is kept.
    expect(readdirSync(root).sort()).toEqual(
      [`${again.card.id}.${again.card.digest}.socomponent.json`, `${again.card.id}.card.json`].sort()
    );
    await s.close();
  });

  it('leaves out damaged cards, cards whose package has gone, and files that are not saved components', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    expect(await store.listSaved(root)).toEqual([]);
    const { s, rootId, childId } = await pricingCard();
    const kept = await store.saveToLibrary(root, await saveInput(s, rootId));
    const orphan = await store.saveToLibrary(root, await saveInput(s, childId));
    rmSync(store.savedPackagePath(root, orphan.card));
    writeFileSync(join(root, 'sc_damaged00000000.card.json'), '{ not json');
    writeFileSync(join(root, 'sc_damaged00000000.socomponent.json'), '{}');
    const card = JSON.parse(readFileSync(join(root, `${kept.card.id}.card.json`), 'utf8'));
    // A card copied under another ID, with a package of that ID beside it: it still names the component it was saved for.
    writeFileSync(join(root, 'sc_otherid000000000.card.json'), JSON.stringify(card));
    writeFileSync(join(root, `sc_otherid000000000.${card.digest}.socomponent.json`), '{}');
    writeFileSync(join(root, 'notes.card.json'), JSON.stringify({ ...card, id: 'notes' }));
    mkdirSync(join(root, 'sc_folder000000000.card.json'));
    expect((await store.listSaved(root)).map((c) => c.id)).toEqual([kept.card.id]);
    expect(await store.findSaved(root, orphan.card.id)).toBeNull();
    expect(await store.findSaved(root, '../settings')).toBeNull();
    expect(() => store.packagePath(root, '../../settings', kept.card.digest)).toThrow();
    expect(() => store.packagePath(root, kept.card.id, '../x')).toThrow();
    await s.close();
  });

  it('keeps a component’s category and tags on its card, for the Components tab’s search (#3469)', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId, childId } = await pricingCard();
    const { card } = await store.saveToLibrary(root, { ...(await saveInput(s, rootId)), category: 'commerce', tags: ['pricing', 'plans'] });
    expect(card).toMatchObject({ category: 'commerce', tags: ['pricing', 'plans'] });
    expect((await store.listSaved(root)).map((c) => [c.category, c.tags])).toEqual([['commerce', ['pricing', 'plans']]]);
    // Saved without them, the card has neither.
    const plain = (await store.saveToLibrary(join(tmp('so-lib-'), 'saved-components'), await saveInput(s, rootId))).card;
    expect('category' in plain || 'tags' in plain).toBe(false);
    // A hand-edited card with a category this app doesn't have, or tags that aren't words or are past the card's
    // bounds, is left out, and the healthy card beside it stays listed.
    const healthy = (await store.saveToLibrary(root, { ...(await saveInput(s, childId)), role: 'element' })).card;
    const path = join(root, `${card.id}.card.json`);
    const text = readFileSync(path, 'utf8');
    for (const bad of [
      { category: 'nonsense' },
      { tags: [1, 2] },
      { tags: 'pricing' },
      { tags: Array.from({ length: 41 }, (_, i) => `t${i}`) },
      { tags: ['x'.repeat(101)] }
    ]) {
      writeFileSync(path, JSON.stringify({ ...JSON.parse(text), ...bad }));
      expect(
        (await store.listSaved(root)).map((c) => c.id),
        JSON.stringify(bad).slice(0, 60)
      ).toEqual([healthy.id]);
    }
    writeFileSync(path, text);
    expect((await store.listSaved(root)).length).toBe(2);
    // A definition brought in from a package may carry anything: what a card can't hold is left off, and the save stands.
    const odd = await store.saveToLibrary(join(tmp('so-lib-'), 'saved-components'), {
      ...(await saveInput(s, rootId)),
      category: 'nonsense' as never,
      tags: ['ok', 3, '', 'x'.repeat(150)] as never
    });
    expect(odd.card.category).toBeUndefined();
    expect(odd.card.tags).toEqual(['ok', 'x'.repeat(100)]);
    await s.close();
  });

  it('keeps the saved copy whole when a save stops part way, or is refused', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId } = await pricingCard();
    const first = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    // A newer package written but its card never: the card still names the copy it describes.
    const stray = join(root, `${first.id}.${'f'.repeat(24)}.socomponent.json`);
    writeFileSync(stray, 'a newer copy, cut short');
    expect((await store.listSaved(root)).map((c) => [c.name, c.digest])).toEqual([['Pricing card', first.digest]]);
    expect((await store.findSaved(root, first.id))?.digest).toBe(first.digest);
    expect((await readComponentPackage(store.savedPackagePath(root, first))).rootId).toBe(rootId);
    // A card this app couldn't read back is refused before anything is replaced.
    const input = await saveInput(s, rootId);
    const many = Array.from({ length: 61 }, (_, i) => ({ ...input.definitions[0], id: `d${i}` }));
    await expect(store.saveToLibrary(root, { ...input, name: 'Too big', definitions: many })).rejects.toThrow(/more components/);
    expect((await store.listSaved(root)).map((c) => [c.name, c.digest])).toEqual([['Pricing card', first.digest]]);
    // The next save sweeps what no card names, and a copy it can't tidy away doesn't fail the save.
    const stuck = join(root, `${first.id}.${'e'.repeat(24)}.socomponent.json`);
    mkdirSync(join(stuck, 'inside'), { recursive: true });
    const rmFile = fsp.rm.bind(fsp);
    const rm = vi
      .spyOn(fsp, 'rm')
      .mockImplementation(((path: Parameters<typeof fsp.rm>[0], o?: Parameters<typeof fsp.rm>[1]) =>
        String(path) === stuck ? Promise.reject(new Error('EBUSY')) : rmFile(path, o)) as typeof fsp.rm);
    const next = (await store.saveToLibrary(root, { ...input, name: 'Pricing card 2' })).card;
    rm.mockRestore();
    expect((await store.listSaved(root)).map((c) => [c.name, c.digest])).toEqual([['Pricing card 2', next.digest]]);
    rmSync(stuck, { recursive: true });
    expect(await store.removeSaved(root, next.id, next.digest)).toBe('removed');
    expect(readdirSync(root)).toEqual([]);
    // A card that is there but can't be read keeps every copy, whatever a stale menu asks.
    const again = (await store.saveToLibrary(root, input)).card;
    writeFileSync(join(root, `${again.id}.card.json`), '{ cut short');
    expect(await store.removeSaved(root, again.id, first.digest)).toBe('changed');
    expect(readdirSync(root)).toContain(`${again.id}.${again.digest}.socomponent.json`);
    await s.close();
  });

  it('renames in the library: a new package generation under the new name, its picture kept, a stale menu refused (#2205)', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId, childId } = await pricingCard();
    const first = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    expect(first.thumb).toMatch(/^[a-f0-9]{16}$/);
    expect(await store.keepSavedThumb(root, first.id, first.thumb!, PNG)).toBe(true);
    const before = JSON.parse(readFileSync(store.savedPackagePath(root, first), 'utf8').replace('"Pricing card"', '"Gold tier"'));
    const r = await store.renameSaved(root, first.id, first.digest, '  Gold tier  ');
    expect(r).toMatchObject({ result: 'renamed', card: { id: first.id, name: 'Gold tier', thumb: first.thumb, renamed: true } });
    const renamed = (r as { card: typeof first }).card;
    expect(renamed.digest).not.toBe(first.digest);
    // Only the component's name changed: inserting or exporting it names it so, and what it holds is the same.
    const after = await readComponentPackage(store.savedPackagePath(root, renamed));
    expect(after.definitions.find((d) => d.id === rootId)?.name).toBe('Gold tier');
    expect(after.definitions.find((d) => d.id === childId)?.name).toBe('Plan title');
    expect(JSON.parse(readFileSync(store.savedPackagePath(root, renamed), 'utf8'))).toEqual(before);
    expect(renamed.definitions.find((d) => d.id === rootId)?.name).toBe('Gold tier');
    // The old generation is swept; the picture stays with the card.
    expect(readdirSync(root).sort()).toEqual(
      [`${first.id}.${renamed.digest}.socomponent.json`, `${first.id}.card.json`, `${first.id}.${first.thumb}.png`].sort()
    );
    expect(await store.readSavedThumb(root, first.id, first.thumb!)).toEqual(PNG);
    // A menu opened before the rename acts on nothing; nor on a component no longer there, nor with a name that can't be one.
    expect(await store.renameSaved(root, first.id, first.digest, 'Silver tier')).toEqual({ result: 'changed' });
    expect(await store.renameSaved(root, 'sc_missing00000000', first.digest, 'Silver tier')).toEqual({ result: 'gone' });
    await expect(store.renameSaved(root, first.id, renamed.digest, '   ')).rejects.toThrow(/Enter a component name/);
    await expect(store.renameSaved(root, first.id, renamed.digest, 'x'.repeat(61))).rejects.toThrow(/up to 60/);
    expect((await store.listSaved(root)).map((c) => [c.name, c.digest])).toEqual([['Gold tier', renamed.digest]]);
    // Saved again from its project, it keeps the name given in the library, in its package too.
    const again = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    expect(again).toMatchObject({ name: 'Gold tier', renamed: true });
    expect((await readComponentPackage(store.savedPackagePath(root, again))).definitions.find((d) => d.id === rootId)?.name).toBe(
      'Gold tier'
    );
    await s.close();
  });

  it('keeps a picture only for the copy it was taken of: never after a newer save or a removal (#2205)', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId } = await pricingCard();
    const first = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    // Saved again before the first picture landed: that picture is of the copy replaced, and writes nothing.
    const second = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    expect(second.thumb).not.toBe(first.thumb);
    expect(await store.keepSavedThumb(root, first.id, first.thumb!, PNG)).toBe(false);
    expect(await store.readSavedThumb(root, first.id, first.thumb!)).toBeNull();
    // Only a PNG of a sensible size is kept.
    expect(await store.keepSavedThumb(root, second.id, second.thumb!, Buffer.from('not a picture at all'))).toBe(false);
    expect(await store.keepSavedThumb(root, second.id, second.thumb!, PNG)).toBe(true);
    expect(await store.hasSavedThumb(root, second)).toBe(true);
    expect(await store.readSavedThumb(root, second.id, '0'.repeat(16))).toBeNull();
    expect(await store.readSavedThumb(root, second.id, '../x')).toBeNull();
    // A new save leaves the earlier picture behind, swept with its package.
    const third = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    expect(readdirSync(root).filter((f) => f.endsWith('.png'))).toEqual([]);
    expect(await store.hasSavedThumb(root, third)).toBe(false);
    expect(await store.keepSavedThumb(root, third.id, third.thumb!, PNG)).toBe(true);
    // Removed, its picture goes with it, and one that lands after writes nothing.
    expect(await store.removeSaved(root, third.id, third.digest)).toBe('removed');
    expect(await store.keepSavedThumb(root, third.id, third.thumb!, PNG)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
    await s.close();
  });

  it('updates only the copy the menu listed: never one removed or saved again since (#2205)', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId } = await pricingCard();
    const input = await saveInput(s, rootId);
    // Nothing to update: the component was never saved, or was removed.
    await expect(store.saveToLibrary(root, { ...input, replaces: 'a'.repeat(24) })).rejects.toThrow(store.SaveStale);
    expect(existsSync(root)).toBe(false);
    const first = (await store.saveToLibrary(root, input)).card;
    ok(await s.apply({ operations: [{ type: 'component.rename', definitionId: rootId, name: 'Pricing card v2' }] }, { label: 'Rename' }));
    const updated = await store.saveToLibrary(root, { ...(await saveInput(s, rootId)), replaces: first.digest });
    expect(updated).toMatchObject({ replaced: true, card: { id: first.id, name: 'Pricing card v2' } });
    await expect(store.saveToLibrary(root, { ...input, replaces: first.digest })).rejects.toThrow(store.SaveStale);
    expect((await store.listSaved(root)).map((c) => c.name)).toEqual(['Pricing card v2']);
    expect(await store.removeSaved(root, first.id, updated.card.digest)).toBe('removed');
    await expect(store.saveToLibrary(root, { ...input, replaces: updated.card.digest })).rejects.toThrow(store.SaveStale);
    expect(readdirSync(root)).toEqual([]);
    await s.close();
  });

  it('accepts only a plain place to insert at', () => {
    const place: SavedInsertPlace = { owner: { kind: 'page', id: 'p_home' }, parentId: 'n_abc', slot: 'content', index: 2 };
    expect(store.readInsertPlace(place)).toEqual(place);
    expect(store.readInsertPlace({ owner: { kind: 'page', id: 'p_home' }, parentId: null })).toEqual({
      owner: { kind: 'page', id: 'p_home' },
      parentId: null
    });
    // Any page a project can hold, as an ordinary insert takes it.
    expect(store.readInsertPlace({ owner: { kind: 'page', id: '-landing' }, parentId: null })).toEqual({
      owner: { kind: 'page', id: '-landing' },
      parentId: null
    });
    expect(store.readInsertPlace({ owner: { kind: 'component', id: 'code.card-abcde' }, parentId: 'n_root' })).toMatchObject({
      owner: { kind: 'component', id: 'code.card-abcde' }
    });
    // Never the shared header or footer, a reserved name, or anything that isn't a place.
    for (const bad of [
      null,
      {},
      { owner: { kind: 'shell', id: 'header' }, parentId: null },
      { owner: { kind: 'disk', id: 'x' }, parentId: null },
      { owner: { kind: 'page', id: '__proto__' }, parentId: null },
      { ...place, index: -1 },
      { ...place, index: 1.5 },
      { ...place, slot: 4 },
      { ...place, parentId: undefined }
    ])
      expect(store.readInsertPlace(bad)).toBeNull();
  });
});

describe('whether a saved component brings code', () => {
  it('depends on the project: a theme component the theme there has unchanged is no code of the project’s own', async () => {
    const s = await ProjectSession.create(tmp('so-lib-src-'), blank('Source'));
    const owner = home(s);
    const section = ok(
      await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
    ).results![0].nodeId as string;
    ok(
      await s.apply(
        { operations: [{ type: 'node.insert', owner, parentId: section, slot: 'content', componentId: 'media.video' }] },
        { label: 'Video' }
      )
    );
    const withVideo = ok(
      await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Video band' }] }, { label: 'Create' })
    ).results![0].definitionId as string;
    const badge = ok(
      await s.apply(
        { operations: [{ type: 'component.createCode', name: 'Badge', source: '<span class="badge">New</span>\n' }] },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0].definitionId as string;
    const video = packagedDefinitions((await buildComponentPackage(s.dir, s.state, withVideo)).pkg.definitions);
    expect(video.some((d) => d.kind === 'code' && d.owner === 'theme')).toBe(true);
    // The same theme has that video, and the Section around it (both code components): nothing of the project's own.
    // A theme without them gets each as code.
    expect(codeBrought(blank('Same theme'), video)).toEqual([]);
    expect(
      codeBrought(blank('Other theme', 'foundation-alt'), video)
        .map((d) => [d.kind, d.id])
        .sort()
    ).toEqual([
      ['code', 'foundation.layout.section'],
      ['code', 'foundation.media.video']
    ]);
    // Code of the project's own is code wherever it goes.
    const own = packagedDefinitions((await buildComponentPackage(s.dir, s.state, badge)).pkg.definitions);
    expect(codeBrought(blank('Same theme'), own).map((d) => d.name)).toEqual(['Badge']);
    await s.close();
  });

  it('lists a component that its design places and its dependencies name only once', async () => {
    const { s, rootId, childId } = await pricingCard();
    const defs = (await buildComponentPackage(s.dir, s.state, rootId)).pkg.definitions.map((d) =>
      d.id === rootId ? { ...d, dependencies: [childId] } : d
    );
    expect(
      packagedDefinitions(defs)
        .find((d) => d.id === rootId)
        ?.needs.filter((n) => n === childId)
    ).toEqual([childId]);
    await s.close();
  });
});

describe('importing and placing in one change', () => {
  /** Import a saved package into `dest`, placed at `place` as `role`, as the controller does. */
  async function insertInto(dest: Session, path: string, place: SavedInsertPlace, role: 'section' | 'element', revision?: number) {
    const pkg = await readComponentPackage(path);
    const prepared = await preparePackageImport(dest.dir, dest.state, pkg, { codeAllowed: false });
    prepared.input.place = { ...place, role, nodeId: 'n_placed01' };
    return dest.apply(
      {
        operations: [...prepared.assets, { type: 'component.import', importId: prepared.input.id }],
        ...(revision === undefined ? {} : { expectedRevision: revision })
      },
      { label: 'Insert', source: 'user', codeAllowed: false, componentImport: prepared.input }
    );
  }

  it('places a section among the page’s sections and an element in a new section of its own, each undone in one step', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId, childId } = await pricingCard();
    const card = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    const title = (await store.saveToLibrary(root, { ...(await saveInput(s, childId)), role: 'element' })).card;
    await s.close();

    const dest = await ProjectSession.create(tmp('so-lib-dest-'), blank('Destination'));
    const owner = home(dest);
    const before = documents(dest);
    const entries = dest.historyInfo().entries.length;
    const r = ok(await insertInto(dest, store.savedPackagePath(root, card), { owner, parentId: null }, 'section', dest.revision));
    const last = r.results!.at(-1)!;
    expect(last.nodeId).toBe('n_placed01');
    const placed = dest.state.pages[owner.id].nodes.n_placed01;
    expect(placed).toMatchObject({ kind: 'instance', definitionId: last.definitionId });
    expect(dest.state.pages[owner.id].rootIds).toContain('n_placed01');
    expect(dest.state.components[last.definitionId as string]).toMatchObject({ owner: 'project', name: 'Pricing card' });
    expect(dest.historyInfo().entries.length).toBe(entries + 1);
    ok(await dest.undo());
    expect(documents(dest)).toEqual(before);

    // An element dropped straight onto the page goes in a section of its own, as Insert's tiles put one.
    const el = ok(await insertInto(dest, store.savedPackagePath(root, title), { owner, parentId: null }, 'element'));
    const tree = dest.state.pages[owner.id];
    const wrapper = tree.nodes[tree.rootIds.at(-1)!];
    expect(wrapper).toMatchObject({ kind: 'instance', definitionId: 'foundation.layout.section' });
    expect((wrapper as { slots: Record<string, string[]> }).slots.content).toEqual(['n_placed01']);
    expect(tree.nodes.n_placed01).toMatchObject({ kind: 'instance', definitionId: el.results!.at(-1)!.definitionId });
    ok(await dest.undo());
    expect(documents(dest)).toEqual(before);
    await dest.close();
  });

  it('is reported as inserted from the library where it went, linked to the placement, and an import as imported (#1970)', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId } = await pricingCard();
    const card = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    await s.close();
    const dest = await ProjectSession.create(tmp('so-lib-dest-'), blank('Destination'));
    const owner = home(dest);
    const before = dest.state;
    const pkg = await readComponentPackage(store.savedPackagePath(root, card));
    const prepared = await preparePackageImport(dest.dir, dest.state, pkg, { codeAllowed: false });
    prepared.input.place = { owner, parentId: null, role: 'section', nodeId: 'n_placed01' };
    const ops = [...prepared.assets, { type: 'component.import' as const, importId: prepared.input.id }];
    const r = ok(
      await dest.apply({ operations: ops }, { label: 'Insert', source: 'user', codeAllowed: false, componentImport: prepared.input })
    );
    const title = dest.state.pages[owner.id].title;
    expect(describeOps(ops, before, dest.state, r.results!)).toEqual([
      expect.objectContaining({
        label: `Inserted the “Pricing card” component from your library on ${title}`,
        owner,
        pageId: owner.id,
        nodeId: 'n_placed01'
      })
    ]);
    // Without a placement, it was imported, opened in its design.
    const { nodeId: _placed, ...unplaced } = r.results!.at(-1) as Record<string, unknown>;
    expect(describeOps(ops, before, dest.state, [...r.results!.slice(0, -1), unplaced]).map((c) => c.label)).toEqual([
      'Imported the “Pricing card” component'
    ]);
    await dest.close();
  });

  it('lands nothing when the place is gone or the project moved on', async () => {
    const root = join(tmp('so-lib-'), 'saved-components');
    const { s, rootId } = await pricingCard();
    const card = (await store.saveToLibrary(root, await saveInput(s, rootId))).card;
    await s.close();
    const dest = await ProjectSession.create(tmp('so-lib-dest-'), blank('Destination'));
    const before = documents(dest);
    const revision = dest.revision;
    const gone = await insertInto(dest, store.savedPackagePath(root, card), { owner: home(dest), parentId: 'n_missing' }, 'element');
    expect(gone.ok).toBe(false);
    const stale = await insertInto(
      dest,
      store.savedPackagePath(root, card),
      { owner: home(dest), parentId: null },
      'section',
      revision - 1
    );
    expect(stale.error?.code).toBe('STALE_REVISION');
    expect(documents(dest)).toEqual(before);
    expect(dest.revision).toBe(revision);
    await dest.close();
  });
});

describe('the library through the app (#372)', () => {
  /** A project folder made from `state`, closed, ready for the Controller to open. */
  async function projectFolder(state: ReturnType<typeof blank>): Promise<string> {
    const dir = tmp('so-lib-project-');
    await (await ProjectSession.create(dir, state)).close();
    return dir;
  }

  async function opened(dir: string) {
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    return c;
  }

  it('saves a component’s category and tags from its project, and lists them for the Components tab (#3469)', async () => {
    env.userData = tmp('so-lib-userdata-');
    const start = blank('Shop A');
    const owner = { kind: 'page' as const, id: start.site.homePageId };
    const placed = applyOperations(start, [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
    const made = applyOperations(placed.state, [
      { type: 'component.createFromNode', owner, nodeId: placed.results[0].nodeId as string, name: 'Price tag' }
    ]);
    const id = made.results[0].definitionId as string;
    const state = structuredClone(made.state);
    state.components[id] = { ...state.components[id], category: 'commerce', tags: ['pricing', 'plans'] };
    const a = await opened(await projectFolder(state));
    expect((await a.saveComponentToLibrary(id, a.openingKey!)).ok).toBe(true);
    const listed = (await a.savedComponents(a.openingKey!)).find((c) => c.name === 'Price tag')!;
    expect(listed).toMatchObject({ category: 'commerce', tags: ['pricing', 'plans'] });
  });

  it('neither exports nor saves code another project could not take, keeping the copy saved before (#1417, #2233)', async () => {
    env.userData = tmp('so-lib-userdata-');
    await updateSettings({ developerMode: true });
    const properties = { heading: { type: 'string', label: 'Heading', default: 'Hello' } };
    const made = applyOperations(blank('Studio A'), [
      {
        type: 'component.createCode',
        name: 'Shore window',
        source: `<script>\n  let { heading = 'Hello' } = $props();\n</script>\n\n<h3>{heading}</h3>\n`,
        properties
      }
    ]);
    const id = made.results[0].definitionId as string;
    const a = await opened(await projectFolder(made.state));
    const first = await a.saveComponentToLibrary(id, a.openingKey!);
    expect(first).toMatchObject({ ok: true, name: 'Shore window' });
    const library = join(env.userData, 'saved-components');
    const files = () =>
      readdirSync(library, { recursive: true })
        .map(String)
        .sort()
        .map((f) => [f, readFileSync(join(library, f), 'utf8')]);
    const before = await store.listSaved(library);
    const kept = files();
    // A helper that imports a code component by the name it has here, which it takes a new one of wherever it lands.
    const dir = a.session!.dir;
    const target = a.session!.state.components[id].sourcePath!.split('/').pop()!;
    writeFileSync(
      join(dir, 'src', 'lib', 'shore.ts'),
      `export { default as Shore } from '#lib/siteorigin/custom/${target}';\nexport const tagline = 'Shore';\n`
    );
    ok(
      await a.session!.apply(
        {
          operations: [
            {
              type: 'component.updateSource',
              definitionId: id,
              source: `<script>\n  import { tagline } from '#lib/shore';\n  let { heading = 'Hello' } = $props();\n</script>\n\n<h3>{heading} {tagline}</h3>\n`
            }
          ]
        },
        { label: 'Edit', codeAllowed: true }
      )
    );
    const resaved = await a.saveComponentToLibrary(id, a.openingKey!);
    expect(resaved.ok).toBe(false);
    expect(resaved.message).toMatch(
      /^“Shore window” was not saved to your library: src\/lib\/shore\.ts imports the code component .*which takes a new name wherever the package lands/
    );
    expect(await store.listSaved(library)).toEqual(before);
    expect(files()).toEqual(kept);
    const file = join(tmp('so-lib-export-'), 'shore.socomponent.json');
    const exported = await a.exportComponent(id, file);
    expect(exported.ok).toBe(false);
    expect(exported.message).toMatch(/^“Shore window” was not exported: src\/lib\/shore\.ts imports the code component/);
    expect(readdirSync(join(file, '..'))).toEqual([]);

    // A package the editor imports takes its helper files away again when it does not land, and keeps them when it does.
    const tide = join(dir, 'src', 'lib', 'tide.ts');
    const handMade = (source: string, helper = "export const tide = 'High';\n") => {
      const def = {
        schemaVersion: SCHEMA_VERSION,
        id: 'code.tide-abcde',
        componentId: 'project.tide',
        contractVersion: 1,
        kind: 'code',
        owner: 'project',
        name: 'Tide',
        description: 'A tide.',
        category: 'custom',
        tags: [],
        properties: {},
        parts: { root: { nodeId: 'root', label: 'Root' } },
        source,
        sourcePath: 'src/lib/siteorigin/custom/Tide-abcde.svelte',
        license: 'Project'
      };
      const path = join(tmp('so-lib-hand-'), 'tide.socomponent.json');
      writeFileSync(
        path,
        JSON.stringify({
          format: 'siteorigin.component',
          version: 1,
          projectId: 'tide-studio',
          rootId: def.id,
          definitions: [def],
          tokens: [],
          images: [],
          files: [{ path: 'src/lib/tide.ts', text: helper }]
        })
      );
      return path;
    };
    const broken = await a.importComponent(
      handMade(`<script>\n  import { tide } from '#lib/tide';\n  let x = ;\n</script>\n\n<h3>{tide}</h3>\n`)
    );
    expect(broken).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^“Tide” was not imported: The code for "Tide" has problems/)
    });
    expect(existsSync(tide)).toBe(false);
    const good = `<script>\n  import { tide } from '#lib/tide';\n</script>\n\n<h3>{tide}</h3>\n`;
    const tideId = ok(await a.importComponent(handMade(good))).definitionId!;
    expect(readFileSync(tide, 'utf8')).toBe("export const tide = 'High';\n");

    // The same package again is the Tide here (#3468), its helper checked as an import checks one: a helper gone from
    // the project comes back, and one that says other code here is no part of what the project has.
    const count = () => Object.keys(a.session!.state.components).length;
    const n = count();
    expect(await a.importComponent(handMade(good))).toMatchObject({ ok: true, reused: true, definitionId: tideId });
    rmSync(tide);
    expect(await a.importComponent(handMade(good))).toMatchObject({ ok: true, reused: true, definitionId: tideId });
    expect(readFileSync(tide, 'utf8')).toBe("export const tide = 'High';\n");
    expect(await a.importComponent(handMade(good, "export const tide = 'Low';\n"))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/src\/lib\/tide\.ts is already in this project, with other code/)
    });
    expect(readFileSync(tide, 'utf8')).toBe("export const tide = 'High';\n");
    expect(count()).toBe(n);
    await a.close();
  });

  it('asks whether a package updates the component it matches, and does as the author chooses (#2204)', async () => {
    env.userData = tmp('so-lib-userdata-');
    const card = (title: string) =>
      ({
        type: 'component.upsert',
        name: 'Suite card',
        insertAs: 'element',
        properties: { title: { type: 'string', label: 'Title', default: title } },
        nodes: [
          { kind: 'element', id: 'root', children: ['t'] },
          { kind: 'text', id: 't', tag: 'h3', text: { $prop: 'title' } }
        ]
      }) as never;
    const made = applyOperations(blank('Studio'), [card('Suite')]);
    const sourceId = made.results[0].definitionId as string;
    const a = await opened(await projectFolder(made.state));
    const file = join(tmp('so-lib-export-'), 'suite.socomponent.json');
    ok(await a.exportComponent(sourceId, file));
    await a.close();

    const b = await opened(await projectFolder(blank('Client')));
    env.open = file;
    try {
      // Nothing to update yet: nothing is asked.
      env.asked = [];
      const first = await b.importComponent();
      expect(first).toMatchObject({ ok: true, name: 'Suite card' });
      expect(env.asked).toEqual([]);
      const id = first.definitionId!;
      const s = b.session!;
      const section = ok(
        await s.apply(
          { operations: [{ type: 'node.insert', owner: home(s), parentId: null, componentId: 'layout.section' }] },
          { label: 'Insert' }
        )
      ).results![0].nodeId as string;
      const placed = ok(
        await s.apply(
          { operations: [{ type: 'node.insert', owner: home(s), parentId: section, slot: 'content', definitionId: id }] },
          { label: 'Place' }
        )
      ).results![0].nodeId as string;
      const count = () => Object.keys(b.session!.state.components).length;
      const n = count();
      const revision = s.revision;

      // The same file again: the component here is it, so nothing is asked, added or recorded (#3468).
      const entries = s.historyInfo();
      expect(await b.importComponent()).toMatchObject({ ok: true, reused: true, definitionId: id, name: 'Suite card' });
      expect(env.asked).toEqual([]);
      expect(s.revision).toBe(revision);
      expect(s.historyInfo()).toEqual(entries);
      // Changed here since, the author is asked. Canceled: nothing changes.
      const describe = async (defId: string, name: string, description: string) =>
        ok(await s.apply({ operations: [{ type: 'component.rename', definitionId: defId, name, description }] }, { label: 'Describe' }));
      await describe(id, 'Suite card', 'Ours now.');
      const changed = s.revision;
      env.answers = [0];
      expect(await b.importComponent()).toEqual({ ok: false });
      expect(env.asked).toEqual(['Update “Suite card”?']);
      expect(s.revision).toBe(changed);

      // Updated: the same component, with the placement it had, and the toast says so.
      env.answers = [2];
      const updated = await b.importComponent();
      expect(updated).toMatchObject({ ok: true, updated: true, definitionId: id, name: 'Suite card' });
      expect(count()).toBe(n);
      expect((s.state.pages[home(s).id].nodes[placed] as { definitionId: string }).definitionId).toBe(id);

      // A separate copy: a new component beside it, under a name of its own.
      await describe(id, 'Suite card', 'Ours again.');
      env.answers = [1];
      const copy = await b.importComponent();
      expect(copy).toMatchObject({ ok: true, name: 'Suite card 2' });
      expect(copy.updated).toBeUndefined();
      expect(copy.definitionId).not.toBe(id);
      expect(count()).toBe(n + 1);

      // A test's own path asks nothing: the same file again is the copy it landed as; with that changed too, the file
      // lands as another copy, and updates only when told to.
      env.asked = [];
      expect(await b.importComponent(file)).toMatchObject({ ok: true, reused: true, definitionId: copy.definitionId });
      await describe(copy.definitionId!, 'Suite card 2', 'Ours as well.');
      const third = await b.importComponent(file);
      expect(third).toMatchObject({ ok: true, name: 'Suite card 3' });
      expect(third.updated).toBeUndefined();
      expect(count()).toBe(n + 2);
      await describe(third.definitionId!, 'Suite card 3', 'Ours, all of them.');
      expect(await b.importComponent(file, true)).toMatchObject({ ok: true, updated: true, definitionId: id });
      expect(env.asked).toEqual([]);
    } finally {
      env.open = '';
      env.answers = [];
    }
    await b.close();
  });

  it('names a project font the component uses at export, and again on import where the project lacks it (#1418)', async () => {
    env.userData = tmp('so-lib-userdata-');
    await updateSettings({ developerMode: true });
    const shoreline = (id: string) => ({
      type: 'asset.add' as const,
      asset: {
        id,
        name: 'Shoreline Display',
        file: `static/assets/shoreline-${id.replace(/_/g, '-')}-1a2b3c4d.woff2`,
        mime: 'font/woff2',
        bytes: 1000,
        hash: `hash-${id}`,
        kind: 'font' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
        font: { family: 'Shoreline Display', weight: '400', style: 'normal' as const }
      }
    });
    const source = `<h3 class="title">Shore window</h3>\n\n<style>\n  .title { font-family: 'Shoreline Display', Menlo, monospace; }\n</style>\n`;
    const made = applyOperations(blank('Studio A'), [shoreline('a_font'), { type: 'component.createCode', name: 'Shore title', source }]);
    const id = made.results[1].definitionId as string;
    const a = await opened(await projectFolder(made.state));
    const file = join(tmp('so-lib-export-'), 'shore.socomponent.json');
    const exported = await a.exportComponent(id, file);
    expect(exported).toMatchObject({
      ok: true,
      notes: [
        'The font “Shoreline Display” stays with this project. Send the font file too, to add in Assets → Fonts wherever it is imported.'
      ]
    });
    expect(JSON.parse(readFileSync(file, 'utf8')).fonts).toEqual(['Shoreline Display']);
    expect((await a.saveComponentToLibrary(id, a.openingKey!)).notes).toEqual(exported.notes);
    await a.close();

    // A project without the font is told, by name, how to bring it back: imported or inserted from the library.
    const missing =
      '“Shore title” was made with the font “Shoreline Display”, which this project doesn’t have. Add the font file in Assets → Fonts to use it here.';
    const b = await opened(await projectFolder(blank('Studio B')));
    expect(await b.importComponent(file)).toMatchObject({ ok: true, name: 'Shore title', notes: [missing] });
    const saved = (await b.savedComponents(b.openingKey!)).find((c) => c.name === 'Shore title')!;
    const s = b.session!;
    // Its code is asked about, and let in.
    env.answers = [1];
    expect(
      await b.insertSavedComponent(saved.id, saved.digest, { owner: home(s), parentId: null }, b.openingKey!, s.revision)
    ).toMatchObject({ ok: true, notes: [missing] });
    await b.close();

    // One that has it, in another case, is told nothing, while its file is there; with the file gone, it is told.
    const withFont = applyOperations(blank('Studio C'), [
      {
        ...shoreline('c_font'),
        asset: { ...shoreline('c_font').asset, font: { family: 'shoreline display', weight: '700', style: 'normal' as const } }
      }
    ]);
    const cDir = await projectFolder(withFont.state);
    const fontFile = join(cDir, withFont.state.assets.assets.c_font.file);
    mkdirSync(join(fontFile, '..'), { recursive: true });
    writeFileSync(fontFile, 'wOF2');
    const c = await opened(cDir);
    const landed = await c.importComponent(file);
    expect(landed.ok).toBe(true);
    expect(landed.notes).toBeUndefined();
    rmSync(fontFile);
    expect(await c.importComponent(file)).toMatchObject({ ok: true, notes: [missing] });
    await c.close();
  });

  it('saves in one project and inserts in another, asking before any code comes in, whatever was saved', async () => {
    env.userData = tmp('so-lib-userdata-');
    await updateSettings({ developerMode: true });
    // Project A: a managed card and a code badge.
    const a0 = blank('Studio A');
    const homeA = { kind: 'page' as const, id: a0.site.homePageId };
    const sec = applyOperations(a0, [{ type: 'node.insert', owner: homeA, parentId: null, componentId: 'layout.section' }]);
    const sectionId = sec.results[0].nodeId as string;
    const made = applyOperations(sec.state, [
      { type: 'component.createFromNode', owner: homeA, nodeId: sectionId, name: 'Feature band' },
      { type: 'component.createCode', name: 'Badge', source: '<span class="badge">New</span>\n' }
    ]);
    const [bandId, badgeId] = made.results.map((r) => r.definitionId as string);
    // A band holding the theme's video: code of the theme's, which a project on the same theme already has.
    const vsec = applyOperations(made.state, [{ type: 'node.insert', owner: homeA, parentId: null, componentId: 'layout.section' }]);
    const vid = applyOperations(vsec.state, [
      { type: 'node.insert', owner: homeA, parentId: vsec.results[0].nodeId as string, slot: 'content', componentId: 'media.video' }
    ]);
    const withVideo = applyOperations(vid.state, [
      { type: 'component.createFromNode', owner: homeA, nodeId: vsec.results[0].nodeId as string, name: 'Video band' }
    ]);
    const videoId = withVideo.results[0].definitionId as string;
    const a = await opened(await projectFolder(withVideo.state));
    const saved = await a.saveComponentToLibrary(bandId, a.openingKey!);
    expect(saved).toMatchObject({ ok: true, name: 'Feature band', replaced: false });
    expect(await a.saveComponentToLibrary(badgeId, a.openingKey!)).toMatchObject({ ok: true, name: 'Badge' });
    expect(await a.saveComponentToLibrary(videoId, a.openingKey!)).toMatchObject({ ok: true, name: 'Video band' });
    expect(await a.saveComponentToLibrary(bandId, 'another opening')).toMatchObject({ ok: false });
    await a.close();

    // Project B lists both, the badge marked as code.
    const b = await opened(await projectFolder(blank('Studio B')));
    const s = b.session!;
    const list = await b.savedComponents(b.openingKey!);
    // Whether each brings code is worked out for Studio B: the theme's video is no code of its own there.
    expect(list.map((c) => [c.name, c.code, c.role, c.from])).toEqual([
      ['Badge', true, 'section', 'Studio A'],
      ['Feature band', false, 'section', 'Studio A'],
      ['Video band', false, 'section', 'Studio A']
    ]);
    // Each keeps its own kind, wherever it is listed: the video band is a design, whatever code it would bring (#3460).
    expect(list.map((c) => [c.name, c.kind])).toEqual([
      ['Badge', 'code'],
      ['Feature band', 'managed'],
      ['Video band', 'managed']
    ]);
    const band = list.find((c) => c.name === 'Feature band')!;
    const badge = list.find((c) => c.name === 'Badge')!;
    expect(await b.savedComponents('another opening')).toEqual([]);

    // A managed one goes in at once, imported and placed as one change.
    const place: SavedInsertPlace = { owner: home(s), parentId: null };
    const entries = s.historyInfo().entries.length;
    const r = await b.insertSavedComponent(band.id, band.digest, place, b.openingKey!, s.revision);
    expect(r).toMatchObject({ ok: true, name: 'Feature band' });
    expect(s.state.pages[place.owner.id].nodes[r.nodeId!]).toMatchObject({ kind: 'instance', definitionId: r.definitionId });
    expect(s.historyInfo().entries.length).toBe(entries + 1);
    expect(env.asked).toEqual([]);
    // Inserted again, unchanged on either side, it places the definition the first insert landed (#3474).
    const defs = Object.keys(s.state.components).length;
    const twice = await b.insertSavedComponent(band.id, band.digest, place, b.openingKey!, s.revision);
    expect(twice).toMatchObject({ ok: true, name: 'Feature band', definitionId: r.definitionId });
    expect(twice.nodeId).not.toBe(r.nodeId);
    expect(s.state.pages[place.owner.id].nodes[twice.nodeId!]).toMatchObject({ kind: 'instance', definitionId: r.definitionId });
    expect(s.state.pages[place.owner.id].rootIds).toEqual(expect.arrayContaining([r.nodeId, twice.nodeId]));
    expect(Object.keys(s.state.components)).toHaveLength(defs);
    expect(Object.values(s.state.components).filter((d) => d.name === 'Feature band')).toHaveLength(1);
    expect(s.historyInfo().entries.length).toBe(entries + 2);
    // Changed here since, the saved one lands beside it under a name of its own, as an import does (#3468).
    const landed = s.state.components[r.definitionId!];
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'node.insert',
              owner: { kind: 'component', id: landed.id },
              parentId: landed.tree!.rootIds[0],
              slot: 'content',
              primitive: 'heading',
              text: 'Changed here'
            }
          ]
        },
        { label: 'Edit' }
      )
    );
    const third = await b.insertSavedComponent(band.id, band.digest, place, b.openingKey!, s.revision);
    expect(third).toMatchObject({ ok: true, name: 'Feature band 2' });
    expect(third.definitionId).toEqual(expect.any(String));
    expect(third.definitionId).not.toBe(r.definitionId);
    expect(s.state.components[third.definitionId!]).toMatchObject({ name: 'Feature band 2' });
    expect(s.state.pages[place.owner.id].nodes[third.nodeId!]).toMatchObject({ kind: 'instance', definitionId: third.definitionId });
    expect(Object.keys(s.state.components)).toHaveLength(defs + 1);
    expect(env.asked).toEqual([]);
    // Out of date: the project has moved on since the place was worked out.
    expect(await b.insertSavedComponent(band.id, band.digest, place, b.openingKey!, s.revision - 1)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/changed/)
    });
    // Nor a revision the project hasn't reached, even code it would ask about: refused before anything is asked.
    expect(await b.insertSavedComponent(badge.id, badge.digest, place, b.openingKey!, s.revision + 1)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/changed/)
    });
    expect(env.asked).toEqual([]);
    // A copy other than the one listed is never inserted: the list is out of date.
    expect(await b.insertSavedComponent(band.id, 'f'.repeat(24), place, b.openingKey!, s.revision)).toMatchObject({
      ok: false,
      gone: true
    });

    // Code asks first, every time; Cancel lands nothing.
    const before = s.revision;
    env.answers = [0];
    expect(await b.insertSavedComponent(badge.id, badge.digest, place, b.openingKey!, s.revision)).toEqual({ ok: false });
    expect(env.asked).toEqual(['“Badge” includes code']);
    expect(s.revision).toBe(before);
    // A card edited to say it has no code changes nothing: the package is what is checked.
    const root = join(env.userData, 'saved-components');
    const cardFile = join(root, `${badge.id}.card.json`);
    const card = JSON.parse(readFileSync(cardFile, 'utf8'));
    writeFileSync(
      cardFile,
      JSON.stringify({ ...card, definitions: card.definitions.map((d: { kind: string }) => ({ ...d, kind: 'managed' })) })
    );
    expect((await b.savedComponents(b.openingKey!)).find((c) => c.id === badge.id)?.code).toBe(false);
    env.answers = [1];
    const code = await b.insertSavedComponent(badge.id, badge.digest, place, b.openingKey!, s.revision);
    expect(code).toMatchObject({ ok: true, name: 'Badge' });
    expect(env.asked).toHaveLength(2);
    expect(s.state.components[code.definitionId!]).toMatchObject({ kind: 'code', owner: 'project' });

    // The same badge again is code this project has now (#3468): placed, with nothing asked, even without Developer mode.
    await updateSettings({ developerMode: false });
    const components = Object.keys(s.state.components).length;
    const again = await b.insertSavedComponent(badge.id, badge.digest, place, b.openingKey!, s.revision);
    expect(again).toMatchObject({ ok: true, definitionId: code.definitionId });
    expect(again.nodeId).not.toBe(code.nodeId);
    expect(s.state.pages[place.owner.id].nodes[again.nodeId!]).toMatchObject({ kind: 'instance', definitionId: code.definitionId });
    expect(Object.keys(s.state.components)).toHaveLength(components);
    expect(env.asked).toHaveLength(2);

    // Without Developer mode, code it doesn't have is refused before anything is asked.
    ok(await s.undo());
    ok(await s.undo());
    expect(Object.hasOwn(s.state.components, code.definitionId!)).toBe(false);
    expect(await b.insertSavedComponent(badge.id, badge.digest, place, b.openingKey!, s.revision)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Developer mode/)
    });
    expect(env.asked).toHaveLength(2);

    // Gone from the library: the list is out of date.
    expect(await b.removeSavedComponent(band.id, band.digest)).toBe('removed');
    expect(await b.insertSavedComponent(band.id, band.digest, place, b.openingKey!, s.revision)).toMatchObject({ ok: false, gone: true });
  });

  it('asks before the code an insert lands as a copy, where it goes inside a design that code renders (#3468)', async () => {
    env.userData = tmp('so-lib-userdata-');
    await updateSettings({ developerMode: true });
    const a0 = blank('Studio A');
    const homeA = { kind: 'page' as const, id: a0.site.homePageId };
    const sec = applyOperations(a0, [{ type: 'node.insert', owner: homeA, parentId: null, componentId: 'layout.section' }]);
    const banded = applyOperations(sec.state, [
      { type: 'component.createFromNode', owner: homeA, nodeId: sec.results[0].nodeId as string, name: 'Band' }
    ]);
    const spec = `#lib/${defFile(banded.state.components[banded.results[0].definitionId as string]).replace(/^src\/lib\//, '')}`;
    const made = applyOperations(banded.state, [
      { type: 'component.createCode', name: 'Framed', source: `<script>\n  import Band from '${spec}';\n</script>\n\n<Band />\n` }
    ]);
    const a = await opened(await projectFolder(made.state));
    expect(await a.saveComponentToLibrary(made.results[0].definitionId as string, a.openingKey!)).toMatchObject({
      ok: true,
      name: 'Framed'
    });
    await a.close();

    const b = await opened(await projectFolder(blank('Studio B')));
    const s = b.session!;
    const framed = (await b.savedComponents(b.openingKey!)).find((c) => c.name === 'Framed')!;
    env.asked = [];
    env.answers = [1];
    expect(
      await b.insertSavedComponent(framed.id, framed.digest, { owner: home(s), parentId: null }, b.openingKey!, s.revision)
    ).toMatchObject({ ok: true, name: 'Framed' });
    expect(env.asked).toEqual(['“Framed” includes code']);
    // Inside Band's design, Framed would render itself there: a copy of its code lands, and the author is asked first.
    const band = Object.values(s.state.components).find((d) => d.name === 'Band')!;
    env.answers = [1];
    const inside = await b.insertSavedComponent(
      framed.id,
      framed.digest,
      { owner: { kind: 'component', id: band.id }, parentId: band.tree!.rootIds[0], slot: 'content' },
      b.openingKey!,
      s.revision
    );
    expect(inside).toMatchObject({ ok: true, name: 'Framed 2' });
    expect(env.asked).toEqual(['“Framed” includes code', '“Framed” includes code']);
    await b.close();
  });

  it('saves a theme section set up as a component and inserts it in another project, all without Developer mode (#2148)', async () => {
    env.userData = tmp('so-lib-userdata-');
    await updateSettings({ developerMode: false });
    const a0 = blank('Studio A');
    const homeA = { kind: 'page' as const, id: a0.site.homePageId };
    const cta = applyOperations(a0, [{ type: 'node.insert', owner: homeA, parentId: null, componentId: 'cta.banner' }]);
    const nodeId = cta.results[0].nodeId as string;
    const made = applyOperations(cta.state, [
      { type: 'instance.setProp', owner: homeA, nodeId, prop: 'heading', value: 'Book a studio tour' },
      { type: 'node.setStyle', owner: homeA, nodeId, partId: 'panel', scope: 'phone', property: 'paddingInline', value: '1rem' },
      { type: 'component.createFromNode', owner: homeA, nodeId, name: 'Tour banner' }
    ]);
    const bannerId = made.results[2].definitionId as string;
    const a = await opened(await projectFolder(made.state));
    expect(await a.saveComponentToLibrary(bannerId, a.openingKey!)).toMatchObject({ ok: true, name: 'Tour banner' });
    await a.close();

    // Another project on the same theme has the theme's code already: the saved banner brings none, and goes in at once.
    const b = await opened(await projectFolder(blank('Studio B')));
    const s = b.session!;
    const [banner] = await b.savedComponents(b.openingKey!);
    expect(banner).toMatchObject({ name: 'Tour banner', code: false, role: 'section' });
    const r = await b.insertSavedComponent(banner.id, banner.digest, { owner: home(s), parentId: null }, b.openingKey!, s.revision);
    expect(r).toMatchObject({ ok: true, name: 'Tour banner' });
    expect(env.asked).toEqual([]);
    expect(s.state.pages[home(s).id].nodes[r.nodeId!]).toMatchObject({ kind: 'instance', definitionId: r.definitionId });
    expect(s.state.pages[home(s).id].rootIds).toContain(r.nodeId);
    const def = s.state.components[r.definitionId!];
    expect(def).toMatchObject({ kind: 'managed', owner: 'project' });
    const root = def.tree!.nodes[def.tree!.rootIds[0]];
    expect(root).toMatchObject({
      kind: 'instance',
      definitionId: 'foundation.cta.banner',
      props: { heading: 'Book a studio tour' },
      overrides: { panel: { phone: { paddingInline: '1rem' } } }
    });
    expect(Object.values(s.state.components).filter((d) => d.owner === 'project' && d.kind === 'code')).toEqual([]);
  });

  it('lists each saved component with its own kind, and where it came from as the project it was saved from knew it (#3460)', async () => {
    env.userData = tmp('so-lib-userdata-');
    await updateSettings({ developerMode: true });
    const a0 = blank('Studio A');
    const homeA = { kind: 'page' as const, id: a0.site.homePageId };
    // A code badge, and a band holding it: a design of the project's own that brings code with it.
    let r = applyOperations(a0, [
      { type: 'component.createCode', name: 'Badge', source: '<span class="badge">New</span>\n' },
      { type: 'node.insert', owner: homeA, parentId: null, componentId: 'layout.section' }
    ]);
    const badgeId = r.results[0].definitionId as string;
    const sectionId = r.results[1].nodeId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner: homeA, parentId: sectionId, slot: 'content', definitionId: badgeId }]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: homeA, nodeId: sectionId, name: 'Badge band' }]);
    const bandId = r.results[0].definitionId as string;
    // The assistant made it, as its own copy of the theme's Section.
    const state = structuredClone(r.state);
    const section = Object.values(state.components).find((d) => d.owner === 'theme' && d.componentId === 'layout.section')!;
    state.components[bandId].provenance = { ...state.components[bandId].provenance, forkedFrom: section.id, createdBy: 'ai' };
    const a = await opened(await projectFolder(state));
    expect(await a.saveComponentToLibrary(bandId, a.openingKey!)).toMatchObject({ ok: true, name: 'Badge band' });
    expect(await a.saveComponentToLibrary(badgeId, a.openingKey!)).toMatchObject({ ok: true, name: 'Badge' });
    await a.close();

    const b = await opened(await projectFolder(blank('Studio B')));
    const list = await b.savedComponents(b.openingKey!);
    expect(list.map((c) => [c.name, c.kind, c.code])).toEqual([
      ['Badge', 'code', true],
      ['Badge band', 'managed', true]
    ]);
    expect(list.find((c) => c.name === 'Badge band')!.lineage).toEqual({
      copyOf: { id: section.id, name: section.name, owner: 'theme' },
      ai: true
    });
    expect(list.find((c) => c.name === 'Badge')!).not.toHaveProperty('lineage');

    // A card that no longer names the component it was saved from among its package's is left out, never guessed at.
    const root = join(env.userData, 'saved-components');
    const cardFile = join(root, `${list.find((c) => c.name === 'Badge')!.id}.card.json`);
    const card = JSON.parse(readFileSync(cardFile, 'utf8'));
    writeFileSync(cardFile, JSON.stringify({ ...card, origin: { ...card.origin, definitionId: 'cSomethingElse' } }));
    expect((await b.savedComponents(b.openingKey!)).map((c) => c.name)).toEqual(['Badge band']);
  });

  it('pictures, renames, updates and exports a saved component from the library (#2205)', async () => {
    env.userData = tmp('so-lib-userdata-');
    const a0 = blank('Studio A');
    const homeA = { kind: 'page' as const, id: a0.site.homePageId };
    const sec = applyOperations(a0, [{ type: 'node.insert', owner: homeA, parentId: null, componentId: 'layout.section' }]);
    const made = applyOperations(sec.state, [
      { type: 'component.createFromNode', owner: homeA, nodeId: sec.results[0].nodeId as string, name: 'Hero band' }
    ]);
    const heroId = made.results[0].definitionId as string;
    const a = await opened(await projectFolder(made.state));
    const s = a.session!;
    const sent: string[] = [];
    a.send = (channel: string) => void sent.push(channel);
    // The picture Insert shows of the component in its project is the one kept, once the save has landed.
    const shot = `data:image/png;base64,${PNG.toString('base64')}`;
    const get = vi.spyOn(a.thumbs, 'get').mockResolvedValue({ state: 'ready', key: 'k', url: shot });
    expect(await a.saveComponentToLibrary(heroId, a.openingKey!)).toMatchObject({ ok: true, name: 'Hero band' });
    await vi.waitFor(() => expect(sent).toContain('library:changed'));
    expect(get).toHaveBeenCalledWith(heroId, a.openingKey);
    let [hero] = await a.savedComponents(a.openingKey!);
    expect(hero).toMatchObject({ name: 'Hero band', thumb: expect.stringMatching(/^[a-f0-9]{16}$/), source: heroId });
    expect(await a.savedComponentThumb(hero.id, hero.thumb!)).toBe(shot);
    expect(await a.savedComponentThumb(hero.id, '0'.repeat(16))).toBeNull();

    // Renamed in the library: listed, inserted and exported under the new name, with its picture.
    expect(await a.renameSavedComponent(hero.id, hero.digest, 'Dark hero')).toEqual({ ok: true, name: 'Dark hero' });
    expect(await a.renameSavedComponent(hero.id, hero.digest, 'Light hero')).toMatchObject({ ok: false, changed: true });
    expect(await a.renameSavedComponent(hero.id, 'f'.repeat(24), '')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Enter a component name/)
    });
    [hero] = await a.savedComponents(a.openingKey!);
    expect(hero).toMatchObject({ name: 'Dark hero', thumb: expect.any(String), source: heroId });

    // Export writes the file the library keeps, byte for byte; never from a menu out of date, nor into the project.
    const dest = join(tmp('so-lib-out-'), 'dark-hero.socomponent.json');
    expect(await a.exportSavedComponent(hero.id, hero.digest, dest)).toEqual({ ok: true, path: dest });
    expect(readFileSync(dest)).toEqual(readFileSync(join(env.userData, 'saved-components', `${hero.id}.${hero.digest}.socomponent.json`)));
    expect((await readComponentPackage(dest)).definitions.find((d) => d.id === heroId)?.name).toBe('Dark hero');
    expect(await a.exportSavedComponent(hero.id, 'f'.repeat(24), dest)).toMatchObject({ ok: false, changed: true });
    expect(await a.exportSavedComponent(hero.id, hero.digest, join(s.dir, 'x.socomponent.json'))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/outside the project/)
    });
    expect(await a.exportSavedComponent(hero.id, hero.digest, join(env.userData, 'saved-components', 'x.socomponent.json'))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/outside your library/)
    });
    // Closed chooser: nothing said, nothing written.
    expect(await a.exportSavedComponent(hero.id, hero.digest)).toEqual({ ok: false });
    // A package changed on disk since it was saved is neither exported nor renamed as the saved copy.
    const pkgFile = join(env.userData, 'saved-components', `${hero.id}.${hero.digest}.socomponent.json`);
    const good = readFileSync(pkgFile);
    writeFileSync(pkgFile, good.toString('utf8').replace('"Dark hero"', '"Dark hera"'));
    expect(await a.exportSavedComponent(hero.id, hero.digest, join(tmp('so-lib-out-'), 'x.socomponent.json'))).toMatchObject({
      ok: false,
      changed: true
    });
    expect(await a.renameSavedComponent(hero.id, hero.digest, 'Other hero')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/changed on disk/)
    });
    writeFileSync(pkgFile, good);

    // Update in library: the project's component saved over the copy listed, keeping the name given in the library.
    ok(await s.apply({ operations: [{ type: 'component.rename', definitionId: heroId, name: 'Hero band 2' }] }, { label: 'Rename' }));
    const stale = hero.digest;
    const updated = await a.saveComponentToLibrary(heroId, a.openingKey!, undefined, hero.digest);
    expect(updated).toMatchObject({ ok: true, name: 'Dark hero', replaced: true });
    expect(await a.saveComponentToLibrary(heroId, a.openingKey!, undefined, stale)).toMatchObject({ ok: false, changed: true });
    [hero] = await a.savedComponents(a.openingKey!);
    expect(await a.removeSavedComponent(hero.id, hero.digest)).toBe('removed');
    // A stale Update never brings back a component removed from the library.
    expect(await a.saveComponentToLibrary(heroId, a.openingKey!, undefined, hero.digest)).toMatchObject({ ok: false, changed: true });
    expect(await a.savedComponents(a.openingKey!)).toEqual([]);
    expect((await a.saveComponentToLibrary(heroId, a.openingKey!)).ok).toBe(true);
    await a.close();

    // Listed in another project, nothing there is its source, so Update isn't offered there.
    const b = await opened(await projectFolder(blank('Studio B')));
    expect(await b.savedComponents(b.openingKey!)).toEqual([expect.objectContaining({ name: 'Hero band 2' })]);
    expect((await b.savedComponents(b.openingKey!))[0].source).toBeUndefined();
  });

  it('pictures a saved component only as it was saved: a change made while it saved leaves it without one (#2205)', async () => {
    env.userData = tmp('so-lib-userdata-');
    const a0 = blank('Studio A');
    const homeA = { kind: 'page' as const, id: a0.site.homePageId };
    const sec = applyOperations(a0, [{ type: 'node.insert', owner: homeA, parentId: null, componentId: 'layout.section' }]);
    const made = applyOperations(sec.state, [
      { type: 'component.createFromNode', owner: homeA, nodeId: sec.results[0].nodeId as string, name: 'Hero band' }
    ]);
    const heroId = made.results[0].definitionId as string;
    const a = await opened(await projectFolder(made.state));
    const s = a.session!;
    const get = vi
      .spyOn(a.thumbs, 'get')
      .mockResolvedValue({ state: 'ready', key: 'k', url: `data:image/png;base64,${PNG.toString('base64')}` });
    // The library is busy (another change holds its turn) while the author edits the component being saved.
    const root = join(env.userData, 'saved-components');
    mkdirSync(root, { recursive: true });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const readdir = fsp.readdir.bind(fsp);
    const spy = vi.spyOn(fsp, 'readdir').mockImplementation((async (...args: Parameters<typeof fsp.readdir>) => {
      if (String(args[0]) === root) {
        await held;
      }
      return readdir(...args);
    }) as typeof fsp.readdir);
    const busy = store.removeSaved(root, 'sc_somethingelse0000');
    const saving = a.saveComponentToLibrary(heroId, a.openingKey!);
    ok(await s.apply({ operations: [{ type: 'component.rename', definitionId: heroId, name: 'Hero band, edited' }] }, { label: 'Rename' }));
    release();
    expect(await busy).toBe('gone');
    expect(await saving).toMatchObject({ ok: true, name: 'Hero band' });
    spy.mockRestore();
    // The project no longer shows what was saved: no picture is taken of it.
    expect(get).not.toHaveBeenCalled();
    expect((await a.savedComponents(a.openingKey!))[0].thumb).toBeUndefined();
  });

  it('lets an AI request save to the library and insert from it as one of its own changes, asking before code (#1970)', async () => {
    env.userData = tmp('so-lib-userdata-');
    await updateSettings({ developerMode: true });
    const a0 = blank('Studio A');
    const homeA = { kind: 'page' as const, id: a0.site.homePageId };
    const sec = applyOperations(a0, [{ type: 'node.insert', owner: homeA, parentId: null, componentId: 'layout.section' }]);
    const made = applyOperations(sec.state, [
      { type: 'component.createFromNode', owner: homeA, nodeId: sec.results[0].nodeId as string, name: 'Solar Savings Estimator' },
      { type: 'component.createCode', name: 'Badge', source: '<span class="badge">New</span>\n' }
    ]);
    const [estimatorId, badgeId] = made.results.map((r) => r.definitionId as string);
    const a = await opened(await projectFolder(made.state));
    const sent: string[] = [];
    a.send = (channel: string) => void (channel === 'library:changed' && sent.push(channel));
    const fromA = a.agentLibrary()!;
    // A request stopped while the package was made saves nothing.
    expect(await fromA.save(estimatorId, () => false)).toMatchObject({ ok: false, message: 'Canceled' });
    expect(await a.savedComponents(a.openingKey!)).toEqual([]);
    expect(sent).toEqual([]);
    expect(await fromA.save(estimatorId, () => true)).toMatchObject({ ok: true, name: 'Solar Savings Estimator', replaced: false });
    // Saved again, it replaces the earlier copy; an open Insert panel is told each time.
    expect(await fromA.save(estimatorId, () => true)).toMatchObject({ ok: true, replaced: true });
    expect(await fromA.save(badgeId, () => true)).toMatchObject({ ok: true, name: 'Badge' });
    expect(sent).toEqual(['library:changed', 'library:changed', 'library:changed']);
    // Stopped by the time the save's turn comes, the copy saved before stays.
    const kept = await a.savedComponents(a.openingKey!);
    expect(await fromA.save(estimatorId, () => false)).toMatchObject({ ok: false, message: 'Canceled' });
    expect(await a.savedComponents(a.openingKey!)).toEqual(kept);
    // Or stopped while it read the earlier copy, before anything is written.
    let asks = 0;
    expect(await fromA.save(estimatorId, () => ++asks < 2)).toMatchObject({ ok: false, message: 'Canceled' });
    expect(asks).toBe(2);
    expect(await a.savedComponents(a.openingKey!)).toEqual(kept);
    await a.close();

    const b = await opened(await projectFolder(blank('Studio B')));
    const s = b.session!;
    const lib = b.agentLibrary()!;
    // Listed for the project as the request reads it, each saying whether it brings code there.
    const list = await lib.list(s.state);
    expect(list.map((c) => [c.name, c.code])).toEqual([
      ['Badge', true],
      ['Solar Savings Estimator', false]
    ]);
    const estimator = list.find((c) => c.name === 'Solar Savings Estimator')!;
    const badge = list.find((c) => c.name === 'Badge')!;
    let running: string | null = 'run_lib';
    b.aiRunId = () => running;
    b.aiBusy = () => running !== null;
    expect(await s.beginRun('run_lib')).toBeNull();
    const before = documents(s);
    const entries = s.historyInfo().entries.length;
    const place: SavedInsertPlace = { owner: home(s), parentId: null };
    // The editor's own insert still waits for the assistant; another run's, or a stopped one's, lands nothing.
    expect(await b.insertSavedComponent(estimator.id, estimator.digest, place, b.openingKey!, s.revision)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/AI is making changes/)
    });
    const live = () => new AbortController().signal;
    expect(await lib.insert('run_other', estimator.id, estimator.digest, place, s.revision, live())).toMatchObject({
      ok: false,
      message: 'Canceled'
    });
    expect(await lib.insert('run_lib', estimator.id, estimator.digest, place, s.revision, AbortSignal.abort())).toMatchObject({
      ok: false,
      message: 'Canceled'
    });
    // Out of date: refused as stale, for the run to read again.
    expect(await lib.insert('run_lib', estimator.id, estimator.digest, place, s.revision - 1, live())).toMatchObject({
      ok: false,
      stale: true
    });
    // A place that cannot take it is refused as such, never as stale.
    expect(
      await lib.insert('run_lib', estimator.id, estimator.digest, { owner: place.owner, parentId: 'n_missing' }, s.revision, live())
    ).toMatchObject({ ok: false, rejected: true });
    expect(documents(s)).toEqual(before);
    const r = await lib.insert('run_lib', estimator.id, estimator.digest, place, s.revision, live());
    expect(r).toMatchObject({ ok: true, name: 'Solar Savings Estimator' });
    expect(r.ops!.at(-1)).toEqual({ type: 'component.import', importId: expect.any(String) });
    expect(r.results!.at(-1)).toMatchObject({ definitionId: r.definitionId, nodeId: r.nodeId });
    expect(s.state.pages[place.owner.id].nodes[r.nodeId!]).toMatchObject({ kind: 'instance', definitionId: r.definitionId });
    // Provisional, as every change a run makes: no History step of its own.
    expect(s.historyInfo().entries.length).toBe(entries);

    // Code asks the author first, every time: declined, or stopped while they were asked, nothing lands.
    env.answers = [0];
    const at = s.revision;
    expect(await lib.insert('run_lib', badge.id, badge.digest, place, s.revision, live())).toMatchObject({
      ok: false,
      message: expect.stringMatching(/chose not to let the code of “Badge” in/)
    });
    // Stopped while the author is asked: nothing lands, whatever the answer.
    const stop = new AbortController();
    env.onAsk = () => stop.abort();
    env.answers = [1];
    expect(await lib.insert('run_lib', badge.id, badge.digest, place, s.revision, stop.signal)).toMatchObject({
      ok: false,
      message: 'Canceled'
    });
    env.onAsk = null;
    // A run stopped before anything is asked asks nothing.
    expect(await lib.insert('run_lib', badge.id, badge.digest, place, s.revision, AbortSignal.abort())).toMatchObject({
      ok: false,
      message: 'Canceled'
    });
    expect(env.asked).toEqual(['“Badge” includes code', '“Badge” includes code']);
    expect(s.revision).toBe(at);
    env.answers = [1];
    const code = await lib.insert('run_lib', badge.id, badge.digest, place, s.revision, live());
    expect(code).toMatchObject({ ok: true, name: 'Badge' });
    expect(s.state.components[code.definitionId!]).toMatchObject({ kind: 'code', owner: 'project' });
    // The same badge again is code the project has now (#3468): placed, with nothing asked, even without Developer mode.
    await updateSettings({ developerMode: false });
    const again = await lib.insert('run_lib', badge.id, badge.digest, place, s.revision, live());
    expect(again).toMatchObject({ ok: true, definitionId: code.definitionId });
    expect(again.nodeId).not.toBe(code.nodeId);
    expect(s.state.pages[place.owner.id].nodes[again.nodeId!]).toMatchObject({ kind: 'instance', definitionId: code.definitionId });
    expect(env.asked).toHaveLength(3);

    // The run is one History step: one Undo takes back every insert, their components and placements.
    expect(await s.completeRun('AI: Insert from my library')).toBe(true);
    running = null;
    expect(s.historyInfo().entries.length).toBe(entries + 1);
    ok(await s.undo());
    expect(documents(s)).toEqual(before);

    // Without Developer mode, code the project doesn't have is refused before anything is asked.
    expect(await s.beginRun('run_lib_again')).toBeNull();
    running = 'run_lib_again';
    expect(await lib.insert('run_lib_again', badge.id, badge.digest, place, s.revision, live())).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Developer mode/)
    });
    expect(env.asked).toHaveLength(3);
    await s.abortRun();
    running = null;
  });
});
