/**
 * Properties of the posts import's pure readers (#5558), checked by fast-check at a fixed seed: whatever they are
 * given, each ends with what it read or its own refusal, never one of JavaScript's own errors; and what a writer would
 * write, each reads back exactly. The readers: WordPress's XML, a database dump, a Markdown file's frontmatter, a web
 * page's bytes, and a picture's `srcset`.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeXmlText, parseXml, XmlError, type XmlElement, type XmlNode } from '../../src/main/posts-import/xml';
import { DumpError, readDump, type DumpRow } from '../../src/main/posts-import/sql-dump';
import { readFrontmatter } from '../../src/main/posts-import/markdown';
import { decodePage } from '../../src/main/posts-import/static-site';
import { srcsetCandidates } from '../../src/main/posts-import/web-page';
import { anyText, check, checkAsync, wellFormed } from './helpers/properties';

/** `fn` either returns or throws an `Own` error; anything else it throws fails the property. */
function onlyOwn<T>(fn: () => T, own: new (...a: never[]) => Error): T | undefined {
  try {
    return fn();
  } catch (e) {
    if (e instanceof own) return undefined;
    throw e;
  }
}

// ---------------------------------------------------------------------------
// XML
// ---------------------------------------------------------------------------

/** XML's characters that are not allowed in a document, which a writer leaves out. */
const xmlChars = wellFormed({ maxLength: 30 }).map((s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, ''));
const xmlName = fc.stringMatching(/^[A-Za-z_][\w.-]{0,8}(?::[A-Za-z_][\w.-]{0,6})?$/);

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

/** A tree of elements with text, as a writer would make one: never two runs of text side by side, never an empty one. */
const xmlTree: fc.Arbitrary<XmlElement> = fc.letrec<{ el: XmlElement }>((tie) => ({
  el: fc.record({
    name: xmlName,
    attrs: fc.dictionary(xmlName, xmlChars, { maxKeys: 3 }),
    children: fc
      .array(fc.oneof({ depthSize: 'small', withCrossShrink: true }, xmlChars.filter(Boolean), tie('el') as fc.Arbitrary<XmlNode>), {
        maxLength: 4
      })
      .map((kids) => kids.filter((k, i) => !(typeof k === 'string' && typeof kids[i - 1] === 'string')))
  })
})).el;

const writeXml = (el: XmlElement): string =>
  `<${el.name}${Object.entries(el.attrs)
    .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
    .join('')}>${el.children.map((c) => (typeof c === 'string' ? escapeText(c) : writeXml(c))).join('')}</${el.name}>`;

describe('the XML reader', () => {
  it('reads anything as a document or refuses it with an XmlError', () => {
    check(
      fc.property(
        anyText([
          '<',
          '>',
          '</',
          '/>',
          '<!--',
          '-->',
          '<![CDATA[',
          ']]>',
          '<!DOCTYPE x>',
          '<?xml?>',
          '&amp;',
          '&#x',
          ';',
          '="',
          "'",
          'a',
          'item'
        ]),
        (text) => {
          onlyOwn(() => parseXml(text), XmlError);
        }
      ),
      200
    );
  });

  it('reads back the elements, attributes and text a writer escapes', () => {
    check(
      fc.property(xmlTree, (tree) => {
        expect(parseXml(writeXml(tree))).toEqual(tree);
      })
    );
  });

  it('decodes every character a reference names, and keeps an entity no document declared as written', () => {
    check(
      fc.property(wellFormed({ maxLength: 20 }), xmlName, (s, entity) => {
        // Each by its number in hexadecimal or in decimal, in turn.
        const refs = [...s].map((c, i) => (i % 2 ? `&#${c.codePointAt(0)!};` : `&#x${c.codePointAt(0)!.toString(16)};`)).join('');
        expect(decodeXmlText(refs)).toBe(s.replace(/\u0000/g, '�'));
        if (!['lt', 'gt', 'amp', 'quot', 'apos'].includes(entity) && /^[A-Za-z][A-Za-z0-9]*$/.test(entity))
          expect(decodeXmlText(`&${entity};`)).toBe(`&${entity};`);
      })
    );
  });

  it('takes elements nested as deep as its limit, and refuses one level deeper', () => {
    check(
      fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 40 }), (depth, maxDepth) => {
        const text = '<a>'.repeat(depth) + '</a>'.repeat(depth);
        const limits = { maxChars: 10_000, maxDepth, maxNodes: 10_000 };
        if (depth <= maxDepth) expect(() => parseXml(text, limits)).not.toThrow();
        else expect(() => parseXml(text, limits)).toThrow(XmlError);
      })
    );
  });
});

