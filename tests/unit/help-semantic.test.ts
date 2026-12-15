/**
 * Studio Help's semantic data as every build ships it (#5804): the English sections encoded with the pinned Shimmer
 * model, emitted by the main build under `help/semantic/`, and opened and scored from those files alone. A build with
 * the wrong model, and files from two compilations, are refused; the encoder and its model never reach the app, and no
 * part of Help reaches the editor's page or an exported website.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateProject } from '@generator/index';
import { readHelpCorpus } from '@shared/help-docs/corpus';
import { HELP_MANIFEST_FILE, helpPartsDigest, type HelpManifest } from '@shared/help-docs/package';
import { searchHelp } from '@shared/help-docs/search';
import { HELP_SEMANTIC_FILES, loadHelpSemantic, openHelpSemantic, type HelpSemanticPart } from '@shared/help-docs/semantic';
import { float32Values, readSafetensors, uint32Values } from '@shared/help-search/shimmer/safetensors';
import { sha256Hex } from '@shared/sha256';
import { openHelp, openHelpContent } from '../../src/main/help/resources';
import { openInstalledHelpSemantic } from '../../src/main/help/semantic';
import { buildHelp, helpCataloguePlugin, HelpSemanticBuildError, type HelpBuild } from '../../scripts/help-build';
import { helpSectionsDigest, helpSemanticSections } from '../../scripts/help-semantic';
import { SHIMMER_ASSETS, writeSafetensors } from '../../scripts/help-search/shimmer-encoder';

const REPO = join(__dirname, '..', '..');
const REAL = join(REPO, 'documentation');
const FIXTURES = join(__dirname, 'fixtures', 'help-docs');
const PARTS = Object.keys(HELP_SEMANTIC_FILES) as HelpSemanticPart[];
// Its real path (macOS links its temporary folder), which is the one a watcher reports changes by.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'help-semantic-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let n = 0;
/** A fresh Help source with the fixture articles. */
function source(): string {
  const root = join(scratch, `docs-${++n}`);
  mkdirSync(join(root, 'en'), { recursive: true });
  for (const name of ['wordpress', 'backups', 'pictures', 'versions']) cpSync(join(FIXTURES, `${name}.md`), join(root, 'en', `${name}.md`));
  return root;
}

function edit(root: string, article: string, from: string, to: string): void {
  const file = join(root, 'en', `${article}.md`);
  const text = readFileSync(file, 'utf8');
  expect(text).toContain(from);
  writeFileSync(file, text.replace(from, to));
}

/** A copy of the pinned model's folder, for a test to damage. */
function model(): string {
  const dir = join(scratch, `model-${++n}`);
  cpSync(SHIMMER_ASSETS, dir, { recursive: true });
  return dir;
}

/** Replaces `from` in the pinned file `name`, and records its new size and hash as a reviewed refresh would. */
function repin(dir: string, name: string, from: string, to: string): void {
  const before = readFileSync(join(dir, name), 'utf8');
  expect(before).toContain(from);
  const after = before.replace(from, to);
  writeFileSync(join(dir, name), after);
  const pins = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8')) as { files: Record<string, { bytes: number; sha256: string }> };
  pins.files[name] = { bytes: Buffer.byteLength(after), sha256: sha256Hex(after) };
  writeFileSync(join(dir, 'source.json'), JSON.stringify(pins));
}

const viteConfig = (root: string, out: string, version: string, modelDir?: string) => {
  const entry = join(scratch, 'entry.js');
  if (!existsSync(entry)) writeFileSync(entry, 'export const entry = 1;\n');
  return {
    configFile: false as const,
    logLevel: 'silent' as const,
    root: scratch,
    plugins: [helpCataloguePlugin(root, version, modelDir)],
    build: { ssr: entry, outDir: out, emptyOutDir: true, minify: false, write: true }
  };
};

const viteBuild = (root: string, out: string, version = '1.2.3') => build(viteConfig(root, out, version));

/** Every file under `dir`, `/`-separated. */
const listed = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();

const assetsOf = (b: HelpBuild) =>
  Object.fromEntries(PARTS.map((p) => [p, b.assets.find((a) => a.file === HELP_SEMANTIC_FILES[p])!.bytes])) as Record<
    HelpSemanticPart,
    Uint8Array
  >;

