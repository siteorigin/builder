/**
 * Writing suggested alt text for new images automatically (#4269). An image the author adds while it is on, with no
 * words of its own, lands waiting for them (AssetRecord.altPending) and is admitted here, in this opening, under the
 * model the switch names then. Each admitted picture is described one at a time, never inside the import that added it,
 * with that model alone, and given the words, unchecked (#4263), with every use of it placed meanwhile that has none.
 *
 * Only pictures admitted in this opening are ever sent: a project's own marker (one copied from elsewhere, or left by a
 * quit) sends nothing, and a picture admitted under one model is never sent to another. The words are folded into
 * History (amendHistory), as an image's copies are, so Undo of the import takes them with it. A picture whose suggestion
 * the author wrote, changed or removed meanwhile no longer waits, and is left as it is (asset.fillAlt's `pending` check,
 * in the save's own turn). One the assistant has already described (#4267) only stops waiting.
 */
import type { DescribeImageResult, DescriberChoice, DescriberRoute } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord } from '@shared/types';
import { libraryAlt } from '@shared/asset-alt';
import { choiceIsRoute, sameRoute } from '@shared/auto-alt';
import { describeTarget, type DescribeTarget } from './image-describer';
import type { ProjectSession } from './project/session';

/** What the worker needs of a project session. */
export type AutoAltSession = Pick<ProjectSession, 'dir' | 'state' | 'activeRun' | 'readOnly' | 'apply'>;

export interface AutoAltDeps {
  /** The model the switch is on for (as saved) while AI features are on, else null: read at once, before each step. */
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
  /**
   * The pictures (`id:hash`) this opening admitted, each with the model the switch named then: the only ones ever sent,
   * and only to it. A picture stops being admitted once it no longer waits, its file changes, or it can't be described.
   */
  admitted: Map<string, DescriberRoute>;
  /** Pictures (`id:hash`) the assistant described (#4267), which are never described again. */
  described: Set<string>;
  /** Words written for a picture whose save couldn't be made yet (an AI request, a conflict): given later, never described twice. */
  held: Map<string, string>;
  /** The description under way. */
  ctl: AbortController | null;
}

const keyOf = (a: Pick<AssetRecord, 'id' | 'hash'>) => `${a.id}:${a.hash}`;

export type AutoAlt = ReturnType<typeof createAutoAlt>;

