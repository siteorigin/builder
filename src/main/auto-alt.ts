/**
 * Writing suggested alt text for new images automatically (#4269). An image the author adds while it is on, with no
 * words of its own, lands waiting for them (AssetRecord.altPending); this describes each waiting picture of the project
 * open, one at a time and never inside the import that added it, with the model the author turned it on for alone, and
 * gives the image the words, unchecked (#4263), with every use of it placed meanwhile that still has none.
 *
 * The words are folded into History (amendHistory), as an image's copies are, so Undo of the import takes them with it.
 * A picture whose suggestion the author wrote, changed or removed meanwhile no longer waits, and is left as it is
 * (asset.fillAlt's `pending` check, in the save's own turn). One the assistant has already described (#4267) only stops
 * waiting. Nothing is sent while the switch is off, AI features are off, or Settings would describe with another model.
 */
import type { DescribeImageResult, DescriberChoice, DescriberRoute } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord } from '@shared/types';
import { libraryAlt } from '@shared/asset-alt';
import { choiceIsRoute } from '@shared/auto-alt';
import { describeTarget, type DescribeTarget } from './image-describer';
import type { ProjectSession } from './project/session';

/** What the worker needs of a project session. */
export type AutoAltSession = Pick<ProjectSession, 'dir' | 'state' | 'activeRun' | 'readOnly' | 'apply'>;

export interface AutoAltDeps {
  /** The model the switch is on for while AI features are on, else null: read at once, before each step. */
  route(): DescriberRoute | null;
  /** The model that would describe a picture now (ImageDescriber.choose), which sends nothing. */
  choose(): Promise<DescriberChoice>;
  /** Describe `target` with `route` alone; `current` false before the picture is sent or once it is answered cancels it. */
  describe(target: DescribeTarget, route: DescriberRoute, signal: AbortSignal, current: () => boolean): Promise<DescribeImageResult>;
}

/** The label of the change that writes the words. */
export const AUTO_ALT_LABEL = 'Write alt text with AI';

interface Work {
  /** The session is still the one open, and not closing. */
  current: () => boolean;
  running: boolean;
  /** Asked again while it ran: it looks once more when it stops. */
  again: boolean;
  /** Pictures (`id:hash`) that could not be described in this opening: not tried again until it opens again. */
  failed: Set<string>;
  /** Pictures (`id:hash`) the assistant described (#4267), which are never described again. */
  described: Set<string>;
  /** Words written for a picture whose save an AI request held off: given once it ends, never described twice. */
  held: Map<string, string>;
  /** The description under way. */
  ctl: AbortController | null;
}

const sameRoute = (a: DescriberRoute | null, b: DescriberRoute | null) =>
  !!a && !!b && a.provider === b.provider && a.model === b.model && (a.server || undefined) === (b.server || undefined);

const keyOf = (a: Pick<AssetRecord, 'id' | 'hash'>) => `${a.id}:${a.hash}`;

export type AutoAlt = ReturnType<typeof createAutoAlt>;

