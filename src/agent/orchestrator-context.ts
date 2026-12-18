/**
 * What the model is told: the conversation before the request, the request's own message with its context, the other
 * conversations it names (#5174), and the messages the author sends into the run (#4540).
 */
import { isSampleFinding } from '@pipeline/sample-content';
import { ESCALATION_TEXT } from '@shared/ai-routing';
import { type ChatSteer, answeredImage, replayedChoices, turnQuestions, turnSteers } from '@shared/api';
import { maskCode, maskMentions, messageMentions, withoutCode } from '@shared/chat-mentions';
import { POSTS_COLLECTION_ID, entryNoun, entryNounLower, postEntryNoun } from '@shared/collections';
import { runsOnNode } from '@shared/deploy-target';
import { summaryText } from '@shared/earlier-summary';
import { withoutTurnedOff } from '@shared/health-rules';
import { withoutNoteFeedback } from '@shared/live/notes';
import { STARTUP_BRIEF_NOTE } from '@shared/startup-brief';
import { MAX_REPLAYED_ANSWER } from '@shared/turn-model';
import { summaryNow, turnState } from '@shared/turns';
import type { ElementRef, ProjectState } from '@shared/types';
import { attachedFilesContext, messageTextFiles } from './attached-files';
import {
  compactProjectSummary,
  describeSelection,
  diagnosticsContext,
  layoutGlance,
  projectSummary,
  withThemeUpdates,
  withoutSlotInfo
} from './context';
import { conversationDigests, conversationMentions } from './conversation-digest';
import { attachedComponentNow } from './copied-component';
import { editorRequest } from './editor-message';
import { blueprintSection, exampleSection, retrieveBlueprints, retrieveExamples } from './examples';
import { withSectionCues } from './local-buttons';
import { CONVERSATION_MENTION_NOTE, mentionedNow } from './mentions';
import { liveEntry, selectionRoots } from './scope';
import { pinsContext, replayedPins, replayedScreenshots, screenshotsContext } from './screenshots';
import { selectedText } from './selection';
import { seoViewGlance } from './seo-view-context';
import { shopifyGuidance } from './shopify-tools';
import { asksForComponent, imageAnswer, imageLabel, imageRef, libraryAttachment } from './tools';
import { cutAtWord } from './turn-name';
import type { CanonicalItem } from './types';
import type { Handoff, RunAttempt } from './orchestrator-attempt';
import { groupOpen } from './orchestrator-groups';
import { readRevision, readState } from './orchestrator-project';
import { editingComponent, placedOnPage, savedImages, steerReplay, steerText, withAttachments } from './orchestrator-prompts';
import { endpointGuidance } from './orchestrator-shared';

/** How much of a carried request the context repeats once the request has left the replayed conversation (#3863). */
const CARRIED_REQUEST_CHARS = 1500;

/** The address and name as they are now, even when this request waited for an earlier edit. */
function collectionPageGlance(state: ProjectState, collectionId: string) {
  const settings = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId].settings : null;
  if (!settings?.route) return { collectionId, gone: true };
  return {
    collectionId,
    name: settings.name,
    route: settings.route,
    custom: !!settings.archiveTemplate,
    note: 'The author is previewing this collection’s index in Pages. It lists published entries. The index settings control this listing and the entry layout controls individual entries. Do not create a duplicate page.'
  };
}

/**
 * What the escalated model is told of the attempt before it (#3866), at most 800 characters in all. The checks may
 * name things only the undone changes had, and it is told so.
 */
const earlierAttemptNote = (h: Pick<Handoff, 'from' | 'detail'>) => {
  const note = `A smaller model tried this request first and could not finish: ${ESCALATION_TEXT[h.from.reason]}. Its changes were undone, so the project is as it was before the request.${h.detail ? ` What failed (it may name things only those changes had): ${h.detail}` : ''}`;
  return note.length > 800 ? `${note.slice(0, 799)}…` : note;
};

/** What Undo and Redo would step now, read as each step's tools are chosen. */
export function historyNext(attempt: RunAttempt) {
  const h = attempt.session.historyInfo();
  const cut = (l: string) => cutAtWord(l, 120);
  return { undoTakesBack: h.undoLabel ? cut(h.undoLabel) : null, redoPutsBack: h.redoLabel ? cut(h.redoLabel) : null };
}

