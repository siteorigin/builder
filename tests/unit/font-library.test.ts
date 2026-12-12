/**
 * The font library (#1916): the families the app ships, checked file by file against library.json and their own font
 * tables; the download path from Fontsource, faked behind the app's own safeFetch (never the network); and adding a
 * family to an open project,
 * where it lands whole as the project's own fonts, with its licence and character ranges, or not at all.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SafeFetch, SafeFetchFailure } from '../../src/main/safe-fetch';
import { partOf } from './controller-parts';
import { cannedWeb, closeCannedWebs } from './safe-fetch-harness';

const env = vi.hoisted(() => ({ userData: '' }));
/** The fetch the app's own code reaches in this file, where a test passes none: a test's fake Fontsource, or nothing. */
const network = vi.hoisted(() => ({ fetch: null as SafeFetch | null }));
vi.mock('../../src/main/safe-fetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/safe-fetch')>()),
  safeFetch: ((url, o) =>
    network.fetch ? network.fetch(url, o) : Promise.reject(new Error(`No network in this test: ${url}`))) as SafeFetch
}));

class FakeRuntime extends EventEmitter {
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
    if (!this.exited) queueMicrotask(() => this.emit('exit', 0));
    this.exited = true;
    return true;
  }
}

// The media worker, which reads each font (#4282), runs here in this process; any other is the preview's.
vi.mock('electron', async () => {
  const { InlineMediaWorker } = await import('./inline-media-worker');
  return {
    app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
    BrowserWindow: class {},
    shell: { showItemInFolder: () => undefined },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    utilityProcess: { fork: (path: string) => (/media-worker/.test(path) ? new InlineMediaWorker() : new FakeRuntime()) }
  };
});

const { closeFamilyNames, FONT_LIBRARY, fontsourceFamilyNamed, LIBRARY_SAMPLE, SCRIPT_SAMPLES } = await import('@catalogue/font-library');
const lib = await import('../../src/main/font-library');
const { fontInfo } = await import('../../src/main/project/media');
const { sha } = await import('../../src/main/project/fsutil');
const { stopMediaWorker } = await import('../../src/main/project/assets');
const { inlineMedia } = await import('./inline-media-worker');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { createStarterState } = await import('@catalogue/starters');
const { fontFaceCss, fontLicenseNotice, FONT_LICENSES_FILE, unicodeRangeHas } = await import('@shared/fonts');
const { generateProject } = await import('@generator/index');
const { applyOperations } = await import('@pipeline/apply');
const { validateOperation } = await import('@shared/ops');
type BundledLibrary = import('../../src/main/font-library').BundledLibrary;

