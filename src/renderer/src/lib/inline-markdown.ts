/**
 * The inline Markdown the post writer turns into formatting as its last character is typed (#4204): `**bold**`,
 * `*italic*`, `_italic_` and `[text](address)`. Read from the line's words alone; the writer makes the change.
 */

/**
 * The most characters a shortcut spans, its markers and a link's address included: no opener is looked for further back,
 * so a keystroke never waits on a very long line.
 */
const MAX_SHORTCUT = 2000;

/** Stands for each character of code within a line: a word like any other, and never a marker. */
export const CODE_CHAR = '';

/** Where a shortcut sits in the line: its words are `[from, to)`, and the markers around them go. */
export type InlineMatch = { start: number; from: number; to: number } & ({ mark: 'strong' | 'em' } | { mark: 'link'; address: string });

/** A letter or digit a marker cannot open or close against, in scripts that part their words with spaces. */
const WORD = /(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])[\p{L}\p{N}]/u;
const word = (c: string | undefined) => !!c && WORD.test(c);
const space = (c: string | undefined) => !c || /\s/.test(c);

/** Whether the character at `i` is escaped: an odd run of backslashes before it. */
function escaped(text: string, i: number): boolean {
  let n = 0;
  while (text[i - 1 - n] === '\\') n++;
  return n % 2 === 1;
}

/** The words since the last space. Read from the end: a pattern anchored there would try every place in a long line. */
function lastToken(before: string): string {
  let i = before.length;
  while (i > Math.max(0, before.length - MAX_SHORTCUT) && !/\s/.test(before[i - 1])) i--;
  return before.slice(i);
}

/** A Markdown link's address still being typed: its underscores and asterisks are its own. */
function inLinkAddress(before: string): boolean {
  const token = lastToken(before);
  const mid = token.lastIndexOf('](');
  if (mid < 0) return false;
  let depth = 0;
  for (const c of token.slice(mid + 2)) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return false;
  }
  return true;
}
/** So are those of an address written out on its own. */
const inBareAddress = (before: string): boolean => /:\/\/|www\.|mailto:/i.test(lastToken(before));

/** Whether a backtick before `at` still waits for its closing one: what follows is code being typed. */
function inOpenCode(line: string, at: number): boolean {
  let open = false;
  for (let i = 0; i < at; i++) if (line[i] === '`' && !escaped(line, i)) open = !open;
  return open;
}

/** `**words**`, `*words*` or `_words_` ending the line. */
function emphasis(line: string, next: string): InlineMatch | null {
  const c = line.at(-1)!;
  const size = c === '*' && line.at(-2) === '*' ? 2 : 1;
  const close = line.length - size;
  // The closer ends words, on its own: not part of a longer run, escaped, or in the middle of a word.
  if (space(line[close - 1]) || line[close - 1] === c || escaped(line, close) || next === c || word(next)) return null;
  if (inLinkAddress(line.slice(0, close)) || (c === '_' && inBareAddress(line.slice(0, close)))) return null;
  // Back through the runs of the marker, each taken whole, to the nearest that opens as many as the closer closes.
  for (let end = close - 1; end > Math.max(0, line.length - MAX_SHORTCUT); end--) {
    if (line[end - 1] !== c) continue;
    let open = end - 1;
    while (line[open - 1] === c) open--;
    const length = end - open;
    const from = end;
    end = open + 1;
    // A marker after a slash, or a lone star before one, is part of a path or a pattern of file names (`src/*`).
    if (space(line[from]) || word(line[open - 1]) || line[open - 1] === '/' || (c === '*' && length === 1 && line[from] === '/')) continue;
    // `*one **two*` is bold being typed: the lone star never reaches back past it.
    if (length !== size) {
      if (size === 1) return null;
      continue;
    }
    if (escaped(line, open) || inLinkAddress(line.slice(0, open)) || inBareAddress(line.slice(0, open))) continue;
    // So is a closer after a slash, unless it ends a rooted path or a web address and the opener is not itself written as
    // a pattern is (`input/*` and `*.log or /tmp/*` stay, `*see /docs/*` is italic).
    if (line[close - 1] === '/') {
      const path = lastToken(line.slice(0, close));
      if (/[./]/.test(line[from]) || !(path.startsWith('/') || path.includes('://'))) return null;
    }
    return inOpenCode(line, open) || inOpenCode(line, close) ? null : { mark: size === 2 ? 'strong' : 'em', start: open, from, to: close };
  }
  return null;
}

/** `[text](address)` ending the line. A picture's `![…](…)` is left as typed: pictures come from the library. */
function link(line: string): InlineMatch | null {
  const end = line.length - 1;
  const floor = Math.max(0, line.length - MAX_SHORTCUT);
  const mid = line.lastIndexOf('](');
  if (mid < floor || escaped(line, end) || escaped(line, mid)) return null;
  const address = line.slice(mid + 2, end);
  if (!address || /[\s]/.test(address)) return null;
  // Brackets within the address pair up, as in an encyclopedia's; the one just typed closes the link only then.
  let depth = 0;
  for (const c of address) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return null;
  }
  if (depth) return null;
  let open = mid - 1;
  for (let nested = 0; open >= floor; open--) {
    if ((line[open] !== '[' && line[open] !== ']') || escaped(line, open)) continue;
    if (line[open] === ']') nested++;
    else if (line[open] === '[') {
      if (!nested) break;
      nested--;
    }
  }
  if (open < floor || !line.slice(open + 1, mid).trim() || (line[open - 1] === '!' && !escaped(line, open - 1))) return null;
  if (inOpenCode(line, open) || inOpenCode(line, mid)) return null;
  // An address may be written in angle brackets, as pasted Markdown has it.
  return { mark: 'link', start: open, from: open + 1, to: mid, address: address.replace(/^<(.*)>$/, '$1') };
}

/**
 * The shortcut the line's last character completes: `line` is the words from the start of the line to the caret, with
 * CODE_CHAR for code, and `next` the character after the caret. Null when they stay as typed.
 */
export function inlineMarkdown(line: string, next = ''): InlineMatch | null {
  const last = line.at(-1);
  if (last === '*' || last === '_') return emphasis(line, next);
  return last === ')' ? link(line) : null;
}
