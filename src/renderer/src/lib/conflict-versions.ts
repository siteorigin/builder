import type { FileText, SavedCopy } from '@shared/api';

/** The versions of a file in conflict, as Compare shows them. `attempted` only for a conflict an AI rollback left. */
export interface ConflictVersions {
  builder?: FileText;
  disk?: FileText;
  attempted?: FileText;
}

/** One version shown side by side with the others, and what it is called. */
export interface VersionPane {
  key: keyof ConflictVersions;
  label: string;
  version: FileText | undefined;
}

/**
 * The panes Compare shows for a conflict. A conflict an AI request's rollback left shows three: the version from before
 * the request (the one SiteOrigin Studio puts back), the file on disk now, and what the request tried to save, which
 * is there to look at only. Every other conflict shows the two it always has.
 */
export function conflictPanes(kind: 'canonical' | 'generated', v: ConflictVersions): VersionPane[] {
  // A file deleted outside is named as deleted, not edited: its pane says there is no file.
  const gone = v.disk?.state === 'missing';
  if (v.attempted !== undefined)
    return [
      { key: 'builder', label: 'SiteOrigin Studio’s version, from before the AI request', version: v.builder },
      {
        key: 'disk',
        label: gone ? 'The file on disk, deleted outside SiteOrigin Studio' : 'The file on disk now, edited outside SiteOrigin Studio',
        version: v.disk
      },
      { key: 'attempted', label: 'The version the AI request tried to save (shown only, not a choice)', version: v.attempted }
    ];
  return [
    {
      key: 'builder',
      label: kind === 'generated' ? 'SiteOrigin Studio’s version, made from your pages' : 'SiteOrigin Studio’s version',
      version: v.builder
    },
    {
      key: 'disk',
      label: gone ? 'The file on disk, deleted outside SiteOrigin Studio' : 'The file on disk, edited outside SiteOrigin Studio',
      version: v.disk
    }
  ];
}

/** The versions a compare answer holds, with the attempted one only when the answer has it. */
export function shownVersions(r: ConflictVersions): ConflictVersions {
  return { builder: r.builder, disk: r.disk, ...(r.attempted !== undefined ? { attempted: r.attempted } : {}) };
}

/** Whether versions read again before a choice are the ones shown: every version shown, the attempted one too. */
export function sameVersions(shown: ConflictVersions, now: ConflictVersions): boolean {
  return (['builder', 'disk', 'attempted'] as const).every((k) => JSON.stringify(shown[k]) === JSON.stringify(now[k]));
}

/** What a saved copy is a copy of. */
export function savedCopyLabel(copy: Pick<SavedCopy, 'side' | 'removed'>): string {
  if (copy.side === 'attempted')
    return copy.removed ? 'The AI request’s attempted version, which removed the file' : 'The AI request’s attempted version';
  return copy.side === 'external' ? 'The file as edited outside SiteOrigin Studio' : 'SiteOrigin Studio’s version';
}

/** Past this many line pairs to weigh, the lines between the shared start and end are all marked as changed. */
const DIFF_LIMIT = 4_000_000;

/** How the lines of one version differ from another's. */
export interface LineDiff {
  /** Lines (by index) not in the other version. */
  changed: Set<number>;
  /** Lines (by index) just before which the other version has lines this one doesn't; the line count marks the end. */
  gaps: Set<number>;
  /** How many lines the other version has that this one doesn't. */
  missing: number;
  /** The versions were too long to match line by line: everything between their shared start and end is marked. */
  approximate: boolean;
}

/** One difference between two versions: where it starts on each side, and how many lines it holds there (0: a gap). */
export interface DiffHunk {
  a: number;
  aLines: number;
  b: number;
  bLines: number;
}

/** Two versions compared once, line by line: how each differs from the other, and the differences they share, in order. */
export interface PairDiff {
  a: LineDiff;
  b: LineDiff;
  hunks: DiffHunk[];
}

