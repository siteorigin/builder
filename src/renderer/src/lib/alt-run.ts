/**
 * A run that writes alt text with AI for many library images at once (#4266): one image after another, through the
 * same describer Write with AI uses, keeping to the model the author was told of before it started. It lives beside the
 * project, not in a panel or dialog, so it keeps going while the author works elsewhere, and its results wait in one
 * review. Cancelling stops what is under way and keeps what is done. Nothing is written until the author applies the
 * review; an image removed, given a suggestion, or given a new file meanwhile is left as the author has it.
 *
 * Plain logic with what it reads and sends handed in, so it is tested without the editor; lib/alt-run-app.ts binds it
 * to the app.
 */
import { createStore } from 'zustand/vanilla';
import type { DescribeImageRequest, DescribeImageResult, DescriberRoute, ProviderId } from '@shared/api';
import type { AssetRecord } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { libraryAlt } from '@shared/asset-alt';

/** Why an image is left as the author has it: gone from the library, given a suggestion meanwhile, or given a new file. */
export type AltRunLeft = 'removed' | 'described' | 'changed';

export type AltRunRowState =
  | { kind: 'queued' }
  | { kind: 'working' }
  /** Written: `draft` is the text as the author has edited it; `decision` is theirs. */
  | { kind: 'alt'; text: string; draft: string; decision: 'accept' | 'discard' | null }
  /** The describer found it decorative: offered only, nothing is set for it. */
  | { kind: 'decorative' }
  | { kind: 'failed'; message: string }
  | { kind: 'left'; why: AltRunLeft };

export interface AltRunRow {
  assetId: string;
  /** The file described: an image given another file meanwhile is described again, never filled with the old one's text. */
  hash?: string;
  state: AltRunRowState;
}

export interface AltRun {
  id: string;
  /** The project opening it belongs to: another one ends it. */
  opening: string;
  /** The model the author was told of, which alone describes the pictures, and a local model's server. */
  provider: ProviderId;
  model: string;
  server?: string;
  /** The model's and provider's names, as the author was told them. */
  label?: string;
  providerName?: string;
  rows: AltRunRow[];
  /** Pictures are still being described. */
  running: boolean;
  /** Why the run stopped before describing every image (no model can describe them now). */
  stopped?: string;
}

export interface AltRunDeps {
  describe(request: DescribeImageRequest): Promise<DescribeImageResult>;
  cancel(requestId: string): unknown;
  /** The project open now: its opening, and its library. */
  now(): { opening: string | null; assets: Readonly<Record<string, AssetRecord>> };
  newId(): string;
}

export const CANCELED_MESSAGE = 'Canceled before it was described.';
const STOPPED_MESSAGE = 'Stopped before it was described.';

/** Whether a row's image is still one the run may write for, as the library has it now; or why not. */
export function leftWhy(row: Pick<AltRunRow, 'assetId' | 'hash'>, assets: Readonly<Record<string, AssetRecord>>): AltRunLeft | null {
  const a = Object.hasOwn(assets, row.assetId) ? assets[row.assetId] : undefined;
  if (a?.kind !== 'image') return 'removed';
  if (libraryAlt(a)) return 'described';
  return row.hash !== undefined && a.hash !== row.hash ? 'changed' : null;
}

/** A written row whose image's file changed after it was described: its text is of the old picture. */
const retryable = (r: AltRunRow, assets: Readonly<Record<string, AssetRecord>>) =>
  r.state.kind === 'alt' && leftWhy(r, assets) === 'changed';

/** The library images a run can describe: pictures with no suggested alt text, in the library's order. */
export function undescribedImages(assets: Readonly<Record<string, AssetRecord>>): AssetRecord[] {
  return Object.values(assets).filter((a) => a.kind === 'image' && !libraryAlt(a));
}

