/**
 * A small seeded mutator for the import fuzzer (#5558): from a seed file's bytes and a case number, a broken copy of it.
 * The same seed, case and number always give the same bytes, so a failure can be replayed from what it prints.
 *
 * Some mutations work on any bytes (cut short, flipped, repeated, re-encoded); the rest know the seed's format and break
 * what its reader leans on: XML and HTML nesting and entities, JSON nesting, CSV quoting and size limits, and Markdown
 * front matter.
 */

export type SeedFormat = 'xml' | 'html' | 'json' | 'csv' | 'markdown';

/** A seeded random source (mulberry32): small, fast, and the same on every machine. */
export function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(xs: readonly T[]): T => xs[int(xs.length)] };
}

export type Random = ReturnType<typeof random>;

/** A case's own seed, from the run's seed and the case's number, so each case can be replayed alone. */
export const caseSeed = (runSeed: number, n: number) => (Math.imul(runSeed ^ 0x9e3779b9, 0x85ebca6b) + n * 0xc2b2ae35) >>> 0;

type Mutator = (bytes: Buffer, r: Random) => Buffer;

const text = (b: Buffer) => b.toString('utf8');
const utf8 = (s: string) => Buffer.from(s, 'utf8');

/** A place in `s`: anywhere, or just after one of the places `re` matches when it matches any. */
function placeIn(s: string, r: Random, re?: RegExp): number {
  if (re) {
    const at = [...s.matchAll(re)].map((m) => m.index + m[0].length);
    if (at.length) return r.pick(at);
  }
  return r.int(s.length + 1);
}

const insertAt = (s: string, at: number, what: string) => s.slice(0, at) + what + s.slice(at);

/** A span of `s` that `re` matches, taken out, repeated or swapped: what breaks nesting and repeats IDs. */
function matched(s: string, r: Random, re: RegExp): [number, number] | undefined {
  const all = [...s.matchAll(re)];
  if (!all.length) return undefined;
  const m = r.pick(all);
  return [m.index, m.index + m[0].length];
}

const BYTES: Record<string, Mutator> = {
  truncate: (b, r) => b.subarray(0, r.int(b.length)),
  'flip bytes': (b, r) => {
    const out = Buffer.from(b);
    for (let i = 0, n = 1 + r.int(16); i < n && out.length; i++) out[r.int(out.length)] ^= 1 << r.int(8);
    return out;
  },
  'odd bytes': (b, r) => {
    const at = r.int(b.length + 1);
    const odd = Buffer.from(r.pick([[0], [0xff, 0xfe], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xef, 0xbb, 0xbf], [0x1b, 0x5b], [0x0d]]));
    return Buffer.concat([b.subarray(0, at), odd, b.subarray(at)]);
  },
  'cut a span': (b, r) => {
    const from = r.int(b.length + 1);
    return Buffer.concat([b.subarray(0, from), b.subarray(Math.min(b.length, from + 1 + r.int(512)))]);
  },
  'repeat a span': (b, r) => {
    const from = r.int(b.length + 1);
    const span = b.subarray(from, from + 1 + r.int(2048));
    return Buffer.concat([b.subarray(0, from), span, span, b.subarray(from)]);
  },
  latin1: (b) => Buffer.from(text(b), 'latin1'),
  'utf-16le': (b) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text(b), 'utf16le')]),
  'utf-16be': (b) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text(b), 'utf16le').swap16()]),
  'utf-16 without its mark': (b) => Buffer.from(text(b), 'utf16le'),
  'byte order mark': (b, r) => {
    const at = r.next() < 0.5 ? 0 : r.int(b.length + 1);
    return Buffer.concat([b.subarray(0, at), Buffer.from([0xef, 0xbb, 0xbf]), b.subarray(at)]);
  },
  'line endings': (b, r) => utf8(text(b).replace(/\r?\n/g, r.pick(['\r', '\r\n', '\u2028', '\n\n\n']))),
  empty: () => Buffer.alloc(0)
};

