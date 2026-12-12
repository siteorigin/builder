/**
 * The scale generator (#5613, step 5 of #5558): grows the WordPress seed (`tests/import-corpus/wordpress/`) to the
 * import's limits, at test time, into a folder of `.tmp/`. Nothing it makes is committed.
 *
 * - The export and the dump get 1,101 posts and 212 pages in all, past the 1,000 posts and 200 pages one import brings
 *   (#3652). Each added post links a picture, and the first `EXTRA_PICTURES` link a second, by the site's address.
 * - The All-in-One WP Migration backup is grown the same way, with those pictures in its uploads: `SCALE.pictures`
 *   small JPEGs, each different. Two large JPEGs, 8,000 pixels wide, come after them: one over 20 MB, under the 25 MB a
 *   picture may be, and one over that. Before them, a member of more than 2 GiB (a video, all zeros, written sparse so
 *   it takes almost no disk) puts the large pictures and the database past the 2 GiB mark.
 *
 * Run it by hand to keep what it makes: `npx tsx --tsconfig tsconfig.base.json tests/unit/helpers/import-scale.ts`.
 */
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';

const HERE = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(HERE), '..', '..', '..');
const SEED = join(ROOT, 'tests', 'import-corpus', 'wordpress');
const SEED_EXPORT = join(SEED, 'hillsidenotes.WordPress.2026-12-12.xml');
const SEED_DUMP = join(SEED, 'hillside_seed.sql');
const SEED_BACKUP = join(SEED, 'localhost-hillside-seed-20261212-145047-dlzi0v8benj1.wpress');
const SITE = 'http://localhost/hillside-seed';
const UPLOADS = '2026/12';

/** What the grown files hold, the seed's 15 posts and 5 pages included. */
export const SCALE = { posts: 1101, pages: 212, pictures: 1200, seedPosts: 15, seedPages: 5 } as const;
/** How many of the added posts link a second picture, so the pictures outnumber them. */
const ADDED_POSTS = SCALE.posts - SCALE.seedPosts;
const ADDED_PAGES = SCALE.pages - SCALE.seedPages;
const EXTRA_PICTURES = SCALE.pictures - ADDED_POSTS;
/** The large pictures: one under the 25 MB a picture may be, one over. */
export const LARGE = { taken: 'large-garden.jpg', refused: 'too-large-garden.jpg' } as const;
/** The member past 2 GiB. */
export const VIDEO = { name: `uploads/${UPLOADS}/planting-day-full.mp4`, size: 2_254_857_830 };

// IDs well above the seed's own.
const POST_ID = 10_000;
const PAGE_ID = 15_000;
const PICTURE_ID = 20_000;
const META_ID = 100_000;
const AUTHORS = [2, 3, 4];
const AUTHOR_LOGINS = ['ana-ruiz', 'sam-lee', 'kenji-watanabe'];

export interface ScaleSeeds {
  export: string;
  dump: string;
  backup: string;
}

interface Picture {
  id: number;
  file: string;
}
interface Entry {
  id: number;
  type: 'post' | 'page';
  title: string;
  slug: string;
  date: string;
  author: number;
  order: number;
  content: string;
  pictures: Picture[];
}