const LIBRARY_DIR = join(process.cwd(), 'resources', 'font-library');
const library = JSON.parse(readFileSync(join(LIBRARY_DIR, 'library.json'), 'utf8')) as BundledLibrary;
const jetbrains = library['jetbrains-mono'];

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-font-library-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => {
  env.userData = temp('userdata');
  lib.resetFontLibraryCaches();
});
afterEach(async () => {
  network.fetch = null;
  await closeCannedWebs();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

describe('finding a Fontsource family by the name the assistant gives (#5569)', () => {
  const listed = (family: string) => ({
    id: family.toLowerCase().replace(/ /g, '-'),
    family,
    category: 'sans-serif',
    subsets: [],
    italic: false,
    weights: [],
    variable: true
  });
  const families = [
    'Montserrat',
    'Montserrat Alternates',
    'Montserrat Subrayada',
    'Lato',
    'Playfair Display',
    'Playfair Display SC',
    'Open Sans'
  ].map(listed);

  it('matches a name whatever its case, the quotes around it or its runs of spaces, and nothing else', () => {
    for (const name of ['Montserrat', 'montserrat', "  'MONTSERRAT' ", '"Montserrat"'])
      expect(fontsourceFamilyNamed(families, name)?.id).toBe('montserrat');
    expect(fontsourceFamilyNamed(families, 'Open   Sans')?.id).toBe('open-sans');
    expect(fontsourceFamilyNamed(families, 'Montserat')).toBeUndefined();
    expect(fontsourceFamilyNamed(families, 'Montserrat Alt')).toBeUndefined();
    expect(fontsourceFamilyNamed(families, "''")).toBeUndefined();
    // A listed name with a run of spaces in it is the same name.
    expect(fontsourceFamilyNamed([listed('Spaced   Out')], 'spaced out')?.family).toBe('Spaced   Out');
    // Spaces inside the quotes a name comes in don't count either.
    expect(fontsourceFamilyNamed([listed('Spaced Out')], '"  Spaced Out  "')?.family).toBe('Spaced Out');
  });

  it('offers the names a few letters off first, then those holding the whole name, and never the name itself', () => {
    const names = families.map((f) => f.family);
    expect(closeFamilyNames(names, 'Montserat')).toEqual(['Montserrat']);
    expect(closeFamilyNames(names, 'Latto')).toEqual(['Lato']);
    // Two letters swapped are one slip.
    expect(closeFamilyNames(names, 'Ltao')).toEqual(['Lato']);
    // A short name is a word of the names it is in, never a piece of another word.
    expect(closeFamilyNames(['Anton SC', 'Dancing Script', 'Bad Script', 'Cormorant SC'], 'SC')).toEqual(['Anton SC', 'Cormorant SC']);
    expect(closeFamilyNames(names, 'Playfair')).toEqual(['Playfair Display', 'Playfair Display SC']);
    expect(closeFamilyNames(names, 'playfair display')).toEqual(['Playfair Display SC']);
    // The shorter name, holding less beside it, is the closer.
    expect(closeFamilyNames(names, 'Montserrat', 2)).toEqual(['Montserrat Subrayada', 'Montserrat Alternates']);
    expect(closeFamilyNames(names, 'Helvetica Now')).toEqual([]);
  });
});

describe('the families the app ships', () => {
  it('are exactly the catalogue, each file as library.json records it, with its licence', () => {
    expect(Object.keys(library).sort()).toEqual(FONT_LIBRARY.map((f) => f.id).sort());
    for (const f of FONT_LIBRARY) {
      const entry = library[f.id];
      expect(entry.family, f.id).toBe(f.name);
      expect(entry.package, f.id).toBe(f.package);
      expect(entry.license, f.id).toBe('OFL-1.1');
      expect(readFileSync(join(LIBRARY_DIR, f.id, 'LICENSE'), 'utf8'), f.id).toMatch(/SIL Open Font License/);
      for (const s of f.subsets)
        expect(
          entry.faces.some((x) => lib.subsetOf(f.id, x.file) === s),
          `${f.id} ${s}`
        ).toBe(true);
      for (const face of entry.faces) {
        const bytes = readFileSync(join(LIBRARY_DIR, f.id, face.file));
        expect(sha(bytes), face.file).toBe(face.sha256);
        expect(bytes.length, face.file).toBe(face.bytes);
      }
    }
  });

  it('are the family, style and kind of face the catalogue lists, read from their own font tables', async () => {
    for (const f of FONT_LIBRARY) {
      for (const face of library[f.id].faces) {
        const info = await fontInfo(readFileSync(join(LIBRARY_DIR, f.id, face.file)));
        // A variable file's tables may name only its default instance ("Fira Code Light"): the import takes the
        // package's name for the family, and each file's own style and weights.
        expect(info.family.startsWith(f.name), face.file).toBe(true);
        expect(info.style, face.file).toBe(face.style);
        if (f.category === 'monospace') expect(info.category, face.file).toBe('monospace');
      }
    }
  });

  it('include a variable monospace family with real italics, and Japanese and Arabic families', async () => {
    const mono = await fontInfo(readFileSync(join(LIBRARY_DIR, 'jetbrains-mono', 'jetbrains-mono-latin-wght-normal.woff2')));
    expect(mono).toMatchObject({ family: 'JetBrains Mono', category: 'monospace', weight: '100 800' });
    expect(
      jetbrains.faces
        .filter((f) => f.style === 'italic')
        .map((f) => lib.subsetOf('jetbrains-mono', f.file))
        .sort()
    ).toEqual(['latin', 'latin-ext']);
    expect(library['noto-sans-jp'].faces.filter((f) => lib.subsetOf('noto-sans-jp', f.file) === 'japanese').map((f) => f.weight)).toEqual([
      '400',
      '700'
    ]);
    expect(library['noto-naskh-arabic'].faces.some((f) => lib.subsetOf('noto-naskh-arabic', f.file) === 'arabic')).toBe(true);
  });

  it('are refused when a file is not the one library.json records', async () => {
    const dir = temp('damaged');
    mkdirSync(join(dir, 'jetbrains-mono'));
    writeFileSync(join(dir, 'library.json'), JSON.stringify({ 'jetbrains-mono': jetbrains }));
    writeFileSync(join(dir, 'jetbrains-mono', 'LICENSE'), 'SIL Open Font License');
    for (const f of jetbrains.faces)
      writeFileSync(join(dir, 'jetbrains-mono', f.file), readFileSync(join(LIBRARY_DIR, 'jetbrains-mono', f.file)));
    expect((await lib.bundledFamily(dir, 'jetbrains-mono')).files).toHaveLength(jetbrains.faces.length);
    lib.resetFontLibraryCaches();
    writeFileSync(join(dir, 'jetbrains-mono', jetbrains.faces[0].file), 'not a font');
    await expect(lib.bundledFamily(dir, 'jetbrains-mono')).rejects.toThrow('JetBrains Mono is damaged in the font library');
  });
});

describe('Fontsource stylesheets', () => {
  const rule = (file: string, range = 'U+0000-00FF') =>
    `@font-face {\n  font-family: 'Test Variable';\n  font-style: normal;\n  font-weight: 100 900;\n  src: url(./files/${file}) format('woff2-variations');\n  unicode-range: ${range};\n}\n`;

  it('give each subset by its exact name, and keep the numbered pieces CJK characters are split into (#2329)', () => {
    const css =
      rule('test-latin-ext-wght-normal.woff2') +
      rule('test-latin-wght-normal.woff2') +
      rule('test-0-wght-normal.woff2', 'U+4E00-4FFF') +
      rule('test-1-wght-normal.woff2', 'U+3041-30FF');
    expect(lib.facesFromCss('test', css, ['latin']).map((f) => f.file)).toEqual(['test-latin-wght-normal.woff2']);
    const all = lib.facesFromCss('test', css);
    expect(all.map((f) => f.file)).toEqual([
      'test-latin-ext-wght-normal.woff2',
      'test-latin-wght-normal.woff2',
      'test-0-wght-normal.woff2',
      'test-1-wght-normal.woff2'
    ]);
    expect(all[0]).toEqual({ file: 'test-latin-ext-wght-normal.woff2', style: 'normal', weight: '100 900', unicodeRange: 'U+0000-00FF' });
    expect(all[3]).toEqual({ file: 'test-1-wght-normal.woff2', style: 'normal', weight: '100 900', unicodeRange: 'U+3041-30FF' });
  });

  it('refuse a character range that is not one, and a numbered piece without one', () => {
    expect(() => lib.facesFromCss('test', rule('test-latin-wght-normal.woff2', 'U+ZZZZ, url(x)'))).toThrow();
    const bare = `@font-face {\n  font-family: 'Test';\n  font-style: normal;\n  font-weight: 100 900;\n  src: url(./files/test-0-wght-normal.woff2) format('woff2-variations');\n}\n`;
    expect(() => lib.facesFromCss('test', bare)).toThrow('declares a character range the library cannot read');
  });
});

/**
 * A fake Fontsource and jsDelivr: each URL's answer (a status alone for a failure), any other a 404, served from
 * loopback through the app's own fetch (safe-fetch-harness.ts); and every URL asked, with what it was asked with.
 */
function fakeFontsource(files: Record<string, Buffer | string | number>) {
  const asked: Array<{ url: string; init: Parameters<SafeFetch>[1] }> = [];
  const replies: Record<string, () => Response> = { '*': () => new Response('missing', { status: 404 }) };
  for (const [url, body] of Object.entries(files))
    replies[new URL(url).href] = () =>
      typeof body === 'number'
        ? new Response('nope', { status: body })
        : new Response(typeof body === 'string' ? body : new Uint8Array(body), { status: 200 });
  let web: ReturnType<typeof cannedWeb> | undefined;
  const fetcher = vi.fn<SafeFetch>(async (url, init) => {
    asked.push({ url, init });
    web ??= cannedWeb(replies);
    return (await web).fetch(url, init);
  });
  return { fetcher, asked };
}

/** What the fetch says of a server that answered `status`. */
const answered = (url: string, status: number): SafeFetchFailure => ({
  ok: false,
  code: 'http-status',
  message: 'The site did not send the file.',
  host: new URL(url).hostname,
  status,
  redirected: false
});

/** Fontsource as it serves "test-mono", made of JetBrains Mono's real files. */
function testMono(extra: Record<string, Buffer | string | number> = {}) {
  const base = 'https://cdn.jsdelivr.net/npm/@fontsource-variable/test-mono@1.2.3/';
  const faces = jetbrains.faces.filter((f) => f.style === 'normal');
  const css = faces
    .map(
      (f) =>
        `@font-face {\n  font-family: 'Test Mono Variable';\n  font-style: normal;\n  font-weight: 100 800;\n  src: url(./files/${f.file.replace('jetbrains-mono', 'test-mono')}) format('woff2-variations');\n  unicode-range: ${f.unicodeRange};\n}`
    )
    .join('\n');
  const files: Record<string, Buffer | string | number> = {
    'https://data.jsdelivr.com/v1/packages/npm/@fontsource-variable/test-mono/resolved': JSON.stringify({ version: '1.2.3' }),
    [`${base}metadata.json`]: JSON.stringify({
      family: 'Test Mono',
      category: 'monospace',
      styles: ['normal'],
      license: { type: 'OFL-1.1' }
    }),
    [`${base}index.css`]: css,
    [`${base}LICENSE`]: 'Copyright Test Mono Authors\n\nSIL Open Font License, Version 1.1',
    ...Object.fromEntries(
      faces.map((f) => [
        `${base}files/${f.file.replace('jetbrains-mono', 'test-mono')}`,
        readFileSync(join(LIBRARY_DIR, 'jetbrains-mono', f.file))
      ])
    ),
    ...extra
  };
  return { base, faces, ...fakeFontsource(files) };
}

describe('downloading a family from Fontsource', () => {
  it('pins the newest variable release and fetches its files and licence without credentials or redirects', async () => {
    const { fetcher, asked, faces } = testMono();
    const got = await lib.acquireFamily({ source: 'fontsource', id: 'test-mono' }, { resources: process.cwd(), fetch: fetcher });
    expect(got.family).toBe('Test Mono');
    expect(got.files.map((f) => f.name)).toEqual(faces.map((f) => f.file.replace('jetbrains-mono', 'test-mono')));
    expect(got.files[0].fontSource).toEqual({
      package: '@fontsource-variable/test-mono@1.2.3',
      license: 'OFL-1.1',
      notice: 'Copyright Test Mono Authors\n\nSIL Open Font License, Version 1.1',
      unicodeRange: faces[0].unicodeRange
    });
    for (const a of asked) {
      expect(a.init).toMatchObject({ httpsOnly: true, redirects: 'refuse' });
      expect(a.init.headers).toBeUndefined();
    }
    expect(new Set(asked.map((a) => new URL(a.url).hostname))).toEqual(new Set(['data.jsdelivr.com', 'cdn.jsdelivr.net']));
  });

  it('refuses a family under a licence a site may not serve, and asks for none of its files', async () => {
    const base = 'https://cdn.jsdelivr.net/npm/@fontsource-variable/test-mono@1.2.3/';
    const restricted = testMono({
      [`${base}metadata.json`]: JSON.stringify({ family: 'Test Mono', styles: ['normal'], license: { type: 'proprietary' } })
    });
    await expect(
      lib.acquireFamily({ source: 'fontsource', id: 'test-mono' }, { resources: process.cwd(), fetch: restricted.fetcher })
    ).rejects.toThrow('Test Mono is not under a license the font library can add (proprietary).');
    expect(restricted.asked.some((a) => a.url.endsWith('.woff2'))).toBe(false);
  });

  it('refuses a family whose name the site’s styles cannot hold, before fetching its files', async () => {
    const base = 'https://cdn.jsdelivr.net/npm/@fontsource-variable/test-mono@1.2.3/';
    const odd = testMono({
      [`${base}metadata.json`]: JSON.stringify({ family: "Test 'Mono'", styles: ['normal'], license: { type: 'OFL-1.1' } })
    });
    await expect(
      lib.acquireFamily({ source: 'fontsource', id: 'test-mono' }, { resources: process.cwd(), fetch: odd.fetcher })
    ).rejects.toThrow('has a name the site’s styles cannot use');
    expect(odd.asked.some((a) => a.url.endsWith('.css') || a.url.endsWith('.woff2'))).toBe(false);
  });

  it('stops reading a file past its cap, whether or not it says how large it is', async () => {
    const huge = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 20; i++) controller.enqueue(new Uint8Array(500_000));
        controller.close();
      }
    });
    const web = await cannedWeb({
      'https://cdn.jsdelivr.net/npm/x@1.0.0/files/a.woff2': () => new Response(huge, { status: 200 }),
      'https://cdn.jsdelivr.net/npm/x@1.0.0/files/b.woff2': () =>
        new Response('x', { status: 200, headers: { 'content-length': '9000000' } })
    });
    await expect(lib.fetchLimited('https://cdn.jsdelivr.net/npm/x@1.0.0/files/a.woff2', 1_000_000, web.fetch)).rejects.toThrow(
      'a.woff2 is larger than the font library takes.'
    );
    await expect(lib.fetchLimited('https://cdn.jsdelivr.net/npm/x@1.0.0/files/b.woff2', 1_000_000, web.fetch)).rejects.toThrow(
      'larger than the font library takes'
    );
  });

  it('asks no host but Fontsource and jsDelivr, and says when it cannot reach them', async () => {
    const fetcher = vi.fn<SafeFetch>();
    await expect(lib.fetchLimited('https://example.com/font.woff2', 10, fetcher)).rejects.toThrow('not example.com');
    await expect(lib.fetchLimited('http://cdn.jsdelivr.net/npm/x/a.woff2', 10, fetcher)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    // A server that hangs up.
    const offline = await cannedWeb({});
    await expect(lib.fetchLimited('https://cdn.jsdelivr.net/npm/x@1.0.0/a.woff2', 10, offline.fetch)).rejects.toThrow(
      'Fontsource could not be reached. Check your internet connection and try again.'
    );
    // A redirect is not followed, even to the library's own host.
    const moved = await cannedWeb({
      'https://cdn.jsdelivr.net/npm/x@1.0.0/a.woff2': () =>
        new Response(null, { status: 302, headers: { location: '/npm/x@1.0.1/a.woff2' } })
    });
    await expect(lib.fetchLimited('https://cdn.jsdelivr.net/npm/x@1.0.0/a.woff2', 10, moved.fetch)).rejects.toThrow(
      'Fontsource sent a.woff2 from another address, which the font library does not follow. Try again later.'
    );
    expect(moved.asked).toEqual(['https://cdn.jsdelivr.net/npm/x@1.0.0/a.woff2']);
    // A font file is one by its bytes: a page a server sends in its place is refused as it arrives.
    const page = await cannedWeb({ '*': () => new Response('<!doctype html><title>Not found</title>', { status: 200 }) });
    const plan = await lib.planFamily({ id: 'test-mono' }, testMono().fetcher);
    await expect(lib.downloadFamily(plan, page.fetch)).rejects.toThrow(/^test-mono-.*\.woff2 is not a font file the library can add\.$/);
  });

  it('lists the variable and static families under a licence it takes, without icon fonts (#5568)', () => {
    const rows = lib.parseListing(
      JSON.stringify([
        {
          id: 'zeta-sans',
          family: 'Zeta Sans',
          variable: true,
          license: 'OFL-1.1',
          category: 'sans-serif',
          subsets: ['latin'],
          styles: ['normal', 'italic'],
          weights: [700, 100, 400, 900]
        },
        {
          id: 'alpha-serif',
          family: 'Alpha Serif',
          variable: true,
          license: 'Apache-2.0',
          category: 'serif',
          subsets: ['latin'],
          styles: ['normal']
        },
        { id: 'static-only', family: 'Static Only', variable: false, license: 'OFL-1.1', category: 'serif' },
        { id: 'ufl-face', family: 'UFL Face', variable: true, license: 'UFL-1.0', category: 'sans-serif' },
        { id: 'material-symbols', family: 'Material Symbols', variable: true, license: 'Apache-2.0', category: 'icons' },
        { id: 'Bad ID', family: 'Bad', variable: true, license: 'OFL-1.1', category: 'serif' }
      ])
    );
    expect(rows).toEqual([
      { id: 'alpha-serif', family: 'Alpha Serif', category: 'serif', subsets: ['latin'], italic: false, weights: [], variable: true },
      { id: 'static-only', family: 'Static Only', category: 'serif', subsets: [], italic: false, weights: [], variable: false },
      {
        id: 'zeta-sans',
        family: 'Zeta Sans',
        category: 'sans-serif',
        subsets: ['latin'],
        italic: true,
        weights: [100, 400, 700, 900],
        variable: true
      }
    ]);
  });
});

