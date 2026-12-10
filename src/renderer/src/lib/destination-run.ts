/**
 * A publish to one of the project's named destinations (#4559), started from the toolbar's Publish menu or Publish
 * settings: its stages, calling it off and what it came to, kept in the store's `destinationRun` apart from
 * Production's `hostingRun`, so nothing it says is ever said of the live site. One publish at a time, of either kind:
 * the main process refuses a second.
 */
import { publicationIds, publicationPlan } from '@generator/checks';
import { HOSTING_CANCELLED, type HostingProgress, type HostingPublishOutcome } from '@shared/hosting';
import { api, confirmDialog, getState, setState, toast } from '../store';
import { hostingRunBusy, publishModeOf } from './hosting-run';
import { settleEdits } from './leave';
import { afterEditsSettle } from './pending';
import { firstBlocker, publishStopsNow } from './publish-readiness';
import { openPublishDialog } from './publish-changes';
import { isRemoteShell } from './remote-session';
import { branchName, canvasBranch, canvasMayBeBranch, DESIGN_CHANGED } from './canvas-branch';

/** What a publish to a destination came to. */
export type DestinationOutcome =
  | { kind: 'published'; url: string; upToDate: boolean; receiptSaved: boolean; warnings: string[]; laterEdits: boolean }
  | { kind: 'failed'; code: string; message: string; warnings: string[] }
  | { kind: 'cancelled'; message: string };

/** The publish to a destination under way, or the last one's outcome until it is seen (State.destinationRun). */
export interface DestinationRunView {
  id: string;
  /** The project's opening it publishes: nothing of it is shown for another. */
  opening: string;
  destinationId: string;
  name: string;
  busy: boolean;
  progress: HostingProgress | null;
  stopping: boolean;
  /** The host confirmed it: it can no longer be called off. */
  finalizing: boolean;
  outcome: DestinationOutcome | null;
}

/** What a publish says when the way the website goes out changed between asking for it and its start. */
const MODE_CHANGED =
  'How the website is published changed before publishing started, so nothing was published. Check it, then publish again.';

/** What a publish says when another conversation's design took the canvas between asking for it and its start (#5406). */

let runs = 0;
const nextId = () => `dest-${Date.now().toString(36)}-${++runs}`;

/** The run under way here: whether the main process has been asked for it yet, so Cancel knows whom to ask. */
let job: { id: string; asked: boolean } | null = null;

/** The run `id`, changed as `change` says, while it is still the one shown. */
const patch = (id: string, change: Partial<DestinationRunView>) => {
  const run = getState().destinationRun;
  if (run?.id === id) setState({ destinationRun: { ...run, ...change } });
};

/** A publish to a destination is under way here, in any project opening: the main process takes one publish at a time. */
export const destinationRunBusy = (): boolean => !!job;

/** What a destination publish's outcome says, as the menu shows it. */
export function destinationOutcomeOf(r: HostingPublishOutcome): DestinationOutcome {
  if (r.ok && 'destination' in r)
    return {
      kind: 'published',
      url: r.destination.receipt?.url ?? '',
      upToDate: !!r.upToDate,
      receiptSaved: r.receiptSaved,
      warnings: r.warnings,
      laterEdits: !!r.laterEdits
    };
  if (!r.ok && r.code === 'cancelled') return { kind: 'cancelled', message: r.message || HOSTING_CANCELLED };
  if (!r.ok) return { kind: 'failed', code: r.code, message: r.message, warnings: 'warnings' in r ? r.warnings : [] };
  return { kind: 'failed', code: 'failed', message: 'The website could not be published.', warnings: [] };
}

/**
 * Publish the open project's website to the destination `destinationId`, named `name`: its edits saved first, and
 * the checks every publish has run, which open the Publish dialog at whatever stops it. Never while another publish,
 * to Production or a destination, is under way.
 */