const scorerOf = (b: HelpBuild) => {
  const opened = loadHelpSemantic(b.manifest, b.bundle.catalogue, assetsOf(b));
  if (opened.status !== 'ok') throw new Error(opened.problems.join('\n'));
  return opened.value;
};

/** The fixture articles' sections, which no edit a test makes adds to or removes from. */
const CATALOGUE = buildHelp(source(), '1.2.3').bundle.catalogue;

const refusal = (manifest: HelpManifest, assets: Record<HelpSemanticPart, Uint8Array>, catalogue = CATALOGUE): string => {
  const opened = loadHelpSemantic(manifest, catalogue, assets);
  return opened.status === 'ok' ? 'accepted' : opened.problems.join('\n');
};

describe('the semantic data a build ships', () => {
  it('is built from the real Help, opened and searched with no network, and reports what it ships', async () => {
    const refuse = () => {
      throw new Error('network access');
    };
    const fetched = vi.fn(refuse);
    vi.stubGlobal('fetch', fetched);
    const connected = vi.spyOn(Socket.prototype, 'connect').mockImplementation(refuse);
    const out = join(scratch, 'real');
    await viteBuild(REAL, out, '0.0.0-test');
    const dir = join(out, 'help');
    // The whole of what ships: nothing of the model's codes, its configuration, its pins or the reference data.
    expect(listed(dir)).toEqual([
      'catalogue.json',
      'content.json',
      'index.json',
      'manifest.json',
      'semantic/postings.safetensors',
      'semantic/query.safetensors',
      'semantic/tokenizer.json'
    ]);

    const help = await openHelp(dir, '0.0.0-test');
    const semantic = await openInstalledHelpSemantic(dir, '0.0.0-test');
    if (help.status !== 'ok' || semantic.status !== 'ok') throw new Error('the built Help does not open');
    const { manifest, bundle } = help.value;
    expect(semantic.value.sections).toEqual(bundle.catalogue.sections.map((s) => s.ref));
    expect(semantic.value.search('transfer my old blog from WordPress')[0].ref).toMatch(/^importing\.wordpress/);
    expect(semantic.value.search('undo a mistake by going back to an earlier version')[0].ref).toMatch(/^history\.versions/);

    const pins = JSON.parse(readFileSync(join(SHIMMER_ASSETS, 'source.json'), 'utf8'));
    expect(manifest.semantic).toMatchObject({
      locale: 'en',
      normalization: 'help-sections-1',
      model: { repo: 'minishlab/shimmer', revision: pins.revision },
      vocabulary: 30000,
      sections: bundle.catalogue.sections.length,
      parameters: { k1: 0.2, normCoefficient: 2, lengthExponent: 0.4, poolExponent: 0.7, maxLength: 2048 }
    });
    expect(manifest.semantic.files.tokenizer.sha256).toBe(pins.files['tokenizer.json'].sha256);
    for (const { file, bytes, sha256 } of Object.values(manifest.semantic.files)) {
      const data = readFileSync(join(dir, file));
      expect([data.byteLength, sha256Hex(data)], file).toEqual([bytes, sha256]);
    }
    // Uncompressed sizes: two fixed tables, and 8 bytes a posting over the offsets and a small header.
    const { tokenizer, query, postings } = manifest.semantic.files;
    expect(tokenizer.bytes).toBe(448_224);
    // 30,000 float32 weights and a header.
    expect(query.bytes).toBe(120_392);
    expect(postings.bytes - 120_004 - 8 * manifest.semantic.postings).toBeGreaterThan(0);
    expect(postings.bytes - 120_004 - 8 * manifest.semantic.postings).toBeLessThan(600 + 100 * manifest.semantic.sections);
    semantic.value.release();
    // Nor did anything try the network and carry on without it.
    expect(fetched).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
  });

  it('gives identical files for identical inputs, whatever the files are named and however lines are wrapped', () => {
    const first = buildHelp(source(), '1.2.3');
    expect(buildHelp(source(), '1.2.3')).toEqual(first);
    const moved = source();
    cpSync(join(moved, 'en', 'pictures.md'), join(moved, 'en', 'zz.md'));
    rmSync(join(moved, 'en', 'pictures.md'));
    expect(buildHelp(moved, '1.2.3')).toEqual(first);
    edit(moved, 'zz', ' to crop it', '\nto  crop it');
    const wrapped = buildHelp(moved, '1.2.3');
    expect(wrapped.manifest.sectionsSha256).toBe(first.manifest.sectionsSha256);
    // The same weights throughout: only the header, which names the files the postings belong to, differs.
    for (const part of ['tokenizer', 'query'] as const)
      expect(wrapped.manifest.semantic.files[part], part).toEqual(first.manifest.semantic.files[part]);
    const tables = (b: HelpBuild) => {
      const { metadata, tensors } = readSafetensors(assetsOf(b).postings, 'postings');
      return { sections: metadata.sections, tensors: [...tensors].map(([name, t]) => [name, t.shape, sha256Hex(t.bytes)]) };
    };
    expect(tables(wrapped)).toEqual(tables(first));
  });

  it('puts an article’s title and aliases on the section it opens at, and normalizes the words', () => {
    const corpus = readHelpCorpus([
      {
        path: 'en/a.md',
        source:
          '---\nid: a\ntitle: Café menus\nsummary: S.\naliases:\n  - bill of fare\n---\n\nOpening\ntext.\n\n## Prices {#prices}\n\nSet **Price**.\n'
      },
      {
        path: 'en/b.md',
        source:
          '---\nid: b\ntitle: Hours\nsummary: S.\naliases:\n  - open times\n---\n\n## Days {#days}\n\nPick.\n\n## Late {#late}\n\nStay.\n'
      }
    ]);
    expect(corpus.problems).toEqual([]);
    const sections = helpSemanticSections(corpus);
    expect(sections).toEqual([
      { ref: 'a', text: 'Café menus bill of fare Opening text.' },
      { ref: 'a#prices', text: 'Prices Set Price.' },
      { ref: 'b#days', text: 'Hours open times Days Pick.' },
      { ref: 'b#late', text: 'Late Stay.' }
    ]);
    expect(helpSectionsDigest(sections)).not.toBe(helpSectionsDigest([...sections].reverse()));
  });

  it('encodes the English words alone, whatever a translation says', () => {
    const root = source();
    const english = buildHelp(root, '1.2.3');
    mkdirSync(join(root, 'ar'));
    writeFileSync(
      join(root, 'ar', 'p.md'),
      '---\nid: media.pictures\ntitle: lighthouse\nsummary: S.\n---\n\n## lighthouse {#crop}\n\nlighthouse\n'
    );
    const both = buildHelp(root, '1.2.3');
    expect(searchHelp(both.bundle, { text: 'lighthouse', locale: 'ar' }).map((h) => h.ref)).toContain('media.pictures#crop');
    expect(both.manifest.sectionsSha256).toBe(english.manifest.sectionsSha256);
    expect(scorerOf(both).sections).toEqual(scorerOf(english).sections);
    expect(scorerOf(both).search('lighthouse', 100)).toEqual(scorerOf(english).search('lighthouse', 100));
  });
});