/**
 * How two versions differ, line by line, matched once so both sides mark the same differences: the lines the two share
 * at the start and end are matched first, the rest by their longest common subsequence. Each difference is a run of
 * lines on one side, the other, or both; a side with none there gets a gap (a rule where the other's lines would go).
 */
export function pairDiff(textA: string, textB: string): PairDiff {
  const a = textA.split('\n');
  const b = textB.split('\n');
  const { hunks, approximate } = matchLines(a, b);
  const side = (key: 'a' | 'b'): LineDiff => {
    const other = key === 'a' ? 'bLines' : 'aLines';
    const own = key === 'a' ? 'aLines' : 'bLines';
    const diff: LineDiff = { changed: new Set(), gaps: new Set(), missing: 0, approximate };
    for (const h of hunks) {
      for (let k = 0; k < h[own]; k++) diff.changed.add(h[key] + k);
      if (!h[own] && h[other]) {
        diff.gaps.add(h[key]);
        diff.missing += h[other];
      }
    }
    return diff;
  };
  return { a: side('a'), b: side('b'), hunks };
}

/**
 * Two lists of lines matched: the lines they share at the start and end first, the rest by their longest common
 * subsequence, giving the differences between them in order. Past DIFF_LIMIT line pairs to weigh, everything between
 * the shared start and end is one difference (`approximate`).
 */
function matchLines(a: readonly string[], b: readonly string[]): { hunks: DiffHunk[]; approximate: boolean } {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  const hunks: DiffHunk[] = [];
  const approximate = !!n && !!m && n * m > DIFF_LIMIT;
  if (!n || !m || approximate) {
    if (n || m) hunks.push({ a: start, aLines: n, b: start, bLines: m });
  } else {
    // lcs[i][j]: the longest common subsequence of a[start + i..] and b[start + j..], in one flat array.
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i * w + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    // Walked as hunks between matching lines.
    let i = 0;
    let j = 0;
    let hunk: DiffHunk | null = null;
    const close = () => {
      if (hunk) hunks.push(hunk);
      hunk = null;
    };
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        close();
        i++;
        j++;
        continue;
      }
      hunk ??= { a: start + i, aLines: 0, b: start + j, bLines: 0 };
      if (i < n && (j >= m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
        hunk.aLines++;
        i++;
      } else {
        hunk.bLines++;
        j++;
      }
    }
    close();
  }
  return { hunks, approximate };
}

/**
 * How `text` differs from `against`, line by line, so Compare can mark what differs on each side: the lines the two
 * share at the start and end are matched first, the rest by their longest common subsequence.
 */
export const lineDiff = (text: string, against: string): LineDiff => pairDiff(text, against).a;

/** Where each difference starts on one side of a pair, in order: its first line, or the line a gap sits before. */
export function hunkStarts(d: PairDiff, key: 'a' | 'b', lineCount: number): number[] {
  return d.hunks.map((h) => Math.max(0, Math.min(h[key], lineCount - 1)));
}

/** Which version one difference of a merge takes: SiteOrigin Studio's lines, the file on disk's, or both, SiteOrigin Studio's first. */
export type MergePick = 'builder' | 'disk' | 'both';

/** One line of a version being merged: its text, and what ends it (a newline, CR and newline, or nothing: the last line). */
export interface MergeLine {
  text: string;
  end: '\n' | '\r\n' | '';
}

/**
 * The differences between SiteOrigin Studio's version and the file on disk that a merge chooses between, one by one
 * (#4624): each version's lines, and the differences in order (`a`: SiteOrigin Studio's lines, `b`: the disk's). Lines are matched
 * by their text alone, so a file whose lines end in CR and newline is merged line by line with one whose lines end in a
 * newline, and each line chosen brings its own ending.
 */
export interface MergeDiff {
  builder: MergeLine[];
  disk: MergeLine[];
  hunks: DiffHunk[];
}