export async function readBranches(attempt: RunAttempt, ids: string[]) {
  const { run, session, branchSources, owner } = attempt;

  for (const id of new Set(ids)) {
    if (branchSources.has(id) || id === run.conversationId) continue;
    const conversation = await owner.readConversation(id).then(
      (s) => structuredClone(s.conversation),
      () => null
    );
    const diff = conversation && session.branchDesignDiff ? await session.branchDesignDiff(id).catch(() => null) : null;
    // The state inspect_variation reads it at (#5178): the head its digest was compared at, or its head now when it
    // could not be compared.
    const head = !conversation
      ? null
      : diff?.ok && diff.head
        ? diff.head
        : session.branchDesignHead
          ? await session.branchDesignHead(id).catch(() => null)
          : null;
    branchSources.set(id, { conversation, diff, head });
  }
}

export function steerBranches(steers: ChatSteer[]) {
  return steers.flatMap((s) => conversationMentions(messageMentions(s.text)).map((m) => m.conversationId));
}

function branchDigest(attempt: RunAttempt, m: { conversationId: string }) {
  const { run, branchSources, requestBranches } = attempt;

  if (attempt.branchDigests?.detail !== attempt.branchDetail)
    attempt.branchDigests = {
      detail: attempt.branchDetail,
      digests: conversationDigests(requestBranches, branchSources, { detail: attempt.branchDetail, currentId: run.conversationId })
    };
  return attempt.branchDigests.digests.get(m.conversationId);
}

/** Whether the request a "continue" carries on has left the messages replayed in full, as they stand now. */
export function carriedOut(attempt: RunAttempt) {
  const { earlier, request, requestGate, continuing } = attempt;

  return continuing && !!requestGate && !earlier.slice(attempt.replayFrom).some((m) => m.role === 'user' && m.text === request);
}

/** The earlier conversation as the model hears it: the summary, labelled, then the recent messages as they were said. */
export function historyItems(attempt: RunAttempt): CanonicalItem[] {
  const { earlier, steps } = attempt;

  const items: CanonicalItem[] = [];
  // Its standing is read from History now, so a turn undone after it was summarised says so.
  if (attempt.summary) items.push({ kind: 'user', text: summaryText(attempt.summary, steps) });
  for (const h of earlier.slice(attempt.replayFrom)) {
    // A transcript is read back from disk: an entry that is not a message is left out.
    if (!h || typeof h !== 'object') continue;
    if (h.role === 'user') {
      // A transcript is read back from disk: only text is replayed, never anything else a malformed one holds.
      const said = withAttachments(typeof h.text === 'string' ? h.text : '', h.images, messageTextFiles(h), [
        ...replayedScreenshots(h),
        ...replayedPins(h)
      ]);
      if (said) items.push({ kind: 'user', text: said });
    } else {
      // Questions asked during an earlier request, and their answers, are replayed in the order they were said, with
      // what the author sent into it as it ran (#4540) where the model heard it. One it never heard is not replayed.
      const unanswered: string[] = [];
      const steers = turnSteers(h).filter((s) => s.heard);
      const questions = turnQuestions(h);
      const steered = (from: number, to = from) => {
        for (const s of steers) {
          const at = typeof s.asked === 'number' ? s.asked : 0;
          if (at >= from && at <= to) items.push({ kind: 'user', text: steerReplay(s.text) });
        }
      };
      for (const [i, q] of questions.entries()) {
        steered(i);
        // A transcript is read back from disk: anything malformed is left out rather than stopping the request.
        if (typeof q?.text !== 'string' || !q.text.trim()) continue;
        if (typeof q.answered !== 'string') {
          // The pictures it offered are named, so "the second one" can still be found.
          const offered = savedImages(q.images);
          unanswered.push(
            `I asked "${q.text}", but the request ended before it was answered.${offered.length ? ` It offered ${offered.map(imageLabel).join(', ')}.` : ''}`
          );
          continue;
        }
        const images = savedImages(q.images);
        // A choice's line on what it entails is heard with it, so a follow-up can weigh the trade-off again (#2537).
        const choices = [...images.map(imageLabel), ...replayedChoices(q)];
        items.push({ kind: 'assistant', text: choices.length ? `${q.text}\nChoices: ${choices.join(' | ')}` : q.text, toolCalls: [] });
        // An image answer names the image it chose; a very long pasted answer is replayed in part, as a live tool
        // result would be.
        const picked = answeredImage(q, images);
        items.push({
          kind: 'user',
          text: picked
            ? imageAnswer(picked)
            : q.answered.length > MAX_REPLAYED_ANSWER
              ? `${q.answered.slice(0, MAX_REPLAYED_ANSWER)}…`
              : q.answered
        });
      }
      steered(questions.length, Infinity);
      // The turn as it was said, with where its change stands now: History's to say, not the summary's.
      const turn = h.result ? turnState(h, steps) : null;
      const r = turn?.result;
      const undone = turn?.standing === 'undone';
      // A run stopped at its budget lists what it already did, so "continue" picks up where it left off: only while
      // those changes are known to be in the site.
      const done =
        r?.incomplete && r.canUndo && r.changes.length && turn?.standing === 'applied' && !turn.partlyUndone
          ? ` Changes made so far: ${r.changes.map((c) => c.label).join('; ')}.`
          : '';
      const unsure = !!r?.incomplete && r.canUndo && turn?.standing === 'unknown';
      const standing = undone
        ? ' These changes were undone afterwards.'
        : turn?.partlyUndone
          ? ' Some of these changes were undone afterwards, and the rest kept.'
          : unsure
            ? ' Whether these changes are still in the site is not known.'
            : '';
      const summary = turn ? summaryNow(turn) : '';
      const said = summary || h.text ? (summary || h.text) + done + standing : '';
      const text = [said, ...unanswered].filter(Boolean).join(' ');
      if (text) items.push({ kind: 'assistant', text, toolCalls: [] });
    }
  }
  return items;
}