export function createAltRunner(deps: AltRunDeps) {
  const store = createStore<{ run: AltRun | null }>(() => ({ run: null }));
  /** The request under way, which Cancel stops. */
  let active: string | null = null;
  /** The loop describing now: one stopped by Cancel and started again by Retry never carries on beside the new one. */
  let loops = 0;

  const current = (id: string) => {
    const run = store.getState().run;
    return run && run.id === id ? run : null;
  };
  const update = (id: string, change: (run: AltRun) => AltRun) => {
    const run = current(id);
    if (run) store.setState({ run: change(run) });
  };
  const setRow = (id: string, assetId: string, state: AltRunRowState) =>
    update(id, (run) => ({
      ...run,
      rows: run.rows.map((r) => (r.assetId === assetId ? { ...r, state } : r))
    }));

  const begin = (id: string) => {
    const n = ++loops;
    void loop(id, n);
  };

  async function loop(id: string, n: number): Promise<void> {
    for (;;) {
      const run = current(id);
      if (!run?.running || n !== loops) return;
      const row = run.rows.find((r) => r.state.kind === 'queued');
      if (!row) return update(id, (r) => ({ ...r, running: false }));
      const now = deps.now();
      if (now.opening !== run.opening) return;
      const left = leftWhy(row, now.assets);
      if (left) {
        setRow(id, row.assetId, { kind: 'left', why: left });
        continue;
      }
      const requestId = deps.newId();
      active = requestId;
      setRow(id, row.assetId, { kind: 'working' });
      let r: DescribeImageResult;
      try {
        const route: DescriberRoute = { provider: run.provider, model: run.model, ...(run.server ? { server: run.server } : {}) };
        r = await deps.describe({ requestId, opening: run.opening, assetId: row.assetId, route });
      } catch (e) {
        r = { ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e) };
      }
      if (active === requestId) active = null;
      const after = current(id);
      // Cancelled, or another run or project meanwhile: what it said is about a run that is over.
      if (!after?.running || n !== loops || after.rows.find((x) => x.assetId === row.assetId)?.state.kind !== 'working') return;
      // Removed, described by the author, or given another file while it was described: left as the author has it.
      const leftNow = leftWhy(row, deps.now().assets);
      if (leftNow) {
        setRow(id, row.assetId, { kind: 'left', why: leftNow });
        continue;
      }
      if (r.ok) {
        setRow(
          id,
          row.assetId,
          r.description.kind === 'decorative'
            ? { kind: 'decorative' }
            : { kind: 'alt', text: r.description.text, draft: r.description.text, decision: null }
        );
        continue;
      }
      setRow(id, row.assetId, { kind: 'failed', message: r.reason === 'cancelled' ? STOPPED_MESSAGE : r.message });
      // No model can describe pictures now (AI turned off, the key removed, Settings changed): the rest would fail alike.
      if (r.reason === 'unavailable')
        return update(id, (x) => ({
          ...x,
          running: false,
          stopped: r.message,
          rows: x.rows.map((y) => (y.state.kind === 'queued' ? { ...y, state: { kind: 'failed', message: r.message } } : y))
        }));
    }
  }

  const stopActive = () => {
    const id = active;
    active = null;
    if (id) void deps.cancel(id);
  };

  return {
    store,
    get run() {
      return store.getState().run;
    },
    /**
     * Start describing `assetIds` (pictures with no suggestion) with `choice`, the model the author was told of. Refused
     * (false) while another run is describing.
     */
    start(opening: string, assetIds: readonly string[], choice: DescriberRoute & { label?: string; providerName?: string }): boolean {
      if (store.getState().run?.running) return false;
      const assets = deps.now().assets;
      const rows = [...new Set(assetIds)].map((assetId): AltRunRow => ({
        assetId,
        hash: Object.hasOwn(assets, assetId) ? assets[assetId].hash : undefined,
        state: { kind: 'queued' }
      }));
      if (!rows.length) return false;
      const id = deps.newId();
      const { provider, model, server, label, providerName } = choice;
      store.setState({
        run: {
          id,
          opening,
          provider,
          model,
          ...(server ? { server } : {}),
          ...(label ? { label } : {}),
          ...(providerName ? { providerName } : {}),
          rows,
          running: true
        }
      });
      begin(id);
      return true;
    },
    /** Stop describing: what is done stays for the review, and what isn't is listed as canceled, to retry. */
    cancel() {
      const run = store.getState().run;
      if (!run?.running) return;
      stopActive();
      loops++;
      store.setState({
        run: {
          ...run,
          running: false,
          rows: run.rows.map((r) =>
            r.state.kind === 'queued' || r.state.kind === 'working' ? { ...r, state: { kind: 'failed', message: CANCELED_MESSAGE } } : r
          )
        }
      });
    },
    /**
     * Describe again the images that couldn't be (`assetIds`, or every one), each as the library has it now; and one
     * whose file changed after it was described only when named, so a text the author is editing is never lost to it.
     */
    retry(assetIds?: readonly string[]) {
      const run = store.getState().run;
      if (!run) return;
      const assets = deps.now().assets;
      const again = (r: AltRunRow) =>
        r.state.kind === 'failed'
          ? !assetIds || assetIds.includes(r.assetId)
          : !!assetIds?.includes(r.assetId) && ((r.state.kind === 'left' && r.state.why === 'changed') || retryable(r, assets));
      if (!run.rows.some(again)) return;
      const next: AltRun = {
        ...run,
        running: true,
        stopped: undefined,
        rows: run.rows.map((r) =>
          again(r) ? { ...r, hash: Object.hasOwn(assets, r.assetId) ? assets[r.assetId].hash : r.hash, state: { kind: 'queued' } } : r
        )
      };
      store.setState({ run: next });
      // A run still describing picks them up as it goes.
      if (!run.running) begin(run.id);
    },
    /** The author's own words for an image's text. */
    edit(assetId: string, draft: string) {
      const run = store.getState().run;
      if (!run) return;
      store.setState({
        run: {
          ...run,
          rows: run.rows.map((r) => (r.assetId === assetId && r.state.kind === 'alt' ? { ...r, state: { ...r.state, draft } } : r))
        }
      });
    },
    /** Accept or discard an image's text, or every written one's (`assetId` left out), or undo that choice (null). */
    decide(decision: 'accept' | 'discard' | null, assetId?: string) {
      const run = store.getState().run;
      if (!run) return;
      store.setState({
        run: {
          ...run,
          rows: run.rows.map((r) =>
            r.state.kind === 'alt' && (assetId === undefined || r.assetId === assetId) ? { ...r, state: { ...r.state, decision } } : r
          )
        }
      });
    },
    /** The edit the accepted text makes, one operation per image still missing a suggestion: applied as one change. */
    operations(): EditOperation[] {
      const run = store.getState().run;
      if (!run) return [];
      const assets = deps.now().assets;
      return run.rows.flatMap((r) =>
        r.state.kind === 'alt' && r.state.decision === 'accept' && r.state.draft.trim() && !leftWhy(r, assets)
          ? [{ type: 'asset.fillAlt' as const, assetId: r.assetId, alt: r.state.draft.trim(), ...(r.hash ? { hash: r.hash } : {}) }]
          : []
      );
    },
    /**
     * The accepted text was applied (`results`, one for each of `ops`): those images leave the review, as do discarded
     * ones and decorative verdicts, which are done with. One the edit left as it was says why.
     */
    applied(ops: readonly EditOperation[], results: ReadonlyArray<Record<string, unknown> | undefined>) {
      const run = store.getState().run;
      if (!run) return;
      const skipped = new Map<string, AltRunLeft>();
      const done = new Set<string>();
      ops.forEach((op, i) => {
        if (op.type !== 'asset.fillAlt') return;
        const why = results[i]?.skipped;
        if (why === 'removed' || why === 'described' || why === 'changed') skipped.set(op.assetId, why);
        else done.add(op.assetId);
      });
      const rows = run.rows.flatMap((r): AltRunRow[] => {
        const why = skipped.get(r.assetId);
        if (why) return [{ ...r, state: { kind: 'left', why } }];
        if (done.has(r.assetId) || r.state.kind === 'decorative' || (r.state.kind === 'alt' && r.state.decision === 'discard')) return [];
        return [r];
      });
      store.setState({ run: { ...run, rows } });
    },
    /** End the run: anything under way stops, and the review is gone. */
    clear() {
      stopActive();
      loops++;
      store.setState({ run: null });
    },
    /** The project open now is `opening`: a run of another one ends. */
    follow(opening: string | null) {
      const run = store.getState().run;
      if (run && run.opening !== opening) this.clear();
    }
  };
}

export type AltRunner = ReturnType<typeof createAltRunner>;