export function createAutoAlt(deps: AutoAltDeps) {
  const work = new WeakMap<AutoAltSession, Work>();
  /** What the describer said when last asked: the switch takes new pictures only while it names the switch's model. */
  let choice: DescriberChoice | null = null;
  /** The session asked about last, so a describer that becomes available again looks at it. */
  let last: { s: AutoAltSession; current: () => boolean } | null = null;
  /** Each ask of the describer, numbered as it starts: only the newest one's answer counts. */
  let asked = 0;

  const workOf = (s: AutoAltSession, current: () => boolean): Work => {
    let w = work.get(s);
    if (!w)
      work.set(s, (w = { current, running: false, again: false, admitted: new Map(), described: new Set(), held: new Map(), ctl: null }));
    else w.current = current;
    return w;
  };

  /** Whether the switch takes new pictures now: on, and the describer last said it describes with the switch's model. */
  const accepting = () => choiceIsRoute(choice, deps.route());

  const assetOf = (s: AutoAltSession, id: string) => (Object.hasOwn(s.state.assets.assets, id) ? s.state.assets.assets[id] : undefined);
  const idOf = (key: string) => key.slice(0, key.lastIndexOf(':'));

  /** Let a picture go for good: it is not described in this opening. */
  const drop = (w: Work, key: string) => {
    w.admitted.delete(key);
    w.held.delete(key);
  };

  /**
   * Let go of admitted pictures that no longer wait: words of their own (written in the app or outside it), another
   * file, or the wait ended. One not in the library now (its import undone) stays admitted, for a Redo.
   */
  const settle = (s: AutoAltSession, w: Work) => {
    for (const key of [...w.admitted.keys()]) {
      const a = assetOf(s, idOf(key));
      if (a && (keyOf(a) !== key || a.altPending !== true || !!libraryAlt(a))) drop(w, key);
    }
  };

  /** The next admitted picture still waiting whose model is the switch's now. */
  const next = (s: AutoAltSession, w: Work, route: DescriberRoute): AssetRecord | undefined => {
    for (const [key, at] of w.admitted) {
      const a = assetOf(s, idOf(key));
      if (sameRoute(at, route) && a?.kind === 'image' && a.altPending === true && !libraryAlt(a) && keyOf(a) === key) return a;
    }
    return undefined;
  };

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
        settle(s, w);
        const a = next(s, w, route);
        if (!a) return;
        const key = keyOf(a);
        // Still the switch's model, the picture still admitted and waiting, and the project still the one open.
        const wanted = () => {
          const now = assetOf(s, a.id);
          return (
            w.current() &&
            sameRoute(deps.route(), route) &&
            w.admitted.has(key) &&
            now?.altPending === true &&
            now.hash === a.hash &&
            !libraryAlt(now)
          );
        };
        // The assistant's description comes first: a picture it described only stops waiting, whatever was held.
        let alt = w.described.has(key) ? '' : w.held.get(key);
        if (alt === undefined) {
          const target = describeTarget(s.state, s.dir, { assetId: a.id });
          if (typeof target === 'string') {
            drop(w, key);
            continue;
          }
          const ctl = new AbortController();
          w.ctl = ctl;
          // Which answer of the describer this description started under: an older failure never undoes a newer answer.
          const under = asked;
          let r: DescribeImageResult;
          try {
            // A picture the assistant describes meanwhile is never sent.
            r = await deps.describe(target, route, ctl.signal, () => wanted() && !w.described.has(key));
          } finally {
            if (w.ctl === ctl) w.ctl = null;
          }
          if (!r.ok) {
            // Stopped (the switch turned off, the project closing): looked at again when asked. One the assistant
            // described meanwhile stops waiting now.
            if (r.reason === 'cancelled') {
              if (w.described.has(key)) continue;
              return;
            }
            drop(w, key);
            // The model can no longer describe: no picture is taken, nor this one kept, until it says it can again.
            if (r.reason === 'unavailable' && under === asked) {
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
        let saved: Awaited<ReturnType<AutoAltSession['apply']>>;
        try {
          saved = await s.apply(
            { operations: [op] },
            {
              label: AUTO_ALT_LABEL,
              source: 'system',
              history: false,
              amendHistory: true,
              // The last moment the switch turned off, the project closing, or the picture no longer admitted (the
              // author wrote words and undid them meanwhile) turns it away.
              guard: () =>
                w.current() && sameRoute(deps.route(), route) && w.admitted.has(key)
                  ? null
                  : { code: 'CANCELLED', message: 'Canceled', recoverable: false }
            }
          );
        } catch {
          // The project couldn't be written (a full disk): the words wait for the next look, while it is admitted.
          if (w.admitted.has(key)) w.held.set(key, alt);
          return;
        }
        if (saved.ok) {
          // Its import undone just ahead of the save: the words wait for a Redo, so it is never sent twice.
          if (saved.results?.[0]?.skipped === 'removed') w.held.set(key, alt);
          else drop(w, key);
          continue;
        }
        // Turned away (the switch off, an AI request begun, the project changed on disk or in conflict): the words wait
        // for the next look, so the picture is never sent twice. One no longer admitted lets them go as it settles.
        if (
          saved.error?.code === 'CANCELLED' ||
          saved.error?.code === 'BUSY' ||
          saved.error?.code === 'CONFLICT' ||
          saved.error?.recoverable
        ) {
          if (w.admitted.has(key)) w.held.set(key, alt);
          return;
        }
        drop(w, key);
      }
    } finally {
      w.running = false;
      if (w.again) {
        w.again = false;
        void pass(s, w);
      }
    }
  }

  /** The describer's answer to ask number `n`: when it is the newest and names the switch's model, look again. */
  const heard = (n: number, answer: DescriberChoice) => {
    if (n !== asked) return;
    choice = answer;
    if (accepting() && last?.current()) void pass(last.s, workOf(last.s, last.current));
  };

  /** Ask the describer which model it would use now, numbered before it is asked, so an older answer never wins. */
  const ask = async (): Promise<DescriberChoice> => {
    const n = ++asked;
    const answer = await deps.choose().catch((e: unknown): DescriberChoice => ({
      ok: false,
      unavailable: 'no-vision-model',
      message: e instanceof Error ? e.message : String(e)
    }));
    heard(n, answer);
    return answer;
  };

  return {
    accepting,
    /** Which model would describe a picture now, for the editor (Settings, Write with AI) as for the switch. */
    ask,
    /** Ask the describer again after Settings or a key changed, or the app started: nothing while the switch is off. */
    async refresh(): Promise<void> {
      if (!deps.route()) {
        ++asked;
        choice = null;
        return;
      }
      await ask();
    },
    /** The model a picture added now is waiting for, while the switch takes new pictures, else null (it waits for none). */
    admitting(): DescriberRoute | null {
      return accepting() ? deps.route() : null;
    },

    /**
     * Pictures an import added waiting for words (`altPending`), under `route`, the model the switch named when the import
     * marked them (`admitting`): described with it alone, once the project can take them.
     */
    admit(s: AutoAltSession, current: () => boolean, assets: readonly AssetRecord[], route: DescriberRoute | null) {
      if (!route) return;
      const w = workOf(s, current);
      for (const a of assets) if (a.kind === 'image' && a.altPending === true) w.admitted.set(keyOf(a), route);
      last = { s, current };
      void pass(s, w);
    },
    /** Look at `s`'s admitted pictures (History moved, an AI request ended, the project changed on disk or opened). */
    kick(s: AutoAltSession, current: () => boolean) {
      last = { s, current };
      const w = workOf(s, current);
      // Settled as the change is heard: words written outside the app and removed again still end the wait.
      settle(s, w);
      void pass(s, w);
    },
    /** The assistant described this picture (#4267): it is never described again in this opening. */
    described(s: AutoAltSession, current: () => boolean, asset: Pick<AssetRecord, 'id' | 'hash'>) {
      workOf(s, current).described.add(keyOf(asset));
    },
    /** No future model change needs to revisit a closed project. Release both it and its current check. */
    detach(s: AutoAltSession) {
      if (last?.s === s) last = null;
      work.get(s)?.ctl?.abort();
    },
    /** Stop the description under way (the switch turned off or moved to another model, AI features off). */
    stop(s: AutoAltSession | undefined = last?.s) {
      if (s) work.get(s)?.ctl?.abort();
    }
  };
}
