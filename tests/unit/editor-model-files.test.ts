import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localStudentName, STUDIO_ONE, studentModel } from '@shared/ai-students';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import release from '../../src/main/editor-models/release.json';
import { checkIpcArgs, IpcPayloadError } from '@shared/ipc-contract';
import { editorPlan, editorPlatform, editorPrecisions, type EditorPlan } from '../../src/main/editor-models/catalogue';
import { EditorFiles, fileFailure, type PartReader } from '../../src/main/editor-models/files';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const chunks = ['abcd', 'efgh', 'ij', 'run'];
const plan: EditorPlan = {
  ...editorPlan('linux-x64', 'local-2b'),
  block: 4,
  bytes: 13,
  files: [
    { name: 'model.gguf', bytes: 10, sha256: sha('abcdefghij'), parts: chunks.slice(0, 3).map(sha) },
    { name: 'studio-gguf', bytes: 3, sha256: sha('run') }
  ]
};
const signal = () => new AbortController().signal;
function part(hash: string, offset: number) {
  const original = chunks.find((s) => sha(s) === hash)!;
  if (!offset) return new Response(original);
  return new Response(original.slice(offset), {
    status: 206,
    headers: { 'Content-Range': 'bytes ' + offset + '-' + (original.length - 1) + '/' + original.length }
  });
}
const ignore = () => {};
describe('the offline editor catalogue', () => {
  it('names the generation separately from size and keeps model and provider identifiers stable', () => {
    expect(STUDIO_ONE).toBe('Studio One');
    expect(localStudentName('local-0.8b')).toBe('Studio One 0.8B');
    expect(localStudentName('local-2b')).toBe('Studio One 2B');
    expect(studentModel('local-0.8b')).toBe('siteorigin-qwen3.5-0.8b');
    expect(studentModel('local-2b')).toBe('siteorigin-qwen3.5-2b');
    expect(localStudentName('local-4b')).toBe('Studio One 4B');
    expect(studentModel('local-4b')).toBe('siteorigin-qwen3.5-4b');
    expect(SITEORIGIN_AI_MODEL).toMatchObject({ id: 'siteorigin-qwen4-35b-a3b', label: 'Studio Two' });
  });

  it('rejects downloads without the bundled model licence and modification notices', () => {
    const saved = release.shared;
    try {
      release.shared = saved.filter((file) => file.name !== 'NOTICES.txt');
      expect(() => editorPlan('darwin-arm64', 'local-2b')).toThrow(/Invalid on-device model release/);
      expect(() => editorPlan('linux-x64', 'local-0.8b')).toThrow(/Invalid on-device model release/);
    } finally {
      release.shared = saved;
    }
  });

  it('pins a distinct set of files for each platform and size', () => {
    const pins = new Set<string>();
    for (const platform of ['win32-x64', 'linux-x64', 'darwin-arm64'] as const) {
      for (const target of ['local-0.8b', 'local-2b', 'local-4b'] as const) {
        const item = editorPlan(platform, target);
        expect(item.files.reduce((n, f) => n + f.bytes, 0)).toBe(item.bytes);
        const names = item.files.map((f) => f.name);
        expect(names).toContain(item.executable);
        expect(typeof item.sectionInserts).toBe('boolean');
        if (item.sectionInserts) expect(item.sectionEdits).toBe(true);
        expect(names).toContain('NOTICES.txt');
        expect(names).toContain(platform === 'darwin-arm64' ? 'model.safetensors' : 'model.gguf');
        expect(item.files.every((f) => (f.parts?.length ?? 1) === Math.ceil(f.bytes / item.block))).toBe(true);
        expect(item.pin).toMatch(/^[0-9a-f]{24}$/u);
        pins.add(item.pin);
      }
    }
    expect(pins.size).toBe(9);
  });
  it('offers verified weights per platform, independent of the runtime buffer size', () => {
    for (const platform of ['win32-x64', 'linux-x64', 'darwin-arm64'] as const) {
      const apple = platform === 'darwin-arm64';
      for (const target of ['local-0.8b', 'local-2b', 'local-4b'] as const) {
        const supported = editorPrecisions(platform, target);
        expect(supported[0]).toBe('q6');
        expect(supported).not.toContain(apple ? 'q5' : 'q4');
        expect(() => editorPlan(platform, target, apple ? 'q5' : 'q4')).toThrow(/Unavailable/);
        const plans = supported.map((p) => editorPlan(platform, target, p));
        expect(new Set(plans.map((p) => p.pin)).size).toBe(supported.length);
        expect(new Set(plans.map((p) => p.files.find((f) => f.name === (apple ? 'model.safetensors' : 'model.gguf'))!.sha256)).size).toBe(
          supported.length
        );
        for (const p of plans) {
          expect(editorPlan(platform, target, p.precision, 'compact')).toEqual({ ...p, buffers: 'compact' });
          expect(editorPlan(platform, target, p.precision, 'fast')).toEqual({ ...p, buffers: 'fast' });
          expect(p.files.reduce((n, f) => n + f.bytes, 0)).toEqual(p.bytes);
        }
      }
    }
  });

  it('leaves unsupported machines alone and never accepts a provider, path, or URL over IPC', () => {
    expect(editorPlatform('darwin', 'arm64', '13.7')).toBeNull();
    expect(editorPlatform('darwin', 'arm64', '14.4')).toBe('darwin-arm64');
    expect(editorPlatform('darwin', 'x64', '26.1')).toBeNull();
    expect(editorPlatform('win32', 'arm64', '11')).toBeNull();
    expect(editorPlatform('win32', 'x64', '11')).toBe('win32-x64');
    expect(editorPlatform('linux', 'x64', '', undefined)).toBeNull();
    expect(editorPlatform('linux', 'x64', '', '2.31')).toBeNull();
    expect(editorPlatform('linux', 'x64', '', '2.35')).toBe('linux-x64');
    for (const args of [
      ['siteorigin', 'pause', 'q6'],
      ['../local-2b', 'remove', 'q6'],
      ['local-2b', 'get', 'q6'],
      ['local-2b', 'pause'],
      ['local-4b', 'reload', 'q2'],
      ['local-2b', 'remove', '../q6'],
      ['local-2b', 'download', 'q6', 'https://example.test'],
      ['local-2b', 'download', 'https://example.test']
    ])
      expect(() => checkIpcArgs('app:changeEditorModel', args)).toThrow(IpcPayloadError);
    for (const size of ['local-0.8b', 'local-2b', 'local-4b'])
      for (const precision of ['q4', 'q5', 'q6', 'q8']) {
        const args = [size, 'pause', precision];
        expect(checkIpcArgs('app:changeEditorModel', args)).toEqual(args);
      }
    const patch = { ai: { editorModel: 'local-2b', editorPerformance: 'compact', editorPrecision: 'q5', editorMemoryTarget: 3 } };
    expect(checkIpcArgs('app:setSettings', [patch])).toEqual([patch]);
    for (const ai of [
      { editorMemoryTarget: '2' },
      { editorMemoryTarget: -1 },
      { editorMemoryTarget: 10 },
      { editorPerformance: 1024 },
      { editorPrecision: '4' },
      { editorPerformance: 'unsafe' },
      { editorPrecision: '--cpu' }
    ])
      expect(() => checkIpcArgs('app:setSettings', [{ ai }])).toThrow(IpcPayloadError);
    expect(() => checkIpcArgs('app:setSettings', [{ ai: { editorModel: '../../file' } }])).toThrow(IpcPayloadError);
  });
});

