/**
 * Acorn, which the endpoint, param matcher, converter and server bundle checks read JavaScript with, loaded the first
 * time one of them runs and never at launch (lazy-packages.ts). The scripts an exported project runs with nothing
 * installed (scripts/sync-cli.ts) bundle Acorn instead: their build reads this module as static imports of it.
 */
import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);

let acornModule: typeof import('acorn') | undefined;
/** Acorn, loaded on the first call and the same module from then on. */
export const acorn = (): typeof import('acorn') => (acornModule ??= load('acorn') as typeof import('acorn'));

let tsParser: typeof import('acorn').Parser | undefined;
/**
 * Acorn with TypeScript, as the Svelte compiler reads a `lang="ts"` script, made on first use. The plugin is an ES
 * module, loaded by `require`; it reads Acorn through the Parser it extends, so the copy it imports itself never matters.
 */
export const acornTsParser = (): typeof import('acorn').Parser =>
  (tsParser ??= acorn().Parser.extend((load('@sveltejs/acorn-typescript') as typeof import('@sveltejs/acorn-typescript')).tsPlugin()));