export function createAutoAlt(deps: AutoAltDeps) {
  const work = new WeakMap<AutoAltSession, Work>();
  /** What the describer said when last asked: the switch takes new pictures only while it names the switch's model. */
  let choice: DescriberChoice | null = null;
  /** The session asked about last, so a describer that becomes available again looks at it. */
  let last: { s: AutoAltSession; current: () => boolean } | null = null;
  let asked = 0;

  const workOf = (s: AutoAltSession, current: () => boolean): Work => {
    let w = work.get(s);
    if (!w)
      work.set(s, (w = { current, running: false, again: false, failed: new Set(), described: new Set(), held: new Map(), ctl: null }));
    else w.current = current;
    return w;
  };

  /** Whether the switch takes new pictures now: on, and the describer last said it describes with the switch's model. */
  const accepting = () => choiceIsRoute(choice, deps.route());

  /** The describer's newest answer: once it names the switch's model, the project open is looked at again. */
  const heard = (answer: DescriberChoice) => {
    const was = accepting();
    choice = answer;
    if (!was && accepting() && last?.current()) {
      const w = workOf(last.s, last.current);
      // A picture that failed for want of a model may be described now.
      w.failed.clear();
      void pass(last.s, w);
    }
  };

  /** The next picture still waiting that this opening hasn't given up on. */
  const next = (s: AutoAltSession, w: Work): AssetRecord | undefined =>
    Object.values(s.state.assets.assets).find(
      (a) => a.kind === 'image' && a.altPending === true && !libraryAlt(a) && !w.failed.has(keyOf(a))
    );

  async function pass(s: AutoAltSession, w: Work): Promise<void> {
    if (w.running) {
      w.again = true;
      return;
    }
    w.running = true;
    try {
      for (;;) {
        // An AI request holding the project lets nothing else save: the pictures wait until it ends (History tells).
        if (!w.current() || s.readOnly || s.activeRun) return;
        const route = deps.route();
        if (!route || !choiceIsRoute(choice, route)) return;
        const a = next(s, w);
        if (!a) return;
        const key = keyOf(a);
        // Still the switch's model, the picture still the one waiting, and the project still the one open.
        const wanted = () =>
          w.current() &&
          sameRoute(deps.route(), route) &&
          s.state.assets.assets[a.id]?.altPending === true &&
          s.state.assets.assets[a.id]?.hash === a.hash;
        let alt = w.held.get(key);
        if (alt === undefined && w.described.has(key)) alt = '';
        if (alt === undefined) {
          const target = describeTarget(s.state, s.dir, { assetId: a.id });
          if (typeof target === 'string') {
            w.failed.add(key);
            continue;
          }
          const ctl = new AbortController();
          w.ctl = ctl;
          let r: DescribeImageResult;
          try {
            r = await deps.describe(target, route, ctl.signal, wanted);
          } finally {
            if (w.ctl === ctl) w.ctl = null;
          }
          if (!r.ok) {
            // Stopped (the switch turned off, the project closing): looked at again when it is asked to.
            if (r.reason === 'cancelled') return;
            w.failed.add(key);
            // The model can no longer describe: no picture is taken until it says it can again.
            if (r.reason === 'unavailable') {
              choice = { ok: false, unavailable: r.unavailable, message: r.message };
              return;
            }
            continue;
          }
          // The assistant described it meanwhile: it only stops waiting.
          alt = w.described.has(key) ? '' : r.description.kind === 'alt' ? r.description.text : '';
        }
        if (!wanted()) {
          w.held.delete(key);
          if (!w.current()) return;
          continue;
        }
        const op: EditOperation = { type: 'asset.fillAlt', assetId: a.id, hash: a.hash, alt, pending: true };
        const saved = await s.apply(
          { operations: [op] },
          {
            label: AUTO_ALT_LABEL,
            source: 'system',
            history: false,
            amendHistory: true,
            // The last moment the switch turned off or the project closing turns it away.
            guard: () =>
              w.current() && sameRoute(deps.route(), route) ? null : { code: 'CANCELLED', message: 'Canceled', recoverable: false }
          }
        );
        if (saved.ok) {
          w.held.delete(key);
          continue;
        }
        // An AI request began meanwhile: the words wait for it to end.
        if (saved.error?.code === 'BUSY') {
          w.held.set(key, alt);
          return;
        }
        if (saved.error?.code === 'CANCELLED') return;
        w.held.delete(key);
        w.failed.add(key);
      }
    } finally {
      w.running = false;
      if (w.again) {
        w.again = false;
        void pass(s, w);
      }
    }
  }

  return {
    accepting,
    /**
     * Ask the describer again which model it would use (Settings or a key changed, the app started), and look at the
     * project open once it names the switch's model. Only the newest answer counts.
     */
    async refresh(): Promise<void> {
      const n = ++asked;
      if (!deps.route()) {
        choice = null;
        return;
      }
      const answer = await deps.choose().catch((e: unknown): DescriberChoice => ({
        ok: false,
        unavailable: 'no-vision-model',
        message: e instanceof Error ? e.message : String(e)
      }));
      if (n !== asked) return;
      heard(answer);
    },
    /** What the describer said when the editor asked it (Settings, Write with AI): the newest answer, as refresh's. */
    heard(answer: DescriberChoice) {
      asked++;
      heard(answer);
    },
    /** Look at `s`'s waiting pictures (an import landed, History moved, an AI request ended, the project opened). */
    kick(s: AutoAltSession, current: () => boolean) {
      last = { s, current };
      void pass(s, workOf(s, current));
    },
    /** The assistant described this picture (#4267): it is never described again in this opening. */
    described(s: AutoAltSession, current: () => boolean, asset: Pick<AssetRecord, 'id' | 'hash'>) {
      workOf(s, current).described.add(keyOf(asset));
    },
    /** Stop the description under way for `s` (the switch turned off or moved to another model, AI features off). */
    stop(s: AutoAltSession | undefined = last?.s) {
      if (s) work.get(s)?.ctl?.abort();
    }
  };
}
