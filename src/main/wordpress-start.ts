/**
 * Starting a new project from a WordPress site on Welcome (#3698): a file chosen with Start from a WordPress site…, or
 * dropped on Welcome, that Import (#3695) reads as a WordPress source starts a new project, which opens on that
 * import's review. What counts is whatever identifyImport calls one, so a format Import comes to take later (a
 * database dump, a backup) is taken here too, with nothing more to change.
 */
import { basename } from 'node:path';
import type { WordPressStart } from '@shared/api';
import { WORDPRESS_SOURCE_KINDS } from '@shared/wordpress-sources';
import { identifyImport, wordpressHead, type ImportKind } from './import-kind';
import { decodeXmlHead } from './posts-import/xml-encoding';

/** What Welcome takes, said whenever something given to it is neither. */
export const WELCOME_TAKES = `Welcome opens a SiteOrigin Builder project (its folder or ZIP file), and starts a new project from ${WORDPRESS_SOURCE_KINDS}.`;
/** A ZIP file dropped on Welcome that is neither a project nor a WordPress site. */
export const NEITHER_ZIP = `That ZIP file is neither a SiteOrigin Builder project nor a WordPress site. ${WELCOME_TAKES}`;

/** Whether Import reads a file of `kind` as a WordPress site. */
export const isWordPressSource = (kind: ImportKind): kind is Extract<ImportKind, { kind: 'wordpress' }> => kind.kind === 'wordpress';

/** How much of an export is read for its site's name: WordPress writes it near the top. */
const NAME_BYTES = 64 * 1024;
/** The longest site name suggested for the project. */
const MAX_NAME = 80;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Text as XML writes it, read back: a CDATA section's as it is, entities spelled out. */
export function xmlText(raw: string): string {
  const cdata = /^\s*<!\[CDATA\[([^]*?)\]\]>\s*$/.exec(raw);
  if (cdata) return cdata[1];
  return raw.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi,
    (all, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
      if (code !== null) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
      return ENTITIES[name!.toLowerCase()] ?? all;
    }
  );
}

/**
 * The site's own name, as a WordPress export gives it (its channel's title), to suggest for the new project; null when
 * the start of the file names none. Only looked at, never parsed: the import reads the whole file.
 */
export function wxrSiteName(head: string): string | null {
  // A comment's markup is none of the export's: a title in one names nothing. Text in a CDATA section is kept whole.
  const text = head.replace(/<!\[CDATA\[[^]*?(?:\]\]>|$)|<!--[^]*?(?:-->|$)/g, (m) => (m.startsWith('<!--') ? '' : m));
  const channel = text.search(/<channel\b[^>]*>/i);
  if (channel < 0) return null;
  // The channel's own title comes before its first item; an item's title is that post's.
  const rest = text.slice(channel);
  // Markup in a CDATA section's text is no item.
  const item = rest.replace(/<!\[CDATA\[[^]*?(?:\]\]>|$)/g, (m) => ' '.repeat(m.length)).search(/<item\b/i);
  const m = /<title\b[^>]*>([^]*?)<\/title>/i.exec(item < 0 ? rest : rest.slice(0, item));
  if (!m) return null;
  const name = xmlText(m[1])
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name ? [...name].slice(0, MAX_NAME).join('').trim() : null;
}

/**
 * The file at `path` as a start for a new project, when Import reads it as a WordPress site; null when it reads it
 * as anything else. Throws only when it can't be looked at, with the system's own reason.
 */
export async function wordpressStart(path: string, kind?: ImportKind): Promise<WordPressStart | null> {
  const k = kind ?? (await identifyImport(path));
  if (!isWordPressSource(k)) return null;
  // Read in the encoding the export says it is written in, as the import reads it (#5582). One packed in a ZIP file
  // with its uploads (#3702) is named by its export's own start.
  const head = await wordpressHead(path, k, NAME_BYTES).then(decodeXmlHead, () => null);
  const siteName = head ? wxrSiteName(head) : null;
  return { path, file: basename(path), siteName };
}
