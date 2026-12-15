/**
 * Studio Help as every build ships it (#5789): `documentation/` compiled, packed into a manifest, catalogue, content
 * and keyword index, emitted by the main build's plugin into `help/`, and read back through the one opener the app
 * uses. Fixture sources are written to a scratch folder, so adding, editing and deleting an article between builds is
 * what an author does, and a real Vite build shows what the next build ships.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { HELP_MANIFEST_FILE, HELP_PACKAGE_FORMAT, HELP_PART_FILES, openHelpPackage, type HelpManifest } from '@shared/help-docs/package';
import { readHelpSection } from '@shared/help-docs/reader';
import { searchHelp } from '@shared/help-docs/search';
import { helpResourceDir, openHelp, openHelpContent } from '../../src/main/help/resources';
import { buildHelp, helpCataloguePlugin, HelpBuildError } from '../../scripts/help-build';
import { runHelpCheck } from '../../scripts/help-check';
import config from '../../electron.vite.config';

const FIXTURES = join(__dirname, 'fixtures', 'help-docs');
const REAL = join(__dirname, '..', '..', 'documentation');
const scratch = mkdtempSync(join(tmpdir(), 'help-package-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let n = 0;
/** A fresh Help source: the fixture articles under `en/`, beside a template and notes that must stay out. */
function source(): string {
  const root = join(scratch, `docs-${++n}`);
  mkdirSync(join(root, 'en', 'importing'), { recursive: true });
  mkdirSync(join(root, 'en', 'media'), { recursive: true });
  cpSync(join(FIXTURES, 'wordpress.md'), join(root, 'en', 'importing', 'wordpress.md'));
  cpSync(join(FIXTURES, 'backups.md'), join(root, 'en', 'importing', 'backups.md'));
  cpSync(join(FIXTURES, 'pictures.md'), join(root, 'en', 'media', 'pictures.md'));
  cpSync(join(FIXTURES, 'versions.md'), join(root, 'en', 'versions.md'));
  writeFileSync(join(root, 'README.md'), '# Notes for writers\n');
  writeFileSync(join(root, '_template.md'), '---\nid: topic.example\ntitle: Template text\nsummary: Copy me.\n---\n\nTemplate.\n');
  return root;
}

/** Links an article to a section that doesn't exist, as an author who deleted or renamed it might leave it. */
function breakLink(root: string): void {
  const file = join(root, 'en', 'versions.md');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\nSee [the old page](help:media.gone#nothing).\n`);
}

/** `path` as the build names it, with `/` between folders. */
const shownAs = (path: string) => path.split(sep).join('/');
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
/** Every file of a built Help folder with its text (bytes as base64, for the semantic data), by its path in the folder. */
const filesOf = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => statSync(join(dir, f)).isFile())
      .map((f) => [shownAs(f), readFileSync(join(dir, f), f.endsWith('.json') ? 'utf8' : 'base64')])
  );
/** What a build writes, the semantic data (help-semantic.test.ts) included. */
const SHIPPED = [
  'catalogue.json',
  'content.json',
  'index.json',
  'manifest.json',
  'semantic/postings.safetensors',
  'semantic/query.safetensors',
  'semantic/tokenizer.json'
];

/**
 * A real Vite build with the Help plugin into `out` (emptied first): a server build like the main process's, left to
 * Vite's defaults, which drop the assets other plugins emit early (electron-vite turns that off for main, #5789).
 */
async function viteBuild(root: string, out: string, version = '1.2.3'): Promise<void> {
  const entry = join(scratch, 'entry.js');
  writeFileSync(entry, 'export const entry = 1;\n');
  await build({
    configFile: false,
    logLevel: 'silent',
    root: scratch,
    plugins: [helpCataloguePlugin(root, version)],
    build: { ssr: entry, outDir: out, emptyOutDir: true, minify: false, write: true }
  });
}

