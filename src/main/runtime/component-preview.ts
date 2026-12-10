/**
 * The files of isolated component previews (see @shared/component-preview), in the editor's dev cache of the folder
 * the preview server runs from: the project, or the private copy of one this app may not write to. Each preview's
 * files are made once, under a key of their own, and never change; a changed preview is a new key. Nothing here
 * depends on Electron, so it is unit tested directly.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  COMPONENT_PREVIEW_ROUTE,
  ISOLATED_DIR,
  PREVIEW_KEY,
  PREVIEW_OWNER_KINDS,
  previewSurround,
  type ComponentPreviewSpec,
  type PreviewPlacement
} from '@shared/component-preview';
import type { BranchPagePreviewRequest, BranchPreviewPage, BranchPreviewSource } from '@shared/api';
import type { FileMap } from '@generator/index';
import { renameReplacing, safeJoin } from '../project/fsutil';

/** Large enough for a list of sample items with rich text, small enough that a preview never weighs on the editor. */
const MAX_SPEC_CHARS = 200_000;

/** A preview request as the editor sent it, kept only when it is well formed. */
export function previewSpec(v: unknown): ComponentPreviewSpec | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { definitionId, componentId, variants, props, states, placement, dir, surround } = v as Record<string, unknown>;
  const id = (x: unknown) => x === undefined || (typeof x === 'string' && x.length > 0 && x.length <= 200);
  const record = (x: unknown) => x === undefined || (!!x && typeof x === 'object' && !Array.isArray(x));
  if (!id(definitionId) || !id(componentId) || !record(variants) || !record(props) || !record(states)) return null;
  if (variants && !Object.values(variants).every((o) => typeof o === 'string')) return null;
  if (dir !== undefined && dir !== 'rtl') return null;
  // A placement's content is shown as it is saved, in place of sample values, for one of the project's own definitions.
  if (
    placement !== undefined &&
    (!wellFormedPlacement(placement, id) || props !== undefined || definitionId === undefined || componentId !== undefined)
  )
    return null;
  // An item state is previewed at the position of an item.
  if (
    states &&
    !Object.values(states).every((o) => typeof o === 'string' || typeof o === 'boolean' || (Number.isSafeInteger(o) && (o as number) >= 0))
  )
    return null;
  try {
    // Surroundings are measured on their own budget (previewSurround), so carrying some never refuses the request.
    if (JSON.stringify({ ...v, surround: undefined }).length > MAX_SPEC_CHARS) return null;
  } catch {
    return null;
  }
  const spec: ComponentPreviewSpec = {};
  if (definitionId !== undefined) spec.definitionId = definitionId as string;
  if (componentId !== undefined) spec.componentId = componentId as string;
  if (variants) spec.variants = { ...(variants as Record<string, string>) };
  if (props) spec.props = { ...(props as Record<string, unknown>) };
  if (states) spec.states = { ...(states as Record<string, boolean | string | number>) };
  if (placement) {
    const p = placement as PreviewPlacement;
    spec.placement = { owner: { kind: p.owner.kind, id: p.owner.id }, nodeId: p.nodeId };
  }
  if (dir) spec.dir = dir;
  const around = previewSurround(surround);
  if (around) spec.surround = around;
  return spec;
}

/** A branch preview's handle (#5172), as the editor makes them: never a key, so neither can be taken for the other. */
export const BRANCH_PREVIEW_HANDLE = /^b_[a-f0-9]{24}$/;

/** A live branch preview request (#5172) as the editor sent it, kept only when it is well formed. */
export function branchPreviewRequest(v: unknown): BranchPagePreviewRequest | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { source, page, handle } = v as Record<string, unknown>;
  const text = (x: unknown, max: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= max;
  if (handle !== undefined && !(typeof handle === 'string' && BRANCH_PREVIEW_HANDLE.test(handle))) return null;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const s = source as Record<string, unknown>;
  let from: BranchPreviewSource;
  if (s.stateRef === undefined && text(s.conversationId, 200) && (s.at === 'head' || s.at === 'base'))
    from = { conversationId: s.conversationId, at: s.at };
  else if (s.conversationId === undefined && s.at === undefined && text(s.stateRef, 64)) from = { stateRef: s.stateRef };
  else return null;
  let shown: BranchPreviewPage;
  if (page === null) shown = null;
  else if (!page || typeof page !== 'object' || Array.isArray(page)) return null;
  else {
    const p = page as Record<string, unknown>;
    // A page's ID has no length of its own; this only keeps a request small.
    if (p.route === undefined && text(p.pageId, 1000)) shown = { pageId: p.pageId };
    else if (p.pageId === undefined && text(p.route, 2000)) shown = { route: p.route };
    else return null;
  }
  return { source: from, page: shown, ...(handle === undefined ? {} : { handle }) };
}

/** Whether `v` names a placement: a kind of tree, its ID and a node's. */
function wellFormedPlacement(v: unknown, id: (x: unknown) => boolean): v is PreviewPlacement {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const { owner, nodeId } = v as Record<string, unknown>;
  if (!owner || typeof owner !== 'object' || Array.isArray(owner)) return false;
  const { kind, id: ownerId } = owner as Record<string, unknown>;
  if (!PREVIEW_OWNER_KINDS.includes(kind as never) || ownerId === undefined || !id(ownerId) || nodeId === undefined || !id(nodeId))
    return false;
  // The shared header and footer are the only trees of their kind.
  return kind !== 'shell' || ownerId === 'header' || ownerId === 'footer';
}