// What a compact model can edit now. Restore the placement's other settings when the model requests them.
export function textOnly(attempt: RunAttempt) {
  return attempt.current.tools.some((t) => t.name === 'set_selected_text') && !groupOpen(attempt, 'selection_fields');
}

export function selectionNow(attempt: RunAttempt) {
  const { partTexts, selected, ctx } = attempt;

  return ctx
    ? describeSelection(readState(attempt), ctx.selection, {
        operations: attempt.current.tools.some((t) => t.name === 'apply_operations'),
        texts: partTexts,
        ...(selected && textOnly(attempt) ? { textFields: selectedText(readState(attempt), selected) } : {})
      })
    : null;
}

/** The worked examples for the request, with shop sections once the run may place them: a small one asks for them (#3863). */
export function examplesNow(attempt: RunAttempt) {
  const { userMsg, session, ask, minimal } = attempt;

  return attempt.authority.kind === 'site' && !ask && !minimal
    ? retrieveExamples(
        session.state,
        maskCode(userMsg.text),
        3,
        attempt.current.focused,
        (!attempt.current.focused && !attempt.current.progressive) || groupOpen(attempt, 'shop') || !!session.state.site.shopify,
        groupOpen(attempt, 'section_blocks')
      ).map(exampleSection)
    : [];
}

// A component request, with the tool that builds one whole, starts from a worked call or two of that tool.
// A small model asks for the components group itself (#3863): its blueprints come with the tool, on the step after.
export function blueprintsNow(attempt: RunAttempt) {
  const { session, componentTask, requested, minimal, requestText } = attempt;

  return !minimal &&
    attempt.current.tools.some((t) => t.name === 'upsert_managed_component') &&
    (componentTask || asksForComponent(requestText) || requested.has('components'))
    ? retrieveBlueprints(session.state, requestText).map(blueprintSection)
    : [];
}

// An image still waiting for the author's own picture is the author's to choose (Project health and validate_project
// list it): left out of what every request carries.
export function diagnostics(attempt: RunAttempt): ReturnType<typeof diagnosticsContext> {
  const { startBuild, indent, diagnosticOrder, startRules, authority } = attempt;
  // A selection cannot fix a warning on another page. Small offline editors
  // sometimes attribute that warning to the field they just changed. Keep
  // every error, and leave whole-site checks and Project health untouched.
  const selectedPage =
    attempt.toolCaps.sectionEdits && !attempt.ask && authority.kind === 'selection' && authority.owner.kind === 'page'
      ? authority.owner.id
      : undefined;

  return diagnosticsContext(
    // Sample content still to replace is the author's to review in Project health, not a problem for every request
    // to carry: validate_project lists it, after the rest.
    withoutTurnedOff([...attempt.startDiagnostics, ...startBuild], startRules).filter(
      (d) =>
        d.code !== 'IMAGE_UNFILLED' &&
        !isSampleFinding(d) &&
        !(selectedPage && d.severity === 'warning' && d.owner?.kind === 'page' && d.owner.id !== selectedPage)
    ),
    diagnosticOrder,
    attempt.diagnosticsRoom,
    attempt.current.tools.some((t) => t.name === 'validate_project')
      ? 'validate_project shows them'
      : 'the author sees them in Project health',
    indent
  );
}