// ---------------------------------------------------------------------------
// Database dumps
// ---------------------------------------------------------------------------

/** mysqldump's escaping of a string's bytes. */
const escapeSql = (s: string) =>
  s.replace(
    /[\\'"\u0000\n\r\u001a]/g,
    (c) => ({ '\\': '\\\\', "'": "\\'", '"': '\\"', '\u0000': '\\0', '\n': '\\n', '\r': '\\r', '\u001a': '\\Z' })[c]!
  );

type Row = { id: number; title: string; content: string | null };

const dumpOf = (rows: Row[]) =>
  Buffer.from(
    [
      'CREATE TABLE `wp_posts` (\n  `ID` bigint(20) unsigned NOT NULL,\n  `post_title` text NOT NULL,\n  `post_content` longtext\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
      rows.length
        ? `INSERT INTO \`wp_posts\` VALUES ${rows.map((r) => `(${r.id},'${escapeSql(r.title)}',${r.content === null ? 'NULL' : `'${escapeSql(r.content)}'`})`).join(',')};`
        : '',
      ''
    ].join('\n')
  );

/** `bytes` cut into pieces at `cuts`, as a stream reads a file. */
async function* pieces(bytes: Buffer, cuts: number[]): AsyncIterable<Uint8Array> {
  let from = 0;
  for (const c of [...new Set(cuts.map((c) => c % (bytes.length + 1)))].sort((a, b) => a - b)) {
    yield bytes.subarray(from, c);
    from = c;
  }
  yield bytes.subarray(from);
}

const TABLES = { posts: ['ID', 'post_title', 'post_content'] };

async function rowsOf(bytes: Buffer, cuts: number[]): Promise<DumpRow[]> {
  const rows: DumpRow[] = [];
  await readDump(pieces(bytes, cuts), { tables: TABLES, prefix: 'wp_', onRow: (r) => rows.push({ ...r, values: { ...r.values } }) });
  return rows;
}

describe('the database dump reader', () => {
  it('reads back every row mysqldump writes, however the file is cut into pieces as it is read', async () => {
    const row = fc.record({
      id: fc.nat(),
      title: wellFormed({ maxLength: 40 }),
      content: fc.option(wellFormed({ maxLength: 80 }), { nil: null })
    });
    await checkAsync(
      fc.asyncProperty(fc.array(row, { maxLength: 6 }), fc.array(fc.nat(), { maxLength: 8 }), async (rows, cuts) => {
        const bytes = dumpOf(rows);
        const want = rows.map((r) => ({ table: 'posts', values: { ID: String(r.id), post_title: r.title, post_content: r.content } }));
        expect(await rowsOf(bytes, [])).toEqual(want);
        expect(await rowsOf(bytes, cuts)).toEqual(want);
      })
    );
  });

  it('reads any bytes as a dump or refuses them with a DumpError', async () => {
    const sql = fc
      .array(
        fc.oneof(
          fc.constantFrom(
            'INSERT INTO `wp_posts` VALUES (',
            "'",
            '\\',
            ',',
            ')',
            ';',
            '/*',
            '*/',
            '-- ',
            '\n',
            '`',
            'NULL',
            '0x1F',
            '_utf8mb4',
            'CREATE TABLE `wp_posts` ('
          ),
          fc.string({ maxLength: 6 })
        ),
        { maxLength: 40 }
      )
      .map((p) => Buffer.from(p.join('')));
    await checkAsync(
      fc.asyncProperty(
        fc.oneof(
          sql,
          fc.uint8Array({ maxLength: 300 }).map((b) => Buffer.from(b))
        ),
        fc.array(fc.nat(), { maxLength: 4 }),
        async (bytes, cuts) => {
          try {
            await rowsOf(bytes, cuts);
          } catch (e) {
            if (!(e instanceof DumpError)) throw e;
          }
        }
      ),
      100
    );
  });
});

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

/** A setting's name no reader gives a meaning of its own (draft, date, tags and the like). */
const word = fc.stringMatching(/^x[a-z0-9]{1,10}$/);
const plainValue = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,20}[A-Za-z0-9]$/);

