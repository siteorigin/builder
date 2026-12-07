/** Text this long or shorter is replaced by the engine itself, whose joins it can hold: tens of thousands at most. */
export const SHORT = 64 * 1024;

/**
 * `text.replace(pattern, by)` for a global `pattern`, its result joined a thousand pieces at a time. `by` is put in as
 * written (a `$` in it is only a dollar sign), or is what a function makes of each match.
 *
 * V8 holds all of a replacement's matches, or every join of its result, until it is done, so text with millions of
 * matches (a hostile page of "< < < …" or "&amp;&amp;…") would take many times the memory of its characters: more than
 * a task thread of the main process is given (main/thread-pool.ts). Here each match is let go as soon as it is used.
 */
export function replaceInPieces(text: string, pattern: RegExp, by: string | ((match: RegExpExecArray) => string)): string {
  // Short text has few joins to hold, and the engine's own replacement is quicker.
  if (text.length <= SHORT && typeof by === 'string') return by.includes('$') ? text.replace(pattern, () => by) : text.replace(pattern, by);
  const joined: string[] = [];
  let pieces: string[] = [];
  let at = 0;
  let matched = false;
  for (const m of text.matchAll(pattern)) {
    matched = true;
    pieces.push(text.slice(at, m.index), typeof by === 'string' ? by : by(m));
    at = m.index + m[0].length;
    if (pieces.length >= 1024) {
      joined.push(pieces.join(''));
      pieces = [];
    }
  }
  if (!matched) return text;
  pieces.push(text.slice(at));
  joined.push(pieces.join(''));
  return joined.join('');
}