/**
 * Fontsource as it serves "test-sans", a static family (#5568): `@fontsource/test-sans`, with a stylesheet for each
 * weight and its italic, a file for each subset, weight and style, and each file's size in jsDelivr's list of the
 * package. Its upright Latin and Latin Extended files at 400 and 700 are Noto Sans JP's real ones; any other is a
 * stand-in no test imports. A numbered subset is a slice of CJK characters, as Noto Sans JP's static package has.
 */
function testSans(
  opts: {
    weights?: number[];
    italic?: boolean;
    subsets?: string[];
    size?: (file: string) => number;
    variable?: boolean;
    /** Stylesheets the package lacks, as `700-italic`: Cardo has no italic Bold. */
    lacks?: string[];
    /** A file the package's list of files leaves out. */
    unsized?: string;
    extra?: Record<string, Buffer | string | number>;
  } = {}
) {
  const weights = opts.weights ?? [400, 700];
  const italic = opts.italic ?? false;
  const subsets = opts.subsets ?? ['latin', 'latin-ext'];
  const base = 'https://cdn.jsdelivr.net/npm/@fontsource/test-sans@3.0.0/';
  const noto = library['noto-sans-jp'].faces;
  const hex = (n: number) => n.toString(16).toUpperCase();
  // Latin's and Latin Extended's ranges as Fontsource gives them, a numbered piece sixteen CJK characters, Devanagari its block.
  const rangeOf = (subset: string) =>
    /^\d+$/.test(subset)
      ? `U+${hex(0x4e00 + Number(subset) * 16)}-${hex(0x4e00 + Number(subset) * 16 + 15)}`
      : (jetbrains.faces.find((f) => f.file === `jetbrains-mono-${subset}-wght-normal.woff2`)?.unicodeRange ?? 'U+0900-097F');
  const fileOf = (subset: string, w: number, style: string) => `test-sans-${subset}-${w}-${style}.woff2`;
  const sheet = (w: number, style: string) =>
    subsets
      .map(
        (subset) =>
          `/* test-sans-${subset}-${w}-${style} */\n@font-face {\n  font-family: 'Test Sans';\n  font-style: ${style};\n  font-display: swap;\n  font-weight: ${w};\n  src: url(./files/${fileOf(subset, w, style)}) format('woff2'), url(./files/${fileOf(subset, w, style).replace('.woff2', '.woff')}) format('woff');\n  unicode-range: ${rangeOf(subset)};\n}\n`
      )
      .join('\n');
  const styles = italic ? ['normal', 'italic'] : ['normal'];
  const sheetName = (w: number, style: string) => `${w}${style === 'italic' ? '-italic' : ''}`;
  const sheets = weights
    .flatMap((w) => styles.map((style) => ({ w, style })))
    .filter((x) => !opts.lacks?.includes(sheetName(x.w, x.style)));
  const all = sheets.flatMap(({ w, style }) => subsets.map((subset) => ({ subset, w, style, file: fileOf(subset, w, style) })));
  const stand = readFileSync(join(LIBRARY_DIR, 'jetbrains-mono', 'jetbrains-mono-latin-ext-wght-normal.woff2'));
  const bytesOf = (f: (typeof all)[number]) => {
    const real = noto.find((n) => n.file === `noto-sans-jp-${f.subset}-${f.w}-${f.style}.woff2`);
    return real ? readFileSync(join(LIBRARY_DIR, 'noto-sans-jp', real.file)) : stand;
  };
  const files: Record<string, Buffer | string | number> = {
    'https://data.jsdelivr.com/v1/packages/npm/@fontsource/test-sans/resolved': JSON.stringify({ version: '3.0.0' }),
    ...(opts.variable
      ? { 'https://data.jsdelivr.com/v1/packages/npm/@fontsource-variable/test-sans/resolved': JSON.stringify({ version: '9.9.9' }) }
      : {}),
    [`${base}metadata.json`]: JSON.stringify({
      id: 'test-sans',
      family: 'Test Sans',
      subsets,
      weights,
      styles: styles.slice().reverse(),
      variable: false,
      category: 'sans-serif',
      license: { type: 'OFL-1.1' }
    }),
    ...Object.fromEntries(sheets.map(({ w, style }) => [`${base}${sheetName(w, style)}.css`, sheet(w, style)])),
    'https://data.jsdelivr.com/v1/packages/npm/@fontsource/test-sans@3.0.0?structure=flat': JSON.stringify({
      type: 'npm',
      name: '@fontsource/test-sans',
      version: '3.0.0',
      files: [
        { name: '/metadata.json', size: 300 },
        ...sheets.map(({ w, style }) => ({ name: `/${sheetName(w, style)}.css`, size: 900 })),
        ...all
          .filter((f) => f.file !== opts.unsized)
          .map((f) => ({ name: `/files/${f.file}`, size: opts.size ? opts.size(f.file) : bytesOf(f).length }))
      ]
    }),
    [`${base}LICENSE`]: 'Copyright Test Sans Authors\n\nSIL Open Font License, Version 1.1',
    ...Object.fromEntries(all.map((f) => [`${base}files/${f.file}`, bytesOf(f)])),
    ...opts.extra
  };
  return { base, all, rangeOf, ...fakeFontsource(files) };
}

/** The weights and styles of a plan's faces, as "400 normal". */
const facesOf = (plan: { faces: Array<{ weight: string; style: string }> }) => [
  ...new Set(plan.faces.map((f) => `${f.weight} ${f.style}`))
];