describe('rebuilding the semantic data', () => {
  it('changes an edited section’s results alone, and leaves nothing of a deleted one', () => {
    const root = source();
    const before = scorerOf(buildHelp(root, '1.2.3'));
    const hits = (s: typeof before, text: string) => new Map(s.search(text, 100).map((h) => [h.ref, h.score]));
    expect(hits(before, 'lighthouse').get('media.pictures#crop') ?? 0).toBe(0);

    edit(root, 'pictures', 'to crop it', 'to crop it like a lighthouse');
    const edited = scorerOf(buildHelp(root, '1.2.3'));
    expect(edited.sections).toEqual(before.sections);
    expect(edited.search('lighthouse')[0].ref).toBe('media.pictures#crop');
    // Every other section keeps exactly the scores it had.
    const others = (s: typeof before) => [...hits(s, 'import a backup of the pictures')].filter(([ref]) => ref !== 'media.pictures#crop');
    expect(others(edited)).toEqual(others(before));
    expect(others(before).length).toBeGreaterThan(0);

    rmSync(join(root, 'en', 'pictures.md'));
    const gone = scorerOf(buildHelp(root, '1.2.3'));
    expect(gone.sections).toEqual(before.sections.filter((ref) => !ref.startsWith('media.pictures')));
    expect(gone.search('crop a picture', 100).filter((h) => h.ref.startsWith('media.pictures'))).toEqual([]);
  });

  it('gives other data for another model or tokenizer', () => {
    const root = source();
    const first = buildHelp(root, '1.2.3').manifest;
    const config = model();
    repin(config, 'config.json', '"k1": 0.2', '"k1": 0.3');
    const other = buildHelp(root, '1.2.3', config).manifest;
    expect(other.sectionsSha256).toBe(first.sectionsSha256);
    expect(other.semantic.parameters.k1).toBe(0.3);
    expect(other.semantic.files.postings.sha256).not.toBe(first.semantic.files.postings.sha256);

    const words = model();
    repin(words, 'tokenizer.json', '{"version"', ' {"version"');
    const retokenized = buildHelp(root, '1.2.3', words).manifest.semantic.files;
    for (const part of PARTS) expect(retokenized[part].sha256, part).not.toBe(first.semantic.files[part].sha256);
  });

  it('recovers in one watching build when a pinned file comes back, and follows an edit', { timeout: 60_000 }, async () => {
    const root = source();
    const pins = model();
    rmSync(join(pins, 'model.safetensors'));
    const out = join(scratch, 'watched');
    const config = viteConfig(root, out, '1.2.3', pins);
    const watcher = (await build({ ...config, build: { ...config.build, watch: {} } })) as Rolldown.RolldownWatcher;
    try {
      // How the latest build stands: started and not finished, 'built', or the error it ended with.
      let latest = '';
      let started = 0;
      watcher.on('event', (event) => {
        if (event.code === 'BUNDLE_START') {
          started++;
          latest = 'building';
        }
        if (event.code === 'ERROR') latest = event.error.message;
        if (event.code === 'BUNDLE_END') latest = 'built';
        if ('result' in event) void event.result?.close();
      });
      await vi.waitFor(() => expect(latest).toMatch(/model\.safetensors is missing/), { timeout: 20_000 });
      // A change is written again until the watcher, which may still be settling after a build, starts another one.
      const change = async (write: () => void) => {
        const before = started;
        await vi.waitFor(
          () => {
            if (started === before) write();
            expect(started).toBeGreaterThan(before);
          },
          { timeout: 20_000, interval: 1000 }
        );
      };
      /** The section the finished build finds for the word an edit adds. */
      const lighthouse = async () => {
        expect(latest).toBe('built');
        const opened = await openInstalledHelpSemantic(join(out, 'help'), '1.2.3');
        if (opened.status !== 'ok') throw new Error(opened.problems.join('\n'));
        return opened.value.search('lighthouse')[0]?.ref;
      };
      await change(() => cpSync(join(SHIMMER_ASSETS, 'model.safetensors'), join(pins, 'model.safetensors')));
      await vi.waitFor(async () => expect(await lighthouse()).toBeUndefined(), { timeout: 20_000 });
      edit(root, 'pictures', 'to crop it', 'to crop it like a lighthouse');
      const file = join(root, 'en', 'pictures.md');
      const edited = readFileSync(file, 'utf8');
      await change(() => writeFileSync(file, edited));
      await vi.waitFor(async () => expect(await lighthouse()).toBe('media.pictures#crop'), { timeout: 20_000 });
    } finally {
      await watcher.close();
    }
  });
});

