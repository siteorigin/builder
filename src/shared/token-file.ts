/**
 * A design tokens file the author chose in Site styles (TokenImport.tsx): a W3C DTCG file (shared/dtcg.ts, #5371) or a
 * saved Figma variables export (shared/figma-variables.ts, #5375). Its JSON is parsed once, and what kind of file it is
 * decides how it is read.
 */
import { DTCG_MAX_TEXT, utf8Over } from './dtcg';
import { figmaVariablesOf, type FigmaVariables } from './figma-variables';

/** The largest tokens file read, in bytes: a Figma variables export runs several times a DTCG file's size. */
export const TOKEN_FILE_MAX_BYTES = 5 * 1024 * 1024;

export type TokenSource = { kind: 'figma'; figma: FigmaVariables } | { kind: 'dtcg'; root: unknown } | { error: string };

/** The tokens file `text` as the import reads it: Figma's variables, or DTCG's groups of tokens; or why it can't be. */
export function readTokenSource(text: string): TokenSource {
  if (utf8Over(text, TOKEN_FILE_MAX_BYTES))
    return { error: `The file is larger than ${TOKEN_FILE_MAX_BYTES / 1024 / 1024} MB, so it was not read.` };
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (e) {
    return { error: `The file is not JSON: ${(e as Error).message}` };
  }
  const figma = figmaVariablesOf(root);
  if (figma) return 'error' in figma ? figma : { kind: 'figma', figma };
  if (utf8Over(text, DTCG_MAX_TEXT))
    return { error: `The file is larger than ${Math.round(DTCG_MAX_TEXT / 1_000_000)} MB, so it was not read.` };
  return { kind: 'dtcg', root };
}
