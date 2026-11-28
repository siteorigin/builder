/**
 * When a project's page is pictured for its next opening, and when a picture kept for it may be shown (#1766).
 *
 * The editor says which page its frame shows once that page has settled (after it opens, after an edit lands in it,
 * after a switch to another page, a resize or a zoom), and the page is pictured from the running preview as the frame
 * shows it, one picture at a time, the latest asked for. A picture is kept only when nothing changed while it was
 * taken: the same opening, the same revision, the same preview, and the same files on disk before and after. It is
 * kept with what it was rendered from (main/kept-page-inputs), so it says itself when it no longer is the page.
 *
 * Closing waits a moment for a picture under way, or one asked for and not begun, then lets it go: the next opening
 * then shows the outline rather than a page from before the last change. A project opening has its kept picture
 * checked against its files while it is read, never holding it up: a check not done by the time the editor is given
 * the project shows the outline.
 */
import type { ProjectState } from '@shared/types';
import { sameKeptFrame, type KeptFrame, type KeptPageInfo } from '@shared/kept-page';
import type { KeptShot } from './kept-page-shot';
import type { KeptPageStore, KeptRecord } from './kept-page-store';
import { inputsUnchanged, type KeptInputs } from './kept-page-inputs';
import type { ExportHashes } from './export';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

/** What the open project offers a picture: its folder, this opening of it, its revision and its documents. */
export interface KeptProject {
  dir: string;
  opening: string;
  revision: number;
  state: ProjectState;
  /** The stamps the file reads are trusted under (ProjectSession.settleMs). */
  settleMs: number;
  /** The hashes its last pass over the files took, by absolute path, shared with the export's (projectInventory). */
  hashes: ExportHashes;
}

export interface KeptPagesHost {
  /** The project open now, while its pages may be kept: a local, writable project previewed from its own folder. */
  current(): KeptProject | null;
  /** The preview's address while it is ready. */
  previewServer(): string | null;
  /** Wait for every write queued, and for the preview to have published the project as it is; false when it has not in time. */
  settle(): Promise<boolean>;
  shoot(server: string, route: string, frame: KeptFrame, signal: AbortSignal): Promise<KeptShot>;
  inputs(dir: string, hashes: ExportHashes, settleMs: number): Promise<{ fingerprint: string; inputs: KeptInputs }>;
  /** The app's build and theme packs (buildIdentity). */
  build(): string;
  /** Told what became of each picture, for the app's trace. */
  trace?(message: string): void;
}

/** How long a close waits for a picture under way, or asked for and not begun. */
export const KEPT_CLOSE_MS = 1000;
/** How long after the editor's word a picture is begun, so a quick run of them is one picture. */
const KEPT_DELAY_MS = 250;
/** How recently a check must have begun for an opening to take it: one begun for an earlier attempt (a trust prompt, an open that failed) is begun again. */
const CHECK_FRESH_MS = 2000;

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** A check of a kept picture begun for an opening: when, the record it found unchanged, and its answer. */
interface KeptCheck {
  at: number;
  record: KeptRecord | null;
  run: Promise<KeptPageInfo | null>;
}

export class KeptPages {
  private wanted: { opening: string; frame: KeptFrame } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private job: { run: Promise<void>; abort: AbortController } | null = null;
  /** Open-time checks under way or done, by folder, until the opening takes its result. */
  private checks = new Map<string, KeptCheck>();

  constructor(
    private readonly host: KeptPagesHost,
    private readonly store: KeptPageStore
  ) {}