/** A version's lines, each with what ends it. Text ending in a newline has no empty line after it; empty text has none. */
function mergeLines(text: string): MergeLine[] {
  const lines: MergeLine[] = [];
  let at = 0;
  while (at < text.length) {
    const nl = text.indexOf('\n', at);
    if (nl < 0) {
      lines.push({ text: text.slice(at), end: '' });
      break;
    }
    const crlf = nl > at && text[nl - 1] === '\r';
    lines.push({ text: text.slice(at, crlf ? nl - 1 : nl), end: crlf ? '\r\n' : '\n' });
    at = nl + 1;
  }
  return lines;
}

/**
 * The differences a merge of a conflict chooses between, or null when the conflict can only be settled whole: a
 * generated file, either version not text (a file deleted or not there, binary, holding NUL bytes, not UTF-8, too
 * large, unreadable), versions too long to match line by line, or versions whose lines all match (differing only in
 * how their lines end, or whether the last one does).
 */
export function mergeDiff(kind: 'canonical' | 'generated', v: ConflictVersions): MergeDiff | null {
  if (kind !== 'canonical' || v.builder?.state !== 'text' || v.disk?.state !== 'text') return null;
  if (v.builder.text.includes('\0') || v.disk.text.includes('\0')) return null;
  const builder = mergeLines(v.builder.text);
  const disk = mergeLines(v.disk.text);
  const { hunks, approximate } = matchLines(
    builder.map((l) => l.text),
    disk.map((l) => l.text)
  );
  return approximate || !hunks.length ? null : { builder, disk, hunks };
}

/** The text of each difference's lines on either side of a merge. */
export function mergeHunkLines(d: MergeDiff): Array<{ builder: string[]; disk: string[] }> {
  return d.hunks.map((h) => ({
    builder: d.builder.slice(h.a, h.a + h.aLines).map((l) => l.text),
    disk: d.disk.slice(h.b, h.b + h.bLines).map((l) => l.text)
  }));
}

/** Text from lines: one that ends in nothing before others ends as the lines around it do, so it never runs into the next. */
function joinLines(lines: readonly MergeLine[]): string {
  const sep = lines.find((l) => l.end)?.end ?? '\n';
  let out = '';
  lines.forEach((l, k) => (out += l.text + (l.end || (k < lines.length - 1 ? sep : ''))));
  return out;
}

/**
 * The file a merge makes, from each difference's pick (one without a pick takes SiteOrigin Studio's lines). Taking
 * every difference from one side gives that version exactly. Otherwise the lines the two share are the file on disk's,
 * each line chosen keeps its own ending, and Both puts SiteOrigin Studio's lines before the disk's.
 */
export function mergedText(d: MergeDiff, picks: readonly MergePick[]): string {
  const pick = (k: number) => picks[k] ?? 'builder';
  if (d.hunks.every((_, k) => pick(k) === 'builder')) return joinLines(d.builder);
  if (d.hunks.every((_, k) => pick(k) === 'disk')) return joinLines(d.disk);
  const out: MergeLine[] = [];
  const take = (from: MergeLine[], start: number, end: number) => {
    for (let k = start; k < end; k++) out.push(from[k]);
  };
  let j = 0;
  d.hunks.forEach((h, k) => {
    take(d.disk, j, h.b);
    if (pick(k) !== 'disk') take(d.builder, h.a, h.a + h.aLines);
    if (pick(k) !== 'builder') take(d.disk, h.b, h.b + h.bLines);
    j = h.b + h.bLines;
  });
  take(d.disk, j, d.disk.length);
  return joinLines(out);
}

/**
 * One line of a merged file, with where it came from: a line both versions share (`hunk` null), or one of a
 * difference's lines, from the side it was taken from.
 */
export interface MergedRow {
  text: string;
  hunk: number | null;
  side: 'builder' | 'disk' | null;
  /** A place, not a line: the difference's pick keeps no lines there. Not part of the file's text. */
  empty?: boolean;
}

/**
 * The merged file's lines as `mergedText` assembles them from the picks, each with the difference it came from and the
 * side it was taken from, so the result can show where each of its changed lines came from.
 */
