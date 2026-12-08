/**
 * The open project's external media hosts (#4643): R2, Bunny Storage and S3-compatible buckets the author connects to
 * keep media too large for the library. What the editor asks for (media-hosts/service.ts does the work) is answered
 * only for the project open at the opening it names, and only with that project's own connections; every call under
 * way is called off when the project closes. Secrets go one way: in, as the author types them.
 */
import { app, dialog } from 'electron';
import { join } from 'node:path';
import { canonicalDir } from '../../runtime/policy';
import type { ProjectSession } from '../project/session';
import { createMediaHosts, type MediaHosts } from '../media-hosts/service';
import { createMediaHostStore, MEDIA_HOST_CREDENTIALS_FILE, type MediaHostOwner } from '../media-hosts/store';
import { MediaHostPreviews } from '../media-hosts/preview';
import {
  MEDIA_HOST_MAX_UPLOADS,
  type MediaHostChange,
  type MediaHostDiscovered,
  type MediaHostList,
  type MediaHostListing,
  type MediaHostPreview,
  type MediaHostSaved,
  type MediaHostUploaded
} from '@shared/media-hosts';
import type { ControllerContext, Coordinators } from './context';

type Failure = { ok: false; message: string; canceled?: boolean };
type RunKind = 'discover' | 'save' | 'transfer';

export class MediaHostCoordinator {
  private readonly context: ControllerContext;

  /** The connections and what is done with them: tests give a store and transport of their own. */
  hosts: MediaHosts = createMediaHosts({
    store: createMediaHostStore(() => join(app.getPath('userData'), MEDIA_HOST_CREDENTIALS_FILE))
  });

  /** How the author chooses the files to upload, or the one to replace a file with: null when the chooser was closed. Tests give their own. */
  chooseFiles: (opts: { multiple: boolean }) => Promise<string[] | null> = async ({ multiple }) => {
    const r = await dialog.showOpenDialog(this.context.getWindow()!, {
      title: multiple ? 'Upload to the media host' : 'Replace with',
      properties: multiple ? ['openFile', 'multiSelections'] : ['openFile']
    });
    return r.canceled ? null : r.filePaths;
  };

  /** The previews open in the editor (#4644): all ended when their project closes. */
  readonly previews = new MediaHostPreviews();

  /** Every call to a media host under way, by what it is: all called off when their project closes. */
  readonly runs = new Map<AbortController, RunKind>();

  constructor(context: ControllerContext, _peers: Coordinators) {
    this.context = context;
  }

  /** The open project and its owner, at the opening the editor named, or why not. */
  private at(opening: unknown, opts: { write?: boolean } = {}): { s: ProjectSession; owner: MediaHostOwner; scope: string } | Failure {
    const s = this.context.session;
    if (!s || this.context.closing || typeof opening !== 'string' || opening !== this.context.workspaceKey)
      return { ok: false, message: 'No project is open.' };
    if (opts.write && s.readOnly) return { ok: false, message: s.readOnly.reason };
    return { s, owner: { projectId: s.state.manifest.projectId, dir: canonicalDir(s.dir) }, scope: opening };
  }

  private stillOpen(s: ProjectSession, opening: string): boolean {
    return this.context.session === s && !this.context.closing && opening === this.context.workspaceKey;
  }

  /** Run `work` as a call of `kind`, called off by Cancel or the project's close; what it says once the project closed is dropped. */
  private async run<T extends { ok: boolean }>(
    opening: unknown,
    kind: RunKind,
    write: boolean,
    work: (at: { s: ProjectSession; owner: MediaHostOwner; scope: string }, signal: AbortSignal) => Promise<T | Failure>,
    opts: { replaces?: boolean } = {}
  ): Promise<T | Failure> {
    const at = this.at(opening, { write });
    if ('message' in at) return at;
    // A call that replaces the one of its kind under way (a newer discovery) ends it, once it is itself a call to answer.
    if (opts.replaces) for (const [c, k] of this.runs) if (k === kind) c.abort();
    const controller = new AbortController();
    this.runs.set(controller, kind);
    try {
      const r = await work(at, controller.signal);
      if (!this.stillOpen(at.s, at.scope)) return { ok: false, message: 'The project was closed.', canceled: true };
      return r;
    } finally {
      this.runs.delete(controller);
    }
  }

  /** Call off the calls of `kind` under way (all of them without one): Cancel in a dialog, or the project closing. */
  mediaHostCancel(kind?: unknown) {
    if (kind !== undefined && kind !== 'discover' && kind !== 'save' && kind !== 'transfer') return;
    for (const [c, k] of this.runs) if (kind === undefined || kind === k) c.abort();
  }

  /** The project closes: everything under way stops, and what discovery found for it goes. */
  closing(opening: string | null) {
    this.mediaHostCancel();
    this.previews.stop();
    if (opening) this.hosts.dropCandidates(opening);
  }

  /** The open project's connections. */
  async mediaHosts(opening: unknown): Promise<MediaHostList> {
    const at = this.at(opening);
    if ('message' in at) return at;
    const r = await this.hosts.connections(at.owner);
    return this.stillOpen(at.s, at.scope) ? r : { ok: false, message: 'No project is open.' };
  }

  mediaHostDiscover(request: unknown, opening: unknown): Promise<MediaHostDiscovered> {
    // A newer discovery replaces the one under way.
    return this.run(opening, 'discover', true, (at, signal) => this.hosts.discover(at.scope, request, signal), { replaces: true });
  }

