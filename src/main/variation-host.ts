/**
 * Where a variation's run reaches its draft and that draft's preview (#5176, RunHost): the draft is compiled as it is
 * now, and each page measured is prepared from the draft alone as an isolated page on the one preview server
 * (ProjectLifecycle.prepareDraftPage), measured there against the draft (InspectTarget), never the canvas or the open
 * project. A page is prepared once for each state of the draft it is measured at, the widths measured together sharing
 * it, and its files go as soon as the draft moves on and nothing measures it any more, or as the run lets go of the
 * draft. Nothing else the live canvas's host offers is offered: no preview controls, component frames, libraries,
 * sources, endpoints, notes or review editions, so a variation's request reaches nothing outside its draft.
 */
import type { Diagnostic, InspectLayoutOptions } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { RunHost } from '@agent/orchestrator-shared';
import type { InspectTarget, LayoutRequest } from './layout-inspection';
import type { DraftSession } from './project/isolated-draft';

/** What a variation's host needs of the app: its compiler, its preview server and its layout inspector. */
export interface VariationHostDeps {
  /** The draft's site compiled, as the project's is (compileProject, with the compile workers). */
  compile(state: ProjectState): Promise<Diagnostic[]>;
  /** A page of the draft's site prepared as an isolated page of the preview server running now. */
  prepare(state: ProjectState, pageId: string): Promise<{ ok: true; key: string; path: string } | { ok: false; message: string }>;
  /** Its files removed again: resolves once they are gone. */
  release(key: string): Promise<void>;
  /** Whether a page prepared under `key` is still on the preview server (its files go when the server stops). */
  prepared(key: string): boolean;
  /** The preview server's address while it runs, else null. */
  previewUrl(): string | null;
  /** Measure a page at `target` (the layout inspector, with no wait for the canvas's preview to publish). */
  inspect(req: LayoutRequest, signal: AbortSignal, target: InspectTarget): Promise<unknown>;
  /** Whether the project the draft belongs to is still the one open, in the same opening. */
  live(): boolean;
}

/** Said of a measurement asked for once the project the variation belongs to is no longer open. */
const PROJECT_GONE = 'The project this request was working on is no longer open.';
/** Said of a measurement asked for once the variation's request has let go of its draft. */
const DRAFT_GONE = 'This variation’s request has ended, so its page was not measured.';

interface Prepared {
  made: Promise<{ ok: true; key: string; path: string } | { ok: false; message: string }>;
  /** Measurements reading it now: its files stay until the last is done. */
  readers: number;
  /** The draft has moved on from the state it shows: it goes once nothing reads it. */
  stale: boolean;
}

/** A variation run's host, and how to let go of everything it prepared (the run's draft included). */
export interface VariationHost {
  host: RunHost;
  /** Let go of the draft and every page prepared of it, once each measurement under way has ended. Once only. */
  dispose(): Promise<void>;
}

export function variationRunHost(draft: DraftSession, deps: VariationHostDeps): VariationHost {
  const pages = new Map<string, Prepared>();
  const stop = new AbortController();
  let measuring = 0;
  let idle: (() => void) | null = null;

  /** Removals of pages let go of, each until its files are gone: disposal waits for them all. */
  const removing = new Set<Promise<void>>();
  const drop = (key: string, p: Prepared) => {
    if (pages.get(key) === p) pages.delete(key);
    const gone: Promise<void> = p.made
      .then((m) => (m.ok ? deps.release(m.key) : undefined))
      .catch(() => undefined)
      .finally(() => removing.delete(gone));
    removing.add(gone);
  };
  // The draft moved on: each page of an earlier state goes once nothing measures it.
  const unhear = draft.onChange(() => {
    for (const [key, p] of [...pages]) {
      p.stale = true;
      if (!p.readers) drop(key, p);
    }
  });

  const inspectLayout = async (pageId: string, width: number, opts: InspectLayoutOptions = {}): Promise<unknown> => {
    if (!deps.live()) return { error: PROJECT_GONE };
    if (stop.signal.aborted || draft.gone) return { error: DRAFT_GONE };
    // A variation's pages are measured from its draft as it is now; its posts and archives are not prepared on their own.
    const state = draft.state;
    const revision = draft.revision;
    // A post or an archive is laid out by its page template, which a variation's page view leaves out: said, so the
    // request measures one of its pages instead.
    if (!Object.hasOwn(state.pages, pageId))
      return {
        error:
          'Only a variation’s own pages can be measured while it is tried: its posts and archives are measured once it is opened. Measure one of its pages instead.'
      };
    const key = `${revision}\u0000${pageId}`;
    let p = pages.get(key);
    // One prepared before the preview server restarted went with it: it is prepared again.
    if (p && !p.readers) {
      const was = await p.made.catch(() => null);
      if (pages.get(key) === p && was?.ok && !deps.prepared(was.key)) drop(key, p);
    }
    p = pages.get(key);
    if (!p) {
      p = { made: deps.prepare(state, pageId), readers: 0, stale: false };
      pages.set(key, p);
    }
    const held = p;
    held.readers++;
    measuring++;
    try {
      const made = await held.made.catch((e: unknown) => ({
        ok: false as const,
        message: `The variation’s page could not be prepared: ${e instanceof Error ? e.message : String(e)}`
      }));
      // One that could not be prepared is not kept: the next measurement prepares it again.
      if (!made.ok) {
        if (pages.get(key) === held) pages.delete(key);
        return { error: made.message };
      }
      if (stop.signal.aborted || draft.gone) return { error: DRAFT_GONE };
      const server = deps.previewUrl();
      if (!server) return { error: 'The preview is not running.' };
      const report = await deps.inspect(
        {
          requestId: Math.random().toString(36).slice(2),
          pageId,
          width,
          ...(opts.targets ? { targets: opts.targets } : {}),
          ...(opts.focus ? { focus: opts.focus } : {}),
          ...(opts.scheme ? { scheme: opts.scheme } : {})
        },
        stop.signal,
        { state: () => state, pageUrl: () => (deps.previewUrl() ? `${deps.previewUrl()}${made.path}` : null) }
      );
      // The state of the draft the page was made from: a check of the draft as it is now trusts only that one.
      return report && typeof report === 'object' && !(report as { error?: unknown }).error
        ? { ...report, previewRevision: revision }
        : report;
    } finally {
      held.readers--;
      if (held.stale && !held.readers) drop(key, held);
      measuring--;
      if (!measuring) idle?.();
    }
  };

  const host: RunHost = {
    session: draft,
    compileAll: () => (deps.live() && !draft.gone ? deps.compile(draft.state) : Promise.resolve([])),
    inspectLayout
  };

  let disposed: Promise<void> | null = null;
  return {
    host,
    dispose() {
      disposed ??= (async () => {
        stop.abort();
        unhear();
        draft.release();
        // Each measurement under way ends at once (its signal); its page goes once it has.
        if (measuring) await new Promise<void>((r) => (idle = r));
        for (const [key, p] of [...pages]) drop(key, p);
        while (removing.size) await Promise.allSettled([...removing]);
      })();
      return disposed;
    }
  };
}
