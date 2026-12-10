/**
 * One artboard's live page preview of a branch's design (#5175), prepared on the preview server running now from the
 * branch's head or base (#5172) and kept up to date. It holds the preview's handle: the first preparation makes one,
 * and every later one (the head moved, another page chosen) is asked under it, so main replaces the page's files rather
 * than keeping both. Preparations go one at a time; what is asked meanwhile waits behind the one under way, and only
 * the latest of it is asked.
 *
 * The handle is let go of as the artboard goes (`dispose`) or the preview server it was prepared on stops (`reset`),
 * and a handle a reply brings back after that is let go of as it arrives, so no branch's files outlive the artboard
 * that showed them, whatever order the replies come back in.
 */
import type {
  BranchPagePreview,
  BranchPagePreviewRequest,
  BranchPreviewPage,
  BranchPreviewRefusal,
  BranchPreviewSource,
  SavedVersionPageInfo
} from '@shared/api';

/** What the loader asks of main: the two calls of `api.project` it uses, for the opening it was made in. */
export interface BranchPreviewCalls {
  prepare(request: BranchPagePreviewRequest, opening: string): Promise<BranchPagePreview>;
  release(handle: string, opening: string): Promise<void>;
}

/** What an artboard shows of its preview. */
export type BranchPreviewState =
  | { kind: 'preparing' }
  | { kind: 'shown'; key: string; path: string; stateRef: string; pageId: string; pages: SavedVersionPageInfo[] }
  | { kind: 'missing'; message: string; pages: SavedVersionPageInfo[] }
  | { kind: 'failed'; reason: BranchPreviewRefusal | 'error'; message: string };

export class BranchPreviewLoader {
  private handle: string | null = null;
  private page: BranchPreviewPage = null;
  private busy = false;
  private again = false;
  private disposed = false;
  /** Counts the preview servers it has prepared on: a reply prepared on one before the last is no use. */
  private era = 0;
  /** A handle main no longer knows was let go of, and asked again without one: once per run of them. */
  private renewed = false;
  state: BranchPreviewState = { kind: 'preparing' };

  constructor(
    private readonly source: BranchPreviewSource,
    private readonly opening: string,
    private readonly calls: BranchPreviewCalls,
    private readonly onState: (s: BranchPreviewState) => void
  ) {}

  /** Show `page` (null: the design's Home, else its first page). */
  show(page: BranchPreviewPage): void {
    this.page = page;
    this.ask();
  }

  /** Prepare the page shown again, for a head that may have moved: main answers with the same key when it hasn't. */
  refresh(): void {
    this.ask();
  }

  /**
   * The preview server stopped, or started again: what was prepared on it is gone, so its handle is let go of, and
   * the page is prepared afresh (once `show` or `refresh` asks again).
   */
  reset(): void {
    if (this.disposed) return;
    this.era++;
    this.let(this.handle);
    this.handle = null;
    this.again = false;
    this.set({ kind: 'preparing' });
  }

  /** The artboard went: its handle is let go of, now and as any reply still on its way arrives. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.let(this.handle);
    this.handle = null;
  }

  private ask(): void {
    if (this.disposed) return;
    if (this.busy) return void (this.again = true);
    this.busy = true;
    this.again = false;
    const era = this.era;
    const request: BranchPagePreviewRequest = { source: this.source, page: this.page, ...(this.handle ? { handle: this.handle } : {}) };
    if (this.state.kind !== 'shown') this.set({ kind: 'preparing' });
    void this.calls
      .prepare(request, this.opening)
      .then(
        (r) => this.answered(r, era),
        (e: unknown) => this.answered(null, era, e)
      )
      .finally(() => {
        this.busy = false;
        if (this.again && !this.disposed) this.ask();
      });
  }

  private answered(r: BranchPagePreview | null, era: number, error?: unknown): void {
    const handle = r && 'handle' in r && typeof r.handle === 'string' ? r.handle : null;
    // Gone, or prepared on a server that has stopped since: whatever it holds is let go of.
    if (this.disposed || era !== this.era) {
      if (handle && handle !== this.handle) this.let(handle);
      return;
    }
    if (!r) {
      this.fail('error', `The page could not be prepared: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (r.ok) {
      this.handle = r.handle;
      this.renewed = false;
      this.set({ kind: 'shown', key: r.key, path: r.path, stateRef: r.stateRef, pageId: r.pageId, pages: r.pages });
      return;
    }
    if (r.reason === 'page-missing') {
      this.handle = r.handle;
      this.renewed = false;
      this.set({ kind: 'missing', message: r.message, pages: r.pages });
      return;
    }
    // A handle main gave back keeps what it showed; none given back is no use any more.
    if (!handle) this.handle = null;
    // The handle was let go of in main (the preview stopped meanwhile): asked again once without one.
    if (r.reason === 'preview-gone' && !this.renewed) {
      this.renewed = true;
      this.again = true;
      return;
    }
    // A preparation that failed after one showed leaves that one shown, while main still holds it.
    if (handle && this.state.kind === 'shown') return;
    this.fail(r.reason, r.message);
  }

  private fail(reason: BranchPreviewRefusal | 'error', message: string): void {
    this.set({ kind: 'failed', reason, message });
  }

  private set(s: BranchPreviewState): void {
    this.state = s;
    if (!this.disposed) this.onState(s);
  }

  private let(handle: string | null): void {
    if (handle) void this.calls.release(handle, this.opening).catch(() => undefined);
  }
}
