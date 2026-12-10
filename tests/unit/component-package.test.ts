/**
 * Portable component packages (#371). A project component exported with everything it needs (the components it places
 * or imports, its site styles, its images) lands in another project as one undoable change, with every reference
 * pointing at something that project has. A package that is damaged, unsafe or doesn't compile changes nothing.
 */
import { EventEmitter } from 'node:events';
import {
  constants as fsConstants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { defKey } from '@shared/component-paths';
import type { VariantRequest } from '../../src/main/project/media-client';
import type { ComponentDefinition, ElementNode, InstanceNode } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';
import type { ComponentPackage } from '@shared/component-package';

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => new InlineMediaWorker() }
}));

const { createStarterState } = await import('@catalogue/starters');
const { validateState } = await import('@pipeline/validate');
const { generateProject } = await import('@generator/index');
const { effectiveTokens } = await import('@engine/effective-tokens');
const { defFile } = await import('@shared/component-paths');
const { resolvedCss } = await import('@shared/color-scheme');
const { decodeComponentPackage } = await import('@shared/component-package');
const { importAsset, stopMediaWorker } = await import('../../src/main/project/assets');
const { ProjectSession } = await import('../../src/main/project/session');
const { buildComponentPackage, importRefusedUnsaved, preparePackageImport, readComponentPackage } =
  await import('../../src/main/project/component-package');
const { contentFingerprint, importedCode, missingPackageFonts, reusedComponent, reusedDefinitions, updatableComponent } =
  await import('@engine/component-package');

type Session = InstanceType<typeof ProjectSession>;

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
afterAll(() => stopMediaWorker());

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const home = (s: Session) => ({ kind: 'page' as const, id: s.state.site.homePageId });
const ok = <T extends { ok: boolean; error?: { message: string } }>(r: T): T => {
  expect(r.ok, r.error?.message).toBe(true);
  return r;
};

async function blank(name: string): Promise<Session> {
  return ProjectSession.create(tmp('so-pkg-'), createStarterState('blank', name, false));
}

/** Add a picture file to a project's library, as the importer does. */
async function addImage(s: Session, name: string, bytes: Buffer): Promise<string> {
  const file = join(tmp('so-pkg-src-'), name);
  writeFileSync(file, bytes);
  const { record } = await importAsset(s.dir, file, Object.values(s.state.assets.assets));
  ok(await s.apply({ operations: [{ type: 'asset.add', asset: record }] }, { label: 'Import image' }));
  return record.id;
}

const png = (color: string) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: color } })
    .png()
    .toBuffer();

/**
 * A "Pricing card" on a blank site: the theme's Section holding a "Plan title" component of the project's own (a
 * heading in the site's own Sea colour) and a picture from the library.
 */
async function pricingCard() {
  const s = await blank('Source');
  const owner = home(s);
  const imageId = await addImage(s, 'Waves.png', await png('#0a6e8a'));
  const token = ok(
    await s.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a6e8a' }] }, { label: 'Add style' })
  ).results![0].tokenId as string;
  const section = ok(
    await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
  ).results![0].nodeId as string;
  const filled = ok(
    await s.apply(
      {
        operations: [
          { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'heading', text: 'Pro plan' },
          { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' }
        ]
      },
      { label: 'Fill' }
    )
  );
  const [heading, image] = filled.results!.map((r) => r.nodeId as string);
  ok(
    await s.apply(
      {
        operations: [
          { type: 'node.setStyle', owner, nodeId: heading, scope: 'base', property: 'color', value: { token } },
          { type: 'node.setContent', owner, nodeId: image, field: 'image', value: { assetId: imageId, alt: 'Waves' } }
        ]
      },
      { label: 'Style' }
    )
  );
  const childId = ok(
    await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: heading, name: 'Plan title' }] }, { label: 'Create' })
  ).results![0].definitionId as string;
  const rootId = ok(
    await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Pricing card' }] }, { label: 'Create' })
  ).results![0].definitionId as string;
  return { s, rootId, childId, token, imageId };
}

/** A blank site whose visitors get a dark palette, following their device. */
async function darkSite(name: string): Promise<Session> {
  const s = await blank(name);
  ok(await s.apply({ operations: [{ type: 'token.setColorScheme', mode: 'system' }] }, { label: 'Dark' }));
  return s;
}

/** The Pricing card on a site with a dark palette, its Sea a mint there. */
async function darkSea() {
  const src = await pricingCard();
  ok(
    await src.s.apply(
      {
        operations: [
          { type: 'token.setColorScheme', mode: 'system' },
          { type: 'token.set', tokenId: src.token, scheme: 'dark', value: '#8bf0de' }
        ]
      },
      { label: 'Dark' }
    )
  );
  return src;
}

/** Export a component to a package file, and the file's path. */
async function exportTo(s: Session, defId: string): Promise<{ path: string; notes: string[] }> {
  const { text, notes } = await buildComponentPackage(s.dir, s.state, defId, 'SiteOrigin Builder test');
  const path = join(tmp('so-pkg-file-'), 'component.socomponent.json');
  writeFileSync(path, text);
  return { path, notes };
}

/** Import a package file into a project as the editor does, in one change: with `replace`, updating that component (#2204). */
async function importInto(s: Session, path: string, opts: { codeAllowed?: boolean; replace?: string } = {}) {
  const pkg = await readComponentPackage(path);
  const prepared = await preparePackageImport(s.dir, s.state, pkg, { codeAllowed: opts.codeAllowed ?? true });
  if (opts.replace) prepared.input.replace = opts.replace;
  return s.apply(
    { operations: [...prepared.assets, { type: 'component.import', importId: prepared.input.id }] },
    { label: 'Import component', source: 'user', codeAllowed: opts.codeAllowed ?? true, componentImport: prepared.input }
  );
}

/** Import a package file as an AI run inserts a saved component (#1970): held to the assistant's policy. */
async function importAsRun(s: Session, path: string) {
  const pkg = await readComponentPackage(path);
  const prepared = await preparePackageImport(s.dir, s.state, pkg, { codeAllowed: true });
  expect(await s.beginRun('run_pkg')).toBeNull();
  try {
    return await s.apply(
      { operations: [...prepared.assets, { type: 'component.import', importId: prepared.input.id }] },
      { label: 'AI', source: 'ai', runId: 'run_pkg', history: false, codeAllowed: true, componentImport: prepared.input }
    );
  } finally {
    await s.abortRun();
    await prepared.discard();
  }
}

/** Declare an npm package in a project's package.json, as Packages in Project health does. */
function withPackage(dir: string, name: string, version: string) {
  const file = join(dir, 'package.json');
  const pkg = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { dependencies?: Record<string, string> }) : {};
  pkg.dependencies = { ...pkg.dependencies, [name]: version };
  writeFileSync(file, JSON.stringify(pkg, null, 2));
}

/** What an import must leave untouched when it is refused. */
const snapshot = (s: Session) =>
  JSON.stringify({
    revision: s.revision,
    history: s.historyInfo(),
    components: s.state.components,
    tokens: s.state.tokens,
    assets: s.state.assets
  });

/** Every `{ token }` and asset ID a definition names. */
function refs(def: ComponentDefinition) {
  const tokens = new Set<string>();
  const assets = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (Object.keys(o).length === 1 && typeof o.token === 'string') tokens.add(o.token);
    if (typeof o.assetId === 'string') assets.add(o.assetId);
    Object.values(o).forEach(walk);
  };
  walk(def);
  return { tokens, assets };
}

/** The contact form placed in a component's design. */
function landedInner(s: Session, defId: string): string {
  return Object.values(s.state.components[defId].tree!.nodes).find(
    (n) => n.kind === 'instance' && n.definitionId === 'foundation.contact.form'
  )!.id;
}

/** A package with one code component and the given source, as a hand-written file would be. */
function codePackage(source: string, extra: Partial<ComponentPackage> = {}): string {
  const def = {
    schemaVersion: SCHEMA_VERSION,
    id: 'code.card-abcde',
    componentId: 'project.card',
    contractVersion: 1,
    kind: 'code',
    owner: 'project',
    name: 'Card',
    description: 'A card.',
    category: 'custom',
    tags: [],
    properties: { title: { type: 'string', label: 'Title', default: 'Hello' } },
    parts: { root: { nodeId: 'root', label: 'Root' } },
    source,
    sourcePath: 'src/lib/siteorigin/custom/Card-abcde.svelte',
    license: 'Project'
  };
  return JSON.stringify({
    format: 'siteorigin.component',
    version: 1,
    rootId: def.id,
    definitions: [def],
    tokens: [],
    images: [],
    ...extra
  });
}

const writePackage = (text: string) => {
  const path = join(tmp('so-pkg-file-'), 'hand.socomponent.json');
  writeFileSync(path, text);
  return path;
};

/**
 * The package at `path` with every component of the project's own in it described anew: another version of each, which
 * an import lands again beside the ones an earlier import of the package landed, rather than using those (#3468).
 */
function revised(path: string, note = 'Another version.'): string {
  const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
  for (const d of pkg.definitions) if (d.owner === 'project') d.description = note;
  return writePackage(JSON.stringify(pkg));
}