  mediaHostSave(request: unknown, opening: unknown): Promise<MediaHostSaved> {
    const draft = (request as { draft?: unknown } | null)?.draft;
    return this.run(opening, 'save', true, (at, signal) =>
      this.hosts.save(at.owner, at.scope, draft, signal, () => this.stillOpen(at.s, at.scope))
    );
  }

  async mediaHostRemove(request: unknown, opening: unknown): Promise<{ ok: true } | Failure> {
    const at = this.at(opening, { write: true });
    if ('message' in at) return at;
    const id = (request as { id?: unknown } | null)?.id;
    const r = await this.hosts.remove(at.owner, id);
    // Its previews read with its credentials: they end with it.
    if (r.ok && typeof id === 'string') this.previews.releaseConnection(id);
    return r;
  }

  mediaHostList(request: unknown, opening: unknown): Promise<MediaHostListing> {
    const r = (request ?? {}) as { id?: unknown; folder?: unknown };
    return this.run(opening, 'transfer', false, (at, signal) => this.hosts.list(at.owner, r.id, r.folder ?? '', signal));
  }

  mediaHostCreateFolder(request: unknown, opening: unknown): Promise<MediaHostChange> {
    const r = (request ?? {}) as { id?: unknown; folder?: unknown; name?: unknown };
    return this.run(opening, 'transfer', true, (at, signal) => this.hosts.createFolder(at.owner, r.id, r.folder ?? '', r.name, signal));
  }

  /** After the chooser: still the open project at the same opening, and still one that may be changed. */
  private stillWritable(at: { s: ProjectSession; scope: string }): Failure | null {
    if (!this.stillOpen(at.s, at.scope)) return { ok: false, message: 'The project was closed.', canceled: true };
    return at.s.readOnly ? { ok: false, message: at.s.readOnly.reason } : null;
  }

  /**
   * Upload the files at `paths`, or those the author chooses when none are given. Only the preload gives paths: the
   * files dropped on the editor, each read from its File (webUtils.getPathForFile), never a path the page wrote.
   */
  mediaHostUpload(request: unknown, opening: unknown): Promise<MediaHostUploaded> {
    const r = (request ?? {}) as { id?: unknown; folder?: unknown; paths?: unknown };
    return this.run(opening, 'transfer', true, async (at, signal) => {
      let paths = r.paths;
      if (paths === undefined) {
        paths = await this.chooseFiles({ multiple: true });
        if (!paths) return { ok: false, message: 'Canceled.', canceled: true };
        const gone = this.stillWritable(at);
        if (gone) return gone;
      }
      if (Array.isArray(paths) && paths.length > MEDIA_HOST_MAX_UPLOADS)
        return { ok: false, message: `Upload at most ${MEDIA_HOST_MAX_UPLOADS} files at a time. ${paths.length} were chosen.` };
      return this.hosts.upload(at.owner, r.id, r.folder ?? '', paths, signal);
    });
  }

  /** Replace the file at `key` with the one at `path`, or the one the author chooses when none is given. */
  mediaHostReplace(request: unknown, opening: unknown): Promise<MediaHostChange> {
    const r = (request ?? {}) as { id?: unknown; key?: unknown; path?: unknown };
    return this.run(opening, 'transfer', true, async (at, signal) => {
      let path = r.path;
      if (path === undefined) {
        const chosen = await this.chooseFiles({ multiple: false });
        if (!chosen?.length) return { ok: false, message: 'Canceled.', canceled: true };
        const gone = this.stillWritable(at);
        if (gone) return gone;
        path = chosen[0];
      }
      return this.hosts.replace(at.owner, r.id, r.key, path, signal);
    });
  }

  mediaHostRename(request: unknown, opening: unknown): Promise<MediaHostChange> {
    const r = (request ?? {}) as { id?: unknown; key?: unknown; name?: unknown };
    return this.run(opening, 'transfer', true, (at, signal) => this.hosts.rename(at.owner, r.id, r.key, r.name, signal));
  }

  /**
   * A preview of the file at `key` (#4644): a loopback address that streams it from its host while the preview is open.
   * Reading only, so a read-only project previews too.
   */
  async mediaHostPreview(request: unknown, opening: unknown): Promise<MediaHostPreview> {
    const at = this.at(opening);
    if ('message' in at) return at;
    const r = (request ?? {}) as { id?: unknown; key?: unknown };
    const got = await this.hosts.reader(at.owner, r.id, r.key);
    if ('message' in got) return { ok: false, message: got.message };
    if (!this.stillOpen(at.s, at.scope)) return { ok: false, message: 'The project was closed.' };
    try {
      const name = typeof r.key === 'string' ? r.key.slice(r.key.lastIndexOf('/') + 1) : 'file';
      const opened = await this.previews.open(got.read, got.contentType, name, r.id as string);
      // The project closed while the listener started: the preview it opened ends with it.
      if (!this.stillOpen(at.s, at.scope)) {
        this.previews.release(opened.ticket);
        return { ok: false, message: 'The project was closed.' };
      }
      return { ok: true, url: opened.url, ticket: opened.ticket, kind: got.kind };
    } catch {
      return { ok: false, message: 'The preview could not be started.' };
    }
  }

  /** End a preview: its address stops working. */
  mediaHostPreviewEnd(ticket: unknown) {
    this.previews.release(ticket);
  }

  mediaHostDelete(request: unknown, opening: unknown): Promise<MediaHostChange> {
    const r = (request ?? {}) as { id?: unknown; key?: unknown };
    return this.run(opening, 'transfer', true, (at, signal) => this.hosts.delete(at.owner, r.id, r.key, signal));
  }
}
