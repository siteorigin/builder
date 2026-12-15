/** An attempt's opening: its model, its hold on the project, and the checks that its target is still there. */
import { themeDefinition } from '@engine/install';
import { getTree } from '@engine/tree';
import { sourceHash } from '@pipeline/apply';
import { contentModeOn } from '@pipeline/content-mode';
import { localStudentName } from '@shared/ai-students';
import { type ChatContext, codeModeOff } from '@shared/api';
import { type ArchiveTerm, linkableIndexes } from '@shared/archives';
import { entryLabel, postEntryNoun } from '@shared/collections';
import { refExists } from '@shared/model';
import { rebuildRefusal } from '@engine/theme-rebuild';
import { turnModelTexts } from '@shared/turn-model';
import type { GraphNode, ProjectState } from '@shared/types';
import { modelInfo } from './models';
import { type Authority, liveEntry, liveLayout, requestAuthority, selectionGroupProblem } from './scope';
import { seoArchive } from './seo-view-context';
import { teacherFor } from './teacher';
import { designReferenceScale } from './theme-design-reference';
import { rebuildBrief } from './theme-rebuild';
import type { RunAttempt } from './orchestrator-attempt';
import { setUpAttempt } from './orchestrator-setup';
import { endBeforeWork, finish } from './orchestrator-ending';
import { adCaps, projectDiagnostics } from './orchestrator-project';
import { UNCHANGED, askDestination } from './orchestrator-prompts';
import { LIMITS, type RunSession } from './orchestrator-shared';

/**
 * Why an edit that waited its turn (#5169) can no longer change what it was sent about, or null when it still can: the
 * component design it edits everywhere is gone, or the element it was limited to is gone from where it was selected,
 * or is no longer the part of it the author chose (it would otherwise reach the whole placement). `selected`: what the
 * request was limited to when it was admitted, when that was an element.
 */
function waitedTargetGone(state: ProjectState, ctx: ChatContext | undefined, selected: { part: boolean } | undefined): string | null {
  if (!ctx) return null;
  if (ctx.listing && !linkableIndexes(state).some((index) => index.id === ctx.listing!.collectionId))
    return `The ${ctx.listing.name} index is no longer on the site.`;
  // An archive of the SEO view (#1962) the website no longer publishes.
  const seo = ctx.seo;
  if (seo?.view === 'archive' && !seoArchive(state, seo.collectionId, seo.term as ArchiveTerm | undefined))
    return `${seo.title || 'That archive'} is no longer on the site.`;
  if (ctx.component) {
    const def = Object.hasOwn(state.components, ctx.component.id) ? state.components[ctx.component.id] : undefined;
    if (def?.owner !== 'project' || !(def.kind === 'code' || (def.kind === 'managed' && def.tree)))
      return `${ctx.component.name || 'That component'} is no longer in the site.`;
  }
  const sel = ctx.selection;
  if (!selected || !sel) return null;
  const gone = `${ctx.selectionLabel || 'The selected element'} is no longer where it was.`;
  let exists: boolean;
  try {
    exists = refExists(state, sel);
  } catch {
    exists = false;
  }
  if (!exists) return gone;
  const now = requestAuthority(ctx, state);
  return now.kind === 'selection' && !!now.part === selected.part ? null : gone;
}

/**
 * A selection of one part of a code component, with the text its code shows there (scope.ts codePartReach), read from
 * the code as the request starts. Any other authority is returned as it is, and so is a part whose code cannot be read.
 */
async function withCodePartTexts(session: RunSession, authority: Authority): Promise<Authority> {
  if (authority.kind !== 'selection' || !authority.part?.partId || authority.part.nested || !session.codePartTexts) return authority;
  let inst: GraphNode | undefined;
  try {
    inst = getTree(session.state, authority.owner).nodes[authority.nodeId];
  } catch {
    return authority;
  }
  const def =
    inst?.kind === 'instance' && Object.hasOwn(session.state.components, inst.definitionId)
      ? session.state.components[inst.definitionId]
      : undefined;
  if (def?.kind !== 'code' || def.tree || typeof def.source !== 'string') return authority;
  const source = def.source;
  const read = await session.codePartTexts(source).catch(() => null);
  const own = read && Object.hasOwn(read, authority.part.partId) ? read[authority.part.partId] : null;
  return {
    ...authority,
    part: {
      ...authority.part,
      texts: {
        sourceHash: sourceHash(source),
        paths: own?.paths ?? [],
        keep: own?.keep ?? [],
        perItem: own?.perItem ?? [],
        parts: own?.parts ?? []
      }
    }
  };
}

/**
 * Open the attempt: its model, then the project it may change, checked once more against what the request was about, and
 * what its steps run on (setUpAttempt). False when it ended there, its turn given its result.
 */