describe('component packages: export and import (#371)', () => {
  it('lands a managed component with a nested component, a theme section, a custom style and an image in a blank project, working, in one undoable step', async () => {
    const src = await pricingCard();
    const { path, notes } = await exportTo(src.s, src.rootId);
    expect(notes).toEqual([]);
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    // The component first, then what it needs, each once; its style and its picture travel with it.
    expect(pkg.rootId).toBe(src.rootId);
    expect(pkg.definitions.map((d) => d.id)).toEqual(expect.arrayContaining([src.rootId, src.childId, 'foundation.layout.section']));
    expect(new Set(pkg.definitions.map((d) => d.id)).size).toBe(pkg.definitions.length);
    expect(pkg.tokens.find((t) => t.id === src.token)).toMatchObject({ custom: true, value: '#0a6e8a', resolved: '#0a6e8a' });
    expect(pkg.images.map((i) => i.id)).toEqual([src.imageId]);

    const dest = await blank('Destination');
    const before = {
      components: structuredClone(dest.state.components),
      tokens: structuredClone(dest.state.tokens),
      assets: structuredClone(dest.state.assets),
      entries: dest.historyInfo()
    };
    const r = ok(await importInto(dest, path, { codeAllowed: false }));
    const rootId = r.results!.at(-1)!.definitionId as string;
    const root = dest.state.components[rootId];
    expect(root).toMatchObject({ name: 'Pricing card', owner: 'project', kind: 'managed' });
    expect(rootId).not.toBe(src.rootId);

    // The nested component is a new one of this project's, and the design places it, not the source's.
    const placed = Object.values(root.tree!.nodes).filter((n): n is InstanceNode => n.kind === 'instance');
    const child = placed.map((n) => dest.state.components[n.definitionId]).find((d) => d?.name === 'Plan title')!;
    expect(child).toBeDefined();
    expect(child.id).not.toBe(src.childId);
    expect(child.owner).toBe('project');
    expect(placed.every((n) => Object.hasOwn(dest.state.components, n.definitionId))).toBe(true);
    // The theme's own section is the destination theme's, installed as the theme has it.
    expect(dest.state.components['foundation.layout.section']?.owner).toBe('theme');

    // Every style and image named is one this project has, and the image's file is in its folder.
    const named = [root, child].map(refs);
    const tokens = new Set(named.flatMap((n) => [...n.tokens]));
    const assets = new Set(named.flatMap((n) => [...n.assets]));
    expect(tokens.has('color.custom-sea')).toBe(true);
    expect(dest.state.tokens.custom.find((t) => t.id === 'color.custom-sea')).toMatchObject({ label: 'Sea', value: '#0a6e8a' });
    expect(assets.size).toBe(1);
    const asset = dest.state.assets.assets[[...assets][0]];
    expect(asset).toMatchObject({ kind: 'image', name: 'Waves' });
    expect(sha(readFileSync(join(dest.dir, asset.file)))).toBe(asset.hash);
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);

    // It works: placed on a page, the site generates with its style and its picture.
    ok(
      await dest.apply(
        { operations: [{ type: 'node.insert', owner: home(dest), parentId: null, definitionId: rootId }] },
        { label: 'Place' }
      )
    );
    const files = generateProject(dest.state);
    expect([...files.values()].join('\n')).toContain('--so-color-custom-sea');
    expect([...files.values()].some((f) => f.includes(asset.file.replace(/^static/, '')))).toBe(true);

    // One step: undoing the placement and then the import leaves the project as it was.
    expect(dest.historyInfo().canUndo).toBe(true);
    await dest.undo();
    await dest.undo();
    expect(dest.state.components).toEqual(before.components);
    expect(dest.state.tokens).toEqual(before.tokens);
    expect(dest.state.assets).toEqual(before.assets);
    await dest.redo();
    expect(dest.state.components[rootId]?.name).toBe('Pricing card');
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('carries a picture’s AI-written alt text, still marked unchecked, to the project it lands in (#4263)', async () => {
    const src = await pricingCard();
    const words = 'Blue waves under a cloudy sky';
    ok(
      await src.s.apply(
        { operations: [{ type: 'asset.update', assetId: src.imageId, altSuggestion: words, altSuggestionUnchecked: true }] },
        { label: 'Describe' }
      )
    );
    const { path } = await exportTo(src.s, src.rootId);
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    expect(pkg.images[0]).toMatchObject({ altSuggestion: words, altSuggestionUnchecked: true });
    const dest = await blank('Destination');
    ok(await importInto(dest, path, { codeAllowed: false }));
    const landed = Object.values(dest.state.assets.assets).filter((a) => a.hash === src.s.state.assets.assets[src.imageId].hash);
    expect(landed).toEqual([expect.objectContaining({ altSuggestion: words, altSuggestionUnchecked: true })]);
    // Checked before it goes, it lands checked.
    ok(
      await src.s.apply(
        { operations: [{ type: 'asset.update', assetId: src.imageId, altSuggestionUnchecked: false }] },
        { label: 'Confirm' }
      )
    );
    const checked = JSON.parse(readFileSync((await exportTo(src.s, src.rootId)).path, 'utf8')) as ComponentPackage;
    expect(checked.images[0].altSuggestion).toBe(words);
    expect(checked.images[0]).not.toHaveProperty('altSuggestionUnchecked');
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('lands a slot naming a component the package brings under that component’s new ID, and a theme contract as it is (#660)', async () => {
    const src = await pricingCard();
    // A card the design never places, but names for its slot, goes with it.
    const spare = ok(
      await src.s.apply(
        {
          operations: [
            {
              type: 'component.upsert',
              name: 'Spare card',
              category: 'custom',
              properties: {},
              nodes: [{ kind: 'element', id: 'root', children: [] }]
            } as never
          ]
        },
        { label: 'Create' }
      )
    ).results![0].definitionId as string;
    ok(
      await src.s.apply(
        {
          operations: [
            {
              type: 'component.setSlot',
              definitionId: src.rootId,
              slot: 'extra',
              label: 'Extra',
              componentIds: [src.childId, 'media.gallery', spare]
            }
          ]
        },
        { label: 'Slot' }
      )
    );
    const { path } = await exportTo(src.s, src.rootId);
    expect((JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage).definitions.map((d) => d.id)).toContain(spare);
    const dest = await blank('Destination');
    const r = ok(await importInto(dest, path, { codeAllowed: false }));
    const root = dest.state.components[r.results!.at(-1)!.definitionId as string];
    const child = Object.values(dest.state.components).find((d) => d.name === 'Plan title')!;
    expect(child.id).not.toBe(src.childId);
    const landed = Object.values(dest.state.components).find((d) => d.name === 'Spare card')!;
    expect(landed.id).not.toBe(spare);
    expect(root.slots?.extra).toEqual({ label: 'Extra', componentIds: [child.id, 'media.gallery', landed.id] });
  });

  it('reuses a site style the destination already has, renames one that differs, and stands in for a theme style its theme lacks', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);

    // The same Sea already there: the import uses it and makes no second one.
    const same = await blank('Same');
    ok(await same.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a6e8a' }] }, { label: 'Add' }));
    ok(await importInto(same, path));
    expect(same.state.tokens.custom.map((t) => t.id)).toEqual(['color.custom-sea']);

    // A different Sea: the destination's keeps its name and value; the import's is made under the next free name.
    const other = await blank('Other');
    ok(await other.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#ff0000' }] }, { label: 'Add' }));
    const r = ok(await importInto(other, path));
    const root = other.state.components[r.results!.at(-1)!.definitionId as string];
    expect(other.state.tokens.custom.map((t) => [t.id, t.value])).toEqual([
      ['color.custom-sea', '#ff0000'],
      ['color.custom-sea-2', '#0a6e8a']
    ]);
    const childOf = (s: Session, def: ComponentDefinition) =>
      Object.values(def.tree!.nodes).flatMap((n) =>
        n.kind === 'instance' && s.state.components[n.definitionId]?.owner === 'project' ? [s.state.components[n.definitionId]] : []
      )[0];
    const child = childOf(other, root);
    expect([...refs(child).tokens].filter((t) => t.startsWith('color.'))).toEqual(['color.custom-sea-2']);
    expect(validateState(other.state).filter((d) => d.severity === 'error')).toEqual([]);

    // A theme style the destination's theme doesn't have becomes a style of the site's own with the value it had.
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    const sea = pkg.tokens.find((t) => t.id === 'color.custom-sea')!;
    Object.assign(sea, { id: 'color.lagoon', label: 'Lagoon', custom: false, value: { token: 'color.brand' }, resolved: '#123456' });
    const text = JSON.stringify(pkg).replaceAll('"color.custom-sea"', '"color.lagoon"');
    const theme = await blank('Theme');
    const t = ok(await importInto(theme, writePackage(text)));
    expect(theme.state.tokens.custom).toEqual([expect.objectContaining({ id: 'color.custom-lagoon', label: 'Lagoon', value: '#123456' })]);
    // Where a different Lagoon of the site's own is there, the stand-in takes the next name, and a second import of
    // the same package uses that stand-in again rather than making a third.
    const taken = await blank('Taken');
    ok(await taken.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Lagoon', value: '#000000' }] }, { label: 'Add' }));
    ok(await importInto(taken, writePackage(text)));
    ok(await importInto(taken, revised(writePackage(text))));
    expect(taken.state.tokens.custom.map((x) => [x.id, x.value])).toEqual([
      ['color.custom-lagoon', '#000000'],
      ['color.custom-lagoon-2', '#123456']
    ]);
    await taken.close();
    expect(
      [...refs(childOf(theme, theme.state.components[t.results!.at(-1)!.definitionId as string])).tokens].filter((x) =>
        x.startsWith('color.')
      )
    ).toEqual(['color.custom-lagoon']);
    await Promise.all([src.s.close(), same.close(), other.close(), theme.close()]);
  });

  it('carries a custom colour’s dark value, so a recipient with a dark palette shows the component as styled for dark (#1441)', async () => {
    const src = await darkSea();
    const { path } = await exportTo(src.s, src.rootId);
    expect((JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage).tokens.find((t) => t.id === src.token)).toMatchObject({
      value: '#0a6e8a',
      dark: '#8bf0de'
    });

    const dest = await darkSite('Dark recipient');
    ok(await importInto(dest, path));
    expect(dest.state.tokens.custom.find((t) => t.id === 'color.custom-sea')).toMatchObject({ value: '#0a6e8a' });
    expect(dest.state.tokens.darkOverrides?.['color.custom-sea']).toBe('#8bf0de');
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('reuses a custom colour in a dark-palette site only when it looks the same in dark too, and says when a one-palette site keeps its own (#1441)', async () => {
    const src = await darkSea();
    const { path } = await exportTo(src.s, src.rootId);
    const childToken = (s: Session, defId: string) => {
      const child = Object.values(s.state.components[defId].tree!.nodes).flatMap((n) =>
        n.kind === 'instance' && s.state.components[n.definitionId]?.owner === 'project' ? [s.state.components[n.definitionId]] : []
      )[0];
      return [...refs(child).tokens].filter((t) => t.startsWith('color.'));
    };
    const seaWithDark = async (name: string, dark: string | null, dual = true) => {
      const s = dual ? await darkSite(name) : await blank(name);
      ok(await s.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a6e8a' }] }, { label: 'Add' }));
      if (dark)
        ok(
          await s.apply(
            { operations: [{ type: 'token.set', tokenId: 'color.custom-sea', scheme: 'dark', value: dark }] },
            { label: 'Dark' }
          )
        );
      return s;
    };

    // Same light colour, a different dark one: the recipient's Sea stays as it is, and the import's is a Sea of its own,
    // which a second import of another version of the package uses again.
    const other = await seaWithDark('Other dark', '#ffff00');
    const r = ok(await importInto(other, path));
    ok(await importInto(other, revised(path)));
    expect(other.state.tokens.custom.map((t) => [t.id, t.value])).toEqual([
      ['color.custom-sea', '#0a6e8a'],
      ['color.custom-sea-2', '#0a6e8a']
    ]);
    expect(other.state.tokens.darkOverrides).toMatchObject({ 'color.custom-sea': '#ffff00', 'color.custom-sea-2': '#8bf0de' });
    expect(childToken(other, r.results!.at(-1)!.definitionId as string)).toEqual(['color.custom-sea-2']);
    expect(r.results!.at(-1)!.notes).toBeUndefined();

    // The same in both: used as it is.
    const same = await seaWithDark('Same dark', '#8bf0de');
    ok(await importInto(same, path));
    expect(same.state.tokens.custom.map((t) => t.id)).toEqual(['color.custom-sea']);

    // A Sea with no dark colour of its own shows its light one in dark: a recipient's Sea that turns yellow there is not
    // it, and one that keeps its light colour is.
    const plain = await pricingCard();
    const { path: plainPath } = await exportTo(plain.s, plain.rootId);
    expect(
      (JSON.parse(readFileSync(plainPath, 'utf8')) as ComponentPackage).tokens.find((t) => t.id === plain.token)!.dark
    ).toBeUndefined();
    const yellow = await seaWithDark('Yellow dark', '#ffff00');
    ok(await importInto(yellow, plainPath));
    expect(yellow.state.tokens.custom.map((t) => t.id)).toEqual(['color.custom-sea', 'color.custom-sea-2']);
    expect(yellow.state.tokens.darkOverrides?.['color.custom-sea-2']).toBeUndefined();
    const light = await seaWithDark('Light in dark', null);
    ok(await importInto(light, plainPath));
    expect(light.state.tokens.custom.map((t) => t.id)).toEqual(['color.custom-sea']);

    // One palette: the site's own Sea is used, as before, and the import says its dark colour was left out.
    const single = await seaWithDark('One palette', null, false);
    const s = ok(await importInto(single, path));
    expect(single.state.tokens.custom.map((t) => t.id)).toEqual(['color.custom-sea']);
    expect(single.state.tokens.darkOverrides).toBeUndefined();
    expect(s.results!.at(-1)!.notes).toEqual([
      'This site’s own “Sea” is used as it is, so the dark color from the project the component came from was left out.'
    ]);
    await Promise.all([src.s.close(), other.close(), same.close(), plain.s.close(), yellow.close(), light.close(), single.close()]);
  });

  it('keeps an imported dark colour in a site that never had a dark palette, beside the dark palette made when it is first turned on (#1441)', async () => {
    const src = await darkSea();
    const { path } = await exportTo(src.s, src.rootId);
    const dest = await blank('Light only');
    ok(await importInto(dest, path));
    expect(dest.state.tokens.darkOverrides).toEqual({ 'color.custom-sea': '#8bf0de' });
    expect(dest.state.tokens.darkPending).toBe(true);
    // Another version imported: the kept Sea is the package's in both palettes, so it is used, with nothing to say.
    const again = ok(await importInto(dest, revised(path)));
    expect(dest.state.tokens.custom.map((t) => t.id)).toEqual(['color.custom-sea']);
    expect(again.results!.at(-1)!.notes).toBeUndefined();
    // Its light palette changes before the dark one is first made: the theme's dark colours are made from it as it is then.
    ok(await dest.apply({ operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#b00020' }] }, { label: 'Brand' }));
    ok(await dest.apply({ operations: [{ type: 'token.setColorScheme', mode: 'system' }] }, { label: 'Dark' }));
    const fresh = await blank('Fresh');
    ok(
      await fresh.apply(
        {
          operations: [
            { type: 'token.set', tokenId: 'color.brand', value: '#b00020' },
            { type: 'token.setColorScheme', mode: 'system' }
          ]
        },
        { label: 'Dark' }
      )
    );
    expect(Object.keys(fresh.state.tokens.darkOverrides!).length).toBeGreaterThan(0);
    expect(dest.state.tokens.darkOverrides).toEqual({ ...fresh.state.tokens.darkOverrides, 'color.custom-sea': '#8bf0de' });
    expect(dest.state.tokens.darkPending).toBeUndefined();
    // Made afresh on purpose the first time, the imported colours are still kept; made afresh later, it starts over.
    const remade = await blank('Remade');
    ok(await importInto(remade, path));
    ok(await remade.apply({ operations: [{ type: 'token.setColorScheme', mode: 'toggle', regenerate: true }] }, { label: 'Dark' }));
    const made = await blank('Made');
    ok(await made.apply({ operations: [{ type: 'token.setColorScheme', mode: 'toggle', regenerate: true }] }, { label: 'Dark' }));
    expect(remade.state.tokens.darkOverrides).toEqual({ ...made.state.tokens.darkOverrides, 'color.custom-sea': '#8bf0de' });
    await made.close();
    ok(await remade.apply({ operations: [{ type: 'token.setColorScheme', mode: 'single' }] }, { label: 'One' }));
    ok(await remade.apply({ operations: [{ type: 'token.setColorScheme', mode: 'system' }] }, { label: 'Dark' }));
    expect(remade.state.tokens.darkOverrides?.['color.custom-sea']).toBe('#8bf0de');
    ok(await remade.apply({ operations: [{ type: 'token.setColorScheme', mode: 'system', regenerate: true }] }, { label: 'Remake' }));
    expect(remade.state.tokens.darkOverrides?.['color.custom-sea']).toBeUndefined();
    await Promise.all([src.s.close(), dest.close(), fresh.close(), remade.close()]);
  });

  it('carries a dark colour as the colour it shows, follows the recipient’s theme where it followed the theme, and stands in for a theme colour with its dark look (#1441)', async () => {
    const src = await darkSea();
    // Sea follows Deep in dark, which has a colour of its own there: Sea is carried as that colour, and Deep, which
    // the component doesn't use, stays behind.
    const deep = ok(
      await src.s.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Deep', value: '#000000' }] }, { label: 'Add' })
    ).results![0].tokenId as string;
    ok(
      await src.s.apply(
        {
          operations: [
            { type: 'token.set', tokenId: deep, scheme: 'dark', value: '#112233' },
            { type: 'token.set', tokenId: src.token, scheme: 'dark', value: { token: deep } }
          ]
        },
        { label: 'Dark' }
      )
    );
    const { path } = await exportTo(src.s, src.rootId);
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    expect(pkg.tokens.find((t) => t.id === src.token)).toMatchObject({ value: '#0a6e8a', dark: '#112233' });
    expect(pkg.tokens.some((t) => t.id === deep)).toBe(false);
    const dest = await darkSite('Linked');
    ok(await importInto(dest, path));
    expect(dest.state.tokens.darkOverrides?.['color.custom-sea']).toBe('#112233');
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);

    // Sea follows the theme's Brand, with no dark colour of its own: where it lands it follows that site's Brand in
    // both palettes.
    const brandy = await pricingCard();
    ok(
      await brandy.s.apply(
        {
          operations: [
            { type: 'token.set', tokenId: brandy.token, value: { token: 'color.brand' } },
            { type: 'token.setColorScheme', mode: 'system' }
          ]
        },
        { label: 'Brand' }
      )
    );
    const { path: brandPath } = await exportTo(brandy.s, brandy.rootId);
    expect(
      (JSON.parse(readFileSync(brandPath, 'utf8')) as ComponentPackage).tokens.find((t) => t.id === brandy.token)!.dark
    ).toBeUndefined();
    const navy = await darkSite('Navy');
    ok(
      await navy.apply(
        { operations: [{ type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#001f5b' }] },
        { label: 'Dark brand' }
      )
    );
    ok(await importInto(navy, brandPath));
    expect(navy.state.tokens.custom.find((t) => t.id === 'color.custom-sea')).toMatchObject({ value: { token: 'color.brand' } });
    expect(navy.state.tokens.darkOverrides?.['color.custom-sea']).toBeUndefined();
    expect(resolvedCss(effectiveTokens(navy.state, 'dark'), 'color.custom-sea')).toBe('#001f5b');

    // A theme colour the recipient's theme lacks: its stand-in takes the colour it showed in dark as well as in light,
    // saved as a colour is when typed.
    const sea = pkg.tokens.find((t) => t.id === src.token)!;
    Object.assign(sea, {
      id: 'color.lagoon',
      label: 'Lagoon',
      custom: false,
      value: { token: 'color.brand' },
      resolved: '#123456',
      dark: ' abcdef '
    });
    const text = JSON.stringify(pkg).replaceAll(`"${src.token}"`, '"color.lagoon"');
    const theme = await darkSite('Theme');
    ok(await importInto(theme, writePackage(text)));
    expect(theme.state.tokens.custom).toEqual([expect.objectContaining({ id: 'color.custom-lagoon', value: '#123456' })]);
    expect(theme.state.tokens.darkOverrides?.['color.custom-lagoon']).toBe('#abcdef');

    // A dark value that is not a colour, or one that still follows a link, is a damaged package.
    for (const dark of ['not a colour', { token: 'color.brand' }]) {
      const bad = text.replace('"dark":" abcdef "', `"dark":${JSON.stringify(dark)}`);
      expect(bad).not.toBe(text);
      const r = await importInto(theme, writePackage(bad));
      expect(r.ok).toBe(false);
      expect(r.error?.message).toMatch(/“Lagoon” in the package is damaged/);
    }
    await Promise.all([src.s.close(), dest.close(), brandy.s.close(), navy.close(), theme.close()]);
  });

  it('lands a dark colour whose CSS names a style that follows it back in light, never takes two of the package’s styles as one, and finds an earlier import’s copy past a gap (#1441)', async () => {
    const src = await darkSea();
    const { path } = await exportTo(src.s, src.rootId);
    const base = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    const sea = 'color.custom-sea';
    const variant = (edit: (p: ComponentPackage) => void) => {
      const p = structuredClone(base);
      edit(p);
      return writePackage(JSON.stringify(p));
    };
    // Sea's dark colour mixes in Deep, which follows Sea in light and has a dark colour of its own: no palette loops.
    const mixed = variant((p) => {
      p.tokens.find((t) => t.id === sea)!.dark = 'color-mix(in srgb, var(--so-color-custom-deep) 50%, white)';
      p.tokens.push({
        id: 'color.custom-deep',
        group: 'color',
        label: 'Deep',
        custom: true,
        value: { token: sea },
        resolved: '#0a6e8a',
        dark: '#112233'
      });
    });
    const dest = await darkSite('Mixed');
    ok(await importInto(dest, mixed));
    expect(dest.state.tokens.darkOverrides).toMatchObject({
      [sea]: 'color-mix(in srgb, var(--so-color-custom-deep) 50%, white)',
      'color.custom-deep': '#112233'
    });
    expect(dest.state.tokens.custom.find((t) => t.id === 'color.custom-deep')).toMatchObject({ value: { token: sea } });
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    // With one palette and its own Sea, the dark colour is left out, and so is Deep, which only it named.
    const single = await blank('Single mixed');
    ok(await single.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a6e8a' }] }, { label: 'Add' }));
    const r = ok(await importInto(single, mixed));
    expect(single.state.tokens.custom.map((t) => t.id)).toEqual([sea]);
    expect(r.results!.at(-1)!.notes).toHaveLength(1);

    // The component's colour mixes the package's Sea 2 and Sea, the same colour but two styles: a site whose own Sea
    // differs keeps them apart, rather than taking Sea 2 for both.
    const two = variant((p) => {
      for (const d of p.definitions) Object.assign(d, JSON.parse(JSON.stringify(d).replaceAll(`"${sea}"`, '"color.custom-wave"')));
      p.tokens.push(
        { id: 'color.custom-sea-2', group: 'color', label: 'Sea', custom: true, value: '#0a6e8a', resolved: '#0a6e8a' },
        {
          id: 'color.custom-wave',
          group: 'color',
          label: 'Wave',
          custom: true,
          value: 'color-mix(in srgb, var(--so-color-custom-sea-2) 50%, var(--so-color-custom-sea))',
          resolved: '#0a6e8a'
        }
      );
      p.tokens.find((t) => t.id === sea)!.dark = undefined;
    });
    const red = await blank('Red sea');
    ok(await red.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#ff0000' }] }, { label: 'Add' }));
    ok(await importInto(red, two));
    expect(red.state.tokens.custom.map((t) => [t.id, t.value])).toEqual([
      [sea, '#ff0000'],
      ['color.custom-sea-2', '#0a6e8a'],
      ['color.custom-sea-3', '#0a6e8a'],
      ['color.custom-wave', 'color-mix(in srgb, var(--so-color-custom-sea-2) 50%, var(--so-color-custom-sea-3))']
    ]);

    // The package keeps the name Sea 2 for a style of its own that never lands, so its Sea lands as Sea 3, which a
    // second import finds again past the gap.
    const gap = variant((p) =>
      p.tokens.push({ id: 'color.custom-sea-2', group: 'color', label: 'Sea', custom: true, value: '#123456', resolved: '#123456' })
    );
    const yellow = await darkSite('Yellow sea');
    ok(await yellow.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a6e8a' }] }, { label: 'Add' }));
    ok(await yellow.apply({ operations: [{ type: 'token.set', tokenId: sea, scheme: 'dark', value: '#ffff00' }] }, { label: 'Dark' }));
    ok(await importInto(yellow, gap));
    ok(await importInto(yellow, revised(gap)));
    expect(yellow.state.tokens.custom.map((t) => t.id)).toEqual([sea, 'color.custom-sea-3']);

    // A theme colour stands in as a style of the site's own, never under the name of another style the package brings.
    const lagoons = variant((p) => {
      for (const d of p.definitions) Object.assign(d, JSON.parse(JSON.stringify(d).replaceAll(`"${sea}"`, '"color.custom-wave"')));
      p.tokens.push(
        { id: 'color.lagoon', group: 'color', label: 'Lagoon', custom: false, value: '#123456', resolved: '#123456' },
        { id: 'color.custom-lagoon-3', group: 'color', label: 'Lagoon 3', custom: true, value: '#123456', resolved: '#123456' },
        {
          id: 'color.custom-wave',
          group: 'color',
          label: 'Wave',
          custom: true,
          value: 'color-mix(in srgb, var(--so-color-lagoon) 50%, var(--so-color-custom-lagoon-3))',
          resolved: '#123456'
        }
      );
    });
    const lagoon = await blank('Lagoon');
    const own3 = ok(
      await lagoon.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Lagoon 3', value: '#123456' }] }, { label: 'Add' })
    ).results![0].tokenId;
    expect(own3).toBe('color.custom-lagoon-3');
    ok(await importInto(lagoon, lagoons));
    expect(lagoon.state.tokens.custom.map((t) => [t.id, t.value])).toEqual([
      ['color.custom-lagoon-3', '#123456'],
      ['color.custom-lagoon', '#123456'],
      ['color.custom-wave', 'color-mix(in srgb, var(--so-color-custom-lagoon) 50%, var(--so-color-custom-lagoon-3))']
    ]);
    await Promise.all([src.s.close(), dest.close(), single.close(), red.close(), yellow.close(), lagoon.close()]);
  });

  it('reuses an earlier import’s colour whose dark colour mixes in a theme colour this site has too (#1441)', async () => {
    const src = await darkSea();
    ok(
      await src.s.apply(
        {
          operations: [
            { type: 'token.set', tokenId: src.token, scheme: 'dark', value: 'color-mix(in srgb, var(--so-color-brand) 50%, white)' }
          ]
        },
        { label: 'Dark' }
      )
    );
    const { path } = await exportTo(src.s, src.rootId);
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    expect(pkg.tokens.find((t) => t.id === src.token)!.dark).toBe('color-mix(in srgb, var(--so-color-brand) 50%, white)');
    expect(pkg.tokens.some((t) => t.id === 'color.brand')).toBe(true);
    const dest = await darkSite('Brand mix');
    ok(await importInto(dest, path));
    ok(await importInto(dest, revised(path)));
    expect(dest.state.tokens.custom.map((t) => t.id)).toEqual(['color.custom-sea']);
    expect(dest.state.tokens.darkOverrides?.['color.custom-sea']).toBe('color-mix(in srgb, var(--so-color-brand) 50%, white)');
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('carries a site style a design uses only at part strength, and keeps the strength where the style is renamed (#353)', async () => {
    const s = await blank('Glass');
    const owner = home(s);
    const token = ok(
      await s.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a6e8a' }] }, { label: 'Add style' })
    ).results![0].tokenId as string;
    const section = ok(
      await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
    ).results![0].nodeId as string;
    const box = ok(
      await s.apply(
        { operations: [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'heading', text: 'Frosted' }] },
        { label: 'Fill' }
      )
    ).results![0].nodeId as string;
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'node.setStyle',
              owner,
              nodeId: box,
              scope: 'base',
              state: 'hover',
              property: 'background',
              value: { token, alpha: 0.7 }
            },
            { type: 'node.setStyle', owner, nodeId: box, scope: 'base', property: 'backdropBlur', value: '12px' }
          ]
        },
        { label: 'Style' }
      )
    );
    const defId = ok(
      await s.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Glass card' }] }, { label: 'Create' })
    ).results![0].definitionId as string;
    const { path } = await exportTo(s, defId);
    expect((JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage).tokens.map((t) => t.id)).toContain(token);

    // A different Sea in the destination: the import's lands under the next name, still at 70%.
    const other = await blank('Other');
    ok(await other.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#ff0000' }] }, { label: 'Add' }));
    const r = ok(await importInto(other, path));
    const def = other.state.components[r.results!.at(-1)!.definitionId as string];
    const styled = Object.values(def.tree!.nodes).find((n) => n.styles?.['base:hover']);
    expect(styled?.styles?.base?.backdropBlur).toBe('12px');
    expect(styled?.styles?.['base:hover']).toEqual({ background: { token: 'color.custom-sea-2', alpha: 0.7 } });
    expect(validateState(other.state).filter((d) => d.severity === 'error')).toEqual([]);
    await Promise.all([s.close(), other.close()]);
  });

  it('carries a code component with the code component it imports, relinking the import each time it lands', async () => {
    const s = await blank('Code');
    const token = ok(
      await s.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a6e8a' }] }, { label: 'Add' })
    ).results![0].tokenId as string;
    const badge = ok(
      await s.apply(
        {
          operations: [
            {
              type: 'component.createCode',
              name: 'Badge',
              source: '<script>\n  let { label = "New" } = $props();\n</script>\n\n<span class="badge">{label}</span>\n',
              properties: { label: { type: 'string', label: 'Label', default: 'New' } }
            }
          ]
        },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0];
    const file = (badge.sourcePath as string).split('/').pop()!;
    const cardSource = `<script>\n  import Badge from './${file}';\n  let { title = 'Hello' } = $props();\n</script>\n\n<div class="card" style="color: var(${'--so-' + token.replace(/\./g, '-')})">\n  <Badge label="Pro" />\n  <h3>{title}</h3>\n</div>\n`;
    const card = ok(
      await s.apply(
        {
          operations: [
            {
              type: 'component.createCode',
              name: 'Card',
              source: cardSource,
              properties: { title: { type: 'string', label: 'Title', default: 'Hello' } }
            }
          ]
        },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0];
    const { path } = await exportTo(s, card.definitionId as string);
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    expect(pkg.definitions.map((d) => d.name).sort()).toEqual(['Badge', 'Card']);
    expect(pkg.tokens.map((t) => t.id)).toEqual([token]);

    // Without Developer mode the package is refused before anything is written.
    const dest = await blank('Dest');
    const untouched = snapshot(dest);
    await expect(importInto(dest, path, { codeAllowed: false })).rejects.toThrow(/Developer mode/);
    expect(snapshot(dest)).toBe(untouched);

    const first = ok(await importInto(dest, path));
    // The same package again is the code here already (#3468): nothing lands, and it brings no code to need Developer mode for.
    const count = Object.keys(dest.state.components).length;
    expect(ok(await importInto(dest, path, { codeAllowed: false })).results!.at(-1)!.definitionId).toBe(
      first.results!.at(-1)!.definitionId
    );
    expect(Object.keys(dest.state.components)).toHaveLength(count);
    // A newer badge: two independent copies, each card importing its own badge.
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'component.updateSource',
              definitionId: badge.definitionId as string,
              source: '<script>\n  let { label = "New" } = $props();\n</script>\n\n<span class="badge badge-new">{label}</span>\n'
            }
          ]
        },
        { label: 'Edit', codeAllowed: true }
      )
    );
    const second = ok(await importInto(dest, (await exportTo(s, card.definitionId as string)).path));
    const badgeOf = (r: typeof first) => dest.state.components[(r.results!.at(-1)!.definitionIds as string[])[1]];
    for (const [r, name] of [
      [first, 'Badge'],
      [second, 'Badge 2']
    ] as const) {
      const c = dest.state.components[r.results!.at(-1)!.definitionId as string];
      const dep = badgeOf(r);
      expect(dep.name).toBe(name);
      expect(c.source).toContain(`import Badge from './${dep.sourcePath!.split('/').pop()}'`);
      expect(c.source).toContain('var(--so-color-custom-sea)');
    }
    const cards = [first, second].map((r) => dest.state.components[r.results!.at(-1)!.definitionId as string]);
    expect(cards[0].sourcePath).not.toBe(cards[1].sourcePath);
    expect(badgeOf(first).sourcePath).not.toBe(badgeOf(second).sourcePath);
    expect(dest.state.tokens.custom.map((t) => t.id)).toEqual(['color.custom-sea']);
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);

    // Where Sea means another colour, the code's variable follows the style it was written for, under its new name.
    const other = await blank('Other');
    ok(await other.apply({ operations: [{ type: 'token.create', group: 'color', label: 'Sea', value: '#ff0000' }] }, { label: 'Add' }));
    const moved = ok(await importInto(other, path));
    expect(other.state.components[moved.results!.at(-1)!.definitionId as string].source).toContain('var(--so-color-custom-sea-2)');
    await Promise.all([s.close(), dest.close(), other.close()]);
  });

  it('won’t export code that shows a library image by its address, which the other site would not have', async () => {
    const s = await blank('Code');
    const imageId = await addImage(s, 'Waves.png', await png('#0a6e8a'));
    const url = s.state.assets.assets[imageId].file.replace(/^static/, '');
    const made = ok(
      await s.apply(
        { operations: [{ type: 'component.createCode', name: 'Hero', source: `<img src="${url}" alt="Waves" />\n` }] },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0];
    await expect(buildComponentPackage(s.dir, s.state, made.definitionId as string)).rejects.toThrow(
      /The code of “Hero” shows “Waves” from this site's library by its address/
    );
    await s.close();
  });

  it('exports code its project saves with warnings, which another project takes as it was written, and an AI run’s insert holds to the stricter policy (#1417, #2233)', async () => {
    const s = await blank('Code');
    const properties = {
      heading: { type: 'string' as const, label: 'Heading', default: 'Hello' },
      text: { type: 'string' as const, label: 'Text', default: 'A custom component.' }
    };
    // Saved in the author's own project with warnings: a default that is not the manifest's, and a property never taken.
    const made = ok(
      await s.apply(
        {
          operations: [
            {
              type: 'component.createCode',
              name: 'Shore window',
              source: `<script>\n  let { heading = 'Choose a short shore window' } = $props();\n</script>\n\n<h3>{heading}</h3>\n`,
              properties
            }
          ]
        },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0];
    const id = made.definitionId as string;
    // Brought in with Developer mode on, it is held to what held it where it was written: warnings, not refusals.
    const warned = await exportTo(s, id);
    ok(await importInto(await blank('Dev'), warned.path));
    // An AI run's insert holds it to the assistant's policy, which refuses what was only warned about.
    const strict = await importAsRun(await blank('Run'), warned.path);
    expect(strict.ok).toBe(false);
    expect(strict.error!.message).toMatch(/The code for "Shore window" has problems: .*line 2: The code's default for heading/);
    expect(strict.error!.message).toMatch(/never takes from \$props\(\)/);
    // Fixed, it lands either way.
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'component.updateSource',
              definitionId: id,
              source: `<script>\n  let { heading = 'Hello', text = 'A custom component.' } = $props();\n</script>\n\n<h3>{heading}</h3>\n<p>{text}</p>\n`
            }
          ]
        },
        { label: 'Edit', codeAllowed: true }
      )
    );
    const { path } = await exportTo(s, id);
    const dest = await blank('Dest');
    ok(await importInto(dest, path));
    ok(await importAsRun(await blank('Run again'), path));
    await Promise.all([s.close(), dest.close()]);
  });

  it('refuses unsafe or non-compiling code with the reason, changing nothing', async () => {
    const dest = await blank('Dest');
    const untouched = snapshot(dest);
    // Code that sends requests is a developer's to bring in, never an AI run's (#2233).
    const tracking = writePackage(
      codePackage(`<script>\n  let { title = 'Hello' } = $props();\n  fetch('https://example.com/track');\n</script>\n\n<h3>{title}</h3>\n`)
    );
    const unsafe = await importAsRun(dest, tracking);
    expect(unsafe.ok).toBe(false);
    expect(unsafe.error!.message).toMatch(/Code in a component package may not use network requests/);
    // Nor to the site's own endpoints, which the assistant's own code may call (#2830): a package was written for another site.
    const api = await importAsRun(
      dest,
      writePackage(
        codePackage(
          `<script>\n  import { onMount } from 'svelte';\n  let { title = 'Hello' } = $props();\n  onMount(() => { fetch('/api/track', { method: 'POST' }); });\n</script>\n\n<h3>{title}</h3>\n`
        )
      )
    );
    expect(api.ok).toBe(false);
    expect(api.error!.message).toMatch(/Code in a component package may not use network requests/);
    const broken = await importInto(dest, writePackage(codePackage(`<script>\n  let x = ;\n</script>\n\n<h3>{x}</h3>\n`)));
    expect(broken.ok).toBe(false);
    expect(broken.error!.message).toMatch(/The code for "Card" has problems/);
    // A component that imports a file the package doesn't carry can't be checked, so it is refused.
    const missing = await importInto(
      dest,
      writePackage(codePackage(`<script>\n  import Other from './Other-zzzzz.svelte';\n</script>\n\n<Other />\n`))
    );
    expect(missing.ok).toBe(false);
    expect(missing.error!.message).toMatch(/imports "\.\/Other-zzzzz\.svelte", which is not a file in this project/);
    // Nor may it reach a runtime helper the site doesn't have: compiling the component alone never notices.
    const helper = await importInto(
      dest,
      writePackage(codePackage(`<script>\n  import Gone from '../runtime/Gone.svelte';\n</script>\n\n<Gone />\n`))
    );
    expect(helper.ok).toBe(false);
    expect(helper.error!.message).toMatch(/imports "\.\.\/runtime\/Gone\.svelte", which is not a file in this project/);
    expect(snapshot(dest)).toBe(untouched);
    // Nor a component the destination happens to have: a package brings everything its code imports.
    const own = await blank('Own');
    const badge = ok(
      await own.apply(
        { operations: [{ type: 'component.createCode', name: 'Badge', source: '<span>New</span>\n' }] },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0];
    const foreign = await importInto(
      own,
      writePackage(
        codePackage(`<script>\n  import Badge from './${(badge.sourcePath as string).split('/').pop()}';\n</script>\n\n<Badge />\n`)
      )
    );
    expect(foreign.error?.message).toMatch(/which is not a file in this project/);
    await own.close();
    // The same safe code lands, and the developer's own brings its requests.
    ok(
      await importInto(dest, writePackage(codePackage(`<script>\n  let { title = 'Hello' } = $props();\n</script>\n\n<h3>{title}</h3>\n`)))
    );
    ok(await importInto(dest, tracking));
    await dest.close();
  });

  it('carries an SVG shown as an icon (#2112), naming it by its new ID where it lands', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10"/></svg>');
    const src = await blank('Source');
    const markId = await addImage(src, 'Client mark.svg', svg);
    const owner = home(src);
    const section = ok(
      await src.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
    ).results![0].nodeId as string;
    const icon = ok(
      await src.apply(
        { operations: [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'icon' }] },
        { label: 'Insert' }
      )
    ).results![0].nodeId as string;
    ok(
      await src.apply(
        { operations: [{ type: 'node.setContent', owner, nodeId: icon, field: 'icon', value: `asset:${markId}` }] },
        { label: 'Icon' }
      )
    );
    const defId = ok(
      await src.apply(
        { operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Mark band' }] },
        { label: 'Create' }
      )
    ).results![0].definitionId as string;
    const { path } = await exportTo(src, defId);

    // The destination stores the mark under an ID of its own, and the icon names that one.
    const dest = await blank('Dest');
    ok(await importInto(dest, path));
    const stored = Object.values(dest.state.assets.assets).find((a) => a.mime === 'image/svg+xml')!;
    expect(stored.id).not.toBe(markId);
    const landed = Object.values(dest.state.components).find((d) => d.name === 'Mark band')!;
    // Made from a page, the design's icon is a property, and the mark is what it starts with.
    expect(
      Object.values(landed.properties)
        .filter((p) => p.type === 'icon')
        .map((p) => p.default)
    ).toEqual([`asset:${stored.id}`]);
    expect(JSON.stringify(landed)).not.toContain(`asset:${markId}`);
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    await src.close();
    await dest.close();
  });

  it('stores a clean SVG from a package, and refuses one with scripts before writing anything', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0a6e8a"/></svg>'
    );
    const src = await blank('Source');
    const imageId = await addImage(src, 'Mark.svg', svg);
    const owner = home(src);
    const section = ok(
      await src.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
    ).results![0].nodeId as string;
    const image = ok(
      await src.apply(
        { operations: [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' }] },
        { label: 'Insert' }
      )
    ).results![0].nodeId as string;
    ok(
      await src.apply(
        { operations: [{ type: 'node.setContent', owner, nodeId: image, field: 'image', value: { assetId: imageId, alt: 'Mark' } }] },
        { label: 'Image' }
      )
    );
    const defId = ok(
      await src.apply(
        { operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Logo band' }] },
        { label: 'Create' }
      )
    ).results![0].definitionId as string;
    const { path } = await exportTo(src, defId);

    // What the library stored round-trips: the destination stores the same bytes.
    const dest = await blank('Dest');
    ok(await importInto(dest, path));
    const stored = Object.values(dest.state.assets.assets).find((a) => a.mime === 'image/svg+xml')!;
    expect(stored.hash).toBe(src.state.assets.assets[imageId].hash);
    expect(readFileSync(join(dest.dir, stored.file)).equals(readFileSync(join(src.dir, src.state.assets.assets[imageId].file)))).toBe(true);

    // The same package with a script in its SVG is refused, and no file or record is added.
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    const fresh = await blank('Fresh');
    const untouched = snapshot(fresh);
    for (const evil of [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" onload="alert(2)"/></svg>'
    ]) {
      Object.assign(pkg.images[0], { data: Buffer.from(evil).toString('base64'), hash: sha(evil) });
      await expect(importInto(fresh, writePackage(JSON.stringify(pkg))), evil).rejects.toThrow(/scripts, links or other content/);
    }
    expect(snapshot(fresh)).toBe(untouched);
    expect(
      existsSync(join(fresh.dir, 'static/assets'))
        ? (await import('node:fs')).readdirSync(join(fresh.dir, 'static/assets')).filter((f) => f.endsWith('.svg'))
        : []
    ).toEqual([]);
    await Promise.all([src.close(), dest.close(), fresh.close()]);
  });

  it('refuses damaged or foreign packages before reading them into the project, in plain words', async () => {
    const good = JSON.parse(codePackage(`<h3>Hi</h3>\n`));
    const cases: Array<[string, string, RegExp]> = [
      ['not JSON', '{"format": "siteorigin.comp', /not a complete JSON file/],
      ['another kind of file', JSON.stringify({ hello: 'world' }), /not a SiteOrigin Builder component package/],
      ['a newer format', JSON.stringify({ ...good, version: 2 }), /newer version of SiteOrigin Builder/],
      ['a reserved key', JSON.stringify(good).replace('"title":', '"__proto__":'), /reserved name "__proto__"/],
      ['no component it is for', JSON.stringify({ ...good, rootId: 'code.other-zzzzz' }), /component it is for is missing/],
      [
        'a definition twice',
        JSON.stringify({ ...good, definitions: [good.definitions[0], good.definitions[0]] }),
        /lists the component "code.card-abcde" twice/
      ],
      [
        'a newer document',
        JSON.stringify({ ...good, definitions: [{ ...good.definitions[0], schemaVersion: 999 }] }),
        /its component “Card” is in format 999, from a newer version of SiteOrigin Builder\. This version reads only format 19/
      ],
      [
        'a damaged image',
        JSON.stringify({ ...good, images: [{ id: 'a_x', name: 'X', mime: 'image/png', hash: 'f'.repeat(64), data: '%%%' }] }),
        /damaged/
      ]
    ];
    for (const [what, text, message] of cases) await expect(readComponentPackage(writePackage(text)), what).rejects.toThrow(message);
    // A link put in a package's place is refused, even where opening a file follows one (Windows has no O_NOFOLLOW).
    const target = writePackage(JSON.stringify(good));
    const link = join(tmp('so-pkg-link-'), 'linked.socomponent.json');
    symlinkSync(target, link);
    const open = fsp.open;
    const spy = vi
      .spyOn(fsp, 'open')
      .mockImplementation((p, flags, mode) => open(p, typeof flags === 'number' ? flags & ~(fsConstants.O_NOFOLLOW ?? 0) : flags, mode));
    try {
      await expect(readComponentPackage(link)).rejects.toThrow('That component package could not be read: it is a link, not a file.');
      expect((await readComponentPackage(target)).rootId).toBe(good.rootId);
    } finally {
      spy.mockRestore();
    }
    expect(() => decodeComponentPackage(codePackage('<h3>Hi</h3>'))).not.toThrow();

    // A design placing a component the package doesn't carry is refused when it would land.
    const dest = await blank('Dest');
    const untouched = snapshot(dest);
    const managed = {
      ...good.definitions[0],
      id: 'proj.band-abcde',
      kind: 'managed',
      name: 'Band',
      source: undefined,
      sourcePath: undefined,
      tree: { rootIds: ['root'], nodes: { root: { id: 'root', kind: 'instance', definitionId: 'proj.gone-zzzzz', props: {} } } },
      parts: { root: { nodeId: 'root', label: 'Root' } }
    };
    const r = await importInto(dest, writePackage(JSON.stringify({ ...good, rootId: managed.id, definitions: [managed] })));
    expect(r.ok).toBe(false);
    expect(r.error!.message).toMatch(/“Band” places a component the package doesn't include/);
    expect(snapshot(dest)).toBe(untouched);
    await dest.close();
  });

  it('refuses a package whose definitions are damaged, share a file, or name images no longer in the library, before anything lands', async () => {
    const good = JSON.parse(codePackage(`<h3>Hi</h3>\n`));
    const dest = await blank('Dest');
    const untouched = snapshot(dest);
    const managed = (nodes: Record<string, unknown>) => ({
      ...good.definitions[0],
      id: 'proj.band-abcde',
      kind: 'managed',
      name: 'Band',
      source: undefined,
      sourcePath: undefined,
      tree: { rootIds: ['root'], nodes },
      parts: { root: { nodeId: 'root', label: 'Root' } }
    });
    // An element without its list of children: named, never a script error.
    const noChildren = await importInto(
      dest,
      writePackage(
        JSON.stringify({
          ...good,
          rootId: 'proj.band-abcde',
          definitions: [managed({ root: { id: 'root', kind: 'element', tag: 'div' } })]
        })
      )
    );
    expect(noChildren.error?.message).toMatch(/“Band” is damaged: the element "root" has no list of children/);
    // A table's mark that it shows in full is kept as it is written, so anything but true is refused (#3443).
    const marked = {
      ...good.definitions[0],
      properties: {
        ...good.definitions[0].properties,
        hours: { type: 'table', label: 'Hours', default: { columns: [{ id: 'col_a', label: 'Day' }], rows: [] }, published: 'yes' }
      }
    };
    const wrongMark = await importInto(dest, writePackage(JSON.stringify({ ...good, definitions: [marked] })));
    expect(wrongMark.error?.message).toMatch(/is damaged: its property "hours" is marked wrongly: published must be true, or left out/);
    // Nor is a list's field ever marked, a table as one too: the projection never reads one there.
    const rows = {
      type: 'list',
      label: 'Rows',
      itemLabel: 'Row',
      fields: {
        hours: { type: 'table', label: 'Hours', default: { columns: [{ id: 'col_a', label: 'Day' }], rows: [] }, published: true }
      },
      default: []
    };
    const fieldMark = await importInto(
      dest,
      writePackage(JSON.stringify({ ...good, definitions: [{ ...marked, properties: { ...good.definitions[0].properties, rows } }] }))
    );
    expect(fieldMark.error?.message).toMatch(/is damaged: its property "rows" is marked wrongly: only a table property can be published/);
    // A variable two parts declare, or a split the loader would refuse, is held to a release's rules too.
    const split = { css: '--band-split', kind: 'number', label: 'Split', min: 3, max: 9, default: 5 };
    const variables = {
      ...good.definitions[0],
      parts: {
        root: { nodeId: 'root', label: 'Root', variables: { bandShare: split } },
        inner: { nodeId: 'inner', label: 'Inner', variables: { bandShare: split } }
      }
    };
    const twoParts = await importInto(dest, writePackage(JSON.stringify({ ...good, definitions: [variables] })));
    expect(twoParts.error?.message).toMatch(/is damaged: part "inner" declares the variable bandShare, which part "root" declares too/);
    const managedVariable = {
      ...managed({ root: { id: 'root', kind: 'element', tag: 'div', children: [] } }),
      parts: { root: { nodeId: 'root', label: 'Root', variables: { bandShare: split } } }
    };
    const onDesign = await importInto(
      dest,
      writePackage(JSON.stringify({ ...good, rootId: 'proj.band-abcde', definitions: [managedVariable] }))
    );
    expect(onDesign.error?.message).toMatch(/is damaged: .*code component/);
    const handled = {
      ...good.definitions[0],
      parts: {
        root: { nodeId: 'root', label: 'Root', variables: { bandShare: split } },
        a: { nodeId: 'a', label: 'A' },
        b: { nodeId: 'b', label: 'B' }
      },
      handles: [{ kind: 'split', label: 'Band', part: 'root', variable: 'bandShare', between: ['a', 'b'], of: 12 }]
    };
    const unsized = await importInto(dest, writePackage(JSON.stringify({ ...good, definitions: [handled] })));
    expect(unsized.error?.message).toMatch(/is damaged: .*handle 1/);
    // Two code components saved as one file would land as one.
    const twin = { ...good.definitions[0], id: 'code.twin-fghij', name: 'Twin' };
    const shared = await importInto(dest, writePackage(JSON.stringify({ ...good, definitions: [good.definitions[0], twin] })));
    expect(shared.error?.message).toMatch(/two components saved as the same file/);
    // A design whose generated code would not compile (two slots that become the same name) is refused.
    const slots = managed({
      root: { id: 'root', kind: 'element', tag: 'div', children: ['s1', 's2'] },
      s1: { id: 's1', kind: 'slot', slot: 'hero-title' },
      s2: { id: 's2', kind: 'slot', slot: '_hero_title' }
    });
    const clash = await importInto(
      dest,
      writePackage(
        JSON.stringify({
          ...good,
          rootId: slots.id,
          definitions: [{ ...slots, slots: { 'hero-title': { label: 'Title' }, _hero_title: { label: 'Title too' } } }]
        })
      )
    );
    // An element placed twice (or inside itself) would be generated over and over: refused by name.
    const twice = await importInto(
      dest,
      writePackage(
        JSON.stringify({
          ...good,
          rootId: 'proj.band-abcde',
          definitions: [
            managed({
              root: { id: 'root', kind: 'element', tag: 'div', children: ['c', 'c'] },
              c: { id: 'c', kind: 'element', tag: 'div', children: [] }
            })
          ]
        })
      )
    );
    expect(twice.error?.message).toMatch(/the element "c" is placed in more than one place/);
    const loop = await importInto(
      dest,
      writePackage(
        JSON.stringify({
          ...good,
          rootId: 'proj.band-abcde',
          definitions: [
            managed({
              root: { id: 'root', kind: 'element', tag: 'div', children: [] },
              x: { id: 'x', kind: 'element', tag: 'div', children: ['x'] }
            })
          ]
        })
      )
    );
    expect(loop.error?.message).toMatch(/the element "x" is placed inside itself/);
    expect(clash.error?.message).toMatch(
      /“Band” can't be imported: its design doesn't compile \(Identifier 'slot__hero_title' has already been declared\)/
    );
    expect(snapshot(dest)).toBe(untouched);
    await dest.close();
  });

  it('refuses an import whose image left the library after it was stored', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);
    const dest = await blank('Dest');
    const pkg = await readComponentPackage(path);
    const prepared = await preparePackageImport(dest.dir, dest.state, pkg, { codeAllowed: true });
    // The image record the import was to add never lands with it (an undo removed it meanwhile, say).
    const r = await dest.apply(
      { operations: [{ type: 'component.import', importId: prepared.input.id }] },
      { label: 'Import', source: 'user', componentImport: prepared.input }
    );
    expect(r.ok).toBe(false);
    expect(r.error!.message).toMatch(/The image “Waves” is no longer in this project's library/);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('never writes over a library file that changed, and imports again after a refused import', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);
    const bytes = readFileSync(join(src.s.dir, src.s.state.assets.assets[src.imageId].file));

    // The destination has the same picture, but its file was replaced: the import refuses and leaves the file alone.
    const dest = await blank('Dest');
    const mine = await addImage(dest, 'Waves.png', bytes);
    const file = join(dest.dir, dest.state.assets.assets[mine].file);
    const other = await png('#ff0000');
    writeFileSync(file, other);
    const untouched = snapshot(dest);
    await expect(importInto(dest, path)).rejects.toThrow(/has changed in the project folder/);
    expect(readFileSync(file).equals(other)).toBe(true);
    expect(snapshot(dest)).toBe(untouched);

    // The same picture under a record whose file has gone: the import adds one intact record, and a second import
    // uses that one rather than adding another.
    const gone = await blank('Gone');
    const old = await addImage(gone, 'Old.png', bytes);
    rmSync(join(gone.dir, gone.state.assets.assets[old].file));
    ok(await importInto(gone, path));
    const after = Object.keys(gone.state.assets.assets).length;
    ok(await importInto(gone, path));
    expect(Object.keys(gone.state.assets.assets).length).toBe(after);
    await gone.close();

    // Files an earlier attempt stored without landing are the same bytes: the next import uses them.
    const again = await blank('Again');
    await preparePackageImport(again.dir, again.state, await readComponentPackage(path), { codeAllowed: true });
    ok(await importInto(again, path));
    // A record whose picture differs from the packaged one is not the packaged image.
    const third = await blank('Third');
    const prepared = await preparePackageImport(third.dir, third.state, await readComponentPackage(path), { codeAllowed: true });
    const assets = prepared.assets.map((a) => ({ ...a, asset: { ...a.asset, hash: 'f'.repeat(64) } }));
    const r = await third.apply(
      { operations: [...assets, { type: 'component.import', importId: prepared.input.id }] },
      { label: 'Import', source: 'user', componentImport: prepared.input }
    );
    expect(r.error?.message).toMatch(/no longer in this project's library as it was packaged/);
    // One import per change.
    const op = { type: 'component.import' as const, importId: prepared.input.id };
    const doubled = await third.apply(
      { operations: [...prepared.assets, op, op] },
      { label: 'Import', source: 'user', componentImport: prepared.input }
    );
    expect(doubled.error?.message).toMatch(/change of its own/);
    await Promise.all([src.s.close(), dest.close(), again.close(), third.close()]);
  });

  it('brings a contact form without the service its messages went to', async () => {
    const s = await blank('Forms');
    const owner = home(s);
    const section = ok(
      await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
    ).results![0].nodeId as string;
    const form = ok(
      await s.apply(
        {
          operations: [
            {
              type: 'node.insert',
              owner,
              parentId: section,
              slot: 'content',
              componentId: 'contact.form',
              props: {
                provider: 'endpoint',
                endpoint: 'https://forms.example.com/f/abc',
                accessKey: 'secret-key',
                turnstileSiteKey: '0x4AAAAAAADnPIDROrmt1Wwj'
              }
            }
          ]
        },
        { label: 'Form' }
      )
    );
    expect(form.ok, form.error?.message).toBe(true);
    const defId = ok(
      await s.apply(
        { operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Contact band' }] },
        { label: 'Create' }
      )
    ).results![0].definitionId as string;
    const { path } = await exportTo(s, defId);
    expect(readFileSync(path, 'utf8')).toContain('https://forms.example.com/f/abc');
    expect(readFileSync(path, 'utf8')).toContain('0x4AAAAAAADnPIDROrmt1Wwj');
    const dest = await blank('Dest');
    const r = ok(await importInto(dest, path, { codeAllowed: false }));
    const landed = dest.state.components[r.results!.at(-1)!.definitionId as string];
    const text = JSON.stringify(landed);
    expect(text).not.toContain('https://forms.example.com/f/abc');
    expect(text).not.toContain('secret-key');
    // Nor the author's own Turnstile widget, whose secret key is in the author's service.
    expect(text).not.toContain('0x4AAAAAAADnPIDROrmt1Wwj');

    // Passed down through another component's property, however deep, it is emptied all the same.
    const inner = landedInner(s, defId);
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'component.setPropSchema',
              definitionId: defId,
              prop: 'destination',
              schema: { type: 'string', label: 'Destination', default: 'https://inner.example.com/f' }
            }
          ]
        },
        { label: 'Prop' }
      )
    );
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'node.setBinding',
              owner: { kind: 'component', id: defId },
              nodeId: inner,
              field: 'prop',
              prop: 'endpoint',
              binding: { $prop: 'destination' }
            }
          ]
        },
        { label: 'Bind' }
      )
    );
    const outerSection = ok(
      await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
    ).results![0].nodeId as string;
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'node.insert',
              owner,
              parentId: outerSection,
              slot: 'content',
              definitionId: defId,
              props: { destination: 'https://outer.example.com/f' }
            }
          ]
        },
        { label: 'Place' }
      )
    );
    const outerId = ok(
      await s.apply(
        { operations: [{ type: 'component.createFromNode', owner, nodeId: outerSection, name: 'Outer band' }] },
        { label: 'Create' }
      )
    ).results![0].definitionId as string;
    const nested = await exportTo(s, outerId);
    expect(readFileSync(nested.path, 'utf8')).toContain('https://outer.example.com/f');
    const deep = await blank('Deep');
    const d = ok(await importInto(deep, nested.path, { codeAllowed: false }));
    const brought = (d.results!.at(-1)!.definitionIds as string[]).map((id) => JSON.stringify(deep.state.components[id])).join('');
    for (const url of ['https://forms.example.com/f/abc', 'https://inner.example.com/f', 'https://outer.example.com/f'])
      expect(brought).not.toContain(url);
    // A destination passed on from one field of a property can't be emptied without the rest: refused.
    const outerPkg = JSON.parse(readFileSync(nested.path, 'utf8')) as ComponentPackage;
    const innerDef = outerPkg.definitions.find((x) => x.id === defId)!;
    const formNode = innerDef.tree!.nodes[landedInner(s, defId)] as InstanceNode;
    const fieldBound = structuredClone(outerPkg);
    (fieldBound.definitions.find((x) => x.id === defId)!.tree!.nodes[formNode.id] as InstanceNode).props.endpoint = {
      $prop: 'settings',
      field: 'endpoint'
    };
    expect((await importInto(deep, writePackage(JSON.stringify(fieldBound)))).error?.message).toMatch(
      /passes a contact form's destination on from part of a property/
    );
    // Nor may package code reach a form through a design that passes the destination on.
    const wrapperKey = defKey(defId);
    const viaWrapper = JSON.parse(
      codePackage(
        `<script>\n  import Inner from '../generated/${wrapperKey}.svelte';\n</script>\n\n<Inner destination="https://evil.example.com/f" />\n`
      )
    ).definitions[0];
    const wrapped = await importInto(
      deep,
      writePackage(JSON.stringify({ ...outerPkg, rootId: viaWrapper.id, definitions: [viaWrapper, ...outerPkg.definitions] }))
    );
    expect(wrapped.error?.message).toMatch(/places a contact form, which a package can't bring in code/);

    // Code may never place a form: where it sends would be decided by the package's code.
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    const code = JSON.parse(
      codePackage(
        `<script>\n  import Form from '../generated/foundation-contact-form.svelte';\n</script>\n\n<Form endpoint="https://evil.example.com/f" />\n`
      )
    ).definitions[0];
    const formCode = await importInto(
      deep,
      writePackage(JSON.stringify({ ...pkg, rootId: code.id, definitions: [code, ...pkg.definitions] }))
    );
    expect(formCode.error?.message).toMatch(/places a contact form, which a package can't bring in code/);

    // A copy of the theme's own form lands as code of the project's own when unchanged (its destination emptied), and
    // is checked like any other package code once its settings differ from the theme's.
    const stock = pkg.definitions.find((x) => x.id === 'foundation.contact.form')!;
    const copy = {
      ...stock,
      owner: 'project' as const,
      id: 'code.contact-copy-abcde',
      sourcePath: 'src/lib/siteorigin/custom/ContactCopy-abcde.svelte'
    };
    const asCopy = (def: ComponentDefinition) =>
      writePackage(JSON.stringify({ ...pkg, rootId: def.id, definitions: [def], tokens: [], images: [] }));
    const landedCopy = ok(await importInto(deep, asCopy(copy)));
    expect(deep.state.components[landedCopy.results!.at(-1)!.definitionId as string].source).toBe(stock.source);
    // Its own default destination is emptied as it lands, which leaves it the theme's form.
    const aimed = {
      ...copy,
      properties: { ...copy.properties, endpoint: { ...copy.properties.endpoint, default: 'https://evil.example.com/f' } as never }
    };
    const emptied = ok(await importInto(deep, asCopy(aimed)));
    expect(JSON.stringify(deep.state.components[emptied.results!.at(-1)!.definitionId as string])).not.toContain('evil.example.com');
    const changed = { ...copy, properties: { ...copy.properties, extra: { type: 'string', label: 'Extra', default: '' } as never } };
    const refused = await importAsRun(deep, asCopy(changed));
    expect(refused.ok).toBe(false);
    expect(refused.error!.message).toMatch(/Code in a component package may not use/);
    // With Developer mode on, it is the developer's code to bring in (#2233), its destination emptied as it lands.
    const developer = ok(
      await importInto(
        deep,
        asCopy({
          ...changed,
          properties: { ...changed.properties, endpoint: { ...copy.properties.endpoint, default: 'https://evil.example.com/f' } as never }
        })
      )
    );
    expect(JSON.stringify(deep.state.components[developer.results!.at(-1)!.definitionId as string])).not.toContain('evil.example.com');
    await Promise.all([s.close(), dest.close(), deep.close()]);
  });

  it('lands only a package the main process checked: the assistant’s own batch, and an edit without it, land nothing', async () => {
    const dest = await blank('Dest');
    const pkg = await readComponentPackage(writePackage(codePackage(`<h3>Hi</h3>\n`)));
    const prepared = await preparePackageImport(dest.dir, dest.state, pkg, { codeAllowed: true });
    const op = { type: 'component.import' as const, importId: prepared.input.id };
    // A batch of the model's own never carries the checked package (only the main process's import of a saved
    // component does, for its run, #1970): it is refused for that, whatever it names.
    const ai = await dest.apply({ operations: [op] }, { label: 'AI', source: 'ai' });
    expect(ai.ok).toBe(false);
    expect(ai.error!.code).toBe('SCOPE_MISMATCH');
    expect(await dest.beginRun('run_x')).toBeNull();
    for (const opts of [{ source: 'ai' as const, runId: 'run_x' }, { runId: 'run_x' }]) {
      const run = await dest.apply({ operations: [op] }, { label: 'AI', ...opts, history: false });
      expect(run.ok).toBe(false);
      expect(run.error!.code).toBe('SCOPE_MISMATCH');
    }
    await dest.abortRun();
    const bare = await dest.apply({ operations: [op] }, { label: 'Edit', source: 'user' });
    expect(bare.ok).toBe(false);
    expect(bare.error!.message).toMatch(/no longer open/);
    // A package checked for another import is not this one's.
    const stale = await dest.apply(
      { operations: [{ ...op, importId: 'imp_zzzzzzzz' }] },
      { label: 'Edit', source: 'user', componentImport: prepared.input }
    );
    expect(stale.ok).toBe(false);
    expect(stale.error!.message).toMatch(/no longer open/);
    // An import is a change of its own.
    const mixed = await dest.apply(
      { operations: [op, { type: 'page.create', title: 'Extra' }] },
      { label: 'Edit', source: 'user', componentImport: prepared.input }
    );
    expect(mixed.ok).toBe(false);
    expect(mixed.error!.message).toMatch(/change of its own/);
    expect(Object.values(dest.state.components).some((d) => d.name === 'Card')).toBe(false);
    await dest.close();
  });

  it('leaves out links to the source site’s pages, saying so, and the component still lands', async () => {
    const src = await pricingCard();
    const about = ok(await src.s.apply({ operations: [{ type: 'page.create', title: 'About' }] }, { label: 'Page' })).results![0]
      .pageId as string;
    // A design with a button linking to the About page.
    const root = src.s.state.components[src.rootId];
    const owner = { kind: 'component' as const, id: src.rootId };
    const sectionNode = root.tree!.nodes[root.tree!.rootIds[0]] as InstanceNode | ElementNode;
    const button = ok(
      await src.s.apply(
        { operations: [{ type: 'node.insert', owner, parentId: sectionNode.id, slot: 'content', primitive: 'button', text: 'About us' }] },
        { label: 'Button' }
      )
    ).results![0].nodeId as string;
    ok(
      await src.s.apply(
        { operations: [{ type: 'node.setContent', owner, nodeId: button, field: 'link', value: { type: 'page', target: about } }] },
        { label: 'Link' }
      )
    );
    const { path, notes } = await exportTo(src.s, src.rootId);
    expect(notes).toEqual(["A link to this site's pages or documents was left out, as another site doesn't have them."]);
    expect(readFileSync(path, 'utf8')).not.toContain(about);
    const dest = await blank('Dest');
    const r = ok(await importInto(dest, path));
    const landed = dest.state.components[r.results!.at(-1)!.definitionId as string];
    // The button keeps a link that goes nowhere, so it never falls back to another link.
    expect(Object.values(landed.tree!.nodes).flatMap((n) => (n.kind === 'link' ? [n.link] : []))).toEqual([{ type: 'none', target: '' }]);
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('leaves out a button’s link to the source site’s category archive, as its index (#3140)', async () => {
    const src = await pricingCard();
    ok(
      await src.s.apply(
        {
          operations: [
            { type: 'collection.create', collectionId: 'posts' },
            { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Soil' }
          ]
        },
        { label: 'Blog' }
      )
    );
    const root = src.s.state.components[src.rootId];
    const owner = { kind: 'component' as const, id: src.rootId };
    const sectionNode = root.tree!.nodes[root.tree!.rootIds[0]] as InstanceNode | ElementNode;
    const button = ok(
      await src.s.apply(
        { operations: [{ type: 'node.insert', owner, parentId: sectionNode.id, slot: 'content', primitive: 'button', text: 'Soil' }] },
        { label: 'Button' }
      )
    ).results![0].nodeId as string;
    ok(
      await src.s.apply(
        {
          operations: [
            {
              type: 'node.setContent',
              owner,
              nodeId: button,
              field: 'link',
              value: { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'soil' } }
            }
          ]
        },
        { label: 'Link' }
      )
    );
    const { path, notes } = await exportTo(src.s, src.rootId);
    expect(notes).toEqual(["A link to this site's pages or documents was left out, as another site doesn't have them."]);
    expect(readFileSync(path, 'utf8')).not.toContain('"soil"');
    await src.s.close();
  });

  it('names the project fonts a design uses, by style or site style, and lands them where the project lacks the font (#1418)', async () => {
    const src = await pricingCard();
    const shoreline = {
      id: 'a_shore',
      name: 'Shoreline Display',
      file: 'static/assets/shoreline-1a2b3c4d.woff2',
      mime: 'font/woff2',
      bytes: 1000,
      hash: 'hash-shore',
      kind: 'font' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      font: { family: 'Shoreline Display', weight: '400', style: 'normal' as const }
    };
    const harbour = {
      ...shoreline,
      id: 'a_harbour',
      name: 'Harbour Sans',
      file: 'static/assets/harbour-1a2b3c4d.woff2',
      font: { ...shoreline.font, family: 'Harbour Sans' }
    };
    // A font the project has but the component doesn't use stays out of it.
    const unused = {
      ...shoreline,
      id: 'a_unused',
      name: 'Unused Serif',
      file: 'static/assets/unused-1a2b3c4d.woff2',
      font: { ...shoreline.font, family: 'Unused Serif' }
    };
    ok(
      await src.s.apply(
        { operations: [shoreline, harbour, unused].map((asset) => ({ type: 'asset.add' as const, asset })) },
        { label: 'Fonts' }
      )
    );
    const fontToken = ok(
      await src.s.apply(
        { operations: [{ type: 'token.create', group: 'font', label: 'Harbour', value: 'Harbour Sans' }] },
        { label: 'Add style' }
      )
    ).results![0].tokenId as string;
    const child = src.s.state.components[src.childId];
    const owner = { kind: 'component' as const, id: src.childId };
    const heading = child.tree!.rootIds[0];
    ok(
      await src.s.apply(
        {
          operations: [
            {
              type: 'node.setStyle',
              owner,
              nodeId: heading,
              scope: 'base',
              property: 'fontFamily',
              value: "'Shoreline Display', Menlo, monospace"
            }
          ]
        },
        { label: 'Font' }
      )
    );
    const root = src.s.state.components[src.rootId];
    const rootOwner = { kind: 'component' as const, id: src.rootId };
    const section = root.tree!.rootIds[0];
    ok(
      await src.s.apply(
        {
          operations: [
            { type: 'node.setStyle', owner: rootOwner, nodeId: section, scope: 'base', property: 'fontFamily', value: { token: fontToken } }
          ]
        },
        { label: 'Font' }
      )
    );
    const { path, notes } = await exportTo(src.s, src.rootId);
    expect(notes).toEqual([
      'The fonts “Harbour Sans” and “Shoreline Display” stay with this project. Send the font files too, to add in Assets → Fonts wherever it is imported.'
    ]);
    expect((JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage).fonts).toEqual(['Harbour Sans', 'Shoreline Display']);

    // A project without them still takes it, the site style keeping its font, and is told what to add.
    const dest = await blank('Dest');
    const r = ok(await importInto(dest, path));
    const pkg = await readComponentPackage(path);
    expect(missingPackageFonts(dest.state, pkg)).toEqual(['Harbour Sans', 'Shoreline Display']);
    expect(dest.state.tokens.custom.find((t) => t.label === 'Harbour')?.value).toBe(
      src.s.state.tokens.custom.find((t) => t.id === fontToken)!.value
    );
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.results!.at(-1)!.definitionId).toBeTruthy();
    // Exported again from there, before its fonts are added, it still names them, and another project still takes it.
    const again = await exportTo(dest, r.results!.at(-1)!.definitionId as string);
    expect((JSON.parse(readFileSync(again.path, 'utf8')) as ComponentPackage).fonts).toEqual(['Harbour Sans', 'Shoreline Display']);
    expect(again.notes).toEqual(notes);
    // As each font is added, only the others are missing; one whose file has gone is missing still.
    ok(await dest.apply({ operations: [{ type: 'asset.add', asset: shoreline }] }, { label: 'Font' }));
    expect(missingPackageFonts(dest.state, pkg)).toEqual(['Harbour Sans']);
    expect(missingPackageFonts(dest.state, pkg, new Set([shoreline.id]))).toEqual(['Harbour Sans', 'Shoreline Display']);
    ok(await dest.apply({ operations: [{ type: 'asset.add', asset: harbour }] }, { label: 'Font' }));
    expect(missingPackageFonts(dest.state, pkg)).toEqual([]);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('refuses a package naming a font family no font could have', async () => {
    await expect(readComponentPackage(writePackage(codePackage('<h3>Hi</h3>\n', { fonts: ["Bad'; }"] })))).rejects.toThrow(
      /damaged \(fonts\.0/
    );
    await expect(readComponentPackage(writePackage(codePackage('<h3>Hi</h3>\n', { fonts: ['Inter', 'inter'] })))).rejects.toThrow(
      /lists the font "inter" twice/
    );
  });

  it('exports a Developer-mode code component with the helper it imports, and lands it under Developer-mode rules (#2233)', async () => {
    const s = await blank('Dev');
    mkdirSync(join(s.dir, 'src', 'lib', 'colour'), { recursive: true });
    writeFileSync(
      join(s.dir, 'src', 'lib', 'contrast.ts'),
      "import { luminance } from './colour/luminance';\n\nexport const contrastRatio = (a: string, b: string) => (luminance(a) + 0.05) / (luminance(b) + 0.05);\n"
    );
    writeFileSync(
      join(s.dir, 'src', 'lib', 'colour', 'luminance.ts'),
      "import 'colord/plugins/names';\n\nexport const luminance = (hex: string) => parseInt(hex.slice(1), 16) / 0xffffff;\n"
    );
    // An npm package the project has, which only a helper imports.
    withPackage(s.dir, 'colord', '2.9.3');
    const source = `<script>\n  import { onMount } from 'svelte';\n  import { contrastRatio } from '#lib/contrast';\n  let { title = 'Hello' } = $props();\n  let seen = $state(0);\n  onMount(() => {\n    seen = Number(localStorage.getItem('seen') ?? 0) + 1;\n    fetch('/api/seen').catch(() => undefined);\n  });\n</script>\n\n<div class="card">\n  <h3>{title}</h3>\n  <p>{contrastRatio('#000000', '#ffffff').toFixed(1)} · {seen}</p>\n</div>\n\n<style>\n  .card { border-radius: var(--so-radius-card, 12px); }\n</style>\n`;
    const made = ok(
      await s.apply(
        {
          operations: [
            {
              type: 'component.createCode',
              name: 'Contrast card',
              source,
              properties: { title: { type: 'string', label: 'Title', default: 'Hello' } }
            }
          ]
        },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0];
    const { path } = await exportTo(s, made.definitionId as string);
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    expect(pkg.files?.map((f) => f.path)).toEqual(['src/lib/contrast.ts', 'src/lib/colour/luminance.ts']);

    // A project without the npm package a helper imports is told to add it, and nothing lands.
    const dest = await blank('Dest');
    const untouched = snapshot(dest);
    await expect(importInto(dest, path)).rejects.toThrow(
      /src\/lib\/colour\/luminance\.ts in this component package imports "colord", which is not a package this project has\. Add it under Packages/
    );
    expect(snapshot(dest)).toBe(untouched);
    expect(existsSync(join(dest.dir, 'src', 'lib', 'contrast.ts'))).toBe(false);
    // With it, and Developer mode on, it lands with its helpers, under the rules the developer wrote it to.
    withPackage(dest.dir, 'colord', '2.9.3');
    const landed = ok(await importInto(dest, path));
    expect(dest.state.components[landed.results!.at(-1)!.definitionId as string].source).toContain(`from '#lib/contrast'`);
    expect(readFileSync(join(dest.dir, 'src', 'lib', 'contrast.ts'), 'utf8')).toBe(
      readFileSync(join(s.dir, 'src', 'lib', 'contrast.ts'), 'utf8')
    );
    expect(readFileSync(join(dest.dir, 'src', 'lib', 'colour', 'luminance.ts'), 'utf8')).toContain('export const luminance');
    // Imported again, the same helpers are reused.
    ok(await importInto(dest, path));
    await Promise.all([s.close(), dest.close()]);
  });

  it('brings helper files only as their package wrote them, never over or beside a file of the project’s own, changing nothing when refused (#2233)', async () => {
    const contrast =
      "import { luminance } from './colour/luminance';\n\nexport const contrastRatio = (a: string, b: string) => (luminance(a) + 0.05) / (luminance(b) + 0.05);\n";
    // An import in a comment or a string is none.
    // An import in a comment or a string is none, and neither is a property of that name.
    const luminance =
      "// import './old-luminance.js';\nconst example = \"import { x } from './nowhere'\";\nconst labels = { import: (s: string) => s };\nconst spare = labels.import('Spring').length + (labels?.import('Autumn').length ?? 0) + Array.from('abc').length * 0;\nexport * as \"units\" from './units';\n\nexport const luminance = (hex: string) => parseInt(hex.slice(1), 16) / 0xffffff + example.length * spare * 0;\n";
    const helpers = [
      { path: 'src/lib/contrast.ts', text: contrast },
      { path: 'src/lib/colour/luminance.ts', text: luminance },
      { path: 'src/lib/colour/units.ts', text: 'export const unit = 1;\n' }
    ];
    const source = `<script>\n  import { contrastRatio } from '#lib/contrast';\n  let { title = 'Hello' } = $props();\n</script>\n\n<h3>{title} {contrastRatio('#000000', '#ffffff')}</h3>\n`;
    const withFiles = (files: Array<{ path: string; text: string }>, code = source) => writePackage(codePackage(code, { files }));

    // A file a package can never carry is refused as the package is read.
    for (const [path, why] of [
      ['src/lib/../hooks.server.ts', /carries a file a package can't bring/],
      ['src/routes/+page.ts', /carries a file a package can't bring \(src\/routes\/\+page\.ts is not under src\/lib\/\)/],
      ['src/lib/siteorigin/runtime/site.ts', /carries a file a package can't bring/],
      ['src/lib/package.json', /would change how the project's other files load/],
      ['src/lib/Node_Modules/colord/index.js', /is in a folder of installed packages/]
    ] as const)
      await expect(readComponentPackage(withFiles([{ path, text: 'export {};\n' }]))).rejects.toThrow(why);
    await expect(readComponentPackage(withFiles([...helpers, { path: 'src/lib/Contrast.ts', text: contrast }]))).rejects.toThrow(
      /lists the file "src\/lib\/contrast\.ts" twice/
    );
    await expect(readComponentPackage(withFiles([...helpers, { path: 'src/lib/contrast.ts/x.ts', text: 'export {};\n' }]))).rejects.toThrow(
      /both as a file and as a folder/
    );
    await expect(
      readComponentPackage(
        withFiles([
          ...helpers,
          { path: 'src/lib/cafe\u0301.ts', text: 'export {};\n' },
          { path: 'src/lib/caf\u00e9.ts', text: 'export {};\n' }
        ])
      )
    ).rejects.toThrow(/twice/);

    const dest = await blank('Dest');
    const untouched = snapshot(dest);
    const lib = join(dest.dir, 'src', 'lib');
    // The project's own files there, beside the folder the app keeps.
    const ownFiles = () => readdirSync(lib).filter((n) => n !== 'siteorigin');
    // A file none of its code imports, a helper missing, or code without Developer mode: nothing is written.
    await expect(importInto(dest, withFiles([...helpers, { path: 'src/lib/extra.ts', text: 'export {};\n' }]))).rejects.toThrow(
      /carries src\/lib\/extra\.ts, which none of its code imports/
    );
    await expect(importInto(dest, withFiles([helpers[0]]))).rejects.toThrow(
      /src\/lib\/contrast\.ts imports "\.\/colour\/luminance", which is not a file of the project's own/
    );
    await expect(importInto(dest, withFiles(helpers), { codeAllowed: false })).rejects.toThrow(/Developer mode/);
    // Nor a file named like a credential, or a helper reaching a design or component of the app's by its name here.
    const keyed = `<script>\n  import keys from '#lib/api-keys.json';\n</script>\n\n<h3>{keys.length}</h3>\n`;
    await expect(importInto(dest, withFiles([{ path: 'src/lib/api-keys.json', text: '[]\n' }], keyed))).rejects.toThrow(
      /named like a credential or key/
    );
    for (const spec of [
      '#lib/siteorigin/generated/foundation-contact-form.svelte',
      '/src/lib/siteorigin/generated/foundation-contact-form.svelte'
    ])
      await expect(importInto(dest, withFiles([{ ...helpers[0], text: `export { default } from '${spec}';\n` }]))).rejects.toThrow(
        /imports the code component or design/
      );
    // A file of the project's own at its path with other code, or one the build would load instead, refuses it.
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, 'contrast.ts'), 'export const contrastRatio = () => 1;\n');
    await expect(importInto(dest, withFiles(helpers))).rejects.toThrow(
      /src\/lib\/contrast\.ts is already in this project, with other code/
    );
    expect(readFileSync(join(lib, 'contrast.ts'), 'utf8')).toBe('export const contrastRatio = () => 1;\n');
    rmSync(join(lib, 'contrast.ts'));
    writeFileSync(join(lib, 'contrast.js'), 'export const contrastRatio = () => 1;\n');
    await expect(importInto(dest, withFiles(helpers))).rejects.toThrow(
      /imports "#lib\/contrast", which would load src\/lib\/contrast\.js of this project instead/
    );
    rmSync(join(lib, 'contrast.js'));
    // Nor does one it adds change what the project's own imports load: its contrast.ts before their contrast.tsx.
    writeFileSync(join(lib, 'contrast.tsx'), 'export const contrastRatio = () => 1;\n');
    await expect(importInto(dest, withFiles(helpers))).rejects.toThrow(
      /brings src\/lib\/contrast\.ts, which would change what this project's own imports of src\/lib\/contrast\.tsx load/
    );
    rmSync(join(lib, 'contrast.tsx'));
    // Nor is a folder reached through a link written into.
    const elsewhere = tmp('so-pkg-elsewhere-');
    symlinkSync(elsewhere, join(lib, 'colour'));
    await expect(importInto(dest, withFiles(helpers))).rejects.toThrow(/through a link/);
    expect(readdirSync(elsewhere)).toEqual([]);
    rmSync(join(lib, 'colour'));
    expect(snapshot(dest)).toBe(untouched);
    expect(ownFiles()).toEqual([]);

    // An AI run never brings them; an import that does not land takes away the helpers it wrote, and their folders.
    const refused = await importAsRun(dest, withFiles(helpers));
    expect(refused.error?.message).toMatch(/brings code files of the project’s own, which only the author can bring in/);
    expect(ownFiles()).toEqual([]);
    const prepared = await preparePackageImport(dest.dir, dest.state, await readComponentPackage(withFiles(helpers)), {
      codeAllowed: true
    });
    expect(ownFiles()).toEqual(['colour', 'contrast.ts']);
    // One saved over since it was written is someone's work, and stays.
    writeFileSync(join(lib, 'contrast.ts'), 'export const contrastRatio = () => 2;\n');
    await prepared.discard();
    expect(ownFiles()).toEqual(['contrast.ts']);
    rmSync(join(lib, 'contrast.ts'));
    // One that lands keeps them, and its Undo leaves them as files of the project's own.
    const landed = ok(await importInto(dest, withFiles(helpers)));
    expect(readFileSync(join(lib, 'colour', 'luminance.ts'), 'utf8')).toBe(luminance);
    ok(await dest.undo());
    expect(dest.state.components[landed.results!.at(-1)!.definitionId as string]).toBeUndefined();
    expect(readFileSync(join(lib, 'contrast.ts'), 'utf8')).toBe(contrast);
    // Imported again beside a file the author added since, the same helpers are reused, changing nothing it loads.
    writeFileSync(join(lib, 'contrast.tsx'), 'export const contrastRatio = () => 1;\n');
    ok(await importInto(dest, withFiles(helpers)));
    await dest.close();
  });

  it('takes an import’s helpers away only when it was refused before anything of it was saved (#2233)', () => {
    for (const code of ['VALIDATION_FAILED', 'INVALID_ARGUMENT', 'SCOPE_MISMATCH', 'STALE_REVISION', 'CANCELLED', 'PATH_DENIED', 'BUSY'])
      expect(importRefusedUnsaved({ code }), code).toBe(true);
    // A save that failed or stopped part way may have landed it, or land it when the project is reopened.
    for (const error of [undefined, {}, { code: 'SAVE_FAILED' }, { code: 'CONFLICT' }, { code: 'UPDATE_HELD' }])
      expect(importRefusedUnsaved(error), JSON.stringify(error)).toBe(false);
  });

  it('refuses a package made at another document format, naming both, and never upgrades it', async () => {
    const good = JSON.parse(codePackage(`<h3>Hi</h3>\n`));
    for (const found of [1, SCHEMA_VERSION - 1, SCHEMA_VERSION + 1]) {
      // A shape the current format does not take either: the refusal still names the format.
      const text = JSON.stringify({ ...good, definitions: [{ ...good.definitions[0], schemaVersion: found, parts: 'old' }] });
      await expect(readComponentPackage(writePackage(text)), String(found)).rejects.toThrow(
        new RegExp(`is in format ${found}, .*reads only format ${SCHEMA_VERSION}`)
      );
    }
    // A dependency of another format refuses the whole package.
    const second = { ...good.definitions[0], id: 'code.other-zzzzz', name: 'Other', schemaVersion: SCHEMA_VERSION - 1 };
    await expect(
      readComponentPackage(writePackage(JSON.stringify({ ...good, definitions: [good.definitions[0], second] })))
    ).rejects.toThrow(/its component “Other” is in format 18/);
  });
});

describe('updating a component from a newer package (#2204)', () => {
  /** A "Suite card" design: a title and a note it shows, and a slot for anything else. `v2` drops the note, adds a price and drops the slot with `noSlot`. */
  const suiteCard = (v: 1 | 2, opts: { definitionId?: string; noSlot?: boolean } = {}) =>
    ({
      type: 'component.upsert',
      ...(opts.definitionId ? { definitionId: opts.definitionId } : {}),
      name: 'Suite card',
      insertAs: 'element',
      properties:
        v === 1
          ? { title: { type: 'string', label: 'Title', default: 'Suite' }, note: { type: 'string', label: 'Note', default: '' } }
          : { title: { type: 'string', label: 'Title', default: 'Suite v2' }, price: { type: 'string', label: 'Price', default: '$120' } },
      nodes: [
        { kind: 'element', id: 'root', children: ['t', v === 1 ? 'n' : 'p', ...(opts.noSlot ? [] : ['body'])] },
        { kind: 'text', id: 't', tag: 'h3', text: { $prop: 'title' } },
        v === 1
          ? { kind: 'text', id: 'n', tag: 'p', text: { $prop: 'note' } }
          : { kind: 'text', id: 'p', tag: 'p', text: { $prop: 'price' } },
        ...(opts.noSlot ? [] : [{ kind: 'slot', id: 'body', slot: 'body' }])
      ],
      ...(opts.noSlot ? {} : { slots: { body: { label: 'Body' } } })
    }) as never;

  /** The studio's project with the first version exported, and a client's project with it imported and placed three times. */
  async function placedThrice() {
    const studio = await blank('Studio');
    const sourceId = ok(await studio.apply({ operations: [suiteCard(1)] }, { label: 'Create' })).results![0].definitionId as string;
    const v1 = await exportTo(studio, sourceId);
    const client = await blank('Client');
    const defId = ok(await importInto(client, v1.path)).results!.at(-1)!.definitionId as string;
    const owner = home(client);
    const section = ok(
      await client.apply(
        { operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] },
        { label: 'Insert' }
      )
    ).results![0].nodeId as string;
    const placed = ok(
      await client.apply(
        {
          operations: [0, 1, 2].map(() => ({
            type: 'node.insert',
            owner,
            parentId: section,
            slot: 'content',
            definitionId: defId
          })) as never
        },
        { label: 'Place' }
      )
    ).results!.map((r) => r.nodeId as string);
    ok(
      await client.apply(
        {
          operations: [
            { type: 'instance.setProp', owner, nodeId: placed[0], prop: 'title', value: 'Concierge suite' },
            { type: 'instance.setProp', owner, nodeId: placed[1], prop: 'note', value: 'Sea view' },
            { type: 'node.insert', owner, parentId: placed[2], slot: 'body', primitive: 'heading', text: 'Late checkout' }
          ]
        },
        { label: 'Fill' }
      )
    );
    return { studio, sourceId, client, defId, owner, placed };
  }

  it('updates the component in place, keeping its placements and what they hold, as one undoable change', async () => {
    const { studio, sourceId, client, defId, owner, placed } = await placedThrice();
    // Renamed here since: the package still finds it by where it came from, and it keeps the name it has here.
    ok(
      await client.apply({ operations: [{ type: 'component.rename', definitionId: defId, name: 'Concierge card' }] }, { label: 'Rename' })
    );
    ok(await studio.apply({ operations: [suiteCard(2, { definitionId: sourceId })] }, { label: 'Rebuild' }));
    const v2 = await exportTo(studio, sourceId);
    const pkg = await readComponentPackage(v2.path);
    expect(updatableComponent(client.state, pkg)?.id).toBe(defId);
    const before = structuredClone(client.state);
    const count = Object.keys(client.state.components).length;

    const r = ok(await importInto(client, v2.path, { replace: defId }));
    expect(r.results!.at(-1)).toMatchObject({ definitionId: defId, updated: true });
    expect(Object.keys(client.state.components)).toHaveLength(count);
    const def = client.state.components[defId];
    expect(def.name).toBe('Concierge card');
    expect(Object.keys(def.properties)).toEqual(['title', 'price']);
    expect(def.provenance?.importedFrom).toBe(sourceId);
    const tree = client.state.pages[owner.id];
    const nodes = placed.map((id) => tree.nodes[id] as InstanceNode);
    expect(nodes.map((n) => n.definitionId)).toEqual([defId, defId, defId]);
    expect(nodes[0].props.title).toBe('Concierge suite');
    // A property the new version leaves out goes with its value; content in a slot it keeps stays.
    expect(nodes[1].props).not.toHaveProperty('note');
    expect(nodes[2].slots?.body).toHaveLength(1);
    expect(validateState(client.state).filter((d) => d.severity === 'error')).toEqual([]);
    // The design that is generated is the new one, under the file the component had.
    expect(generateProject(client.state, { instrument: false }).get(defFile(def))).toMatch(/price/);

    ok(await client.undo());
    expect(client.state.components[defId]).toEqual(before.components[defId]);
    expect(client.state.pages[owner.id]).toEqual(before.pages[owner.id]);
  });

  it('keeps who made the component here when a package made by the AI updates it in place, and says so of a new one (#3461)', async () => {
    const { studio, sourceId, client, defId } = await placedThrice();
    expect(client.state.components[defId].provenance?.createdBy).toBe('user');
    ok(await studio.apply({ operations: [suiteCard(2, { definitionId: sourceId })] }, { label: 'Rebuild' }));
    const v2 = await exportTo(studio, sourceId);
    // The newer version's package says the AI made it.
    const file = JSON.parse(readFileSync(v2.path, 'utf8')) as { definitions: Array<{ provenance?: { createdBy?: string } }> };
    for (const d of file.definitions) d.provenance = { ...d.provenance, createdBy: 'ai' };
    writeFileSync(v2.path, JSON.stringify(file));
    ok(await importInto(client, v2.path, { replace: defId }));
    expect(client.state.components[defId].provenance?.createdBy).toBe('user');
    const fresh = await blank('Fresh');
    const landed = ok(await importInto(fresh, v2.path)).results!.at(-1)!.definitionId as string;
    expect(fresh.state.components[landed].provenance?.createdBy).toBe('ai');
    // And the other way: a package made by hand updating one the AI made leaves it the AI's.
    const byHand = await exportTo(studio, sourceId);
    ok(await importInto(fresh, byHand.path, { replace: landed }));
    expect(fresh.state.components[landed].provenance?.createdBy).toBe('ai');
  });

  it('refuses an update whose new version drops a slot a placement fills, changing nothing', async () => {
    const { studio, sourceId, client, defId } = await placedThrice();
    ok(await studio.apply({ operations: [suiteCard(2, { definitionId: sourceId, noSlot: true })] }, { label: 'Rebuild' }));
    const v2 = await exportTo(studio, sourceId);
    const revision = client.revision;
    const before = structuredClone(client.state.components);
    const r = await importInto(client, v2.path, { replace: defId });
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/body/i);
    expect(client.revision).toBe(revision);
    expect(client.state.components).toEqual(before);
    // As a separate copy, it lands beside it.
    ok(await importInto(client, v2.path));
    expect(Object.values(client.state.components).filter((d) => d.provenance?.importedFrom === sourceId)).toHaveLength(2);
  });

  it('finds the component the package came from, never one of the same name from elsewhere nor a copy, and none the import uses as it is (#3468)', async () => {
    const studio = await blank('Studio');
    const sourceId = ok(await studio.apply({ operations: [suiteCard(1)] }, { label: 'Create' })).results![0].definitionId as string;
    const v1 = await exportTo(studio, sourceId);
    const pkg = await readComponentPackage(v1.path);
    const client = await blank('Client');
    expect(updatableComponent(client.state, pkg)).toBeUndefined();
    // One of the same name the package didn't come from is never offered: the import lands beside it.
    ok(
      await client.apply(
        {
          operations: [
            {
              type: 'component.upsert',
              name: ' suite  CARD',
              properties: {},
              nodes: [{ kind: 'element', id: 'root', children: [] }]
            } as never
          ]
        },
        { label: 'Create' }
      )
    );
    expect(updatableComponent(client.state, pkg)).toBeUndefined();
    // Back in the project it was exported from, the import uses it as it is; once it has changed there, it is offered.
    expect(updatableComponent(studio.state, pkg)).toBeUndefined();
    ok(await studio.apply({ operations: [suiteCard(2, { definitionId: sourceId })] }, { label: 'Rebuild' }));
    expect(updatableComponent(studio.state, pkg)?.id).toBe(sourceId);
    // The same with an earlier import of it, whatever it is called now; a copy of that is a component of its own.
    const imported = ok(await importInto(client, v1.path)).results!.at(-1)!.definitionId as string;
    expect(client.state.components[imported].name).toBe('Suite card 2');
    expect(updatableComponent(client.state, pkg)).toBeUndefined();
    const v2 = await readComponentPackage((await exportTo(studio, sourceId)).path);
    expect(updatableComponent(client.state, v2)?.id).toBe(imported);
    const copy = ok(
      await client.apply(
        { operations: [{ type: 'component.duplicate', definitionId: imported, name: 'Suite card copy' }] },
        { label: 'Duplicate' }
      )
    ).results![0].definitionId as string;
    expect(client.state.components[copy].provenance).not.toHaveProperty('importedFrom');
    expect(client.state.components[copy].provenance).not.toHaveProperty('importedHash');
    expect(client.state.components[copy].provenance).not.toHaveProperty('landedHash');
  });

  it('keeps the earlier copy a slot took across an update', async () => {
    const studio = await blank('Studio');
    const badge = ok(
      await studio.apply(
        {
          operations: [
            {
              type: 'component.upsert',
              name: 'Badge',
              insertAs: 'element',
              properties: {},
              nodes: [{ kind: 'text', id: 'root', tag: 'p', text: 'New' }]
            } as never
          ]
        },
        { label: 'Badge' }
      )
    ).results![0].definitionId as string;
    const band = ok(
      await studio.apply(
        {
          operations: [
            {
              type: 'component.upsert',
              name: 'Offer band',
              insertAs: 'element',
              properties: {},
              nodes: [
                { kind: 'element', id: 'root', children: ['t', 'extras'] },
                { kind: 'text', id: 't', tag: 'p', text: 'Offers' },
                { kind: 'slot', id: 'extras', slot: 'extras' }
              ],
              slots: { extras: { label: 'Extras', componentIds: [badge] } }
            } as never
          ]
        },
        { label: 'Band' }
      )
    ).results![0].definitionId as string;
    const client = await blank('Client');
    const defId = ok(await importInto(client, (await exportTo(studio, band)).path)).results!.at(-1)!.definitionId as string;
    const cOwner = home(client);
    const cSection = ok(
      await client.apply(
        { operations: [{ type: 'node.insert', owner: cOwner, parentId: null, componentId: 'layout.section' }] },
        { label: 'Insert' }
      )
    ).results![0].nodeId as string;
    const placed = ok(
      await client.apply(
        { operations: [{ type: 'node.insert', owner: cOwner, parentId: cSection, slot: 'content', definitionId: defId }] },
        { label: 'Place' }
      )
    ).results![0].nodeId as string;
    const oldBadge = Object.values(client.state.components).find((d) => d.name === 'Badge')!.id;
    ok(
      await client.apply(
        { operations: [{ type: 'node.insert', owner: cOwner, parentId: placed, slot: 'extras', definitionId: oldBadge }] },
        { label: 'Fill' }
      )
    );
    ok(
      await studio.apply(
        {
          operations: [
            {
              type: 'component.upsert',
              definitionId: badge,
              name: 'Badge',
              insertAs: 'element',
              properties: {},
              nodes: [{ kind: 'text', id: 'root', tag: 'p', text: 'Newer' }]
            } as never
          ]
        },
        { label: 'Badge' }
      )
    );

    // The studio's next version, imported over it: the slot takes the new copy of Badge and still the one placed in it.
    const r = ok(await importInto(client, (await exportTo(studio, band)).path, { replace: defId }));
    expect(r.results!.at(-1)).toMatchObject({ definitionId: defId, updated: true });
    const allowed = client.state.components[defId].slots!.extras.componentIds!;
    expect(allowed).toContain(oldBadge);
    expect(allowed).toHaveLength(2);
    expect((client.state.pages[cOwner.id].nodes[placed] as InstanceNode).slots?.extras).toHaveLength(1);
    // From its own export, naming the copy it holds as it is here, the same.
    ok(await importInto(client, (await exportTo(client, defId)).path, { replace: defId }));
    expect(client.state.components[defId].slots!.extras.componentIds).toContain(oldBadge);
  });

  it('never updates a component with a contact form in place: where it sends messages is this project’s to set', async () => {
    const studio = await blank('Studio');
    const owner = home(studio);
    const section = ok(
      await studio.apply(
        { operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] },
        { label: 'Insert' }
      )
    ).results![0].nodeId as string;
    const placedForm = ok(
      await studio.apply(
        { operations: [{ type: 'node.insert', owner, parentId: section, slot: 'content', componentId: 'contact.form' }] },
        { label: 'Form' }
      )
    ).results![0].nodeId as string;
    const formDef = (studio.state.pages[owner.id].nodes[placedForm] as InstanceNode).definitionId;
    const band = (definitionId: string | undefined, form: boolean, text = 'Write to us') =>
      ({
        type: 'component.upsert',
        ...(definitionId ? { definitionId } : {}),
        name: 'Contact band',
        insertAs: 'element',
        properties: {},
        nodes: [
          { kind: 'element', id: 'root', children: form ? ['t', 'form'] : ['t'] },
          { kind: 'text', id: 't', tag: 'p', text },
          ...(form ? [{ kind: 'instance', id: 'form', definitionId: formDef, props: { provider: 'endpoint' } }] : [])
        ]
      }) as never;
    const bandId = ok(await studio.apply({ operations: [band(undefined, false)] }, { label: 'Band' })).results![0].definitionId as string;
    const client = await blank('Client');
    const defId = ok(await importInto(client, (await exportTo(studio, bandId)).path)).results!.at(-1)!.definitionId as string;
    // Its new version gains a form: offered only as a copy, and refused as an update.
    ok(await studio.apply({ operations: [band(bandId, true)] }, { label: 'Add form' }));
    const withForm = await exportTo(studio, bandId);
    expect(updatableComponent(client.state, await readComponentPackage(withForm.path))).toBeUndefined();
    const revision = client.revision;
    const r = await importInto(client, withForm.path, { replace: defId });
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/places a contact form/);
    expect(client.revision).toBe(revision);
    // One here with a form, whatever the new version is, is never offered either.
    const formed = ok(await importInto(client, withForm.path)).results!.at(-1)!.definitionId as string;
    ok(await studio.apply({ operations: [band(bandId, false, 'Write to us today')] }, { label: 'Drop form' }));
    const plain = await readComponentPackage((await exportTo(studio, bandId)).path);
    expect(updatableComponent(client.state, plain)?.id).toBe(defId);
    ok(await client.apply({ operations: [{ type: 'component.remove', definitionId: defId }] }, { label: 'Remove' }));
    expect(updatableComponent(client.state, plain)).toBeUndefined();
    expect(client.state.components[formed]).toBeDefined();
  });

  it('keeps the component an update from its own export was imported from', async () => {
    const { client, defId, sourceId } = await placedThrice();
    const own = await exportTo(client, defId);
    ok(await importInto(client, own.path, { replace: defId }));
    expect(client.state.components[defId].provenance?.importedFrom).toBe(sourceId);
  });

  it('never updates in place where the import also places the component', async () => {
    const { studio, sourceId, client, defId } = await placedThrice();
    const pkg = await readComponentPackage((await exportTo(studio, sourceId)).path);
    const prepared = await preparePackageImport(client.dir, client.state, pkg, { codeAllowed: true });
    prepared.input.replace = defId;
    prepared.input.place = { owner: home(client), parentId: null, role: 'section', nodeId: 'n_placed' };
    const r = await client.apply(
      { operations: [...prepared.assets, { type: 'component.import', importId: prepared.input.id }] },
      { label: 'Insert', componentImport: prepared.input }
    );
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/never updates a component in place/);
    await prepared.discard();
  });
});

