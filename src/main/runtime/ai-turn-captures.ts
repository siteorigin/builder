/**
 * Pictures of a component before and after an AI turn changed it (#3466). Once the turn's History step is kept, each
 * component definition it changed in place is photographed twice from its isolated preview: once as the project was
 * before the turn and once as the turn left it, each made from that revision's documents and stylesheets, at the same
 * width and with the same variant and sample content (generator/preview comparisonSpecs). The two pictures are kept
 * together, as one file, in the editor's cache (`.siteorigin/cache/ai-turns/`), which exports leave out; only the
 * newest TURN_CAPTURES_KEPT are kept. A pair pruned, or never kept, reads as gone: a picture is only ever shown as the
 * turn and component it was taken of. Nothing here depends on Electron, so it is unit tested directly; the photograph
 * itself is taken by main/thumb-capture.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import type { AiTurnCapture } from '@shared/api';
import type { ComponentPreviewSpec, PreparedComponentPreview } from '@shared/component-preview';
import { comparisonSpecs, OWN_STYLE_FILES } from '@generator/preview';
import { packFileCopies, type FileMap } from '@generator/index';
import { componentDocPath } from '../project/documents';
import { atomicWrite } from '../project/fsutil';
import type { CaptureFrame, CaptureResult } from './component-thumbs';

/** The folder in the editor's cache (.siteorigin/cache) holding the pictures. */
export const TURN_CAPTURES_DIR = 'ai-turns';
/** The pairs of pictures a project's cache keeps: the oldest beyond this are removed after each new one. */
export const TURN_CAPTURES_KEPT = 30;
/** A file of a pair larger than this is not one the editor wrote. */
const MAX_RECORD_BYTES = 8 * 1024 * 1024;
/** A pair's file: its key (SHA-256, in hex), then `.json`. */
const RECORD_FILE = /^[0-9a-f]{64}\.json$/;
/** The longest reason kept for a pair that could not be taken. */
const MAX_MESSAGE = 500;

const own = <T>(r: Record<string, T>, id: string): T | undefined => (Object.hasOwn(r, id) ? r[id] : undefined);

/**
 * The component definitions a turn changed in place, by ID: each one there both before (`before`) and after it
 * (`after`) whose own document or code is among the documents it changed (`changed`, project paths). One it made or
 * removed has nothing to set beside it, and one whose look changed only through what it places (another component, the
 * site's brand) was not changed itself.
 */
export function changedComponents(before: ProjectState, after: ProjectState, changed: Iterable<string>): string[] {
  const paths = new Set(changed);
  return Object.keys(after.components)
    .filter((id) => {
      const was = own(before.components, id);
      const now = after.components[id];
      return (
        !!was &&
        (paths.has(componentDocPath(id)) ||
          (!!was.sourcePath && paths.has(was.sourcePath)) ||
          (!!now.sourcePath && paths.has(now.sourcePath)))
      );
    })
    .sort();
}

