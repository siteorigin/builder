/**
 * An import's read for its review, while it is under way (#3691): what the editor says of how far it has got, and the
 * author's Cancel. The read itself is the main process's (BuilderApi.project.reviewContentImport); the store's `postRead`
 * holds what it last said, for the status bar to show wherever the import was asked from.
 */
import type { PostImportKind, PostReadProgress, PostReadProgressEvent } from '@shared/api';
import { api, getState, setState } from '../store';

const count = (n: number) => n.toLocaleString('en-US');
const share = (p: PostReadProgress) => (p.total ? `, ${Math.min(100, Math.floor((p.done / p.total) * 100))}% done` : '');
/** "3 of 9 done", or "7 so far" when the step's size is not known. */
const done = (p: PostReadProgress) => (p.total ? `${count(p.done)} of ${count(p.total)} done` : `${count(p.done)} so far`);
/** "Reading 8 of 12 posts": the count tied to the work, or "Reading posts, 7 so far" when the step's size is not known. */
const reading = (p: PostReadProgress, what: string) =>
  p.total ? `Reading ${count(p.done)} of ${count(p.total)} ${what}` : `Reading ${what}, ${count(p.done)} so far`;

/** How far a read has got, in words: the step it is on and how much of it is done. Null: read, the review being prepared. */
export function postReadProgressText(p: PostReadProgress | null, kind: PostImportKind): string {
  if (!p) return 'Preparing the review';
  switch (p.phase) {
    case 'file':
      return kind === 'web-page' ? 'Fetching the page' : `Opening the file${share(p)}`;
    case 'archive':
      // A website's ZIP file is extracted for its review (#5391); a backup is looked through where it is.
      return kind === 'static-site' ? `Extracting the ZIP file, ${done(p)}` : `Looking through the backup${share(p)}`;
    case 'parse':
      return `Reading the export${share(p)}`;
    case 'database':
      return `Reading the site’s database${share(p)}`;
    case 'keep':
      return `Keeping what was read for the review${share(p)}`;
    case 'items':
      return reading(p, kind === 'wordpress' ? 'posts and pages' : 'posts');
    case 'folder':
      return `Looking through the folder, ${count(p.done)} ${p.done === 1 ? 'file or folder' : 'files and folders'} so far`;
    case 'files':
      return kind === 'web-page' ? 'Reading the page' : reading(p, kind === 'static-site' ? 'pages' : 'post files');
    case 'index':
      return `Sorting out what is there, ${done(p)}`;
    case 'pictures':
      return `Looking for the pictures, ${done(p)}`;
    case 'download':
      return p.total ? `Downloading ${count(p.total)} ${p.total === 1 ? 'picture' : 'pictures'}` : 'Downloading the pictures';
  }
}

/** Reads the author cancelled, or another read took the place of: whatever their review answers is no one's. */
const cancelled = new Set<string>();
/**
 * The read the main process has taken on most recently, known by its first report: it reads one at a time, and a read
 * it takes on ends any earlier one. A read it refuses never reports, so it takes nothing's place.
 */
let following: string | null = null;
let seq = 0;

/**
 * Read for a review with `read(requestId)`, keeping the store's `postRead` up to date with how far it has got while it
 * runs, for the project open as `opening`. `kind` is what it reads as until the main process says (Import tells it only
 * once it has looked at the file, #3695). Answers what `read` does, or null when the author cancelled it meanwhile:
 * a review that came anyway has been let go of.
 */
export async function withPostRead<R extends { ok: boolean; preview?: { id: string }; choice?: { id: string } }>(
  opening: string,
  kind: PostImportKind,
  read: (requestId: string) => Promise<R>
): Promise<R | null> {
  const requestId = `post-read-${Date.now().toString(36)}-${++seq}`;
  const off = api.on('posts:readProgress', (e: PostReadProgressEvent) => {
    if (e.requestId !== requestId || cancelled.has(requestId)) return;
    // Taken on: an earlier read under way has been ended there, and whatever review it still answers is no one's.
    if (following !== requestId) {
      if (following) cancelled.add(following);
      following = requestId;
    }
    setState({ postRead: { opening, requestId, kind: e.kind ?? kind, name: e.name, progress: e.progress } });
  });
  let r: R;
  let dropped: boolean;
  try {
    r = await read(requestId);
  } finally {
    off();
    // Only this read's own: never one a later read holds.
    if (following === requestId) following = null;
    if (getState().postRead?.requestId === requestId) setState({ postRead: null });
    dropped = cancelled.delete(requestId);
  }
  if (!dropped) return r;
  // Cancelled as its review came, or a network backup's choice of site (#3710): it goes too.
  const id = r.ok ? (r.preview?.id ?? r.choice?.id) : undefined;
  if (id) void api.project.cancelPostImport(id);
  return null;
}

/** Cancel the import being read: its reader is ended, and its review, if it comes anyway, is let go of. */
export function cancelPostRead(): void {
  const read = getState().postRead;
  if (!read) return;
  cancelled.add(read.requestId);
  setState({ postRead: null });
  void api.project.stopPostRead(read.requestId);
}