describe('packing Help', () => {
  it('writes a manifest naming each part with its digest, size, version, locales and index size', () => {
    const { manifest, files, bundle } = buildHelp(source(), '1.2.3');
    expect(files.map((f) => f.file)).toEqual(['catalogue.json', 'content.json', 'index.json', 'manifest.json']);
    expect(manifest).toMatchObject({
      format: HELP_PACKAGE_FORMAT,
      appVersion: '1.2.3',
      baseLocale: 'en',
      locales: [{ locale: 'en', articles: 4, sections: bundle.catalogue.sections.length }],
      sections: bundle.catalogue.sections.length,
      index: {
        docs: bundle.index.docs.length,
        terms: bundle.index.terms.length,
        forms: bundle.index.forms.length,
        labels: bundle.index.labels.length
      }
    });
    for (const f of files.filter((f) => f.file !== HELP_MANIFEST_FILE)) {
      const listed = Object.values(manifest.files).find((m) => m.file === f.file)!;
      expect(listed.sha256).toBe(sha256(f.text));
      expect(listed.bytes).toBe(Buffer.byteLength(f.text, 'utf8'));
    }
    // The fixture's em dash and ampersand are counted in UTF-8 bytes, not characters.
    const content = files.find((f) => f.file === 'content.json')!.text;
    expect(manifest.files.content.bytes).toBeGreaterThan(content.length);
    expect(content).not.toContain('Template text');
    expect(content).not.toContain('Notes for writers');
  });

  it('gives the same bytes for the same articles, however their files are named or arranged', () => {
    const a = buildHelp(source(), '1.2.3').files;
    const moved = source();
    rmSync(join(moved, 'en', 'media'), { recursive: true });
    cpSync(join(FIXTURES, 'pictures.md'), join(moved, 'en', 'zz-photos.md'));
    expect(buildHelp(moved, '1.2.3').files).toEqual(a);
    expect(buildHelp(source(), '1.2.4').files.slice(0, 3)).toEqual(a.slice(0, 3));
  });

  it('reads back everything it packed', async () => {
    const { files, bundle } = buildHelp(source(), '1.2.3');
    const texts = new Map(files.map((f) => [f.file, f.text]));
    const opened = await openHelpPackage(async (f) => texts.get(f) ?? null, '1.2.3');
    expect(opened.status).toBe('ok');
    if (opened.status === 'ok') expect(opened.value.bundle).toEqual(bundle);
  });
});

