/** A run's changes to the project: what holds one back, and what is kept of code the project may not keep. */
import { type FormRoutingGrant, formRoutingReview } from '@engine/form-routing';
import { guestEditProblem } from '@engine/guest-edits';
import { contentModeRefusal } from '@pipeline/content-mode';
import { developerModeCheck } from '@pipeline/developer-mode';
import type { ChatMessage } from '@shared/api';
import { maskCode } from '@shared/chat-mentions';
import { checkEditBatch } from '@shared/live/capabilities';
import { withoutNoteFeedback } from '@shared/live/notes';
import type { EditOperation, ToolError } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { asksDecorative, newlyDecorative } from './alt-text';
import { assetUseLoss } from './asset-removal';
import { misplacedDestination, misplacedButton, misplacedHeading, misplacedListEntry } from './local-buttons';
import { approveLocalChanges } from './local-review';
import { approvePageRemoval } from './page-removal';
import { checksReached } from './preview-check';
import { pagesTouched } from './report';
import { type AuthorityGrants, type RequestedScope, authorityCheck, authorityLabel, requestedAuthority } from './scope';
import { CODE_OPERATIONS, CONTENT_MODE_DETAILS, type ToolHost, contentModeBatchRefusal } from './tools';
import type { RunAttempt } from './orchestrator-attempt';
import { measureLive } from './orchestrator-checks';
import { readRevision, refused, restoredNothingMore } from './orchestrator-project';
import { READ_ONLY_REFUSAL, batchChecks } from './orchestrator-prompts';
import { approveRouting } from './orchestrator-questions';
import { NO_SPAN } from './orchestrator-shared';

/** The author asked for a picture to be decorative, in their request or an answer to the run's question. */
// This request's own words and answers, read as the guard asks (an answer given during this run counts), and, for a
// Continue that carries a request on (`attempt.continuing`), that request's words and every answer since it: an
// earlier request's say-so is about another picture.
function saidDecorative(attempt: RunAttempt) {
  const { userMsg, msg, earlier, request, continuing } = attempt;

  const since = continuing ? earlier.slice(earlier.findLastIndex((m) => m.role === 'user' && m.text === request) + 1) : [];
  const mentions = (t: string) => /\bdecorative\b/i.test(t);
  // An answer is about decorative when its question was ("No" to "Mark it decorative?" is a no). A picture chosen in
  // answer (its name may say anything) is not words about it.
  const said = (m: ChatMessage) =>
    (Array.isArray(m.questions) ? m.questions : [])
      .filter((q) => !q.answeredAssetId && typeof q.answered === 'string')
      .map((q) => ({ about: mentions(q.text ?? '') || mentions(q.answered!), yes: asksDecorative(q.answered!) }));
  const text = (t: string) => ({ about: mentions(t), yes: asksDecorative(t) });
  // In the order the author said them: the latest words about decorative decide, so a later no undoes an earlier yes.
  const words = [
    text(continuing ? maskCode(request ?? '') : ''),
    ...since.flatMap(said),
    text(withoutNoteFeedback(maskCode(userMsg.text))),
    ...said(msg)
  ];
  return words.findLast((w) => w.about)?.yes === true;
}

/** A source patch the checks refused is kept now; one that landed is kept until the run is kept or undone. */
async function keepDrafts(attempt: RunAttempt, operations: EditOperation[], res: { ok: boolean; error?: { code: string } }) {
  const { runId, session, drafts } = attempt;

  // Refused for what it says: the code checks, or the operation's own limits (a source grown too long, say).
  const kind = res.ok ? 'applied' : res.error?.code === 'VALIDATION_FAILED' || res.error?.code === 'INVALID_ARGUMENT' ? 'rejected' : null;
  if (!kind) return;
  for (const op of operations) {
    if (op.type !== 'component.updateSource') continue;
    const def = Object.hasOwn(session.state.components, op.definitionId) ? session.state.components[op.definitionId] : undefined;
    const name = def?.name ?? op.definitionId;
    const list = kind === 'applied' ? drafts.applied : drafts.rejected;
    try {
      const path = await session.keepSourceDraft(runId, op.definitionId, op.source, kind);
      if (path && !list.some((d) => d.path === path))
        list.push({ definitionId: op.definitionId, name, path, reason: kind === 'applied' ? 'reverted' : 'rejected' });
    } catch (e) {
      drafts.lost.push(
        `The ${kind === 'rejected' ? 'refused ' : ''}code for "${name}" could not be kept in the recovery folder (${(e as Error).message}).`
      );
    }
  }
}

