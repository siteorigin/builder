/** The application's own checks of what a run changed: its build, its pages in the preview, its motion, what it left undone. */
import { contentModeOn } from '@pipeline/content-mode';
import { SAYS_DEVELOPER_MODE } from '@pipeline/developer-mode';
import type { Diagnostic } from '@pipeline/validate';
import type { ChatCheck, ChatMessage } from '@shared/api';
import type { PaletteScheme } from '@shared/color-scheme';
import { MEASURE_AT_ONCE } from '@shared/measuring-frame';
import type { MotionAt, MotionCheckResult } from '@shared/motion-check';
import { describedAltChecks, introducedMissingAlt, missingAltCheck } from './alt-text';
import { type MissingPage, describePage, missingPages, rememberPage, savedPage } from './completeness';
import { exportBlockers } from './export-blockers';
import { connectPendingLinks } from './macros';
import { MAX_MOTION_CHECKS, changedMotionCode, motionFindings, motionPlacement } from './motion-check';
import { WIDTH_ORDER, inTurns, schemesOf } from './preview-check';
import type { Viewport } from './report';
import { rebuildCheckFindings, rebuildCheckSteps } from './theme-rebuild';
import { measurePage } from './tools';
import { untilStopped } from './validation';
import type { RunAttempt } from './orchestrator-attempt';
import { addActivity, freshReusability, sortErrors } from './orchestrator-project';
import { LIMITS, NO_SPAN, REUSABILITY_CHECKS } from './orchestrator-shared';

/** A page this run asks for is owed only where one can be made: Content mode (#2407) refuses every new page. */
export function owe(attempt: RunAttempt, p: Parameters<typeof rememberPage>[1]) {
  const { session, wanted } = attempt;

  if (!contentModeOn(session.state)) rememberPage(wanted, p);
}

/**
 * Wanted pages the project lacks. Pages tried while the run was limited to a selection count once the
 * user widens it, and never while it stays limited. Pages carried from the request being continued always
 * count: that request reached the whole site, even if this run starts from its original selection.
 */
export function missing(attempt: RunAttempt): MissingPage[] {
  const { session, wanted } = attempt;

  return missingPages(
    wanted.filter((w) => attempt.authority.kind === 'site' || w.reason === 'carried'),
    attempt.startState,
    session.state
  );
}

/** What an unfinished result saves for a "continue": missing pages, then new pages whose whole build was rejected. */
export function unfinishedPages(attempt: RunAttempt) {
  const { session, macros } = attempt;

  const out: NonNullable<NonNullable<ChatMessage['result']>['unfinished']> = missing(attempt).map((w) => savedPage(w, session.state));
  for (const [route, d] of macros.drafts)
    if (!d.pageId && !Object.values(session.state.pages).some((p) => p.route === route) && !out.some((o) => o.route === route))
      out.push({ title: d.title ?? route, route });
  return out;
}

export function notCreated(w: MissingPage) {
  return `The page ${describePage(w)} was not created.`;
}

export function notMade(attempt: RunAttempt): ChatCheck[] {
  return [...[...attempt.macros.drafts.keys()].map((r) => `The page ${r} was not built.`), ...missing(attempt).map(notCreated)].map(
    stillToDo
  );
}

/** Part of the request still to do, as the card lists it under Not finished (#6772): an issue with the site as it stands. */
export const stillToDo = (text: string): ChatCheck => ({ status: 'issue', text, remaining: true });

/** The limit a run stopped at before the request was finished: why the rest is not done, not what the rest is. */
export const stoppedAt = (what: string): ChatCheck => ({
  status: 'issue',
  text: `Stopped at ${what} before the request was finished.`,
  remaining: true,
  stop: true
});

/** The same of a run the author stopped, keeping what it had finished (#6943). */
export const stoppedEarly: ChatCheck = {
  status: 'issue',
  text: 'Stopped before the request was finished, as asked.',
  remaining: true,
  stop: true
};

/** Links an earlier request left on other pages, which a run limited to one page may not connect. */
export function leftWaiting(attempt: RunAttempt, route: string) {
  return `Links to ${route} on other pages are still waiting, because this request may change only ${attempt.authority.kind === 'page' ? attempt.authority.label : 'one page'}. To connect them, choose Whole site and reply "continue".`;
}