describe('a static family from Fontsource (#5568)', () => {
  it('comes from its static package when it has no variable one, with every weight, italic and subset it offers', async () => {
    const weights = [100, 200, 300, 400, 500, 600, 700, 800, 900];
    const { fetcher, asked } = testSans({ weights, italic: true, subsets: ['devanagari', 'latin', 'latin-ext'] });
    const plan = await lib.planFamily({ id: 'test-sans' }, fetcher);
    expect(plan).toMatchObject({
      id: 'test-sans',
      family: 'Test Sans',
      category: 'sans-serif',
      package: '@fontsource/test-sans@3.0.0',
      license: 'OFL-1.1',
      subsets: ['devanagari', 'latin', 'latin-ext']
    });
    expect(plan.note).toBeUndefined();
    // Every weight, upright and italic, each in every subset, as its stylesheets give them.
    expect(plan.faces).toHaveLength(9 * 2 * 3);
    expect(facesOf(plan)).toEqual(weights.flatMap((w) => [`${w} normal`, `${w} italic`]));
    expect(plan.faces.find((f) => f.file === 'test-sans-latin-600-normal.woff2')).toMatchObject({ weight: '600', style: 'normal' });
    expect(plan.faces.every((f) => f.unicodeRange && /\.woff2$/.test(f.file))).toBe(true);
    // The variable build was asked for first, and only Fontsource and jsDelivr were asked.
    expect(asked[0].url).toBe('https://data.jsdelivr.com/v1/packages/npm/@fontsource-variable/test-sans/resolved');
    expect(asked.every((a) => /^https:\/\/(cdn|data)\.jsdelivr\.(net|com)\//.test(a.url))).toBe(true);
  });

  it('comes as a single weight when that is all it has', async () => {
    const { fetcher, asked } = testSans({ weights: [700] });
    const plan = await lib.planFamily({ id: 'test-sans' }, fetcher);
    expect(plan.faces.map((f) => [f.file, f.weight, f.style])).toEqual([
      ['test-sans-latin-700-normal.woff2', '700', 'normal'],
      ['test-sans-latin-ext-700-normal.woff2', '700', 'normal']
    ]);
    expect(plan.note).toBeUndefined();
    expect(asked.filter((a) => a.url.endsWith('.css')).map((a) => a.url.split('/').pop())).toEqual(['700.css']);
  });

  it('asks only for the stylesheets its package has, when a weight has no italic', async () => {
    // As Cardo: 400, 400 italic and 700, with no 700 italic.
    const { fetcher, asked } = testSans({ weights: [400, 700], italic: true, lacks: ['700-italic'] });
    const plan = await lib.planFamily({ id: 'test-sans' }, fetcher);
    expect(facesOf(plan)).toEqual(['400 normal', '400 italic', '700 normal']);
    expect(plan.note).toBeUndefined();
    expect(asked.some((a) => a.url.endsWith('700-italic.css'))).toBe(false);
  });

  it('finds static families in Fontsource’s whole catalogue, not only its variable ones', async () => {
    const row = {
      id: 'lato',
      family: 'Lato',
      subsets: ['latin', 'latin-ext'],
      weights: [100, 300, 400, 700, 900],
      styles: ['italic', 'normal'],
      defSubset: 'latin',
      variable: false,
      category: 'sans-serif',
      license: 'OFL-1.1',
      type: 'google'
    };
    const { fetcher, asked } = fakeFontsource({ 'https://api.fontsource.org/v1/fonts': JSON.stringify([row]) });
    expect(await lib.fontsourceListing(fetcher)).toEqual([
      {
        id: 'lato',
        family: 'Lato',
        category: 'sans-serif',
        subsets: ['latin', 'latin-ext'],
        italic: true,
        weights: [100, 300, 400, 700, 900],
        variable: false
      }
    ]);
    expect(asked.map((a) => a.url)).toEqual(['https://api.fontsource.org/v1/fonts']);
  });

  it('comes as its variable build when Fontsource has both, asking nothing of the static one', async () => {
    const { fetcher, asked } = testSans({ variable: true });
    // The variable package's own files are not in this fake: only which package was chosen matters.
    await expect(lib.planFamily({ id: 'test-sans' }, fetcher)).rejects.toThrow('Fontsource has no metadata.json.');
    expect(asked.map((a) => a.url)).toEqual([
      'https://data.jsdelivr.com/v1/packages/npm/@fontsource-variable/test-sans/resolved',
      'https://cdn.jsdelivr.net/npm/@fontsource-variable/test-sans@9.9.9/metadata.json'
    ]);
    // And a variable family keeps coming whole from its variable package, though a static one is there too.
    const mono = testMono({
      'https://data.jsdelivr.com/v1/packages/npm/@fontsource/test-mono/resolved': JSON.stringify({ version: '1.0.0' })
    });
    expect((await lib.planFamily({ id: 'test-mono' }, mono.fetcher)).package).toBe('@fontsource-variable/test-mono@1.2.3');
    expect(mono.asked.some((a) => a.url.includes('/@fontsource/'))).toBe(false);
  });

  it('never falls back to the static build when asking for the variable one failed for another reason', async () => {
    for (const status of [503, 429]) {
      const sans = testSans();
      const fetcher: SafeFetch = async (url, init) =>
        url.includes('@fontsource-variable/') ? answered(url, status) : sans.fetcher(url, init);
      await expect(lib.planFamily({ id: 'test-sans' }, fetcher)).rejects.toThrow(
        `Fontsource could not send resolved (error ${status}). Try again later.`
      );
      expect(sans.asked).toEqual([]);
    }
    // Nor when neither build exists.
    await expect(lib.planFamily({ id: 'no-such-family' }, fakeFontsource({}).fetcher)).rejects.toThrow('Fontsource has no no-such-family.');
  });

  it('takes the weights nearest Regular and Bold, each on its own, before the rest', () => {
    expect(lib.weightPriority([100, 200, 300, 400, 500, 600, 700, 800, 900])).toEqual([400, 700, 300, 500, 600, 800, 200, 900, 100]);
    // 800 is the nearest Bold, though 300 and 500 are as near Regular.
    expect(lib.weightPriority([300, 400, 500, 800])).toEqual([400, 800, 300, 500]);
    expect(lib.weightPriority([350, 450, 650, 750])).toEqual([350, 750, 450, 650]);
    expect(lib.weightPriority([900])).toEqual([900]);
  });

  it('brings the weights nearest Regular and Bold first when the whole family is larger than the library adds, and says which came', async () => {
    const weights = [100, 300, 400, 500, 700, 900];
    // Each file 3 MB: the uprights of 400 and 700 make 12 MB in two subsets, their italics 12 MB more, which is the cap.
    const big = testSans({ weights, italic: true, size: () => 3_000_000 });
    const plan = await lib.planFamily({ id: 'test-sans' }, big.fetcher);
    expect(facesOf(plan)).toEqual(['400 normal', '400 italic', '700 normal', '700 italic']);
    expect(plan.note).toBe(
      'Test Sans came with weights 400 and 700, with italics: its other faces are more than the font library adds at once.'
    );

    // At 4 MB a file, the italics no longer fit beside both uprights; Regular and Bold upright come before either italic.
    lib.resetFontLibraryCaches();
    const bigger = testSans({ weights, italic: true, size: () => 4_000_000 });
    const cut = await lib.planFamily({ id: 'test-sans' }, bigger.fetcher);
    expect(facesOf(cut)).toEqual(['400 normal', '400 italic', '700 normal']);
    expect(cut.note).toBe(
      'Test Sans came with weights 400 and 700, with italics for 400 only: its other faces are more than the font library adds at once.'
    );

    // At 5 MB a file only two faces fit, and both are upright: Bold before Regular's italic.
    lib.resetFontLibraryCaches();
    const biggest = testSans({ weights, italic: true, size: () => 5_000_000 });
    const two = await lib.planFamily({ id: 'test-sans' }, biggest.fetcher);
    expect(facesOf(two)).toEqual(['400 normal', '700 normal']);
    expect(two.note).toBe(
      'Test Sans came with weights 400 and 700, without italics: its other faces are more than the font library adds at once.'
    );

    // Sizes are each file's own: past Regular's large files, the small ones of the weights nearest it still fit.
    lib.resetFontLibraryCaches();
    const uneven = testSans({
      weights: [100, 300, 400, 500],
      size: (f) => (f.includes('-400-') ? 10_000_000 : f.includes('-100-') ? 4_000_000 : 1_000_000)
    });
    expect(facesOf(await lib.planFamily({ id: 'test-sans' }, uneven.fetcher))).toEqual(['300 normal', '400 normal', '500 normal']);

    // A family of none but large files is refused before anything downloads.
    lib.resetFontLibraryCaches();
    const huge = testSans({ weights: [400], size: () => 13_000_000 });
    await expect(lib.planFamily({ id: 'test-sans' }, huge.fetcher)).rejects.toThrow(
      'Test Sans is larger than the font library adds at once.'
    );
    expect(huge.asked.some((a) => a.url.includes('/files/'))).toBe(false);
  });

  it('keeps to the library’s 256 files, Regular and Bold first, when its characters come in many pieces', async () => {
    // As a static Japanese family: 127 numbered pieces and Latin for each weight, so two weights fill the 256 files.
    const subsets = [...Array.from({ length: 127 }, (_, i) => String(i)), 'latin'];
    const { fetcher } = testSans({ weights: [100, 400, 800, 900], subsets, size: () => 1000 });
    const plan = await lib.planFamily({ id: 'test-sans' }, fetcher);
    expect(facesOf(plan)).toEqual(['400 normal', '800 normal']);
    expect(plan.faces).toHaveLength(256);
    expect(plan.note).toBe('Test Sans came with weights 400 and 800: its other faces are more than the font library adds at once.');
  });

  it('refuses a family whose files Fontsource does not size, before downloading any', async () => {
    const { fetcher, asked } = testSans({ unsized: 'test-sans-latin-ext-700-normal.woff2' });
    await expect(lib.planFamily({ id: 'test-sans' }, fetcher)).rejects.toThrow(
      'Fontsource does not say how large test-sans-latin-ext-700-normal.woff2 is. Try again later.'
    );
    expect(asked.some((a) => a.url.includes('/files/'))).toBe(false);
  });

  it('lands in a project as a face for each weight and subset, served by the site with its licence, and once when added again', async () => {
    const { c, dir, key } = await openProject();
    const s = c.session!;
    const sans = testSans();
    network.fetch = sans.fetcher;
    const before = s.revision;
    const r = await c.addLibraryFont({ source: 'fontsource', id: 'test-sans' }, key);
    expect(r).toMatchObject({ ok: true, family: 'Test Sans', stack: expect.stringMatching(/^'Test Sans', /) });
    expect(r.note).toBeUndefined();
    expect(s.revision).toBe(before + 1);
    const fonts = r.assetIds!.map((id) => s.state.assets.assets[id]);
    // Each file's weight is its own, read from its tables: the real 400 and 700, not one face stretched over a range.
    expect(fonts.map((a) => `${a.originalName} ${a.font!.weight} ${a.font!.style}`).sort()).toEqual([
      'test-sans-latin-400-normal.woff2 400 normal',
      'test-sans-latin-700-normal.woff2 700 normal',
      'test-sans-latin-ext-400-normal.woff2 400 normal',
      'test-sans-latin-ext-700-normal.woff2 700 normal'
    ]);
    for (const a of fonts) {
      expect(a.font!.family).toBe('Test Sans');
      expect(a.fontSource).toMatchObject({
        package: '@fontsource/test-sans@3.0.0',
        license: 'OFL-1.1',
        notice: expect.stringContaining('SIL Open Font License')
      });
      expect(a.fontSource!.unicodeRange).toBe(sans.rangeOf(a.originalName!.includes('latin-ext') ? 'latin-ext' : 'latin'));
      expect(existsSync(join(dir, a.file))).toBe(true);
    }
    const used = { ...s.state, tokens: { ...s.state.tokens, overrides: { ...s.state.tokens.overrides, 'font.display': r.stack! } } };
    const css = fontFaceCss(used, new Set(['font.display']));
    for (const a of fonts)
      expect(css).toContain(
        `src: url('/assets/${a.file.split('/').pop()}') format('woff2');\n\tfont-weight: ${a.font!.weight};\n\tfont-style: normal;\n\tfont-display: swap;\n\tunicode-range: ${a.fontSource!.unicodeRange};`
      );
    expect(css).not.toMatch(/https?:/);
    const licenses = generateProject(used).get(FONT_LICENSES_FILE)!;
    expect(licenses.match(/^Test Sans: @fontsource\/test-sans@3\.0\.0 \(OFL-1\.1\)$/gm)).toHaveLength(1);

    // Added again: the same faces, nothing new to undo.
    const again = await c.addLibraryFont({ source: 'fontsource', id: 'test-sans' }, key);
    expect(again).toMatchObject({ ok: true, family: 'Test Sans' });
    expect([...again.assetIds!].sort()).toEqual([...r.assetIds!].sort());
    expect(s.revision).toBe(before + 1);
  });

  it('tells the author which weights came when not all of them fit', async () => {
    const { c, key } = await openProject();
    // Every file 6 MB on paper: Regular and Bold upright, in two subsets each, are all that fit in 24 MB.
    const sans = testSans({ weights: [300, 400, 700], size: () => 6_000_000 });
    network.fetch = sans.fetcher;
    const r = await c.addLibraryFont({ source: 'fontsource', id: 'test-sans' }, key);
    expect(r).toMatchObject({
      ok: true,
      family: 'Test Sans',
      note: 'Test Sans came with weights 400 and 700: its other faces are more than the font library adds at once.'
    });
    expect(r.assetIds!.map((id) => c.session!.state.assets.assets[id].originalName).sort()).toEqual([
      'test-sans-latin-400-normal.woff2',
      'test-sans-latin-700-normal.woff2',
      'test-sans-latin-ext-400-normal.woff2',
      'test-sans-latin-ext-700-normal.woff2'
    ]);
    expect(sans.asked.some((a) => a.url.includes('-300-'))).toBe(false);
  });

  it('previews in its Regular, and its facts list the weights it has', async () => {
    const { fetcher } = testSans({ weights: [100, 300, 400, 700, 900], italic: true });
    const p = await lib.previewFamily({ source: 'fontsource', id: 'test-sans' }, { resources: process.cwd(), fetch: fetcher });
    expect(p.files.map((f) => [f.file, f.weight])).toEqual([['test-sans-latin-400-normal.woff2', '400']]);
    expect(p.facts).toEqual({ weights: '100 900', steps: [100, 300, 400, 700, 900], italic: true, license: 'OFL-1.1' });
    expect(p.partial).toBe(false);
    // The author's own words bring the file their characters need, still in Regular.
    const own = await lib.previewFamily(
      { source: 'fontsource', id: 'test-sans' },
      { resources: process.cwd(), fetch: fetcher, text: 'Łódź' }
    );
    expect(own.files.map((f) => f.file).sort()).toEqual(['test-sans-latin-400-normal.woff2', 'test-sans-latin-ext-400-normal.woff2']);
    // A family without a Regular previews in the weight nearest it.
    lib.resetFontLibraryCaches();
    const light = testSans({ weights: [100, 350, 700] });
    const p2 = await lib.previewFamily(
      { source: 'fontsource', id: 'test-sans' },
      { resources: process.cwd(), fetch: light.fetcher, text: 'Łódź' }
    );
    expect(p2.files.map((f) => f.weight)).toEqual(['350', '350']);
  });
});

/**
 * Fontsource as it serves "test-jp", a variable Japanese family: a Latin file and `pieces` numbered files, the first
 * `pieces - 1` splitting U+4E00-9FFF between them and the last holding kana, as Noto Serif JP's do. `bytes(i)` is
 * numbered file i's content.
 */
function testJp(
  pieces = 120,
  bytes: (i: number) => Buffer = () => readFileSync(join(LIBRARY_DIR, 'jetbrains-mono', 'jetbrains-mono-latin-ext-wght-normal.woff2'))
) {
  const base = 'https://cdn.jsdelivr.net/npm/@fontsource-variable/test-jp@2.0.0/';
  const hex = (n: number) => n.toString(16).toUpperCase();
  const span = Math.floor((0xa000 - 0x4e00) / (pieces - 1));
  const ranges = Array.from({ length: pieces }, (_, i) =>
    i === pieces - 1 ? 'U+3041-30FF' : `U+${hex(0x4e00 + i * span)}-${hex(Math.min(0x9fff, 0x4e00 + (i + 1) * span - 1))}`
  );
  const latin = jetbrains.faces.find((f) => f.file === 'jetbrains-mono-latin-wght-normal.woff2')!;
  const rule = (file: string, range: string) =>
    `@font-face {\n  font-family: 'Test JP Variable';\n  font-style: normal;\n  font-weight: 200 900;\n  src: url(./files/${file}) format('woff2-variations');\n  unicode-range: ${range};\n}\n`;
  const css =
    ranges.map((r, i) => rule(`test-jp-${i}-wght-normal.woff2`, r)).join('') + rule('test-jp-latin-wght-normal.woff2', latin.unicodeRange!);
  const files: Record<string, Buffer | string | number> = {
    'https://data.jsdelivr.com/v1/packages/npm/@fontsource-variable/test-jp/resolved': JSON.stringify({ version: '2.0.0' }),
    // As Noto Serif JP's: Japanese among its subsets, though its default subset is Latin.
    [`${base}metadata.json`]: JSON.stringify({
      family: 'Test JP',
      category: 'serif',
      styles: ['normal'],
      subsets: ['cyrillic', 'japanese', 'latin', 'latin-ext', 'vietnamese'],
      defSubset: 'latin',
      license: { type: 'OFL-1.1' }
    }),
    [`${base}index.css`]: css,
    [`${base}LICENSE`]: 'Copyright Test JP Authors\n\nSIL Open Font License, Version 1.1',
    [`${base}files/test-jp-latin-wght-normal.woff2`]: readFileSync(join(LIBRARY_DIR, 'jetbrains-mono', latin.file)),
    ...Object.fromEntries(ranges.map((_, i) => [`${base}files/test-jp-${i}-wght-normal.woff2`, bytes(i)]))
  };
  return { base, ranges, latinRange: latin.unicodeRange!, ...fakeFontsource(files) };
}

describe('a Chinese, Japanese or Korean family from Fontsource (#2329)', () => {
  it('downloads every numbered piece of its characters, each for its own range, in the stylesheet’s order', async () => {
    const { fetcher, asked, ranges } = testJp();
    const got = await lib.acquireFamily({ source: 'fontsource', id: 'test-jp' }, { resources: process.cwd(), fetch: fetcher });
    expect(got.family).toBe('Test JP');
    expect(got.files.map((f) => f.name)).toEqual([
      ...ranges.map((_, i) => `test-jp-${i}-wght-normal.woff2`),
      'test-jp-latin-wght-normal.woff2'
    ]);
    expect(got.files.slice(0, -1).map((f) => f.fontSource.unicodeRange)).toEqual(ranges);
    expect(got).not.toHaveProperty('note');
    // Each file asked for once.
    const woff2 = asked.map((a) => a.url).filter((u) => u.endsWith('.woff2'));
    expect(woff2).toHaveLength(ranges.length + 1);
    expect(new Set(woff2).size).toBe(woff2.length);
  });

  it('stops at the first file that fails, adding none of the family', async () => {
    const { fetcher, asked, base } = testJp();
    const failing = vi.fn<SafeFetch>(async (url, init) =>
      url === `${base}files/test-jp-5-wght-normal.woff2` ? answered(url, 500) : fetcher(url, init)
    );
    await expect(lib.acquireFamily({ source: 'fontsource', id: 'test-jp' }, { resources: process.cwd(), fetch: failing })).rejects.toThrow(
      'Fontsource could not send test-jp-5-wght-normal.woff2 (error 500).'
    );
    // The downloads after it were never started.
    expect(asked.filter((a) => a.url.endsWith('.woff2')).length).toBeLessThan(20);
  });

  it('takes a family of up to 256 files, and refuses one of more', async () => {
    // 255 numbered pieces and a Latin file.
    expect((await lib.planFamily({ id: 'test-jp' }, testJp(255).fetcher)).faces).toHaveLength(256);
    await expect(lib.planFamily({ id: 'test-jp' }, testJp(256).fetcher)).rejects.toThrow(
      'Test JP has more files than the font library adds at once.'
    );
  });

  it('previews in Japanese, from the pieces that have the sample’s characters and the Latin file', async () => {
    const { fetcher, asked, ranges, latinRange } = testJp();
    const r = await lib.previewFamily({ source: 'fontsource', id: 'test-jp' }, { resources: process.cwd(), fetch: fetcher });
    expect(r.sample).toBe('日本語のウェブサイト');
    const piece = (ch: string) => ranges.findIndex((range) => unicodeRangeHas(range, ch.codePointAt(0)!));
    const want = [...new Set(['日', '本', '語', 'の'].map(piece))];
    expect(r.files.map((f) => f.unicodeRange)).toEqual([...want.map((i) => ranges[i]), latinRange]);
    // Only those files were fetched.
    expect(asked.filter((a) => a.url.endsWith('.woff2'))).toHaveLength(want.length + 1);
  });

  it('lands in a project whole, every piece served for its own characters', async () => {
    const { c, key } = await openProject();
    const s = c.session!;
    // Three distinct real files, so the importer keeps each as its own asset.
    const real = [
      join(LIBRARY_DIR, 'fira-code', 'fira-code-latin-wght-normal.woff2'),
      join(LIBRARY_DIR, 'fira-code', 'fira-code-latin-ext-wght-normal.woff2'),
      join(LIBRARY_DIR, 'jetbrains-mono', 'jetbrains-mono-latin-ext-wght-normal.woff2')
    ];
    const { fetcher, ranges } = testJp(3, (i) => readFileSync(real[i]));
    network.fetch = fetcher;
    const r = await c.addLibraryFont({ source: 'fontsource', id: 'test-jp' }, key);
    expect(r).toMatchObject({ ok: true, family: 'Test JP' });
    expect(r).not.toHaveProperty('note');
    expect(r.assetIds).toHaveLength(4);
    const css = fontFaceCss(s.state);
    for (const range of ranges) expect(css).toContain(`unicode-range: ${range};`);
  });
});

describe('font library previews (#2329)', () => {
  it('draw a family in the script it is for, else in Latin', () => {
    expect(lib.previewSample(['cyrillic', 'japanese', 'latin', 'latin-ext', 'vietnamese'])).toBe('日本語のウェブサイト');
    // Each in its own script's characters.
    expect(lib.previewSample(['cyrillic', 'korean', 'latin'])).toMatch(/^[\uAC00-\uD7AF ]+$/);
    expect(lib.previewSample(['chinese-traditional', 'latin'])).toMatch(/^[\u4E00-\u9FFF]+$/);
    expect(lib.previewSample(['chinese-traditional', 'latin'])).not.toBe(lib.previewSample(['chinese-simplified', 'latin']));
    expect(lib.previewSample(['hebrew', 'latin', 'latin-ext'])).toMatch(/^[\u0590-\u05FF ]+$/);
    // A Latin family that also covers Hebrew, Cyrillic and Greek (Open Sans) is a Latin family; one named for its
    // script is that script's whatever else it covers.
    expect(lib.previewSample(['cyrillic-ext', 'greek-ext', 'hebrew', 'latin', 'latin-ext'])).toBe(LIBRARY_SAMPLE);
    expect(lib.previewSample(['cyrillic', 'devanagari', 'greek', 'latin', 'vietnamese'])).toBe(LIBRARY_SAMPLE);
    expect(lib.previewSample(['cyrillic', 'hebrew', 'latin'], 'Noto Sans Hebrew')).toMatch(/^[\u0590-\u05FF ]+$/);
    expect(lib.previewSample(['arabic', 'latin'])).toMatch(/^[\u0600-\u06FF ]+$/);
    expect(lib.previewSample(['devanagari', 'latin', 'latin-ext'])).toMatch(/^[\u0900-\u097F ]+$/);
    expect(lib.previewSample(['bengali', 'latin', 'latin-ext'])).toMatch(/^[\u0980-\u09FF]+$/);
    expect(lib.previewSample(['cyrillic', 'cyrillic-ext'])).toMatch(/^[\u0400-\u04FF ]+$/);
    // A script with no line of its own draws in FONT_SCRIPTS' letters of it.
    expect(lib.previewSample(['armenian', 'latin'])).toBe('Աա Բբ Գգ');
    expect(lib.previewSample(['cyrillic', 'greek', 'latin', 'latin-ext'])).toBe(LIBRARY_SAMPLE);
    expect(lib.previewSample([])).toBe(LIBRARY_SAMPLE);
  });

  it('draw a shipped family from its own files: Japanese for Noto Sans JP, Latin for JetBrains Mono', async () => {
    const jp = await lib.previewFamily({ source: 'bundled', id: 'noto-sans-jp' }, { resources: process.cwd() });
    expect(jp.sample).toBe('日本語のウェブサイト');
    const faces = library['noto-sans-jp'].faces;
    const japanese = faces.filter((f) => f.style === 'normal' && lib.subsetOf('noto-sans-jp', f.file) === 'japanese');
    // A file with the sample's characters, and the Latin one.
    expect(jp.files.length).toBeGreaterThanOrEqual(2);
    expect(japanese.map((f) => f.unicodeRange)).toContain(jp.files[0].unicodeRange);
    expect(jp.files.at(-1)!.unicodeRange).toBe(
      faces.find((f) => f.style === 'normal' && lib.subsetOf('noto-sans-jp', f.file) === 'latin')!.unicodeRange
    );
    const arabic = await lib.previewFamily({ source: 'bundled', id: 'noto-naskh-arabic' }, { resources: process.cwd() });
    expect(arabic.sample).toBe(SCRIPT_SAMPLES.arabic);
    const mono = await lib.previewFamily({ source: 'bundled', id: 'jetbrains-mono' }, { resources: process.cwd() });
    expect(mono.sample).toBe(LIBRARY_SAMPLE);
    expect(mono.files).toHaveLength(1);
    expect(mono.files[0].bytes.equals(readFileSync(join(LIBRARY_DIR, 'jetbrains-mono', 'jetbrains-mono-latin-wght-normal.woff2')))).toBe(
      true
    );
  });

  it('bring the files the author’s own words need, Latin Extended for “Łódź”', async () => {
    const r = await lib.previewFamily({ source: 'bundled', id: 'fira-code' }, { resources: process.cwd(), text: 'Łódź 2026' });
    expect(r.sample).toBe(LIBRARY_SAMPLE);
    expect(r.files.map((f) => f.file).sort()).toEqual(['fira-code-latin-ext-wght-normal.woff2', 'fira-code-latin-wght-normal.woff2']);
    const ext = readFileSync(join(LIBRARY_DIR, 'fira-code', 'fira-code-latin-ext-wght-normal.woff2'));
    expect(r.files.find((f) => f.file === 'fira-code-latin-ext-wght-normal.woff2')!.bytes.equals(ext)).toBe(true);
    // Words Latin covers need nothing more.
    expect(
      (await lib.previewFamily({ source: 'bundled', id: 'fira-code' }, { resources: process.cwd(), text: 'Acme 2026' })).files.map(
        (f) => f.file
      )
    ).toEqual(['fira-code-latin-wght-normal.woff2']);
  });

  it('draw with the files that arrive when one of them fails', async () => {
    const { fetcher, base } = testJp();
    const failing = vi.fn<SafeFetch>(async (url, init) =>
      url === `${base}files/test-jp-0-wght-normal.woff2` ? answered(url, 500) : fetcher(url, init)
    );
    // U+4E00 is in piece 0, U+4EB0 in piece 1.
    const r = await lib.previewFamily(
      { source: 'fontsource', id: 'test-jp' },
      { resources: process.cwd(), fetch: failing, text: '\u4e00\u4eb0' }
    );
    expect(r.files.map((f) => f.file)).toEqual(['test-jp-1-wght-normal.woff2', 'test-jp-latin-wght-normal.woff2']);
    // Nothing arriving is a failure the author can retry.
    lib.resetFontLibraryCaches();
    const offline = vi.fn<SafeFetch>(async (url, init) => (url.endsWith('.woff2') ? answered(url, 500) : fetcher(url, init)));
    await expect(lib.previewFamily({ source: 'fontsource', id: 'test-jp' }, { resources: process.cwd(), fetch: offline })).rejects.toThrow(
      'Fontsource could not send'
    );
  });

  it('draw the author’s words with up to twelve files, eleven for their characters and the Latin one', async () => {
    const { fetcher } = testJp(120);
    // Kanji from forty pieces, the first eleven of which are drawn: the sample's own pieces take no room.
    const text = Array.from({ length: 40 }, (_, i) => String.fromCodePoint(0x4e00 + i * 176)).join('');
    const r = await lib.previewFamily({ source: 'fontsource', id: 'test-jp' }, { resources: process.cwd(), fetch: fetcher, text });
    expect(r.sample).toBe('日本語のウェブサイト');
    expect(r.files.map((f) => f.file)).toEqual([
      ...Array.from({ length: 11 }, (_, i) => `test-jp-${i}-wght-normal.woff2`),
      'test-jp-latin-wght-normal.woff2'
    ]);
  });
});

/** A Business site opened in the Controller, without sample pictures. */
async function openProject() {
  const dir = temp('project');
  const created = await ProjectSession.create(dir, createStarterState('business', 'Type Foundry', false));
  await created.close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, dir, key: c.snapshot()!.workspaceKey as string };
}

describe('adding a family from the font library to a project', () => {
  it('reads every file in the media worker before any is written, and changes nothing when the worker fails (#4282)', async () => {
    const { c, key } = await openProject();
    const s = c.session!;
    const before = s.revision;
    inlineMedia.kinds.length = 0;
    inlineMedia.fail = true;
    try {
      const r = await c.addLibraryFont({ source: 'bundled', id: 'jetbrains-mono' }, key);
      expect(r).toMatchObject({
        ok: false,
        message: expect.stringMatching(/^JetBrains Mono was not added because \S+ could not be read\. Try again\.$/)
      });
    } finally {
      inlineMedia.fail = false;
    }
    // Only the first file was asked about: the family stopped there, before the importer read any.
    expect(inlineMedia.kinds.filter((k) => k === 'font' || k === 'woff2')).toEqual(['font']);
    expect(s.revision).toBe(before);
  });

  it('imports every file as the project’s own font, with its licence and character range, as one change', async () => {
    const { c, dir, key } = await openProject();
    const s = c.session!;
    const before = s.revision;
    const entries = s.historyInfo().entries.length;
    const r = await c.addLibraryFont({ source: 'bundled', id: 'jetbrains-mono' }, key);
    expect(r).toMatchObject({
      ok: true,
      family: 'JetBrains Mono',
      stack: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
    });
    expect(s.revision).toBe(before + 1);
    expect(
      s
        .historyInfo()
        .entries.slice(entries)
        .map((e) => e.label)
    ).toEqual(['Add JetBrains Mono']);
    const fonts = r.assetIds!.map((id) => s.state.assets.assets[id]);
    expect(fonts).toHaveLength(jetbrains.faces.length);
    for (const a of fonts) {
      expect(a.font).toMatchObject({ family: 'JetBrains Mono', category: 'monospace' });
      expect(a.fontSource).toMatchObject({
        package: '@fontsource-variable/jetbrains-mono@5.3.0',
        license: 'OFL-1.1',
        notice: expect.stringContaining('SIL Open Font License')
      });
      expect(a.fontSource!.unicodeRange).toBe(jetbrains.faces.find((f) => f.file === a.originalName)!.unicodeRange);
      expect(existsSync(join(dir, a.file))).toBe(true);
    }
    expect(fonts.map((a) => a.font!.style).sort()).toEqual(['italic', 'italic', 'normal', 'normal']);
    // The generated site serves them itself, each subset for its own characters, with the licence beside them, once the site uses the family.
    const used = { ...s.state, tokens: { ...s.state.tokens, overrides: { ...s.state.tokens.overrides, 'font.display': r.stack! } } };
    const css = fontFaceCss(used, new Set(['font.display']));
    // Each file's rule carries that file's own range.
    for (const a of fonts)
      expect(css).toContain(
        `src: url('/assets/${a.file.split('/').pop()}') format('woff2');\n\tfont-weight: 100 800;\n\tfont-style: ${a.font!.style};\n\tfont-display: swap;\n\tunicode-range: ${a.fontSource!.unicodeRange};`
      );
    expect(css).not.toMatch(/https?:/);
    const notice = fontLicenseNotice(used, new Set(['font.display']))!;
    expect(notice.match(/JetBrains Mono: @fontsource-variable\/jetbrains-mono@5\.3\.0 \(OFL-1\.1\)/g)).toHaveLength(1);
    // The website's licence file lists them after the theme's own fonts (#2258).
    const licenses = generateProject(used).get(FONT_LICENSES_FILE)!;
    expect(licenses).toMatch(/^Fonts this site serves that come with the Foundation theme[^]*Inter \(OFL-1\.1\)/);
    expect(licenses.endsWith(notice)).toBe(true);
    expect(licenses.split(notice)).toHaveLength(2);
    // Added again, it is the same family, with nothing new to undo.
    const again = await c.addLibraryFont({ source: 'bundled', id: 'jetbrains-mono' }, key);
    expect(again).toMatchObject({ ok: true, family: 'JetBrains Mono' });
    expect([...again.assetIds!].sort()).toEqual([...r.assetIds!].sort());
    expect(s.revision).toBe(before + 1);
    expect(s.historyInfo().entries).toHaveLength(entries + 1);
  });

  it('downloads a Fontsource family into the project that asked, and adds nothing when one of its files fails', async () => {
    const { c, key } = await openProject();
    const s = c.session!;
    const good = testMono();
    network.fetch = good.fetcher;
    const r = await c.addLibraryFont({ source: 'fontsource', id: 'test-mono' }, key);
    // Named as Fontsource names the family, whatever its files' tables say (here, JetBrains Mono's).
    expect(r).toMatchObject({ ok: true, family: 'Test Mono', stack: "'Test Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace" });
    expect(r.assetIds!.map((id) => s.state.assets.assets[id].font!.family)).toEqual(r.assetIds!.map(() => 'Test Mono'));
    expect(r.assetIds!.map((id) => s.state.assets.assets[id].fontSource!.package)).toEqual(
      r.assetIds!.map(() => '@fontsource-variable/test-mono@1.2.3')
    );

    lib.resetFontLibraryCaches();
    const { c: c2, key: key2 } = await openProject();
    const broken = testMono({ [`${good.base}files/test-mono-latin-wght-normal.woff2`]: Buffer.from('wOF2 but not really a font') });
    network.fetch = broken.fetcher;
    const revision = c2.session!.revision;
    const files = () =>
      existsSync(join(c2.session!.dir, 'static', 'assets')) ? readdirSync(join(c2.session!.dir, 'static', 'assets')).sort() : [];
    const before = files();
    const failed = await c2.addLibraryFont({ source: 'fontsource', id: 'test-mono' }, key2);
    expect(failed).toMatchObject({
      ok: false,
      message: expect.stringContaining('Test Mono was not added because test-mono-latin-wght-normal.woff2 is not a font the site can use')
    });
    expect(c2.session!.revision).toBe(revision);
    // Not one file of the family was written, the good one included.
    expect(files()).toEqual(before);
    expect(Object.values(c2.session!.state.assets.assets).filter((a) => a.kind === 'font')).toEqual([]);
  });

  it('adds nothing to a project closed while the family downloads, or to one opened in its place', async () => {
    const { c, key } = await openProject();
    const { fetcher } = testMono();
    let release!: () => void;
    let reached!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const atLicence = new Promise<void>((r) => (reached = r));
    network.fetch = async (url, init) => {
      if (url.endsWith('LICENSE')) {
        reached();
        await held;
      }
      return fetcher(url, init);
    };
    const importing = vi.spyOn(partOf<Pick<typeof c, 'importAssets'>>(c, 'assets'), 'importAssets');
    const adding = c.addLibraryFont({ source: 'fontsource', id: 'test-mono' }, key);
    await atLicence;
    const dir = c.session!.dir;
    await c.closeProject();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    release();
    expect(await adding).toEqual({ ok: false, message: 'The project was closed before the font could be added.' });
    expect(importing).not.toHaveBeenCalled();
    expect(Object.values(c.session!.state.assets.assets).filter((a) => a.kind === 'font')).toEqual([]);
    // A request naming an opening that has gone adds nothing either.
    expect(await c.addLibraryFont({ source: 'bundled', id: 'jetbrains-mono' }, key)).toEqual({
      ok: false,
      message: 'That project is no longer open.'
    });
  });

  it('adds the faces a family lacks under the name the project already gives it, as one change', async () => {
    const { c, key } = await openProject();
    const s = c.session!;
    // One face imported by hand, under the name its own tables give it ("Fira Code Light" in its legacy family, "Fira Code" once its default weight is stripped).
    const by = join(temp('by-hand'), 'fira-code-latin-wght-normal.woff2');
    writeFileSync(by, readFileSync(join(LIBRARY_DIR, 'fira-code', 'fira-code-latin-wght-normal.woff2')));
    const manual = await c.importAssets([by], 'font');
    expect(manual.ok).toBe(true);
    expect(s.state.assets.assets[manual.assetIds[0]].font!.family).toBe('Fira Code');
    const entries = s.historyInfo().entries.length;
    const r = await c.addLibraryFont({ source: 'bundled', id: 'fira-code' }, key);
    expect(r).toMatchObject({ ok: true, family: 'Fira Code' });
    const faces = r.assetIds!.map((id) => s.state.assets.assets[id]);
    expect(faces.map((a) => a.font!.family)).toEqual(['Fira Code', 'Fira Code']);
    // The file the project had learns where it came from, in the same change as the file added beside it.
    expect(faces.every((a) => a.fontSource?.package === '@fontsource-variable/fira-code@5.3.0')).toBe(true);
    for (const a of faces)
      expect(a.fontSource!.unicodeRange, a.originalName).toBe(
        library['fira-code'].faces.find((f) => f.file === a.originalName)!.unicodeRange
      );
    expect(
      s
        .historyInfo()
        .entries.slice(entries)
        .map((e) => e.label)
    ).toEqual(['Add Fira Code']);
  });

  it('names the family as the library does when its files name only their default instance', async () => {
    const { c, key } = await openProject();
    const r = await c.addLibraryFont({ source: 'bundled', id: 'newsreader' }, key);
    expect(r).toMatchObject({ ok: true, family: 'Newsreader', stack: "'Newsreader', Georgia, 'Times New Roman', serif" });
    const names = r.assetIds!.map((id) => c.session!.state.assets.assets[id].name).sort();
    expect(names).toEqual(['Newsreader Variable', 'Newsreader Variable', 'Newsreader Variable Italic', 'Newsreader Variable Italic']);
  });

  it('never mixes two releases of one family', async () => {
    const { c, key } = await openProject();
    expect((await c.addLibraryFont({ source: 'bundled', id: 'jetbrains-mono' }, key)).ok).toBe(true);
    const revision = c.session!.revision;
    const base = 'https://cdn.jsdelivr.net/npm/@fontsource-variable/test-mono@1.2.3/';
    const newer = testMono({
      [`${base}metadata.json`]: JSON.stringify({
        family: 'JetBrains Mono',
        category: 'monospace',
        styles: ['normal'],
        license: { type: 'OFL-1.1' }
      })
    });
    network.fetch = newer.fetcher;
    expect(await c.addLibraryFont({ source: 'fontsource', id: 'test-mono' }, key)).toEqual({
      ok: false,
      message:
        'JetBrains Mono is already in your fonts from @fontsource-variable/jetbrains-mono@5.3.0. Remove its files in Assets first to add @fontsource-variable/test-mono@1.2.3.'
    });
    expect(c.session!.revision).toBe(revision);
  });

  it('lands a family an AI run chose as one of that run’s own changes, with its licence, and nothing for a stopped or other run (#2284)', async () => {
    const { c, dir } = await openProject();
    const s = c.session!;
    const fonts = c.agentFontLibrary()!;
    let running: string | null = 'run_fonts';
    c.aiRunId = () => running;
    c.aiBusy = () => running !== null;
    expect(await s.beginRun('run_fonts')).toBeNull();
    const before = s.revision;
    const entries = s.historyInfo().entries.length;
    const live = () => new AbortController().signal;
    // The editor's own picker still waits for the assistant; another run's, or a stopped one's, adds nothing.
    expect(await c.addLibraryFont({ source: 'bundled', id: 'jetbrains-mono' }, c.snapshot()!.workspaceKey as string)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/AI is making changes/)
    });
    expect(await fonts.add('run_other', { source: 'bundled', id: 'jetbrains-mono' }, live())).toMatchObject({
      ok: false,
      message: 'Canceled'
    });
    expect(await fonts.add('run_fonts', { source: 'bundled', id: 'jetbrains-mono' }, AbortSignal.abort())).toMatchObject({
      ok: false,
      message: 'Canceled'
    });
    expect(s.revision).toBe(before);
    const r = await fonts.add('run_fonts', { source: 'bundled', id: 'jetbrains-mono' }, live());
    expect(r).toMatchObject({
      ok: true,
      family: 'JetBrains Mono',
      stack: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
    });
    expect(r.ops!.filter((o) => o.type === 'asset.add')).toHaveLength(jetbrains.faces.length);
    const added = Object.values(s.state.assets.assets).filter((a) => a.font?.family === 'JetBrains Mono');
    expect(added).toHaveLength(jetbrains.faces.length);
    for (const a of added) {
      expect(a.fontSource).toMatchObject({ package: '@fontsource-variable/jetbrains-mono@5.3.0', license: 'OFL-1.1' });
      expect(existsSync(join(dir, a.file))).toBe(true);
    }
    // Provisional, as every change a run makes: no History step of its own.
    expect(s.revision).toBe(before + 1);
    expect(s.historyInfo().entries).toHaveLength(entries);
    // Chosen again, it is the same family, with nothing new.
    expect(await fonts.add('run_fonts', { source: 'bundled', id: 'jetbrains-mono' }, live())).toMatchObject({
      ok: true,
      family: 'JetBrains Mono',
      ops: []
    });
    expect(s.revision).toBe(before + 1);
    running = null;
  });

  /** Fontsource's list with Test Mono on it, as its catalogue serves it. */
  const listingWithTestMono = JSON.stringify([
    {
      id: 'test-mono',
      family: 'Test Mono',
      subsets: ['latin'],
      weights: [100, 800],
      styles: ['normal'],
      variable: true,
      category: 'monospace',
      license: 'OFL-1.1',
      type: 'google'
    }
  ]);

  it('lands a Fontsource family an AI run chose, by the ID Fontsource lists it under, and asks nothing for one it does not list (#5569)', async () => {
    const { c } = await openProject();
    const s = c.session!;
    const fonts = c.agentFontLibrary()!;
    let running: string | null = 'run_fonts';
    c.aiRunId = () => running;
    c.aiBusy = () => running !== null;
    expect(await s.beginRun('run_fonts')).toBeNull();
    const web = testMono({ 'https://api.fontsource.org/v1/fonts': listingWithTestMono });
    network.fetch = web.fetcher;
    const live = () => new AbortController().signal;
    expect(await fonts.fontsource(live())).toMatchObject({ ok: true, families: [expect.objectContaining({ id: 'test-mono' })] });
    // An ID Fontsource doesn't list is never asked of its packages.
    expect(await fonts.add('run_fonts', { source: 'fontsource', id: 'not-listed' }, live())).toEqual({
      ok: false,
      message: 'That font is not on Fontsource.'
    });
    expect(web.asked.map((a) => a.url)).toEqual(['https://api.fontsource.org/v1/fonts']);
    const before = s.revision;
    const r = await fonts.add('run_fonts', { source: 'fontsource', id: 'test-mono' }, live());
    expect(r).toMatchObject({ ok: true, family: 'Test Mono', stack: "'Test Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace" });
    expect(r.ops!.filter((o) => o.type === 'asset.add')).toHaveLength(web.faces.length);
    for (const a of Object.values(s.state.assets.assets).filter((x) => x.font?.family === 'Test Mono'))
      expect(a.fontSource).toMatchObject({ package: '@fontsource-variable/test-mono@1.2.3', license: 'OFL-1.1' });
    // One of the run's own changes, with no History step of its own.
    expect(s.revision).toBe(before + 1);
    running = null;
  });

  it('says why Fontsource’s list could not be had, and asks again once it can be (#5569)', async () => {
    const { c } = await openProject();
    const fonts = c.agentFontLibrary()!;
    c.aiRunId = () => 'run_fonts';
    const down = testMono({ 'https://api.fontsource.org/v1/fonts': 503 });
    network.fetch = down.fetcher;
    const failed = { ok: false, message: 'Fontsource could not send fonts (error 503). Try again later.' };
    expect(await fonts.fontsource(new AbortController().signal)).toEqual(failed);
    // An add asked meanwhile is refused as the list was, and asks nothing of the family's package.
    expect(await fonts.add('run_fonts', { source: 'fontsource', id: 'test-mono' }, new AbortController().signal)).toEqual(failed);
    expect(down.asked.map((a) => a.url)).toEqual(['https://api.fontsource.org/v1/fonts', 'https://api.fontsource.org/v1/fonts']);
    network.fetch = fakeFontsource({ 'https://api.fontsource.org/v1/fonts': listingWithTestMono }).fetcher;
    expect(await fonts.fontsource(new AbortController().signal)).toMatchObject({ ok: true });
  });

  it.each([
    ['while it plans the family', 'metadata.json'],
    ['while a file downloads', '.woff2']
  ])('stops a Fontsource download when the run is stopped %s, and adds nothing (#5569)', async (_when, holdAt) => {
    const { c } = await openProject();
    const s = c.session!;
    const fonts = c.agentFontLibrary()!;
    c.aiRunId = () => 'run_fonts';
    c.aiBusy = () => true;
    expect(await s.beginRun('run_fonts')).toBeNull();
    const web = testMono({ 'https://api.fontsource.org/v1/fonts': listingWithTestMono });
    /** The requests held until they are stopped, and every request made. */
    const held: AbortSignal[] = [];
    const requested: string[] = [];
    let reached!: () => void;
    const started = new Promise<void>((resolve) => (reached = resolve));
    network.fetch = async (url, init) => {
      requested.push(url);
      if (!url.endsWith(holdAt)) return web.fetcher(url, init);
      held.push(init!.signal!);
      reached();
      await new Promise<void>((resolve) => init!.signal!.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: false, code: 'cancelled', message: 'Stopped.', host: new URL(url).hostname, redirected: false } as SafeFetchFailure;
    };
    const stop = new AbortController();
    const before = s.revision;
    const adding = fonts.add('run_fonts', { source: 'fontsource', id: 'test-mono' }, stop.signal);
    await started;
    const asked = requested.length;
    stop.abort();
    expect(await adding).toEqual({ ok: false, message: 'Canceled' });
    expect(held.length).toBeGreaterThan(0);
    expect(held.every((signal) => signal.aborted)).toBe(true);
    // Nothing more is asked of Fontsource once the run stops.
    expect(requested.length).toBe(asked);
    expect(s.revision).toBe(before);
    expect(Object.values(s.state.assets.assets).some((a) => a.font?.family === 'Test Mono')).toBe(false);
  });

  it('writes no file of a family whose run stopped before its import (#5569)', async () => {
    const { c, dir } = await openProject();
    const s = c.session!;
    c.aiRunId = () => 'run_fonts';
    const src = temp('font-files');
    const face = jetbrains.faces.find((f) => f.style === 'normal')!;
    const path = join(src, face.file);
    writeFileSync(path, readFileSync(join(LIBRARY_DIR, 'jetbrains-mono', face.file)));
    const fontFiles = () => readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith('.woff2'));
    const before = fontFiles();
    const assets = partOf<{ importAssets: (...args: unknown[]) => Promise<{ ok: boolean }> }>(c, 'assets');
    const r = await assets.importAssets([path], 'font', undefined, {
      session: s,
      sources: new Map([
        [path, { package: '@fontsource-variable/jetbrains-mono@5.3.0', license: 'OFL-1.1', notice: 'SIL Open Font License' }]
      ]),
      label: 'Add JetBrains Mono',
      family: 'JetBrains Mono',
      category: 'monospace',
      run: { id: 'run_fonts', signal: AbortSignal.abort() }
    });
    expect(r.ok).toBe(false);
    expect(fontFiles()).toEqual(before);
  });

  it('refuses a family the library does not ship', async () => {
    const { c, key } = await openProject();
    expect(await c.addLibraryFont({ source: 'bundled', id: 'comic-sans' }, key)).toEqual({
      ok: false,
      message: 'That font is not in the font library.'
    });
    expect(await c.addLibraryFont({ source: 'fontsource', id: '../../etc' }, key)).toEqual({
      ok: false,
      message: 'That font is not in the font library.'
    });
  });
});

