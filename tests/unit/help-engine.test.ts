/**
 * What Help's search thread searches with (#5808), over the files a build of the real Help writes: a question in a
 * person's own words finds its section, the semantic data loads once, for the first query that can use it, and data
 * that is missing, damaged, out of date or failing leaves the keyword results, with no second try.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { HELP_MANIFEST_FILE } from '@shared/help-docs/package';
import { searchHelp } from '@shared/help-docs/search';
import { HELP_SEMANTIC_FILES } from '@shared/help-docs/semantic';
import type { EditorLocale } from '@shared/i18n/locales';
import { loadHelpEngine } from '../../src/main/help/engine';
import { buildHelp, HELP_SOURCE_DIR, type HelpBuild } from '../../scripts/help-build';

const VERSION = '1.2.3';
const help = buildHelp(undefined, VERSION);
const scratch = mkdtempSync(join(tmpdir(), 'help-engine-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  vi.doUnmock('../../src/main/help/semantic');
  vi.resetModules();
});

let n = 0;
/** `build` written out as it is installed, its semantic files replaced by `assets`' where given (null leaves one out). */
function install(build: HelpBuild = help, assets: Record<string, Uint8Array | null> = {}): string {
  const dir = join(scratch, String(++n));
  const write = (file: string, data: string | Uint8Array) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), data);
  };
  for (const f of build.files) write(f.file, f.text);
  for (const f of build.assets) {
    const bytes = f.file in assets ? assets[f.file] : f.bytes;
    if (bytes) write(f.file, bytes);
  }
  return dir;
}

/** An engine over `dir`, with the semantic files it reads, in order. */
async function engineAt(dir: string) {
  const reads: string[] = [];
  const engine = await loadHelpEngine({ dir, appVersion: VERSION }, { readBytes: (path) => (reads.push(basename(path)), readFile(path)) });
  const search = (text: string, locale: EditorLocale = 'en') => engine.search({ text, locale });
  return { search, reads, refs: async (text: string) => (await search(text)).map((h) => h.ref) };
}

const keyword = (text: string, locale: EditorLocale = 'en') => searchHelp(help.bundle, { text, locale });
/** A question whose words no section has enough of, and the section that answers it. */
const ASKED = 'do my WordPress plugins still work afterwards';
const ANSWER = 'importing.wordpress#pictures';
const ALL = Object.values(HELP_SEMANTIC_FILES).map((f) => basename(f));

describe('searching the installed Help by meaning', () => {
  it('finds what keyword search misses, keeps exact names first, and finds nothing for an unrelated question', async () => {
    const { refs } = await engineAt(install());
    expect(keyword(ASKED)).toEqual([]);
    expect(await refs(ASKED)).toContain(ANSWER);
    expect(await refs('bring across my old blog')).toContain('importing.wordpress#existing-project');
    expect((await refs('Saved versions'))[0]).toBe('history.versions#saved-versions');
    expect(await refs('WXR')).toEqual(keyword('WXR').map((h) => h.ref));
    expect((await refs('can it read a .sql.gz from my host'))[0]).toBe('importing.wordpress#file-types');
    expect((await refs('how to import .wpress backups into a website'))[0]).toBe('importing.wordpress#file-types');
    expect(await refs('can Studio handle a .wpress archive generated externally')).toEqual(['importing.wordpress#file-types']);
    expect(await refs('recipe for banana bread')).toEqual([]);
    // Help has `backup` and `return`, and nothing else of these.
    for (const text of ['backup quarterback', 'when is my tax return due']) expect(await refs(text), text).toEqual([]);
  });

  it('puts the first publish first for someone with neither a domain nor a host (#6863)', async () => {
    const { refs } = await engineAt(install());
    for (const text of [
      'Do I need a domain?',
      'free hosting',
      'publish for free',
      'How do I get a web address?',
      'How do I get my website online?'
    ])
      expect((await refs(text))[0], text).toBe('editing.publishing#first-publish');
    expect(await refs('Do I need a domain?')).toContain('editing.publishing#handoff');
    expect(await refs('How do I get a web address?')).toContain('editing.links#website');
    expect((await refs('link a button to another website'))[0]).toBe('editing.links#website');
  });

  it('holds a query in another language of the Latin script to the same evidence, in the words it shares with English', async () => {
    const { search, refs, reads } = await engineAt(install());
    expect(await refs('importer un blog WordPress')).toContain('importing.wordpress#existing-project');
    for (const text of [
      'importer mon ancien blog depuis WordPress',
      'wo finde ich die gespeicherten Versionen',
      'cambiar los colores de mi sitio',
      'come posso pubblicare il mio sito'
    ])
      expect(await search(text), text).toEqual(keyword(text));
    expect(reads).toHaveLength(ALL.length);
  });

  it('loads the semantic data once, for the first query that can use it', async () => {
    const { search, reads } = await engineAt(install());
    for (const [text, locale] of [
      ['WXR', 'en'],
      ['.wpress', 'en'],
      ['استيراد موقع ووردبريس', 'ar'],
      ['导入 WordPress', 'zh-CN']
    ] as const)
      expect(await search(text, locale)).toEqual(keyword(text, locale));
    expect(reads).toEqual([]);
    // At once, and again: one load between them all, in any locale.
    const [first, again] = await Promise.all([search(ASKED), search(ASKED)]);
    expect(again).toEqual(first);
    expect(await search(ASKED, 'ar')).toEqual(first);
    expect([...reads].sort()).toEqual([...ALL].sort());
  });
});