/**
 * A run the user could turn Developer mode on for, whose answer says the request needs it, offers Settings at that
 * switch. So does one that changed nothing after a question on the way said so ("Build a static version instead?",
 * answered no); one that went on to build what the user accepted instead does not.
 */
export function needs(attempt: RunAttempt, text: string, unchanged = false): { needs?: 'developer-mode' } {
  const { msg, delegation, codeEnabled } = attempt;

  return !codeEnabled &&
    !delegation &&
    [text, ...(unchanged ? (msg.questions ?? []).map((q) => q.text) : [])].some((t) => SAYS_DEVELOPER_MODE.test(t))
    ? { needs: 'developer-mode' }
    : {};
}

/**
 * Whether a run may be sent back to make a component reusable: only one that may change that component's whole
 * design and contract (the whole site, or the component edited everywhere), so every fix it is asked for is one it
 * can make. A narrower request never is; what it leaves is listed on the result.
 */
export function canFix(attempt: RunAttempt, d: Diagnostic) {
  return (
    d.owner?.kind === 'component' &&
    (attempt.authority.kind === 'site' || (attempt.authority.kind === 'component' && attempt.authority.definitionId === d.owner.id))
  );
}

/** Room for a read, a fix, a check and another finish, so the advice never pushes a finished run into a limit. */
export function roomToFix(attempt: RunAttempt) {
  return (
    attempt.turns + 4 <= LIMITS.modelTurns &&
    attempt.toolCalls + 6 <= LIMITS.toolCalls &&
    attempt.activeMs + (Date.now() - attempt.lastResume) < attempt.limitMs * 0.75
  );
}

/**
 * Measure a page for the application's own preview check, never past Stop or the run's time limit (or `until`, the
 * final check's own deadline, as Date.now() reads it): an answer that comes later is ignored, and the check could
 * not run.
 */
export async function measureLive(attempt: RunAttempt, pageId: string, viewport: Viewport, until?: number, scheme?: PaletteScheme) {
  const { signal, runHost, session, limitMs } = attempt;

  const left = until !== undefined ? until - Date.now() : limitMs - (attempt.activeMs + Date.now() - attempt.lastResume);
  // Stopped, or out of time: the preview is not asked at all.
  if (signal.aborted || left <= 0)
    return measurePage(
      () => Promise.reject(new Error(signal.aborted ? 'Stopped.' : 'The request reached its time limit.')),
      pageId,
      viewport,
      session.revision,
      scheme
    );
  let release = () => {};
  const cut = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('The request reached its time limit.')), left);
    const stop = () => reject(new Error('Stopped.'));
    signal.addEventListener('abort', stop, { once: true });
    release = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    };
  });
  // Never raced when the preview call throws at once: never an unhandled rejection.
  cut.catch(() => undefined);
  try {
    // On a site with a dark palette, the palette is always named, never left to what the canvas shows (#2001).
    return await measurePage(
      (id, width) => Promise.race([scheme ? runHost.inspectLayout(id, width, { scheme }) : runHost.inspectLayout(id, width), cut]),
      pageId,
      viewport,
      session.revision,
      scheme
    );
  } finally {
    release();
  }
}

/**
 * The final checks: each page check's latest result, then `unchecked` (changed pages the preview check left out),
 * then validation and the build, from `diags`.
 */
export function buildChecks(attempt: RunAttempt, diags: Diagnostic[], unchecked: ChatCheck[] = []): ChatCheck[] {
  const { session, baseline, described } = attempt;

  // Errors that were there before the run and still are: one the run fixed is not reported as remaining.
  const remaining = sortErrors(attempt, diags).known.length;
  const blocked = exportBlockers(diags);
  // A component the run left showing the same fixed content everywhere still works, so it is said, not refused.
  const reuse = freshReusability(attempt, diags);
  // A picture the run placed without alt text is said, never refused (#3967): the author may set it later.
  const blankAlt = introducedMissingAlt(attempt.startDiagnostics, diags, attempt.startState, session.state);
  return [
    ...attempt.inspections.checks(session.state),
    ...unchecked,
    blocked ? { status: 'issue', text: blocked.message } : { status: 'pass', text: 'Project structure, links and references are valid.' },
    { status: 'pass', text: baseline.size ? 'No new build errors.' : 'All components build without errors.' },
    ...reuse.slice(0, REUSABILITY_CHECKS).map((d): ChatCheck => ({ status: 'issue', text: d.message })),
    ...(reuse.length > REUSABILITY_CHECKS
      ? [
          {
            status: 'issue' as const,
            text: `${reuse.length - REUSABILITY_CHECKS} more places in the changed components show the same fixed content or styles in every placement. Open Project health to see them.`
          }
        ]
      : []),
    ...blankAlt.map((d): ChatCheck => ({ status: 'issue', text: missingAltCheck(d) })),
    // Alt text written from a description is named for the author to check (#4267), and a decorative verdict offered.
    ...describedAltChecks(attempt.startState, session.state, described),
    ...(remaining ? [{ status: 'issue' as const, text: `${remaining} pre-existing issue${remaining === 1 ? '' : 's'} remain.` }] : [])
  ];
}

