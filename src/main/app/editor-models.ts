import { app, net } from 'electron';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppSettings } from '@shared/api';
import { editorPlatform, MODEL_ORIGIN } from '../editor-models/catalogue';
import { EditorFiles } from '../editor-models/files';
import { editorMemory } from '../editor-models/memory';
import { EditorRuntime } from '../editor-models/runtime';
import { EditorModelService } from '../editor-models/service';
import { editorDevice } from '../on-device';
import { createThreadPool } from '../thread-pool';
import { spawnTaskThread } from '../thread-client';
import { controller } from './services';
import { projectAssistant } from './assistant';
import { automated } from './launch';

let service: Promise<EditorModelService> | undefined;

/** Read-only access to the private preview. Never expose the token to the
 * renderer or the native helper. Ordinary installed use needs no credential. */
async function previewKey() {
  if (automated && process.env.SITEORIGIN_TEST_MODEL_DOWNLOADS !== '1') return null;
  let key = process.env.SITEORIGIN_MODEL_DOWNLOAD_KEY;
  if (!key && !app.isPackaged) key = await readFile(join(app.getAppPath(), '.tmp', 'editor-preview-key'), 'utf8').catch(() => undefined);
  key = key?.trim();
  return key && /^[a-f0-9]{64}$/u.test(key) ? key : null;
}

async function create() {
  const key = await previewKey();
  const glibc =
    process.platform === 'linux'
      ? (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime
      : undefined;
  const platform = editorPlatform(process.platform, process.arch, process.getSystemVersion(), glibc);
  const files = new EditorFiles(join(app.getPath('userData'), 'editor-models'), (sha, offset, signal) => {
    const headers: Record<string, string> = {};
    if (key) headers.Authorization = 'Bearer ' + key;
    if (offset) headers.Range = 'bytes=' + offset + '-';
    return net.fetch(MODEL_ORIGIN + '/v1/blobs/' + sha, { headers, signal, redirect: 'error', credentials: 'omit', cache: 'no-store' });
  });
  return new EditorModelService({
    platform,
    memory: editorMemory,
    downloads: !!key,
    busy: () => projectAssistant.current?.busy ?? false,
    files,
    device: editorDevice,
    create: (plan, report, unavailable) =>
      new EditorRuntime(plan, files, createThreadPool(spawnTaskThread, { size: 1, idleMs: 180000 }), report, unavailable),
    emit: (status) => controller.send('app:editorModels', status)
  });
}

export async function editorModels(ai: AppSettings['ai']) {
  // A status read or a Cancel must not queue the previous preference while a new size starts.
  return (service ??= create().then(async (device) => {
    await device.sync(ai.enabled, ai.editorModel ?? null, 'restore', ai.editorPrecision, ai.editorPerformance, ai.editorMemoryTarget);
    return device;
  }));
}

export async function followEditorModel(ai: AppSettings['ai']) {
  if (!service && !ai.editorModel) return;
  const device = await editorModels(ai);
  await device.sync(ai.enabled, ai.editorModel ?? null, 'activate', ai.editorPrecision, ai.editorPerformance, ai.editorMemoryTarget);
}

export function stopEditorModels() {
  if (service) void service.then((s) => s.dispose()).catch(() => {});
}