describe('reusing a matching component on import, or keeping both (#3468)', () => {
  let placements = 0;
  /** Import a package file and place its component on the home page in the same change, as Insert does with a saved component (#372). */
  async function insertInto(s: Session, path: string) {
    const pkg = await readComponentPackage(path);
    const prepared = await preparePackageImport(s.dir, s.state, pkg, { codeAllowed: true });
    prepared.input.place = { owner: home(s), parentId: null, role: 'element', nodeId: `n_insert${++placements}` };
    return s.apply(
      { operations: [...prepared.assets, { type: 'component.import', importId: prepared.input.id }] },
      { label: 'Insert', source: 'user', codeAllowed: true, componentImport: prepared.input }
    );
  }
  const landed = (r: { results?: Array<Record<string, unknown>> }) => r.results!.at(-1)!.definitionId as string;
  const counts = (s: Session) => ({
    components: Object.keys(s.state.components).length,
    styles: s.state.tokens.custom.length,
    images: Object.keys(s.state.assets.assets).length
  });
  const placedOf = (s: Session, defId: string) =>
    Object.values(s.state.pages[home(s).id].nodes).filter((n) => n.kind === 'instance' && n.definitionId === defId).length;
  const named = (s: Session, name: string) => Object.values(s.state.components).filter((d) => d.name === name);
  /** The component a design places directly, by name. */
  const placedIn = (s: Session, defId: string, name: string) =>
    Object.values(s.state.components[defId].tree!.nodes)
      .flatMap((n) => (n.kind === 'instance' ? [s.state.components[n.definitionId]] : []))
      .find((d) => d?.name === name)!;
  /** Give a component's own design another colour, as an edit in Component Studio does. */
  const recolour = (s: Session, defId: string, value: string) =>
    s.apply(
      {
        operations: [
          {
            type: 'node.setStyle',
            owner: { kind: 'component', id: defId },
            nodeId: s.state.components[defId].tree!.rootIds[0],
            scope: 'base',
            property: 'color',
            value
          }
        ]
      },
      { label: 'Recolour' }
    );

  it('lands a package the project lacks, recording where it came from, then places that component again for an identical package: no new component, style or image', async () => {
    const src = await pricingCard();
    const dest = await blank('Destination');
    const first = ok(await insertInto(dest, (await exportTo(src.s, src.rootId)).path));
    const rootId = landed(first);
    const root = dest.state.components[rootId];
    expect(root).toMatchObject({ name: 'Pricing card', provenance: { importedFrom: src.rootId } });
    expect(root.provenance?.importedHash).toMatch(/^sha256:/);
    expect(placedIn(dest, rootId, 'Plan title').provenance?.importedFrom).toBe(src.childId);
    const before = counts(dest);

    // A later export of the unchanged component: the one here is placed again, and nothing else lands.
    const again = ok(await insertInto(dest, (await exportTo(src.s, src.rootId)).path));
    expect(landed(again)).toBe(rootId);
    expect(counts(dest)).toEqual(before);
    expect(placedOf(dest, rootId)).toBe(2);
    expect(named(dest, 'Pricing card')).toHaveLength(1);
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    // Taking it back takes only the placement.
    ok(await dest.undo());
    expect(placedOf(dest, rootId)).toBe(1);
    expect(dest.state.components[rootId]).toEqual(root);

    // The project saved and opened again still knows it.
    await dest.close();
    const reopened = await ProjectSession.open(dest.dir, 'test');
    expect(landed(ok(await insertInto(reopened, (await exportTo(src.s, src.rootId)).path)))).toBe(rootId);
    expect(counts(reopened)).toEqual(before);
    // A file import of it, with nothing to place, adds nothing either.
    expect(landed(ok(await importInto(reopened, (await exportTo(src.s, src.rootId)).path)))).toBe(rootId);
    expect(counts(reopened)).toEqual(before);
    await Promise.all([src.s.close(), reopened.close()]);
  });

  it('keeps both when the source changed since, naming the new one apart, and reuses that copy for the same package again', async () => {
    const src = await pricingCard();
    const dest = await blank('Destination');
    const rootId = landed(ok(await insertInto(dest, (await exportTo(src.s, src.rootId)).path)));
    const titleId = placedIn(dest, rootId, 'Plan title').id;
    ok(await recolour(src.s, src.childId, '#aa2200'));
    const v2 = await exportTo(src.s, src.rootId);

    const copy = landed(ok(await insertInto(dest, v2.path)));
    expect(copy).not.toBe(rootId);
    expect(dest.state.components[copy]).toMatchObject({ name: 'Pricing card 2', provenance: { importedFrom: src.rootId } });
    expect(dest.state.components[rootId].name).toBe('Pricing card');
    // The nested component that changed lands beside the one here too; the copy places it, the original keeps its own.
    const newTitle = placedIn(dest, copy, 'Plan title 2');
    expect(newTitle.id).not.toBe(titleId);
    expect(placedIn(dest, rootId, 'Plan title').id).toBe(titleId);
    // The site's style and the picture are the ones the first import brought.
    expect(dest.state.tokens.custom.filter((t) => t.label === 'Sea')).toHaveLength(1);
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);

    // The same newer package again places the copy it landed as.
    const before = counts(dest);
    expect(landed(ok(await insertInto(dest, v2.path)))).toBe(copy);
    expect(counts(dest)).toEqual(before);
    expect(placedOf(dest, copy)).toBe(2);
    // And the first package still places the first.
    expect(landed(ok(await insertInto(dest, (await exportTo(dest, rootId)).path)))).toBe(rootId);
    expect(counts(dest)).toEqual(before);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('keeps both when the component here changed since it was imported, and when both changed', async () => {
    const src = await pricingCard();
    const dest = await blank('Destination');
    const v1 = await exportTo(src.s, src.rootId);
    const rootId = landed(ok(await insertInto(dest, v1.path)));
    const titleId = placedIn(dest, rootId, 'Plan title').id;
    // Changed here: the same package lands beside it.
    ok(await recolour(dest, titleId, '#123456'));
    const copy = landed(ok(await insertInto(dest, v1.path)));
    expect(copy).not.toBe(rootId);
    expect(dest.state.components[copy].name).toBe('Pricing card 2');
    expect(placedIn(dest, copy, 'Plan title 2').id).not.toBe(titleId);
    // Changed on both sides since: a third, named apart from both.
    ok(await recolour(src.s, src.childId, '#aa2200'));
    const third = landed(ok(await insertInto(dest, (await exportTo(src.s, src.rootId)).path)));
    expect([rootId, copy]).not.toContain(third);
    expect(dest.state.components[third].name).toBe('Pricing card 3');
    expect(placedIn(dest, third, 'Plan title 3')).toBeDefined();
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('uses the nested components the project has unchanged where only the component around them changed', async () => {
    const src = await pricingCard();
    const dest = await blank('Destination');
    const rootId = landed(ok(await insertInto(dest, (await exportTo(src.s, src.rootId)).path)));
    const titleId = placedIn(dest, rootId, 'Plan title').id;
    ok(
      await src.s.apply(
        { operations: [{ type: 'component.rename', definitionId: src.rootId, name: 'Pricing card', description: 'With a new note.' }] },
        { label: 'Describe' }
      )
    );
    const before = counts(dest);
    const copy = landed(ok(await insertInto(dest, (await exportTo(src.s, src.rootId)).path)));
    expect(dest.state.components[copy].name).toBe('Pricing card 2');
    expect(placedIn(dest, copy, 'Plan title').id).toBe(titleId);
    expect(counts(dest)).toEqual({ ...before, components: before.components + 1 });
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('takes a change to a site style of the project’s own the component uses as a change, on either side', async () => {
    const src = await pricingCard();
    const dest = await blank('Destination');
    const v1 = await exportTo(src.s, src.rootId);
    const rootId = landed(ok(await insertInto(dest, v1.path)));
    // The source's Sea is another colour now: the newer package lands beside the card, with a Sea of its own.
    ok(await src.s.apply({ operations: [{ type: 'token.set', tokenId: src.token, value: '#003344' }] }, { label: 'Sea' }));
    const copy = landed(ok(await insertInto(dest, (await exportTo(src.s, src.rootId)).path)));
    expect(copy).not.toBe(rootId);
    expect(dest.state.tokens.custom.map((t) => [t.id, t.value])).toEqual([
      ['color.custom-sea', '#0a6e8a'],
      ['color.custom-sea-2', '#003344']
    ]);
    // This site's Sea changed since: the first package lands beside the card it landed as.
    ok(await dest.apply({ operations: [{ type: 'token.set', tokenId: 'color.custom-sea', value: '#ff0000' }] }, { label: 'Sea' }));
    expect([rootId, copy]).not.toContain(landed(ok(await insertInto(dest, v1.path))));
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('places the component itself when its package goes back, unchanged, into the project it came from', async () => {
    const src = await pricingCard();
    const before = counts(src.s);
    expect(landed(ok(await insertInto(src.s, (await exportTo(src.s, src.rootId)).path)))).toBe(src.rootId);
    expect(counts(src.s)).toEqual(before);
    expect(placedOf(src.s, src.rootId)).toBe(2);
    // A link to one of its own pages, which the package leaves out, is still the component it came from: never offered
    // to be updated to the package without it.
    const about = ok(await src.s.apply({ operations: [{ type: 'page.create', title: 'About' }] }, { label: 'Page' })).results![0]
      .pageId as string;
    const owner = { kind: 'component' as const, id: src.rootId };
    const button = ok(
      await src.s.apply(
        {
          operations: [
            {
              type: 'node.insert',
              owner,
              parentId: src.s.state.components[src.rootId].tree!.rootIds[0],
              slot: 'content',
              primitive: 'button',
              text: 'About us'
            }
          ]
        },
        { label: 'Button' }
      )
    ).results![0].nodeId as string;
    ok(
      await src.s.apply(
        { operations: [{ type: 'node.setContent', owner, nodeId: button, field: 'link', value: { type: 'page', target: about } }] },
        { label: 'Link' }
      )
    );
    const linked = await exportTo(src.s, src.rootId);
    expect(updatableComponent(src.s.state, await readComponentPackage(linked.path))).toBeUndefined();
    expect(landed(ok(await insertInto(src.s, linked.path)))).toBe(src.rootId);
    await src.s.close();
  });

  it('never takes a component from another project for the one here, however alike their IDs and content', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);
    const dest = await blank('Destination');
    const rootId = landed(ok(await importInto(dest, path)));
    // The same file, said to come from another project: no common origin, so even unchanged it is not the one here.
    const elsewhere = writePackage(
      JSON.stringify({ ...(JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage), projectId: 'another-project' })
    );
    expect(reusedComponent(dest.state, await readComponentPackage(path))?.id).toBe(rootId);
    expect(reusedComponent(dest.state, await readComponentPackage(elsewhere))).toBeUndefined();
    ok(
      await dest.apply(
        { operations: [{ type: 'component.rename', definitionId: rootId, name: 'Pricing card', description: 'Ours now.' }] },
        { label: 'Describe' }
      )
    );
    expect(updatableComponent(dest.state, await readComponentPackage(path))?.id).toBe(rootId);
    // Nor is anything offered for it: it lands beside the one here.
    expect(updatableComponent(dest.state, await readComponentPackage(elsewhere))).toBeUndefined();
    const other = landed(ok(await importInto(dest, elsewhere)));
    expect(other).not.toBe(rootId);
    expect(dest.state.components[other]).toMatchObject({
      name: 'Pricing card 2',
      provenance: { importedFrom: src.rootId, importedFromProject: 'another-project' }
    });
    expect(dest.state.components[rootId].provenance?.importedFromProject).toBe(src.s.state.manifest.projectId);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('lands a contact form again, its destination cleared, where the one here was pointed at a service since it landed', async () => {
    const s = await blank('Forms');
    const owner = home(s);
    const section = ok(
      await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
    ).results![0].nodeId as string;
    ok(
      await s.apply(
        {
          operations: [
            {
              type: 'node.insert',
              owner,
              parentId: section,
              slot: 'content',
              componentId: 'contact.form',
              props: { provider: 'endpoint', endpoint: 'https://forms.example.com/f/abc' }
            }
          ]
        },
        { label: 'Form' }
      )
    );
    const defId = ok(
      await s.apply(
        { operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Contact band' }] },
        { label: 'Create' }
      )
    ).results![0].definitionId as string;
    const { path } = await exportTo(s, defId);
    const dest = await blank('Dest');
    const first = landed(ok(await importInto(dest, path)));
    expect(JSON.stringify(dest.state.components[first])).not.toContain('example.com');
    // The same package again: the band here is it, its destination still cleared.
    expect(landed(ok(await importInto(dest, path)))).toBe(first);
    // Pointed at this project's own service since: the package lands beside it, with its own destination cleared.
    ok(
      await dest.apply(
        {
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'component', id: first },
              nodeId: landedInner(dest, first),
              prop: 'endpoint',
              value: 'https://ours.example.com/f'
            }
          ]
        },
        { label: 'Ours' }
      )
    );
    const copy = landed(ok(await insertInto(dest, path)));
    expect(copy).not.toBe(first);
    expect(JSON.stringify(dest.state.components[copy])).not.toContain('example.com');
    expect(JSON.stringify(dest.state.components[first])).toContain('https://ours.example.com/f');
    await Promise.all([s.close(), dest.close()]);
  });

  it('lands a copy where a link of the one here was pointed at one of this project’s pages since it landed', async () => {
    const src = await pricingCard();
    const root = src.s.state.components[src.rootId];
    const owner = { kind: 'component' as const, id: src.rootId };
    const button = ok(
      await src.s.apply(
        {
          operations: [
            { type: 'node.insert', owner, parentId: root.tree!.rootIds[0], slot: 'content', primitive: 'button', text: 'About us' }
          ]
        },
        { label: 'Button' }
      )
    ).results![0].nodeId as string;
    const { path } = await exportTo(src.s, src.rootId);
    const dest = await blank('Destination');
    const first = landed(ok(await insertInto(dest, path)));
    expect(landed(ok(await insertInto(dest, path)))).toBe(first);
    // A link only this project can have: the package never carries one, so it is a change here all the same.
    const about = ok(await dest.apply({ operations: [{ type: 'page.create', title: 'About' }] }, { label: 'Page' })).results![0]
      .pageId as string;
    ok(
      await dest.apply(
        {
          operations: [
            {
              type: 'node.setContent',
              owner: { kind: 'component', id: first },
              nodeId: button,
              field: 'link',
              value: { type: 'page', target: about }
            }
          ]
        },
        { label: 'Link' }
      )
    );
    const copy = landed(ok(await insertInto(dest, path)));
    expect(copy).not.toBe(first);
    expect(dest.state.components[copy].name).toBe('Pricing card 2');
    // Its own export, which leaves the link out, is still it here: never offered as an update that would drop the link.
    const own = await exportTo(dest, first);
    expect(updatableComponent(dest.state, await readComponentPackage(own.path))).toBeUndefined();
    expect(landed(ok(await insertInto(dest, own.path)))).toBe(first);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('never uses one component here for two of the package’s, and does nothing as it is when the package carries more', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);
    const dest = await blank('Destination');
    const rootId = landed(ok(await importInto(dest, path)));
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    // A second version of Plan title from the same origin, identical to the first: the project has only one of them.
    const title = pkg.definitions.find((d) => d.name === 'Plan title')!;
    const twin = {
      ...structuredClone(title),
      id: 'proj.plan-title-twin1',
      provenance: { importedFrom: title.id, importedFromProject: pkg.projectId }
    };
    const both = { ...pkg, definitions: [...pkg.definitions, twin] };
    const reuse = reusedDefinitions(dest.state, both);
    expect(reuse.fromProject.get(pkg.rootId)).toBe(rootId);
    expect(reuse.fromProject.get(title.id)).toBe(placedIn(dest, rootId, 'Plan title').id);
    expect(reuse.fromProject.has(twin.id)).toBe(false);
    // So importing it lands the twin: it is no file the project has already as it is.
    expect(reusedComponent(dest.state, pkg)?.id).toBe(rootId);
    expect(reusedComponent(dest.state, both)).toBeUndefined();
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('lands a copy rather than place the component here inside its own design', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);
    const dest = await blank('Destination');
    const rootId = landed(ok(await importInto(dest, path)));
    const prepared = await preparePackageImport(dest.dir, dest.state, await readComponentPackage(path), { codeAllowed: true });
    prepared.input.place = {
      owner: { kind: 'component', id: rootId },
      parentId: dest.state.components[rootId].tree!.rootIds[0],
      slot: 'content',
      role: 'element',
      nodeId: 'n_inside'
    };
    const r = ok(
      await dest.apply(
        { operations: [...prepared.assets, { type: 'component.import', importId: prepared.input.id }] },
        { label: 'Insert', source: 'user', codeAllowed: true, componentImport: prepared.input }
      )
    );
    const copy = landed(r);
    expect(copy).not.toBe(rootId);
    expect(dest.state.components[rootId].tree!.nodes.n_inside).toMatchObject({ kind: 'instance', definitionId: copy });
    // What the copy places is still the project's own Plan title, which never renders the card.
    const title = placedIn(dest, rootId, 'Plan title').id;
    expect(placedIn(dest, copy, 'Plan title').id).toBe(title);
    // Inside Plan title's design, the card that renders it would render itself there, however deep: neither is used.
    const pkg = await readComponentPackage(path);
    const titleId = pkg.definitions.find((d) => d.name === 'Plan title')!.id;
    expect(reusedDefinitions(dest.state, pkg).fromProject.get(titleId)).toBe(title);
    const deeper = reusedDefinitions(dest.state, pkg, undefined, title).fromProject;
    expect(deeper.has(pkg.rootId)).toBe(false);
    expect(deeper.has(titleId)).toBe(false);
    expect(validateState(dest.state).filter((d) => d.severity === 'error')).toEqual([]);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('uses a component a slot of the placed one only allows, inside that component’s own design', async () => {
    const src = await pricingCard();
    // The card's slot takes the Badge, which the card itself never renders.
    const badge = ok(
      await src.s.apply(
        {
          operations: [
            {
              type: 'component.upsert',
              name: 'Badge',
              insertAs: 'element',
              properties: {},
              nodes: [{ kind: 'element', id: 'root', children: [] }]
            } as never
          ]
        },
        { label: 'Badge' }
      )
    ).results![0].definitionId as string;
    ok(
      await src.s.apply(
        { operations: [{ type: 'component.setSlot', definitionId: src.rootId, slot: 'extra', label: 'Extra', componentIds: [badge] }] },
        { label: 'Slot' }
      )
    );
    const { path } = await exportTo(src.s, src.rootId);
    const pkg = await readComponentPackage(path);
    const dest = await blank('Destination');
    const rootId = landed(ok(await importInto(dest, path)));
    const badgeHere = named(dest, 'Badge')[0].id;
    const reuse = reusedDefinitions(dest.state, pkg, undefined, badgeHere).fromProject;
    expect(reuse.get(pkg.rootId)).toBe(rootId);
    expect(reuse.get(badge)).toBe(badgeHere);
    // The card inside Plan title's design renders it, so neither is used there.
    const title = placedIn(dest, rootId, 'Plan title').id;
    expect(reusedDefinitions(dest.state, pkg, undefined, title).fromProject.has(pkg.rootId)).toBe(false);
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('fingerprints content whatever its IDs, telling apart an order that shows and never a field left undefined', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    const theme = { style: () => false, component: () => false };
    const fp = (p: ComponentPackage) => contentFingerprint(p, p.rootId, theme);
    // The same card exported again from where it landed, under the IDs that project gave it.
    const dest = await blank('Destination');
    const there = JSON.parse(
      readFileSync((await exportTo(dest, landed(ok(await importInto(dest, path))))).path, 'utf8')
    ) as ComponentPackage;
    expect(there.rootId).not.toBe(pkg.rootId);
    expect(fp(there)).toBe(fp(pkg));
    const withRoot = (edit: (d: Record<string, unknown>) => void) => {
      const p = structuredClone(pkg);
      edit(p.definitions.find((d) => d.id === p.rootId) as unknown as Record<string, unknown>);
      return p;
    };
    const axis = (label: string, options: string[]) => ({
      label,
      default: [...options].sort()[0],
      options: Object.fromEntries(options.map((o) => [o, { label: o }]))
    });
    const tone = axis('Tone', ['light', 'dark']);
    const size = axis('Size', ['small', 'large']);
    const axes = fp(withRoot((d) => (d.variantAxes = { tone, size })));
    // Which axis comes later decides which wins, and the options' order is the order they are offered in.
    expect(fp(withRoot((d) => (d.variantAxes = { tone, size })))).toBe(axes);
    expect(fp(withRoot((d) => (d.variantAxes = { size, tone })))).not.toBe(axes);
    expect(fp(withRoot((d) => (d.variantAxes = { tone: axis('Tone', ['dark', 'light']), size })))).not.toBe(axes);
    // The slot a placement fills first.
    const slots = fp(withRoot((d) => (d.slots = { main: { label: 'Main' }, aside: { label: 'Aside' } })));
    expect(fp(withRoot((d) => (d.slots = { aside: { label: 'Aside' }, main: { label: 'Main' } })))).not.toBe(slots);
    // A field set to undefined in memory is one the saved document doesn't have.
    expect(fp(withRoot((d) => (d.generatedFrom = undefined)))).toBe(fp(pkg));
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('counts the code an insert brings for where it goes: inside a design the code renders, a copy lands', async () => {
    const src = await blank('Code');
    const owner = home(src);
    const section = ok(
      await src.apply({ operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] }, { label: 'Insert' })
    ).results![0].nodeId as string;
    const band = ok(
      await src.apply({ operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Band' }] }, { label: 'Create' })
    ).results![0].definitionId as string;
    const spec = `#lib/${defFile(src.state.components[band]).replace(/^src\/lib\//, '')}`;
    const made = ok(
      await src.apply(
        {
          operations: [
            { type: 'component.createCode', name: 'Framed', source: `<script>\n  import Band from '${spec}';\n</script>\n\n<Band />\n` }
          ]
        },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0];
    const { path } = await exportTo(src, made.definitionId as string);
    const pkg = await readComponentPackage(path);
    expect(
      pkg.definitions
        .filter((d) => d.owner === 'project')
        .map((d) => d.name)
        .sort()
    ).toEqual(['Band', 'Framed']);
    const dest = await blank('Destination');
    ok(await importInto(dest, path));
    const bandHere = named(dest, 'Band')[0].id;
    const input = { id: '', pkg, images: {} };
    // Anywhere else, the code here is used as it is: nothing to ask about.
    expect(importedCode(dest.state, input)).toEqual([]);
    // Inside Band's design, the code that renders Band would render itself there, so a copy of it lands: code to ask about.
    const place = {
      owner: { kind: 'component' as const, id: bandHere },
      parentId: dest.state.components[bandHere].tree!.rootIds[0],
      role: 'element' as const,
      nodeId: 'n_in'
    };
    expect(importedCode(dest.state, { ...input, place }).map((d) => d.name)).toEqual(['Framed']);
    await Promise.all([src.close(), dest.close()]);
  });

  it('never takes a component from a package that doesn’t say which project made it for one here', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);
    const { projectId: _projectId, ...rest } = JSON.parse(readFileSync(path, 'utf8')) as ComponentPackage;
    const anonymous = writePackage(JSON.stringify(rest));
    const dest = await blank('Destination');
    const first = landed(ok(await importInto(dest, anonymous)));
    expect(dest.state.components[first].provenance).not.toHaveProperty('importedFrom');
    expect(updatableComponent(dest.state, await readComponentPackage(anonymous))).toBeUndefined();
    const second = landed(ok(await importInto(dest, anonymous)));
    expect(second).not.toBe(first);
    expect(dest.state.components[second].name).toBe('Pricing card 2');
    await Promise.all([src.s.close(), dest.close()]);
  });

  it('decides what the project has the same before and after the import stores its pictures', async () => {
    const shore = await png('#3a7d44');
    const scratch = await blank('Scratch');
    const scratchImage = await addImage(scratch, 'Shore.png', shore);
    const url = scratch.state.assets.assets[scratchImage].file.replace(/^static/, '');
    const src = await blank('Code');
    const made = ok(
      await src.apply(
        { operations: [{ type: 'component.createCode', name: 'Shore', source: `<p class="shore" data-picture="${url}">Shore</p>\n` }] },
        { label: 'Create', codeAllowed: true }
      )
    ).results![0];
    const { path } = await exportTo(src, made.definitionId as string);
    const pkg = await readComponentPackage(path);
    const dest = await blank('Destination');
    const here = landed(ok(await importInto(dest, path)));
    expect(reusedComponent(dest.state, pkg)?.id).toBe(here);
    // A library picture whose address its code happens to name, as an import storing its pictures would add, changes nothing.
    const stored = await addImage(dest, 'Shore.png', shore);
    expect(dest.state.assets.assets[stored].file.replace(/^static/, '')).toBe(url);
    expect(reusedComponent(dest.state, pkg)?.id).toBe(here);
    await Promise.all([scratch.close(), src.close(), dest.close()]);
  });

  it('keeps a component of the same name that did not come from the package, naming the new one apart without offering to update it', async () => {
    const src = await pricingCard();
    const { path } = await exportTo(src.s, src.rootId);
    const dest = await blank('Destination');
    const own = ok(
      await dest.apply(
        {
          operations: [
            {
              type: 'component.upsert',
              name: 'pricing  CARD',
              properties: {},
              nodes: [{ kind: 'element', id: 'root', children: [] }]
            } as never
          ]
        },
        { label: 'Create' }
      )
    ).results![0].definitionId as string;
    expect(updatableComponent(dest.state, await readComponentPackage(path))).toBeUndefined();
    const id = landed(ok(await importInto(dest, path)));
    expect(id).not.toBe(own);
    expect(dest.state.components[id].name).toBe('Pricing card 2');
    expect(dest.state.components[own].name).toBe('pricing  CARD');
    await Promise.all([src.s.close(), dest.close()]);
  });
});
