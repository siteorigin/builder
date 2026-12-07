/**
 * A review edition's offline sheet (#1134): one HTML file a client can open from Downloads by double-clicking it, with
 * no Builder, no server and no network. A static build needs HTTP to route between its pages, and a live preview stops
 * when the author's laptop closes; the sheet needs neither. It holds every picture of the edition in the file itself,
 * each page's title and address, the name and width of each picture, the text each page shows (#1863), and the
 * edition's ID and digest, so a client's reply can name exactly what they saw. It is a set of pictures: the note at its top says that links, menus and forms
 * only work in a live preview.
 *
 * The file runs no script and loads nothing: its content policy allows only its own styles and the pictures it embeds.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { exportBaseName } from '@shared/project-name';
import { escapeHtml } from '@shared/status-page';
import { renameReplacing, syncDir } from './project/fsutil';
import {
  REVIEW_REASON_WORDS,
  type ReviewCapture,
  type ReviewCopy,
  type ReviewEditionManifest,
  type ReviewWidth
} from '@shared/review-edition';

/** A captured picture of the edition. */
type Captured = Extract<ReviewCapture, { status: 'captured' }>;

/** What the sheet says about pictures and live pages, at its top. */
export const REVIEW_SHEET_NOTE =
  'These are pictures of each page. Links, menus, forms and anything else that moves or responds only work in a live preview of the website.';

/** What the sheet says beside a draft page (#1848): the page was a draft when it was captured. */
export const REVIEW_DRAFT_WORDS = 'Draft';

/** The most bytes a file name can hold on the file systems the sheet is saved to. */
const MAX_FILE_NAME_BYTES = 255;

/**
 * The name the sheet of `m` is offered under: the site's (as it is called now), the round's when the edition has one,
 * and the edition's ID. A long round name is cut so the whole name still fits a file system.
 */
export function reviewSheetName(siteName: string, m: Pick<ReviewEditionManifest, 'editionId' | 'round'>): string {
  const head = `${exportBaseName(siteName)}-review-`;
  const tail = `${m.editionId}.html`;
  let round = m.round ? exportBaseName(m.round, '') : '';
  const room = MAX_FILE_NAME_BYTES - Buffer.byteLength(head) - Buffer.byteLength(tail) - 1;
  while (Buffer.byteLength(round) > room) round = Array.from(round).slice(0, -1).join('');
  round = round.replace(/-+$/, '');
  return `${head}${round ? `${round}-` : ''}${tail}`;
}