const pad = (n: number) => String(n).padStart(4, '0');
const day = (n: number) => new Date(Date.UTC(2020, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);

const imageBlock = (p: Picture) =>
  `<!-- wp:image {"id":${p.id},"sizeSlug":"full","linkDestination":"none"} -->\n<figure class="wp-block-image size-full"><img src="${SITE}/wp-content/uploads/${UPLOADS}/${p.file}" alt="" class="wp-image-${p.id}"/></figure>\n<!-- /wp:image -->`;
const paragraph = (text: string) => `<!-- wp:paragraph -->\n<p>${text}</p>\n<!-- /wp:paragraph -->`;

/** The added posts and pages, and the pictures they link. */
function entries(): { entries: Entry[]; pictures: Picture[] } {
  const pictures: Picture[] = [];
  const picture = (file: string) => {
    const p = { id: PICTURE_ID + pictures.length, file };
    pictures.push(p);
    return p;
  };
  const out: Entry[] = [];
  for (let k = 1; k <= ADDED_POSTS; k++) {
    const own = [picture(`scale-${pad(k)}.jpg`)];
    if (k <= EXTRA_PICTURES) own.push(picture(`scale-extra-${pad(k)}.jpg`));
    if (k === 1) own.push(picture(LARGE.taken));
    if (k === 2) own.push(picture(LARGE.refused));
    out.push({
      id: POST_ID + k,
      type: 'post',
      title: `Garden note ${k}`,
      slug: `garden-note-${k}`,
      date: `${day(k)} 09:00:00`,
      author: AUTHORS[k % AUTHORS.length]!,
      order: 0,
      content: [paragraph(`Note ${k} from the beds: what was sown, what came up and what the slugs had.`), ...own.map(imageBlock)].join(
        '\n\n'
      ),
      pictures: own
    });
  }
  for (let k = 1; k <= ADDED_PAGES; k++)
    out.push({
      id: PAGE_ID + k,
      type: 'page',
      title: `Plot ${k}`,
      slug: `plot-${k}`,
      date: `${day(k)} 10:00:00`,
      author: 1,
      order: k,
      content: paragraph(`Plot ${k} is shared by two households. Ask at the shed for its key.`),
      pictures: []
    });
  return { entries: out, pictures };
}

// ---------------------------------------------------------------------------
// SQL, as mysqldump and All-in-One WP Migration write it
// ---------------------------------------------------------------------------

type Value = string | number;
const sql = (v: Value) =>
  typeof v === 'number' ? String(v) : `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;

/** `wp_posts` rows in its column order, and `wp_postmeta` rows, for the added posts, pages and pictures. */
function rows(added: { entries: Entry[]; pictures: Picture[] }): { posts: Value[][]; meta: Value[][] } {
  const posts: Value[][] = [];
  const meta: Value[][] = [];
  const post = (
    id: number,
    author: number,
    date: string,
    content: string,
    title: string,
    status: string,
    slug: string,
    parent: number,
    guid: string,
    order: number,
    type: string,
    mime: string
  ) =>
    posts.push([
      id,
      author,
      date,
      date,
      content,
      title,
      '',
      status,
      'open',
      'open',
      '',
      slug,
      '',
      '',
      date,
      date,
      '',
      parent,
      guid,
      order,
      type,
      mime,
      0
    ]);
  for (const e of added.entries) {
    const guid = e.type === 'post' ? `${SITE}/notes/${e.slug}/` : `${SITE}/${e.slug}/`;
    post(e.id, e.author, e.date, e.content, e.title, 'publish', e.slug, 0, guid, e.order, e.type, '');
  }
  const parent = new Map(added.entries.flatMap((e) => e.pictures.map((p) => [p.id, e.id] as const)));
  for (const p of added.pictures) {
    const slug = p.file.replace(/\.jpg$/, '');
    post(
      p.id,
      1,
      '2026-12-12 15:00:00',
      '',
      slug,
      'inherit',
      slug,
      parent.get(p.id) ?? 0,
      `${SITE}/wp-content/uploads/${UPLOADS}/${p.file}`,
      0,
      'attachment',
      'image/jpeg'
    );
    meta.push([META_ID + meta.length, p.id, '_wp_attached_file', `${UPLOADS}/${p.file}`]);
  }
  return { posts, meta };
}

/** mysqldump's way: a table's rows in INSERTs of many rows each. */
function mysqldumpInserts(table: string, values: Value[][]): string {
  let out = '';
  for (let i = 0; i < values.length; i += 100)
    out += `INSERT INTO \`${table}\` VALUES ${values
      .slice(i, i + 100)
      .map((r) => `(${r.map(sql).join(',')})`)
      .join(',')};\n`;
  return out;
}

/** All-in-One WP Migration's way: one INSERT a row, with every table's prefix written as `SERVMASK_PREFIX_`. */
const ai1wmInserts = (table: string, values: Value[][]) =>
  values.map((r) => `INSERT INTO \`SERVMASK_PREFIX_${table}\` VALUES (${r.map(sql).join(',')});\n`).join('');

// ---------------------------------------------------------------------------
// The WordPress export
// ---------------------------------------------------------------------------

const cdata = (s: string) => `<![CDATA[${s}]]>`;