/**
 * The layers selected together with the selection (#2064), each described as the selection is while the room a page's
 * first look would have lasts, and past that by its ID alone, for inspect_element to read: every one is named.
 */
export function selectedTogether(attempt: RunAttempt, refs: ElementRef[]) {
  const { ask, constrainedJson, glanceChars } = attempt;

  let room = glanceChars;
  return refs.map((r) => {
    const d = describeSelection(readState(attempt), r, { operations: !(constrainedJson && attempt.current.focused && !ask) });
    const size = d ? JSON.stringify(d).length : 0;
    if (d && size <= room) {
      room -= size;
      return d;
    }
    return { owner: r.owner, nodeId: r.nodeId, details: 'not shown here: inspect_element reads it' };
  });
}

/**
 * Whether the SEO view's note may name the post writer: a small site run has it only with its entries (#5496), and
 * until then the note points to request_tools.
 */
export function seoPosts(attempt: RunAttempt) {
  return (
    !(attempt.current.focused && attempt.current.mode === 'site') || attempt.current.tools.some((t) => t.name === 'upsert_collection_entry')
  );
}

// The flat tools take no page or node IDs. Keep unrelated IDs out of the choice and put the author's
// latest words next to the answer, including on follow-ups, so an earlier edit is not replayed.
export function direct(attempt: RunAttempt) {
  return textOnly(attempt) && !!attempt.selection?.text;
}

