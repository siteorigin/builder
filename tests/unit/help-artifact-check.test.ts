/**
 * The layout check of the Help a packaged app carries (#5816, scripts/release/verify-help.ts), run on disposable
 * archives laid out as the build lays out `app.asar`: the real Help, built for the archive's version, the task thread's
 * entry and the chunks it loads Help's search from. Taking any one of them away, unpacking one, leaving a stray file,
 * mixing two builds or packing another version's Help fails it, naming the file.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { HELP_SEMANTIC_FILES } from '@shared/help-docs/semantic';
import { buildHelp, HELP_SOURCE_DIR, type HelpBuild } from '../../scripts/help-build';
import { ARCHIVE_HELP_FILES, ARCHIVE_THREAD_WORKER, checkPackagedHelp } from '../../scripts/release/verify-help';

const require = createRequire(import.meta.url);
const { createPackageWithOptions } = require('@electron/asar') as {
  createPackageWithOptions(src: string, dest: string, options: { unpack?: string }): Promise<void>;
};

const VERSION = '1.2.3';
const help = buildHelp(undefined, VERSION);
const scratch = mkdtempSync(join(tmpdir(), 'help-artifact-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A question no section has the words for, which only searching by meaning answers (help-engine.test.ts). */
const ASKED = 'do my WordPress plugins still work afterwards';
const TASK_CHUNK = 'out/main/chunks/help-search-Bx1.js';
const SHARED_CHUNK = 'out/main/chunks/resources-C0m.js';
/** Imported by the shared chunk with `export * from`, and lazily by the task's chunk. */
const DEEP_CHUNK = 'out/main/chunks/sha256-Dj.js';
const LAZY_CHUNK = 'out/main/chunks/ref-Bg.js';

/** The files of an app folder as the build writes them, by their place in it. */
function appFiles(build: HelpBuild = help, version = VERSION): Map<string, string | Uint8Array> {
  const files = new Map<string, string | Uint8Array>([
    ['package.json', JSON.stringify({ name: 'siteorigin-studio', version })],
    [
      ARCHIVE_THREAD_WORKER,
      // A string shaped like the task map is no task.
      'import"./chunks/rolldown-runtime-Cl.js";const s=`"./thread-tasks/help-search.ts":()=>import("./chunks/help-search-Old.js")`;' +
        'const t={"./thread-tasks/handshake.ts":()=>import(`./chunks/handshake-CJ.js`).then(e=>e.default),' +
        '"./thread-tasks/help-search.ts":()=>import(`./chunks/help-search-Bx1.js`).then(e=>e.default)};'
    ],
    ['out/main/chunks/rolldown-runtime-Cl.js', 'export const r=1;'],
    ['out/main/chunks/handshake-CJ.js', 'export default 1;'],
    [
      TASK_CHUNK,
      // Text shaped like an import is no import.
      'import"./rolldown-runtime-Cl.js";import{i as t}from"./resources-C0m.js";const g=`from "./ghost.js"`;' +
        'export const l=()=>import(`./ref-Bg.js`);export default t;'
    ],
    [SHARED_CHUNK, 'import{join as o}from"node:path";export*from"./sha256-Dj.js";export const i=o;'],
    [DEEP_CHUNK, 'export const h=1;'],
    [LAZY_CHUNK, 'export const f=1;']
  ]);
  for (const f of build.files) files.set(`out/main/help/${f.file}`, f.text);
  for (const f of build.assets) files.set(`out/main/help/${f.file}`, f.bytes);
  return files;
}

let n = 0;
/** `files` packed as an app.asar, those matching `unpack` beside it. */
async function pack(files: Map<string, string | Uint8Array>, unpack?: string): Promise<string> {
  const at = join(scratch, String(++n));
  for (const [file, data] of files) {
    mkdirSync(dirname(join(at, 'app', file)), { recursive: true });
    writeFileSync(join(at, 'app', file), data);
  }
  const archive = join(at, 'app.asar');
  await createPackageWithOptions(join(at, 'app'), archive, unpack ? { unpack } : {});
  return archive;
}

const without = (file: string, files = appFiles()) => (files.delete(file), files);