describe('inputs that do not belong together', () => {
  const restore = /Restore resources\/help-search\/shimmer\/ from Git, or run `node scripts\/help-search\/shimmer-assets\.mjs --download`/;

  it.each(['source.json', 'config.json', 'model.safetensors', 'tokenizer.json'])(
    'fails the build without %s, saying how to restore it',
    (name) => {
      const pins = model();
      rmSync(join(pins, name));
      const run = () => buildHelp(source(), '1.2.3', pins);
      expect(run).toThrow(HelpSemanticBuildError);
      expect(run).toThrow(`${join(pins, name)} is missing.`);
      expect(run).toThrow(restore);
    }
  );

  it('fails the build on a pinned file that changed or is not listed, and on pins it cannot read', () => {
    const changed = model();
    const file = join(changed, 'tokenizer.json');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n`);
    const run = () => buildHelp(source(), '1.2.3', changed);
    expect(run).toThrow(HelpSemanticBuildError);
    expect(run).toThrow(/tokenizer\.json does not match source\.json: it is 448225 bytes .* names 448224 bytes/);
    expect(run).toThrow(restore);
    const unlisted = model();
    const pinned = JSON.parse(readFileSync(join(unlisted, 'source.json'), 'utf8')) as { files: Record<string, unknown> };
    delete pinned.files['config.json'];
    writeFileSync(join(unlisted, 'source.json'), JSON.stringify(pinned));
    expect(() => buildHelp(source(), '1.2.3', unlisted)).toThrow(/config\.json does not match source\.json: .* does not list it/);
    for (const broken of ['{', 'null', '{"repo":"minishlab/shimmer","revision":"main","files":{}}']) {
      const pins = model();
      writeFileSync(join(pins, 'source.json'), broken);
      expect(() => buildHelp(source(), '1.2.3', pins)).toThrow(/source\.json does not name the model's repository, revision and files/);
    }
  });

  it('refuses files from two compilations, even with the same sections and the same content', () => {
    const root = source();
    const a = buildHelp(root, '1.2.3');
    // An alias changes what the sections are found by, and neither their references nor what a reader reads.
    edit(root, 'wordpress', 'aliases:\n', 'aliases:\n  - lighthouse keeper\n');
    const b = buildHelp(root, '1.2.3');
    expect(b.bundle.catalogue).toEqual(a.bundle.catalogue);
    expect(b.manifest.files.content).toEqual(a.manifest.files.content);
    expect(scorerOf(b).search('lighthouse')[0]?.ref).toBe('importing.wordpress');

    expect(refusal(a.manifest, assetsOf(a))).toBe('accepted');
    // The other build's postings alone.
    expect(refusal(a.manifest, { ...assetsOf(a), postings: assetsOf(b).postings })).toMatch(
      /^semantic\/postings\.safetensors does not match manifest\.json/
    );
    // With what the manifest says of them as well.
    const named = { ...a.manifest, semantic: b.manifest.semantic };
    expect(refusal(named, assetsOf(b)).split('\n')).toEqual([
      `semantic/postings.safetensors was compiled from other Help sections (${b.manifest.sectionsSha256}) than manifest.json names (${a.manifest.sectionsSha256})`,
      expect.stringMatching(/^semantic\/postings\.safetensors was compiled from other Help files/)
    ]);
  });

  it.each([
    ['words', 'pictures', 'to crop it', 'to crop it like a lighthouse'],
    ['aliases, which the content leaves out', 'wordpress', 'aliases:\n', 'aliases:\n  - lighthouse keeper\n']
  ])('refuses the whole of another compilation’s semantic data beside this one’s files, for other %s', (_, article, from, to) => {
    const root = source();
    const a = buildHelp(root, '1.2.3').manifest;
    edit(root, article, from, to);
    const b = buildHelp(root, '1.2.3');
    const { sectionsSha256, semantic } = b.manifest;
    expect(refusal({ ...a, sectionsSha256, semantic }, assetsOf(b))).toBe(
      `semantic/postings.safetensors was compiled from other Help files (${helpPartsDigest(b.manifest.files)}) than manifest.json names (${helpPartsDigest(a.files)})`
    );
  });

  it('refuses postings whose sections are not the catalogue’s, each in its place', () => {
    const a = buildHelp(source(), '1.2.3');
    const { sections } = a.bundle.catalogue;
    // Two references swapped, under a manifest that names the file as it now is: every digest and count still holds,
    // and each of the two would be found by the other's words.
    const { metadata, tensors } = readSafetensors(assetsOf(a).postings, 'postings');
    const swapped = JSON.parse(metadata.sections) as string[];
    const [i, j] = ['importing.wordpress#new-project', 'media.pictures#crop'].map((ref) => swapped.indexOf(ref));
    [swapped[i], swapped[j]] = [swapped[j], swapped[i]];
    const u32 = (name: string) => ({ name, dtype: 'U32' as const, values: uint32Values(tensors.get(name)!, name) });
    const postings = writeSafetensors({ ...metadata, sections: JSON.stringify(swapped) }, [
      u32('offsets'),
      u32('section_ids'),
      { name: 'weights', dtype: 'F32', values: float32Values(tensors.get('weights')!) }
    ]);
    const { semantic } = a.manifest;
    const files = { ...semantic.files, postings: { ...semantic.files.postings, sha256: sha256Hex(postings), bytes: postings.byteLength } };
    expect(refusal({ ...a.manifest, semantic: { ...semantic, files } }, { ...assetsOf(a), postings })).toBe(
      `the semantic data's section ${Math.min(i, j) + 1} is media.pictures#crop, but the catalog has importing.wordpress#new-project`
    );
    const last = sections[sections.length - 1].ref;
    expect(refusal(a.manifest, assetsOf(a), { sections: sections.slice(0, -1) })).toBe(
      `the semantic data's section ${sections.length} is ${last}, but the catalog has nothing`
    );
    expect(refusal(a.manifest, assetsOf(a), { sections: [...sections, { ...sections[0], ref: 'new.article' }] })).toBe(
      `the semantic data's section ${sections.length + 1} is nothing, but the catalog has new.article`
    );
  });

  it('refuses query data from another configuration of the same model', () => {
    const root = source();
    const a = buildHelp(root, '1.2.3');
    const pins = model();
    repin(pins, 'config.json', '"max_length": 2048', '"max_length": 1');
    const b = buildHelp(root, '1.2.3', pins);
    expect(b.manifest.semantic.model.revision).toBe(a.manifest.semantic.model.revision);
    const files = { ...a.manifest.semantic.files, query: b.manifest.semantic.files.query };
    expect(refusal({ ...a.manifest, semantic: { ...a.manifest.semantic, files } }, { ...assetsOf(a), query: assetsOf(b).query })).toMatch(
      /postings and query data were compiled from different model files/
    );
    const { model: other } = b.manifest.semantic;
    expect(refusal({ ...a.manifest, semantic: { ...a.manifest.semantic, model: other } }, assetsOf(a))).toMatch(/model digest is/);
  });

  it('fails a Vite build whose semantic data does not belong together, before anything is written', async () => {
    const root = source();
    const other = buildHelp(root, '1.2.3');
    edit(root, 'pictures', 'to crop it', 'to crop it like a lighthouse');
    vi.resetModules();
    vi.doMock('../../scripts/help-semantic', () => ({
      compileHelpSemantic: () => ({
        entry: { sectionsSha256: other.manifest.sectionsSha256, semantic: other.manifest.semantic },
        assets: assetsOf(other)
      })
    }));
    try {
      const { helpCataloguePlugin: mixing } = await import('../../scripts/help-build');
      const out = join(scratch, 'mixed');
      await expect(build({ ...viteConfig(root, out, '1.2.3'), plugins: [mixing(root, '1.2.3')] })).rejects.toThrow(
        /semantic search data can't be built: semantic\/postings\.safetensors was compiled from other Help files/
      );
      expect(existsSync(join(out, 'help'))).toBe(false);
    } finally {
      vi.doUnmock('../../scripts/help-semantic');
      vi.resetModules();
    }
  });

  it('refuses query data or postings from another model, and a manifest that miscounts them', () => {
    const root = source();
    const a = buildHelp(root, '1.2.3');
    const pins = model();
    const { revision } = a.manifest.semantic.model;
    const later = revision.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    writeFileSync(join(pins, 'source.json'), readFileSync(join(pins, 'source.json'), 'utf8').replaceAll(revision, later));
    const b = buildHelp(root, '1.2.3', pins);
    const mixed = (part: 'query' | 'postings') => ({
      manifest: {
        ...a.manifest,
        semantic: { ...a.manifest.semantic, files: { ...a.manifest.semantic.files, [part]: b.manifest.semantic.files[part] } }
      },
      assets: { ...assetsOf(a), [part]: assetsOf(b)[part] }
    });
    for (const part of ['query', 'postings'] as const) {
      const { manifest, assets } = mixed(part);
      expect(refusal(manifest, assets), part).toMatch(
        /can't be used: postings were compiled from Shimmer [0-9a-f]{40}, the query data from/
      );
    }
    const named = (change: Partial<HelpManifest['semantic']>) => ({ ...a.manifest, semantic: { ...a.manifest.semantic, ...change } });
    expect(refusal(named({ model: b.manifest.semantic.model }), assetsOf(a))).toMatch(/model revision is/);
    expect(refusal(named({ vocabulary: 1 }), assetsOf(a))).toMatch(/vocabulary size is 30000, but manifest\.json names 1/);
    expect(refusal(named({ sections: 1 }), assetsOf(a))).toMatch(/number of sections is \d+, but manifest\.json names 1/);
    expect(refusal(named({ postings: 1 }), assetsOf(a))).toMatch(/number of postings is \d+, but manifest\.json names 1/);
  });
});