/** A text mutation, kept apart from the byte ones so the format's own can reuse the helpers. */
const onText =
  (f: (s: string, r: Random) => string): Mutator =>
  (b, r) =>
    utf8(f(text(b), r));

/** One long run of `unit`, to `bytes` long: an oversized field or a deep nesting. */
const long = (unit: string, bytes: number) => unit.repeat(Math.max(1, Math.floor(bytes / unit.length)));

const MARKUP: Record<string, Mutator> = {
  'drop a closing tag': onText((s, r) => {
    const m = matched(s, r, /<\/[^>]{1,40}>/g);
    return m ? s.slice(0, m[0]) + s.slice(m[1]) : s;
  }),
  'drop an opening tag': onText((s, r) => {
    const m = matched(s, r, /<[a-zA-Z][^>]{0,200}>/g);
    return m ? s.slice(0, m[0]) + s.slice(m[1]) : s;
  }),
  'repeat an element': onText((s, r) => {
    // Repeats IDs, GUIDs, slugs and links, whatever the element names.
    const m = matched(s, r, /<(item|entry|wp:term|wp:category|wp:postmeta|wp:comment|article|figure|li|tr|p)\b[\s\S]*?<\/\1>/g);
    return m ? insertAt(s, m[1], s.slice(m[0], m[1]).repeat(1 + r.int(3))) : s;
  }),
  'swap tag names': onText((s, r) => {
    const m = matched(s, r, /<\/?[a-zA-Z][\w:-]*/g);
    return m
      ? s.slice(0, m[0]) +
          s.slice(m[0], m[1]).replace(/[\w:-]+$/, r.pick(['title', 'script', 'item', 'svg', 'math', 'x:y', 'table'])) +
          s.slice(m[1])
      : s;
  }),
  'nest deeply': onText((s, r) => {
    const tag = r.pick(['div', 'b', 'x', 'ul', 'table', 'svg', 'item']);
    const depth = r.pick([200, 5_000, 50_000]);
    return insertAt(s, placeIn(s, r, />/g), `<${tag}>`.repeat(depth) + 'deep' + `</${tag}>`.repeat(r.next() < 0.5 ? depth : 0));
  }),
  'odd entities': onText((s, r) =>
    insertAt(
      s,
      placeIn(s, r, />/g),
      r.pick(['&#0;', '&#xD800;', '&#x110000;', '&#99999999999;', '&unknown;', '&amp', '&#x;', '&lt;![CDATA[', ']]>', '&#x1F600;'])
    )
  ),
  'entity declarations': onText((s) => {
    const dtd =
      '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;"><!ENTITY e SYSTEM "file:///etc/passwd">]>';
    const at = s.startsWith('<?xml') ? s.indexOf('?>') + 2 : 0;
    const t = insertAt(s, at, dtd);
    // The entities used just inside the first element after the declarations.
    const root = t.indexOf('>', at + dtd.length);
    return root < 0 ? t : insertAt(t, root + 1, '&d;&e;');
  }),
  'oversize a text': onText((s, r) => {
    const m = matched(s, r, />([^<]{3,200})</g);
    return m ? insertAt(s, m[0] + 1, long(s.slice(m[0] + 1, m[1] - 1), r.pick([100_000, 3_000_000]))) : s;
  }),
  'oversize an attribute': onText((s, r) =>
    insertAt(
      s,
      placeIn(s, r, /<[a-zA-Z][\w:-]*/g),
      ` ${r.pick(['href', 'src', 'srcset', 'style', 'class', 'data-x'])}="${long('a,b 2x ', r.pick([50_000, 2_000_000]))}"`
    )
  ),
  'many attributes': onText((s, r) =>
    insertAt(s, placeIn(s, r, /<[a-zA-Z][\w:-]*/g), Array.from({ length: 20_000 }, (_, i) => ` a${i}="${i}"`).join(''))
  ),
  'hostile addresses': onText((s, r) =>
    s.replace(
      /(href|src|url)="[^"]*"/i,
      `$1="${r.pick(['javascript:alert(1)', 'file:///etc/passwd', 'http://127.0.0.1:22/', 'data:text/html,<script>x</script>', '//%00', 'https://a.example/' + 'x'.repeat(10_000), '\u0000', '../../../../etc/passwd'])}"`
    )
  ),
  'odd text': onText((s, r) => insertAt(s, placeIn(s, r, />/g), r.pick(ODD_TEXT)))
};

