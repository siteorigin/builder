import type { ExportedForms, FirstStepsOutcome, VisitorActionRecord } from '@shared/first-steps';
import type { ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { scheduleClock } from '@shared/generation-day';
import {
  practisedGoal,
  visitorConfirmable,
  visitorPrints,
  visitorRoute,
  type PreviewAt,
  type VisitorHost,
  type VisitorRoute
} from '@pipeline/visitor-action';
import { getState, saveLocal, setState } from '../store';

/**
 * Get started's route to the site's main visitor action (#5878), as the editor keeps it: worked out once for each
 * change of the project, its record or its host, however many parts of the editor read it, and changed in the project's
 * workspace file alone. Nothing here sends a form.
 */

/** The host the project publishes to, as its publish status last said. */
export function visitorHostOf(snap: Pick<ProjectSnapshot, 'publishStatus'> | null | undefined): VisitorHost | null {
  const t = snap?.publishStatus?.hostTarget;
  return t ? { provider: t.provider, ...(t.url ? { url: t.url } : {}), ...(t.checkFailed ? { checkFailed: t.checkFailed } : {}) } : null;
}

let last: { args: unknown[]; route: VisitorRoute } | null = null;

/** The route for these, the last one worked out again when nothing it reads changed, a scheduled entry's time included (a walk of every form on the site). */
export function routeFor(
  state: ProjectState,
  record: VisitorActionRecord | undefined,
  outcome: FirstStepsOutcome | undefined,
  host: VisitorHost | null,
  exported: ExportedForms | undefined
): VisitorRoute {
  const args = [
    state,
    record,
    outcome,
    host?.provider,
    host?.url,
    host?.checkFailed,
    exported?.contact,
    exported?.signup,
    exported?.host,
    exported?.reach?.join(),
    scheduleClock(state)
  ];
  if (last && last.args.every((a, i) => a === args[i])) return last.route;
  const route = visitorRoute(state, record, outcome, host, exported);
  last = { args, route };
  return route;
}

/** The route for the open project, or null without a Get started record. */
export function currentRoute(): VisitorRoute | null {
  const s = getState();
  const r = s.firstSteps;
  const state = s.snapshot?.state;
  return r && state ? routeFor(state, r.visitor, r.outcome, visitorHostOf(s.snapshot), s.snapshot?.exportedForms) : null;
}

/** Change the visitor action's record, in the editor and the project's workspace file. */
export function updateVisitor(patch: Partial<VisitorActionRecord>) {
  const now = getState().firstSteps;
  if (!now) return;
  const visitor = { ...now.visitor, ...patch };
  for (const k of Object.keys(visitor) as Array<keyof VisitorActionRecord>) if (visitor[k] === undefined) delete visitor[k];
  const next = { ...now, visitor };
  setState({ firstSteps: next });
  saveLocal({ firstSteps: next });
}

const without = (map: Record<string, string> = {}, key: string) => Object.fromEntries(Object.entries(map).filter(([k]) => k !== key));

let lastLive: { state: ProjectState; provider: string; prints: Partial<Record<string, string>> } | null = null;

/**
 * The host is up to date with the project (its publish status says `live`, with its address): the snapshot's state is
 * what the live site has, so each goal's destinations now are the live site's (#5878). Read from the same snapshot as
 * the status, never a state ahead of it.
 */
export function noteLiveDestinations() {
  const s = getState();
  const t = s.snapshot?.publishStatus?.hostTarget;
  const state = s.snapshot?.state;
  if (!s.firstSteps || !state || t?.state !== 'live' || !t.url) return;
  if (lastLive?.state !== state || lastLive.provider !== t.provider)
    lastLive = { state, provider: t.provider, prints: visitorPrints(state, t.provider) };
  const prints = lastLive.prints;
  const was = s.firstSteps.visitor?.live ?? {};
  if (Object.keys(prints).length && Object.entries(prints).some(([g, p]) => was[g as keyof typeof was] !== p))
    updateVisitor({ live: { ...was, ...prints } });
}

/** Where Preview is in the editor now: a collection's layout it shows, else its page. */
export function previewAt(s: ReturnType<typeof getState>): PreviewAt | null {
  const t = s.templateMode;
  if (t) return { collectionId: t.collectionId, ...(t.archive ? { archive: true } : {}) };
  return s.pageId ? { pageId: s.pageId } : null;
}

/**
 * A practice send in Preview finished, in the project opened as `opening`, at `at`: a rehearsal of the goal, for its
 * destinations as they are, once every place of it can send and the preview shows one of them and no form of the other
 * goal, which the send could have come from. It sends nothing and proves nothing reached anyone.
 */
export function noteFormPractised(opening: string | undefined, at: PreviewAt | null) {
  const s = getState();
  if (!opening || !at || s.snapshot?.workspaceKey !== opening || !s.firstSteps) return;
  const route = currentRoute();
  if (!route?.goal || !visitorConfirmable(route.stage) || route.stage === 'confirmed') return;
  if (practisedGoal(s.snapshot.state, route.goal, at, visitorHostOf(s.snapshot)?.provider ?? null) !== route.goal) return;
  if (s.firstSteps.visitor?.rehearsed !== route.print) updateVisitor({ rehearsed: route.print });
}

/**
 * The owner's word that a real one reached them (an inbox, or their list) through the destination `print`, one of the
 * goal's now, while the live site (or the exported files) sends where the forms do: a change of where it sends asks for a fresh test. Returns
 * its Undo, or null when nothing was recorded.
 */
export function confirmVisitorAction(opening: string | undefined, print: string): { undo: () => void } | null {
  const s = getState();
  if (!opening || s.snapshot?.workspaceKey !== opening || !s.firstSteps) return null;
  const route = currentRoute();
  if (!route?.goal || !visitorConfirmable(route.stage) || !route.places.some((p) => p.print === print)) return null;
  const was = s.firstSteps.visitor?.confirmed;
  updateVisitor({ confirmed: { ...was, [print]: new Date().toISOString() } });
  return { undo: () => updateVisitor({ confirmed: without(getState().firstSteps?.visitor?.confirmed, print) }) };
}