/** This request's own message: what a new conversation would still have to send. */
export function requestMessage(attempt: RunAttempt) {
  const {
    run,
    userMsg,
    request,
    ctl,
    attachedCopy,
    session,
    ask,
    startedSite,
    shownLayout,
    delegation,
    codeEnabled,
    constrainedJson,
    requestFiles,
    requestShots,
    requestPins,
    shots,
    requestBranches,
    ctx,
    indent
  } = attempt;

  const context = JSON.stringify(
    {
      // A request handed on from a smaller model (#3866): what stopped it, so this attempt does not repeat it. The
      // app says it; nothing that model wrote is replayed.
      ...(ctl.carried ? { earlierAttempt: earlierAttemptNote(ctl.carried) } : {}),
      // A post open in the Posts workspace is what the request is about, not the page under the writer.
      ...(ctx?.post
        ? (() => {
            const stNow = readState(attempt);
            const col = Object.hasOwn(stNow.collections ?? {}, ctx.post.collectionId)
              ? stNow.collections[ctx.post.collectionId]
              : undefined;
            return {
              currentPost: {
                collectionId: ctx.post.collectionId,
                entryId: ctx.post.entryId,
                title: liveEntry(stNow, ctx.post.collectionId, ctx.post.entryId)?.title ?? ctx.post.title,
                noun: col ? entryNoun(col) : postEntryNoun(ctx.post, stNow)
              }
            };
          })()
        : shownLayout
          ? // A collection layout open on the canvas: what the request changes, with the collection whose entries it shows.
            { currentLayout: layoutGlance(readState(attempt), shownLayout.owner, shownLayout.label, attempt.layoutChars, indent) }
          : ctx?.listing
            ? { currentCollectionPage: collectionPageGlance(readState(attempt), ctx.listing.collectionId) }
            : ctx?.seo
              ? // The SEO view's Overview or an archive (#1962): no page is in front, so none is named as the one in view.
                {
                  seoView: seoViewGlance(readState(attempt), ctx.seo, seoPosts(attempt))
                }
              : {
                  currentPage:
                    (attempt.glance && attempt.toolCaps.sectionEdits && !ask && !delegation && !attempt.selected
                      ? withSectionCues(readState(attempt), attempt.glance, maskCode(userMsg.text), attempt.glanceRoom, indent)
                      : attempt.glance) ??
                    (attempt.authority.kind === 'page' && ctx && attempt.authority.pageId !== ctx.pageId
                      ? { id: attempt.authority.pageId, title: readState(attempt).pages[attempt.authority.pageId]?.title }
                      : ctx
                        ? { ...(!direct(attempt) ? { id: ctx.pageId } : {}), title: ctx.pageTitle }
                        : null)
                }),
      // What the author told the startup chat before the project was made (#5341): background, with the first request alone.
      ...(run.startupBrief ? { startupBrief: { note: STARTUP_BRIEF_NOTE, ...run.startupBrief } } : {}),
      // Edit everywhere: the request is about this component's design, shown through a placement on currentPage.
      ...(ctx?.component ? { editingComponent: editingComponent(readState(attempt), ctx.component) } : {}),
      selection: attempt.selection ? { label: ctx?.selectionLabel, ...attempt.selection } : null,
      // The layers selected together with it in Layers (#2064): the request is about every one of them.
      ...(attempt.selection && ctx?.additionalSelections?.length
        ? { selectedTogether: selectedTogether(attempt, ctx.additionalSelections) }
        : {}),
      previewWidth: ctx?.viewport,
      // The request a "continue" carries on, once it has left the conversation the model hears in full (#3863): a
      // small model chooses its tools from it, which the summary may have cut short.
      ...(carriedOut(attempt) ? { continuesRequest: cutAtWord(withoutNoteFeedback(withoutCode(request!)), CARRIED_REQUEST_CHARS) } : {}),
      // What Undo and Redo would step, by History's labels (#1405): data like the rest, which a guest's edit may
      // have named, so it is never put in the tool's instructions.
      ...(attempt.current.tools.some((t) => t.name === 'step_history') ? { history: historyNext(attempt) } : {}),
      // The library images and documents the user attached: their names, a document's format, and asset IDs only,
      // never the files (#679, #1924); search_assets reads what the library says about them.
      // The items the message names with `@` (#1999), by their IDs, as the site has them now.
      ...(ctx?.mentions?.length ? { mentioned: mentionedNow(readState(attempt), ctx.mentions, (m) => branchDigest(attempt, m)) } : {}),
      // How to read the conversations among them (#5174), only when there are any.
      ...(requestBranches.length ? { mentionedConversations: CONVERSATION_MENTION_NOTE } : {}),
      // The copied component the author attached (#3476), by its ID, as the site has it now.
      ...(attachedCopy ? { attachedComponent: attachedComponentNow(readState(attempt), attachedCopy) } : {}),
      ...(userMsg.images?.length
        ? {
            attachedImages: userMsg.images.map((i) => {
              const live = libraryAttachment(session.state, i.assetId);
              return live ? imageRef(live) : { ...i, removed: true };
            })
          }
        : {}),
      // The text files the user attached as source copy (#1925): each whole, or its start, within the window's room.
      ...(requestFiles.length ? { attachedFiles: attachedFilesContext(requestFiles, attempt.fileChars) } : {}),
      // The canvas screenshots the user captured (#4538): what each was taken of, beside the pictures themselves.
      ...(requestShots.length ? { screenshots: screenshotsContext(requestShots, shots.shown) } : {}),
      // The comment pins the user dropped on the canvas and sent together (#4547): the element each is on, by its IDs,
      // where, and which picture is its crop. The message names each by number.
      ...(requestPins.length ? { pins: pinsContext(requestPins, requestShots, shots.shown) } : {}),
      // A constrained edit run without code has no code tool to steer away from; a question may still be about code.
      ...(attempt.toolCaps.sectionEdits && !codeEnabled && !ask && !delegation
        ? {
            customCode:
              'Developer mode is off. For custom Svelte code, leave the site unchanged and explain how to enable Developer mode in Settings > General. Do not substitute a visual section without permission.'
          }
        : constrainedJson && !ask && !codeEnabled
          ? {}
          : {
              customCode: codeEnabled
                ? 'allowed (code is checked before saving)'
                : `not available for components: use theme components, primitives and styles only (a source's converter is not component code)${delegation ? '' : '. Developer mode is off: when what the user asks needs code, say that it needs Developer mode, which they can turn on in Settings > General (you cannot)'}`
            }),
      // The site's own server code, while its tools are offered (#1974): what they reach and who allows what.
      ...(attempt.current.tools.some((t) => t.name === 'list_endpoints')
        ? {
            apiEndpoints: endpointGuidance(
              attempt.current.tools.some((t) => t.name === 'create_endpoint'),
              runsOnNode(readState(attempt).site)
            )
          }
        : {}),
      // The site's Shopify store, while its tools are offered (#3222).
      ...(attempt.current.tools.some((t) => t.name === 'list_shopify_catalogue')
        ? { shopify: shopifyGuidance((n) => attempt.current.tools.some((t) => t.name === n)) }
        : {}),
      allowedScope: direct(attempt)
        ? 'Only the selection. Ask with request_wider_scope to change more.'
        : ask
          ? 'nothing: this is a read-only question'
          : attempt.authority.kind === 'site'
            ? 'whole site'
            : attempt.authority.kind === 'page'
              ? `only ${attempt.authority.label} (page ${attempt.authority.pageId}): its sections and its own settings, unless the user approves more via request_clarification with widenScope`
              : attempt.authority.kind === 'entry'
                ? (() => {
                    const stNow = readState(attempt);
                    const col = Object.hasOwn(stNow.collections ?? {}, attempt.authority.collectionId)
                      ? stNow.collections[attempt.authority.collectionId]
                      : undefined;
                    const noun = col ? entryNounLower(col) : attempt.authority.collectionId === POSTS_COLLECTION_ID ? 'post' : 'entry';
                    return `only ${attempt.authority.label} (${attempt.authority.collectionId}/${attempt.authority.entryId}): its words, details and address, filed under categories the collection already has. A new ${noun}, a new category or any page needs the user's approval via request_clarification with widenScope`;
                  })()
                : attempt.authority.kind === 'template'
                  ? `only ${attempt.authority.label} (owner ${attempt.authority.owner.kind}:${attempt.authority.owner.id}): its sections and elements, for every entry it shows. A page, the shared header or footer, a component's design, the collection's fields or its entries need the user's approval via request_clarification with widenScope`
                  : attempt.authority.kind === 'component'
                    ? `only the ${attempt.authority.label} component's own design (owner component:${attempt.authority.definitionId}): its nodes and its properties, defaults, parts, variants and slots, unless the user approves more via request_clarification with widenScope`
                    : attempt.authority.part
                      ? `only the selected part${attempt.authority.part.partId ? ` "${attempt.authority.part.partId}"` : ''}${attempt.authority.part.itemId ? ` of item ${attempt.authority.part.itemId}` : ''} of ${attempt.authority.label} (owner ${attempt.authority.owner.kind}:${attempt.authority.owner.id}, node ${attempt.authority.nodeId}): the content it shows and its styles, nothing else in the component, unless the user approves more via ${attempt.current.tools.some((t) => t.name === 'request_wider_scope') ? 'request_wider_scope' : 'request_clarification with widenScope'}`
                      : attempt.authority.others?.length
                        ? `only ${attempt.authority.label}, the layers selected together (owner ${attempt.authority.owner.kind}:${attempt.authority.owner.id}, nodes ${selectionRoots(attempt.authority).join(', ')}, which a call's scope targetIds may name several of): each of them and what is inside it, never what holds them, unless the user approves more via ${attempt.current.tools.some((t) => t.name === 'request_wider_scope') ? 'request_wider_scope' : 'request_clarification with widenScope'}`
                        : `only ${attempt.authority.label} (owner ${attempt.authority.owner.kind}:${attempt.authority.owner.id}, node ${attempt.authority.nodeId}) unless the user approves more via ${attempt.current.tools.some((t) => t.name === 'request_wider_scope') ? 'request_wider_scope' : 'request_clarification with widenScope'}`,
      ...(attempt.diagnosticsRoom > 0 ? { diagnostics: diagnostics(attempt) } : {}),
      // A selection, page or component edit needs that, not the whole site; the rest is one read away if it is widened.
      // As the run started: a narrow one allowed more keeps its compact summary, which its window was fitted to.
      project: textOnly(attempt)
        ? { revision: readRevision(attempt), site: { name: readState(attempt).site.name } }
        : !startedSite ||
            (attempt.current.focused && ((ask && attempt.current.progressive) || attempt.toolCaps.toolSelection === 'compact'))
          ? compactProjectSummary(
              readState(attempt),
              readRevision(attempt),
              attempt.authority.kind === 'page' ? attempt.authority.pageId : ctx?.pageId
            )
          : projectSummary(readState(attempt), readRevision(attempt), ctx?.pageId),
      // A page's sections whose installed components the theme has a newer version of (a site run's are in project).
      ...(attempt.authority.kind === 'page' && !ask
        ? withThemeUpdates(readState(attempt), placedOnPage(readState(attempt), attempt.authority.pageId))
        : {}),
      ...(attempt.examples.length ? { workedExamples: attempt.examples } : {}),
      ...(attempt.blueprints.length ? { componentBlueprints: attempt.blueprints } : {})
    },
    // Wherever a placement is summarized: the page, a selection, the shared header and footer.
    attempt.slotDetails ? undefined : withoutSlotInfo,
    indent
  );
  return editorRequest(userMsg.text, context, direct(attempt) || attempt.toolCaps.toolSelection === 'compact');
}