/** Connect links whose page now exists, recording the change like any other step of the run. */
export async function connectLinks(attempt: RunAttempt) {
  const { macros, executedOps, opResults, host } = attempt;

  // The app's own change, made as a run ends too: a run the author stopped and keeps (#6943) still connects them.
  attempt.callRevision = null;
  const links = await connectPendingLinks(host, macros, `links:${attempt.turns}`);
  if (links.outcome?.mutated) {
    attempt.mutated = true;
    executedOps.push(...(links.outcome.ops ?? []));
    opResults.push(...(links.outcome.results ?? []));
  }
  return links;
}

/**
 * The application's own check of the pages the run changed, in the preview (#742), reusing any check the model made
 * after its last change and trying once more one that could not run. `broke`: what the run brought in; `unresolved`:
 * the card's rows for what it could not tell. `until` bounds the measurements instead of the run's time limit.
 */
export async function previewCheck(attempt: RunAttempt, until?: number) {
  const { signal, session, perf } = attempt;

  const { targets, unchecked } = attempt.preview.plan(session.state);
  const unmeasured = targets.filter((t) => !attempt.inspections.fresh(t.pageId, t.viewport, t.scheme)?.ok);
  if (unmeasured.length) {
    const endCheck = perf ? perf.span('ai.finalCheck', { targets: unmeasured.length }) : NO_SPAN;
    const p = addActivity(attempt, 'Checking the changed pages in the preview', 'inspect_layout');
    if (signal.aborted) throw new Error('Canceled');
    // The pages are measured together, a few at a time (none is asked once the run is stopped), and recorded in
    // the order the plan lists them.
    const measured = await inTurns(unmeasured, MEASURE_AT_ONCE, (t) => measureLive(attempt, t.pageId, t.viewport, until, t.scheme));
    if (signal.aborted) throw new Error('Canceled');
    unmeasured.forEach((t, i) => {
      const m = measured[i];
      // A check that could not run names its page and width in its error's details.
      attempt.inspections.record(
        t.pageId,
        t.viewport,
        m.ok,
        m.ok ? m.content : (m.content.error.details ?? {}),
        m.ok ? m.report : undefined
      );
    });
    p.status = 'done';
    endCheck();
  }
  // Every current check of a page in the set counts, the model's at other widths too.
  const checkedPages = [...new Set(targets.map((t) => t.pageId))];
  const schemes = schemesOf(session.state);
  const latest = checkedPages.flatMap((pageId) =>
    WIDTH_ORDER.flatMap((viewport) =>
      schemes.map((scheme) => ({ pageId, viewport, ...(scheme ? { scheme } : {}), m: attempt.inspections.fresh(pageId, viewport, scheme) }))
    )
  );
  return {
    broke: attempt.preview.introduced(session.state, latest),
    unresolved: [...attempt.preview.unresolved(session.state, latest), ...unchecked]
  };
}

/**
 * The app's own check of the motion in the code this run wrote (#3512): each changed code component that may move or
 * hide something, loaded with motion welcome and with reduced motion on a page that shows it, or alone in its isolated
 * preview when no page does. `rows` go on the card; `problems` are the content it leaves hidden, for the model to fix.
 */