/** An address a stylesheet loads from the project's root (see generator/preview rootedUrls). */
const ROOTED_URL = /url\((['"]?)\/([^'")]+)\1\)/g;
/** The media type of a font file, by its extension. */
const FONT_TYPES: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };

/**
 * `files`, a preview made with its own stylesheets (generator/preview, `ownStyles`), with each theme font they load
 * from the project carried inside them, as read from the theme's pack (`read`): a font a turn stopped using is gone
 * from the project by the time its picture is taken. An error when one of them cannot be read.
 */
export async function inlinePackFonts(
  files: FileMap,
  state: ProjectState,
  read: (pack: string, file: string, digest?: string) => Promise<Buffer>
): Promise<{ files: FileMap } | { error: string }> {
  const copies = new Map(packFileCopies(state).map((c) => [c.path, c]));
  if (!copies.size) return { files };
  const out: FileMap = new Map(files);
  const inline = new Map<string, string>();
  for (const path of OWN_STYLE_FILES) {
    const css = out.get(path);
    if (css === undefined) continue;
    for (const [, , rel] of css.matchAll(ROOTED_URL)) {
      const copy = copies.get(rel);
      if (!copy || inline.has(rel)) continue;
      let bytes: Buffer;
      try {
        bytes = await read(copy.pack, copy.file, copy.digest);
      } catch (e) {
        return { error: `A font of the site could not be read: ${(e as Error).message}` };
      }
      inline.set(
        rel,
        `data:${FONT_TYPES[rel.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream'};base64,${bytes.toString('base64')}`
      );
    }
    out.set(
      path,
      css.replace(ROOTED_URL, (m, quote: string, rel: string) => (inline.has(rel) ? `url(${quote}${inline.get(rel)}${quote})` : m))
    );
  }
  return { files: out };
}

/** Which pair a file holds: the turn's History step and run, and the component. */
export interface TurnCaptureId {
  entryId: string;
  runId: string;
  definitionId: string;
}

/** A pair as kept: both pictures (PNG, base64), or why they could not be taken. */
export type TurnCaptureRecord = TurnCaptureId & { name: string } & ({ before: string; after: string } | { failed: string });

/** The key a pair is kept under: the same only for the same step, run and component. */
export function turnCaptureKey(id: TurnCaptureId): string {
  return createHash('sha256')
    .update(JSON.stringify([id.entryId, id.runId, id.definitionId]))
    .digest('hex');
}

/**
 * The pictures' folder of the project at `root`, while every folder on the way to it (.siteorigin, cache, ai-turns)
 * is a real folder or not there yet; null when one is a link or a file. Nothing is read or written through a link.
 */
async function capturesFolder(root: string): Promise<string | null> {
  let at = await fs.realpath(root).catch(() => null);
  if (!at) return null;
  for (const segment of ['.siteorigin', 'cache', TURN_CAPTURES_DIR]) {
    at = join(at, segment);
    const st = await fs.lstat(at).catch(() => null);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return null;
  }
  return at;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A picture as a pair's file keeps it: a PNG's bytes in base64 (its first 12 characters are its first 9 bytes). */
const isPngBase64 = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 12 && BASE64.test(v) && Buffer.from(v.slice(0, 12), 'base64').subarray(0, 8).equals(PNG_SIGNATURE);

/** A pair's file as read, kept only when it is one the editor wrote of exactly this pair. */
function parseRecord(v: unknown, id: TurnCaptureId): TurnCaptureRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (r.entryId !== id.entryId || r.runId !== id.runId || r.definitionId !== id.definitionId || typeof r.name !== 'string') return null;
  if (typeof r.failed === 'string') return { ...id, name: r.name, failed: r.failed.slice(0, MAX_MESSAGE) };
  return isPngBase64(r.before) && isPngBase64(r.after) ? { ...id, name: r.name, before: r.before, after: r.after } : null;
}

/** The pair kept for `id` in the project at `root`, or null when there is none (or what is there is not that pair). */
export async function readTurnCapture(root: string, id: TurnCaptureId): Promise<TurnCaptureRecord | null> {
  const dir = await capturesFolder(root);
  if (!dir) return null;
  const file = join(dir, `${turnCaptureKey(id)}.json`);
  const st = await fs.lstat(file).catch(() => null);
  if (!st || !st.isFile() || st.size > MAX_RECORD_BYTES) return null;
  try {
    return parseRecord(JSON.parse(await fs.readFile(file, 'utf8')), id);
  } catch {
    return null;
  }
}

/** Keep a pair in the project's cache, whole or not at all, then remove the oldest beyond `kept`. */
export async function writeTurnCapture(root: string, record: TurnCaptureRecord, kept = TURN_CAPTURES_KEPT): Promise<void> {
  const text = JSON.stringify(record);
  if (Buffer.byteLength(text) > MAX_RECORD_BYTES) return;
  const dir = await capturesFolder(root);
  if (!dir) return;
  await fs.mkdir(dir, { recursive: true });
  const name = `${turnCaptureKey(record)}.json`;
  await atomicWrite(join(dir, name), text, { durable: false });
  await pruneTurnCaptures(dir, kept, name);
}

/**
 * Date `written`, the pair just kept, after every other (a clock set back since would date it before them), then
 * remove the oldest pairs beyond `kept`, by those dates (then by name). Only the editor's own files are touched.
 */
async function pruneTurnCaptures(dir: string, kept: number, written: string): Promise<void> {
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => RECORD_FILE.test(n));
  const dated = (await Promise.all(names.map(async (n) => ({ n, st: await fs.lstat(join(dir, n)).catch(() => null) })))).filter((d) =>
    d.st?.isFile()
  );
  const others = dated.filter((d) => d.n !== written);
  const own = dated.find((d) => d.n === written);
  const newest = Math.max(-Infinity, ...others.map((d) => d.st!.mtimeMs));
  // A second on, which every file system keeps.
  const at = own && own.st!.mtimeMs <= newest ? new Date(newest + 1000) : null;
  if (at) await fs.utimes(join(dir, written), at, at).catch(() => undefined);
  if (others.length < kept) return;
  others.sort((a, b) => b.st!.mtimeMs - a.st!.mtimeMs || (a.n < b.n ? 1 : a.n > b.n ? -1 : 0));
  await Promise.all(others.slice(Math.max(0, kept - 1)).map((d) => fs.rm(join(dir, d.n), { force: true }).catch(() => undefined)));
}

/** What the pictures need of the editor, given by the controller (and by tests). */
export interface TurnCaptureHost {
  /** The project open now: its opening, and the folder its cache is in (null: keep nothing on disk). */
  current(): { opening: string; cacheRoot: string | null } | null;
  /**
   * The address of the preview server once it is ready to show previews, waiting a while for it; null when none is,
   * or as soon as the pair is no longer `wanted`.
   */
  server(wanted: () => boolean): Promise<string | null>;
  /** Make and write the preview of `spec` from `state`, with that state's own stylesheets, for the preview server running now. */
  prepare(state: ProjectState, spec: ComponentPreviewSpec): Promise<PreparedComponentPreview>;
  release(key: string): void;
  /** Photograph the prepared preview at `path` on the preview server at `server`. */
  capture(server: string, path: string, frame: CaptureFrame): Promise<CaptureResult>;
  /** Keep a pair in the project's cache at `root`, while the project is still this app's to write. */
  persist(root: string, record: TurnCaptureRecord): Promise<void>;
}

/** A pair still to take: the turn, its component, and the two revisions it is pictured at. */
interface TurnJob extends TurnCaptureId {
  opening: string;
  name: string;
  before: ProjectState;
  after: ProjectState;
}

const jobKey = (opening: string, id: TurnCaptureId) => JSON.stringify([opening, id.entryId, id.runId, id.definitionId]);
const dataUrl = (base64: string) => `data:image/png;base64,${base64}`;

/**
 * The pictures of one editor's AI turns: each pair taken in turn, as the turns were kept, after the photographs
 * Insert's thumbnails asked for before it (the camera takes one at a time). Pairs are taken only for the opening the
 * turn was made in: a project closed, or another opened, drops what was still to take.
 */
export class TurnCaptures {
  private queue: TurnJob[] = [];
  /** The pairs still to take or being taken, by opening and pair. */
  private waiting = new Set<string>();
  /** The queue being worked through, while it is. */
  private pumping: Promise<void> | null = null;
  /** Counted up when the project closes: a pair being taken for an earlier count is let go. */
  private epoch = 0;
  /** How many pictures were taken, for tests. */
  captures = 0;

  constructor(
    private host: TurnCaptureHost,
    private kept = TURN_CAPTURES_KEPT
  ) {}

  /**
   * Take the pictures of a turn kept in `opening`: each of `components`, as `before` and as `after`. At most `kept`
   * pairs wait: the oldest beyond that are let go (they would be pruned once taken), and read as gone.
   */
  add(
    opening: string,
    turn: { entryId: string; runId: string; components: Array<{ id: string; name: string }>; before: ProjectState; after: ProjectState }
  ): void {
    for (const c of turn.components) {
      const job: TurnJob = {
        opening,
        entryId: turn.entryId,
        runId: turn.runId,
        definitionId: c.id,
        name: c.name,
        before: turn.before,
        after: turn.after
      };
      if (this.waiting.has(jobKey(opening, job))) continue;
      this.queue.push(job);
      this.waiting.add(jobKey(opening, job));
    }
    while (this.queue.length > this.kept) {
      const dropped = this.queue.shift()!;
      this.waiting.delete(jobKey(dropped.opening, dropped));
    }
    this.pump();
  }

  /** Let go of every pair still to take (the project closed): one being taken is kept only if it is still its opening's. */
  forget(): void {
    this.epoch++;
    this.queue = [];
    this.waiting.clear();
  }

  /** Whether the pair is still to take, or being taken, in `opening`. */
  pending(opening: string, id: TurnCaptureId): boolean {
    return this.waiting.has(jobKey(opening, id));
  }

  /** The pictures of each of a turn's `components` in `opening`, as kept in the project at `root`. */
  async read(
    root: string,
    opening: string,
    turn: { entryId: string; runId: string; components: Array<{ id: string; name: string }> }
  ): Promise<AiTurnCapture[]> {
    return Promise.all(
      turn.components.map(async (c): Promise<AiTurnCapture> => {
        const id = { entryId: turn.entryId, runId: turn.runId, definitionId: c.id };
        const named = { definitionId: c.id, name: c.name };
        if (this.pending(opening, id)) return { ...named, state: 'pending' };
        const r = await readTurnCapture(root, id).catch(() => null);
        // Taken meanwhile: kept now, or let go.
        if (!r && this.pending(opening, id)) return { ...named, state: 'pending' };
        if (!r) return { ...named, state: 'gone' };
        return 'failed' in r
          ? { ...named, state: 'failed', message: r.failed }
          : { ...named, state: 'ready', before: dataUrl(r.before), after: dataUrl(r.after) };
      })
    );
  }

  /** Resolves once every pair asked for so far is taken, or let go. */
  async settled(): Promise<void> {
    while (this.pumping) await this.pumping;
  }

  private pump(): void {
    if (this.pumping || !this.queue.length) return;
    const run = (async () => {
      // Begun once the turn that asked for them has finished its own work: nothing of the pictures runs inside it.
      await new Promise((resolve) => setImmediate(resolve));
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        try {
          await this.take(job, this.epoch);
        } catch {
          // A pair that could not be taken for a reason of the editor's own reads as gone; the next is taken.
        } finally {
          this.waiting.delete(jobKey(job.opening, job));
        }
      }
    })();
    this.pumping = run;
    void run.finally(() => {
      if (this.pumping === run) this.pumping = null;
      // A pair asked for as the last one finished, before the queue was let go of, is taken now.
      this.pump();
    });
  }

  /** Whether `job` is still wanted: its opening is the project's, and the project did not close since it began. */
  private still(job: TurnJob, epoch: number) {
    return this.epoch === epoch && this.host.current()?.opening === job.opening;
  }

  /** Take both pictures of `job` and keep them, or why they could not be taken. */
  private async take(job: TurnJob, epoch: number): Promise<void> {
    if (!this.still(job, epoch)) return;
    const keep = async (outcome: { before: string; after: string } | { failed: string }) => {
      const root = this.host.current()?.cacheRoot;
      if (!this.still(job, epoch) || !root) return;
      const record: TurnCaptureRecord = {
        entryId: job.entryId,
        runId: job.runId,
        definitionId: job.definitionId,
        name: job.name,
        ...outcome
      };
      await this.host.persist(root, record);
    };
    const specs = comparisonSpecs(job.before, job.after, job.definitionId);
    if ('error' in specs) return keep({ failed: specs.error });
    // A failure that may not be the component's own (the preview did not load, or stopped) is tried once more, both
    // pictures again, so the two are always taken by one preview server.
    let last = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const server = await this.host.server(() => this.still(job, epoch));
      if (!this.still(job, epoch)) return;
      if (!server) return keep({ failed: 'The preview was not running.' });
      const before = await this.shoot(server, job.before, specs.before);
      if (!this.still(job, epoch)) return;
      if (!before.ok && !before.transient) return keep({ failed: `Before the change: ${before.message}`.slice(0, MAX_MESSAGE) });
      const after = before.ok ? await this.shoot(server, job.after, specs.after) : before;
      if (!this.still(job, epoch)) return;
      if (!after.ok && !after.transient) return keep({ failed: `After the change: ${after.message}`.slice(0, MAX_MESSAGE) });
      if (before.ok && after.ok) return keep({ before: before.png.toString('base64'), after: after.png.toString('base64') });
      if (!before.ok) last = before.message;
      else if (!after.ok) last = after.message;
    }
    return keep({ failed: (last || 'The component could not be pictured.').slice(0, MAX_MESSAGE) });
  }

  /** One picture: the preview of `spec` made from `state`, photographed across the page's whole width, then released. */
  private async shoot(server: string, state: ProjectState, spec: ComponentPreviewSpec): Promise<CaptureResult> {
    const prepared = await this.host.prepare(state, spec);
    if (!prepared.ok) return { ok: false, message: prepared.message, transient: true };
    try {
      this.captures++;
      return await this.host.capture(server, prepared.path, 'view');
    } finally {
      this.host.release(prepared.key);
    }
  }
}