function exportItems(added: { entries: Entry[]; pictures: Picture[] }): string {
  let out = '';
  const item = (fields: string) => {
    out += `\t\t<item>\n${fields}\t\t</item>\n`;
  };
  for (const e of added.entries) {
    const link = e.type === 'post' ? `${SITE}/notes/${e.slug}/` : `${SITE}/${e.slug}/`;
    item(
      `\t\t<title>${cdata(e.title)}</title>\n\t\t<link>${link}</link>\n\t\t<dc:creator>${cdata(e.author === 1 ? 'hillside-admin' : AUTHOR_LOGINS[AUTHORS.indexOf(e.author)]!)}</dc:creator>\n` +
        `\t\t<guid isPermaLink="false">${link}</guid>\n\t\t<description></description>\n\t\t<content:encoded>${cdata(e.content)}</content:encoded>\n\t\t<excerpt:encoded>${cdata('')}</excerpt:encoded>\n` +
        `\t\t<wp:post_id>${e.id}</wp:post_id>\n\t\t<wp:post_date>${cdata(e.date)}</wp:post_date>\n\t\t<wp:post_date_gmt>${cdata(e.date)}</wp:post_date_gmt>\n` +
        `\t\t<wp:post_name>${cdata(e.slug)}</wp:post_name>\n\t\t<wp:status>${cdata('publish')}</wp:status>\n\t\t<wp:post_parent>0</wp:post_parent>\n` +
        `\t\t<wp:menu_order>${e.order}</wp:menu_order>\n\t\t<wp:post_type>${cdata(e.type)}</wp:post_type>\n\t\t<wp:post_password>${cdata('')}</wp:post_password>\n` +
        (e.type === 'post' ? `\t\t<category domain="category" nicename="growing">${cdata('Growing')}</category>\n` : '')
    );
  }
  for (const p of added.pictures) {
    const slug = p.file.replace(/\.jpg$/, '');
    const url = `${SITE}/wp-content/uploads/${UPLOADS}/${p.file}`;
    item(
      `\t\t<title>${cdata(slug)}</title>\n\t\t<wp:post_id>${p.id}</wp:post_id>\n\t\t<wp:post_name>${cdata(slug)}</wp:post_name>\n\t\t<wp:status>${cdata('inherit')}</wp:status>\n` +
        `\t\t<wp:post_type>${cdata('attachment')}</wp:post_type>\n\t\t<wp:attachment_url>${cdata(url)}</wp:attachment_url>\n` +
        `\t\t<wp:postmeta>\n\t\t\t<wp:meta_key>${cdata('_wp_attached_file')}</wp:meta_key>\n\t\t\t<wp:meta_value>${cdata(`${UPLOADS}/${p.file}`)}</wp:meta_value>\n\t\t</wp:postmeta>\n`
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// The All-in-One WP Migration backup, written as it goes
// ---------------------------------------------------------------------------

interface WpressMember {
  name: string;
  size: number;
  mtime: number;
  crc: string;
  bytes?: Buffer;
}

/** The seed backup's members, in order: name with its folder, and bytes. */
function readWpress(file: string): WpressMember[] {
  const b = readFileSync(file);
  const text = (at: number, n: number) =>
    b
      .subarray(at, at + n)
      .toString('latin1')
      .replace(/\0.*$/s, '');
  const out: WpressMember[] = [];
  for (let at = 0; at + 4377 <= b.length;) {
    const name = text(at, 255);
    if (!name) break;
    const size = Number(text(at + 255, 14));
    const folder = text(at + 281, 4088);
    out.push({
      name: folder === '.' ? name : `${folder}/${name}`,
      size,
      mtime: Number(text(at + 269, 12)),
      crc: text(at + 4369, 8),
      bytes: b.subarray(at + 4377, at + 4377 + size)
    });
    at += 4377 + size;
  }
  return out;
}

const field = (v: string | number, n: number) => {
  const f = Buffer.alloc(n);
  f.write(String(v), 'latin1');
  return f;
};
const hex = (crc: number) => (crc >>> 0).toString(16).padStart(8, '0');

/** Writes a v2 backup member by member, the CRC-32 of all of it kept for the end-of-file block. */
class WpressWriter {
  private readonly fd: number;
  private at = 0;
  private crc = 0;

  constructor(file: string) {
    this.fd = openSync(file, 'w');
  }

  private write(b: Buffer) {
    writeSync(this.fd, b, 0, b.length, this.at);
    this.crc = crc32(b, this.crc);
    this.at += b.length;
  }

  private header(name: string, size: number, mtime: number, crc: string) {
    const slash = name.lastIndexOf('/');
    this.write(
      Buffer.concat([
        field(name.slice(slash + 1), 255),
        field(size, 14),
        field(mtime, 12),
        field(slash < 0 ? '.' : name.slice(0, slash), 4088),
        field(crc, 8)
      ])
    );
  }

  add(name: string, bytes: Buffer, mtime = 1_797_087_000) {
    this.header(name, bytes.length, mtime, hex(crc32(bytes)));
    this.write(bytes);
  }

  /** A member of `size` zero bytes, left as a hole in the file: the file system stores none of it. */
  addZeros(name: string, size: number, mtime = 1_797_087_000) {
    const chunk = Buffer.alloc(64 * 1024 * 1024);
    let own = 0;
    for (let left = size; left > 0; left -= chunk.length) own = crc32(chunk.subarray(0, Math.min(left, chunk.length)), own);
    this.header(name, size, mtime, hex(own));
    for (let left = size; left > 0; left -= chunk.length) this.crc = crc32(chunk.subarray(0, Math.min(left, chunk.length)), this.crc);
    this.at += size;
  }

  close() {
    const body = this.at;
    const end = Buffer.concat([field('', 255), field(body, 14), field('', 4100), field(hex(this.crc), 8)]);
    writeSync(this.fd, end, 0, end.length, this.at);
    closeSync(this.fd);
  }
}

/** A small JPEG, different in its bytes for each `n`: a comment naming it follows the start marker. */
function smallJpegs(base: Buffer): (n: string) => Buffer {
  return (n) => {
    const text = Buffer.from(`scale ${n}`, 'latin1');
    const length = Buffer.alloc(2);
    length.writeUInt16BE(text.length + 2);
    return Buffer.concat([base.subarray(0, 2), Buffer.from([0xff, 0xfe]), length, text, base.subarray(2)]);
  };
}

/** A JPEG 8,000 pixels wide of noise, about 22.6 MB at 4,500 high and 27 MB at 5,000. */
const largeJpeg = (height: number, quality: number) =>
  sharp({
    create: { width: 8000, height, channels: 3, background: { r: 120, g: 160, b: 90 }, noise: { type: 'gaussian', mean: 128, sigma: 40 } }
  })
    .jpeg({ quality })
    .toBuffer();

/** Grow the WordPress seed into `dir`: its export, dump and backup at the import's limits. */
export async function makeScaleSeeds(dir: string): Promise<ScaleSeeds> {
  mkdirSync(dir, { recursive: true });
  const added = entries();
  const { posts, meta } = rows(added);
  const out: ScaleSeeds = {
    export: join(dir, 'hillsidenotes.WordPress.scale.xml'),
    dump: join(dir, 'hillside_seed.scale.sql'),
    backup: join(dir, 'localhost-hillside-seed-scale.wpress')
  };

  const xml = readFileSync(SEED_EXPORT, 'utf8');
  const close = xml.lastIndexOf('</channel>');
  writeFileSync(out.export, xml.slice(0, close) + exportItems(added) + xml.slice(close));

  const dump = readFileSync(SEED_DUMP, 'utf8');
  writeFileSync(out.dump, `${dump}\n${mysqldumpInserts('wp_posts', posts)}${mysqldumpInserts('wp_postmeta', meta)}`);

  const seed = readWpress(SEED_BACKUP);
  const database = seed.find((m) => m.name === 'database.sql')!;
  const w = new WpressWriter(out.backup);
  for (const m of seed) if (m !== database) w.add(m.name, m.bytes!, m.mtime);
  const jpeg = smallJpegs(
    await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: 90, g: 140, b: 70 } } })
      .jpeg()
      .toBuffer()
  );
  for (const p of added.pictures)
    if (p.file !== LARGE.taken && p.file !== LARGE.refused) w.add(`uploads/${UPLOADS}/${p.file}`, jpeg(p.file));
  w.addZeros(VIDEO.name, VIDEO.size);
  w.add(`uploads/${UPLOADS}/${LARGE.taken}`, await largeJpeg(4500, 90));
  w.add(`uploads/${UPLOADS}/${LARGE.refused}`, await largeJpeg(5000, 92));
  w.add(
    'database.sql',
    Buffer.concat([database.bytes!, Buffer.from(`${ai1wmInserts('posts', posts)}${ai1wmInserts('postmeta', meta)}`, 'utf8')]),
    database.mtime
  );
  w.close();
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === HERE) {
  const dir = join(ROOT, '.tmp', 'import-scale', 'by-hand');
  void makeScaleSeeds(dir).then((s) => console.log(Object.values(s).join('\n')));
}
