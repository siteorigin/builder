import type { ComponentDefinition } from './types';

export const GEN_ROOT = 'src/lib/siteorigin';
export const GENERATED_DIR = `${GEN_ROOT}/generated`;
export const CUSTOM_DIR = `${GEN_ROOT}/custom`;
/**
 * The name a definition's generated file and classes take from its ID, a different one for every ID (#3799): themes
 * mixed on one site may name components that differ only in punctuation or case. A usual ID reads as itself, a dot
 * as `-` and a dash as `_`; any other is spelled out whole, its UTF-8 bytes as one base-36 number after `x-_`, which no
 * usual ID's name contains. Either way the name starts and ends with a letter or digit and never doubles `-` or `_`,
 * so the `__` before a node and the `--` before a variant or size in a class stay unambiguous.
 */
export function defKey(defId: string): string {
  if (PLAIN_DEF_ID.test(defId)) return defId.replace(/[.-]/g, (c) => (c === '.' ? '-' : '_'));
  let n = BigInt(1);
  for (const b of new TextEncoder().encode(defId)) n = n * BigInt(256) + BigInt(b);
  return `x-_${n.toString(36)}`;
}
export function defFile(def: ComponentDefinition): string {
  if (def.kind === 'code' && def.sourcePath) return def.sourcePath;
  return `${GENERATED_DIR}/${defKey(def.id)}.svelte`;
}

/** An ID written the usual way: lowercase letters and digits, with single dots and dashes between them. */
const PLAIN_DEF_ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