export async function publishToDestination(destinationId: string, name: string): Promise<void> {
  const s = getState();
  const snap = s.snapshot;
  if (!snap || isRemoteShell(s) || snap.readOnly) return;
  if (hostingRunBusy() || destinationRunBusy())
    return void toast('A publish is already under way. Publish again once it finishes.', 'info');
  const mode = publishModeOf(snap);
  if (!mode) return;
  const first = firstBlocker(publishStopsNow(s));
  if (first) return openPublishDialog(first.at);
  // A forked conversation's design on the canvas (#5406), or one not known yet to be the main design, is confirmed
  // first, outside the Publish dialog, which names it already. The popover it was asked from shows the run after.
  // The design it is asked for on (#5406): main stops it if another lands before its capture.
  const seen = snap.designPuts;
  if (s.modal?.kind !== 'export' && canvasMayBeBranch(s)) {
    const branch = canvasBranch(s);
    const popover = s.publishOpen;
    const ok = await confirmDialog({
      title: branch ? `Publish the design branch ${branchName(branch)}?` : 'Publish the design on the canvas?',
      body: branch
        ? `The canvas shows this branch, not the main design, so it is what goes to ${name}.`
        : `Whose design it is isn’t known yet, so it may not be the main design. It is what goes to ${name}.`,
      confirmLabel: branch ? 'Publish branch' : 'Publish'
    });
    const now = getState();
    if (!ok || now.snapshot?.workspaceKey !== snap.workspaceKey) return;
    // Another design put on the canvas while it was asked: not the one confirmed.
    if (now.snapshot.designPuts !== seen) return void toast(DESIGN_CHANGED, 'info');
    if (hostingRunBusy() || destinationRunBusy())
      return void toast('A publish is already under way. Publish again once it finishes.', 'info');
    if (popover && !now.modal) setState({ publishOpen: popover });
  }
  const id = nextId();
  const opening = snap.workspaceKey;
  const mine = { id, asked: false };
  job = mine;
  setState({
    destinationRun: { id, opening, destinationId, name, busy: true, progress: null, stopping: false, finalizing: false, outcome: null }
  });
  const off = api.on('hosting:progress', (p: HostingProgress) => {
    if (!p || p.id !== id) return;
    if (p.stage === 'finalize') patch(id, { progress: p, finalizing: true, stopping: false });
    else patch(id, { progress: p });
  });
  const current = () => getState().destinationRun?.id === id && getState().snapshot?.workspaceKey === opening;
  try {
    const started = await afterEditsSettle(
      () => settleEdits(),
      async () => {
        if (!current() || getState().destinationRun?.stopping) return null;
        const now = getState().snapshot;
        // Another design put on the site since it was asked for (#5406): not the one confirmed.
        if (now?.designPuts !== seen)
          return { ok: false as const, code: 'cancelled' as const, message: DESIGN_CHANGED, warnings: [] as string[] };
        if (publishModeOf(now) !== mode)
          return { ok: false as const, code: 'unsupported-target' as const, message: MODE_CHANGED, warnings: [] as string[] };
        mine.asked = true;
        return api.project.hostingPublish({
          mode,
          id,
          intent: { kind: 'destination', destinationId },
          ...(seen !== undefined ? { designSeen: seen } : {}),
          published: now ? publicationIds(publicationPlan(now.state)) : undefined,
          ...(now ? { checked: now.revision, publicUrl: now.state.site.baseUrl ?? '' } : {})
        });
      }
    );
    if (!current()) return;
    if (!started.ok)
      return patch(id, {
        busy: false,
        outcome: getState().destinationRun?.stopping
          ? { kind: 'cancelled', message: HOSTING_CANCELLED }
          : {
              kind: 'failed',
              code: 'not-started',
              message: 'Publishing didn’t start, because a change isn’t saved yet. Save or discard it, then publish again.',
              warnings: started.problems
            }
      });
    const r = started.value;
    patch(id, {
      busy: false,
      progress: null,
      stopping: false,
      outcome: r ? destinationOutcomeOf(r) : { kind: 'cancelled', message: HOSTING_CANCELLED }
    });
  } catch (e) {
    if (current()) patch(id, { busy: false, outcome: { kind: 'failed', code: 'failed', message: (e as Error).message, warnings: [] } });
  } finally {
    off();
    if (job === mine) job = null;
    // A reply for a project closed meanwhile is never shown, and leaves nothing under way behind it.
    const left = getState().destinationRun;
    if (left?.id === id && left.busy) setState({ destinationRun: null });
  }
}

/**
 * Call off the publish to a destination under way, until the host has confirmed it: one not yet handed to the main
 * process is never asked for. Not heard, or not found there yet, Cancel can be used again.
 */
export function cancelDestinationRun(): void {
  const run = getState().destinationRun;
  const j = job;
  if (!run?.busy || run.stopping || run.finalizing || j?.id !== run.id) return;
  patch(run.id, { stopping: true });
  if (!j.asked) return;
  const again = () => patch(run.id, { stopping: false });
  void api.project
    .hostingCancel(run.id)
    .then((r) => {
      if (r === 'too-late') patch(run.id, { stopping: false, finalizing: true });
      else if (r === 'not-found') again();
    })
    .catch(again);
}

/** What the last publish to a destination came to is seen. */
export function forgetDestinationOutcome(): void {
  const run = getState().destinationRun;
  if (run && !run.busy) setState({ destinationRun: null });
}
