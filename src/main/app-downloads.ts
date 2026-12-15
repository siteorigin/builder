/** Optional downloads belong to the app. Only adding a saved font to a project changes the project. */
import type { CatalogueFile } from '@catalogue/catalogue-index';
import { listedOffers, previewFiles } from '@catalogue/preview-files';
import type { ThemePack } from '@catalogue/pack';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { downloadKey, type AppDownload, type DownloadProgress, type DownloadResult } from '@shared/downloads';
import type { CatalogueImages } from './packs/catalogue-images';
import { downloadFamily, familyPlan, FontLibraryError } from './font-library';
import { fontInfoInWorker } from './project/assets';
import { listSavedFonts, removeSavedFont, saveFont, validFontId } from './saved-fonts';
import type { SafeFetch } from './safe-fetch';

interface Options {
  fonts: string;
  fetch: SafeFetch;
  images: () => CatalogueImages;
  themes: () => readonly ThemePack[];
  view: () => Promise<ThemeCatalogueView>;
  tools: (signal: AbortSignal) => Promise<void>;
  progress: (p: DownloadProgress) => void;
  quitting: () => boolean;
  listWaitMs?: number;
}

/** How long the panel waits for the lists of its themes' previews. */
const LIST_WAIT_MS = 10_000;

export function createAppDownloads(options: Options) {
  const jobs = new Map<string, { stop: AbortController; done: Promise<DownloadResult> }>();
  /** The files an installed release's previews are saved as, once the list of them is read (#5877), or why it can't be. */
  const planFor = async (
    theme: ThemePack,
    view: ThemeCatalogueView,
    signal?: AbortSignal
  ): Promise<{ files: CatalogueFile[] } | { reason: string }> => {
    const offers = listedOffers(theme, view);
    if (!offers?.previews) return { files: offers ? previewFiles(theme, offers) : [] };
    const read = await options.images().previews(offers.previews.sha256, signal);
    if (read.state !== 'ready') return { reason: read.reason };
    return { files: previewFiles(theme, { ...offers, covers: read.covers, renders: read.renders }) };
  };
  const filesFor = async (digest: string, signal: AbortSignal) => {
    const view = await options.view();
    const theme = options.themes().find((t) => t.digest === digest && !t.devOnly);
    const plan = theme ? await planFor(theme, view, signal) : { files: [] };
    signal.throwIfAborted();
    if ('reason' in plan) throw new Error(plan.reason);
    return plan.files;
  };

  async function perform(item: AppDownload, signal: AbortSignal, remove: boolean) {
    const progress = (done: number, total: number) => options.progress({ item, done, total });
    switch (item.kind) {
      case 'tools':
        if (remove) throw new Error('The website tools are shared by your projects.');
        return options.tools(signal);
      case 'font': {
        if (!validFontId(item.id)) throw new FontLibraryError('That is not a Fontsource font.');
        if (remove) return removeSavedFont(options.fonts, item.id);
        const plan = await familyPlan(item.id, options.fetch, signal);
        const files = await downloadFamily(plan, options.fetch, signal, progress);
        // As for Add to project, a WOFF2 header alone doesn't tell us whether the site can use the font.
        for (const f of files) {
          signal.throwIfAborted();
          const read = await fontInfoInWorker(f.bytes);
          if (!read.ok) throw new FontLibraryError(`A file of ${plan.family} couldn’t be read as a font. Try again later.`);
        }
        return saveFont(options.fonts, plan, files, signal);
      }
      case 'previews': {
        const { downloads } = options.images();
        if (remove) return downloads.remove(item.digest);
        const files = await filesFor(item.digest, signal);
        // Asked as the pictures are committed, in the cache's own line: from the listing alone, since a previews file
        // fetched here would wait in that line to be kept.
        return downloads.save(item.digest, files, signal, progress, async () => {
          const view = await options.view();
          const theme = options.themes().find((t) => t.digest === item.digest && !t.devOnly);
          const offers = theme && listedOffers(theme, view);
          if (!offers) return false;
          if (offers.previews) return offers.previews.sha256 === files[0].sha256 && offers.previews.size === files[0].size;
          const current = previewFiles(theme, offers);
          return current.length === files.length && current.every((f, i) => f.sha256 === files[i].sha256 && f.size === files[i].size);
        });
      }
    }
  }

  return {
    fonts: () => listSavedFonts(options.fonts),
    async previews() {
      const view = await options.view();
      const plans = new Map<string, readonly CatalogueFile[] | null>();
      // One list slow to come is reported as unread, rather than holding up what is known of every other theme. It is
      // still fetched and kept, so asking again finds it.
      const late = new Promise<{ reason: string }>((done) => {
        setTimeout(() => done({ reason: 'Still loading.' }), options.listWaitMs ?? LIST_WAIT_MS).unref();
      });
      await Promise.all(
        options.themes().map(async (theme) => {
          if (!theme.digest || theme.devOnly) return;
          const plan = await Promise.race([planFor(theme, view), late]);
          plans.set(theme.digest, 'files' in plan ? plan.files : null);
        })
      );
      return options.images().downloads.status(plans);
    },
    async run(item: AppDownload, remove = false): Promise<DownloadResult> {
      const key = downloadKey(item);
      if (options.quitting()) return { ok: false, message: 'SiteOrigin Studio is quitting.' };
      if (jobs.has(key)) return { ok: false, message: 'This download is already in progress.' };
      const stop = new AbortController();
      const done = perform(item, stop.signal, remove)
        .then(
          () => ({ ok: true as const }),
          (error: unknown): DownloadResult => {
            if (stop.signal.aborted) return { ok: false, canceled: true, message: 'Canceled.' };
            if (remove)
              return { ok: false, message: 'The download couldn’t be removed. Check that you can write to the folder and try again.' };
            const message = error instanceof Error ? error.message : '';
            if (error instanceof FontLibraryError || (item.kind === 'previews' && message && !(error as NodeJS.ErrnoException).code))
              return { ok: false, message };
            return { ok: false, message: 'The download couldn’t finish. Check your connection and available disk space, then try again.' };
          }
        )
        .finally(() => jobs.delete(key));
      jobs.set(key, { stop, done });
      return done;
    },
    cancel: (item: AppDownload) => jobs.get(downloadKey(item))?.stop.abort(),
    busy: () => jobs.size > 0,
    stop: () =>
      Promise.all(
        [...jobs.values()].map(({ stop, done }) => {
          stop.abort();
          return done;
        })
      )
  };
}