/**
 * The folder holding the prepared previews of the preview server running from `root`, by the project's real path,
 * while every folder on the way to it (.siteorigin, cache, dev, isolated) is a real folder or not there yet; null
 * when one is a link or a file. Nothing is ever written or removed through a link planted there.
 */
async function isolatedFolder(root: string): Promise<string | null> {
  let at = await fs.realpath(root);
  for (const segment of ['.siteorigin', 'cache', 'dev', ISOLATED_DIR]) {
    at = join(at, segment);
    const st = await fs.lstat(at).catch(() => null);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return null;
  }
  return at;
}

/**
 * Write a preview's files under a new key, all at once: the folder only appears under its key once every file is
 * in it, so the preview server never serves part of one. Returns the key and the address the server shows it at.
 * Generated files are text; a saved version's page (#4062) also keeps the bytes of the media it shows.
 */
export async function writeComponentPreview(
  root: string,
  files: FileMap | ReadonlyMap<string, string | Uint8Array>
): Promise<{ key: string; path: string }> {
  const base = await isolatedFolder(root);
  // The cache must really be the project's: a link planted there must not make the editor write elsewhere.
  if (!base) throw new Error('The editor’s preview cache is not inside the project folder.');
  await fs.mkdir(base, { recursive: true });
  const key = randomBytes(12).toString('hex');
  const draft = await fs.mkdtemp(join(base, '.draft-'));
  try {
    for (const [path, content] of files) {
      const abs = safeJoin(draft, path);
      await fs.mkdir(dirname(abs), { recursive: true });
      await fs.writeFile(abs, content);
    }
    await renameReplacing(draft, join(base, key));
  } catch (e) {
    await fs.rm(draft, { recursive: true, force: true }).catch(() => undefined);
    throw e;
  }
  return { key, path: `${COMPONENT_PREVIEW_ROUTE}${key}/` };
}

/**
 * A site address a generated file names, from its root: a candidate for a media file it shows. Its letters may be any
 * language's, with their marks and the middle dots names use (`l·l`, `東京・ロゴ`), written as they are (a
 * stylesheet's `url(/brand/été.png)`, `/brand/人々.png`) or percent-encoded; a space or typographic punctuation (the
 * quotes of `“/about/”`) ends it.
 */
const ROOT_ADDRESS = /\/[\p{L}\p{M}\p{N}\u00b7\u30fb._~%!$&+=@-]+(?:\/[\p{L}\p{M}\p{N}\u00b7\u30fb._~%!$&+=@-]+)*/gu;

/**
 * The media of a saved version that the files of its page's view name (#4062), by project path: each file of `media`
 * the version holds (a hash, not null) whose address on the site (`static/` is the site's root) a file names, in its
 * markup, its code or its stylesheets. The view keeps the saved bytes of each, so it shows them as they were saved.
 */
export function referencedMedia(files: ReadonlyMap<string, string>, media: Readonly<Record<string, string | null>>): string[] {
  const byAddress = new Map<string, string>();
  for (const [path, hash] of Object.entries(media)) if (hash && path.startsWith('static/')) byAddress.set(`/${path.slice(7)}`, path);
  if (!byAddress.size) return [];
  const found = new Set<string>();
  for (const text of files.values())
    for (const [address] of text.matchAll(ROOT_ADDRESS)) {
      let path = byAddress.get(address);
      if (path === undefined)
        try {
          path = byAddress.get(decodeURI(address));
        } catch {
          // Not an address the site serves.
        }
      if (path !== undefined) found.add(path);
    }
  return [...found].sort();
}

/** Remove one preview's files: its folder, or a link left in its place, never what a link leads to. */
export async function removeComponentPreview(root: string, key: string): Promise<void> {
  if (!PREVIEW_KEY.test(key)) return;
  const base = await isolatedFolder(root).catch(() => null);
  if (!base) return;
  const folder = join(base, key);
  const st = await fs.lstat(folder).catch(() => null);
  if (!st) return;
  await fs.rm(folder, { recursive: st.isDirectory() && !st.isSymbolicLink(), force: true });
}

/**
 * Whether previews' files are there for clearComponentPreviews to remove (an earlier run left them), or whether that
 * cannot be told: only an answer of "nothing there" (no folder, or an empty one, as removing each preview leaves it)
 * is no.
 */
export async function componentPreviewsLeft(root: string): Promise<boolean> {
  return fs.readdir(join(root, '.siteorigin', 'cache', 'dev', ISOLATED_DIR)).then(
    (names) => names.length > 0,
    (e: NodeJS.ErrnoException) => e.code !== 'ENOENT'
  );
}

/** Remove every preview's files: left by a preview server that stopped, or by an app that did not close. */
export async function clearComponentPreviews(root: string): Promise<void> {
  let at = await fs.realpath(root).catch(() => null);
  if (!at) return;
  // Only the cache's own folder is cleared: a link on the way, or in its place, is never followed.
  for (const segment of ['.siteorigin', 'cache', 'dev']) {
    at = join(at, segment);
    const st = await fs.lstat(at).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
  }
  const base = join(at, ISOLATED_DIR);
  const st = await fs.lstat(base).catch(() => null);
  if (!st) return;
  await fs.rm(base, { recursive: st.isDirectory() && !st.isSymbolicLink(), force: true });
}