describe('verified editor downloads', () => {
  let root: string, live: string, stage: string;
  let store: EditorFiles;
  let fetchPart: ReturnType<typeof vi.fn<PartReader>>;
  beforeEach(async () => {
    await mkdir('.tmp', { recursive: true });
    root = await mkdtemp(join('.tmp', 'test-editor-model-'));
    fetchPart = vi.fn<PartReader>(async (hash, offset) => part(hash, offset));
    store = new EditorFiles(root, fetchPart);
    live = store.path(plan);
    stage = live + '.partial';
  });
  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });
  it('commits only after every part and the entire file match, then loads offline', async () => {
    const changes = vi.fn();
    expect(await store.inspect(plan)).toEqual({ installed: false, received: 0 });
    expect(await store.install(plan, signal(), changes)).toBe(live);
    expect(changes).toHaveBeenLastCalledWith(plan.bytes, true);
    expect(await store.inspect(plan)).toEqual({ installed: true, received: 13 });
    expect(await readdir(join(root, plan.target))).toEqual([plan.pin]);
    if (process.platform !== 'win32') expect((await stat(join(live, plan.executable))).mode & 0o777).toBe(0o700);
    expect(await store.verify(plan, signal())).toBe(live);
    expect(await store.install(plan, signal(), ignore)).toBe(live);
    expect(fetchPart).toHaveBeenCalledTimes(4);
    await store.remove(plan);
    expect(await store.inspect(plan)).toEqual({ installed: false, received: 0 });
    await store.install(plan, signal(), ignore);
    expect(fetchPart).toHaveBeenCalledTimes(8);
  });
  it('does not retire or delete another quality of the same size', async () => {
    const other = { ...plan, precision: 'q5' as const, pin: 'c'.repeat(24) };
    for (const item of [plan, other]) await store.install(item, signal(), ignore);
    await store.retireOlder(other);
    expect((await store.inspect(plan)).installed).toBe(true);
    expect((await store.inspect(other)).installed).toBe(true);
    await store.remove(plan);
    expect((await store.inspect(plan)).installed).toBe(false);
    expect((await store.inspect(other)).installed).toBe(true);
  });

  it('persists the written bytes on pause and asks only for the missing range on restart', async () => {
    const stop = new AbortController();
    fetchPart.mockResolvedValueOnce(new Response('ab'));
    await expect(
      store.install(plan, stop.signal, (n) => {
        if (n === 2) stop.abort();
      })
    ).rejects.toThrow();
    expect(await store.inspect(plan)).toEqual({ installed: false, received: 2 });
    expect(await readFile(join(stage, 'model.gguf'), 'utf8')).toBe('ab');
    const next = new EditorFiles(root, fetchPart);
    await next.install(plan, signal(), ignore);
    expect(fetchPart.mock.calls[1].slice(0, 2)).toEqual([sha('abcd'), 2]);
    expect(await next.verify(plan, signal())).toBe(live);
  });
  it('resumes after a socket closes mid-block, even without a Content-Length header', async () => {
    fetchPart.mockResolvedValueOnce(new Response('abc'));
    await store.install(plan, signal(), ignore);
    expect(fetchPart.mock.calls[1].slice(0, 2)).toEqual([sha('abcd'), 3]);
    expect(await readFile(join(live, 'model.gguf'), 'utf8')).toBe('abcdefghij');
  });
  it('restarts only the affected block when the server ignores a Range request', async () => {
    await mkdir(stage, { recursive: true });
    await writeFile(join(stage, 'model.gguf'), 'abcdef');
    fetchPart.mockResolvedValueOnce(new Response('efgh'));
    await store.install(plan, signal(), ignore);
    expect(fetchPart.mock.calls[0].slice(0, 2)).toEqual([sha('efgh'), 2]);
    expect(await readFile(join(live, 'model.gguf'), 'utf8')).toBe('abcdefghij');
  });
  it('rejects the wrong range, oversized parts, and a damaged whole-file digest', async () => {
    await mkdir(stage, { recursive: true });
    await writeFile(join(stage, 'model.gguf'), 'ab');
    fetchPart.mockResolvedValueOnce(new Response('cd', { status: 206, headers: { 'Content-Range': 'bytes 0-1/4' } }));
    await expect(store.install(plan, signal(), ignore)).rejects.toThrow(/repair/);
    fetchPart.mockResolvedValueOnce(new Response('cde', { status: 206, headers: { 'Content-Range': 'bytes 2-3/4' } }));
    await expect(store.install(plan, signal(), ignore)).rejects.toThrow(/repair/);
    const wrong = { ...plan, files: [{ ...plan.files[0], sha256: sha('wrong') }, plan.files[1]] };
    await expect(store.install(wrong, signal(), ignore)).rejects.toThrow(/repair/);
    expect(await store.inspect(plan)).toEqual({ installed: false, received: 13 });
    await expect(stat(live)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('keeps later verified blocks when repairing the middle of a model', async () => {
    await store.install(plan, signal(), ignore);
    await writeFile(join(live, 'model.gguf'), 'abcdXXXXij');
    fetchPart.mockClear();
    await store.install(plan, signal(), ignore);
    expect(fetchPart.mock.calls.map(([hash, offset]) => [hash, offset])).toEqual([[sha('efgh'), 0]]);
    expect(await store.verify(plan, signal())).toBe(live);
  });
  it('can pause mid-repair and never exposes the partially repaired weights', async () => {
    await store.install(plan, signal(), ignore);
    await writeFile(join(live, 'model.gguf'), 'abXXXXXXij');
    const stop = new AbortController();
    let scanning = false;
    await expect(
      store.install(plan, stop.signal, (n) => {
        if (n < plan.bytes) scanning = true;
        if (scanning && n === plan.bytes) stop.abort();
      })
    ).rejects.toThrow();
    await expect(store.verify(plan, signal())).rejects.toThrow(/repair/);
    expect(await readFile(join(stage, 'model.gguf'), 'utf8')).toBe('abcdXXXXij');
    fetchPart.mockClear();
    await store.install(plan, signal(), ignore);
    expect(fetchPart.mock.calls.map(([hash]) => hash)).toEqual([sha('efgh')]);
    expect(await store.verify(plan, signal())).toBe(live);
  });
  it('shows a pending update, reuses verified weights and removes the old revision only after success', async () => {
    const old = { ...plan, pin: '8'.repeat(24) };
    const prior = await store.install(old, signal(), ignore);
    await writeFile(join(prior, old.executable), 'old');
    expect(await store.inspect(plan)).toEqual({ installed: false, received: 0, update: true });
    fetchPart.mockClear();
    fetchPart.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(store.install(plan, signal(), ignore)).rejects.toThrow(/preview/);
    expect(await readFile(join(prior, 'model.gguf'), 'utf8')).toBe('abcdefghij');
    expect(await readFile(join(prior, old.executable), 'utf8')).toBe('old');
    await expect(store.verify(old, signal())).rejects.toThrow(/repair/);
    await store.install(plan, signal(), ignore);
    expect(fetchPart.mock.calls.map(([hash]) => hash)).toEqual([sha('run'), sha('run')]);
    expect(await readFile(join(prior, 'model.gguf'), 'utf8')).toBe('abcdefghij');
    expect(await readFile(join(prior, old.executable), 'utf8')).toBe('old');
    await store.retireOlder(plan);
    expect(await readdir(join(root, plan.target))).toEqual([plan.pin]);
    expect(await store.verify(plan, signal())).toBe(live);
  });
  it('leaves other folders, symlinks and files outside a managed update alone', async () => {
    const outside = join(root, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'model.gguf'), 'abcdefghij');
    const base = join(root, plan.target);
    await mkdir(base);
    const other = join(base, '1'.repeat(24));
    await mkdir(other);
    await writeFile(join(other, 'notes'), 'keep');
    await symlink(resolve(outside), join(base, '2'.repeat(24)), 'dir');
    await mkdir(join(base, 'other'));
    await store.install(plan, signal(), ignore);
    expect(fetchPart).toHaveBeenCalledTimes(4);
    await store.retireOlder(plan);
    expect(await readFile(join(outside, 'model.gguf'), 'utf8')).toBe('abcdefghij');
    expect(await readFile(join(other, 'notes'), 'utf8')).toBe('keep');
    expect((await stat(join(base, 'other'))).isDirectory()).toBe(true);
  });
  it('detects same-length damage before starting the helper and repairs it without redownloading good files', async () => {
    await store.install(plan, signal(), ignore);
    await writeFile(join(live, plan.executable), 'bad');
    await expect(store.verify(plan, signal())).rejects.toThrow(/repair/);
    fetchPart.mockClear();
    await store.install(plan, signal(), ignore);
    expect(fetchPart).toHaveBeenCalledTimes(1);
    expect(fetchPart.mock.calls[0].slice(0, 2)).toEqual([sha('run'), 0]);
    expect(await store.verify(plan, signal())).toBe(live);
  });
  it('never launches with an unpinned file or follows a swapped file or directory', async () => {
    await store.install(plan, signal(), ignore);
    await writeFile(join(live, 'extra.dll'), 'extra');
    await expect(store.verify(plan, signal())).rejects.toThrow(/unexpected/);
    await store.remove(plan);
    const outside = join(root, 'other');
    await mkdir(outside);
    await writeFile(join(outside, 'victim'), 'keep');
    await mkdir(stage, { recursive: true });
    await link(join(outside, 'victim'), join(stage, 'model.gguf'));
    await expect(store.install(plan, signal(), ignore)).rejects.toThrow(/unexpected/);
    await store.remove(plan);
    await symlink('other', join(root, plan.target), 'dir');
    await expect(store.install(plan, signal(), ignore)).rejects.toThrow(/unexpected/);
    await store.remove(plan);
    expect(await readFile(join(outside, 'victim'), 'utf8')).toBe('keep');
  });
  it('does not keep retrying an unauthorized download or leak filesystem paths', async () => {
    fetchPart.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(store.install(plan, signal(), ignore)).rejects.toThrow(/preview/);
    expect(fetchPart).toHaveBeenCalledTimes(1);
    expect(fileFailure({ code: 'ENOSPC' })).toContain('disk space');
    expect(fileFailure(new Error('/private/my-file'))).not.toContain('my-file');
  });
});
