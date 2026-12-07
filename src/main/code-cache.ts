/**
 * The editor window's V8 code cache policy (#958). Chromium's default keeps a script's compiled code only from its
 * second run, to be used from the third, so the second launch after an update compiled the editor's scripts again.
 * Until this build's editor code has run in a window (a project shown in it, which loads the editor's own chunk), the
 * window keeps compiled code from a script's first run instead. Only until then: the policy covers every frame in the
 * window, the canvas's preview too, whose scripts the website's dev server serves from a new port each launch, so
 * keeping them would store code that is never used again.
 *
 * Which build's code is cached is noted inside Chromium's code cache folder, so a cleared cache is never taken for a
 * full one. A note that is wrong either way costs time, never correctness: Chromium checks every entry it uses.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** `webPreferences.v8CacheOptions`: Chromium's default, or code kept from a script's first run. */
export type V8CachePolicy = 'code' | 'bypassHeatCheck';

/** Beside Chromium's own `js` and `wasm` caches, so it goes when they are cleared. */
export const CODE_CACHE_NOTE = join('Code Cache', 'siteorigin-editor-build');

/**
 * Node's compile cache for the main process's own scripts (boot.ts), in the same folder, so it goes with Chromium's
 * caches too: a folder of its own for each build, since a build's scripts are named afresh and an older build's
 * entries would otherwise stay for good (pruneMainCodeCache).
 */
export const MAIN_CODE_CACHE = join('Code Cache', 'siteorigin-main');

/** What names this build of the main process: its version and the commit and time it was built from (build-info.ts). */
export function mainCodeBuild(version: string): string {
  return `${version} ${typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : ''} ${typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : ''}`;
}

/** The folder of this build's entries, from its version and stamp (`build`, any text). */
export function mainCodeCacheDir(userData: string, build: string): string {
  return join(userData, MAIN_CODE_CACHE, createHash('sha256').update(build).digest('hex').slice(0, 16));
}

/**
 * Whether the main process keeps its compiled scripts: not when it runs from an AppImage, which Linux mounts at a new
 * folder on every launch, so no entry would ever be found again and each launch would leave a new set behind.
 */
export function keepsMainCode(env: NodeJS.ProcessEnv): boolean {
  return !env.APPIMAGE;
}

/** Remove the entries other builds left (every folder in MAIN_CODE_CACHE but `keep`). Never fails: what stays is retried next launch. */
export async function pruneMainCodeCache(userData: string, keep: string): Promise<void> {
  const root = join(userData, MAIN_CODE_CACHE);
  const names = await readdir(root).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter((name) => join(root, name) !== keep)
      .map((name) => rm(join(root, name), { recursive: true, force: true }).catch(() => undefined))
  );
}

/** `userData` is asked for when it is first needed: the app's profile folder can be set after this is made. */
export function createEditorCodeCache(userData: () => string, build: string) {
  const file = () => join(userData(), CODE_CACHE_NOTE);
  let cached = false;
  return {
    /** The policy for an editor window made now. */
    async policy(): Promise<V8CachePolicy> {
      if (!cached) cached = (await readFile(file(), 'utf8').catch(() => null)) === build;
      return cached ? 'code' : 'bypassHeatCheck';
    },
    /** The editor's code has run in a window that kept it: later windows, and launches of this build, find it cached. */
    async ran(): Promise<void> {
      if (cached) return;
      cached = true;
      try {
        await mkdir(dirname(file()), { recursive: true });
        await writeFile(file(), build);
      } catch {
        // Not noted: the next launch keeps code from the first run again, which only costs it a little time.
      }
    }
  };
}