  /** The editor's frame shows `frame` in `opening`, settled: picture it, unless the picture kept is of it already. */
  want(opening: string, frame: KeptFrame) {
    const cur = this.host.current();
    if (!cur || cur.opening !== opening || !this.route(cur.state, frame)) return;
    this.wanted = { opening, frame };
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.next();
    }, KEPT_DELAY_MS);
  }

  /** Whether `frame` names a page of `state` at its own address. */
  private route(state: ProjectState, frame: KeptFrame): boolean {
    return Object.hasOwn(state.pages, frame.pageId) && state.pages[frame.pageId].route === frame.route;
  }

  /** Begin the picture asked for, once the one under way is done. */
  private next() {
    if (this.job || !this.wanted) return;
    const wanted = this.wanted;
    this.wanted = null;
    const abort = new AbortController();
    const run = this.take(wanted.opening, wanted.frame, abort.signal)
      .catch((e: unknown) => this.host.trace?.(`not kept: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        if (this.job?.run === run) this.job = null;
        if (!abort.signal.aborted) this.next();
      });
    this.job = { run, abort };
  }

  private async take(opening: string, frame: KeptFrame, signal: AbortSignal): Promise<void> {
    const still = (cur: KeptProject | null): cur is KeptProject => !signal.aborted && !!cur && cur.opening === opening && this.route(cur.state, frame);
    let cur = this.host.current();
    if (!still(cur)) return;
    if (!(await this.host.settle())) return this.host.trace?.('not kept: the preview had not published the project');
    cur = this.host.current();
    const server = this.host.previewServer();
    if (!still(cur) || !server) return;
    const { dir, revision } = cur;
    const build = this.host.build();
    const before = await this.host.inputs(dir, cur.hashes, cur.settleMs);
    if (signal.aborted) return;
    const kept = await this.store.record(dir);
    // Nothing changed since the picture kept was taken: it is the page still, and the last used.
    if (kept && kept.build === build && kept.fingerprint === before.fingerprint && sameKeptFrame(kept.page, frame)) return this.store.touch(dir);
    const shot = await this.host.shoot(server, frame.route, frame, signal);
    if (!shot.ok) return this.host.trace?.(`not kept: ${shot.why}`);
    const now = this.host.current();
    if (!still(now) || now.revision !== revision || this.host.previewServer() !== server) return this.host.trace?.('not kept: the project changed while it was pictured');
    const after = await this.host.inputs(dir, now.hashes, now.settleMs);
    if (signal.aborted || after.fingerprint !== before.fingerprint) return this.host.trace?.('not kept: the project’s files changed while it was pictured');
    const page: KeptPageInfo = { ...frame, token: sha256(shot.picture), pixelWidth: shot.pixelWidth, pixelHeight: shot.pixelHeight };
    await this.store.write({ dir, page, format: shot.format, build, fingerprint: after.fingerprint, inputs: after.inputs }, shot.picture);
    this.host.trace?.(`kept ${frame.route} at ${frame.width}×${frame.height} ×${frame.scale.toFixed(3)} ${frame.scheme}: ${shot.picture.length} bytes`);
  }

  /** The project is closing: a picture under way, or asked for, gets `ms` to be taken, then is let go. */
  async flush(ms = KEPT_CLOSE_MS): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.next();
    }
    const job = this.job;
    if (!job) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([job.run, new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
    this.stop();
  }

  /**
   * Let go of every picture asked for or under way, and of every check not taken (the project closed): one begun while
   * it was open answers for files it may have changed since, so the next opening checks again.
   */
  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.wanted = null;
    this.job?.abort.abort();
    this.job = null;
    this.checks.clear();
  }

  /**
   * The picture kept for the project at `dir`, when it was rendered by this build from the files the folder holds now.
   * Begun as soon as an opening of `dir` is asked for (the editor's `peek`, the open itself), and shared by both.
   */
  check(dir: string, settleMs: number): Promise<KeptPageInfo | null> {
    const had = this.checks.get(dir);
    if (had && Date.now() - had.at < CHECK_FRESH_MS) return had.run;
    const check: KeptCheck = { at: Date.now(), record: null, run: Promise.resolve(null) };
    check.run = (async () => {
      const r = await this.store.record(dir);
      if (!r || r.build !== this.host.build()) return null;
      if (!(await inputsUnchanged(dir, r.inputs, { settleMs }))) return null;
      check.record = r;
      return r.page;
    })().catch(() => null);
    this.checks.set(dir, check);
    return check.run;
  }

  /**
   * The result of the check of `dir` begun for this opening, when it is done by now (never waited for), and forget the
   * check: the next opening checks again. Its unchanged files' hashes go into `hashes`, so this opening's first picture
   * reads none of them again.
   */
  async taken(dir: string, hashes: ExportHashes): Promise<KeptPageInfo | null> {
    const check = this.checks.get(dir);
    this.checks.delete(dir);
    if (!check) return null;
    const done = await Promise.race([check.run, Promise.resolve(undefined)]);
    if (!done) return null;
    const record = check.record;
    if (record) {
      for (const [rel, input] of Object.entries(record.inputs)) if (input.trusted && input.stamp && input.hash !== '-') hashes.set(join(dir, ...rel.split('/')), { stamp: input.stamp, hash: input.hash });
      void this.store.touch(dir);
    }
    return done;
  }

  /** The picture kept for `dir`, as it is on disk: what the editor decodes while the project opens, shown only if the check passes. */
  async peek(dir: string, settleMs: number): Promise<{ token: string; format: 'png' | 'jpeg'; bytes: Buffer } | null> {
    void this.check(dir, settleMs);
    const r = await this.store.record(dir);
    if (!r) return null;
    const bytes = await this.store.picture(r);
    return bytes ? { token: r.page.token, format: r.format, bytes } : null;
  }

  /** Forget a check begun for an opening that never came (the open failed or was called off). */
  forget(dir: string) {
    this.checks.delete(dir);
  }
}