describe('a Help source with problems', () => {
  it('fails with each problem by file, line and column, for an invalid section and a broken link', () => {
    const root = source();
    const file = join(root, 'en', 'media', 'pictures.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('## Crop a picture {#crop}', '## Crop a picture'));
    breakLink(root);
    let error: unknown;
    try {
      buildHelp(root, '1.2.3');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(HelpBuildError);
    const { problems, message } = error as HelpBuildError;
    expect(problems).toEqual([
      `${shownAs(root)}/en/media/pictures.md 9:1 section "Crop a picture" needs an ID, like ## Crop a picture {#crop-a-picture}`,
      expect.stringMatching(
        new RegExp(
          `^${escaped(shownAs(root))}/en/versions\\.md \\d+:\\d+ links to help:media\\.gone#nothing, but there is no article "media\\.gone"$`
        )
      )
    ]);
    expect(message).toContain('npm run help:check');
  });

  it('fails when there is no English article to ship', () => {
    const root = join(scratch, 'empty');
    mkdirSync(join(root, 'en'), { recursive: true });
    expect(() => buildHelp(root, '1.2.3')).toThrow(/has no English article/);
  });

  it('fails a Vite build, naming the problem, before anything is written', async () => {
    const root = source();
    breakLink(root);
    const out = join(scratch, 'failed-build');
    await expect(viteBuild(root, out)).rejects.toThrow(
      /en\/versions\.md \d+:\d+ links to help:media\.gone#nothing, but there is no article/
    );
    expect(() => readdirSync(join(out, 'help'))).toThrow();
  });
});

describe('opening built Help', () => {
  async function built(): Promise<{ dir: string; manifest: HelpManifest }> {
    const out = join(scratch, `out-${++n}`);
    await viteBuild(source(), out);
    const dir = join(out, 'help');
    return { dir, manifest: JSON.parse(readFileSync(join(dir, HELP_MANIFEST_FILE), 'utf8')) as HelpManifest };
  }

  it('finds it in the app folder, the same place in development and packaged', () => {
    expect(helpResourceDir('/repo')).toBe(join('/repo', 'out', 'main', 'help'));
    expect(helpResourceDir('/Applications/SiteOrigin Studio.app/Contents/Resources/app.asar')).toBe(
      join('/Applications/SiteOrigin Studio.app/Contents/Resources/app.asar', 'out', 'main', 'help')
    );
  });

  it('reads a section from the manifest and content alone, with no catalogue or index there', async () => {
    const { dir } = await built();
    rmSync(join(dir, HELP_PART_FILES.index));
    rmSync(join(dir, HELP_PART_FILES.catalogue));
    const opened = await openHelpContent(dir, '1.2.3');
    if (opened.status !== 'ok') throw new Error(opened.problems.join('\n'));
    expect(readHelpSection(opened.value.content, 'media.pictures#crop', 'en')).toMatchObject({ status: 'ok' });
    expect(await openHelp(dir, '1.2.3')).toEqual({
      status: 'unavailable',
      problems: ['catalogue.json is missing, but manifest.json lists it', 'index.json is missing, but manifest.json lists it']
    });
  });

  it('refuses a part that is not the one its manifest names, saying which file and why', async () => {
    const { dir, manifest } = await built();
    const index = join(dir, 'index.json');
    writeFileSync(index, readFileSync(index, 'utf8').replace('"crop"', '"trim"'));
    const opened = await openHelp(dir, '1.2.3');
    expect(opened.status).toBe('unavailable');
    if (opened.status === 'unavailable')
      expect(opened.problems).toEqual([
        expect.stringMatching(
          new RegExp(`^index\\.json does not match manifest\\.json: its SHA-256 is [0-9a-f]{64} .* names ${manifest.files.index.sha256}`)
        )
      ]);
    // The content still reads: a reader never needed the index.
    expect((await openHelpContent(dir, '1.2.3')).status).toBe('ok');
  });

  it('refuses Help built for another version, a missing manifest or one of another format', async () => {
    const { dir, manifest } = await built();
    expect(await openHelp(dir, '9.9.9')).toEqual({
      status: 'unavailable',
      problems: ['manifest.json was built for Studio 1.2.3, not 9.9.9']
    });
    writeFileSync(join(dir, HELP_MANIFEST_FILE), JSON.stringify({ ...manifest, format: 1 }));
    expect(await openHelp(dir, '1.2.3')).toEqual({
      status: 'unavailable',
      problems: ['manifest.json has format 1, but this Studio reads format 2']
    });
    writeFileSync(join(dir, HELP_MANIFEST_FILE), '{');
    expect(await openHelp(dir, '1.2.3')).toMatchObject({
      status: 'unavailable',
      problems: [expect.stringMatching(/^manifest\.json is not valid JSON/)]
    });
    rmSync(join(dir, HELP_MANIFEST_FILE));
    expect(await openHelp(dir, '1.2.3')).toEqual({ status: 'unavailable', problems: ['manifest.json is missing'] });
    expect(await openHelp(join(scratch, 'nowhere'), '1.2.3')).toEqual({ status: 'unavailable', problems: ['manifest.json is missing'] });
  });
});

describe('opening a malformed or unreadable package', () => {
  /** A package of the fixture source, as files in memory, for a test to damage. */
  const packed = () => new Map(buildHelp(source(), '1.2.3').files.map((f) => [f.file, f.text]));
  const open = (files: Map<string, string>) => openHelpPackage(async (f) => files.get(f) ?? null, '1.2.3');

  it('refuses a manifest that leaves out what it records', async () => {
    const files = packed();
    const manifest = JSON.parse(files.get(HELP_MANIFEST_FILE)!) as Record<string, unknown>;
    delete manifest.locales;
    manifest.baseLocale = 'bogus';
    manifest.index = { docs: -1 };
    (manifest.files as HelpManifest['files']).content.bytes = -1;
    files.set(HELP_MANIFEST_FILE, JSON.stringify(manifest));
    expect(await open(files)).toEqual({
      status: 'unavailable',
      problems: [
        'manifest.json names no Studio locale as its base',
        'manifest.json does not list each locale with its articles and sections',
        "manifest.json does not give the keyword index's size",
        'manifest.json does not list the content as content.json with its SHA-256 and size'
      ]
    });
  });

  it('refuses a part whose digest matches but which is not that part', async () => {
    const files = packed();
    const manifest = JSON.parse(files.get(HELP_MANIFEST_FILE)!) as HelpManifest;
    const wrong = '{}\n';
    files.set('content.json', wrong);
    manifest.files.content = { file: 'content.json', sha256: sha256(wrong), bytes: 3 };
    files.set(HELP_MANIFEST_FILE, JSON.stringify(manifest));
    expect(await open(files)).toEqual({ status: 'unavailable', problems: ['content.json is not Help content data'] });
    // Nor an index with a term that has no postings, which search would fail on.
    const index = JSON.parse(files.get('index.json')!) as { postings: unknown[] };
    index.postings[0] = null;
    const badIndex = `${JSON.stringify(index)}\n`;
    files.set('index.json', badIndex);
    manifest.files.index = { file: 'index.json', sha256: sha256(badIndex), bytes: Buffer.byteLength(badIndex) };
    files.set(HELP_MANIFEST_FILE, JSON.stringify(manifest));
    expect(await open(files)).toEqual({
      status: 'unavailable',
      problems: ['content.json is not Help content data', 'index.json is not Help index data']
    });
    // Nor one whose articles aren't articles, which a reader would fail on.
    const broken = '{"locales":[{"locale":"en","articles":[null]}]}\n';
    files.set('content.json', broken);
    manifest.files.content = { file: 'content.json', sha256: sha256(broken), bytes: Buffer.byteLength(broken) };
    files.set(HELP_MANIFEST_FILE, JSON.stringify(manifest));
    expect(await open(files)).toEqual({
      status: 'unavailable',
      problems: ['content.json is not Help content data', 'index.json is not Help index data']
    });
  });

  it('reports a part that cannot be read, with the reason, beside the others', async () => {
    const out = join(scratch, `unreadable-${++n}`);
    await viteBuild(source(), out);
    const dir = join(out, 'help');
    rmSync(join(dir, 'content.json'));
    mkdirSync(join(dir, 'content.json'));
    rmSync(join(dir, 'index.json'));
    expect(await openHelp(dir, '1.2.3')).toEqual({
      status: 'unavailable',
      problems: [expect.stringMatching(/^content\.json can't be read \(EISDIR/), 'index.json is missing, but manifest.json lists it']
    });
    expect(await openHelpContent(dir, '1.2.3')).toMatchObject({ problems: [expect.stringMatching(/^content\.json can't be read/)] });
  });
});

describe('rebuilding Help after an author adds, edits and deletes articles', () => {
  it('changes the right search hits, leaves nothing stale and repeats an unchanged build byte for byte', async () => {
    const root = source();
    const out = join(scratch, 'rebuilds');
    const search = async (text: string) => {
      const opened = await openHelp(join(out, 'help'), '1.2.3');
      if (opened.status !== 'ok') throw new Error(opened.problems.join('\n'));
      return { hits: searchHelp(opened.value.bundle, { text, locale: 'en' }).map((h) => h.ref), bundle: opened.value.bundle };
    };

    await viteBuild(root, out);
    const first = filesOf(join(out, 'help'));
    expect(Object.keys(first).sort()).toEqual(SHIPPED);
    expect((await search('crop')).hits).toEqual(['media.pictures#crop']);
    expect((await search('lighthouse')).hits).toEqual([]);
    // Something an earlier build left in the folder.
    writeFileSync(join(out, 'help', 'leftover.json'), '{}');

    // Unchanged: the same files, byte for byte.
    await viteBuild(root, out);
    expect(filesOf(join(out, 'help'))).toEqual(first);

    // Add an article.
    writeFileSync(
      join(root, 'en', 'media', 'lighthouse.md'),
      '---\nid: media.lighthouse\ntitle: Lighthouse scores\nsummary: Check how fast a page loads.\n---\n\n## Run a lighthouse check {#run}\n\nOpen **Speed** and run a lighthouse check on the page.\n'
    );
    // Edit one: its section now talks about trimming, not cropping.
    const pictures = join(root, 'en', 'media', 'pictures.md');
    writeFileSync(
      pictures,
      readFileSync(pictures, 'utf8').replace('Crop a picture {#crop}', 'Trim a picture {#crop}').replace('to crop it', 'to trim it')
    );
    await viteBuild(root, out);
    expect((await search('lighthouse')).hits).toEqual(['media.lighthouse#run']);
    expect((await search('trim')).hits).toEqual(['media.pictures#crop']);
    expect((await search('crop')).hits).toEqual([]);
    expect(Object.keys(filesOf(join(out, 'help'))).sort()).toEqual(SHIPPED);

    // Delete one: nothing of it is left to find or read.
    rmSync(pictures);
    await viteBuild(root, out);
    const { hits, bundle } = await search('trim picture');
    expect(hits).toEqual([]);
    expect(bundle.catalogue.sections.map((s) => s.article)).not.toContain('media.pictures');
    expect(readHelpSection(bundle.content, 'media.pictures#crop', 'en')).toEqual({
      status: 'unavailable',
      ref: 'media.pictures#crop',
      reason: 'unknown'
    });
    for (const part of ['content.json', 'index.json', 'catalogue.json'])
      expect(readFileSync(join(out, 'help', part), 'utf8'), part).not.toMatch(/trim it|media\.pictures/);
    expect(filesOf(join(out, 'help'))['manifest.json']).not.toEqual(first['manifest.json']);
  });
});

describe('the shipped Help skeleton', () => {
  // One build makes it: dev, build, pack and dist all run the main build, and the macOS release runs it on its own.
  it('is made by the main build every way the app is built', () => {
    const plugins = [config.main?.plugins ?? []].flat(3) as unknown[];
    expect(plugins.map((p) => (p && typeof p === 'object' && 'name' in p ? p.name : null))).toContain('siteorigin-help-catalogue');
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    for (const run of ['dev', 'build', 'pack', 'dist']) expect(scripts[run], run).toMatch(/electron-vite (dev|build)/);
    expect(readFileSync('.github/workflows/release-macos.yml', 'utf8')).toMatch(/npx --no-install electron-vite build/);
  });

  it('builds from documentation/ with Vite, reopens, and finds and reads both seed articles', async () => {
    const out = join(scratch, 'real');
    await viteBuild(REAL, out, '0.0.0-test');
    const opened = await openHelp(join(out, 'help'), '0.0.0-test');
    if (opened.status !== 'ok') throw new Error(opened.problems.join('\n'));
    const { bundle, manifest } = opened.value;
    // The corpus grows: what is checked is that English and both seed articles ship, not that nothing else does.
    expect(manifest.locales.map((l) => l.locale)).toContain('en');
    expect(bundle.catalogue.sections.map((s) => s.article)).toEqual(expect.arrayContaining(['history.versions', 'importing.wordpress']));
    expect(searchHelp(bundle, { text: 'saved versions', locale: 'en' }).map((h) => h.article)).toContain('history.versions');
    expect(searchHelp(bundle, { text: 'WXR', locale: 'en' }).map((h) => h.article)).toContain('importing.wordpress');
    expect(readHelpSection(bundle.content, 'history.versions', 'en')).toMatchObject({ status: 'ok' });
    // A first manual edit's own words reach the section that answers them, first (#6520).
    for (const [text, ref] of [
      ['edit the text', 'editing.first-edits#edit-text'],
      ['replace a picture', 'editing.first-edits#replace-picture'],
      ['image', 'editing.first-edits#replace-picture'],
      ['move a section', 'editing.first-edits#move-section']
    ])
      expect(searchHelp(bundle, { text, locale: 'en' })[0]?.ref, text).toBe(ref);
    // Writer's notes and the template never ship.
    const all = Object.values(filesOf(join(out, 'help'))).join('\n');
    expect(all).not.toMatch(/topic\.example|Writing a Studio Help article|Studio Help source/);
  });
});

describe('npm run help:check', () => {
  const run = async (argv: string[], options: Parameters<typeof runHelpCheck>[1]) => {
    const lines: string[] = [];
    const code = await runHelpCheck(argv, { version: '1.2.3', ...options, log: (l) => lines.push(l) });
    return { code, out: lines.join('\n') };
  };

  it('reports what will ship, a search and a section', async () => {
    const { code, out } = await run(['--search', 'crop', '--read', 'media.pictures#crop'], { root: source() });
    expect(code).toBe(0);
    expect(out).toMatch(/Studio Help for 1\.2\.3/);
    expect(out).toMatch(/en: 4 article\(s\)/);
    expect(out).toMatch(/semantic data: \d+ section\(s\), \d+ posting\(s\), 30000 token\(s\), minishlab\/shimmer [0-9a-f]{12}/);
    expect(out).toMatch(/semantic\/tokenizer\.json +437\.7 KB {2}[0-9a-f]{64}/);
    expect(out).toMatch(/all of it +\d+\.\d KB/);
    expect(out).toMatch(/1\. media\.pictures#crop {2}Pictures: Crop a picture/);
    expect(out).toMatch(/Drag the corners to crop it/);
  });

  it('lists each problem and fails', async () => {
    const root = source();
    breakLink(root);
    const pictures = join(root, 'en', 'media', 'pictures.md');
    writeFileSync(pictures, readFileSync(pictures, 'utf8').replace('{#crop}', ''));
    const { code, out } = await run([], { root });
    expect(code).toBe(1);
    expect(out).toMatch(/Studio Help has 2 problem/);
    expect(out).toMatch(/en\/media\/pictures\.md 9:1 section "Crop a picture" needs an ID/);
    expect(out).toMatch(/en\/versions\.md \d+:\d+ links to help:media\.gone#nothing/);
  });

  it('with --built, says whether the last build carries this source', async () => {
    const root = source();
    const out = join(scratch, 'check-built');
    await viteBuild(root, out);
    expect((await run(['--built'], { root, builtDir: join(out, 'help') })).code).toBe(0);
    writeFileSync(
      join(root, 'en', 'versions.md'),
      readFileSync(join(root, 'en', 'versions.md'), 'utf8').replace('pick the one', 'choose the one')
    );
    const stale = await run(['--built'], { root, builtDir: join(out, 'help') });
    expect(stale.code).toBe(1);
    expect(stale.out).toMatch(
      /was built from other Help: content\.json, index\.json, semantic\/postings\.safetensors differ from the source/
    );
    rmSync(join(out, 'help', 'semantic', 'query.safetensors'));
    const damaged = await run(['--built'], { root, builtDir: join(out, 'help') });
    expect(damaged.code).toBe(1);
    expect(damaged.out).toMatch(/can't be searched by meaning:\n {2}semantic\/query\.safetensors is missing/);
  });
});
