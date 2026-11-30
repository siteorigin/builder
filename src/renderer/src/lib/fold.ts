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
    for (const f of foldChar(c)) for (let k = 0; k < f.length; k++) (text += f[k]), at.push(i);
  });
  return { text, at };
}
export const fold = (s: string) => folded(s).text;

/**
 * Text folded as `folded` folds it, with where each folded UTF-16 unit came from in the original text: the start and
 * end (UTF-16 offsets) of its character, and whether it is the first or last unit that character folded to. A match
 * in the folded text maps back onto the text as written; a combining mark that folds away goes with the letter before
 * it, so a match takes the accent along.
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
    const f = foldChar(c);
    for (let k = 0; k < f.length; k++) (text += f[k]), from.push(i), to.push(i + c.length), first.push(k === 0), last.push(k === f.length - 1);
    if (!f) for (let k = to.length - kept; k < to.length; k++) to[k] = i + c.length;
    else kept = f.length;
    i += c.length;
  }
  return { text, from, to, first, last };
}
