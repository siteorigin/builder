/**
 * Installs and updates from the theme catalogue asked for in App settings › Themes (#4989, #4997), kept outside the
 * panel: closing Settings leaves one running in the main process, and opening Settings again shows how far it has got,
 * or why it failed. Each theme has at most one install or update under way, under a request ID of its own that its
 * progress and its Cancel name, and the last failure of each is kept until it is dismissed or the theme is installed
 * again. Several themes can be installed at once: the main process puts them in place one after another.
 *
 * An install asks for the theme only if it is missing (ThemeInstallRequest.ifMissing): one installed from a file while
 * it waited its turn is the one kept, with nothing downloaded. An update asks to replace an older release
 * (ThemeInstallRequest.update): one at its version or newer installed meanwhile is kept instead.
 *
 * No React and no store: the caller passes the API, so a test drives it.
 */
import type { ThemeInstallProgress, ThemeInstallRequest, ThemeInstallResult } from '@catalogue/theme-catalogue';

/** An install under way: the release asked for, and how far it has got (null until the first report). */
export interface CatalogueInstallRun {
  requestId: string;
  name: string;
  version: string;
  /** It updates an installed theme (#4997), rather than installing one that isn't. */
  update: boolean;
  progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'> | null;
  /** Cancel was asked for, and the install hasn't answered yet. */
  canceling: boolean;
}

/** Why an install failed, in words a person reads. */
export interface CatalogueInstallFailure {
  name: string;
  version: string;
  message: string;
  /** It was an update of an installed theme (#4997). */
  update: boolean;
}

/**
 * Every install under way and every failure not yet dismissed, by theme ID. Replaced, never changed, on each change.
 * Maps, so a theme whose ID names something every object has (`constructor`) is looked up as any other.
 */
export interface CatalogueInstallsState {
  running: ReadonlyMap<string, CatalogueInstallRun>;
  failed: ReadonlyMap<string, CatalogueInstallFailure>;
}

/** What the installs need of the API. */
export interface CatalogueInstallsApi {
  app: {
    installCatalogueTheme(request: ThemeInstallRequest): Promise<ThemeInstallResult>;
    cancelCatalogueThemeInstall(requestId: string): Promise<void>;
  };
  on(channel: 'packs:installProgress', cb: (progress: ThemeInstallProgress) => void): () => void;
}

/** A release to install, as the catalogue lists it: in place of an older one installed when `update` (#4997). */
export interface CatalogueInstallChoice {
  theme: string;
  name: string;
  version: string;
  digest: string;
  update?: boolean;
}

export interface CatalogueInstalls {
  get(): CatalogueInstallsState;
  subscribe(listener: () => void): () => void;
  /** Install `choice`, unless the theme has an install or update under way; resolves with what came of it. */
  install(choice: CatalogueInstallChoice): Promise<ThemeInstallResult | null>;
  /** Ask the theme's install under way to stop: it answers canceled until its release goes in place. */
  cancel(theme: string): Promise<void>;
  /** Forget the theme's last failure. */
  dismiss(theme: string): void;
}

const newRequestId = () => `settings-theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createCatalogueInstalls(api: CatalogueInstallsApi, options: { requestId?: () => string } = {}): CatalogueInstalls {
  const requestId = options.requestId ?? newRequestId;
  let state: CatalogueInstallsState = { running: new Map(), failed: new Map() };
  const listeners = new Set<() => void>();
  /** The progress listener, attached while any install runs. */
  let off: (() => void) | null = null;

  const set = (next: CatalogueInstallsState) => {
    state = next;
    for (const l of listeners) l();
  };
  const without = <T>(map: ReadonlyMap<string, T>, key: string): Map<string, T> => {
    const next = new Map(map);
    next.delete(key);
    return next;
  };
  const changeRun = (theme: string, id: string, change: (run: CatalogueInstallRun) => CatalogueInstallRun) => {
    const run = state.running.get(theme);
    if (run?.requestId === id) set({ ...state, running: new Map(state.running).set(theme, change(run)) });
  };
  const hear = (p: ThemeInstallProgress) => {
    const theme = [...state.running].find(([, run]) => run.requestId === p.requestId)?.[0];
    if (theme) changeRun(theme, p.requestId, (run) => ({ ...run, progress: { phase: p.phase, received: p.received, total: p.total } }));
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async install(choice) {
      const { theme, name, version, digest } = choice;
      const update = choice.update === true;
      if (state.running.has(theme)) return null;
      const id = requestId();
      // Taken before the request goes, so a second press never asks twice, and heard from before it is asked for.
      set({
        running: new Map(state.running).set(theme, { requestId: id, name, version, update, progress: null, canceling: false }),
        failed: without(state.failed, theme)
      });
      off ??= api.on('packs:installProgress', hear);
      let result: ThemeInstallResult;
      try {
        result = await api.app.installCatalogueTheme({
          requestId: id,
          theme,
          version,
          digest,
          ...(update ? { update: true } : { ifMissing: true })
        });
      } catch (e) {
        result = { ok: false, reason: 'failed', message: `${name} could not be ${update ? 'updated' : 'installed'}: ${errorText(e)}` };
      }
      const failed =
        !result.ok && !('canceled' in result)
          ? new Map(state.failed).set(theme, { name, version, update, message: result.message })
          : state.failed;
      set({ running: without(state.running, theme), failed });
      if (!state.running.size) {
        off?.();
        off = null;
      }
      return result;
    },
    async cancel(theme) {
      const run = state.running.get(theme);
      if (!run || run.canceling) return;
      changeRun(theme, run.requestId, (r) => ({ ...r, canceling: true }));
      try {
        await api.app.cancelCatalogueThemeInstall(run.requestId);
      } catch {
        // Not sent: the install goes on, and Cancel can be asked again.
        changeRun(theme, run.requestId, (r) => ({ ...r, canceling: false }));
      }
    },
    dismiss(theme) {
      if (state.failed.has(theme)) set({ ...state, failed: without(state.failed, theme) });
    }
  };
}
