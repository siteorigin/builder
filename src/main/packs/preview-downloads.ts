/**
 * Pictures explicitly saved for a trip share the gallery's checked files. A receipt per installed release keeps
 * those files out of ordinary cache eviction. Receipts never authorize a picture: every read still goes through
 * CatalogueImages.get and the current signed index. Failed or canceled downloads leave only ordinary cache hits.
 */
import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { CATALOGUE_PICTURE_LIMITS, type CatalogueFile } from '@catalogue/catalogue-index';
import type { CatalogueImage } from '@catalogue/theme-catalogue';
import type { SavedPreviews } from '@shared/downloads';
import { atomicWrite, eachAtMost, readIfExists, sha } from '../project/fsutil';
import { readRegularBytes } from '../regular-file';
import { CATALOGUE_PREVIEWS_LIMITS } from './catalogue-index';

/** The largest file a receipt names: a picture, or the previews file that lists them (#5877). */
const MAX_FILE_BYTES = Math.max(CATALOGUE_PICTURE_LIMITS.bytes, CATALOGUE_PREVIEWS_LIMITS.bytes);

type Receipt = { sha256: string; size: number }[];
const digest = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

interface Options {
  dir: string;
  /** Checked in the gallery's own queue, sharing the requests of any open view. */
  get: (sha256: string, signal: AbortSignal) => Promise<CatalogueImage>;
  serially: <T>(task: () => Promise<T>) => Promise<T>;
  remove: (sha256: string) => Promise<void>;
  trim: () => Promise<void>;
  log: (message: string) => void;
}

export function createPreviewDownloads({ dir, get, serially, remove, trim, log }: Options) {
  const path = join(dir, 'downloads.json');
  const saving = new Map<string, Receipt>();
  let saved = new Map<string, Receipt>();
  let protectedFiles = new Set<string>();
  function refresh() {
    protectedFiles = new Set([...saved.values(), ...saving.values()].flatMap((files) => files.map((f) => f.sha256)));
  }

  let loading: Promise<void> | undefined;
  async function load() {
    const text = await readIfExists(path);
    if (!text) return;
    try {
      for (const [id, files] of Object.entries(JSON.parse(text))) {
        if (
          digest(id) &&
          Array.isArray(files) &&
          files.every((f) => digest(f?.sha256) && Number.isSafeInteger(f.size) && f.size > 0 && f.size <= MAX_FILE_BYTES)
        )
          saved.set(id, files);
      }
      refresh();
    } catch {
      log('The list of downloaded previews could not be read.');
    }
  }
  const ready = () => (loading ??= load());

  /** Replace a receipt and discard only pictures no other saved release or current download needs. */
  async function replace(id: string, files?: Receipt) {
    const previous = saved.get(id);
    if (!previous && !files) return;
    const next = new Map(saved);
    if (files) next.set(id, files);
    else next.delete(id);
    await atomicWrite(path, JSON.stringify(Object.fromEntries(next)), { mode: 0o600, replaceEntry: true });
    saved = next;
    refresh();
    for (const file of previous ?? []) {
      // The receipt is committed. If the file is held open elsewhere it is now an ordinary, evictable cache entry.
      if (!protectedFiles.has(file.sha256))
        await remove(file.sha256).catch(() => log('A released preview is still in the theme catalog cache.'));
    }
  }

  // Only the explicit readiness check reads the downloads back. The gallery keeps verifying every read itself.
  const verified = async (file: Receipt[number]) => {
    const bytes = await readRegularBytes(join(dir, file.sha256), file.size).catch(() => null);
    return bytes?.length === file.size && sha(bytes) === file.sha256;
  };

  return {
    async protectedFiles() {
      await ready();
      return protectedFiles;
    },
    /** The releases saved, and those `plans` has files for: what each offers now, or null when that couldn't be read. */
    async status(plans: ReadonlyMap<string, readonly CatalogueFile[] | null>): Promise<SavedPreviews[]> {
      await ready();
      const entries: SavedPreviews[] = [];
      for (const id of new Set([...saved.keys(), ...plans.keys()])) {
        const files = saved.get(id) ?? [];
        const planned = plans.get(id) === undefined ? [] : plans.get(id)!;
        if (!saved.has(id) && planned?.length === 0) continue;
        const have = new Map<string, number>();
        await eachAtMost(4, files, async (f) => {
          if (await verified(f)) have.set(f.sha256, f.size);
        });
        entries.push({
          digest: id,
          bytes: [...have.values()].reduce((sum, size) => sum + size, 0),
          saved: saved.has(id),
          total: planned && planned.reduce((sum, f) => sum + f.size, 0),
          complete: !!planned?.length && planned.every((f) => have.get(f.sha256) === f.size)
        });
      }
      return entries;
    },
    async save(
      id: string,
      files: readonly CatalogueFile[],
      signal: AbortSignal,
      progress: (bytes: number, total: number) => void,
      current: () => Promise<boolean>
    ) {
      if (!digest(id) || !files.length || files.some((f) => !digest(f.sha256))) throw new Error('These previews aren’t available.');
      await ready();
      const receipt = files.map(({ sha256, size }) => ({ sha256, size }));
      const total = files.reduce((sum, f) => sum + f.size, 0);
      let done = 0;
      await serially(async () => {
        if (saving.has(id)) throw new Error('These previews are already downloading.');
        saving.set(id, receipt);
        refresh();
      });
      try {
        progress(0, total);
        await eachAtMost(4, files, async (file) => {
          signal.throwIfAborted();
          const image = await get(file.sha256, signal);
          signal.throwIfAborted();
          if (image.state !== 'ready') throw new Error(image.reason);
          // A picture that failed to write may still be shown by the gallery. Never promise it will be there later.
          const info = await lstat(join(dir, file.sha256)).catch(() => null);
          if (!info?.isFile() || info.size !== file.size)
            throw new Error('A preview couldn’t be saved. Check available disk space and try again.');
          done += file.size;
          progress(done, total);
        });
        await serially(async () => {
          if (!(await current())) throw new Error('The theme or its previews changed. Try again.');
          signal.throwIfAborted();
          await replace(id, receipt);
        });
      } finally {
        await serially(async () => {
          saving.delete(id);
          refresh();
          await trim();
        });
      }
    },
    async remove(id: string) {
      await ready();
      return serially(() => replace(id));
    },
    async retain(installed: ReadonlySet<string>) {
      await ready();
      await serially(async () => {
        for (const id of saved.keys()) if (!installed.has(id)) await replace(id);
      });
    }
  };
}