export function mergedRows(d: MergeDiff, picks: readonly MergePick[]): MergedRow[] {
  const pick = (k: number) => picks[k] ?? 'builder';
  const rows: MergedRow[] = [];
  const shared = (start: number, end: number) => {
    for (let i = start; i < end; i++) rows.push({ text: d.disk[i].text, hunk: null, side: null });
  };
  let j = 0;
  d.hunks.forEach((h, k) => {
    shared(j, h.b);
    const before = rows.length;
    if (pick(k) !== 'disk') for (let i = h.a; i < h.a + h.aLines; i++) rows.push({ text: d.builder[i].text, hunk: k, side: 'builder' });
    if (pick(k) !== 'builder') for (let i = h.b; i < h.b + h.bLines; i++) rows.push({ text: d.disk[i].text, hunk: k, side: 'disk' });
    // A difference whose pick keeps no lines still has its place, so the file can say what was left out there.
    if (rows.length === before) rows.push({ text: '', hunk: k, side: null, empty: true });
    j = h.b + h.bLines;
  });
  shared(j, d.disk.length);
  return rows;
}

/** A JSON member written on one line: its key, and its value when that is a string. */
const MEMBER = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*(.*?)\s*,?\s*$/;

/** A string value written as JSON on one line, read back as the text it holds; null for anything else. */
function stringValue(raw: string): string | null {
  if (!raw.startsWith('"')) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** "headingLevel" as the editor says it: "Heading level". */
const spokenKey = (key: string) => {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
};

/**
 * Where a line of a JSON document sits, as the keys of the objects that hold it and its own: `seo.description` for a
 * page's search description. Read from the indentation the file is written with, so only a document laid out one
 * member to a line (as SiteOrigin Studio writes them) is named; anything else gives null.
 */
function memberPath(lines: readonly MergeLine[], at: number, key: string): string | null {
  const indent = (s: string) => /^[\t ]*/.exec(s)![0].length;
  const keys = [key];
  let level = indent(lines[at].text);
  for (let i = at - 1; i >= 0 && level > 0; i--) {
    const text = lines[i].text;
    if (!text.trim() || indent(text) >= level) continue;
    level = indent(text);
    const opens = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*[[{]\s*$/.exec(text);
    if (opens) keys.unshift(opens[1]);
    else if (!/^\s*[[{]\s*$/.test(text)) return null;
  }
  return keys.join('.');
}

/**
 * The members a JSON text sets twice in one object, each with its key, what the editor calls it, where the object is
 * (its keys and item numbers from the top, so the same object can be found in another text) and the lines (from 0)
 * that set it. JSON.parse keeps the last and drops the rest, so a merge that makes one says two things where the
 * document keeps one. Only for text that parses.
 */
export function duplicateMembers(text: string): Array<{ key: string; name: string; path: string; lines: number[] }> {
  const found = new Map<string, { key: string; name: string; path: string; lines: number[] }>();
  // Each open object or array: where it is, an object's keys with the lines that set them and the last key read (whose
  // value may open the next), and an array's items so far.
  const open: Array<{ path: string; keys: Map<string, number[]> | null; last: string; items: number }> = [];
  let line = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const top = open[open.length - 1];
    if (ch === '\n') line++;
    else if (ch === ',' && top && !top.keys) top.items++;
    else if (ch === '{' || ch === '[') {
      const at = !top ? '' : `${top.path}/${top.keys ? top.last : top.items}`;
      open.push({ path: at, keys: ch === '{' ? new Map() : null, last: '', items: 0 });
    } else if (ch === '}' || ch === ']') open.pop();
    else if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      let k = j + 1;
      // Any JSON whitespace may stand between a key and its colon, a line break included; the lines it crosses are
      // counted as the scan passes them, and the key keeps its own line.
      while (k < text.length && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r' || text[k] === '\n')) k++;
      if (text[k] === ':' && top?.keys) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        top.last = key;
        const at = top.keys.get(key);
        if (at) {
          at.push(line);
          found.set(`${top.path}\0${key}`, { key, name: spokenKey(key), path: top.path, lines: at });
        } else top.keys.set(key, [line]);
      }
      i = j;
    }
  }
  return [...found.values()];
}

/** One difference of a merge, as the merge shows it: what it is, each side's lines, and its words when it is one field. */
export interface MergeHunk {
  /** What the difference is in the editor's terms ("Title", "Search description", "Heading"), when its lines say. */
  name: string | null;
  /** Each side's lines, without the indentation both sides share, so the shallowest line starts at the edge. */
  builder: string[];
  disk: string[];
  /** When each side is one line setting the same key to text: that text on each side, to show as words. */
  values: { builder: string; disk: string } | null;
  /**
   * When every line of each side sets one field to text, but not all the same field: each side's fields by name, to
   * show as named words rather than the file's syntax.
   */
  fields: { builder: Array<{ name: string; value: string }>; disk: Array<{ name: string; value: string }> } | null;
  /**
   * Whether keeping both sides' lines can make sense: each side has lines, and none sets what the other sets. Two
   * lines setting one title would leave the page with one title, the last, whatever the merge said it kept.
   */
  both: boolean;
}

/**
 * The differences of a merge as it shows them: each named by the key its lines set when they all set one (a page's
 * title, its search description, a heading), with each side's text when the difference is that one value, and its lines
 * without the indentation they share.
 */
export function mergeHunks(d: MergeDiff): MergeHunk[] {
  return d.hunks.map((h) => {
    const builder = d.builder.slice(h.a, h.a + h.aLines);
    const disk = d.disk.slice(h.b, h.b + h.bLines);
    const members = [...builder, ...disk].filter((l) => l.text.trim()).map((l) => MEMBER.exec(l.text));
    const key = members.length && members.every((m) => m && m[1] === members[0]![1]) ? members[0]![1] : null;
    const fieldName = (path: string | null, k: string) =>
      path !== null && Object.hasOwn(FIELD_NAMES, path) ? FIELD_NAMES[path] : spokenKey(k);
    // Where each side's members sit in the document, by their keys' path: a path on both sides is set twice by Both.
    // A member of an object the difference itself opens belongs to a new item (a section added on each side), which
    // can't set what the other side's new item sets, so it is not counted.
    const indent = (t: string) => /^[\t ]*/.exec(t)![0].length;
    const paths = (lines: readonly MergeLine[], from: number, count: number) => {
      const found = new Map<string, string>();
      for (let i = from; i < from + count; i++) {
        const m = MEMBER.exec(lines[i].text);
        if (!m) continue;
        let parent = i - 1;
        while (parent >= 0 && (!lines[parent].text.trim() || indent(lines[parent].text) >= indent(lines[i].text))) parent--;
        if (parent >= from) continue;
        const path = memberPath(lines, i, m[1]);
        if (path !== null && !found.has(path)) found.set(path, fieldName(path, m[1]));
      }
      return found;
    };
    const [pb, pd] = [paths(d.builder, h.a, h.aLines), paths(d.disk, h.b, h.bLines)];
    const solid = (lines: MergeLine[]) => lines.some((l) => l.text.trim());
    const both = solid(builder) && solid(disk) && ![...pb.keys()].some((p) => pd.has(p));
    let name: string | null = null;
    if (key !== null) {
      const path = builder.length ? memberPath(d.builder, h.a, key) : memberPath(d.disk, h.b, key);
      name = fieldName(path, key);
    } else if (members.length && members.every(Boolean)) {
      // Every line sets something, but not one thing: named by the few things it sets ("Secondary label and lead").
      const names = [...new Set([...pb.values(), ...pd.values()])].map((n, i) => (i ? n.toLowerCase() : n));
      if (names.length && names.length <= 3)
        name = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
    }
    const one = (lines: MergeLine[]) => (lines.length === 1 ? stringValue(MEMBER.exec(lines[0].text)?.[2] ?? '') : null);
    const [vb, vd] = [one(builder), one(disk)];
    const values = key !== null && vb !== null && vd !== null ? { builder: vb, disk: vd } : null;
    // Each side's fields with their words, when every line of both is one field set to text.
    const named = (lines: readonly MergeLine[], from: number, count: number) => {
      const out: Array<{ name: string; value: string }> = [];
      for (let i = from; i < from + count; i++) {
        if (!lines[i].text.trim()) continue;
        const m = MEMBER.exec(lines[i].text);
        const value = m ? stringValue(m[2]) : null;
        if (!m || value === null) return null;
        out.push({ name: fieldName(memberPath(lines, i, m[1]), m[1]), value });
      }
      return out;
    };
    const [fb, fd] = values ? [null, null] : [named(d.builder, h.a, h.aLines), named(d.disk, h.b, h.bLines)];
    const fields = fb && fd && (fb.length || fd.length) ? { builder: fb, disk: fd } : null;
    // The indentation every line of both sides starts with, taken off them all.
    const texts = [...builder, ...disk].map((l) => l.text).filter((t) => t.trim());
    let common = texts.length ? /^[\t ]*/.exec(texts[0])![0] : '';
    for (const t of texts) while (common && !t.startsWith(common)) common = common.slice(0, -1);
    const strip = (l: MergeLine) => (l.text.startsWith(common) ? l.text.slice(common.length) : l.text.trimStart());
    return { name, builder: builder.map(strip), disk: disk.map(strip), values, fields, both };
  });
}

/** What a compared pair's bar says of how the two differ, once for both (`which`: what the two are called). */
export function pairCaption(d: PairDiff, which = 'The versions'): string {
  if (d.a.approximate) return `${which} differ from line ${d.hunks[0].a + 1}`;
  const n = d.hunks.length;
  return n ? `${which} differ in ${n === 1 ? 'one place' : `${n} places`}` : `${which} are the same`;
}

/** A project field two versions of a document set differently, by its name in the editor, with each version's value. */
export interface FieldChange {
  label: string;
  a: string;
  b: string;
}

/** The document fields a comparison can name, by where they sit in a project document, with their names in the editor. */
const FIELD_NAMES: Record<string, string> = {
  title: 'Title',
  route: 'Address',
  name: 'Name',
  description: 'Description',
  'seo.title': 'Search title',
  'seo.description': 'Search description'
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * How two versions of a project document differ, said in the editor's own terms when it can be: up to three fields it
 * names (a page's title, address or description, a component's name), each with both values. Null when either is not
 * a JSON document, when they differ anywhere else (or only in how the text is laid out), or in more than three fields:
 * the text itself says those.
 */
export function fieldChanges(a: string, b: string): FieldChange[] | null {
  let ja: unknown;
  let jb: unknown;
  try {
    ja = JSON.parse(a);
    jb = JSON.parse(b);
  } catch {
    return null;
  }
  const paths: string[] = [];
  const walk = (x: unknown, y: unknown, at: string): void => {
    if (paths.length > 3) return;
    if (isRecord(x) && isRecord(y)) {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], at ? `${at}.${k}` : k);
    } else if (JSON.stringify(x) !== JSON.stringify(y)) paths.push(at);
  };
  walk(ja, jb, '');
  if (!paths.length || paths.length > 3 || !paths.every((p) => Object.hasOwn(FIELD_NAMES, p))) return null;
  const valueAt = (v: unknown, path: string) => path.split('.').reduce<unknown>((o, k) => (isRecord(o) ? o[k] : undefined), v);
  const shown = (v: unknown) =>
    v === undefined || v === null ? 'Not set' : typeof v === 'string' ? (v.trim() ? v : 'Empty') : typeof v === 'number' ? String(v) : null;
  const changes = paths.map((p) => ({ label: FIELD_NAMES[p], a: shown(valueAt(ja, p)), b: shown(valueAt(jb, p)) }));
  return changes.every((c): c is FieldChange => c.a !== null && c.b !== null) ? changes : null;
}

/** What a pair's bar says when the fields that differ are named: "The versions have a different title". */
export function fieldsCaption(fields: FieldChange[], which = 'The versions'): string {
  const names = [...new Set(fields.map((f) => f.label.toLowerCase()))];
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `${which} have a different ${list}`;
}

/**
 * One row of a pair laid side by side: the line on each side, or null where only the other side has lines there (a
 * filler, so the lines after it stay level), and the difference the row belongs to (null: unchanged).
 */
export interface AlignedRow {
  a: number | null;
  b: number | null;
  hunk: number | null;
}

/** A pair's lines as rows side by side: the unchanged lines matched, each difference padded to its longer side. */
export function alignedRows(d: PairDiff, linesA: number, linesB: number): AlignedRow[] {
  const rows: AlignedRow[] = [];
  let i = 0;
  let j = 0;
  d.hunks.forEach((h, k) => {
    while (i < h.a && j < h.b) rows.push({ a: i++, b: j++, hunk: null });
    for (let t = 0; t < Math.max(h.aLines, h.bLines); t++)
      rows.push({ a: t < h.aLines ? h.a + t : null, b: t < h.bLines ? h.b + t : null, hunk: k });
    i = h.a + h.aLines;
    j = h.b + h.bLines;
  });
  while (i < linesA || j < linesB) rows.push({ a: i < linesA ? i++ : null, b: j < linesB ? j++ : null, hunk: null });
  return rows;
}

/** Where each difference starts among a pair's rows. */
export const hunkRows = (rows: AlignedRow[]): number[] =>
  rows.flatMap((r, k) => (r.hunk !== null && (k === 0 || rows[k - 1].hunk !== r.hunk) ? [k] : []));

/** What one version says of how it differs from another it is compared with, named (`versus`), in the pair's terms. */
export function versusCaption(d: PairDiff, versus: string): string {
  if (d.a.approximate) return `Differs from ${versus} from line ${d.hunks[0].a + 1}`;
  const n = d.hunks.length;
  return n ? `Differs from ${versus} in ${n === 1 ? 'one place' : `${n} places`}` : `Same as ${versus}`;
}

/** A part of a version as a comparison shows it: a run of lines (`from` up to `to`), or unchanged lines folded away. */
export type ShownPart = { from: number; to: number } | { fold: number; at: number };

/** Lines shown around each difference, before and after it. */
export const DIFF_CONTEXT = 3;

/**
 * The parts of one side of a pair a comparison shows: each difference with a few lines either side, and the unchanged
 * lines between folded to a count. A fold shorter than three lines is shown instead. Both sides of a pair fold the
 * same runs (the lines between two differences are the same on each), so their parts line up.
 */
export function shownParts(d: PairDiff, key: 'a' | 'b', lineCount: number, context = DIFF_CONTEXT): ShownPart[] {
  const own = key === 'a' ? 'aLines' : 'bLines';
  return foldAround(
    d.hunks.map((h) => [h[key], h[key] + h[own]]),
    lineCount,
    context
  );
}

/** The rows of a pair side by side a comparison shows: each difference with a few rows either side, the rest folded. */
export function alignedParts(rows: AlignedRow[], context = DIFF_CONTEXT): ShownPart[] {
  const starts = hunkRows(rows);
  return foldAround(
    starts.map((from) => {
      let to = from;
      while (to < rows.length && rows[to].hunk === rows[from].hunk) to++;
      return [from, to];
    }),
    rows.length,
    context
  );
}

/** Runs `[from, to)` shown with `context` lines either side, and the lines between folded to a count (three or more). */
function foldAround(ranges: number[][], lineCount: number, context: number): ShownPart[] {
  if (!ranges.length) return [{ from: 0, to: lineCount }];
  const spans: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const from = Math.max(0, start - context);
    const to = Math.min(lineCount, end + context);
    const last = spans[spans.length - 1];
    if (last && from - last[1] < 3) last[1] = Math.max(last[1], to);
    else spans.push([from, to]);
  }
  if (spans[0][0] < 3) spans[0][0] = 0;
  const end = spans[spans.length - 1];
  if (lineCount - end[1] < 3) end[1] = lineCount;
  const parts: ShownPart[] = [];
  let at = 0;
  for (const [from, to] of spans) {
    if (from > at) parts.push({ fold: from - at, at });
    parts.push({ from, to });
    at = to;
  }
  if (at < lineCount) parts.push({ fold: lineCount - at, at });
  return parts;
}

/** What a pane's caption says of how it differs from the version it is compared with (`versus`, when named). */
export function diffCaption(d: LineDiff, versus?: string): string {
  const from = versus ? ` from ${versus}` : '';
  const lines = (n: number) => `${n} line${n === 1 ? '' : 's'}`;
  // Too long to match line by line: where it starts to differ, not a count that would overstate it.
  if (d.approximate) return `Differs${from} from line ${d.changed.values().next().value! + 1}`;
  const only = d.missing ? `${d.missing === 1 ? 'a line' : lines(d.missing)} only in ${versus ?? 'the other version'}` : '';
  if (d.changed.size) return `${lines(d.changed.size)} ${d.changed.size === 1 ? 'differs' : 'differ'}${from}${only && `, and ${only}`}`;
  if (only) return only.replace(/^a /, 'A ');
  return versus ? `Same as ${versus}` : 'Same as the other version';
}

/** One line of a fix as it is shown: taken out of the author's code, or put in by the AI. */
export interface FixLine {
  kind: 'removed' | 'added';
  /** 1-based, in the version the line belongs to. */
  line: number;
  text: string;
  /** Unchanged lines come before this one since the line shown before it. */
  gap: boolean;
}

/** Past this many changed lines, the rest is counted rather than listed, until all are asked for. */
export const FIX_LINES_SHOWN = 80;

/**
 * What a fix (#4118) changes, line by line, in reading order: each run of the author's lines it takes out, then what it
 * puts in. One alignment of the two versions (their shared start and end, the rest by longest common subsequence)
 * places both sides, so a line moved within the code shows as taken out and put back, never skipped.
 */
export function fixLines(
  from: string,
  to: string,
  shown = FIX_LINES_SHOWN
): { lines: FixLine[]; more: number; approximate: boolean; added: number; removed: number } {
  let a = from ? from.replace(/\r\n?/g, '\n').split('\n') : [];
  let b = to ? to.replace(/\r\n?/g, '\n').split('\n') : [];
  // No text is no lines, not one empty one: a file made or deleted is all put in, or all taken out, its last line's
  // ending with it.
  if (!a.length && b.at(-1) === '') b = b.slice(0, -1);
  if (!b.length && a.at(-1) === '') a = a.slice(0, -1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  const lines: FixLine[] = [];
  let total = 0;
  // Every line each way, however many are shown (#4549).
  const count = { added: 0, removed: 0 };
  let gap = start > 0;
  const push = (kind: FixLine['kind'], index: number, text: string) => {
    if (total++ < shown) lines.push({ kind, line: index + 1, text, gap });
    count[kind]++;
    gap = false;
  };
  const approximate = n * m > DIFF_LIMIT;
  if (approximate) {
    // Too long to match line by line: everything between the shared start and end is taken out and put back.
    for (let i = start; i < endA; i++) push('removed', i, a[i]);
    for (let j = start; j < endB; j++) push('added', j, b[j]);
  } else {
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i * w + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        gap = true;
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
        push('removed', start + i, a[start + i]);
        i++;
      } else {
        push('added', start + j, b[start + j]);
        j++;
      }
    }
  }
  return { lines, more: Math.max(0, total - shown), approximate, ...count };
}

/** Which lines of `text` (by index) are not in `against`. */
export const changedLines = (text: string, against: string): Set<number> => lineDiff(text, against).changed;

/** The day a saved copy was made, as a heading: Today, Yesterday, or its date (with the year when it isn't this one). */
export function savedCopyDay(savedAt: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).toDateString();
  if (day(savedAt) === day(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day(savedAt) === day(yesterday.getTime())) return 'Yesterday';
  const sameYear = new Date(savedAt).getFullYear() === new Date(now).getFullYear();
  return new Date(savedAt).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' })
  });
}