describe('the Help layout check of a packaged app', () => {
  it('passes the Help an app is built with, and finds nothing by keyword for a question only meaning answers', async () => {
    const checked = await checkPackagedHelp(await pack(appFiles()), { keyword: [ASKED, 'import wordpress'] });
    expect(checked.problems).toEqual([]);
    expect(checked.version).toBe(VERSION);
    expect(checked.files.map((f) => f.file)).toEqual(ARCHIVE_HELP_FILES);
    expect(checked.files.every((f) => f.bytes > 0)).toBe(true);
    expect(checked.searchChunks).toEqual([TASK_CHUNK, 'out/main/chunks/rolldown-runtime-Cl.js', SHARED_CHUNK, LAZY_CHUNK, DEEP_CHUNK]);
    expect(checked.keyword[ASKED]).toEqual([]);
    expect(checked.keyword['import wordpress']).toContain('importing.wordpress#existing-project');
  });

  it.each(ARCHIVE_HELP_FILES)('fails with %s missing, and names it', async (file) => {
    const { problems } = await checkPackagedHelp(await pack(without(file)));
    expect(problems).toContain(`${file} is missing from the archive`);
    // Named once: not again as a file the manifest lists.
    expect(problems.filter((p) => p.includes(file))).toHaveLength(1);
  });

  it.each([ARCHIVE_THREAD_WORKER, TASK_CHUNK, SHARED_CHUNK, DEEP_CHUNK, LAZY_CHUNK])(
    'fails with %s missing, and names it',
    async (file) => {
      const files = without(file);
      // A chunk of an older build, by the task's name, stands in for nothing.
      files.set('out/main/chunks/help-search-Old.js', 'export default 0;');
      const { problems } = await checkPackagedHelp(await pack(files));
      expect(problems).toEqual([expect.stringMatching(new RegExp(`^${file.replace(/[.]/g, '\\.')} is missing from the archive`))]);
    }
  );

  it.each([
    ['a bare name, which the loader takes for a package', '{"./thread-tasks/help-search.ts":()=>import(`chunks/help-search-Bx1.js`)}'],
    ['a value the worker cannot call', '{"./thread-tasks/help-search.ts":{load:()=>import(`./chunks/help-search-Bx1.js`)}}'],
    ['two loaders', '{"./thread-tasks/help-search.ts":()=>import(`./chunks/help-search-Bx1.js`),"./thread-tasks/help-search.ts":()=>0}']
  ])('fails when the task thread loads Help search through %s', async (_, map) => {
    const files = appFiles();
    files.set(ARCHIVE_THREAD_WORKER, `const t=${map};`);
    expect((await checkPackagedHelp(await pack(files))).problems).toEqual([
      expect.stringMatching(
        new RegExp(`^${ARCHIVE_THREAD_WORKER.replace(/[.]/g, '\\.')} loads its help-search task in a way this check can't follow`)
      )
    ]);
  });

  it('fails when the task thread has no Help search to load', async () => {
    const files = appFiles();
    files.set(ARCHIVE_THREAD_WORKER, 'const t={"./thread-tasks/handshake.ts":()=>import(`./chunks/handshake-CJ.js`)};');
    expect((await checkPackagedHelp(await pack(files))).problems).toEqual([`${ARCHIVE_THREAD_WORKER} has no help-search task to load`]);
  });

  it.each([
    ['an empty version', JSON.stringify({ version: '' }), 'package.json in the archive has no version'],
    ['a blank version', JSON.stringify({ version: '  ' }), 'package.json in the archive has no version'],
    ['null', 'null', 'package.json in the archive has no version'],
    ['no version', JSON.stringify({ name: 'siteorigin-studio' }), 'package.json in the archive has no version'],
    ['JSON that is not', '{', expect.stringMatching(/^package\.json in the archive is not valid JSON/)]
  ])('fails for a package.json with %s, and checks no Help against it', async (_, text, said) => {
    const files = appFiles();
    files.set('package.json', text);
    const checked = await checkPackagedHelp(await pack(files));
    expect(checked.problems).toEqual([said]);
    expect(checked.files).toEqual([]);
  });

  it('fails when a Help file is unpacked beside the archive, where Electron would read it without a word', async () => {
    const { problems } = await checkPackagedHelp(await pack(appFiles(), '**/semantic/postings.safetensors'));
    expect(problems).toEqual([`out/main/help/${HELP_SEMANTIC_FILES.postings} is unpacked beside the archive, not packed inside it`]);
  });

  it('fails when the Help folder holds a file its manifest does not name', async () => {
    const files = appFiles();
    files.set('out/main/help/semantic/model.safetensors', new Uint8Array(8));
    expect((await checkPackagedHelp(await pack(files))).problems).toEqual([
      "out/main/help/semantic/model.safetensors is in the archive's Help, which its manifest does not name"
    ]);
  });

  it('fails when the Help folder holds a folder its manifest does not name', async () => {
    const files = appFiles();
    files.set('out/main/help/models/.keep', '');
    const { problems } = await checkPackagedHelp(await pack(files));
    expect(problems).toEqual([
      "out/main/help/models is in the archive's Help, which its manifest does not name",
      "out/main/help/models/.keep is in the archive's Help, which its manifest does not name"
    ]);
  });

  it('fails when a file is not the one the manifest names, naming it', async () => {
    const files = appFiles();
    const tokenizer = `out/main/help/${HELP_SEMANTIC_FILES.tokenizer}`;
    files.set(tokenizer, `${files.get(tokenizer) as string} `);
    const { problems } = await checkPackagedHelp(await pack(files));
    expect(problems).toEqual([expect.stringMatching(new RegExp(`^${tokenizer.replace(/[.]/g, '\\.')} does not match manifest\\.json`))]);
  });

  it('fails for the Help of another version than the app', async () => {
    const { problems, version } = await checkPackagedHelp(await pack(appFiles(help, '1.2.4')));
    expect(version).toBe('1.2.4');
    expect(problems).toEqual([`out/main/help/manifest.json was built for Studio ${VERSION}, not 1.2.4`]);
  });

  it('fails for postings from another build of Help, though every file is the size and SHA-256 the manifest names', async () => {
    const source = join(scratch, 'documentation');
    cpSync(HELP_SOURCE_DIR, source, { recursive: true });
    const article = join(source, 'en', 'history', 'versions.md');
    writeFileSync(article, `${readFileSync(article, 'utf8')}\nA sentence the other build has.\n`);
    const other = buildHelp(source, VERSION);
    const postings = HELP_SEMANTIC_FILES.postings;
    const manifestOf = (build: HelpBuild) => JSON.parse(build.files.find((f) => f.file === 'manifest.json')!.text);
    // This build's manifest naming the other build's postings, which are what it says they are, and nothing else.
    const manifest = manifestOf(help);
    manifest.semantic.files.postings = manifestOf(other).semantic.files.postings;
    expect(manifest.semantic.files.postings.sha256).not.toBe(manifestOf(help).semantic.files.postings.sha256);
    const files = appFiles();
    files.set('out/main/help/manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
    files.set(`out/main/help/${postings}`, other.assets.find((a) => a.file === postings)!.bytes);
    const { problems } = await checkPackagedHelp(await pack(files));
    const named = `^out/main/help/${postings.replace(/[.]/g, '\\.')} was compiled from other Help`;
    // Bound to the sections and to the files they were compiled with, and this build has neither.
    expect(problems).toEqual([expect.stringMatching(new RegExp(`${named} sections`)), expect.stringMatching(new RegExp(`${named} files`))]);
  });

  it('fails when the archive is not the Help this checkout built', async () => {
    const built = join(scratch, 'built');
    mkdirSync(built, { recursive: true });
    const manifest = help.files.find((f) => f.file === 'manifest.json')!.text;
    writeFileSync(join(built, 'manifest.json'), manifest);
    const archive = await pack(appFiles());
    expect((await checkPackagedHelp(archive, { built })).problems).toEqual([]);
    writeFileSync(join(built, 'manifest.json'), manifest.replace('"sections"', '"sections" '));
    expect((await checkPackagedHelp(archive, { built })).problems).toEqual([
      `out/main/help/manifest.json is not the one built at ${join(built, 'manifest.json')}: the archive carries another build's Help`
    ]);
  });

  it('says so when there is no archive', async () => {
    const missing = join(scratch, 'none', 'app.asar');
    expect((await checkPackagedHelp(missing)).problems).toEqual([`${missing} is not there: build the app first`]);
  });
});
