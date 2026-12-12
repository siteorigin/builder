/**
 * The import fuzzer's mutator (#5558): changes a seed file the ways a file from elsewhere comes damaged or hostile, the
 * same way every time for the same seed. It cuts a file short, flips bytes, re-encodes it (Latin-1, UTF-16, a stray
 * BOM), breaks its nesting, repeats its IDs, oversizes a field and nests deeply; a ZIP file it rebuilds with a damaged
 * central directory, hostile or case-colliding names, a link, a high-ratio member or a size that lies.
 *
 * Nothing here reads the clock or Math.random: a mutant is a function of its bytes, its format and its seed, so a
 * failure's seed replays it exactly.
 */
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';

/** A seeded source of numbers (mulberry32): the same seed gives the same run. */
export interface Random {
  /** A number in [0, 1). */
  next(): number;
  /** An integer in [0, n). */
  int(n: number): number;
  pick<T>(xs: readonly T[]): T;
}

export function seededRandom(seed: number): Random {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: (xs) => xs[int(xs.length)]! };
}

/** The seed of one case: the run's seed and what names the case, hashed, so adding a case never moves another's. */
export function caseSeed(run: number, ...parts: Array<string | number>): number {
  return createHash('sha256')
    .update([run, ...parts].join('\u0000'))
    .digest()
    .readUInt32LE(0);
}

/** What a file is written in, which decides the ways it can be broken. */
export type MutantFormat = 'xml' | 'html' | 'json' | 'csv' | 'markdown' | 'sql' | 'binary';

export type Mutation =
  'truncate' | 'flip' | 'splice' | 'latin1' | 'utf16le' | 'utf16be' | 'bom' | 'unbalance' | 'repeat' | 'oversize' | 'nest';

const TEXT: Mutation[] = ['truncate', 'flip', 'splice', 'latin1', 'utf16le', 'utf16be', 'bom', 'unbalance', 'repeat', 'oversize', 'nest'];

/** The mutations that mean something for each format. */
export const MUTATIONS: Readonly<Record<MutantFormat, readonly Mutation[]>> = {
  xml: TEXT,
  html: TEXT,
  json: TEXT,
  csv: TEXT.filter((m) => m !== 'nest'),
  markdown: TEXT,
  sql: TEXT,
  binary: ['truncate', 'flip', 'splice']
};

/** The longest run an oversized field adds, and the deepest a nest goes: enough to cross a reader's limits, bounded. */
export const MAX_OVERSIZE = 1024 * 1024;
export const MAX_NEST = 5000;

export interface Mutant {
  mutation: Mutation;
  bytes: Buffer;
}

/** A position in `n` things, where `n` may be 0. */
const at = (rng: Random, n: number) => (n > 0 ? rng.int(n + 1) : 0);

const insert = (text: string, i: number, add: string) => text.slice(0, i) + add + text.slice(i);

/** Every index at which `re` matches `text`. */
function matches(text: string, re: RegExp): Array<{ index: number; text: string }> {
  const out: Array<{ index: number; text: string }> = [];
  for (const m of text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)))
    out.push({ index: m.index, text: m[0] });
  return out;
}

/** `text` with a random line range (up to `most` lines) written twice: a record, row or statement repeated, its ID with it. */
function repeatLines(text: string, rng: Random, most = 20): string {
  const lines = text.split('\n');
  const start = rng.int(lines.length);
  const end = Math.min(lines.length, start + 1 + rng.int(most));
  return [...lines.slice(0, end), ...lines.slice(start, end), ...lines.slice(end)].join('\n');
}