/** Short strings that have broken text handling elsewhere: bidi controls, combining marks, surrogates, NULs. */
const ODD_TEXT = [
  '\u202e\u2066reversed\u2069',
  'Z\u0351\u0352\u0353\u0354\u0355\u0356'.repeat(50),
  '\ud800',
  '\u0000\u0001\u0008\u000b\u000c',
  '\ufeff',
  '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}'.repeat(20),
  '<script>alert(1)</script>',
  '{{ x }} {% y %} ${z} @{w} <% v %>',
  '<!-- -- --!> -->',
  '__proto__ constructor prototype'
];

const JSON_MUTATORS: Record<string, Mutator> = {
  'drop a bracket': onText((s, r) => {
    const m = matched(s, r, /[\]}]/g);
    return m ? s.slice(0, m[0]) + s.slice(m[1]) : s;
  }),
  'nest deeply': onText((s, r) => {
    const depth = r.pick([1_000, 100_000]);
    return insertAt(s, placeIn(s, r, /:\s*/g), '['.repeat(depth) + ']'.repeat(r.next() < 0.5 ? depth : 0));
  }),
  'repeat keys': onText((s, r) => {
    const m = matched(s, r, /"[^"\\]{1,40}"\s*:\s*("[^"\\]*"|-?\d[\d.eE+-]*|true|false|null)/g);
    return m ? insertAt(s, m[1], `,${s.slice(m[0], m[1])}`.repeat(1 + r.int(3))) : s;
  }),
  'odd values': onText((s, r) =>
    s.replace(
      /:\s*("[^"\\]*"|-?\d[\d.eE+-]*|true|false|null)/,
      `: ${r.pick(['1e400', '-0', '123456789012345678901234567890', '"\\ud800"', '"\\u0000"', '{}', '[]', 'null', '{"__proto__":{"x":1}}', JSON.stringify(long('x', 2_000_000))])}`
    )
  ),
  'odd keys': onText((s, r) =>
    s.replace(
      /"[^"\\]{1,40}"\s*:/,
      `${JSON.stringify(r.pick(['__proto__', 'constructor', '', ' ', 'a'.repeat(5_000), '\u0000', 'toString']))}:`
    )
  ),
  'many records': onText((s) => {
    try {
      const v = JSON.parse(s);
      return Array.isArray(v) && v.length ? JSON.stringify(Array.from({ length: 1_200 }, (_, i) => v[i % v.length])) : s;
    } catch {
      return s;
    }
  }),
  'not a list': onText((s, r) => r.pick(['{"rows": ' + s + '}', '"' + s.slice(0, 50) + '"', '42', 'null', '[' + s + ']']))
};

