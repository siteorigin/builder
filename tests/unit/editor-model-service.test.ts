import { expect, describe, it, vi } from 'vitest';
import type { LocalStudent } from '@shared/ai-students';
import { studentModel } from '@shared/ai-students';
import type { EditorModelStatus, EditorPrecision } from '@shared/editor-models';
import { DeviceModels } from '../../src/main/on-device';
import { editorInstallKey, type EditorPlan } from '../../src/main/editor-models/catalogue';
import { EditorFileError, type ReportDownload } from '../../src/main/editor-models/files';
import { EditorModelService } from '../../src/main/editor-models/service';
import type { LoadedEditor } from '../../src/main/editor-models/runtime';

const small = 'local-0.8b',
  large = 'local-2b';
function prepare(installed: LocalStudent[] = [], downloads = true, update?: LocalStudent, busy = () => false) {
  const key = (p: EditorPlan) => editorInstallKey(p.target, p.precision);
  const saved = new Set<string>(installed);
  const device = new DeviceModels();
  const events: EditorModelStatus[] = [];
  const installedBytes = new Map<string, number>();
  const files = {
    retireOlder: vi.fn(async (_plan: EditorPlan) => {}),
    inspect: vi.fn(async (p: EditorPlan) => ({
      installed: saved.has(key(p)),
      update: key(p) === update && !saved.has(key(p)),
      received: saved.has(key(p)) ? p.bytes : (installedBytes.get(key(p)) ?? 0)
    })),
    install: vi.fn(async (p: EditorPlan, stop: AbortSignal, report: ReportDownload) => {
      stop.throwIfAborted();
      report(p.bytes, true);
      saved.add(key(p));
      return p.pin;
    }),
    remove: vi.fn(async (p: EditorPlan) => {
      saved.delete(key(p));
      installedBytes.delete(key(p));
    })
  };
  const memory = vi.fn(() => ({ total: 16 * 1024 ** 3, available: 6 * 1024 ** 3 }));
  const load = vi.fn<LoadedEditor['load']>(async () => {});
  const unload = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const create = vi.fn((p: EditorPlan, update: (v: 'cpu' | undefined) => void, _unavailable: (error: unknown) => void): LoadedEditor => ({
    target: p.target,
    windowTokens: 16384,
    close,
    generate: vi.fn(),
    async load(signal, mode) {
      await load(signal, mode);
      if (mode === 'activate') update('cpu');
    },
    async unload() {
      await unload();
      update(undefined);
    }
  }));
  const service = new EditorModelService({
    platform: 'linux-x64',
    downloads,
    memory,
    busy,
    create,
    device,
    files,
    emit: (s) => events.push(s)
  });
  const row = async (target: LocalStudent, precision: EditorPrecision = 'q6') =>
    (await service.status()).models.find((m) => m.target === target && m.precision === precision)!;
  return { device, service, files, create, load, unload, memory, close, row, saved, installedBytes, events };
}