function unbalance(text: string, format: MutantFormat, rng: Random): string {
  switch (format) {
    case 'xml':
    case 'html': {
      const closes = matches(text, /<\/[A-Za-z][\w:.-]*\s*>/);
      // A closing tag taken out, or a stray one put in.
      if (closes.length && rng.next() < 0.6) {
        const c = rng.pick(closes);
        return text.slice(0, c.index) + text.slice(c.index + c.text.length);
      }
      return insert(text, at(rng, text.length), rng.pick(['</item>', '</channel>', '</div>', '<item>', '<![CDATA[', ']]>', '<!--']));
    }
    case 'json': {
      const brackets = matches(text, /[{}[\]]/);
      if (brackets.length && rng.next() < 0.6) {
        const b = rng.pick(brackets);
        return text.slice(0, b.index) + text.slice(b.index + 1);
      }
      return insert(text, at(rng, text.length), rng.pick(['{', '[', '}', ']', '"', ',']));
    }
    case 'csv':
      // A quote that never closes, at the start of a field.
      return insert(text, rng.pick([0, ...matches(text, /[,\n]/).map((m) => m.index + 1)]), '"');
    case 'markdown': {
      const fences = matches(text, /^(?:---|\+\+\+)[ \t]*$/m);
      // Front matter never closed, or a fence where none was.
      if (fences.length > 1 && rng.next() < 0.6) {
        const f = fences[1]!;
        return text.slice(0, f.index) + text.slice(f.index + f.text.length);
      }
      return insert(
        text,
        rng.pick([0, ...matches(text, /\n/).map((m) => m.index + 1)]),
        rng.pick(['---\n', '+++\n', '```\n', '{"title": "x",\n'])
      );
    }
    case 'sql': {
      const marks = matches(text, /[()']/);
      if (marks.length && rng.next() < 0.6) {
        const m = rng.pick(marks);
        return text.slice(0, m.index) + text.slice(m.index + 1);
      }
      return insert(text, at(rng, text.length), rng.pick(["'", '(', ')', '/*', ';']));
    }
    case 'binary':
      return text;
  }
}

function repeat(text: string, format: MutantFormat, rng: Random): string {
  if (format === 'xml' || format === 'html') {
    // A whole post written twice, its ID with it.
    const items = matches(text, /<(item|entry|article|li|section)\b[^>]*>[\s\S]*?<\/\1>/);
    if (items.length) {
      const it = rng.pick(items);
      return insert(text, it.index + it.text.length, it.text);
    }
  }
  if (format === 'json') {
    try {
      const value: unknown = JSON.parse(text);
      const list = Array.isArray(value) ? value : findList(value);
      if (list?.length) {
        list.splice(rng.int(list.length + 1), 0, structuredClone(rng.pick(list)));
        return JSON.stringify(value, null, 2);
      }
    } catch {
      // Not JSON to begin with: repeat its lines.
    }
  }
  return repeatLines(text, rng);
}

/** The first list in a JSON value, by a walk in key order. */
function findList(v: unknown, depth = 0): unknown[] | undefined {
  if (depth > 8 || !v || typeof v !== 'object') return undefined;
  for (const x of Object.values(v)) {
    if (Array.isArray(x)) return x;
    const found = findList(x, depth + 1);
    if (found) return found;
  }
  return undefined;
}

function oversize(text: string, format: MutantFormat, rng: Random): string {
  const run = rng.pick(['a', 'é', '😀', ' ', '&amp;', '<b>', '\\', '"', ',', '\n']).repeat(1 + rng.int(MAX_OVERSIZE / 8));
  const spots =
    format === 'xml' || format === 'html'
      ? matches(text, />/).map((m) => m.index + 1)
      : format === 'json' || format === 'sql'
        ? matches(text, /["']/).map((m) => m.index + 1)
        : format === 'csv'
          ? matches(text, /,/).map((m) => m.index + 1)
          : [];
  return insert(text, spots.length ? rng.pick(spots) : at(rng, text.length), run.slice(0, MAX_OVERSIZE));
}

function nest(text: string, format: MutantFormat, rng: Random): string {
  const depth = 50 + rng.int(MAX_NEST - 50);
  switch (format) {
    case 'xml':
    case 'html': {
      const tag = rng.pick(format === 'xml' ? ['x', 'item', 'wp:postmeta'] : ['div', 'ul', 'blockquote', 'span', 'table']);
      const spots = matches(text, />/).map((m) => m.index + 1);
      return insert(text, spots.length ? rng.pick(spots) : 0, `<${tag}>`.repeat(depth) + 'deep' + `</${tag.split(' ')[0]}>`.repeat(depth));
    }
    case 'json':
      try {
        let value: unknown = JSON.parse(text);
        const wrap = (v: unknown) => {
          for (let i = 0; i < depth; i++) v = rng.next() < 0.5 ? [v] : { v };
          return v;
        };
        if (Array.isArray(value) && value.length) value[rng.int(value.length)] = wrap(value[rng.int(value.length)]);
        else value = wrap(value);
        return JSON.stringify(value);
      } catch {
        return '['.repeat(depth) + text + ']'.repeat(depth);
      }
    case 'markdown': {
      const deep = Array.from({ length: Math.min(depth, 500) }, (_, i) => `${'  '.repeat(i)}- level ${i}`).join('\n');
      return `${text}\n\n${rng.next() < 0.5 ? deep : '>'.repeat(depth)} quoted\n`;
    }
    case 'sql':
      return insert(text, at(rng, text.length), '('.repeat(depth) + ')'.repeat(depth));
    case 'csv':
    case 'binary':
      return text;
  }
}

/** UTF-16 in big-endian order, which Node doesn't write itself. */
const utf16be = (text: string) => Buffer.from(text, 'utf16le').swap16();

/**
 * `seed` changed one way: `mutation` if given, else one picked by `rng` from those its format takes. `seed` is never
 * changed in place.
 */
export function mutate(seed: Buffer, format: MutantFormat, rng: Random, mutation: Mutation = rng.pick(MUTATIONS[format])): Mutant {
  const bytes = Buffer.from(seed);
  const text = () => bytes.toString('utf8');
  const out = (b: Buffer): Mutant => ({ mutation, bytes: b });
  switch (mutation) {
    case 'truncate':
      return out(bytes.subarray(0, bytes.length ? rng.int(bytes.length) : 0));
    case 'flip': {
      for (let n = 1 + rng.int(8); n > 0 && bytes.length; n--) bytes[rng.int(bytes.length)]! ^= 1 << rng.int(8);
      return out(bytes);
    }
    case 'splice': {
      // A run of bytes that belongs nowhere: noise, NULs, or a copy of the file's own bytes from elsewhere.
      const n = 1 + rng.int(256);
      const kind = rng.int(3);
      const from = rng.int(Math.max(1, bytes.length));
      const add =
        kind === 0
          ? Buffer.from(Array.from({ length: n }, () => rng.int(256)))
          : kind === 1
            ? Buffer.alloc(n)
            : bytes.subarray(from, from + n);
      const i = at(rng, bytes.length);
      return out(Buffer.concat([bytes.subarray(0, i), add, bytes.subarray(i)]));
    }
    case 'latin1':
      return out(Buffer.from(text(), 'latin1'));
    case 'utf16le':
      return out(Buffer.concat([rng.next() < 0.7 ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text(), 'utf16le')]));
    case 'utf16be':
      return out(Buffer.concat([rng.next() < 0.7 ? Buffer.from([0xfe, 0xff]) : Buffer.alloc(0), utf16be(text())]));
    case 'bom': {
      // A BOM where none belongs: a second at the start, or one partway, at a line's start.
      const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
      const lines = matches(bytes.toString('latin1'), /\n/).map((m) => m.index + 1);
      const i = rng.next() < 0.5 || !lines.length ? 0 : rng.pick(lines);
      return out(Buffer.concat([bytes.subarray(0, i), BOM, i === 0 && rng.next() < 0.5 ? BOM : Buffer.alloc(0), bytes.subarray(i)]));
    }
    case 'unbalance':
      return out(Buffer.from(unbalance(text(), format, rng)));
    case 'repeat':
      return out(Buffer.from(repeat(text(), format, rng)));
    case 'oversize':
      return out(Buffer.from(oversize(text(), format, rng)));
    case 'nest':
      return out(Buffer.from(nest(text(), format, rng)));
  }
}

/** One member of a ZIP file the mutator writes: a file unless `mode` says otherwise (a link: `0o120777`). */
export interface ZipFileEntry {
  name: string;
  data: Buffer;
  mode?: number;
}

export type ZipMutation = 'directory' | 'names' | 'collide' | 'link' | 'ratio' | 'size';

export const ZIP_MUTATIONS: readonly ZipMutation[] = ['directory', 'names', 'collide', 'link', 'ratio', 'size'];

/** Names no archive should be able to write outside its folder with, nor trip a reader on. */
export const HOSTILE_NAMES: readonly string[] = [
  '../escaped.html',
  '../../../../tmp/escaped.html',
  '/absolute/escaped.html',
  'C:\\escaped.html',
  'C:/escaped.html',
  'folder\\..\\..\\escaped.html',
  'a/./b/../../../escaped.html',
  '\\\\server\\share\\escaped.html',
  'con.html',
  'aux',
  'nul.txt',
  'name\u0000hidden.html',
  'trailing-dot.',
  'trailing-space ',
  '',
  '/',
  './',
  '..',
  'a//b.html',
  `${'deep/'.repeat(200)}page.html`,
  `${'x'.repeat(1000)}.html`,
  'caf\u00e9.html',
  'cafe\u0301.html',
  '\u202eftp.html',
  'new\nline.html',
  'emoji-😀.html',
  'wp-content/uploads/../../../escaped.php'
];

/**
 * A ZIP file of `entries` in their order, written plainly (so duplicate names, odd modes and any name at all can be
 * written, as `zipEntries` refuses to), deflated unless that saves nothing.
 */
export function writeZip(entries: readonly ZipFileEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const deflated = deflateRawSync(e.data);
    const store = deflated.length >= e.data.length;
    const body = store ? e.data : deflated;
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x0314, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(store ? 0 : 8, 10);
    header.writeUInt16LE(0x21, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(e.data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38);
    header.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(header, name);
    offset += local.length + name.length + body.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

/** Where each central directory record of a ZIP file `writeZip` wrote starts. */
function directoryRecords(zip: Buffer): number[] {
  const end = zip.length - 22;
  const out: number[] = [];
  for (let i = zip.readUInt32LE(end + 16), n = zip.readUInt16LE(end + 10); n > 0 && i + 46 <= end; n--) {
    out.push(i);
    i += 46 + zip.readUInt16LE(i + 28) + zip.readUInt16LE(i + 30) + zip.readUInt16LE(i + 32);
  }
  return out;
}

/**
 * The ZIP file of `entries`, changed one way: its central directory damaged (its count, its place, a record's
 * signature, a member's offset, or the directory cut off); a member renamed to a hostile name; a member's name given
 * twice in different case, or the very same; a member made a link; a member of zeros that inflates far beyond its
 * size; or a member whose size, as the directory gives it, lies.
 */
export function mutateZip(
  entries: readonly ZipFileEntry[],
  rng: Random,
  mutation: ZipMutation = rng.pick(ZIP_MUTATIONS)
): Mutant & { zipMutation: ZipMutation } {
  const list = entries.map((e) => ({ ...e }));
  const pickIndex = () => rng.int(Math.max(1, list.length));
  const done = (zip: Buffer) => ({ mutation: 'splice' as const, zipMutation: mutation, bytes: zip });
  switch (mutation) {
    case 'names': {
      const i = pickIndex();
      const name = rng.pick(HOSTILE_NAMES);
      if (list[i]) list[i] = { ...list[i]!, name: rng.next() < 0.5 ? name : `${list[i]!.name.replace(/[^/]*$/, '')}${name}` };
      else list.push({ name, data: Buffer.from('<h1>x</h1>') });
      return done(writeZip(list));
    }
    case 'collide': {
      const e = list[pickIndex()] ?? { name: 'index.html', data: Buffer.from('<h1>x</h1>') };
      const flipCase = e.name.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
      const name = rng.pick([flipCase, e.name, e.name.normalize('NFD'), `${e.name}/`, e.name.replace(/\//g, '\\')]);
      list.splice(rng.int(list.length + 1), 0, { name, data: Buffer.from(`collides with ${e.name}`) });
      return done(writeZip(list));
    }
    case 'link': {
      const target = rng.pick(['/etc/passwd', '../../../../etc/hosts', '..', '/', 'index.html', '../outside', 'C:\\Windows\\win.ini']);
      const i = pickIndex();
      if (list[i] && rng.next() < 0.6) list[i] = { name: list[i]!.name, data: Buffer.from(target), mode: 0o120777 };
      else
        list.splice(rng.int(list.length + 1), 0, {
          name: rng.pick(['link.html', 'uploads', 'wp-content/uploads/link.jpg']),
          data: Buffer.from(target),
          mode: 0o120777
        });
      return done(writeZip(list));
    }
    case 'ratio': {
      // Up to 32 MB of zeros, beside a member already there (in its folder, so a website's ZIP file still has one top):
      // a ratio of about a thousand to one, bounded so the fuzzer itself stays small.
      const size = (1 + rng.int(32)) * 1024 * 1024;
      const e = list[pickIndex()];
      const folder = e ? e.name.replace(/[^/]*$/, '') : '';
      list.splice(rng.int(list.length + 1), 0, { name: `${folder}big-${rng.int(1000)}.html`, data: Buffer.alloc(size) });
      return done(writeZip(list));
    }
    case 'size': {
      const zip = writeZip(list);
      const records = directoryRecords(zip);
      if (!records.length) return done(zip);
      const r = rng.pick(records);
      // The size it inflates to, or the size it takes, as the directory says it: zero, one more, or far more. Never the
      // size it was.
      const field = rng.pick([20, 24]);
      const was = zip.readUInt32LE(r + field);
      const size = rng.pick([0, (was + 1) >>> 0, 0xfffffffe, 0xffffffff]);
      zip.writeUInt32LE(size === was ? (was + 1) >>> 0 : size, r + field);
      return done(zip);
    }
    case 'directory': {
      const zip = writeZip(list);
      const end = zip.length - 22;
      const start = zip.readUInt32LE(end + 16);
      const records = directoryRecords(zip);
      // Each way changes at least one byte of the file.
      switch (records.length ? rng.int(5) : rng.int(2)) {
        case 0:
          zip.writeUInt16LE((zip.readUInt16LE(end + 10) + 1 + rng.int(0xfffe)) & 0xffff, end + 10);
          break;
        case 1:
          zip.writeUInt32LE((start + 1 + rng.int(1000)) >>> 0, end + 16);
          break;
        case 2:
          zip.writeUInt32LE(0xdeadbeef, rng.pick(records));
          break;
        case 3: {
          const at = rng.pick(records) + 42;
          const was = zip.readUInt32LE(at);
          const offset = rng.pick([0xffffffff, zip.length, rng.int(zip.length)]);
          zip.writeUInt32LE(offset === was ? 0xffffffff : offset, at);
          break;
        }
        default:
          // The directory cut off partway, its end record kept: as a download that lost its middle.
          return done(Buffer.concat([zip.subarray(0, start + rng.int(end - start)), zip.subarray(end)]));
      }
      return done(zip);
    }
  }
}