const CSV_MUTATORS: Record<string, Mutator> = {
  'unbalanced quote': onText((s, r) => insertAt(s, placeIn(s, r, /,/g), '"')),
  'oversize a cell': onText((s, r) => insertAt(s, placeIn(s, r, /,/g), long('x', r.pick([100_000, 3_000_000])))),
  'many columns': onText((s) => s.replace(/^[^\r\n]*/, (h) => h + ','.repeat(300) + 'last')),
  'many rows': onText((s) => {
    const [head, ...rows] = s.split(/\r?\n/);
    const body = rows.filter(Boolean);
    return [head, ...Array.from({ length: 1_200 }, (_, i) => body[i % Math.max(1, body.length)] ?? 'x')].join('\n');
  }),
  'odd header': onText((s, r) =>
    s.replace(/^[^\r\n,]*/, r.pick(['', '__proto__', 'constructor', '"a\nb"', '\ufefftitle', '=cmd|calc', 'title,title']))
  ),
  'formula cells': onText((s, r) => insertAt(s, placeIn(s, r, /,/g), r.pick(['=HYPERLINK("http://x")', "'=1+1", '+1', '-1', '@SUM(A1)']))),
  'odd delimiters': onText((s, r) => s.replace(/,/g, r.pick([';', '\t', '|', ',,'])))
};

const MARKDOWN_MUTATORS: Record<string, Mutator> = {
  'break the fence': onText((s, r) => s.replace(/^---\s*$/m, r.pick(['', '--', '----', '+++', '---\n---']))),
  'alias bomb': onText((s) =>
    s.replace(
      /^---\s*$/m,
      '---\na: &a ["x","x","x","x","x","x","x","x","x","x"]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]\ne: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d,*d]\nf: [*e,*e,*e,*e,*e,*e,*e,*e,*e,*e]'
    )
  ),
  'odd front matter': onText((s, r) =>
    s.replace(
      /^---\s*$/m,
      `---\n${r.pick(['date: not a date', 'date: 99999-99-99', 'title: [1, 2]', 'title: {a: b}', 'tags: !!js/function "x"', 'slug: ../../../etc', 'draft: maybe', 'title:\n\t- tab', 'title: ' + long('x', 200_000), '__proto__: {x: 1}', 'date: 2026-02-30', 'title: "unterminated'])}`
    )
  ),
  'repeat keys': onText((s) => s.replace(/^(title:.*)$/m, '$1\n$1\ntitle: again')),
  'nest deeply': onText((s, r) =>
    insertAt(
      s,
      placeIn(s, r, /\n/g),
      r.pick([
        '> '.repeat(5_000) + 'quote\n',
        '- '.repeat(5_000) + 'list\n',
        '['.repeat(10_000) + '\n',
        '*'.repeat(50_000) + '\n',
        '`'.repeat(10_000) + '\n'
      ])
    )
  ),
  'odd links': onText((s, r) =>
    insertAt(
      s,
      placeIn(s, r, /\n/g),
      r.pick([
        '[x](javascript:alert(1))\n',
        '![x](../../../../etc/passwd)\n',
        '![x](file:///etc/passwd)\n',
        '<img src=x onerror=alert(1)>\n',
        '[x]: <' + 'a'.repeat(10_000) + '>\n'
      ])
    )
  )
};

const BY_FORMAT: Record<SeedFormat, Record<string, Mutator>> = {
  xml: MARKUP,
  html: MARKUP,
  json: JSON_MUTATORS,
  csv: CSV_MUTATORS,
  markdown: { ...MARKDOWN_MUTATORS, ...MARKUP }
};

/** The mutations for seeds of `format`, by name: the format's own, then the ones for any bytes. */
export function mutators(format: SeedFormat): Record<string, Mutator> {
  return { ...BY_FORMAT[format], ...BYTES };
}

/** Case `n` of a run: its seed, the mutations it makes (one to three, the later ones on the earlier ones' output), and the bytes. */
export function mutate(bytes: Buffer, format: SeedFormat, runSeed: number, n: number): { seed: number; names: string[]; bytes: Buffer } {
  const seed = caseSeed(runSeed, n);
  const r = random(seed);
  const all = mutators(format);
  const names: string[] = [];
  let out = bytes;
  for (let i = 0, k = 1 + r.int(3); i < k; i++) {
    const name = r.pick(Object.keys(all));
    names.push(name);
    out = all[name](out, r);
  }
  return { seed, names, bytes: out };
}