/** When the edition was made, said the same way wherever the sheet is opened (UTC). */
function madeAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const date = d.toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hour12: false });
  return `${date}, ${time} UTC`;
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f6f4;--card:#fff;--ink:#1d1d1b;--soft:#5d5d58;--line:#dedcd6;--note:#fff6dc;--note-line:#e8cf7a;--miss:#f1efea}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--card:#20201e;--ink:#ecebe6;--soft:#a9a8a1;--line:#3a3935;--note:#3a3220;--note-line:#7d6a33;--miss:#2a2a27}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:1520px;margin:0 auto;padding:32px 16px 64px}
h1{font-size:28px;line-height:1.2;margin:0 0 4px}
h2{font-size:21px;margin:0}
.meta{color:var(--soft);margin:0 0 16px}
.round{font-size:19px;font-weight:600;margin:0 0 4px;overflow-wrap:anywhere}
.reviewer-note{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin:0 0 16px;max-width:72ch;overflow-wrap:anywhere}
.reviewer-note strong{display:block}
.reviewer-note p{margin:0;white-space:pre-wrap}
.meta code,.ident code{font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.note{background:var(--note);border:1px solid var(--note-line);border-radius:8px;padding:12px 16px;margin:0 0 24px}
.note strong{display:block}
nav ol{margin:0 0 32px;padding-left:24px}
nav a{color:inherit}
.page{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:20px;margin:0 0 32px}
.page-head{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;margin:0 0 16px}
.draft{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;background:var(--note);border:1px solid var(--note-line);border-radius:999px;padding:1px 8px}
nav .draft{margin-left:6px}
.route{color:var(--soft);font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.shots{display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start}
figure{margin:0;flex:0 1 auto;max-width:100%}
figcaption{font-weight:600;margin:0 0 8px}
figcaption span{color:var(--soft);font-weight:400}
figure img{display:block;max-width:100%;height:auto;border:1px solid var(--line);border-radius:4px;background:#fff}
.missing{background:var(--miss);border:1px dashed var(--line);border-radius:4px;padding:24px 16px;color:var(--soft);max-width:100%}
.copy{border-top:1px solid var(--line);margin:24px 0 0;padding:16px 0 0;max-width:72ch}
.copy-from{color:var(--soft);margin:0 0 12px}
.copy-from strong{color:var(--ink)}
.copy h3,.copy h4,.copy h5,.copy h6{margin:16px 0 4px;line-height:1.3}
.copy h3{font-size:19px}.copy h4{font-size:17px}.copy h5,.copy h6{font-size:15px}
.copy p,.copy ul{margin:0 0 8px}
.copy .copy-group{margin:20px 0 6px;color:var(--soft)}
.ident{color:var(--soft);border-top:1px solid var(--line);padding-top:16px;font-size:13px}
`;

/** One page at one width: its picture, scaled to fit, or what kept it from being taken. */
async function figure(c: ReviewCapture, label: string, title: string, picture: (c: Captured) => Promise<Buffer>): Promise<string> {
  const caption = `<figcaption>${escapeHtml(label)} <span>· ${c.width} px</span></figcaption>`;
  if (c.status === 'captured') {
    const png = await picture(c);
    // Shown no wider than it was taken, so a phone picture reads as a phone.
    return `<figure style="width:${c.width}px">${caption}<img src="data:image/png;base64,${png.toString('base64')}" width="${c.width}" height="${c.height}" alt="${escapeHtml(`${title}, ${label}, ${c.width} pixels wide`)}"></figure>`;
  }
  return `<figure style="width:${Math.min(c.width, 480)}px">${caption}<div class="missing">Not pictured. ${escapeHtml(REVIEW_REASON_WORDS[c.reason] ?? REVIEW_REASON_WORDS.failed)}</div></figure>`;
}

/** A page's own heading level, placed under the page's title on the sheet (an h2): its h1 is an h3, down to h6. */
const sheetLevel = (level: number) => Math.min(6, level + 2);

/**
 * The text a page shows (#1863), as headings, paragraphs and lists a reader can select, search and hear, after its
 * pictures: as laid out at the first width it was pictured at with any text read (a page can show other words at
 * another width, so the width is named), since that is the picture it stands beside first. Each width's text is read
 * (`readCopy`) only when it is needed.
 */
async function pageCopy(
  i: number,
  title: string,
  captures: ReviewCapture[],
  widths: ReviewWidth[],
  readCopy: (c: Captured) => Promise<ReviewCopy | null>
): Promise<string> {
  const open = `<div class="copy" role="region" aria-labelledby="copy-${i}">`;
  const label = `<strong id="copy-${i}">Text of ${escapeHtml(title)}</strong>`;
  // Each width's text is read only until one has any; the first width pictured stands in when none has.
  let chosen: { at: number; copy: ReviewCopy | null } | null = null;
  for (const [j, c] of captures.entries()) {
    if (c.status !== 'captured') continue;
    const copy = await readCopy(c);
    if (!chosen || (copy?.blocks.length && !chosen.copy?.blocks.length)) chosen = { at: j, copy };
    if (copy?.blocks.length) break;
  }
  if (!chosen) return `${open}<p class="copy-from">${label}: not recorded, as no picture of this page could be taken.</p></div>`;
  const { copy } = chosen;
  const width = `${escapeHtml(widths[chosen.at].label)} · ${widths[chosen.at].width} px`;
  if (!copy) return `${open}<p class="copy-from">${label}: its text could not be read at ${width}. The picture shows it.</p></div>`;
  if (!copy.blocks.length && copy.complete)
    return `${open}<p class="copy-from">${label}: no text was found in the page’s main content at ${width}.</p></div>`;
  let out = `${open}<p class="copy-from">${label}, as shown at ${width}:</p>`;
  /** The list open, by its count on the page and its tag. */
  let list: { at: number; tag: 'ol' | 'ul' } | null = null;
  for (const b of copy.blocks) {
    if (list && (b.type !== 'item' || b.list !== list.at)) {
      out += `</${list.tag}>`;
      list = null;
    }
    if (b.type === 'item' && !list) {
      list = { at: b.list, tag: b.ordered ? 'ol' : 'ul' };
      out += `<${list.tag}>`;
    }
    const text = escapeHtml(b.text);
    if (b.type === 'heading') out += `<h${sheetLevel(b.level)}>${text}</h${sheetLevel(b.level)}>`;
    else if (b.type === 'group') out += `<p class="copy-group"><strong>${text}</strong></p>`;
    else out += b.type === 'item' ? `<li>${text}</li>` : `<p>${text}</p>`;
  }
  return `${out}${list ? `</${list.tag}>` : ''}${copy.complete ? '' : '<p class="copy-from">The page has more text than this edition keeps. The picture shows all of it.</p>'}</div>`;
}

/**
 * The sheet's HTML, in pieces to write one after another, titled with the site's name when the edition was made:
 * each captured picture, and its text, is read (`picture`, `readCopy`) only when its place comes, so no more than one
 * picture is held at a time.
 */
export async function* reviewSheet(
  m: ReviewEditionManifest,
  picture: (c: Captured) => Promise<Buffer>,
  readCopy: (c: Captured) => Promise<ReviewCopy | null>
): AsyncGenerator<string> {
  const name = m.siteName.trim() || 'Website';
  const shots = m.captures.filter((c) => c.status === 'captured').length;
  const toc =
    m.routes.length > 1
      ? `<nav aria-label="Pages"><ol>${m.routes.map((p, i) => `<li><a href="#page-${i + 1}">${escapeHtml(p.title || p.route)}</a>${p.draft ? '<span class="draft">Draft</span>' : ''}</li>`).join('')}</ol></nav>`
      : '';
  yield [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta name="siteorigin-review-edition" content="${escapeHtml(m.editionId)}">`,
    `<title>${escapeHtml(`${name} – ${m.round ? `${m.round} – ` : ''}review ${m.editionId}`)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    '<main>',
    `<h1>${escapeHtml(name)}</h1>`,
    ...(m.round ? [`<p class="round" dir="auto">${escapeHtml(m.round)}</p>`] : []),
    `<p class="meta">Review edition <code>${escapeHtml(m.editionId)}</code> · made ${escapeHtml(madeAt(m.createdAt))} · ${m.routes.length} ${m.routes.length === 1 ? 'page' : 'pages'}, ${shots} ${shots === 1 ? 'picture' : 'pictures'}</p>`,
    ...(m.note
      ? [
          `<div class="reviewer-note" role="note" aria-label="Note for reviewers"><strong>Note for reviewers</strong><p dir="auto">${escapeHtml(m.note)}</p></div>`
        ]
      : []),
    `<div class="note" role="note"><strong>Pictures, not the live website</strong>${escapeHtml(REVIEW_SHEET_NOTE)}</div>`,
    toc
  ].join('\n');
  // The captures run page by page, each page at every width in order (the manifest is checked to say so).
  const n = m.widths.length;
  for (const [i, p] of m.routes.entries()) {
    const title = p.title || p.route;
    yield `\n<section class="page" id="page-${i + 1}"><div class="page-head"><h2>${escapeHtml(title)}</h2>${p.draft ? `<span class="draft">${escapeHtml(REVIEW_DRAFT_WORDS)}</span>` : ''}<span class="route">${escapeHtml(p.route)}</span></div><div class="shots">`;
    for (const [j, w] of m.widths.entries()) yield await figure(m.captures[i * n + j], w.label, title, picture);
    yield `</div>${await pageCopy(i + 1, title, m.captures.slice(i * n, i * n + n), m.widths, readCopy)}</section>\n`;
  }
  yield [
    `<p class="ident">Edition <code>${escapeHtml(m.editionId)}</code> · revision ${m.revision} · content digest <code>${escapeHtml(m.contentDigest)}</code>. Quote the edition ID when you reply, so your notes are matched to exactly these pictures.</p>`,
    '</main>',
    '</body>',
    '</html>',
    ''
  ].join('\n');
}

/**
 * Write the sheet to `file` through a temporary file beside it, so a reader never sees half of one. `fresh` means the
 * name was chosen here, not confirmed in the chooser: the file is then put in place only if nothing has that name by
 * then ('taken' otherwise, with nothing replaced). Nothing is put in place once `stillOpen` says no ('closed'); a
 * picture that fails its check stops the write with nothing put in place.
 */
export async function writeReviewSheet(
  file: string,
  chunks: AsyncIterable<string>,
  opts: { fresh: boolean; stillOpen: () => boolean }
): Promise<'written' | 'taken' | 'closed'> {
  const dir = dirname(file);
  const tmp = join(dir, `.${randomBytes(6).toString('hex')}.tmp`);
  // Removed at the end only once it is this write's own (a name taken by something else is left alone).
  let made = false;
  try {
    const handle = await fs.open(tmp, 'wx');
    made = true;
    try {
      // writeFile writes the whole chunk, from where the last one ended.
      for await (const chunk of chunks) await handle.writeFile(chunk);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!opts.stillOpen()) return 'closed';
    if (opts.fresh) {
      // A second name for the finished file, which fails rather than replace one that appeared since.
      try {
        await fs.link(tmp, file);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'taken';
        // A drive with no second names for a file (FAT, exFAT, some shares): the name is looked at once more, then taken.
        if (
          await fs.lstat(file).then(
            () => true,
            () => false
          )
        )
          return 'taken';
        if (!opts.stillOpen()) return 'closed';
        await fs.rename(tmp, file);
      }
    } else {
      const closed = new Error('closed');
      try {
        // Looked at again before each try (Windows can hold the old file a moment).
        await renameReplacing(tmp, file, { rename: (a, b) => (opts.stillOpen() ? fs.rename(a, b) : Promise.reject(closed)) });
      } catch (e) {
        if (e === closed) return 'closed';
        throw e;
      }
    }
    await syncDir(dir).catch(() => undefined);
    return 'written';
  } finally {
    if (made) await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}