describe('what a family’s files offer, for the features picker and axis sliders (#4527)', () => {
  it('reads each of a project font’s files and each of the theme’s, and nothing for a system font or a closed project', async () => {
    const { c, key } = await openProject();
    expect((await c.addLibraryFont({ source: 'bundled', id: 'jetbrains-mono' }, key)).ok).toBe(true);
    const own = await c.fontTypography('jetbrains  MONO', key);
    expect(own?.faces).toHaveLength(jetbrains.faces.length);
    for (const face of own!.faces) {
      expect(face.typography?.axes.find((a) => a.tag === 'wght')).toMatchObject({ min: 100, max: 800 });
      expect(face.typography?.features.length).toBeGreaterThan(0);
    }
    const { installedFonts } = await import('@catalogue/fonts');
    const theme = installedFonts(c.session!.state)[0];
    const themed = await c.fontTypography(theme.name, key);
    expect(themed?.faces).toHaveLength(theme.faces.length);
    expect(themed?.faces.every((f) => f.typography && f.typography.features.length > 0)).toBe(true);
    expect(await c.fontTypography('Georgia', key)).toBeNull();
    expect(await c.fontTypography('JetBrains Mono', 'another project')).toBeNull();
  });
});

describe('a library font in the project record', () => {
  const NOTICE = 'Copyright The Authors\n\nSIL Open Font License, Version 1.1';
  const face = (
    id: string,
    family: string,
    file: string,
    source: Partial<import('@shared/types').FontSource> | undefined
  ): import('@shared/types').AssetRecord => ({
    id,
    name: family,
    file: `static/assets/${file}`,
    mime: 'font/woff2',
    bytes: 10,
    hash: id,
    kind: 'font',
    createdAt: '2026-11-29T00:00:00.000Z',
    font: { family, weight: '100 800', style: 'normal' },
    ...(source ? { fontSource: { package: '@fontsource-variable/x@1.0.0', license: 'OFL-1.1', notice: NOTICE, ...source } } : {})
  });
  const withFonts = (...fonts: import('@shared/types').AssetRecord[]) => {
    const state = createStarterState('business', 'Type', false);
    for (const f of fonts) state.assets.assets[f.id] = f;
    return state;
  };

  it('keeps where a file came from through a face correction and a family rename', () => {
    const state = withFonts(face('a_one', 'Test Mono', 'test-mono-latin-12345678.woff2', { unicodeRange: 'U+0000-00FF' }));
    const before = state.assets.assets.a_one.fontSource;
    const { state: next } = applyOperations(state, [
      { type: 'asset.update', assetId: 'a_one', font: { family: 'Test Mono', weight: '100 800', style: 'italic' } },
      { type: 'asset.update', assetId: 'a_one', font: { family: 'House Mono', weight: '100 800', style: 'italic' } }
    ]);
    expect(next.assets.assets.a_one.fontSource).toEqual(before);
    expect(fontFaceCss(next)).toContain("font-family: 'House Mono'");
    expect(fontLicenseNotice(next)).toContain('House Mono: @fontsource-variable/x@1.0.0 (OFL-1.1)');
  });

  it('serves a range only when it is one, and lists each package’s notice once', () => {
    const state = withFonts(
      face('a_latin', 'Test Mono', 'test-mono-latin-12345678.woff2', { unicodeRange: 'U+0000-00FF' }),
      face('a_ext', 'Test Mono', 'test-mono-latin-ext-12345678.woff2', { unicodeRange: 'U+0100-024F' }),
      // assets.json edited by hand: a range that is not one is left out, never written into the CSS.
      face('a_bad', 'Other Serif', 'other-serif-latin-12345678.woff2', {
        package: '@fontsource-variable/other@2.0.0',
        unicodeRange: 'U+0000; } body { color: red'
      }),
      face('a_own', 'Own Sans', 'own-sans-12345678.woff2', undefined)
    );
    const css = fontFaceCss(state);
    expect(css.match(/unicode-range: /g)).toHaveLength(2);
    expect(css).not.toContain('color: red');
    const notice = fontLicenseNotice(state)!;
    expect(notice.match(/^Test Mono: @fontsource-variable\/x@1\.0\.0 \(OFL-1\.1\)$/gm)).toHaveLength(1);
    expect(notice.match(/^Other Serif: @fontsource-variable\/other@2\.0\.0 \(OFL-1\.1\)$/gm)).toHaveLength(1);
    expect(notice).not.toContain('Own Sans');
    expect(fontLicenseNotice(withFonts(face('a_own', 'Own Sans', 'own-sans-12345678.woff2', undefined)))).toBeNull();
    // The site still serves the theme's fonts, whose licences the file lists, but nothing for an upload with none.
    const ownOnly = generateProject(withFonts(face('a_own', 'Own Sans', 'own-sans-12345678.woff2', undefined))).get(FONT_LICENSES_FILE)!;
    expect(ownOnly).toMatch(/^Fonts this site serves that come with the Foundation theme/);
    expect(ownOnly).not.toContain('Own Sans');
  });

  it('refuses a range that is not one in an operation', () => {
    const op = (unicodeRange: string) => ({
      type: 'asset.update',
      assetId: 'a_one',
      fontSource: { package: 'p', license: 'OFL-1.1', notice: NOTICE, unicodeRange }
    });
    expect(validateOperation(op('U+0000-00FF, U+0131')).ok).toBe(true);
    expect(validateOperation(op('U+0000; } body {')).ok).toBe(false);
    // Ranges a browser's FontFace refuses, which would hide the font in the editor.
    for (const bad of ['U+?A', 'U+00FF-0000', 'U+110000', 'U+0000-110000', 'U+??????', 'U+', 'U+0000-00FF,', 'U+0041\u00a0,U+0042'])
      expect(validateOperation(op(bad)).ok, bad).toBe(false);
    expect(validateOperation(op('U+4??')).ok).toBe(true);
  });

  it('is never the assistant’s to write', async () => {
    const dir = temp('ai');
    const s = await ProjectSession.create(dir, withFonts(face('a_one', 'Test Mono', 'test-mono-latin-12345678.woff2', undefined)));
    try {
      const r = await s.apply(
        { operations: [{ type: 'asset.update', assetId: 'a_one', fontSource: { package: 'p', license: 'OFL-1.1', notice: NOTICE } }] },
        { label: 'Claim', source: 'ai' }
      );
      expect(r).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
      expect(s.state.assets.assets.a_one.fontSource).toBeUndefined();
    } finally {
      await s.close();
    }
  });
});
