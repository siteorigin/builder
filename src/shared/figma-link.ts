/**
 * A Figma frame's link, as an author copies it (#5378): the file it is in and the frame's node ID, read from any of the
 * shapes Figma gives a link (a design, prototype, FigJam board or slides file, a branch of one, an embed), for the
 * main process to ask Figma's REST API for that one frame. Pure, so the editor can say what is wrong with a link as it
 * is typed, and the main process reads it again before anything is fetched.
 */

/**
 * A frame in a Figma file: the file's key (a branch's own key for a branch), the node's ID as the API spells it, and the
 * saved version a link from the file's version history names, which is the frame as it was then.
 */
export type FigmaLink = { fileKey: string; nodeId: string; version?: string };

/** The longest link read: Figma's own are a few hundred characters at most. */
export const FIGMA_LINK_MAX = 2048;

/** Where a link to a frame is copied from in Figma. */
export const FIGMA_COPY_LINK = 'In Figma, right-click the frame and choose Copy/Paste as › Copy link to selection, then paste it here.';

/** The kinds of file a Figma link's path names first. */
const FILE_TYPES = new Set(['file', 'design', 'proto', 'board', 'slides', 'deck', 'make']);
const HOSTS = new Set(['figma.com', 'www.figma.com', 'embed.figma.com']);
/** A file or branch key: letters and digits, as Figma makes them. */
const KEY = /^[A-Za-z0-9]{6,128}$/;
/** A node ID as the API spells it (`1:2`), or an instance's layer (`I1:2;3:4`). */
const NODE_ID = /^I?\d+:\d+(?:;\d+:\d+)*$/;
/** A saved version's ID, as a link from version history gives it. */
const VERSION_ID = /^\d{1,20}$/;

/** A link pasted without its scheme (`figma.com/design/…`), as an address bar shows it, with one. */
const withScheme = (t: string) => (/^[a-z][a-z\d+.-]*:/i.test(t) ? t : `https://${t.replace(/^\/+/, '')}`);

const notALink = { ok: false as const, message: `That isn’t a link to a Figma frame. ${FIGMA_COPY_LINK}` };

/** Read a pasted link to a frame, or say what is wrong with it. */
export function parseFigmaLink(text: string): { ok: true; link: FigmaLink } | { ok: false; message: string } {
  return readLink(text, true);
}

function readLink(text: string, outer: boolean): { ok: true; link: FigmaLink } | { ok: false; message: string } {
  const t = text.trim();
  if (!t) return { ok: false, message: `Paste the link to a frame. ${FIGMA_COPY_LINK}` };
  if (t.length > FIGMA_LINK_MAX) return notALink;
  let url: URL;
  try {
    url = new URL(withScheme(t));
  } catch {
    return notALink;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return notALink;
  if (!HOSTS.has(url.hostname.toLowerCase())) return notALink;
  const parts = url.pathname.split('/').filter(Boolean);
  // An older embed holds the link itself (`figma.com/embed?embed_host=…&url=…`): read once, never an embed in an embed.
  // The frame may be named on the embed rather than in its link.
  if (parts.length === 1 && parts[0] === 'embed') {
    const inner = url.searchParams.get('url');
    if (!outer || !inner) return notALink;
    const named = [...url.searchParams.getAll('node-id'), ...url.searchParams.getAll('node_id')].filter((x) => x.trim());
    if (!named.length) return readLink(inner, false);
    let innerUrl: URL;
    try {
      innerUrl = new URL(withScheme(inner.trim()));
    } catch {
      return notALink;
    }
    // Named in both, the same frame is one frame; two different ones are refused below. A blank one names none.
    const same = (x: string) => x.trim().replace(/-/g, ':');
    const have = innerUrl.searchParams
      .getAll('node-id')
      .filter((x) => x.trim())
      .map(same);
    for (const id of named) if (!have.includes(same(id))) have.push(same(id));
    innerUrl.searchParams.delete('node-id');
    for (const id of have) innerUrl.searchParams.append('node-id', id);
    return readLink(innerUrl.href, false);
  }
  if (parts.length < 2 || !FILE_TYPES.has(parts[0])) return notALink;
  // A branch's frames are read with the branch's own key.
  const fileKey = parts[2] === 'branch' && parts[3] ? parts[3] : parts[1];
  if (!KEY.test(fileKey)) return notALink;
  // A blank one names no frame.
  const ids = url.searchParams.getAll('node-id').filter((x) => x.trim());
  const raw = ids[0];
  if (raw === undefined) return { ok: false, message: `That link is to the whole file, not a frame. ${FIGMA_COPY_LINK}` };
  if (ids.length > 1) return { ok: false, message: `That link names more than one frame. ${FIGMA_COPY_LINK}` };
  // Links spell `1:2` as `1-2` now, and as `1%3A2` before (read as `1:2` already).
  const nodeId = raw.trim().replace(/-/g, ':');
  const noFrame = { ok: false as const, message: `That link doesn’t name a frame Figma can find. ${FIGMA_COPY_LINK}` };
  if (!NODE_ID.test(nodeId)) return noFrame;
  // A link from version history is to the frame as it was saved then, not as it is now.
  const versions = url.searchParams.getAll('version-id');
  if (versions.length > 1 || (versions.length === 1 && !VERSION_ID.test(versions[0].trim()))) return noFrame;
  const link: FigmaLink = { fileKey, nodeId, ...(versions.length ? { version: versions[0].trim() } : {}) };
  // Asked for in one address no longer than a request's may be.
  if (figmaNodesUrl(link).length > FIGMA_LINK_MAX) return noFrame;
  return { ok: true, link };
}

/** The address of Figma's REST API that answers with one frame of a file, at its saved version when the link names one. */
export const figmaNodesUrl = (link: FigmaLink): string =>
  `https://api.figma.com/v1/files/${encodeURIComponent(link.fileKey)}/nodes?ids=${encodeURIComponent(link.nodeId)}` +
  (link.version ? `&version=${encodeURIComponent(link.version)}` : '');

/** The address of Figma's REST API that answers with where to download every image fill's picture in a file (#5383). */
export const figmaImagesUrl = (link: FigmaLink): string => `https://api.figma.com/v1/files/${encodeURIComponent(link.fileKey)}/images`;

/** The longest access token taken: Figma's are well under a hundred characters. */
export const FIGMA_TOKEN_MAX = 512;
/** The shortest: Figma's are forty characters or more, and a short word saved by mistake would be searched for in every publication. */
export const FIGMA_TOKEN_MIN = 20;

/** Where Figma explains making a personal access token. */
export const FIGMA_TOKEN_HELP_URL = 'https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens';

/** Why `token` (as typed, before trimming) can't be saved as a Figma access token, or null when it can. */
export function figmaTokenProblem(token: string): string | null {
  const t = token.trim();
  if (!t) return 'Paste your Figma access token.';
  if (t.length > FIGMA_TOKEN_MAX || !/^[\x21-\x7e]+$/.test(t)) return 'Paste a Figma access token on one line, as Figma shows it.';
  if (t.length < FIGMA_TOKEN_MIN) return 'That isn’t a whole Figma access token. Copy it again from Figma.';
  return null;
}