/** Apply a batch of the model's to the project, once everything that holds the run back has passed it. */
export async function applyChange(
  attempt: RunAttempt,
  operations: EditOperation[],
  expectedRevision: number,
  label: string,
  key: string,
  grants?: AuthorityGrants,
  requested?: RequestedScope
): ReturnType<ToolHost['apply']> {
  const { runId, signal, session, ask, applyKey, perf, delegation, codeEnabled, described, assetRemovals, owner } = attempt;
  // A question is offered no tool that changes the site; anything that tries anyway is refused here.
  // Nothing in this run can get past these: no corrected call would be applied.
  if (ask) return refused(attempt, 'SCOPE_MISMATCH', READ_ONLY_REFUSAL, false);
  if (signal.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  // Asked to stop and keep what is finished (#6943): nothing new is begun. A call whose first change has landed makes the
  // rest of it, so nothing is kept half made.
  const heldBack = () => attempt.keepAsked && session.revision === attempt.callRevision;
  if (heldBack()) return refused(attempt, 'CANCELLED', 'Canceled', false);
  // From here the run may have something to keep, the links the app connects itself included.
  attempt.run.acted = true;
  // A request that restored a saved version has let go of the project: that restore was its change (#1947).
  if (attempt.restored) return refused(attempt, 'CONFLICT', restoredNothingMore(attempt.restored), false);
  // A different tool must not turn a failed link change into a label change either.
  const labels = attempt.macros.protectedButtonLabels;
  if (
    labels &&
    operations.some(
      (op) =>
        (op.type === 'instance.setProp' || op.type === 'instance.resetProp') &&
        op.owner.kind === 'page' &&
        labels.some((key) => key.pageId === op.owner.id && key.nodeId === op.nodeId && key.label === op.prop)
    )
  )
    return refused(attempt, 'INVALID_ARGUMENT', 'Changing a button label does not change its destination. Leave its words alone.', false);
  // Asset records are created only by the verified importer, never by the model.
  if (operations.some((o) => o.type === 'asset.add' || o.type === 'asset.relink'))
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      'Images are never added with operations. import_remote_image brings one in from its web address, where it is offered (or after request_tools with import_images); otherwise ask the user to add them in Assets, then use search_assets.',
      false
    );
  if (operations.some((o) => o.type === 'asset.convert'))
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      'The assistant cannot convert images. Ask the user to do it in Assets, with Convert format.',
      false
    );
  if (operations.some((o) => o.type === 'asset.edit'))
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      'The assistant cannot crop or turn images. Ask the user to do it in Assets, with Crop and rotate.',
      false
    );
  if (operations.some((o) => o.type === 'component.import'))
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      'The assistant cannot import component packages. Ask the user to import the package from the component library.',
      false
    );
  // Content mode (#2407) before the run's scope: no wider scope, and no approval to widen, lets a design change through.
  const locked = contentModeRefusal(session.state, operations);
  if (locked) {
    const r = contentModeBatchRefusal(session.state, operations, locked.message);
    return {
      ok: false as const,
      revision: readRevision(attempt),
      error: {
        code: 'SCOPE_MISMATCH' as const,
        message: r.message,
        recoverable: r.recoverable,
        author: 'The site’s design is protected in Content mode, so nothing was changed.',
        details: CONTENT_MODE_DETAILS
      }
    };
  }
  // A collaborator's request changes only what that collaborator could change by hand, checked as its own edits
  // are, and first: its limits on copies hold before anything below copies the project to check the batch.
  if (delegation) {
    const allowed = checkEditBatch('collaborator', { operations });
    if (!allowed.ok)
      return refused(
        attempt,
        'SCOPE_MISMATCH',
        `${allowed.error.message} This request was sent by a guest in a live session, so it can make only the edits a guest can. Nothing in this batch was applied.`,
        true
      );
  }
  // The scope the call asks for is checked against the run's, never taken as more (spec 13.3): one that reaches
  // further is refused, and a narrower one limits the call on top of the run's own limits.
  const asked = requested ? requestedAuthority(session.state, requested, attempt.authority) : null;
  const narrower = asked && !('code' in asked) && asked.authority !== attempt.authority ? asked.authority : null;
  // The shared header and footer are edited in place; removing one would empty it on every page.
  const shellRoot = operations.find(
    (o) =>
      (o.type === 'node.remove' || o.type === 'node.removeKeepContent') &&
      o.owner.kind === 'shell' &&
      session.state.site.shell[o.owner.id as 'header' | 'footer']?.rootIds?.includes(o.nodeId)
  );
  // Refused for that, or for the scope it asks for, a batch's reach is never looked at (Developer mode comes first).
  const reach = !shellRoot && !(asked && 'code' in asked);
  // Developer mode's copies, the run's reach and the narrower reach the call asks for are each checked against the
  // project as the batch's operations before them leave it, in one walk of the batch, as each walk of its own would.
  const [refusal, denied, own] = owner.timedCheck('agent.authorityCheck', () => {
    // A reason Developer mode gives without a walk comes first: the batch's reach is not looked at then.
    const code = !codeEnabled ? developerModeCheck(session.state, operations) : null;
    const looked = reach && typeof code !== 'string';
    return batchChecks(session.state, operations, [
      code,
      looked ? authorityCheck(session.state, operations, attempt.authority, grants) : null,
      looked && narrower ? authorityCheck(session.state, operations, narrower, grants) : null
    ]);
  });
  // Code, and copies that would make new code (duplicating a code component, say), need Developer mode.
  if (!codeEnabled) {
    if (refusal)
      return refused(
        attempt,
        'SCOPE_MISMATCH',
        `${operations.some((o) => CODE_OPERATIONS.has(o.type)) ? `Custom code is turned off for this user (Developer mode is off${delegation ? '' : '; only they can turn it on, in Settings > General'}).` : `${refusal} Developer mode is off for this user.`} Build this with theme components, layout primitives and styles instead.`,
        false
      );
  }
  if (shellRoot)
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      'The shared header and footer cannot be removed. Edit their properties with instance.setProp and instance.listInsert instead.',
      true,
      'The shared header and footer can’t be removed, so nothing was changed.'
    );
  const beyond = (denied: string) => {
    // Named as the run is offered it: the small selection tools ask with their own tool.
    const widen = attempt.current.tools.some((t) => t.name === 'request_wider_scope')
      ? 'request_wider_scope'
      : 'request_clarification (widenScope: true)';
    const limit =
      attempt.authority.kind === 'selection'
        ? attempt.authority.part
          ? `one part of ${attempt.authority.label}`
          : attempt.authority.label
        : 'a selection';
    const why =
      attempt.authority.kind === 'component'
        ? `This request is about the ${attempt.authority.label} component, edited everywhere, so changes are limited to its design.`
        : attempt.authority.kind === 'page'
          ? `This request is limited to ${attempt.authority.label}: its sections and its own settings.`
          : attempt.authority.kind === 'entry'
            ? `This request was sent with ${attempt.authority.label} open, so changes are limited to its words, details and address, filed under categories it already has.`
            : attempt.authority.kind === 'template'
              ? `This request was sent with ${attempt.authority.label} open, so changes are limited to it: its sections and elements, not a page, the header or footer, or the collection's fields and entries.`
              : `This request was sent with ${limit} selected, so changes are limited to it.`;
    const author = `This would change more than ${attempt.authority.kind === 'selection' ? 'the selection' : authorityLabel(attempt.authority)}, so nothing was changed.`;
    // Recoverable: the user can let the run change more.
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      `${denied} ${why} Nothing in this batch was applied. Ask the user with ${widen} before changing more.`,
      true,
      author
    );
  };
  if (asked && 'code' in asked) {
    // A scope that names nothing (or something it cannot tell apart) is a wrong ID, not a request for more.
    if (asked.code === 'INVALID_ARGUMENT' || asked.reread)
      return refused(
        attempt,
        asked.code,
        `${asked.message} Nothing in this batch was applied.${asked.reread ? ' Read the project again for the right ID.' : ''}`,
        true
      );
    return beyond(asked.message);
  }
  if (denied) return beyond(denied);
  if (own)
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      `${own} This call asked to change only ${authorityLabel(asked!.authority)}. Nothing in this batch was applied: send it with a scope that covers what it changes.`,
      true,
      'This would change more than the assistant set out to change, so nothing was changed.'
    );
  if (
    attempt.toolCaps.sectionEdits &&
    !delegation &&
    !attempt.selected &&
    (attempt.authority.kind === 'page' || attempt.authority.kind === 'site') &&
    expectedRevision === session.revision
  ) {
    const text = maskCode(attempt.userMsg.text);
    const conflict =
      misplacedDestination(session.state, text, operations) ??
      misplacedButton(session.state, text, operations) ??
      misplacedHeading(session.state, text, operations) ??
      misplacedListEntry(session.state, text, operations);
    if (conflict) return refused(attempt, 'INVALID_ARGUMENT', conflict, true);
  }
  // Drafting a page silently strands links and bypasses the removal review.
  // A declined deletion must not turn into a draft on a subsequent round either.
  if (operations.some((op) => op.type === 'page.update' && op.draft === true && attempt.retainedPages.has(op.pageId)))
    return refused(attempt, 'SCOPE_MISMATCH', 'The author kept that page. Leave its publication status unchanged.', false);
  if (
    attempt.removalTarget &&
    operations.some((op) => op.type === 'page.update' && op.draft === true && op.pageId === attempt.removalTarget)
  )
    return refused(
      attempt,
      'INVALID_ARGUMENT',
      'A draft does not delete the page or redirect any links. Nothing was changed. Use delete_page with pageId and the requested replacementPageId. For a redirect from its published address use keepAddress true. Studio will ask the author to confirm.',
      true
    );
  const declined = await approveLocalChanges(attempt, operations, expectedRevision);
  if (declined) return declined;
  if (operations.some((op) => op.type === 'page.remove')) {
    const removal = await approvePageRemoval(attempt, operations, expectedRevision);
    if (removal) return removal;
  }
  // The pages the batch will change are measured as they are, before this run reached them, for the preview check.
  const endBaselines = perf ? perf.span('ai.baselines') : NO_SPAN;
  await attempt.preview.beforeApply(
    operations,
    session.state,
    (pageId, viewport, scheme) => measureLive(attempt, pageId, viewport, undefined, scheme),
    (pageId, viewport, scheme) => attempt.inspections.fresh(pageId, viewport, scheme)
  );
  endBaselines();
  // Stopped while the preview measured: the batch never lands.
  if (signal.aborted || heldBack()) return refused(attempt, 'CANCELLED', 'Canceled', false);
  const before = session.state;
  const revision = session.revision;
  // Asked as the batch's turn comes and as it is saved: a guest whose access has gone since lands nothing, and no
  // batch may change what only the host decides (where a contact form sends its messages).
  const guest = delegation
    ? (next: ProjectState | null): ToolError | null => {
        const gone = delegation.check();
        if (gone) return { code: 'CANCELLED', message: gone, recoverable: false };
        const problem = next ? guestEditProblem(session.state, next) : null;
        return problem ? { code: 'SCOPE_MISMATCH', message: `${problem} Nothing in this batch was applied.`, recoverable: true } : null;
      }
    : undefined;
  // Nor may any change take away a use of a library file the author chose to keep, or to replace (#2838).
  const kept =
    guest || [...assetRemovals.values()].some((d) => d.choice !== 'remove')
      ? (next: ProjectState | null): ToolError | null =>
          guest?.(next) ?? (next ? assetUseLoss(assetRemovals, session.state, next, operations) : null)
      : undefined;
  // Nor mark a picture decorative because the describer found it so (#4267): that verdict is only offered, and the
  // author's own words (their request, or an answer they gave) are what mark one.
  const decorativeOffered = (next: ProjectState | null): ToolError | null => {
    const assetId = next && described.size ? newlyDecorative(session.state, next, described) : null;
    if (!assetId || saidDecorative(attempt)) return null;
    const name = Object.hasOwn(next!.assets.assets, assetId) ? next!.assets.assets[assetId].name : assetId;
    return {
      code: 'SCOPE_MISMATCH',
      message: `${name} looks decorative to the image describer, but that is only an offer: never mark it decorative yourself. Leave it as it is and say in your reply that it looks decorative and the author can mark it so, or ask them with request_clarification. Nothing in this batch was applied.`,
      recoverable: true
    };
  };
  const guard = kept || described.size ? (next: ProjectState | null) => kept?.(next) ?? decorativeOffered(next) : undefined;
  let res: Awaited<ReturnType<typeof session.apply>>;
  try {
    // A layout's run writes that layout: the grant is the run's own authority, never the model's (see shared/collection-grant).
    const collectionWrite =
      attempt.authority.kind === 'template' ? ({ kind: 'layout', owner: attempt.authority.owner } as const) : grants?.collectionWrite;
    const send = (formRouting?: FormRoutingGrant) =>
      session.apply(
        { operations, expectedRevision },
        {
          label,
          source: 'ai',
          runId,
          history: false,
          idempotencyKey: `${applyKey}:${key}`,
          ...(collectionWrite ? { collectionWrite } : {}),
          ...(grants?.sourceWrite ? { sourceWrite: grants.sourceWrite } : {}),
          ...(grants?.sourceConnect ? { sourceConnect: grants.sourceConnect } : {}),
          ...(grants?.sourceRemove ? { sourceRemove: grants.sourceRemove } : {}),
          ...(grants?.briefWrite ? { briefWrite: grants.briefWrite } : {}),
          ...(grants?.taskWrite ? { taskWrite: grants.taskWrite } : {}),
          ...(grants?.shopifyWrite ? { shopifyWrite: grants.shopifyWrite } : {}),
          // Never a guest's: a collaborator's run changes no author profile (#4332), as checkEditBatch also says.
          ...(grants?.authorWrite && !delegation ? { authorWrite: grants.authorWrite } : {}),
          ...(formRouting ? { formRouting } : {}),
          ...(guard ? { guard } : {}),
          // A guest's run credits no author the guest did not name (#4327).
          ...(delegation ? { guest: true } : {})
        }
      );
    res = await send();
    // Asked once: a batch refused again, with the user's say, changes something they were not shown. Never asked of
    // a guest: where a form sends is the host's alone, and a guest's batch that changes it is refused as it is.
    const review = res.ok || delegation ? null : formRoutingReview(res.error);
    if (review) res = await approveRouting(attempt, review, send);
    // Refused again, or a guest's batch refused: the model hears why, never the session's review of it.
    if (formRoutingReview(res.error))
      res = { ...res, error: { code: res.error!.code, message: res.error!.message, recoverable: res.error!.recoverable } };
  } catch (e) {
    // A save that failed part way may have published the source before it threw: the run is undone, so it is kept.
    await keepDrafts(attempt, operations, { ok: true });
    throw e;
  }
  if (res.ok && session.revision !== revision) {
    const reach = attempt.preview.landed(operations, before, session.state);
    // A page check made before the change no longer describes a page it changed the look of; a component check
    // stops vouching for any page whose content it sampled.
    attempt.inspections.invalidate(
      reach.shared || reach.lists ? 'all' : checksReached(reach, session.state),
      pagesTouched(operations, session.state)
    );
  }
  await keepDrafts(attempt, operations, res);
  return res;
}