describe('a Markdown file’s frontmatter', () => {
  it('reads any text without throwing', () => {
    check(
      fc.property(
        anyText([
          '---\n',
          '+++\n',
          '---json\n',
          '---js\n',
          '{',
          '}',
          '"title":',
          'title: ',
          '- ',
          '\n',
          '  ',
          ':',
          '"',
          "'",
          '[',
          ']',
          '#',
          '...\n',
          '\r\n',
          '﻿'
        ]),
        (text) => {
          readFrontmatter(text);
        }
      ),
      200
    );
  });

  it('reads the same with a byte order mark and Windows line ends', () => {
    const text = anyText(['---\n', '+++\n', 'title: x\n', 'draft: true\n', 'tags: [a, b]\n', '{"title": "x"}\n', '\n', 'body\n']).filter(
      (t) => !t.includes('\r') && !t.startsWith('\ufeff')
    );
    check(
      fc.property(text, (t) => {
        expect(readFrontmatter(`\ufeff${t.replace(/\n/g, '\r\n')}`)).toEqual(readFrontmatter(t));
      })
    );
  });

  it('reads back plain settings written as YAML, TOML or JSON, and the body after them', () => {
    check(
      fc.property(
        fc.uniqueArray(fc.tuple(word, plainValue), { selector: ([k]) => k, minLength: 1, maxLength: 5 }),
        plainValue,
        fc.constantFrom('yaml', 'toml', 'json'),
        (settings, body, format) => {
          const fm =
            format === 'yaml'
              ? `---\n${settings.map(([k, v]) => `${k}: "${v}"`).join('\n')}\n---\n`
              : format === 'toml'
                ? `+++\n${settings.map(([k, v]) => `${k} = "${v}"`).join('\n')}\n+++\n`
                : `${JSON.stringify(Object.fromEntries(settings), null, 2)}\n`;
          const read = readFrontmatter(`${fm}${body}\n`);
          expect(read.problems).toEqual([]);
          for (const [k, v] of settings) expect(read.data[k], k).toBe(v);
          expect(read.body.trim()).toBe(body);
        }
      )
    );
  });

  it('leaves draft and published unread when the frontmatter is never closed', () => {
    check(
      fc.property(fc.array(fc.tuple(word, plainValue), { maxLength: 4 }), fc.constantFrom('---', '+++'), (settings, fence) => {
        const read = readFrontmatter(`${fence}\n${settings.map(([k, v]) => `${k}: ${v}`).join('\n')}\n`);
        expect(read.unreadable).toEqual(expect.arrayContaining(['draft', 'published']));
      })
    );
  });
});

// ---------------------------------------------------------------------------
// A web page's bytes
// ---------------------------------------------------------------------------

/** A page's text that names no character set of its own, which would be read in place of UTF-8. */
const pageText = wellFormed({ maxLength: 200 }).filter((s) => !s.startsWith('\ufeff') && !/charset/i.test(s));