export async function openAttempt(attempt: RunAttempt): Promise<boolean> {
  const { run, userMsg, msg, ctl, runId, signal, session, ask, owner, deps } = attempt;
  // Routed (#3866): the tier routing chose, or the one an earlier attempt opened before handing the request to it.
  const ad = ctl.carried?.adapter ?? (await deps.adapter(signal, ctl.target?.recipient ?? run.recipient));
  // Stopped while the adapter was prepared (a local server is asked about its model first): nothing is locked yet.
  if (signal.aborted) {
    await endBeforeWork(attempt, 'cancelled', 'Stopped.');
    return false;
  }
  if ('error' in ad) {
    // Nothing was started, let alone changed; a question could never change anything, so it does not say so.
    await endBeforeWork(attempt, 'failed', ask ? ad.error : `${ad.error} ${UNCHANGED}`, {
      error: ad.error,
      ...(ad.repair ? { repair: ad.repair } : {})
    });
    return false;
  }
  attempt.ad = ad;
  // A model on a server of the author's own (this computer or their network) may still answer offline.
  run.remote = ad.provider !== 'local';
  attempt.label = ad.onDevice ? localStudentName(ad.onDevice) : modelInfo(ad.provider, ad.model).label;
  attempt.teacher = ctl.carried ? null : teacherFor(run.teacher, ad);
  // The message goes only where the composer said it would. The local server may offer another model first now, or
  // its address may have changed since: then nothing is sent, and the composer shows where the next one goes.
  // A local server counts as part of the recipient: two servers can offer the same model ID, and one may be on
  // another machine.
  const intended = ctl.target?.recipient ?? run.recipient;
  const server = ad.provider === 'local' ? (ad.localServer ?? null) : null;
  if (
    intended &&
    (intended.provider !== ad.provider ||
      intended.onDevice !== ad.onDevice ||
      (intended.model !== null && intended.model !== ad.model) ||
      (intended.provider === 'local' && (intended.localServer ?? null) !== server))
  ) {
    const [meant, now] = turnModelTexts([
      {
        provider: intended.provider,
        id: intended.model,
        label: intended.model === null ? "server's model" : modelInfo(intended.provider, intended.model).label,
        localServer: intended.localServer
      },
      { provider: ad.provider, id: ad.model, label: attempt.label, localServer: server }
    ]);
    const why = `Nothing was sent. This message was for ${meant}, but it would now go to ${now}. Check where your next message goes, then send it again.`;
    await endBeforeWork(attempt, 'failed', why, { error: 'recipient changed' });
    return false;
  }
  // The turn names the model it goes to, fixed now: Settings may choose another model for the next message while
  // this one runs, and the transcript keeps saying which model each turn was for.
  // A routed turn says its tier, and an escalated one the tier that tried first (#3866). Until this model is named,
  // the turn is still the earlier one's, which had answered.
  msg.model = {
    provider: ad.provider,
    id: ad.model,
    label: attempt.label,
    ...(ad.onDevice ? { onDevice: ad.onDevice } : {}),
    ...(ad.auto ? { auto: true } : {}),
    ...(server ? { localServer: server } : {}),
    ...(ctl.target ? { tier: ctl.target.tier } : {}),
    ...(ctl.carried ? { escalatedFrom: ctl.carried.from } : {})
  };
  run.reached = false;
  attempt.destination = askDestination({ provider: ad.provider, localServer: server, onDevice: !!ad.onDevice }, !!run.delegation);
  attempt.fitDestination = attempt.teacher
    ? askDestination(
        { provider: attempt.teacher === 'siteorigin' ? 'siteorigin' : 'local', onDevice: attempt.teacher !== 'siteorigin' },
        !!run.delegation
      )
    : attempt.destination;
  owner.emitMessage(run, msg);
  attempt.limitMs = ad.provider === 'local' ? LIMITS.localActiveMs : LIMITS.activeMs;
  attempt.timeLimit = `the ${Math.round(attempt.limitMs / 60_000)}-minute time limit`;
  // One that waited its turn (#5169), or was sent while another conversation's request held the site, starts on its
  // own conversation's design (#5170), put there now if the site holds another's.
  const away =
    ask || ctl.carried || run.target === 'draft' || !(run.waited || run.designLater) ? null : await owner.designAtStart(run, session);
  // Stopped while it was put there: the design stays, a step Undo takes back, and the request ends here.
  if (signal.aborted) {
    await endBeforeWork(attempt, 'cancelled', 'Stopped.');
    return false;
  }
  if (away) {
    await finish(attempt, 'failed', away, { error: away });
    return false;
  }
  // A handed-off attempt already holds the checkpoint its rollback took (#3866).
  const lockErr = ask || ctl.carried ? null : await session.beginRun(runId, run.conversationId, run.designs);
  if (lockErr) {
    await finish(attempt, 'failed', lockErr, { error: lockErr });
    return false;
  }
  // A page removed since the request was sent (a removal already on its way lands before the lock) leaves nothing it
  // may change: the run lets go of the project and ends before anything is sent. So does an entry or a layout (#679).
  const entrySent = userMsg.context?.post;
  const entryGone = !!entrySent && !liveEntry(session.state, entrySent.collectionId, entrySent.entryId);
  const layoutSent = userMsg.context?.template;
  const layoutGone =
    !!layoutSent && !liveLayout(session.state, { kind: layoutSent.archive ? 'archive' : 'template', id: layoutSent.collectionId });
  // So do layers selected together (#2064) of which one has gone, or left the others, since the request was checked:
  // an edit already on its way lands before the lock, and the request is never carried out on only some of them.
  const sent = userMsg.context;
  const groupMoved =
    !!sent?.additionalSelections && selectionGroupProblem(session.state, sent.selection, sent.additionalSelections) !== null;
  // So does Make it my own (#3478) for a theme component that can't be made the author's own now: gone with its theme,
  // refused since (Content mode turned on), or with no release of its theme here to read.
  const rebuildSent = !ask && sent?.task === 'rebuild' ? sent.rebuild : undefined;
  const rebuildOf = rebuildSent ? themeDefinition(session.state, rebuildSent.definitionId) : undefined;
  let rebuildGone: string | null = null;
  if (rebuildSent) {
    rebuildGone = !rebuildOf
      ? `“${rebuildSent.name}” is no longer in the site or its theme.`
      : (rebuildRefusal(rebuildOf) ??
        (contentModeOn(session.state)
          ? 'Content mode is on: the site’s design is protected, so no component can be made your own.'
          : null));
    // Read once, here: a request that can't be given the original never runs as an ordinary one.
    if (!rebuildGone && rebuildOf) {
      // Read in the room this model's window leaves; at the default size when the model can't say.
      let scale: number | undefined;
      try {
        scale = designReferenceScale(adCaps(attempt).contextWindowTokens);
      } catch {
        scale = undefined;
      }
      // A brief that can't be read leaves nothing to rebuild from: refused below, letting go of the project.
      try {
        attempt.rebuild = rebuildBrief(session.state, rebuildOf, scale);
      } catch {
        attempt.rebuild = null;
      }
      if (attempt.rebuild) attempt.rebuildPin = { sourceId: attempt.rebuild.definitionId };
      else rebuildGone = `No release of the theme “${rebuildOf.name}” comes from is here to rebuild it from.`;
    }
  }
  // So does one that waited its turn (#5169) for an element or a component design that has gone meanwhile.
  let waitedGone = !ask && run.waited ? waitedTargetGone(session.state, sent, run.selected) : null;
  // A code component's source changes only with Developer mode, which may have been turned off meanwhile.
  const waitedCode =
    !ask && run.waited && sent?.component && Object.hasOwn(session.state.components, sent.component.id)
      ? session.state.components[sent.component.id]
      : undefined;
  // A setting that can't be read leaves it to the tools, which offer no source change without Developer mode.
  if (!waitedGone && waitedCode?.kind === 'code' && !((await deps.codeEnabled?.().catch(() => true)) ?? true))
    waitedGone = codeModeOff(waitedCode.name);
  if (
    !ask &&
    ((userMsg.context?.scope === 'page' && !Object.hasOwn(session.state.pages, userMsg.context.pageId)) ||
      entryGone ||
      layoutGone ||
      groupMoved ||
      rebuildGone ||
      waitedGone)
  ) {
    const entryGoneText = entryGone
      ? (() => {
          const l = entryLabel(entrySent!.title, postEntryNoun(entrySent, session.state));
          return `${l[0].toUpperCase()}${l.slice(1)} is no longer in the site.`;
        })()
      : '';
    const gone = rebuildGone
      ? rebuildGone
      : waitedGone
        ? waitedGone
        : groupMoved
          ? 'Some of the selected layers are no longer where they were.'
          : entryGone
            ? entryGoneText
            : layoutGone
              ? `The ${typeof layoutSent!.name === 'string' && layoutSent!.name.trim() ? layoutSent!.name.trim() : 'collection'} ${layoutSent!.archive ? 'index layout' : 'layout'} is no longer in the site.`
              : `${userMsg.context!.pageTitle || 'That page'} is no longer in the site.`;
    try {
      await session.abortRun();
    } catch (e) {
      // Nothing was changed, but the project may still be held: never reported as a clean end.
      const why = (e as Error).message;
      await finish(attempt, 'failed', `${gone} The request could not let go of the project (${why}). Reopen the project before going on.`, {
        error: why
      });
      return false;
    }
    await finish(attempt, 'failed', `${gone} ${UNCHANGED}`, {
      error: rebuildGone
        ? 'rebuild refused'
        : waitedGone
          ? 'target removed'
          : groupMoved
            ? 'layers moved'
            : entryGone
              ? 'entry removed'
              : layoutGone
                ? 'layout removed'
                : 'page removed'
    });
    return false;
  }
  attempt.startState = structuredClone(session.state);
  attempt.startRevision = session.revision;
  attempt.startDiagnostics = projectDiagnostics(attempt);
  attempt.steps = session.historyInfo();
  attempt.authority = await withCodePartTexts(session, requestAuthority(userMsg.context, session.state));
  // Set up from here on in the same tick, so the request is read against the project its authority was read from.
  await setUpAttempt(attempt);
  return true;
}
