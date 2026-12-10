/**
 * A design tokens file the author chose in Site styles (TokenImport.tsx): a W3C DTCG file (shared/dtcg.ts, #5371) or a
 * saved Figma variables export (shared/figma-variables.ts, #5375). Its JSON is parsed once, and what kind of file it is
 * decides how it is read.
 */
import { DTCG_MAX_TEXT } from './dtcg';
import { figmaVariablesOf, type FigmaVariables } from './figma-variables';

/** The largest tokens file read, in bytes: a Figma variables export runs several times a DTCG file's size. */
export const TOKEN_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** A tokens file as the import reads it, or why it can't be: `figma` when it is a Figma export the import can't take. */
export type TokenSource = { kind: 'figma'; figma: FigmaVariables } | { kind: 'dtcg'; root: unknown } | { error: string; figma?: true };

/** Whether `text`, saved as UTF-8, is larger than `max` bytes. */
function utf8Over(text: string, max: number): boolean {
  // Each UTF-16 unit is one to three bytes, and a surrogate pair's two are four.
  if (text.length > max) return true;
  if (text.length * 3 <= max) return false;
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 || (c >= 0xd800 && c < 0xe000) ? 2 : 3;
    if (n > max) return true;
  }
  return false;
}

/**
 * The tokens file `text` as the import reads it: Figma's variables, or DTCG's groups of tokens; or why it can't be. Its
 * size is `bytes` as the file is on disk, else its text's as UTF-8: a DTCG file is held to the DTCG reader's limit in
 * bytes, as the chooser held every tokens file before Figma exports.
 */
export function readTokenSource(text: string, bytes?: number): TokenSource {
  const over = (max: number) => (bytes === undefined ? utf8Over(text, max) : bytes > max);
  if (over(TOKEN_FILE_MAX_BYTES)) return { error: `The file is larger than ${TOKEN_FILE_MAX_BYTES / 1024 / 1024} MB, so it was not read.` };
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (e) {
    return { error: `The file is not JSON: ${(e as Error).message}` };
  }
  const figma = figmaVariablesOf(root);
  if (figma) return 'error' in figma ? { error: figma.error, figma: true } : { kind: 'figma', figma };
  if (over(DTCG_MAX_TEXT)) return { error: `The file is larger than ${Math.round(DTCG_MAX_TEXT / 1_000_000)} MB, so it was not read.` };
  return { kind: 'dtcg', root };
}