describe('editor installations and the lifetime of a pinned chat', () => {
  it('offers the largest model separately without evicting the one in use when the recommendation changes', async () => {
    const { service, device, memory, create, files, row } = prepare([small, large, 'local-4b']);
    memory.mockReturnValue({ total: 32 * 1024 ** 3, available: 12 * 1024 ** 3 });
    expect((await service.status()).models.filter((m) => m.precision === 'q6').map((item) => item.target)).toEqual([
      'local-2b',
      'local-0.8b',
      'local-4b'
    ]);
    expect((await service.status()).recommended).toBe('local-4b');
    await service.sync(true, 'local-4b');
    await vi.waitFor(() => expect(device.target).toBe('local-4b'));
    memory.mockReturnValue({ total: 32 * 1024 ** 3, available: 5 * 1024 ** 3 });
    expect(await service.status()).toMatchObject({ recommended: large, active: 'local-4b' });
    expect((await row('local-4b')).phase).toBe('ready');
    expect(create).toHaveBeenCalledOnce();
    expect(files.install).not.toHaveBeenCalled();
  });

  it('refreshes the recommendation without switching or downloading for a saved chat', async () => {
    const { service, device, files, memory, create, row, load } = prepare([large, small]);
    await service.sync(true, large, 'restore');
    await vi.waitFor(() => expect(device.target).toBe(large));
    expect(load.mock.calls[0][1]).toBe('restore');
    expect((await row(large)).inMemory).toBeFalsy();
    expect((await service.status()).recommended).toBe(large);
    memory.mockReturnValue({ total: 16 * 1024 ** 3, available: 3 * 1024 ** 3 });
    expect(await service.status()).toMatchObject({ recommended: small, active: large, memory: memory() });
    memory.mockReturnValue({ total: 16 * 1024 ** 3, available: 1024 ** 3 });
    expect(await service.status()).toMatchObject({ recommended: null, active: large });
    expect(create).toHaveBeenCalledOnce();
    expect(files.install).not.toHaveBeenCalled();
    await service.dispose();
  });
  it('allows an idle model to rest without losing the selected size or deleting the installation', async () => {
    let inChat = true;
    const { service, device, files, unload, close, row } = prepare([large, small], false, undefined, () => inChat);
    await service.sync(true, large);
    await vi.waitFor(() => expect(device.target).toBe(large));
    expect((await row(large)).inMemory).toBe(true);
    await expect(service.act(large, 'unload')).rejects.toThrow(/request/);
    inChat = false;
    await service.act(small, 'unload');
    expect(unload).not.toHaveBeenCalled();
    await service.act(large, 'unload');
    expect(unload).toHaveBeenCalledOnce();
    expect(await row(large)).toMatchObject({ phase: 'ready', inMemory: false, backend: 'cpu' });
    expect(device.target).toBe(large);
    expect(files.remove).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await service.dispose();
  });

  it('keeps the working choice if another installed size fails, and can try it again offline', async () => {
    const { service, files, create, load, close, row, device } = prepare([small, large], false);
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    load.mockRejectedValueOnce(new Error('out of memory'));
    expect(await service.switchSize(large)).toBe(false);
    await vi.waitFor(() => expect(device.target).toBe(small));
    expect(await row(large)).toMatchObject({ phase: 'error', canReload: true });
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[1]);
    expect(close.mock.invocationCallOrder[1]).toBeLessThan(create.mock.invocationCallOrder[2]);
    expect(await service.switchSize(large)).toBe(true);
    await service.sync(true, large);
    expect(device.target).toBe(large);
    expect((await row(small)).phase).toBe('installed');
    expect(create.mock.calls.map(([plan]) => plan.target)).toEqual([small, large, small, large]);
    expect(files.install).not.toHaveBeenCalled();
    await service.dispose();
  });

  it('installs another precision without switching, then rolls back a failed start and keeps both copies', async () => {
    const { service, load, row, files, device, create, close, saved } = prepare([large]);
    await service.sync(true, large);
    await vi.waitFor(() => expect(device.target).toBe(large));
    expect(await service.switchSize(large, 'q4')).toBe(false);
    expect(await row(large, 'q4')).toBeUndefined();
    expect(await row(large, 'q5')).toMatchObject({ phase: 'available' });
    await service.act(large, 'download', 'q5');
    await vi.waitFor(async () => expect(await row(large, 'q5')).toMatchObject({ phase: 'installed' }));
    expect(await service.status()).toMatchObject({ active: large, activePrecision: 'q6' });
    expect(create).toHaveBeenCalledTimes(1);
    load.mockRejectedValueOnce(new Error('out of memory'));
    expect(await service.switchSize(large, 'q5', 'compact')).toBe(false);
    await vi.waitFor(async () =>
      expect(await service.status()).toMatchObject({ active: large, activePrecision: 'q6', performance: 'auto' })
    );
    expect(await row(large, 'q5')).toMatchObject({ phase: 'error', canReload: true });
    expect(await service.switchSize(large, 'q5', 'compact')).toBe(true);
    await service.sync(true, large, 'activate', 'q5', 'compact');
    expect(await service.status()).toMatchObject({ activePrecision: 'q5', performance: 'compact', resolvedPerformance: 'compact' });
    expect(create.mock.calls.map(([p]) => [p.precision, p.buffers])).toEqual([
      ['q6', 'balanced'],
      ['q5', 'compact'],
      ['q6', 'balanced'],
      ['q5', 'compact']
    ]);
    expect(close).toHaveBeenCalledTimes(3);
    expect(saved).toEqual(new Set([large, large + '-q5']));
    await service.act(large, 'remove', 'q6');
    expect(saved).toEqual(new Set([large + '-q5']));
    expect(await row(large, 'q5')).toMatchObject({ phase: 'ready', inMemory: true });
    expect(files.install).toHaveBeenCalledTimes(1);
    await service.dispose();
  });

  it('changes buffer size with no network access, retaining standby and restoring a working choice on failure', async () => {
    const { service, device, create, load, files, memory, row } = prepare([small], false);
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    expect(await service.switchSize(small, 'q6', 'fast')).toBe(true);
    memory.mockReturnValue({ total: 8 * 1024 ** 3, available: 2 * 1024 ** 3 });
    expect((await service.status()).resolvedPerformance).toBe('fast');
    load.mockRejectedValueOnce(new Error('runtime failure'));
    expect(await service.switchSize(small, 'q6', 'compact')).toBe(false);
    await vi.waitFor(() => expect(device.target).toBe(small));
    expect(await service.status()).toMatchObject({ performance: 'fast', resolvedPerformance: 'fast' });
    await service.act(small, 'unload', 'q6');
    expect(await service.switchSize(small, 'q6', 'auto')).toBe(true);
    expect(create.mock.calls.map(([p]) => p.buffers)).toEqual(['balanced', 'fast', 'compact', 'fast', 'compact']);
    expect(load.mock.calls.at(-1)?.[1]).toBe('restore');
    expect((await row(small)).inMemory).toBeFalsy();
    expect(files.install).not.toHaveBeenCalled();
    await service.dispose();
  });

  it('respects a memory target for advice without switching a model or restarting unchanged buffers', async () => {
    const { service, memory, device, create, files } = prepare([large]);
    memory.mockReturnValue({ total: 32 * 1024 ** 3, available: 12 * 1024 ** 3 });
    await service.sync(true, large);
    await vi.waitFor(() => expect(device.target).toBe(large));
    expect((await service.status()).recommended).toBe('local-4b');
    expect(await service.switchSize(large, 'q6', 'auto', 4)).toBe(true);
    await service.sync(true, large, 'activate', 'q6', 'auto', 4);
    expect(await service.status()).toMatchObject({ memoryTarget: 4, active: large, recommended: large });
    expect(create).toHaveBeenCalledTimes(1);
    expect(await service.switchSize(large, 'q6', 'auto', 2)).toBe(true);
    await service.sync(true, large, 'activate', 'q6', 'auto', 2);
    expect(await service.status()).toMatchObject({ memoryTarget: 2, active: large, recommended: small, resolvedPerformance: 'compact' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(files.install).not.toHaveBeenCalled();
    await service.dispose();
  });

  it('does not change or remove the device attached to an active request', async () => {
    const { service, files, device, close } = prepare([small, large], false, undefined, () => true);
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    await expect(service.switchSize(large)).rejects.toThrow(/request/);
    await expect(service.act(small, 'remove')).rejects.toThrow(/request/);
    expect(device.target).toBe(small);
    expect(files.remove).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await service.dispose();
  });

  it('keeps a local reply running when changing the default would unload it, then releases it when idle', async () => {
    let busy = true;
    const { service, device, close, files } = prepare([small], false, undefined, () => busy);
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    await expect(service.switchSize(null)).rejects.toThrow(/request/);
    expect(device.target).toBe(small);
    expect(close).not.toHaveBeenCalled();
    busy = false;
    await expect(service.switchSize(null)).resolves.toBe(true);
    expect((await service.status()).active).toBeNull();
    await service.sync(true, null);
    expect(close).toHaveBeenCalledTimes(1);
    expect(files.remove).not.toHaveBeenCalled();
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    busy = true;
    await service.sync(false, null);
    expect((await service.status()).active).toBeNull();
    await service.dispose();
  });

  it.each(['pause', 'disable', 'dispose'])('interrupts a pending switch on %s without a second resident model', async (action) => {
    const { service, device, load, files, create, row } = prepare([small, large], false);
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    load.mockImplementationOnce(
      (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    );
    const switchResult = service.switchSize(large);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(device.target).toBeNull();
    if (action === 'pause') await service.act(large, 'pause');
    else if (action === 'disable') await service.sync(false, small);
    else await service.dispose();
    expect(await switchResult).toBe(false);
    expect((await row(large)).phase).toBe('installed');
    if (action === 'pause') await vi.waitFor(() => expect(device.target).toBe(small));
    else {
      expect(device.target).toBeNull();
      expect(create).toHaveBeenCalledTimes(2);
    }
    expect(files.install).not.toHaveBeenCalled();
    if (action !== 'dispose') await service.dispose();
  });

  it('will not replace the working choice with missing files, or start a download', async () => {
    const { service, device, files, close } = prepare([small]);
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    expect(await service.switchSize(large)).toBe(false);
    expect(device.target).toBe(small);
    expect(files.install).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await service.dispose();
  });

  it('waits for an explicit update before loading a pin from a newer release', async () => {
    const { service, files, device, row, create } = prepare([], true, large);
    await service.sync(true, large);
    expect((await row(large)).phase).toBe('update');
    expect(files.install).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(device.target).toBeNull();
    await service.act(large, 'download');
    await vi.waitFor(async () => expect((await row(large)).phase).toBe('ready'));
    expect(files.install).toHaveBeenCalledTimes(1);
    expect(device.target).toBe(large);
    await service.dispose();
  });
  it('keeps the previous revision until a successful native start and ignores cleanup failures', async () => {
    const { service, load, files, row, device } = prepare([], true, large);
    await service.sync(true, null);
    await service.act(large, 'download');
    await vi.waitFor(async () => expect((await row(large)).phase).toBe('installed'));
    expect(files.retireOlder).not.toHaveBeenCalled();
    load.mockRejectedValueOnce(new Error('failed native initialization'));
    await service.sync(true, large);
    await vi.waitFor(async () => expect((await row(large)).phase).toBe('error'));
    expect(files.retireOlder).not.toHaveBeenCalled();
    files.retireOlder.mockRejectedValueOnce(new Error('file in use'));
    await service.act(large, 'reload');
    await vi.waitFor(async () => expect((await row(large)).phase).toBe('ready'));
    expect(files.retireOlder).toHaveBeenCalledOnce();
    expect(device.target).toBe(large);
    await service.dispose();
  });
  it('detaches a failed restart and ignores errors from an engine that has been replaced', async () => {
    const { service, create, files, row, device } = prepare([large], false);
    await service.sync(true, large);
    await vi.waitFor(() => expect(device.target).toBe(large));
    const fail = create.mock.calls[0][2];
    fail(new Error('private/path'));
    await vi.waitFor(async () => expect(await row(large)).toMatchObject({ phase: 'error', canReload: true }));
    expect((await row(large)).error).not.toContain('private/path');
    expect(device.target).toBeNull();
    await service.act(large, 'reload');
    await vi.waitFor(() => expect(device.target).toBe(large));
    fail(new Error('late'));
    await service.sync(true, large);
    expect((await row(large)).phase).toBe('ready');
    create.mock.calls[1][2](new EditorFileError('Download again to repair.'));
    await vi.waitFor(async () => expect(await row(large)).toMatchObject({ phase: 'error', canReload: false }));
    expect(files.install).not.toHaveBeenCalled();
    expect(device.target).toBeNull();
    await service.dispose();
  });
  it('never downloads by itself or activates a new size until chosen', async () => {
    const { service, files, device, create, row, events } = prepare();
    await service.sync(true, null);
    expect(files.install).not.toHaveBeenCalled();
    await service.act(small, 'download');
    await vi.waitFor(async () => expect((await row(small)).phase).toBe('installed'));
    expect(create).not.toHaveBeenCalled();
    expect(device.target).toBeNull();
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    expect(await row(small)).toMatchObject({ phase: 'ready', backend: 'cpu' });
    expect(device.forChat(small, studentModel(small))).toMatchObject({ onDevice: small, provider: 'local' });
    await service.act(large, 'download');
    await vi.waitFor(async () => expect((await row(large)).phase).toBe('installed'));
    expect(device.target).toBe(small);
    await service.sync(true, large);
    await vi.waitFor(() => expect(device.target).toBe(large));
    expect(device.forChat(small, studentModel(small))).toHaveProperty('error');
    expect((await row(small)).phase).toBe('installed');
    expect(events[0].models.every((m) => m.phase === 'available')).toBe(true);
    expect(events.map((s) => s.sequence)).toEqual(events.map((_, i) => i + 1));
    await service.dispose();
    expect(device.target).toBeNull();
  });
  it('a missing pinned size waits, even if the other size is installed and the network is available', async () => {
    const { service, files, device, row } = prepare([small]);
    await service.sync(true, large);
    expect(device.target).toBeNull();
    expect(files.install).not.toHaveBeenCalled();
    expect((await row(small)).phase).toBe('installed');
    await service.act(large, 'download');
    await vi.waitFor(() => expect(device.target).toBe(large));
    await service.act(large, 'remove');
    expect(device.target).toBeNull();
    expect((await row(large)).phase).toBe('available');
    expect((await row(small)).phase).toBe('installed');
    await service.dispose();
  });
  it('loads offline without preview access, and unloads when AI is disabled', async () => {
    const { service, device, files, close } = prepare([small], false);
    await service.sync(true, small);
    await vi.waitFor(() => expect(device.target).toBe(small));
    await service.act(large, 'download');
    expect(files.install).not.toHaveBeenCalled();
    await service.sync(false, small);
    expect(close).toHaveBeenCalledOnce();
    expect(device.target).toBeNull();
    await service.act(small, 'reload');
    expect(device.target).toBeNull();
    await service.dispose();
  });
  it('an aborted load cannot re-attach after a change, even if initialization ignores cancellation', async () => {
    const { service, device, load, close, events, files } = prepare([large, small]);
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => (complete = resolve));
    load.mockImplementationOnce(() => pending);
    await service.sync(true, small);
    expect(load).toHaveBeenCalledOnce();
    const change = service.sync(true, large);
    await vi.waitFor(() => expect(load.mock.calls[0][0].aborted).toBe(true));
    complete();
    await change;
    await vi.waitFor(() => expect(device.target).toBe(large));
    expect(close).toHaveBeenCalledOnce();
    expect(events.some((s) => s.active === small)).toBe(false);
    expect(files.retireOlder.mock.calls.map(([plan]) => plan.target)).toEqual([large]);
    await service.dispose();
  });
  it('can stop a slow device start and restart it without downloading', async () => {
    const { service, load, device, row, files } = prepare([large]);
    load.mockImplementationOnce(
      (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    );
    await service.sync(true, large);
    expect((await row(large)).phase).toBe('loading');
    await service.act(large, 'pause');
    expect((await row(large)).phase).toBe('installed');
    expect(device.target).toBeNull();
    await service.act(large, 'reload');
    await vi.waitFor(() => expect(device.target).toBe(large));
    expect(load).toHaveBeenCalledTimes(2);
    expect(files.install).not.toHaveBeenCalled();
    await service.dispose();
  });
  it('persists pause state, detaches on removal and can restart with the same preference', async () => {
    const { service, device, files, installedBytes, row } = prepare();
    files.install.mockImplementationOnce(async (p, signal, progress) => {
      installedBytes.set(p.target, 27);
      progress(27, false);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    await service.sync(true, small);
    await service.act(small, 'download');
    expect(await row(small)).toMatchObject({ phase: 'downloading', received: 27 });
    await service.act(small, 'pause');
    expect(await row(small)).toMatchObject({ phase: 'paused', received: 27 });
    await service.act(small, 'download');
    await vi.waitFor(() => expect(device.target).toBe(small));
    await service.act(small, 'remove');
    expect(device.target).toBeNull();
    expect(await row(small)).toMatchObject({ phase: 'available', received: 0 });
    await service.act(small, 'download');
    await vi.waitFor(() => expect(device.target).toBe(small));
    await service.dispose();
  });
  it('exposes a safe startup error until an explicit reload and reports changed files for repair', async () => {
    const { service, load, row, device } = prepare([small]);
    load.mockRejectedValueOnce(new Error('private/path')).mockRejectedValueOnce(new EditorFileError('Download again to repair.'));
    await service.sync(true, small);
    await vi.waitFor(async () => expect((await row(small)).phase).toBe('error'));
    expect((await row(small)).error).not.toContain('private/path');
    expect((await row(small)).canReload).toBe(true);
    expect(device.target).toBeNull();
    await service.act(small, 'reload');
    await vi.waitFor(async () => expect((await row(small)).error).toContain('repair'));
    expect((await row(small)).canReload).toBe(false);
    await service.act(small, 'download');
    await vi.waitFor(() => expect(device.target).toBe(small));
    await service.dispose();
  });
});