describe('Help without its semantic data', () => {
  it('reads and searches by keyword with the files gone or the manifest’s account of them damaged', async () => {
    const out = join(scratch, 'without');
    await viteBuild(source(), out);
    const dir = join(out, 'help');
    rmSync(join(dir, 'semantic'), { recursive: true });
    expect(await openInstalledHelpSemantic(dir, '1.2.3')).toEqual({
      status: 'unavailable',
      problems: PARTS.map((p) => `${HELP_SEMANTIC_FILES[p]} is missing, but manifest.json lists it`).sort()
    });
    const works = async () => {
      expect((await openHelpContent(dir, '1.2.3')).status).toBe('ok');
      const opened = await openHelp(dir, '1.2.3');
      if (opened.status !== 'ok') throw new Error(opened.problems.join('\n'));
      expect(searchHelp(opened.value.bundle, { text: 'crop', locale: 'en' }).map((h) => h.ref)).toEqual(['media.pictures#crop']);
      return opened.value.manifest;
    };
    const manifest = await works();
    for (const semantic of [
      null,
      {},
      { ...manifest.semantic, files: { tokenizer: {} } },
      { ...manifest.semantic, locale: 'fr' },
      { ...manifest.semantic, parameters: null }
    ]) {
      writeFileSync(join(dir, HELP_MANIFEST_FILE), JSON.stringify({ ...manifest, semantic }));
      await works();
      const opened = await openInstalledHelpSemantic(dir, '1.2.3');
      expect(opened.status).toBe('unavailable');
      if (opened.status === 'unavailable') expect(opened.problems.join('\n')).toMatch(/^manifest\.json does not /);
    }
  });

  it('reports a file that can’t be read, with the reason', async () => {
    const { manifest } = buildHelp(source(), '1.2.3');
    const opened = await openHelpSemantic(manifest, CATALOGUE, async () => {
      throw new Error('EIO');
    });
    expect(opened).toEqual({ status: 'unavailable', problems: PARTS.map((p) => `${HELP_SEMANTIC_FILES[p]} can't be read (EIO)`).sort() });
  });
});

