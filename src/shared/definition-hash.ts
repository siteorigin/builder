import type { ComponentDefinition } from './types';
import { sha256Hex } from './sha256';

/** The identity of a definition's content, as recorded in the theme lock. */
export function definitionHash(def: ComponentDefinition): string {
  return `sha256:${sha256Hex(JSON.stringify(def))}`;
}