describe('a web page’s bytes', () => {
  it('reads any bytes as text', () => {
    check(
      fc.property(
        fc.uint8Array({ maxLength: 400 }),
        fc.constantFrom(
          '',
          '<meta charset="utf-8">',
          '<meta charset="windows-1252">',
          '<meta charset=shift_jis>',
          '<meta charset="no-such">'
        ),
        (bytes, head) => {
          const r = decodePage(Buffer.concat([Buffer.from(head), Buffer.from(bytes)]));
          expect(typeof r.text).toBe('string');
        }
      ),
      200
    );
  });

  it('reads back UTF-8, and UTF-16 marked by its byte order mark', () => {
    check(
      fc.property(pageText, (text) => {
        expect(decodePage(Buffer.from(text))).toEqual({ text, notUtf8: false });
        expect(decodePage(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]))).toEqual({ text, notUtf8: false });
        expect(decodePage(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))).toEqual({ text, notUtf8: false });
        expect(decodePage(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]))).toEqual({
          text,
          notUtf8: false
        });
      })
    );
  });

  it('says when bytes are not UTF-8 and the page names no character set', () => {
    check(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 100 }), (bytes) => {
        const b = Buffer.from(bytes);
        if (b[0] === 0xff || b[0] === 0xfe || /charset/i.test(b.toString('latin1'))) return;
        const valid = (() => {
          try {
            new TextDecoder('utf-8', { fatal: true }).decode(b);
            return true;
          } catch {
            return false;
          }
        })();
        const read = decodePage(b);
        expect(read.notUtf8).toBe(!valid);
        // What can't be read is a stand-in character, never lost along with the rest.
        if (!valid) expect(read.text).toContain('\ufffd');
      }),
      200
    );
  });

  it('reads a page in Windows-1252 as its meta charset says', () => {
    check(
      fc.property(fc.stringMatching(/^[A-Za-z0-9 éèêüöäñçÉÀ€£]{0,40}$/), (words) => {
        const html = `<meta charset="windows-1252"><p>${words}</p>`;
        const bytes = Buffer.from(new Uint8Array([...html].map((c) => (c === '€' ? 0x80 : c.charCodeAt(0)))));
        expect(decodePage(bytes)).toEqual({ text: html, notUtf8: false });
      })
    );
  });
});

// ---------------------------------------------------------------------------
// srcset
// ---------------------------------------------------------------------------

/** An address as a page writes one in a srcset: no spaces, and no comma at either end, though commas may be inside it. */
const srcsetUrl = fc
  .tuple(fc.constantFrom('https://cdn.example/', '/images/', ''), fc.stringMatching(/^[A-Za-z0-9_.~%?=&(),;-]{1,24}$/))
  .map(([base, path]) => `${base}${path}`)
  .filter((u) => !u.startsWith(',') && !u.endsWith(','));

type Candidate = { url: string; w?: number; x?: number };
const candidate: fc.Arbitrary<Candidate> = fc.oneof(
  fc.record({ url: srcsetUrl, w: fc.integer({ min: 1, max: 9999 }) }),
  fc.record({ url: srcsetUrl, x: fc.constantFrom(0.5, 1, 1.5, 2, 3, 4) }),
  fc.record({ url: srcsetUrl })
);

const writeSrcset = (cs: Candidate[]) => cs.map((c) => `${c.url}${c.w ? ` ${c.w}w` : c.x ? ` ${c.x}x` : ''}`).join(', ');

describe('a picture’s srcset', () => {
  it('reads any text without throwing', () => {
    check(
      fc.property(anyText([' ', ',', '(', ')', '1x', '2x', '640w', 'a.jpg', 'https://x/y,z.jpg', '\n', '\t']), (text) => {
        for (const c of srcsetCandidates(text)) expect(c.url).toBeTruthy();
      }),
      200
    );
  });

  it('reads back each candidate a page writes, a bare address as 1x', () => {
    check(
      fc.property(fc.array(candidate, { maxLength: 6 }), (cs) => {
        expect(srcsetCandidates(writeSrcset(cs))).toEqual(cs.map((c) => (c.w || c.x ? c : { ...c, x: 1 })));
      })
    );
  });
});
