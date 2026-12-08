// Text as the sidebar lists' find fields compare it (Pages, Posts): one comparison for finding and for marking.

/**
 * Text folded for finding (lower-case, accents dropped, however they are typed), with the index in the original
 * text of each folded character, so a match maps back onto what is shown.
 */
/** One character folded: lower-case, accents dropped however they are typed, a final sigma a sigma. */
const foldChar = (c: string) => c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');

export function folded(s: string): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  [...s].forEach((c, i) => {
    // One index per UTF-16 unit, as indexOf counts them, so a match after an emoji maps back onto the right letters.
    // A final sigma is a sigma: lowered a character at a time, "Σ" is "σ" wherever it stands, so "φως" finds "ΦΩΣ".
    for (const f of foldChar(c)) for (let k = 0; k < f.length; k++) ((text += f[k]), at.push(i));
  });
  return { text, at };
}
export const fold = (s: string) => folded(s).text;

/**
 * One character folded for searching words that can be replaced: lower-case, with only the accents written over or
 * under a letter dropped (é, ü, ñ, ŏ). Marks that make a different letter or symbol stay: a vowel sign (का is not
 * क), kana voicing (が is not か), an emoji's presentation or keycap (1️⃣ is not 1).
 */
const foldAccents = (c: string) =>
  c
    .normalize('NFD')
    // oxlint-disable-next-line eslint/no-misleading-character-class -- the combining marks themselves, each removed alone
    .replace(/[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\ufe20-\ufe2f]/gu, '')
    .toLowerCase()
    .replace(/ς/g, 'σ');

/**
 * Text folded for a search that maps back onto the text as written (`foldAccents`), with where each folded UTF-16 unit
 * came from: the start and end (UTF-16 offsets) of its character, and whether it is the first or last unit that
 * character folded to. A combining accent that folds away goes with the letter before it, so a match takes it along.
 */
export function foldedRanges(s: string): { text: string; from: number[]; to: number[]; first: boolean[]; last: boolean[] } {
  let text = '';
  const from: number[] = [];
  const to: number[] = [];
  const first: boolean[] = [];
  const last: boolean[] = [];
  let i = 0;
  // How many folded units the last character that kept any made: a mark after it belongs to all of them.
  let kept = 0;
  for (const c of s) {
    const f = foldAccents(c);
    for (let k = 0; k < f.length; k++)
      ((text += f[k]), from.push(i), to.push(i + c.length), first.push(k === 0), last.push(k === f.length - 1));
    if (!f) for (let k = to.length - kept; k < to.length; k++) to[k] = i + c.length;
    else kept = f.length;
    i += c.length;
  }
  return { text, from, to, first, last };
}
