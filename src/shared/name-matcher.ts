/**
 * Finding library files' names in text, as the export judges which files a website uses: kept apart from the main
 * process, so the script a publication runs to publish its scheduled entries (#5510) finds them as the app does.
 */

/** Does `text` name `file` as a whole file name, so that `a-1234abcd.svg` is not found inside `ba-1234abcd.svg`? */
export function namesFile(text: string, file: string): boolean {
  for (let i = text.indexOf(file); i >= 0; i = text.indexOf(file, i + 1)) if (i === 0 || !/[\w.-]/.test(text[i - 1])) return true;
  return false;
}

/** Like namesFile, and the name also ends there: `a-1234abcd.jpg` is not found inside `a-1234abcd.jpg.webp`. */
export function namesWholeFile(text: string, file: string): boolean {
  for (let i = text.indexOf(file); i >= 0; i = text.indexOf(file, i + 1)) {
    const end = i + file.length;
    if (
      (i === 0 || !/[\w.-]/.test(text[i - 1])) &&
      (end === text.length || (!/[\w-]/.test(text[end]) && !(text[end] === '.' && /[\w]/.test(text[end + 1] ?? ''))))
    )
      return true;
  }
  return false;
}

/** Characters namesFile reads as part of a file name, around one. */
const NAME_RUN = /[\w.-]+/g;
export const NAME_CHARS = /^[\w.-]+$/;

/**
 * namesFile and namesWholeFile for many names over one text or several, each read once. A name made only of the
 * characters that namesFile reads as part of a name is named exactly when some run of those characters in a text starts
 * with it (its start then has none before it), and named whole when, within that run, nothing that namesWholeFile reads
 * as going on follows it. Any other name is searched for on its own, in each text.
 */
export class NameMatcher {
  /** The names by length, each kept as it was given: a name found is recorded as that string, never as a piece cut
   *  from a text, which V8 can keep as a view of the whole text. */
  private readonly lengths = new Map<number, Map<string, string>>();
  private readonly others = new Set<string>();
  private readonly named = new Set<string>();
  private readonly namedWhole = new Set<string>();

  constructor(names: Iterable<string>) {
    for (const name of names)
      if (NAME_CHARS.test(name))
        (this.lengths.get(name.length) ?? this.lengths.set(name.length, new Map()).get(name.length)!).set(name, name);
      else this.others.add(name);
  }

  /** Search one more text. */
  scan(text: string): void {
    if (this.lengths.size)
      for (const [run] of text.matchAll(NAME_RUN))
        for (const [length, given] of this.lengths) {
          if (length > run.length) continue;
          const name = given.get(length === run.length ? run : run.slice(0, length));
          if (name === undefined) continue;
          this.named.add(name);
          const next = run[length];
          if (next === undefined || (next === '.' && !/\w/.test(run[length + 1] ?? ''))) this.namedWhole.add(name);
        }
    for (const name of this.others) {
      if (!this.named.has(name) && namesFile(text, name)) this.named.add(name);
      if (!this.namedWhole.has(name) && namesWholeFile(text, name)) this.namedWhole.add(name);
    }
  }

  /** Whether a text searched so far names `name` (namesFile), of the names the matcher was made for. */
  readonly file = (name: string): boolean => this.named.has(name);

  /** Whether a text searched so far names `name` whole (namesWholeFile), of the names the matcher was made for. */
  readonly whole = (name: string): boolean => this.namedWhole.has(name);
}

/** NameMatcher over one text; a name it was not made for is searched for in the text when asked. */
export function namesIn(text: string, names: string[]): { file: (name: string) => boolean; whole: (name: string) => boolean } {
  const matcher = new NameMatcher(names.filter((name) => NAME_CHARS.test(name)));
  matcher.scan(text);
  const listed = (name: string) => NAME_CHARS.test(name);
  return {
    file: (name) => (listed(name) ? matcher.file(name) : namesFile(text, name)),
    whole: (name) => (listed(name) ? matcher.whole(name) : namesWholeFile(text, name))
  };
}
