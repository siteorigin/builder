/**
 * Packages the main process needs only for some of its work, loaded the first time that work asks for one and never at
 * launch. Imported statically, every one was loaded and evaluated before the app could make its window: the Svelte
 * compiler alone took about 75 ms of each start, ssh2 another 13.
 *
 * Each is loaded through `require`, so the code that uses it stays synchronous. The Svelte compiler's CommonJS build is
 * one file and loads in about a quarter of the time its ES module tree takes, and every use in this process shares it,
 * so the compiler is never held twice.
 */
import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);

/** The package `name`, loaded on the first call and the same module from then on. */
function onFirstUse<T>(name: string): () => T {
  let loaded: T | undefined;
  return () => (loaded ??= load(name) as T);
}

export const svelteCompiler = onFirstUse<typeof import('svelte/compiler')>('svelte/compiler');
export const ssh2 = onFirstUse<typeof import('ssh2')>('ssh2');
export const basicFtp = onFirstUse<typeof import('basic-ftp')>('basic-ftp');
export const tldts = onFirstUse<typeof import('tldts')>('tldts');
/** Only a packaged app a person launched ever loads it (app-updates.ts): nothing else checks for updates. */
export const electronUpdater = onFirstUse<typeof import('electron-updater')>('electron-updater');
/** Acorn, loaded on first use too: in a module of its own, which the standalone scripts bundle (lazy-acorn.ts). */
export { acorn, acornTsParser } from './lazy-acorn';
