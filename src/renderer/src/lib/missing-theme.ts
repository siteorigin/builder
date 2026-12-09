/**
 * A project open read-only for want of its theme (#4993): what the theme catalogue offers it, the download of that
 * release, and the project's reopening for editing once it is installed, with no restart. One owner for the opening, so
 * the preview's card and Project health show the same download, and closing Project health never loses it.
 *
 * The main process chooses the release (the exact one the project pins, or a newer one in place of one that is gone)
 * and checks the project's pin again as it reopens; this only sequences the calls and says where they have got to.
 * Every reply is for the opening it was asked over: one that arrives once another is open is dropped.
 */
import type { DamagedProject } from '@shared/api';
import type { MissingThemeOffer, ThemeInstallProgress, ThemeInstallRequest, ThemeInstallResult } from '@catalogue/theme-catalogue';

/** The release offered, as the download names it. */
export type OfferedRelease = Extract<MissingThemeOffer, { state: 'offer' }>;

export type MissingThemeView =
  | { phase: 'checking' }
  | { phase: 'answer'; answer: MissingThemeOffer }
  | { phase: 'downloading'; offer: OfferedRelease; received: number; total: number; requestId: string }
  | { phase: 'installing'; offer: OfferedRelease }
  | { phase: 'reopening' }
  | { phase: 'failed'; message: string };

export interface MissingThemeDeps {
  offer(opening: string, check: boolean): Promise<MissingThemeOffer>;
  install(request: ThemeInstallRequest): Promise<ThemeInstallResult>;
  cancel(requestId: string): Promise<void> | void;
  reopen(opening: string): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }>;
  /** Listen for every install's progress; returns the unsubscribe. */
  onProgress(cb: (progress: ThemeInstallProgress) => void): () => void;
  /** Listen for the catalogue or the installed themes changing; returns the unsubscribe. */
  onThemesChanged(cb: () => void): () => void;
  /** A reopening found the project damaged: shown as any opening shows it. */
  damaged(damaged: DamagedProject, opening: string): void;
  newRequestId(): string;
}

export interface MissingTheme {
  /**
   * Ask about `opening` of the project `project` names (its folder and the release its theme lock pins), once: asking
   * again about the same opening of the same project does nothing. A download under way for that project, begun in an earlier opening of
   * it, carries on into this one and reopens it; one for another pin of the same folder does not.
   */
  ensure(opening: string, project: string): void;
  /** Ask again, checking the catalogue first when this launch has not reached it (Check again). */
  recheck(): void;
  download(): void;
  cancel(): void;
  reopen(): void;
  get(): MissingThemeView | null;
  /** The opening `get` is about. */
  opening(): string | null;
  subscribe(listener: () => void): () => void;
}

const busy = (v: MissingThemeView) => v.phase === 'downloading' || v.phase === 'installing' || v.phase === 'reopening';

export function createMissingTheme(deps: MissingThemeDeps): MissingTheme {
  let opening: string | null = null;
  /** The project `opening` names. */
  let folder: string | null = null;
  /** The downloads under way, by the project each is for, with where each has got to, until it ends. */
  const downloads = new Map<string, { view: MissingThemeView }>();
  let view: MissingThemeView | null = null;
  /** Names the latest question, so an earlier reply that lands after it is dropped. */
  let asked = 0;
  let listening: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const set = (next: MissingThemeView) => {
    view = next;
    for (const l of listeners) l();
  };

  function ask(check: boolean, quiet = false) {
    const at = opening;
    const project = folder;
    if (at === null) return;
    const mine = ++asked;
    // Refreshed quietly (the catalogue changed), what is shown stays until the answer comes.
    if (!quiet) set({ phase: 'checking' });
    // For the opening and the project (its pin) it was asked about, and no question asked since.
    const stale = () => at !== opening || project !== folder || mine !== asked || (view !== null && busy(view));
    void deps.offer(at, check).then(
      (answer) => {
        if (stale()) return;
        set({ phase: 'answer', answer });
      },
      (e: unknown) => {
        if (stale()) return;
        set({ phase: 'failed', message: (e as Error)?.message || String(e) });
      }
    );
  }

  async function reopenAt(at: string) {
    const project = folder;
    set({ phase: 'reopening' });
    const r = await deps.reopen(at).catch((e: unknown) => ({ ok: false, message: (e as Error)?.message || String(e) }) as const);
    // Reopened, the project is another opening: the editor shows that one. Nor is a reply for another pin shown.
    if (at !== opening || project !== folder || r.ok) return;
    if ('damaged' in r && r.damaged) deps.damaged(r.damaged, at);
    set({ phase: 'failed', message: r.message || 'The project could not be reopened.' });
  }

  return {
    ensure(next, at) {
      // The same opening whose pin changed on disk (and was read again) is asked about afresh.
      if (next === opening && at === folder) return;
      opening = next;
      folder = at;
      // The same project opened again while its theme downloads: what is shown is that download (a new object, so a
      // view that was showing another opening redraws).
      const carried = downloads.get(at);
      if (carried) {
        // A question still out for what was shown before is answered for nothing now.
        asked++;
        return set({ ...carried.view });
      }
      // The catalogue checked or the themes changed: a quiet look at what it offers now, never a check of the catalogue
      // (that would answer with another change, and loop while it fails).
      listening ??= deps.onThemesChanged(() => {
        if (opening !== null && view && !busy(view)) ask(false, true);
      });
      ask(true);
    },
    recheck() {
      if (view && busy(view)) return;
      ask(true);
    },
    download() {
      const at = folder;
      if (opening === null || at === null || view?.phase !== 'answer' || view.answer.state !== 'offer') return;
      const offer = view.answer;
      const requestId = deps.newRequestId();
      if (downloads.has(at)) return;
      const mine: { view: MissingThemeView } = { view: { phase: 'downloading', offer, received: 0, total: offer.size, requestId } };
      downloads.set(at, mine);
      // For the project it was asked for, in whichever opening of it is open now.
      const here = () => folder === at && opening !== null;
      const show = (next: MissingThemeView) => {
        mine.view = next;
        if (here()) set(next);
      };
      set(mine.view);
      const stop = deps.onProgress((p) => {
        if (p.requestId !== requestId) return;
        if (p.phase === 'installing') show({ phase: 'installing', offer });
        // Its first word, while it waits its turn, has no size yet: the catalogue's is the one to show.
        else show({ phase: 'downloading', offer, received: p.received, total: p.total || offer.size, requestId });
      });
      void deps
        .install({ requestId, theme: offer.theme, version: offer.version, digest: offer.digest })
        .catch((e: unknown): ThemeInstallResult => ({ ok: false, reason: 'failed', message: (e as Error)?.message || String(e) }))
        .then(async (r) => {
          stop();
          if (downloads.get(at) === mine) downloads.delete(at);
          if (!here()) return;
          if (r.ok) return reopenAt(opening!);
          // Canceled: what the catalogue offers now, which may have changed while it downloaded.
          if ('canceled' in r) return ask(false);
          set({ phase: 'failed', message: r.message });
        });
    },
    cancel() {
      if (view?.phase === 'downloading') void deps.cancel(view.requestId);
    },
    reopen() {
      if (opening === null || (view && busy(view))) return;
      void reopenAt(opening);
    },
    get: () => view,
    opening: () => opening,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