/** A message the author sent into the run (#4540), as the model hears it, with the items it names as they are now. */
export function steerItem(attempt: RunAttempt, s: ChatSteer): CanonicalItem {
  const { run, branchSources, toldBranches } = attempt;

  const named = messageMentions(s.text);
  // The conversations it names are told in short (#5174), so a message added mid-run never crowds out the request's
  // own; one an earlier message told the model of is named, never told again.
  const branches = conversationMentions(named);
  const fresh = branches.filter((m) => !toldBranches.has(m.conversationId));
  const digests = fresh.length ? conversationDigests(fresh, branchSources, { detail: 'compact', currentId: run.conversationId }) : null;
  for (const m of fresh) if (digests?.get(m.conversationId)?.design) toldBranches.add(m.conversationId);
  const text = steerText(
    s.text,
    mentionedNow(
      readState(attempt),
      named,
      (m) => digests?.get(m.conversationId) ?? { kind: m.kind, conversationId: m.conversationId, name: m.label, toldAbove: true }
    )
  );
  return { kind: 'user', text: fresh.length ? `${text}\n${CONVERSATION_MENTION_NOTE}` : text };
}

/**
 * An address the author's message names is one they named (#3270), as one typed in an answer is: never one inside a
 * mention, which is the project's own.
 */