describe('semantic data that can’t be used', () => {
  const damaged = (file: string) => {
    const bytes = help.assets.find((a) => a.file === file)!.bytes.slice();
    bytes[bytes.length - 1] ^= 1;
    return bytes;
  };

  it.each(
    Object.values(HELP_SEMANTIC_FILES).flatMap((file) => [
      [file, 'missing', null],
      [file, 'damaged', damaged(file)],
      [file, 'cut short', new Uint8Array(10)]
    ]) as Array<[string, string, Uint8Array | null]>
  )('with %s %s, gives the keyword results and never tries it again', async (file, _, bytes) => {
    const { search, reads } = await engineAt(install(help, { [file]: bytes }));
    for (const text of [ASKED, 'bring across my old blog', 'Saved versions', ASKED, 'import wordpress'])
      expect(await search(text), text).toEqual(keyword(text));
    expect([...reads].sort()).toEqual([...ALL].sort());
  });

  it('refuses postings compiled before an article was edited, with a manifest that describes them', async () => {
    // The same sections in the same order, and one that answered the question until its text was changed.
    const root = join(scratch, 'other-source');
    cpSync(HELP_SOURCE_DIR, root, { recursive: true });
    const file = join(root, 'en', 'history', 'versions.md');
    const before = readFileSync(file, 'utf8');
    const edited = before.replace('## New chat {#new-chat}\n', '$&\nYour WordPress plugins still work afterwards.\n');
    expect(edited).not.toBe(before);
    writeFileSync(file, edited);
    const other = buildHelp(root, VERSION);
    expect(other.bundle.catalogue.sections.map((s) => s.ref)).toEqual(help.bundle.catalogue.sections.map((s) => s.ref));
    expect((await (await engineAt(install(other))).refs(ASKED))[0]).toBe('history.versions#new-chat');
    const { sectionsSha256, semantic } = other.manifest;
    const assets = Object.fromEntries(other.assets.map((a) => [a.file, a.bytes]));
    const dir = install(help, assets);
    writeFileSync(join(dir, HELP_MANIFEST_FILE), JSON.stringify({ ...help.manifest, sectionsSha256, semantic }));
    const { search } = await engineAt(dir);
    for (const text of [ASKED, 'bring across my old blog']) expect(await search(text)).toEqual(keyword(text));
  });

  it('gives it up after a search it fails, and answers that one by keyword too', async () => {
    vi.resetModules();
    const search = vi.fn(() => {
      throw new Error('damaged in memory');
    });
    const release = vi.fn();
    const openHelpSemanticFiles = vi.fn(async () => ({ status: 'ok', value: { sections: [ANSWER], search, release } }));
    vi.doMock('../../src/main/help/semantic', () => ({ openHelpSemanticFiles }));
    const { loadHelpEngine: load } = await import('../../src/main/help/engine');
    const engine = await load({ dir: install(), appVersion: VERSION });
    for (const text of ['import wordpress', ASKED]) expect(await engine.search({ text, locale: 'en' })).toEqual(keyword(text));
    expect(openHelpSemanticFiles).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('answers searches asked at once by keyword when it fails the first of them', async () => {
    vi.resetModules();
    let released = false;
    const search = vi.fn(() => {
      throw new Error(released ? 'released' : 'damaged in memory');
    });
    const value = { sections: [ANSWER], search, release: () => void (released = true) };
    const openHelpSemanticFiles = vi.fn(async () => ({ status: 'ok', value }));
    vi.doMock('../../src/main/help/semantic', () => ({ openHelpSemanticFiles }));
    const { loadHelpEngine: load } = await import('../../src/main/help/engine');
    const engine = await load({ dir: install(), appVersion: VERSION });
    const asks = ['import wordpress', ASKED, 'bring across my old blog'];
    expect(await Promise.all(asks.map((text) => engine.search({ text, locale: 'en' })))).toEqual(asks.map((text) => keyword(text)));
    expect(released).toBe(true);
    const tried = search.mock.calls.length;
    expect(await engine.search({ text: ASKED, locale: 'en' })).toEqual(keyword(ASKED));
    expect(search).toHaveBeenCalledTimes(tried);
    expect(openHelpSemanticFiles).toHaveBeenCalledTimes(1);
  });

  it('answers by keyword when opening it throws, and never tries again', async () => {
    vi.resetModules();
    const openHelpSemanticFiles = vi.fn(() => Promise.reject(new Error('no memory')));
    vi.doMock('../../src/main/help/semantic', () => ({ openHelpSemanticFiles }));
    const { loadHelpEngine: load } = await import('../../src/main/help/engine');
    const engine = await load({ dir: install(), appVersion: VERSION });
    for (const text of [ASKED, 'import wordpress', ASKED]) expect(await engine.search({ text, locale: 'en' })).toEqual(keyword(text));
    expect(openHelpSemanticFiles).toHaveBeenCalledTimes(1);
  });
});