export async function motionCheck(attempt: RunAttempt, deadline?: number): Promise<{ rows: ChatCheck[]; problems: string[] }> {
  const { signal, runHost, session, executedOps, opResults, motionChecked } = attempt;

  const check = runHost.checkMotion;
  const ids = check ? changedMotionCode(executedOps, opResults, session.state) : [];
  if (!check || !ids.length) return { rows: [], problems: [] };
  const prefer = [...new Set(attempt.preview.plan(session.state).targets.map((t) => t.pageId))];
  const rows: ChatCheck[] = [];
  const problems: string[] = [];
  const p = addActivity(attempt, 'Checking the changed components’ motion in the preview', 'inspect_layout');
  for (const id of ids.slice(0, MAX_MOTION_CHECKS)) {
    if (signal.aborted) throw new Error('Canceled');
    const def = session.state.components[id];
    const placed = motionPlacement(session.state, id, prefer);
    const at: MotionAt = placed ?? { definitionId: id };
    const key = `${id}\n${session.revision}`;
    let found = motionChecked.get(key);
    if (!found) {
      // A checker that throws, at once or later, leaves the component unchecked; it never ends the run. One with a
      // deadline (a run stopped at its limit) is called off when it passes.
      const time = new AbortController();
      const stop = () => time.abort();
      signal.addEventListener('abort', stop, { once: true });
      const timer = deadline === undefined ? undefined : setTimeout(stop, Math.max(0, deadline - Date.now()));
      const result = await untilStopped(
        Promise.resolve().then(() => check(at, time.signal)),
        time.signal
      )
        .catch((e: unknown): MotionCheckResult => ({
          status: 'unchecked',
          why: time.signal.aborted && !signal.aborted ? 'There was no time left to check it.' : e instanceof Error ? e.message : String(e)
        }))
        .finally(() => {
          clearTimeout(timer);
          signal.removeEventListener('abort', stop);
        });
      if (signal.aborted) throw new Error('Canceled');
      found = motionFindings(def.name, placed ? session.state.pages[placed.pageId].title : null, result);
      motionChecked.set(key, found);
    }
    rows.push(found.row);
    problems.push(...found.problems);
  }
  const left = ids.length - MAX_MOTION_CHECKS;
  if (left > 0)
    rows.push({
      status: 'unverified',
      text: `The motion of ${left} more changed component${left === 1 ? ' was' : 's was'} not checked.`
    });
  p.status = 'done';
  return { rows, problems };
}

/**
 * Make it my own (#3478): the component the run built, shown on its own at phone and desktop widths before the run is
 * kept (rebuildCheckFindings). Null when it built none. `unchecked`: the check itself could not run (no preview, out
 * of time), which no repair can fix: nothing unchecked is kept.
 */
export async function rebuildCheck(
  attempt: RunAttempt,
  deadline?: number
): Promise<{ problems: string[]; row: ChatCheck; unchecked?: string } | null> {
  const { signal, runHost, session, rebuildChecked } = attempt;

  const id = attempt.rebuildPin?.made;
  const def = id && Object.hasOwn(session.state.components, id) ? session.state.components[id] : undefined;
  if (!id || !def) return null;
  const key = `${id}\n${session.revision}`;
  const known = rebuildChecked.get(key);
  if (known) return known;
  const check = runHost.inspectComponent;
  const cannot = (why: string) => ({
    problems: [why],
    row: { status: 'issue' as const, text: `“${def.name}” could not be shown on its own at phone and desktop widths: ${why}` },
    unchecked: why
  });
  if (!check) return cannot('The preview can’t show a component on its own here.');
  const p = addActivity(attempt, `Checking “${def.name}” at phone and desktop widths`, 'inspect_layout');
  // As the motion check: a checker that throws, or runs past a deadline, leaves it unchecked and never ends the run.
  const time = new AbortController();
  const stop = () => time.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timer = deadline === undefined ? undefined : setTimeout(stop, Math.max(0, deadline - Date.now()));
  const measured = await untilStopped(
    Promise.resolve().then(() => check(rebuildCheckSteps(id), time.signal)),
    time.signal
  )
    .then((results) => ({ results }))
    .catch((e: unknown) => ({
      why: time.signal.aborted && !signal.aborted ? 'There was no time left to check it.' : e instanceof Error ? e.message : String(e)
    }))
    .finally(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    });
  if (signal.aborted) throw new Error('Canceled');
  p.status = 'done';
  const found =
    'why' in measured
      ? cannot(measured.why)
      : !measured.results.length
        ? cannot('The preview showed nothing in time.')
        : rebuildCheckFindings(def.name, id, measured.results);
  rebuildChecked.set(key, found);
  return found;
}