describe('where the semantic data never goes', () => {
  const SEMANTIC = /help-docs\/semantic|help\/semantic|help-search\/shimmer|scripts\/help-/;
  const code = (dir: string) =>
    listed(join(REPO, dir))
      .filter((f) => /\.(ts|tsx|mjs|cjs|svelte)$/.test(f))
      .map((f) => `${dir}/${f}`);

  it('no module of the app loads it outside Help’s own, and none loads the encoder', () => {
    const importing = code('src').filter(
      (f) =>
        /(?:from|import|import\()\s*['"][^'"]*(?:semantic|shimmer|help-build)[^'"]*['"]/.test(readFileSync(join(REPO, f), 'utf8')) &&
        SEMANTIC.test(readFileSync(join(REPO, f), 'utf8'))
    );
    expect(importing.sort()).toEqual([
      'src/main/help/engine.ts',
      'src/main/help/semantic.ts',
      'src/shared/help-docs/package.ts',
      'src/shared/help-docs/semantic.ts'
    ]);
    // package.ts, which every reader loads, names only its types.
    expect(readFileSync(join(REPO, 'src/shared/help-docs/package.ts'), 'utf8')).toMatch(
      /^import type \{ HelpSemanticManifest \} from '\.\/semantic';$/m
    );
    for (const f of code('src')) expect(readFileSync(join(REPO, f), 'utf8'), f).not.toMatch(/from '[^']*scripts\/help-/);
  });

  it('no website carries any of it, nor the rest of Help', () => {
    const built = buildHelp(REAL, '1.2.3');
    const shipped = new Set([...built.files.map((f) => sha256Hex(f.text)), ...built.assets.map((a) => sha256Hex(a.bytes))]);
    const isHelp = (path: string, data: string | Uint8Array) =>
      /\.safetensors$|(^|\/)(tokenizer|catalogue)\.json$/.test(path) || shipped.has(sha256Hex(data));
    // What a new website is generated as, and the template files it starts from.
    const files = [...generateProject(createStarterState('business', 'Help test', false))];
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter(([path, data]) => isHelp(path, data)).map(([path]) => path)).toEqual([]);
    const templates = listed(join(REPO, 'templates'));
    expect(templates.length).toBeGreaterThan(0);
    expect(templates.filter((f) => isHelp(f, readFileSync(join(REPO, 'templates', f))))).toEqual([]);
  });
});