export function nameSteer(attempt: RunAttempt, s: ChatSteer) {
  return attempt.webPages?.name(maskMentions(s.text));
}

/**
 * The conversations the messages waiting to be heard name (#5174), read before they are heard, so the model hears
 * each with its digest: again for any sent meanwhile, until none names one not read yet. Hearing them stays in one
 * tick with what follows it.
 */
export async function readSteerBranches(attempt: RunAttempt) {
  const { run, msg, branchSources, staged } = attempt;

  for (;;) {
    const waiting = turnSteers(msg).filter((s) => !s.heard && !staged.includes(s));
    const ids = steerBranches(waiting).filter((id) => !branchSources.has(id) && id !== run.conversationId);
    if (!ids.length) return;
    await readBranches(attempt, ids);
  }
}

/**
 * Put what the author has sent into the run since its last step into the next request, in the order they sent it
 * (#4540): true when there was any. Each keeps how many questions the turn had asked by then, so a later request
 * replays it in its place.
 */
export function hearSteers(attempt: RunAttempt): boolean {
  const { msg, items, staged } = attempt;

  const waiting = turnSteers(msg).filter((s) => !s.heard && !staged.includes(s));
  if (!waiting.length) return false;
  const asked = turnQuestions(msg).length;
  for (const s of waiting) {
    items.push(steerItem(attempt, s));
    nameSteer(attempt, s);
    s.asked = asked;
    staged.push(s);
  }
  return true;
}

/**
 * The model has started answering a request with them in it: they are heard, true when there were any. A request
 * that never reached it (a limit met, a refusal for its length, Stop before it answered) leaves them unheard, which
 * the turn says.
 */
export function heardSteers(attempt: RunAttempt) {
  const { run, msg, staged, owner } = attempt;

  if (!staged.length) return;
  for (const s of staged.splice(0)) s.heard = true;
  attempt.steeredSince = true;
  // What follows answers the author's new words, so it is no retry of what was refused before them (#6941).
  attempt.retries.forget();
  owner.emitMessage(run, msg);
}
