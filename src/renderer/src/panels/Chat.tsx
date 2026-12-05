import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, BookOpen, Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleHelp, CircleStop, Clock, Component, Cpu, Download, ExternalLink, FileText, Globe, History, ImagePlus, Info, KeyRound, LayoutTemplate, MessageCircleQuestionMark, MousePointerClick, Palette, PanelBottom, PanelTop, Paperclip, Pencil, Play, Plus, RefreshCw, RotateCcw, Search, Settings2, SlidersHorizontal, Square, Trash2, TriangleAlert } from 'lucide-react';
import { answeredImage, choiceDescription, codeModeOff, turnQuestions, grantsWider, type ChatActivity, type ChatChange, type ChatContext, type ChatEditScope, type ChatGeneratedFile, type ChatImageRef, type ChatMessage, type ChatQuestion, type ConversationSummary, type FieldLocation, type ProviderId } from '@shared/api';
import { entryLabel, inSentence, postEntryNoun } from '@shared/collections';
import { NEW_CONVERSATION, storedTitle } from '@shared/conversations';
import type { ElementRef, ProjectState } from '@shared/types';
import { refLabel, resolveRef } from '../lib/model';
import { setAiFeatures } from '../lib/ai-switch';
import { selectsWholePlacement } from '@shared/part-selection';
import { api, canvasTarget, getState, layoutChange, refreshProviders, saveLocal, saveSettings, sendPicksAhead, setState, shownRun, toast, useStore, confirmDialog, selectChatDraft, selectChatImages, setChatDraft, inspectorFocusRequest, openThread, openRunThread, replaceThread } from '../store';
import { afterSendMessage, afterSendTextFiles, attachableRef, attachImage, draftFor, imagesFor, MAX_CHAT_IMAGES, lastSentText, moveDraft, moveImages, moveTextFiles, textFilesFor, unsentDrafts, withDraft, withImages, withTextFiles } from '../lib/chatDrafts';
import { importAnswerImage, importIntoChat, importPastedAnswerImage, importPastedIntoChat, isFileDrag, pastedImageFiles, retargetDrops } from '../lib/chat-drop';
import { modelLines, nextRecipient, recipientText, sameRecipient, switchNotice, switchNoticeText, turnRecipient } from '../lib/chatRecipient';
import { fullModelId, providerLabel, remoteServerHost, turnModelText, type TurnModel } from '@shared/turn-model';
import { localServerKey } from '@shared/local';
import { modelPickerRows, type LocalListing, type ModelPickerRow } from '../lib/modelPicker';
import { carryPick, chatAi, chatModelFor, defaultChatModel, defaultPatch, pickFor, sameChatModel, storedPick, storePick, type ChatModel } from '../lib/chatModel';
import { newId } from '@shared/ids';
import { holdQueuedAfter, queuedContext, queuedFor, queuedStep, queuedTarget, sameDestination, updateQueued, withQueued, type QueuedMessage } from '../lib/chatQueue';
import { componentReachText } from '../lib/component-reach';
import { chatContextFor, codeDesign, composerScope, editScope, layoutName, requestTarget, retryView, seoChatView, seoViewName, targetKey, targetOf, grantedScope, withGrant } from '../lib/chatTarget';
import { CHAT_FOCUS_WAIT_MS, chatFocusStep } from '../lib/page-start';
import { chatSuggestions, workspaceStarters } from '../lib/chatSuggestions';
import { AI_ATTACHMENT_FACTS } from '../lib/ai-privacy';
import { readTextFile, sizeLabel } from '@shared/chat-text-files';
import { downloadFormatLabel, storedGeneratedFiles } from '@shared/chat-downloads';
import { auditOnce } from '../lib/seo-health';
import { headroomWarning, replayedWords, smallToolsCover } from '../lib/chatHeadroom';
import { contentChoiceCount, groupName, liveGroup, openCollectionList, openComponentStudio, openFromChat, openLayout, openPost, selectPage, showArchiveLayout } from '../lib/actions';
import { openChangeView, openEditorDestination } from '../lib/open-destination';
import { listedCollection, postShown, postWorkspace } from '../lib/posts';
import { entryNounLower, isReadOnlyCollection, nothingOpenStep } from '../lib/content';
import { activeWorkspace } from '../lib/workspace';
import { seoDocument } from '../lib/seo-view';
import { compactSidePanels } from '../lib/layout';
import { saveOpenPost } from '../lib/post-draft';
import { answerOnly, canOpen, changeTarget, changeText, checksOf, continueContext, locationTarget, ownChanges as turnOwnChanges, resumableId, storedLocations, retryableId, picturedEntryId, reviewEntryId, reviewNote, saysUnchanged, standingNote, undoableId as undoableTurn } from '../lib/result';
import { summaryNow, turnState } from '@shared/turns';
import { SAYS_DEVELOPER_MODE } from '@engine/developer-mode';
import { chatBusy, clearRefusal, composerAction, imageLabels, isClearCommand, isPaused, offeredImages, questionHint, shownQuestions, waitingQuestion, type WaitingQuestion } from '../lib/chatQuestions';
import { isImeComposing } from '../lib/ime';
import { composerKeyHint } from '../lib/shortcut-keys';
import { afterSendCopy, attachedCopyFor, moveAttachedCopy, withAttachedCopy } from '../lib/chatCopiedComponent';
import { componentCopyHere, confirmedComponentCopy } from '../lib/clipboard';
import { insertMention, mentionMenuShows, mentionOptions, mentionQuery, type MentionOption, type MentionQuery } from '../lib/chatMentions';
import { MAX_MENTIONS, mentionSpans, messageMentions, plainMentions } from '@shared/chat-mentions';
import { requestRoutingReview } from '../lib/formRoutingReview';
import { textBlocks, textSpans, type TextBlock, type TextSpan } from '../lib/model-text';
import { perfCount, perfOn, perfWork } from '../lib/perf';
import { externalLink, PROVIDER_BILLING_URLS } from '@shared/links';
import { confirmOpenExternal } from '../lib/open-external';
import { DisclosureMark, openMenus, Spinner, useMenu, type MenuItem } from '../components/ui';
import { TurnPictures } from '../components/TurnPictures';
import { Tooltip } from '../components/Tooltip';
import { AttachCopyOffer, CopiedComponentChip, ImageChips, ImageChoices, MissingImageChoices, TextFileChips } from '../components/ChatImages';
import { QuestionChoice } from '../components/QuestionChoice';
import { CopyText } from '../components/CopyText';
import { attachTextFilesToChat, readDroppedTextFiles, splitDrop } from '../lib/chat-text-attach';
import { useRoutingReviewShown } from '../components/FormRoutingHost';
import { ConversationsModal } from './Conversations';
import { activityHint, runLabel } from '../lib/conversations';
import './Chat.css';

/**
 * A link in model text: its words, with the address it goes to on hover. It never navigates the editor and can't be
 * dragged out; a click (also a middle click) shows the address in the confirmation, and the page opens from there.
 */
function MdLink({ href, children }: { href: string; children: ReactNode }) {
  const open = (e: MouseEvent) => {
    e.preventDefault();
    const link = externalLink(href);
    if (link) confirmOpenExternal(link);
  };
  return (
    // Not draggable: a link dropped on a browser would open there without the confirmation.
    <Tooltip label={children === href ? undefined : href}>
      <a className="md-link" href={href} draggable={false} onDragStart={(e) => e.preventDefault()} onClick={open} onAuxClick={(e) => e.button === 1 && open(e)}>
        {children}
      </a>
    </Tooltip>
  );
}

/** The spans of a line of model text: bold, italic, struck through, code, line breaks and links, all as plain React elements. */
function Spans({ spans }: { spans: TextSpan[] }) {
  return (
    <>
      {spans.map((s, i) => {
        if (typeof s === 'string') return s;
        if (s.kind === 'br') return <br key={i} />;
        // A short name (a file, a class, a value) never breaks inside itself: it moves to the next line whole, with the
        // punctuation that touches it. Only a token too long for the column wraps.
        if (s.kind === 'code') return <code key={i} className={s.text.length <= 28 ? 'whole' : undefined}>{s.text}</code>;
        if (s.kind === 'link')
          return (
            <MdLink key={i} href={s.href}>
              <Spans spans={s.spans} />
            </MdLink>
          );
        const Tag = s.kind;
        return (
          <Tag key={i}>
            <Spans spans={s.spans} />
          </Tag>
        );
      })}
    </>
  );
}

/** Minimal, safe inline formatting for model text (textSpans): never HTML, and only web pages as links. */
function Inline({ text }: { text: string }) {
  return <Spans spans={textSpans(text)} />;
}

function Block({ block: b }: { block: TextBlock }) {
  switch (b.kind) {
    case 'code': {
      const code = b.lines.join('\n');
      return (
        <div className="md-code-block">
          {/* A fence still opening has nothing to copy yet. */}
          {code && <CopyText text={code} what="code block" className="md-copy" />}
          <pre className="md-code">
            <code>{code}</code>
          </pre>
        </div>
      );
    }
    case 'ul':
    case 'ol': {
      const List = b.kind;
      return (
        <List start={b.kind === 'ol' ? b.start : undefined}>
          {b.items.map((item, i) => (
            <li key={i}>
              <Inline text={item.lines.join('\n')} />
              {item.blocks.map((inner, j) => (
                <Block key={j} block={inner} />
              ))}
            </li>
          ))}
        </List>
      );
    }
    case 'quote':
      return (
        <blockquote>
          {b.blocks.map((inner, i) => (
            <Block key={i} block={inner} />
          ))}
        </blockquote>
      );
    case 'table':
      return (
        <div className="md-table">
          <table>
            <thead>
              <tr>
                {b.head.map((cell, i) => (
                  <th key={i}>
                    <Inline text={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>
                      <Inline text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'hr':
      return <hr />;
    default:
      return (
        <p className={b.kind === 'lead' ? 'md-lead' : undefined}>
          <Inline text={b.lines.join('\n')} />
        </p>
      );
  }
}

/** Model text as the reader expects it (textBlocks). One paragraph stays inline, so a short reply is a plain line of text. */
export function Md({ text }: { text: string }) {
  perfCount('chat.textParses');
  const shown = textBlocks(text);
  const [first] = shown;
  if (shown.length <= 1 && (!first || first.kind === 'p'))
    return (
      <span className="md">
        <Inline text={first?.lines.join('\n') ?? ''} />
      </span>
    );
  return (
    <div className="md">
      {shown.map((b, i) => (
        <Block key={i} block={b} />
      ))}
    </div>
  );
}

/** The SEO audit's findings for the starters (#599): none when the audit could not read the project, which Project health reports. */
const seoFindingsOf = (state: ProjectState) => {
  const audit = auditOnce(state);
  return audit.ok ? audit.findings : [];
};

/** Said when a starter widens what the AI may change, so the change of scope is heard as well as seen. */
const WIDENED_SAY = 'What the AI may change is now the whole site, for this message.';

/** What the run strip says for each phase of a run. Running with no step reported yet is the model thinking. */
export const PHASE: Record<string, string> = {
  preparing: 'Getting started',
  running: 'Thinking',
  'awaiting-input': 'Needs your answer',
  validating: 'Checking the result',
  repairing: 'Fixing a problem',
  stopping: 'Stopping'
};

/**
 * A line of the run strip in its parts, so a wrap falls between them: before an arrow ("Contact" / "→ Page
 * introduction") and after a dot ("OpenAI ·" / "GPT-6.1 Sol"). The first part flows like any words, so a long one
 * ("Testimonial card everywhere") leaves room on its last line for the next; each later part is kept whole where it
 * fits. The space between parts is its own text, outside them, where a line keeps it. `lead` (a reach's icon) is kept
 * with the first word.
 */
export function StripParts({ text, lead }: { text: string; lead?: ReactNode }) {
  return text.split(/ (?=→ )|(?<= ·) /).map((part, i) => {
    // A part's own words (which a reach colours) and the dot after them, which stays neutral.
    const dot = part.endsWith(' ·');
    const words = dot ? part.slice(0, -2) : part;
    const gap = words.indexOf(' ');
    return (
      <Fragment key={i}>
        {i ? ' ' : null}
        <span className={i ? 'run-part' : 'run-part first'}>
          <span className="run-words">
            {!i && lead ? (
              <>
                <span className="run-lead">
                  {lead}
                  {gap < 0 ? words : words.slice(0, gap)}
                </span>
                {gap < 0 ? null : words.slice(gap)}
              </>
            ) : (
              words
            )}
          </span>
          {dot ? ' ·' : null}
        </span>
      </Fragment>
    );
  });
}

/** How a finished turn is headed: one icon and one word per outcome, never color alone. */
/**
 * A run's tokens in Developer mode: in all, how many of them the provider read from its cache when it said, and each
 * model turn's in the tooltip.
 */
function TokenCount({ usage }: { usage: NonNullable<NonNullable<ChatMessage['result']>['usage']> }) {
  const turns = usage.turns?.length
    ? usage.turns.map((t, i) => (t ? `Step ${i + 1}: ${t.inputTokens.toLocaleString()} in${t.cachedInputTokens !== undefined ? ` (${t.cachedInputTokens.toLocaleString()} from cache)` : ''}, ${t.outputTokens.toLocaleString()} out` : `Step ${i + 1}: not reported`)).join('\n')
    : undefined;
  return (
    <Tooltip label={turns ? 'Tokens by step' : undefined} state={turns}>
      <span className="result-usage">
        {(usage.inputTokens + usage.outputTokens).toLocaleString()} tokens
        {usage.cachedInputTokens !== undefined && `, ${usage.cachedInputTokens.toLocaleString()} from cache`}
      </span>
    </Tooltip>
  );
}

export function outcome(r: Pick<NonNullable<ChatMessage['result']>, 'status' | 'ask' | 'incomplete' | 'versionsSaved'>) {
  // A question read the site and could not change it, which is what its heading says.
  if (r.ask && r.status === 'no-changes') return { icon: <BookOpen />, label: 'Answered · site unchanged' };
  if (r.status === 'no-changes' && r.incomplete) return { icon: <CircleDashed />, label: 'Not finished' };
  // A saved version changes nothing in the site, and is no change to undo: the card says what it did (#1406).
  if (r.status === 'no-changes' && r.versionsSaved?.length) return { icon: <CircleCheck />, label: 'Version saved · site unchanged' };
  switch (r.status) {
    case 'completed':
      return { icon: <CircleCheck />, label: 'Completed' };
    case 'partial':
      return { icon: <CircleDashed />, label: 'Partly done' };
    case 'no-changes':
      return { icon: <Info />, label: 'No changes made' };
    case 'cancelled':
      return { icon: <CircleStop />, label: 'Stopped' };
    case 'failed':
      return { icon: <CircleAlert />, label: 'Failed' };
    case 'conflicted':
      return { icon: <TriangleAlert />, label: 'Needs your review' };
    default:
      return { icon: <CircleAlert />, label: String(r.status) };
  }
}

/** A summary that only repeats its outcome ("Stopped.") says what happened to the site instead. */
function summaryOf(r: NonNullable<ChatMessage['result']>) {
  if (r.ask && r.status === 'cancelled' && /^stopped\.?$/i.test(r.summary.trim())) return 'You stopped this question. It could not change anything.';
  if (r.status === 'cancelled' && /^stopped\.?$/i.test(r.summary.trim())) return r.changes.length ? 'You stopped this request. Its changes were undone.' : 'You stopped this request before it changed anything.';
  // A failed edit that changed nothing says so, unless its own words already do.
  if (r.status === 'failed' && !r.ask && !r.changes.length && !saysUnchanged(r.summary)) {
    const words = r.summary.trim();
    const unchanged = 'Nothing on your site was changed.';
    // Before words that hold a code fence, closed or not, so the code cannot take it in.
    if (/```|~~~/.test(words)) return `${unchanged}\n\n${words}`;
    return `${words} ${unchanged}`;
  }
  return r.summary;
}

/** The entry or collection layout a request was sent with open, as "Whole site · from …" names it. */
export function openFrom(ctx: ChatContext, state?: ProjectState): string | null {
  if (ctx.post && typeof ctx.post === 'object' && typeof ctx.post.title === 'string') return entryLabel(ctx.post.title, postEntryNoun(ctx.post, state));
  if (ctx.template && typeof ctx.template === 'object' && typeof ctx.template.collectionId === 'string') return `the ${layoutName(ctx.template)}`;
  return null;
}

/**
 * What a sent request was allowed to change, as its caption and the run strip name it. An edit with no element
 * chosen reaches its page, or the whole site (as every one sent before the page could be chosen could), and says which
 * rather than naming only the page it started on.
 */
/** The author's request a reply answers: the nearest user message before it. */
function previousUser(msgs: ChatMessage[], i: number): ChatMessage | undefined {
  for (let j = i - 1; j >= 0; j--) if (msgs[j].role === 'user') return msgs[j];
  return undefined;
}

/** Whether a sent edit was allowed the whole site: its caption, by the same rule, says "Whole site". */
function reachesSite(m?: ChatMessage): boolean {
  return !!m?.context && m.context.mode !== 'ask' && scopeOf(m.context).startsWith('Whole site');
}

export function scopeOf(ctx?: ChatContext | null, state?: ProjectState): string {
  if (!ctx) return '';
  // Whole site, chosen with an entry, a layout or a component's design open (#1961), from what was open.
  if (ctx.mode !== 'ask' && ctx.scope === 'site' && !ctx.selection) {
    const from = openFrom(ctx, state) ?? (typeof ctx.component?.name === 'string' ? ctx.component.name : null);
    if (from) return `Whole site · from ${from}`;
  }
  // An entry's request reaches that entry alone, which its target names.
  if (ctx.post !== undefined) return ctx.post && typeof ctx.post === 'object' && typeof ctx.post.title === 'string' ? targetOf(ctx, state) : postEntryNoun(ctx.post, state);
  // So does a layout's.
  if (ctx.template && typeof ctx.template === 'object') return targetOf(ctx, state);
  // One sent from the SEO view's Overview or an archive reaches the whole site, from what the view showed (#1962).
  const seo = seoViewName(ctx.seo);
  if (seo) return ctx.mode === 'ask' ? seo : `Whole site · ${seo}`;
  const inComponent = typeof ctx.component?.name === 'string';
  if (ctx.mode !== 'ask' && !ctx.selectionLabel && !inComponent && ctx.pageTitle) return ctx.scope === 'page' ? `This page · ${ctx.pageTitle}` : `Whole site · from ${ctx.pageTitle}`;
  // An element inside a placed component is limited by the placement, or by the part of it selected (agent/scope.ts),
  // which is the real boundary. One in the shared header or footer reaches every page, so it is named by that, as the
  // Layers panel names it.
  if (ctx.mode !== 'ask' && ctx.selection && !inComponent) {
    const boundary = boundaryOf(state, ctx.selection);
    const shell = ctx.selection.owner?.kind === 'shell' ? (ctx.selection.owner.id === 'footer' ? 'Shared footer' : 'Shared header') : null;
    if (shell && (boundary || ctx.selectionLabel)) return `${shell} → ${boundary ?? ctx.selectionLabel}`;
    if (boundary) return `${ctx.pageTitle} → ${boundary}`;
    if (ctx.selection.instancePath?.length) return `${targetOf(ctx, state)}’s component`;
  }
  return targetOf(ctx, state);
}

/**
 * Whether an element inside a placed component is one of its parts, which the agent limits an edit to, rather than the
 * whole placement (agent/scope.ts authorityFor, by the same test). False for one not inside a placement, or gone.
 */
export function selectsPart(state: ProjectState | undefined, selection: ElementRef | null | undefined): boolean {
  if (!state || !selection || !Array.isArray(selection.instancePath) || !selection.instancePath.length) return false;
  try {
    const placement = resolveRef(state, { owner: selection.owner, instancePath: [], nodeId: selection.instancePath[0] }).node;
    const def = placement?.kind === 'instance' && Object.hasOwn(state.components, placement.definitionId) ? state.components[placement.definitionId] : undefined;
    const nested = selection.instancePath.length > 1;
    return !!def && !selectsWholePlacement(def, { regionNodeId: selection.instancePath[1] ?? selection.nodeId, ...(!nested && selection.partId ? { partId: selection.partId } : {}), nested });
  } catch {
    return false;
  }
}

/**
 * What an element inside a placed component is limited to, by name, as the agent scopes it: the outermost placement
 * on the page, or the part of it selected, named with that placement ("Container in Split hero", #2739). Null for an
 * element that is not inside a placement, or one that can no longer be found.
 */
export function boundaryOf(state: ProjectState | undefined, selection: ElementRef | null | undefined): string | null {
  if (!state || !selection || !Array.isArray(selection.instancePath) || !selection.instancePath.length) return null;
  try {
    const placement = refLabel(state, { owner: selection.owner, instancePath: [], nodeId: selection.instancePath[0] });
    return selectsPart(state, selection) ? `${refLabel(state, selection)} in ${placement}` : placement;
  } catch {
    return null;
  }
}

/** What a finished turn's final checks found, as its header and its announcement both say it. */
function checkCounts(r: NonNullable<ChatMessage['result']>): string[] {
  const { issues, unverified } = checksOf(r);
  return [issues.length ? `${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}` : '', unverified.length ? `${unverified.length} not checked` : ''].filter(Boolean);
}


/**
 * Said under a scope-widening question, and with it when it is announced: what allowing it does, and for how long
 * (#1412). A live-session guest's turn widens that turn alone: the host's own requests keep their scope. When the
 * question also offers one page alone (`Just Workshop`, #2611, #2904), the note says what each choice allows (#3179):
 * that page is allowed for this request only, and the conversation's scope stays as it was.
 */
const widenNote = (conversation: { messages: ChatMessage[] } | null | undefined, question: Pick<ChatQuestion, 'choices'>, messageId: string) =>
  widenNoteFor(question, !!conversation?.messages.find((m) => m.id === messageId)?.guest);
/** What a guest's yes allows: that request alone reaches the whole site. Every widening yes starts "Yes", so the note
 * names the answer before what it does. */
const GUEST_WIDEN_NOTE = 'Yes lets this request change the whole site.';
const HOST_WIDEN_NOTE = 'Yes lets this request change the whole site, and later requests here start from Whole site until you narrow it.';
/** The page alone a widening question also offers, as its middle choice (orchestrator: yes, that page, no), if any. */
const singlePageOffered = (question: Pick<ChatQuestion, 'choices'>): string | null => (question.choices.length === 3 ? question.choices[1] : null);
/** The note under a widening question, for the host's own request or a guest's. */
export function widenNoteFor(question: Pick<ChatQuestion, 'choices'>, guest: boolean): string {
  const single = singlePageOffered(question);
  const whole = guest ? GUEST_WIDEN_NOTE : HOST_WIDEN_NOTE;
  return single ? `${whole} ${single} allows that page alone, for this request only.` : whole;
}

/** Pins a question card's question at its top while the card scrolls, as long as it is short enough to leave the answers
 * most of the card (a long one scrolls away with them), and keeps `--question-head` at its height, so a focused answer
 * comes into view below it. A ref for the question's element. */
export function measureQuestion(el: HTMLElement | null) {
  const card = el?.parentElement;
  if (!el || !card) return;
  const ro = new ResizeObserver(() => {
    card.style.setProperty('--question-head', `${el.offsetHeight}px`);
    card.toggleAttribute('data-pinned', el.offsetHeight <= card.clientHeight * 0.4);
  });
  ro.observe(el);
  ro.observe(card);
  return () => ro.disconnect();
}

/** Marks a question card scrolled, so its pinned question shows the edge of what passes under it. */
export const markScrolled = (e: { currentTarget: HTMLElement }) => e.currentTarget.toggleAttribute('data-scrolled', e.currentTarget.scrollTop > 0);

/** A record without one key, the same record when it has none. */
function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.hasOwn(record, key)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
}

/** The step a live run is on, which the run strip names; the transcript keeps the steps already taken. */
function currentStep(activities: ChatActivity[] | undefined): string | undefined {
  return [...(activities ?? [])].reverse().find((a) => a.status === 'running')?.label;
}

/** How close to the end of the log counts as being at the end. */
export const FOLLOW_PX = 48;

/** What a turn's buttons do, as Chat last rendered them (see `turnActions`). */
interface TurnActions {
  undoTurn: (runId: string) => unknown;
  reviewTurn: (entryId: string) => void;
  continueRequest: (user: ChatMessage | undefined, turn?: ChatMessage) => void;
  retryRequest: (user: ChatMessage | undefined) => void;
  msgs: ChatMessage[];
}

/** The message before the one with ID `id`: the request a turn answered. */
function requestBefore(msgs: ChatMessage[], id: string): ChatMessage | undefined {
  const i = msgs.findIndex((m) => m.id === id);
  return i > 0 ? msgs[i - 1] : undefined;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function sizeToFit(ta: HTMLTextAreaElement | null) {
  // A hidden panel measures nothing; it is sized again when it is shown.
  if (!ta || !ta.offsetParent) return;
  // The stylesheet's max-height is the cap, so the box and the text agree on where scrolling starts.
  const style = getComputedStyle(ta);
  const cap = parseFloat(style.maxHeight) || 240;
  // A box at its least height can only need to grow, which its text overflowing shows, so it is not reset to measure:
  // that lays out the whole panel twice, its log included, at every key.
  if (ta.style.height && parseFloat(ta.style.height) <= (parseFloat(style.minHeight) || 0)) {
    if (ta.scrollHeight > ta.clientHeight) ta.style.height = `${Math.min(cap, ta.scrollHeight)}px`;
    return;
  }
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(cap, ta.scrollHeight)}px`;
}

export function Chat() {
  const conversation = useStore((s) => s.conversation);
  // The request running in this thread: what the panel shows, stops and answers. A request in another thread holds
  // the app all the same (nothing is sent meanwhile), and is shown there.
  const runStatus = useStore((s) => shownRun(s)?.status ?? null);
  const activeRunId = useStore((s) => shownRun(s)?.runId ?? null);
  const busy = useStore((s) => !!s.runStatus);
  // The request as it runs, whichever thread it is in: one in another thread is shown, stopped and answered from
  // here too, each of which goes back to that thread (#1125).
  const anyRunId = useStore((s) => s.activeRunId);
  const anyRunStatus = useStore((s) => s.runStatus);
  const anyRunMode = useStore((s) => s.runMode);
  const runThreadId = useStore((s) => s.runConversationId);
  // Each conversation keeps its own unsent message.
  const draft = useStore(selectChatDraft);
  // ...and the library images attached to it, by asset ID.
  const images = useStore(selectChatImages);
  // ...and the text files attached to it as source copy (#1925), whole.
  const textFiles = useStore((s) => textFilesFor(s.chatTextFiles, s.conversation?.id));
  // The copied component attached to the message (#3476), and the one Copy component holds, which the composer offers.
  const attachedCopy = useStore((s) => attachedCopyFor(s.chatCopiedComponent, s.conversation?.id));
  const offerCopyId = useStore((s) => componentCopyHere(s)?.definitionId ?? null);
  const offerCopyLabel = useStore((s) => componentCopyHere(s)?.label ?? '');
  const selection = useStore((s) => s.selection);
  // The layers selected together with it in Layers (#2064): the next message limited to the selection is about them all.
  const layerSet = useStore((s) => s.layerSet);
  const pageId = useStore((s) => s.pageId);
  const definitionMode = useStore((s) => s.definitionMode);
  const templateMode = useStore((s) => s.templateMode);
  // The post the Posts workspace shows, written or previewed: the next message is about it, not the page under it.
  const openPostRef = useStore((s) => s.post);
  /** The collection the Content list shows, whose entry a change from the writer with nothing open waits for. */
  const listed = useStore((s) => s.contentCollection);
  const centre = useStore((s) => s.workspace);
  const postView = useStore((s) => s.postView);
  const editorMode = useStore((s) => s.mode);
  const postPreviewAt = useStore((s) => s.postPreviewAt);
  // The document the SEO view has chosen: while the view covers the canvas, the next message is about it (#700).
  const seoSubject = useStore((s) => s.seoSubject);
  const snap = useStore((s) => s.snapshot);
  const viewport = useStore((s) => s.viewport);
  const ctxChosen = useStore((s) => s.chatContextEnabled);
  const siteGrants = useStore((s) => s.chatSiteGrants);
  const targetSite = useStore((s) => s.chatTargetSite);
  const setAside = useStore((s) => s.chatSetAside);
  const chatMode = useStore((s) => s.chatMode);
  const runMode = useStore((s) => shownRun(s)?.mode ?? null);
  const askMode = chatMode === 'ask';
  const providers = useStore((s) => s.providers);
  const settings = useStore((s) => s.settings);
  const chatFocus = useStore((s) => s.chatFocus);
  const aiOpen = useStore((s) => s.aiOpen);
  // Write with AI before an AI provider is connected: the box still takes the page's copy, which waits there as the
  // conversation's draft and is sent once a provider is connected.
  const [draftFirst, setDraftFirst] = useState(false);
  // What happens to files and images, folded under the empty conversation's privacy line.
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const privacyId = useId();
  const logRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // Image files dragged over the composer from the desktop: it shows it takes them (#679), and how many drops are still
  // being added, which the next message waits for.
  const [fileOver, setFileOver] = useState(false);
  const fileDepth = useRef(0);
  const [droppingCount, setDroppingCount] = useState(0);
  const dropping = droppingCount > 0;
  // The `@` menu (#1999): where the caret is in the message, whether the box has focus, the `@` whose menu Escape put
  // away, and the row highlighted for the query it was highlighted in.
  const [caret, setCaret] = useState<number | null>(null);
  const [boxFocused, setBoxFocused] = useState(false);
  const [mentionShut, setMentionShut] = useState<number | null>(null);
  const [mentionActive, setMentionActive] = useState<{ key: string; i: number }>({ key: '', i: 0 });
  const mentionListId = useId();
  // A drag that ends anywhere (dropped elsewhere, or cancelled) leaves the composer unhighlighted.
  useEffect(() => {
    const done = () => {
      fileDepth.current = 0;
      setFileOver(false);
    };
    window.addEventListener('drop', done);
    window.addEventListener('dragend', done);
    return () => {
      window.removeEventListener('drop', done);
      window.removeEventListener('dragend', done);
    };
  }, []);
  const nearBottom = useRef(true);
  // Each message renders again only when its own props change (they are memoized), so the handlers it is given keep
  // their identity across renders and call Chat's latest ones (kept here after every commit, before anything can be
  // pressed). Continue and Try again carry on from the request before the turn, as it is when they are pressed.
  const turnActions = useRef<TurnActions | null>(null);
  const onUndoTurn = useCallback((runId: string) => void turnActions.current?.undoTurn(runId), []);
  const onReviewTurn = useCallback((entryId: string) => turnActions.current?.reviewTurn(entryId), []);
  const onContinueTurn = useCallback((id: string) => turnActions.current?.continueRequest(requestBefore(turnActions.current.msgs, id), turnActions.current.msgs.find((m) => m.id === id)), []);
  const onRetryTurn = useCallback((id: string) => turnActions.current?.retryRequest(requestBefore(turnActions.current.msgs, id)), []);
  // Scrolled back far enough that the latest turn is out of sight: offer the way back.
  const [away, setAway] = useState(false);
  const jumping = useRef(false);
  const frozenScope = useRef<{ run: string | null; text: string; from: string }>({ run: null, text: '', from: '' });
  const menu = useMenu();
  const attachMenu = useMenu();
  const scopeMenu = useMenu();
  const modeMenu = useMenu();
  const modelMenu = useMenu();
  const [sending, setSending] = useState(false);
  // A model chosen in the composer is saved before the next message can go: sent sooner, it would still name the model
  // before, and the main process would refuse it as moved (#954).
  const switching = useStore((s) => s.settingsSaving > 0);
  const sendOnEnter = useStore((s) => s.settings?.ai.sendOnEnter ?? true);
  const [localListing, setLocalListing] = useState<LocalListing>({ state: 'loading' });
  const listingSeq = useRef(0);
  const [announce, setAnnounce] = useState('');
  // Every announcement is keyed by its run (and question), so each is said once and none replaces a later one.
  const announced = useRef(new Set<string>());
  const sayOnce = (key: string, text: string) => {
    if (announced.current.has(key)) return;
    announced.current.add(key);
    setAnnounce(text);
  };
  const trackedRun = useRef<string | null>(null);
  const shownConversation = useRef<string | null>(null);
  const history = useStore((s) => s.snapshot?.history);

  // This conversation's own model (#3393): the one picked from its menu, else the one its turns went to, else the
  // default model from Settings. Everything below that works out where a message goes reads it, never the default.
  // This conversation's pick: one made this session, else one kept from before (read once per conversation, since the
  // store's selector must return the same object each time it is asked).
  const sessionPick = useStore((s) => (s.conversation ? s.chatModels[s.conversation.id] : undefined));
  const conversationKey = conversation?.id;
  const keptPick = useMemo(() => (conversationKey ? storedPick(conversationKey) : null), [conversationKey]);
  const picked = sessionPick ?? keptPick ?? undefined;
  const chatModel = settings ? chatModelFor(settings.ai, providers, conversation?.messages, picked) : null;
  const defaultModel = settings ? defaultChatModel(settings.ai) : null;
  const chatSettings = useMemo(() => (settings && chatModel ? chatAi(settings.ai, chatModel) : undefined), [settings, chatModel?.provider, chatModel?.id]);
  const provider = providers.find((p) => p.id === chatSettings?.provider);
  const configured = !!provider?.configured;
  /** A local address is available to try. Only a successful check makes it a connected alternative. */
  const anyConnected = providers.some((p) => p.configured && (p.id !== 'local' || p.check?.ok));
  // The local server or model failed the last time anything asked it: Chat says so instead of offering starters.
  const notReady = configured && provider?.id === 'local' && provider.check && !provider.check.ok ? provider.check : null;
  const msgs = conversation?.messages ?? [];
  /** A request is running, in this thread or another: the next message waits for it to end. */
  const running = busy;
  /** ...and it is this thread's. */
  const runHere = !!runStatus;
  /**
   * Another thread is read, or a new one started, while a request goes on in its own (#1125); never while Clear history
   * is under way, whose fresh conversation is the one open after it.
   */
  const [clearingHistory, setClearingHistory] = useState(false);
  const waiting = runStatus === 'awaiting-input';
  // While the AI waits on a question, the composer answers it from its own box; the unsent message stays put.
  // The same object until the question, the run or its status changes: every message is given it, and an answer typed
  // in the composer must not render them all again.
  const asking = useMemo(() => waitingQuestion(conversation, activeRunId, runStatus), [conversation, activeRunId, runStatus]);
  const askingKey = asking ? `${asking.runId}:${asking.question.id}` : null;
  // The form-routing review open over the chat (#1322): the card's hint points at it, not at the covered answer field.
  const reviewing = useRoutingReviewShown();
  // Summarising a long conversation's older messages is for the length warning alone, which a local model shows while
  // a message is written: worked out only then, and again only when they change, never at every key typed nor at every
  // piece of a reply that streams while the box is empty.
  const replayWanted = configured && provider?.id === 'local' && !asking && !!draft.trim();
  const replayed = useMemo(() => (replayWanted ? replayedWords(conversation?.messages ?? []) : []), [replayWanted, conversation?.messages]);
  const answerBox = useStore((s) => s.chatAnswer);
  const setAnswerBox = (next: { key: string; text: string } | ((b: { key: string; text: string }) => { key: string; text: string })) =>
    setState({ chatAnswer: typeof next === 'function' ? next(getState().chatAnswer) : next });
  const answerText = askingKey && answerBox.key === askingKey ? answerBox.text : '';
  const composerText = asking ? answerText : draft;
  // An `@` put away with Escape belongs to the message it was typed in: a message sent or cleared, or another
  // conversation, starts with the menu ready again.
  useEffect(() => setMentionShut(null), [conversation?.id]);
  useEffect(() => {
    if (!draft) setMentionShut(null);
  }, [draft]);
  /** Where the caret goes once the message shows an item just written in from the `@` menu: set in the same commit as the
   *  text, so no key typed straight after lands anywhere else. */
  const caretAfterPick = useRef<{ text: string; caret: number } | null>(null);
  useLayoutEffect(() => {
    const want = caretAfterPick.current;
    const ta = taRef.current;
    if (!want || !ta || ta.value !== want.text) return;
    caretAfterPick.current = null;
    if (document.activeElement !== ta) ta.focus();
    ta.setSelectionRange(want.caret, want.caret);
    sizeToFit(ta);
  });
  /** The last `@` menu worked out, kept while nothing it depends on changes (the arrows only move its highlight). */
  const mentionMemo = useRef<{ state: ProjectState | null; query: string; pageId: string | null; text: string; rows: MentionOption[] }>({ state: null, query: '', pageId: null, text: '', rows: [] });
  const answering = useRef<string | null>(null);
  /** When the last typed answer went in: an Enter right after it never sends the message that comes back. */
  const answeredAt = useRef(0);
  const working = msgs.find((m) => m.runId === activeRunId && m.role === 'assistant');
  /** The request running is capturing the client review edition it asked for (#1984): its changes are kept, so Stop stops only the capture. */
  const capturing = useStore((s) => s.runCapturing);
  const workingUser = working ? msgs[msgs.indexOf(working) - 1] : null;
  // Two destinations, never confused: the model the running turn went to (fixed on the turn when it started), and
  // the one Settings choose for the next message.
  const inFlight = runHere ? turnRecipient(working) : null;
  /** A turn has started and not ended, even before its status arrives (a local server can take a while to answer). */
  const pending = running || !!(working && !working.result);
  // With no local model chosen, the server's first model takes the next message: asked whenever it may have changed
  // (another conversation, a finished run, coming back to the app), so a server that now runs another model is a switch.
  const autoLocal = configured && provider?.id === 'local' && !chatSettings?.models.local?.trim() ? (settings?.ai.local.baseURL ?? '') : null;
  const [serverModel, setServerModel] = useState<{ baseURL: string; id: string | null } | null>(null);
  /** Both questions about the server are asked again when Settings closes: a saved key can change what it answers. */
  const settingsOpen = useStore((s) => s.modal?.kind === 'settings');
  const probeSeq = useRef(0);
  /** The model the local server offers first now; only the newest answer is kept, whatever order they arrive in. */
  const probeServer = (baseURL: string): Promise<string | null> => {
    const seq = ++probeSeq.current;
    return api.ai
      .localModels()
      .then(
        (r) => (r.ok && r.models[0]) || null,
        () => null
      )
      .then((id) => {
        if (seq === probeSeq.current) setServerModel({ baseURL, id });
        return id;
      });
  };
  useEffect(() => {
    if (autoLocal === null) return;
    const ask = () => void probeServer(autoLocal);
    ask();
    window.addEventListener('focus', ask);
    return () => {
      // Answers to questions asked before now are for another server or another moment.
      probeSeq.current++;
      window.removeEventListener('focus', ask);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLocal, conversation?.id, running, settingsOpen]);
  const next = nextRecipient(provider, chatSettings?.models, autoLocal !== null && serverModel?.baseURL === autoLocal ? serverModel.id : null, settings ? localServerKey(settings.ai.local.baseURL) : null);
  // The context that model's server reports, for the length warning. Asked apart from the model, so a server slow to
  // say never holds up the recipient.
  const contextModel = (configured && provider?.id === 'local' && next?.id) || '';
  const contextKey = contextModel && settings ? JSON.stringify([settings.ai.local.baseURL, contextModel, settings.ai.local.allowRemote]) : null;
  const [serverContext, setServerContext] = useState<{ key: string; window: number | null } | null>(null);
  const localBaseURL = settings?.ai.local.baseURL;
  useEffect(() => {
    if (contextKey === null) return;
    /** Only the newest answer is kept, and none that arrives after what it was asked about changed. */
    let latest = 0;
    const ask = () => {
      const seq = ++latest;
      void api.ai.localContext(contextModel).then(
        (r) => {
          // The server named is the one main asked, which may have been changed while the question was on its way.
          if (seq === latest && r.server === localBaseURL) setServerContext({ key: contextKey, window: r.reportedWindow });
        },
        () => undefined
      );
    };
    ask();
    window.addEventListener('focus', ask);
    return () => {
      latest = -1;
      window.removeEventListener('focus', ask);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey, conversation?.id, running, settingsOpen]);
  // An answer about another server or model says nothing about this one.
  const reportedWindow = serverContext && serverContext.key === contextKey ? serverContext.window : null;
  // A message to a model that has not seen this conversation's recent messages says so before it is sent.
  // It is about the next message, so while a run is under way it waits until something is written for that message.
  const notice = asking || (pending && !draft.trim() && !images.length && !textFiles.length) ? null : switchNotice(msgs, next);
  const noticeId = useId();
  const headroomId = useId();
  const freshing = useRef(false);
  const answerElsewhere = !!(asking && inFlight && next && !sameRecipient(inFlight, next));
  // Undo turn is offered only while that turn is the newest step in the project's undo history: history
  // undoes in order, so any later edit (manual or AI) makes an older turn's Undo fail.
  const undoableId = undoableTurn(msgs, history);
  // Work that has been undone is not continued from (its card offers a fresh attempt instead): History says which.
  const resumable = running ? undefined : resumableId(msgs, history);
  const retryable = running ? undefined : retryableId(msgs);
  // The title Earlier conversations lists it by: the author's name for it, or its first request cut at a word.
  const title = conversation && (msgs.length || conversation.named) ? storedTitle(conversation) : NEW_CONVERSATION;

  useLayoutEffect(() => {
    const el = logRef.current;
    // Opening another conversation lands on its latest turn; within one, follow only if already near the end.
    if (conversation?.id !== shownConversation.current) {
      shownConversation.current = conversation?.id ?? null;
      nearBottom.current = true;
      setAway(false);
    }
    // An empty conversation reads from its top; one with turns opens on its latest.
    if (el && msgs.length === 0) el.scrollTop = 0;
    else if (el && nearBottom.current) el.scrollTop = el.scrollHeight;
    // Output that arrives while the reader is scrolled back fires no scroll event, so the way back is checked here too.
    else if (el) setAway(el.scrollHeight - el.scrollTop - el.clientHeight >= FOLLOW_PX);
  }, [conversation]);

  // The log also changes size without scrolling: the composer grows, a question card arrives, a disclosure opens. A
  // reader at the end stays at the end; one scrolled back keeps their place and the way back stays accurate.
  useEffect(() => {
    const el = logRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const below = el.scrollHeight - el.scrollTop - el.clientHeight;
      // The log itself resizing (the composer grows, a question arrives) keeps a reader at the end there. A turn growing
      // because the reader opened its details is left where they put it. An empty conversation reads from its top
      // (its heading first) however short the log gets.
      if (msgs.length > 0 && nearBottom.current && entries.some((e) => e.target === el)) {
        if (below > 1) el.scrollTop = el.scrollHeight;
      } else if (!jumping.current) setAway(below >= FOLLOW_PX);
    });
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!snap, conversation?.id, msgs.length]);

  const jumpToLatest = () => {
    const el = logRef.current;
    if (!el) return;
    nearBottom.current = true;
    jumping.current = !reducedMotion();
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
    // The button goes once used, so focus moves on to where the conversation continues: the composer, or the log
    // itself when there is no composer to write in.
    if (taRef.current) focusComposer();
    else el.focus({ preventScroll: true });
  };

  /** Open History at an earlier turn's step, with what it changed and what came after it (issue 164). */
  // Only in the opening it was asked in: a review left open across a reopen never acts on another opening.
  const reviewTurn = (entryId: string) => setState({ modal: { kind: 'history', entryId, review: true, opening: getState().snapshot?.workspaceKey } });

  /** Undo a turn, then say so: the card shows it as undone once project history reports it. */
  const undoTurn = async (runId: string) => {
    const res = await api.ai.undoTurn(runId);
    if (!res.ok) return toast(res.message ?? 'This turn cannot be undone.', 'error');
    // Undone, but for an endpoint changed outside the app just then (#1974): said, not announced as whole.
    if (res.message) {
      toast(res.message, 'info');
      setAnnounce(res.message);
    } else setAnnounce('Turn undone. Its changes were reverted.');
    focusComposer();
  };

  // A restored draft (after a restart, a retry, or returning to its conversation, or once a question is answered)
  // gets its full height back.
  useLayoutEffect(() => sizeToFit(taRef.current), [configured, draftFirst, aiOpen, conversation?.id, askingKey]);
  // A draft is measured again when the box changes width (the dock resized), so it neither scrolls early nor keeps
  // the height of a narrower box.
  useEffect(() => {
    const ta = taRef.current;
    if (!ta || typeof ResizeObserver === 'undefined') return;
    let width = ta.clientWidth;
    const watch = new ResizeObserver(() => {
      if (ta.clientWidth === width) return;
      width = ta.clientWidth;
      sizeToFit(ta);
    });
    watch.observe(ta);
    return () => watch.disconnect();
  }, [configured, draftFirst, askingKey]);

  // One polite status message per phase change, kept outside the (sometimes hidden) dock panel so it is
  // announced wherever focus is. Streamed text is never read out piece by piece. The outcome is announced
  // once per run, from that run's own result, whichever of the status and the message arrives first.
  useEffect(() => {
    if (runStatus && activeRunId) {
      trackedRun.current = activeRunId;
      if (runStatus === 'awaiting-input') {
        // Announced once per question, when it arrives; the composer is already where it is answered.
        if (asking && askingKey) sayOnce(`${askingKey}:asked`, `The AI needs your answer to continue: ${asking.question.text}${asking.question.widen ? ` ${widenNote(conversation, asking.question, asking.messageId)}` : ''}`);
      } else if (runStatus === 'stopping') sayOnce(`${activeRunId}:stopping`, runMode === 'ask' ? 'Stopping the question.' : capturing ? 'Stopping the review edition capture. The changes are kept.' : 'Stopping the AI. Its changes are being undone.');
      else {
        // The step the strip names, if one is under way: said once each, in the strip's words.
        const step = [...(working?.activities ?? [])].reverse().find((a) => a.status === 'running');
        const stepKey = step ? `${activeRunId}:step:${step.id}` : '';
        if ((runStatus === 'preparing' || runStatus === 'running') && workingUser?.context && !announced.current.has(`${activeRunId}:start`)) {
          // Said once the request has arrived, so it names what the AI may change, in the words the strip uses, with the
          // step already under way. A question reads the site and cannot change it, so it is never said to be working on
          // anything.
          if (stepKey) announced.current.add(stepKey);
          sayOnce(`${activeRunId}:start`, `${runMode === 'ask' ? 'AI started reading the site.' : `AI started working on ${scopeOf(workingUser.context, getState().snapshot?.state)}.`}${step ? ` ${step.label}.` : ''}`);
        } else if (runStatus === 'validating' || runStatus === 'repairing') {
          // Checking and repairing are phases the author may be waiting on, so each is said when it first starts, with
          // its step unless the step only repeats the phase's words.
          const phaseKey = `${activeRunId}:${runStatus}`;
          const echoes = !!step && step.label.replace(/\.$/, '') === PHASE[runStatus];
          // A step said before (the one that was under way when the phase began) is not said again.
          const said = step && !echoes && !announced.current.has(stepKey) ? ` ${step.label}.` : '';
          if (!announced.current.has(phaseKey)) {
            if (stepKey) announced.current.add(stepKey);
            sayOnce(phaseKey, `${PHASE[runStatus]}.${said}`);
          } else if (stepKey && echoes) announced.current.add(stepKey);
          else if (stepKey) sayOnce(stepKey, `${step!.label}.`);
        } else if (stepKey && announced.current.has(`${activeRunId}:start`)) sayOnce(stepKey, `${step!.label}.`);
        // An edit that has started and reports no step yet is thinking, which the strip now says, so it is said once.
        else if (!stepKey && runStatus === 'running' && runMode !== 'ask' && announced.current.has(`${activeRunId}:start`)) sayOnce(`${activeRunId}:thinking`, `${PHASE.running}.`);
      }
      // Each announcement stays until the next one replaces it: clearing it on the next update could cut it off.
    }
    const run = trackedRun.current;
    const done = run && !announced.current.has(`${run}:done`) ? msgs.find((m) => m.role === 'assistant' && m.runId === run && m.result) : undefined;
    // The outcome, with the same check counts the card shows beside it.
    if (done?.result) sayOnce(`${run}:done`, `${[outcome(done.result).label, ...checkCounts(done.result)].join(', ')}. ${summaryOf(done.result)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runStatus, activeRunId, conversation, capturing]);

  // A starter that needs more than this page widens the scope for its own draft only, kept per conversation: the
  // scope is Whole site while that draft is in front of the author (again after coming back to it), and the earlier
  // choice returns once the draft is cleared or sent (a sent message keeps the scope it was sent with) or another
  // conversation is shown. Picking a scope by hand ends it, so a choice the author made is never undone, and so does a
  // scope set from elsewhere since (Fix with AI opening its own conversation as Whole site, say): `widenedTo` is the
  // scope setting the widening made, and only that one is put back.
  const starterWidened = useRef(new Map<string, ChatEditScope>());
  /** Counts each conversation's narrowings to This page, so an answer sent before one never undoes it (#1412). */
  const narrowings = useRef(new Map<string, number>());
  /**
   * This page as the scope menu last chose it (#1412): the setting it made, the conversation it was chosen in, and when
   * (`order`, shared with `grantedAt`). A conversation that allowed the whole site is held to it only where it was
   * chosen, and only until a later Yes there. A page scope set any other way (Write page with AI, Edit and try again)
   * is never this one, so it always holds.
   */
  const pagePick = useRef<{ setting: object; conversationId: string; order: number } | null>(null);
  const grantedAt = useRef(new Map<string, number>());
  const order = useRef(0);
  const widenedHere = useRef<string | null>(null);
  const widenedTo = useRef<object | null>(null);
  // A starter's widening, and putting it back, are not the author choosing: they leave a set-aside selection so (#2787).
  const setScope = (to: ChatEditScope) => setState({ chatContextEnabled: { ...getState().chatContextEnabled, scope: to }, chatSetAside: getState().chatSetAside });
  const widen = () => {
    setScope('site');
    widenedTo.current = getState().chatContextEnabled;
  };
  /** Put the scope back from a widening, unless something else has set it since. */
  const unwiden = (to: ChatEditScope) => {
    if (getState().chatContextEnabled === widenedTo.current && getState().chatContextEnabled.scope === 'site') setScope(to);
    widenedTo.current = null;
  };
  /** A draft moved to another conversation takes its widened scope along. */
  const moveWidened = (from: string, to: string) => {
    // Images still being added go with the draft too.
    retargetDrops(from, to);
    const scope = starterWidened.current.get(from);
    if (scope === undefined) return;
    starterWidened.current.delete(from);
    starterWidened.current.set(to, scope);
  };
  useEffect(() => {
    const id = conversation?.id ?? null;
    const left = widenedHere.current;
    if (left && left !== id) {
      widenedHere.current = null;
      const from = starterWidened.current.get(left);
      if (from !== undefined) unwiden(from);
    }
    const from = id ? starterWidened.current.get(id) : undefined;
    if (!id || from === undefined) return;
    if (!draft.trim()) {
      starterWidened.current.delete(id);
      if (widenedHere.current === id) {
        widenedHere.current = null;
        unwiden(from);
      }
      // Cleared, so the next widening is announced again.
      setAnnounce((said) => (said === WIDENED_SAY ? '' : said));
      return;
    }
    if (widenedHere.current !== id) {
      const now = getState().chatContextEnabled.scope;
      if (now !== 'site') starterWidened.current.set(id, now);
      widenedHere.current = id;
      widen();
      // Coming back to the draft widens again, so it is said again.
      setAnnounce('');
      requestAnimationFrame(() => setAnnounce(WIDENED_SAY));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, conversation?.id]);

  /** The starters last shown, which a hidden panel keeps (see `suggestions`). */
  const shownStarters = useRef<Array<{ text: string; kind: string }>>([]);
  if (!snap) return null;
  const st = snap.state;
  // What the next message is about: the page, or the component edited everywhere, and the element within it.
  // While the Posts workspace is in front, the element or design behind it is never the target: the post it shows, or
  // the page its preview went on to, is. While the SEO view is, the page or post it has chosen is (#700); with its
  // Overview or an archive in front (#1962), or the writer with no post open (#895, #1424), no page is: a change reaches
  // the whole site, and a question reads the site.
  const workspace = activeWorkspace({ workspace: centre, postView, mode: editorMode, post: openPostRef });
  const shownPost = workspace === 'write' || workspace === 'preview' ? postShown(st, workspace, openPostRef, postPreviewAt, listed) : null;
  const seoDoc = workspace === 'seo' ? seoDocument(st, seoSubject) : undefined;
  const seoPicked = seoDoc?.subject;
  // A page or post chosen there is what a request is about. With the Overview (nothing chosen, or the one chosen gone)
  // or an index or archive (#1802) in front, a change reaches the whole site, and the request says what the view
  // showed (#1962): an archive's words come from its collection or term, and the Overview lists the whole site's findings.
  const seoChosen = seoPicked?.kind === 'archive' ? undefined : seoPicked;
  const seoPage = seoChosen?.kind === 'page' ? seoChosen.pageId : null;
  const seoView = workspace === 'seo' ? seoChatView(seoDoc) : null;
  // As Layers has them now: the selection's siblings still beside it, on the page or design it shows.
  const together = workspace ? null : liveGroup({ snapshot: snap, selection, layerSet, pageId, definitionMode, templateMode });
  const scope = composerScope(st, {
    pageId: seoPage ?? (shownPost?.kind === 'page' ? shownPost.pageId : pageId),
    selection: workspace ? null : selection,
    group: together ? { ids: together.ids, label: groupName(st, together) } : null,
    definitionMode: workspace ? null : definitionMode,
    writer: workspace === 'write',
    seo: seoView,
    post: seoChosen?.kind === 'entry' ? { collectionId: seoChosen.collectionId, entryId: seoChosen.entryId } : shownPost?.kind === 'post' ? shownPost.ref : null,
    template: workspace ? null : templateMode
  });
  const { page, component } = scope;
  // How far a change to the component open reaches (#3471): "5 placements on 3 pages", "every page".
  const componentReach = component ? componentReachText(st, component.id) : '';
  // Whole site, chosen for the post, layout or component design open now (#1961): never for another, nor a question.
  const openKey = targetKey(scope);
  const wide = !askMode && !!openKey && targetSite === openKey;
  const selLabel = scope.selectionLabel;
  const sel = selLabel?.toLowerCase();
  // A conversation that allowed the whole site starts its next edit there (#1412); a question changes nothing.
  const granted = !askMode && !!conversation && Object.hasOwn(siteGrants, conversation.id);
  // This page chosen from the menu in another conversation, or here before the Yes, gives way to the grant.
  const pick = pagePick.current;
  const pickYields = granted && !!conversation && !!pick && pick.setting === ctxChosen && ctxChosen.scope === 'page' && (pick.conversationId !== conversation.id || (grantedAt.current.get(conversation.id) ?? -1) > pick.order);
  const grantScope = grantedScope(scope, pickYields ? 'selection' : ctxChosen.scope, granted, !!conversation && Object.hasOwn(setAside, conversation.id));
  const ctxOn = grantScope === ctxChosen.scope ? ctxChosen : { ...ctxChosen, scope: grantScope };
  /** How far the next message goes, as the composer sends it: the selection only while something is selected. */
  const chosen = editScope(scope, ctxOn.scope);
  const toSelection = chosen === 'selection';
  // A message too long for the local model's context (a whole page's copy, pasted) says so while it is written, so it
  // can be split, or the model loaded with more room, before it is sent.
  const localModel = configured && provider?.id === 'local';
  const headroom =
    localModel && !asking && settings
      ? headroomWarning({ draft, history: replayed, contextWindow: settings.ai.local.contextWindow, model: contextModel, reportedWindow, toolMode: settings.ai.local.toolMode, pageTools: !askMode && (wide || (toSelection && !!scope.additionalSelections) || (!component && !scope.post && !scope.template && !(toSelection && !!scope.selection && smallToolsCover(st, scope.selection)))) })
      : null;
  // Starters come from what this project holds: the page, the selection, the pages and the images that exist. With a
  // workspace in front of the canvas (the SEO view's Overview or an archive, a post, a component edited everywhere, a
  // collection layout), they come from what it shows instead, never from the page out of sight under it (#2059).
  // A local server or model that failed its last check is said instead, so no starters are offered.
  const fresh = msgs.length === 0 && configured && !notReady && !!conversation && !draft.trim();
  // Worked out only while the panel shows: they read the page, the selection, the site's images and its search
  // findings, which a hidden panel need not follow. Hidden, it keeps the ones it last showed; shown again, it works
  // them out in that same render.
  const chatShown = aiOpen;
  const suggestions: Array<{ text: string; kind: string }> = !chatShown
    ? shownStarters.current
    : (shownStarters.current = !fresh
    ? []
    : (workspaceStarters({ state: st, scope, ask: askMode, toSelection, developerMode: !!settings?.developerMode, seoFindings: scope.seo ? seoFindingsOf(st) : undefined, entryNoun: scope.post ? entryNounLower(st.collections[scope.post.collectionId]) : undefined }) ??
      (askMode
      ? // A question's strongest use is finding where something is edited, so its starters ask that about what is here.
        page
        ? [
            selLabel && toSelection && !scope.additionalSelections ? `Where do I change the ${sel} in the Inspector?` : `What can I change on the “${page.title}” page, and where?`,
            `Which parts of the “${page.title}” page are shared with other pages?`
          ].map((text) => ({ text, kind: 'ask' }))
        : []
      : // Starters are about the page or one element: layers selected together have none of their own (#2064).
        toSelection && scope.additionalSelections
        ? []
        : chatSuggestions({ state: st, assetUsage: snap.assetUsage, pageId: page?.id ?? null, selection: workspace ? null : selection, context: { page: ctxOn.page, selection: toSelection }, seoFindings: seoFindingsOf(st) }))));
  const stepNow = currentStep(working?.activities);
  // The run strip is the one place that says what a run is doing now: an edit's current step, or its phase. A question
  // says its current step, or "Reading the site" as the dock tab and the canvas say it; that it changes nothing is said
  // under it, with what it is about.
  const askRun = runMode === 'ask';
  const phase =
    runStatus === 'stopping'
      ? askRun
        ? 'Stopping'
        : capturing
          ? 'Stopping the capture'
          : 'Stopping · undoing changes'
      : runStatus === 'awaiting-input'
        ? PHASE['awaiting-input']
        : askRun
          ? (stepNow ?? 'Reading the site')
          : (stepNow ?? PHASE[runStatus ?? ''] ?? 'Thinking');
  // What the run may change, as it stands: once the author allows a wider change, that is the whole site.
  const widened = !!working && turnQuestions(working).some((q) => grantsWider(q, q?.answered));
  // The run's scope is named as it stood when it was sent, so a rename or a removal meanwhile cannot rewrite it.
  if (activeRunId && workingUser?.context && frozenScope.current.run !== activeRunId)
    frozenScope.current = { run: activeRunId, text: scopeOf(workingUser.context, st), from: openFrom(workingUser.context, st) ?? workingUser.context.pageTitle ?? '' };
  const sentScope = activeRunId && frozenScope.current.run === activeRunId ? frozenScope.current.text : '';
  // Widened from an entry or a layout, the strip names it, never the page behind it.
  const sentFrom = activeRunId && frozenScope.current.run === activeRunId ? frozenScope.current.from : workingUser?.context ? (openFrom(workingUser.context, st) ?? workingUser.context.pageTitle) : '';
  const sentText = workingUser?.context ? (widened && sentFrom ? `Whole site · from ${sentFrom}` : sentScope || scopeOf(workingUser.context, st)) : '';
  // A question changes nothing, which its line says first, as its message's caption does.
  const stripDetail = sentText && askRun ? `Read only · ${sentText}` : sentText;
  // How far an edit reaches, in the composer chip's house hues and with its icon, never in colour alone: amber and the
  // globe for the whole site, plum and the component mark for a component edited everywhere, green and the Layers
  // panel's mark for the shared header or footer. Read from the request as it was sent (and the widening allowed
  // since), never from its words: a page may be called anything.
  const sentCtx = workingUser?.context;
  const sentWhole = !!sentCtx && (widened || (sentCtx.mode !== 'ask' && sentCtx.scope === 'site' && !sentCtx.selection) || (sentCtx.mode !== 'ask' && !sentCtx.selectionLabel && typeof sentCtx.component?.name !== 'string' && !(sentCtx.post && typeof sentCtx.post === 'object') && !(sentCtx.template && typeof sentCtx.template === 'object') && !!sentCtx.pageTitle && sentCtx.scope !== 'page'));
  // As scopeOf names it: only an element it can name is said to be in the shared header or footer.
  const sentShell = sentCtx?.selection?.owner?.kind === 'shell' && (sentCtx.selectionLabel || sentCtx.selection.instancePath?.length) ? sentCtx.selection.owner.id : null;
  const stripReach = askRun || !sentText ? null : sentWhole ? 'site' : typeof sentCtx?.component?.name === 'string' ? 'def' : sentShell ? 'shared' : null;
  // The running turn's model is said in the strip where it differs from the composer's next one, and while a question
  // waits, when the composer's answer box has no model to show; otherwise the composer names both, and the model menu
  // says what the running request went to.
  const runModelShown = !!inFlight && (!next || !sameRecipient(inFlight, next) || !!asking);
  // The footnote under a waiting question's answers, when there is something the answers and the composer do not say.
  const askingHint = asking
    ? [questionHint(asking.question, reviewing), answerElsewhere && inFlight ? `Your answer goes to ${turnModelText(inFlight)}, which asked.` : '', draft.trim() || images.length || textFiles.length ? 'Your unsent message is kept for afterwards.' : ''].filter(Boolean).join(' ')
    : '';
  // A question waiting in the card below: the strip steps back to status lines over it (another thread's strip never does).
  const stripAsking = waiting && !!asking;
  const stripTarget = stripDetail ? (
    <span className={`run-target${stripReach ? ` ${stripReach}` : ''}`}>
      <StripParts
        text={stripDetail}
        lead={stripReach === 'site' ? <Globe aria-hidden="true" /> : stripReach === 'def' ? <Component aria-hidden="true" /> : stripReach === 'shared' ? sentShell === 'footer' ? <PanelBottom aria-hidden="true" /> : <PanelTop aria-hidden="true" /> : null}
      />
    </span>
  ) : null;
  // The model it went to, when shown, in the quiet line a turn's model takes under the turn, beside Stop. It wraps as
  // one piece, so "OpenAI ·" is never left at the end of a line without its model.
  const stripModel = inFlight ? (
    runModelShown ? (
      <Tooltip label={fullModelId(inFlight)}>
        <span className="run-model">
          <span className="sr-only">Sent to </span>
          <StripParts text={turnModelText(inFlight)} lead={<Cpu aria-hidden="true" />} />
        </span>
      </Tooltip>
    ) : (
      <span className="sr-only">Sent to {turnModelText(inFlight)}</span>
    )
  ) : null;
  // What a message can attach from Assets: its images and downloadable documents (#1924). A font file is attached by dropping it, not picked here.
  const attachable = Object.values(st.assets.assets)
    .flatMap((a) => {
      const ref = typeof a?.name === 'string' && a.kind !== 'font' ? attachableRef(a) : null;
      return ref ? [{ ...ref, name: a.name }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  /** Add a library image or document to the message (while there is room), or take it out again; the draft stays as it is. */
  const toggleImage = (id: string) => {
    if (!conversation) return;
    const all = getState().chatImages;
    const now = imagesFor(all, conversation.id);
    if (now.includes(id)) setState({ chatImages: withImages(all, conversation.id, now.filter((x) => x !== id)) });
    else {
      const r = attachImage(all, conversation.id, id);
      if (r.outcome === 'full') toast(`A message can carry up to ${MAX_CHAT_IMAGES} images and documents. Remove one from the message first.`, 'info');
      else setState({ chatImages: r.images });
    }
    focusComposer();
  };
  /** Choose text files from this computer to attach as source copy (#1925): read once, never imported into Assets. */
  const chooseTextFiles = () => {
    if (!conversation) return;
    setDroppingCount((n) => n + 1);
    void attachTextFilesToChat(() => api.ai.chooseTextFiles(), conversation.id)
      // The composer is focused for them only while it shows their message, and nothing else has taken focus.
      .then(({ added, to }) => added && to === getState().conversation?.id && (document.activeElement === document.body || document.activeElement === taRef.current) && focusComposer())
      .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
  };
  const addImages = (el: HTMLElement, focusLast = false) => {
    attachMenu.openAt(
      el,
      [
        { heading: 'Add to your message' },
        { label: 'Text files…', icon: <FileText />, description: 'Markdown, text, CSV, TSV or JSON for the AI to read', onSelect: chooseTextFiles },
        ...(attachable.length
          ? [
              { separator: true },
              { heading: 'From Assets' },
              // Two with the same name are told apart by their IDs, as the message names them; a document says what it is.
              ...imageLabels(attachable).map((i) => ({ label: i.kind === 'document' ? `${i.label} (${i.format})` : i.label, checked: images.includes(i.assetId), toggle: true, onSelect: () => toggleImage(i.assetId) }))
            ]
          : []),
        { separator: true },
        { label: 'Browse in Assets…', onSelect: () => setState({ leftTab: 'assets' }) }
      ],
      'Attach files',
      { focusLast, above: true }
    );
  };
  /** Whether `q` can be answered with a picture: any question but one about scope or where forms send (#1968). */
  const takesImage = (q: WaitingQuestion | null): q is WaitingQuestion => !!q && !q.question.widen && !q.question.formRouting;
  /**
   * Whether `q` can be answered with an image added now, from the computer: never a live-session guest's, whose request
   * the host's own files never reach (Orchestrator.admitAnswerImage). A library image still answers it.
   */
  const takesNewImage = (q: WaitingQuestion | null): q is WaitingQuestion => takesImage(q) && !msgs.find((m) => m.id === q.messageId)?.guest;
  /** Whether `q` is still the question the AI waits on, unanswered, in the project it was asked in. */
  const stillAsked = (q: WaitingQuestion, opening: string | undefined) => () => {
    const s = getState();
    // An answer already on its way (typed, or a choice) wins: the image is no longer wanted.
    if (answering.current === `${q.runId}:${q.question.id}`) return false;
    if (!opening || s.snapshot?.workspaceKey !== opening || s.activeRunId !== q.runId || s.runStatus !== 'awaiting-input') return false;
    // With its thread on screen, the question shown must be this one; with another thread open, main decides (it refuses
    // an answer to any question but the one waiting), so a switch of thread never drops the image.
    return s.conversation?.id !== s.runConversationId || waitingQuestion(s.conversation, s.activeRunId, s.runStatus)?.question.id === q.question.id;
  };
  /**
   * Answer `q` with an image added just now (#1968): dropped, pasted or chosen with the app's chooser, imported into
   * Assets beside the request that waits, then given as the answer while that question still waits.
   */
  const answerWithNewImage = (q: WaitingQuestion, add: (target: { runId: string; questionId: string }, still: () => boolean) => Promise<string | null>) => {
    const still = stillAsked(q, getState().snapshot?.workspaceKey);
    // Never counted as a file being added to the next message: one abandoned for another answer holds nothing up.
    void add({ runId: q.runId, questionId: q.question.id }, still).then((id) => {
      if (!id || !still()) return;
      void answer(q, { assetId: id, name: '' }, false);
      if (document.activeElement === document.body || document.activeElement === taRef.current) focusComposer();
    });
  };
  /** The image menu while a question waits: a library image answers it in one click, or one added from the computer. */
  const answerImages = (el: HTMLElement, q: WaitingQuestion, focusLast = false) => {
    const library = imageLabels(attachable.filter((i) => i.kind !== 'document'));
    attachMenu.openAt(
      el,
      [
        { heading: 'Answer with an image' },
        ...library.map((i) => ({
          label: i.label,
          onSelect: () => {
            void answer(q, i, false);
            focusComposer();
          }
        })),
        ...(library.length && takesNewImage(q) ? [{ separator: true as const }] : []),
        ...(takesNewImage(q) ? [{ label: 'Add an image from your computer…', onSelect: () => answerWithNewImage(q, (target, still) => importAnswerImage(undefined, target, still)) }] : [])
      ],
      'Answer with an image',
      { focusLast, above: true }
    );
  };
  // The element a message is limited to, named as the agent limits it: an element inside a placed component, by that
  // component, or by the part of it selected.
  const boundary = boundaryOf(st, scope.selection);
  const partOnly = selectsPart(st, scope.selection);
  /** What the next message may change (Edit) or is about (Ask), shown as one chip whose menu holds the other choices.
   *  An element inside a placed component is limited by that component, or the part of it selected (agent/scope.ts),
   *  so it is named by it. A question changes nothing, so it is about the selection or the page, never "the whole site". */
  type ScopeChoice = { value: ChatEditScope | 'wide'; label: string; description: string; icon: ReactNode; title: string; chip: string; where?: string; keepWhere?: boolean };
  // An edit is limited by the containing placement; a question is about the element itself.
  const selName = askMode ? selLabel : (boundary ?? selLabel);
  // Layers selected together (#2064): the chip names them as Layers does ("3 sections"), and its title by the one
  // selected and how many more, as the canvas toolbar does ("Steps with pictures and 2 more").
  const more = scope.additionalSelections?.length ?? 0;
  const groupWho = more > 1 && scope.selection ? `${refLabel(st, scope.selection)} and ${more} more` : selLabel;
  // An entry is called by its collection's own noun (an essay, an advisor): the open one's, or with none open, that of
  // the collection the Content list shows.
  const listedNow = listedCollection(st, listed, openPostRef);
  const openNoun = scope.post ? entryNounLower(st.collections[scope.post.collectionId]) : entryNounLower(listedNow);
  // With none open, a change goes to the whole site (#1424): the chip says nothing is open, and its title how to change
  // one entry alone (open one from the collection shown; a synced one's entries are never changed here).
  const emptyChip = listedNow ? `No ${openNoun} open` : 'Nothing open';
  // From the SEO view's Overview or an archive (#1962), the chip says which, and its title how to change one page alone.
  const seoName = seoViewName(scope.seo);
  const emptyTitle = seoName
    ? `Whole site · from the ${scope.seo?.view === 'archive' ? `${seoName} archive` : seoName}. To change one page or entry alone, choose it in the SEO list first`
    : listedNow && !isReadOnlyCollection(listedNow) ? `Whole site · ${emptyChip}. To change one ${openNoun} alone, ${nothingOpenStep(listedNow)} first` : `Whole site · ${emptyChip}`;
  // With a post, a layout or a component's design open, an edit keeps to it unless the author chooses the whole site
  // (#1961): what is open stays what "this" means. A question changes nothing, so it is never offered.
  const openName = scope.post ? `the ${openNoun} “${scope.post.title || 'Untitled'}”` : scope.template ? `the ${layoutName(scope.template)}` : component ? component.name : '';
  const wholeFrom: ScopeChoice[] = askMode || !openKey ? [] : [{ value: 'wide', label: 'Whole site', description: 'Any page, the header and footer, styles and collections', icon: <Globe />, title: `Whole site · from ${openName}`, chip: 'Whole site', where: `from ${openName}` }];
  const scopeOptions: ScopeChoice[] = scope.post
    ? // A post is what the message is about by default. The AI asks before changing more.
      [{ value: 'page' as const, label: `This ${openNoun}`, description: askMode ? `The ${openNoun} you have open` : 'Its words and details', icon: <Pencil />, title: askMode ? `The ${openNoun} “${scope.post.title}”` : `Only the ${openNoun} “${scope.post.title}”`, chip: scope.post.title, where: `this ${openNoun}`, keepWhere: true }, ...wholeFrom]
    : scope.empty
    ? // The writer with no post open shows no page: a change reaches the whole site, never the page out of sight under
      // the writer (#895, #1424), and a question reads the site.
      [askMode ? { value: 'page' as const, label: 'Whole site', description: 'Its entries and pages', icon: <Globe />, title: seoName ? `The whole site, from the ${scope.seo?.view === 'archive' ? `${seoName} archive` : seoName}` : 'The whole site', chip: 'Whole site', ...(seoName ? { where: seoName } : {}) } : { value: 'site' as const, label: 'Whole site', description: 'Any page, the header and footer, styles and collections', icon: <Globe />, title: emptyTitle, chip: 'Whole site', where: seoName ?? (listedNow ? `no ${openNoun} open` : 'nothing open') }]
    : scope.template
    ? // So is a collection's layout: every entry's page shown through it, never the page behind it.
      [{ value: 'page' as const, label: 'This layout', description: askMode ? 'The layout you have open' : 'Every entry shown through it', icon: <LayoutTemplate />, title: askMode ? `The ${layoutName(scope.template)}` : `Only the ${layoutName(scope.template)}, for every entry`, chip: layoutName(scope.template), where: scope.template.archive ? 'the index' : 'every entry', keepWhere: true }, ...wholeFrom]
    : component
    ? [
        ...(selLabel ? [{ value: 'selection' as const, label: selLabel, description: more ? 'Only these layers' : 'Only this element', icon: <MousePointerClick />, title: askMode ? `${groupWho}, in ${component.name}` : `Only ${groupWho}, in ${component.name} everywhere it is used`, chip: selLabel, where: `${component.name} everywhere` }] : []),
        // The chip says how far a change to the design reaches, as the studio's band does (#3471).
        { value: 'site' as const, label: `All of ${component.name}`, description: 'Everywhere it is used', icon: <Component />, title: askMode ? `${component.name}, the component you are editing everywhere` : `All of ${component.name}, everywhere it is used`, chip: component.name, where: componentReach },
        ...wholeFrom
      ]
    : page
      ? [
          ...(selLabel && selName
            ? [{ value: 'selection' as const, label: selName, description: more ? (askMode ? 'The selected layers' : 'Only these layers') : askMode ? 'The selected element' : partOnly ? 'Only this part of the component' : boundary ? `The component that holds ${selLabel}` : 'Only this element', icon: <MousePointerClick />, title: askMode ? `${groupWho} on ${page.title}` : partOnly ? `Only ${boundary}` : scope.selection?.instancePath.length ? `Only ${boundary ?? 'the component'}, the component containing ${selLabel}` : `Only ${groupWho}`, chip: selName, where: page.title }]
            : []),
          { value: 'page' as const, label: 'This page', description: askMode ? `${page.title}, as a whole` : `${page.title}: its sections and settings`, icon: <FileText />, title: `This page · ${page.title}`, chip: page.title },
          ...(askMode ? [] : [{ value: 'site' as const, label: 'Whole site', description: 'Any page, the header and footer, and styles', icon: <Globe />, title: `Whole site · from ${page.title}`, chip: 'Whole site', where: `from ${page.title}` }])
        ]
      : [];
  const scopeValue: ScopeChoice['value'] = wide ? 'wide' : scope.empty ? (askMode ? 'page' : 'site') : component ? (toSelection ? 'selection' : 'site') : askMode && chosen === 'site' ? 'page' : chosen;
  const found = scopeOptions.find((o) => o.value === scopeValue) ?? scopeOptions[0] ?? null;
  // A selection in the shared header or footer reaches every page, so the chip says so in words, not only in green.
  const shell = !component && found?.value === 'selection' && scope.selection?.owner.kind === 'shell' ? (scope.selection.owner.id === 'footer' ? 'shared footer' : 'shared header') : null;
  const scopeNow = found && shell ? { ...found, where: shell, title: askMode ? `${found.title}, in the ${shell}` : `${found.title}, in the ${shell} on every page` } : found;
  // A question changes nothing, so what it is about is shown, not chosen: the element or page the next edit would
  // start from (switch to Edit to change it). Ask never rewrites the Edit choice.
  const scopeChoices = askMode ? (scopeNow ? [scopeNow] : []) : scopeOptions;
  // The chip says how far an edit reaches in the house hues: plum for a component edited everywhere, amber for the
  // whole site, green for the shared header or footer. A question changes nothing, so it stays neutral.
  const keepWhere = scopeNow?.keepWhere && !shell ? ' keep-where' : '';
  const scopeTone = askMode || !scopeNow ? '' : wide ? ' site' : component ? ' def' : scopeNow.value === 'site' ? ' site' : shell ? ' shared' : '';
  // The target leads the chip; the page it starts from is context, so when the two don't fit beside Edit or Ask the page
  // goes as a whole word rather than as a stub, and the chip keeps hugging its words. A reach whose second word says
  // what it means (the shared header, a component everywhere, a post) keeps it and shrinks instead.
  const targetRow = useRef<HTMLDivElement | null>(null);
  const targetSeen = useRef<ResizeObserver | null>(null);
  const [targetRowWidth, setTargetRowWidth] = useState(0);
  const targetRowRef = useCallback((row: HTMLDivElement | null) => {
    targetSeen.current?.disconnect();
    targetSeen.current = null;
    targetRow.current = row;
    if (!row) return;
    targetSeen.current = new ResizeObserver(() => setTargetRowWidth(row.clientWidth));
    targetSeen.current.observe(row);
  }, []);
  const [dropWhere, setDropWhere] = useState(false);
  const whereDroppable = !!scopeNow?.where && !keepWhere && !shell && !component;
  // Whenever the room or the words change, it is tried whole first, then measured.
  useLayoutEffect(() => setDropWhere(false), [targetRowWidth, scopeNow?.chip, scopeNow?.where, askMode]);
  useLayoutEffect(() => {
    if (dropWhere || !whereDroppable) return;
    const chip = targetRow.current?.querySelector<HTMLElement>('.scope-chip');
    const cut = (el: Element | null | undefined) => !!el && el.scrollWidth > el.clientWidth + 1;
    if (cut(chip?.querySelector('.scope-label')) || cut(chip?.querySelector('.scope-where'))) setDropWhere(true);
  }, [dropWhere, whereDroppable, targetRowWidth, scopeNow?.chip, scopeNow?.where, askMode]);
  const whereShown = scopeNow?.where && !(whereDroppable && dropWhere) ? scopeNow.where : '';
  /** The chip's name: its visible words first, then the full sentence of what it allows. */
  const scopeName = scopeNow ? `${askMode ? 'Your question is about' : 'What the AI may change'}: ${scopeNow.chip}${scopeNow.where ? ` · ${scopeNow.where}` : ''}` : '';
  const openScopeMenu = (el: HTMLElement, focusLast = false) =>
    scopeMenu.openAt(
      el,
      [
        { heading: askMode ? 'Your question is about' : 'What the AI may change' },
        ...scopeOptions.map((o) => ({ label: o.label, description: o.description, ariaLabel: o.title, icon: o.icon, checked: o.value === scopeNow?.value, onSelect: () => {
          // Whole site for what is open, or back to it: the page's own choice and the conversation's grant stay as they are.
          if (o.value === 'wide' || scope.post || scope.template) {
            setState({ chatTargetSite: o.value === 'wide' ? openKey : null });
            focusComposer();
            return;
          }
          if (conversation) starterWidened.current.delete(conversation.id);
          widenedHere.current = null;
          setAnnounce((said) => (said === WIDENED_SAY ? '' : said));
          // Choosing the page by hand narrows a conversation that allowed the whole site, for good (#1412): the one shown
          // when it is chosen, which a menu left open across a switch may not have been opened on.
          const now = getState();
          const here = now.conversation;
          const grants = now.chatSiteGrants;
          const narrows = o.value === 'page' && !!here;
          if (narrows) narrowings.current.set(here.id, (narrowings.current.get(here.id) ?? 0) + 1);
          const narrowed = narrows ? withoutKey(grants, here.id) : grants;
          const setting = { ...now.chatContextEnabled, scope: o.value };
          pagePick.current = narrows ? { setting, conversationId: here.id, order: ++order.current } : null;
          // The grant's end takes what it set aside with it, so a later one starts from what stands then (#2787).
          setState({ chatContextEnabled: setting, chatTargetSite: null, ...(narrowed !== grants ? { chatSiteGrants: narrowed } : {}), ...(narrows ? { chatSetAside: withoutKey(now.chatSetAside, here.id) } : {}) });
          focusComposer();
        } }))
      ],
      askMode ? 'Your question is about' : 'What the AI may change',
      { focusLast, above: true }
    );
  const openModeMenu = (el: HTMLElement, focusLast = false) => {
    const pick = (v: 'edit' | 'ask') => {
      setState({ chatMode: v });
      saveLocal({ chatMode: v });
      focusComposer();
    };
    modeMenu.openAt(
      el,
      [
        { label: 'Edit', description: 'Makes the changes you describe', icon: <Pencil />, checked: !askMode, onSelect: () => pick('edit') },
        { label: 'Ask', description: 'Answers without changing anything', icon: <MessageCircleQuestionMark />, checked: askMode, onSelect: () => pick('ask') }
      ],
      'What your next message does',
      { focusLast, above: true }
    );
  };
  const openSettings = () => setState({ modal: { kind: 'settings', tab: 'ai' } });
  /**
   * Working without AI, said where AI is first met (#3385): the same switch as App settings' AI features. The column goes
   * with it (the editor moves focus to the panel in its place), and the notice says where to turn it back on, with Undo.
   */
  const turnAiOff = () =>
    void setAiFeatures(false).then((saved) => {
      if (saved) toast('AI features are off. Turn them back on in App settings › AI assistant.', 'info', { label: 'Undo', run: () => void setAiFeatures(true).then((on) => on && layoutChange({ aiOpen: true, dockOpen: false })) });
    });
  /** Settings at one provider's setup: its key, or the local server. */
  const openProviderSettings = (p: ProviderId) => setState({ modal: { kind: 'settings', tab: 'ai', provider: p } });
  /**
   * This conversation's model (#3393): a pick here changes no other chat and not the default (Make default, or Settings,
   * does). It is kept with the conversation's ID, and a local one with its server.
   * `first`: for Automatic, the model the server listed first just now, which the next message goes to.
   */
  const chooseModel = (row: Extract<ModelPickerRow, { kind: 'model' }>, first?: string) => {
    const now = getState();
    if (!now.conversation || !now.settings) return;
    const pick: ChatModel = { provider: row.provider, id: row.id, ...(row.provider === 'local' ? { localServer: localServerKey(now.settings.ai.local.baseURL) } : {}) };
    setState({ chatModels: { ...now.chatModels, [now.conversation.id]: pick } });
    storePick(now.conversation.id, pick);
    // The composer's own answer from the server may be older than the list just shown: the next message names this one.
    if (first && row.provider === 'local' && row.id === null) {
      probeSeq.current++;
      setServerModel({ baseURL: now.settings.ai.local.baseURL, id: first });
    }
  };
  /** Make this conversation's model the one new chats start with. */
  const makeDefault = async (m: ChatModel, label: string) => {
    const ai = getState().settings?.ai;
    if (!ai) return;
    try {
      await saveSettings(defaultPatch(m, ai));
      toast(`New chats now start with ${label}.`, 'info');
    } catch (e) {
      toast(`The default model could not be changed: ${e instanceof Error ? e.message : 'try again'}.`, 'error');
    }
  };
  // What the open model menu reads each time Chat renders, so its rows follow the local server's answer and a send.
  const pickerSource = useRef({ providers, ai: chatSettings, chatModel, defaultModel, localListing, sending, inFlight });
  pickerSource.current = { providers, ai: chatSettings, chatModel, defaultModel, localListing, sending, inFlight };
  const modelItems = () => {
    const { providers: list, ai, chatModel: mine, defaultModel: def, localListing: local, sending: busy, inFlight: running } = pickerSource.current;
    if (!ai) return [];
    // The model the running request went to, which may differ from the next message's: a fact, not a choice.
    const thisRequest: MenuItem[] = running ? [{ heading: 'This request' }, { id: 'running', label: turnModelText(running), info: true }, { separator: true }] : [];
    const rows = modelPickerRows(list, ai, local);
    const isDefault = (row: Extract<ModelPickerRow, { kind: 'model' }>) => !!def && sameChatModel({ provider: row.provider, id: row.id }, def);
    // A provider that can't take a message is one row under its own heading after the ones that can, named once, with
    // the step that sets it up in the words Settings' Providers list uses (#3393).
    const unready = new Set(rows.filter((r) => r.kind === 'setup').map((r) => r.provider));
    const setup: MenuItem[] = rows
      .filter((r): r is Extract<ModelPickerRow, { kind: 'setup' }> => r.kind === 'setup')
      .map((row) => ({ id: `s-${row.provider}`, label: row.label, description: row.reason, action: row.action, ariaLabel: `${row.label}, ${row.reason}: ${row.action}`, onSelect: () => openProviderSettings(row.provider) }));
    const items: MenuItem[] = rows.filter((r) => r.kind !== 'setup' && !(r.kind === 'heading' && unready.has(r.provider))).map((row): MenuItem => {
      if (row.kind === 'heading') return { id: `h-${row.provider}`, heading: row.label };
      if (row.kind === 'info') return { id: `i-${row.provider}`, label: row.label, info: true };
      if (row.kind === 'setup') return { id: `s-${row.provider}`, label: row.label };
      return {
        id: `m-${row.provider}-${row.id ?? ''}`,
        label: row.label,
        description: row.description,
        ariaLabel: `${row.label}, ${providerLabel(row.provider, row.provider === 'local' ? localServerKey(ai.local.baseURL) : null)}${isDefault(row) ? ', the default for new chats' : ''}`,
        // The model new chats start with is named, so this chat's own model is told apart from it.
        badge: isDefault(row) ? 'Default' : undefined,
        checked: row.checked,
        // The message being sent names the model it was written for; a choice waits until it has gone. A model the
        // server no longer lists stays shown while it is this chat's, but can't be chosen again.
        disabled: busy || row.description === 'Not listed by the server now' || undefined,
        onSelect: () => {
          void chooseModel(row, local.state === 'listed' ? local.models[0] : undefined);
          focusComposer();
        }
      };
    });
    // A pick here is this chat's alone: the menu says so, and offers to make this chat's model the default.
    const chosen = rows.find((r): r is Extract<ModelPickerRow, { kind: 'model' }> => r.kind === 'model' && r.checked);
    // A model the server no longer lists can stay this chat's, but is not made anyone else's.
    const promote: MenuItem[] =
      mine && chosen && !isDefault(chosen) && chosen.description !== 'Not listed by the server now'
        ? [{ id: 'make-default', label: `Make ${chosen.label} the default`, description: 'New chats start with it', disabled: busy || undefined, onSelect: () => void makeDefault(mine, chosen.label) }]
        : [];
    // What a pick changes is said before the choices: this chat alone.
    const scope: MenuItem = { id: 'scope', label: 'Your pick changes this chat only.', info: true };
    return [
      ...thisRequest,
      scope,
      ...items,
      ...(setup.length ? [{ heading: 'Needs setup' }, ...setup] : []),
      { separator: true },
      ...promote,
      { id: 'manage', label: 'Default model and providers…', icon: <Settings2 />, onSelect: openSettings }
    ];
  };
  /** The local server's models, asked each time the menu opens; only the newest answer is kept. */
  const listLocalModels = () => {
    const seq = ++listingSeq.current;
    setLocalListing({ state: 'loading' });
    void api.ai.localModels().then(
      (r) => seq === listingSeq.current && setLocalListing({ state: 'listed', ok: r.ok, models: r.models, server: r.server, message: r.message }),
      () => seq === listingSeq.current && setLocalListing({ state: 'listed', ok: false, models: [] })
    );
  };
  // The local server's models are asked while the menu is up: when it opens, when Local model becomes set up (the
  // statuses asked as it opened can say so), and when the saved server changes. An answer after it closes is dropped.
  const modelMenuOpen = modelMenu.isOpen;
  const localSetUp = providers.some((p) => p.id === 'local' && p.configured);
  useEffect(() => {
    if (!modelMenuOpen || !localSetUp) return;
    listLocalModels();
    return () => void listingSeq.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelMenuOpen, localSetUp, localBaseURL]);
  const openModelMenu = (el: HTMLElement, focusLast = false) => {
    // A key saved or a server set up since the panel last asked shows in the menu once the statuses answer.
    if (!modelMenu.isOpen) void refreshProviders();
    modelMenu.openAt(el, modelItems, 'Model for this chat', { focusLast, above: true });
  };
  // The model for the next message, which may differ from the one a running turn went to. The model is the part that
  // changes between requests, so it gets the room; the provider is in its name and title. It opens the model menu in
  // place: the composer chooses the model, and Settings only sets the providers up (#954).
  // Before a provider is connected, or after this conversation's was removed: another provider already set up is offered
  // by what it is, a connected model, not by the name of the model that cannot be reached.
  const connectedModelButton = (primary: boolean, small = false) => (
    <button
      type="button"
      className={`btn${small ? ' btn-sm' : ''}${primary ? ' btn-primary' : ' btn-ghost'} connected-model`}
      {...modelMenu.triggerProps()}
      onClick={(e) => openModelMenu(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        openModelMenu(e.currentTarget, e.key === 'ArrowUp');
      }}
    >
      <Cpu aria-hidden="true" />
      Choose another model
      <ChevronDown className="caret" aria-hidden="true" />
    </button>
  );
  const modelButton = next ? (
    <Tooltip label="Change this chat’s model" state={`This chat: ${recipientText({ ...next, label: fullModelId(next) ?? next.label })}`}>
    <button
      type="button"
      className="btn btn-sm btn-ghost composer-model"
      aria-label={`${pending && runModelShown ? 'Next: ' : 'This chat: '}${next.id ? `${next.label}, ${providerLabel(next.provider, next.localServer)}` : providerLabel(next.provider, next.localServer)}. Change this chat’s model`}
      {...modelMenu.triggerProps()}
      onClick={(e) => openModelMenu(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        openModelMenu(e.currentTarget, e.key === 'ArrowUp');
      }}
    >
      <span className="label">
        {/* Shown while the run strip names the running turn's model, so the two are told apart. */}
        {pending && runModelShown ? 'Next: ' : ''}
        {/* A server on another machine says so even where the model alone has the room. */}
        {next.id ? `${remoteServerHost(next.localServer) ? 'Remote · ' : ''}${next.label}` : providerLabel(next.provider, next.localServer)}
      </span>
      <ChevronDown className="caret" aria-hidden="true" />
    </button>
    </Tooltip>
  ) : null;
  const focusComposer = () => requestAnimationFrame(() => taRef.current?.focus());
  // Write with AI's request for the message box, once the box is ready (see writePageWithAi and chatFocusStep).
  useLayoutEffect(() => {
    if (!chatFocus) return;
    const ta = taRef.current;
    const step = chatFocusStep(chatFocus, { now: Date.now(), workspaceKey: snap?.workspaceKey, pageId, chatShown: aiOpen, box: !!ta, boxForced: draftFirst, configured, asking: !!asking });
    if (step === 'drop') return void setState({ chatFocus: null });
    if (step === 'show-box') return setDraftFirst(true);
    if (step === 'wait' || !ta) return;
    // A request put in the box from elsewhere (Fix with AI) may run to several lines.
    sizeToFit(ta);
    const take = () => {
      ta.focus();
      if (document.activeElement !== ta) return false;
      ta.setSelectionRange(ta.value.length, ta.value.length);
      return true;
    };
    if (take()) return void setState({ chatFocus: null });
    // A dialog closed by the same click (Fix with AI in Project health) keeps the rest of the window inert until it has
    // gone: the box takes focus once it lets go, unless the author has put focus somewhere meanwhile or the request has
    // waited too long, which lets it lapse.
    const req = chatFocus;
    const unclaimed = () => {
      const at = document.activeElement;
      return !at || at === document.body || !!at.closest('[inert]');
    };
    let frame = 0;
    const retry = () => {
      if (getState().chatFocus !== req) return;
      if (Date.now() - req.at > CHAT_FOCUS_WAIT_MS || !unclaimed() || take()) return void setState({ chatFocus: null });
      frame = requestAnimationFrame(retry);
    };
    frame = requestAnimationFrame(retry);
    return () => cancelAnimationFrame(frame);
  }, [chatFocus, snap?.workspaceKey, pageId, aiOpen, configured, asking, draftFirst]);

  /** Answer the waiting question, with a choice, an offered picture or the composer's text. Each question takes one answer. */
  const answer = async (q: WaitingQuestion, value: string | ChatImageRef, typed: boolean) => {
    // `/clear` is never an answer either, from Enter or Send answer (#1356): the chat says why it can't clear now.
    if (typed && typeof value === 'string' && isClearCommand(value)) return void clearCommand();
    const key = `${q.runId}:${q.question.id}`;
    if ((typeof value === 'string' && !value.trim()) || answering.current === key) return;
    answering.current = key;
    if (typed) answeredAt.current = Date.now();
    // Allowing the whole site holds for the rest of the conversation it was allowed in (#1412), unless the author has
    // narrowed it, or left the project, while the answer was on its way. A guest's turn widens that turn alone.
    const asked = getState().conversation;
    const grant =
      asked && grantsWider(q.question, typeof value === 'string' ? value.trim() : null) && !asked.messages.find((m) => m.id === q.messageId)?.guest
        ? { workspaceKey: getState().snapshot?.workspaceKey, conversationId: asked.id, at: narrowings.current.get(asked.id) ?? 0 }
        : null;
    // What is selected as it is allowed does not narrow the next edits (#2787). Noted before the answer goes, so
    // anything the author selects or chooses while it is on its way ends it.
    // Previewing, what stands is what Edit will select again.
    const { selection: picked, layerSet: pickedLayers, mode, previewReturn } = getState();
    const back = mode === 'preview' ? previewReturn : null;
    const standing = !grant ? null : picked ? canvasTarget(picked, pickedLayers) : back ? canvasTarget(back.ref, back.layers ?? null) : null;
    const noted = grant && Object.hasOwn(getState().chatSetAside, grant.conversationId) ? getState().chatSetAside[grant.conversationId] : null;
    if (grant && standing) setState({ chatSetAside: { ...getState().chatSetAside, [grant.conversationId]: standing } });
    const ok = await api.ai.answer(q.runId, q.question.id, typeof value === 'string' ? value.trim() : { assetId: value.assetId }).catch(() => false);
    if (ok && grant && grant.at === (narrowings.current.get(grant.conversationId) ?? 0) && getState().snapshot?.workspaceKey === grant.workspaceKey) {
      // Later than This page chosen before it in the same conversation, so that choice gives way (see pagePick).
      grantedAt.current.set(grant.conversationId, ++order.current);
      setState({ chatSiteGrants: { ...getState().chatSiteGrants, [grant.conversationId]: true } });
    }
    if (!ok) {
      // A refused answer puts back what an earlier Yes noted, unless the author has chosen again meanwhile.
      const aside = getState().chatSetAside;
      if (grant && standing && aside[grant.conversationId] === standing) setState({ chatSetAside: noted === null ? withoutKey(aside, grant.conversationId) : { ...aside, [grant.conversationId]: noted } });
      if (answering.current === key) {
        answering.current = null;
        answeredAt.current = 0;
      }
      // Refused while the same question still waits (the app could not deliver it): say so, and keep the text.
      const s = getState();
      if (waitingQuestion(s.conversation, s.activeRunId, s.runStatus)?.question.id === q.question.id) toast('Your answer could not be sent. Try again.', 'error');
      return;
    }
    // The typed answer is sent: clear it, unless more was typed meanwhile (that question is answered either way).
    if (typed) setAnswerBox((b) => (b.key === key ? { key, text: '' } : b));
    // Acknowledged only while the run is still going, so it never replaces the outcome if that arrived first.
    const after = getState();
    if (!after.conversation?.messages.some((x) => x.runId === q.runId && x.result) && !announced.current.has(`${q.runId}:done`)) sayOnce(`${key}:answered`, 'Answer sent. The AI is continuing.');
  };

  /** `context` replaces the editor's own (and its images), for a message that continues an earlier request. True once
   *  the request has started. */
  /** What the composer does with each change to its text: the answer to a waiting question, or the draft. */
  /** What the composer held after the author's last edit of it (typing, a cut, the field's own Undo), or null before any. */
  const typedValue = useRef<string | null>(null);
  const typed = (box: HTMLTextAreaElement) => {
    typedValue.current = box.value;
    if (asking && askingKey) setAnswerBox({ key: askingKey, text: box.value });
    else {
      // Editing the message that came back makes its next Enter a deliberate send.
      answeredAt.current = 0;
      setChatDraft(conversation?.id, box.value);
      const at = box.selectionStart === box.selectionEnd ? box.selectionStart : null;
      setCaret(at);
      // An `@` put away with Escape stays away only while it is being typed after.
      if (mentionShut !== null && mentionQuery(box.value, at)?.start !== mentionShut) setMentionShut(null);
    }
    sizeToFit(box);
  };

  /** The `@` being typed and the rows its menu offers, while the message box has focus and no question waits. */
  const typedMention: MentionQuery | null = !asking && conversation && boxFocused ? mentionQuery(composerText, caret) : null;
  // One put away with Escape is not searched for at all.
  const mention = typedMention && mentionShut !== typedMention.start ? typedMention : null;
  const mentionPage = scope.page?.id ?? pageId ?? null;
  const mentionRows: MentionOption[] = (() => {
    if (!mention) return [];
    const m = mentionMemo.current;
    if (m.state === st && m.query === mention.query && m.pageId === mentionPage && m.text === composerText) return m.rows;
    const rows = mentionOptions(st, mention.query, { pageId: mentionPage, text: composerText });
    mentionMemo.current = { state: st, query: mention.query, pageId: mentionPage, text: composerText, rows };
    return rows;
  })();
  const mentionOpen = !!mention && mentionMenuShows(mention.query, mentionRows.length);
  const mentionKey = mention ? `${mention.start}:${mention.query}` : '';
  const mentionAt = mentionActive.key === mentionKey ? Math.min(mentionActive.i, Math.max(0, mentionRows.length - 1)) : 0;
  const mentionOption = (i: number) => `${mentionListId}-o${i}`;
  /** Write the chosen item in place of the `@` being typed, as its token, with the caret after it. */
  const pickMention = (row: MentionOption | undefined) => {
    if (!row || !mention || !conversation) return;
    const next = insertMention(composerText, mention, row.mention);
    answeredAt.current = 0;
    caretAfterPick.current = next;
    setChatDraft(conversation.id, next.text);
    setCaret(next.caret);
  };

  // One send at a time, whoever starts it (the composer, a handed request, a queued follow-up): two started in the same
  // render would both see `sending` unset.
  const sendLock = useRef(false);
  const send = async (text = draft, context?: ChatContext, opts?: { keepFocus?: boolean }): Promise<boolean> => {
    if (sendLock.current) return false;
    sendLock.current = true;
    try {
      return await sendOnce(text, context, opts);
    } finally {
      sendLock.current = false;
    }
  };
  const sendOnce = async (text: string, context?: ChatContext, opts?: { keepFocus?: boolean }): Promise<boolean> => {
    // `/clear` never goes to the AI, from Enter or the Send button (#1356).
    if (!context && isClearCommand(text)) return (void clearCommand(), false);
    if (!text.trim() || running || sending || !conversation) return false;
    if (!configured) return (openSettings(), false);
    if (getState().settingsSaving) return false;
    // Image and document files dropped on the composer are still being added: an edit started now would miss them, and would hold the
    // project while their records are saved (#679). Continue and Try again wait for them too.
    // A question asked now would go without them too; only one put back with its own images (Try again) need not wait.
    if (dropping && !(context && context.mode === 'ask')) return (toast('The dropped files are still being added. Send once they show under your message.', 'info'), false);
    if (!context && attachingCopy) return (toast(ATTACHING_COPY, 'info'), false);
    // A code component open in Component Studio is edited through its source, which only Developer mode lets the AI
    // change (#1410): without it the draft stays, and says how. A question changes nothing, so it is still asked.
    // Continue and Try again send the context they were written with, which is checked the same way.
    const about = context ? (context.mode !== 'ask' ? context.component : undefined) : askMode ? undefined : scope.component;
    const code = about ? codeDesign(st, about.id) : null;
    if (code && !getState().settings?.developerMode) return (toast(codeModeOff(code.name), 'info'), false);
    // A message names up to MAX_MENTIONS items with `@` (#1999): more is refused here, with the message kept, rather than
    // some of them going without their IDs.
    const named = context ? [] : messageMentions(text);
    if (named.length > MAX_MENTIONS) return (toast(`A message can name up to ${MAX_MENTIONS} pages, sections, components, entries or assets with @. Remove some and send again.`, 'info'), false);
    // The message belongs to the conversation (and project) it was written in.
    const conversationId = conversation.id;
    const opening = snap.workspaceKey;
    // Freeze the exact context at send time.
    const ctx: ChatContext = context ?? chatContextFor(st, scope, { enabled: ctxOn, viewport, assetIds: images, textFiles, mentions: named, copiedComponent: attachedCopy, ask: askMode, wide });
    // Keep focus in the composer: the Send button is about to be disabled. A queued message sent by itself leaves focus
    // where the author has it.
    if (!opts?.keepFocus) taRef.current?.focus();
    setSending(true);
    nearBottom.current = true;
    // What the writer holds is saved first, so the AI reads the post as the author sees it. Text that could not be
    // saved stays in the writer with its note, and the message stays here.
    // Only the writer of the post the message is about: Continue for another post never waits on this one.
    // The SEO view can choose the post the writer holds out of sight: its text is saved first too (#700).
    if (ctx.post && (workspace === 'write' || workspace === 'seo') && openPostRef?.collectionId === ctx.post.collectionId && openPostRef.entryId === ctx.post.entryId) {
      const saved = await saveOpenPost().catch(() => false);
      if (!saved) {
        setSending(false);
        return (toast(`Part of the ${entryNounLower(st.collections[ctx.post.collectionId])} is not saved yet, so the AI would not see it. See the note above its text.`, 'error'), false);
      }
      // The conversation's model may have been changed while the post was saved: this message names the one before.
      const now = getState();
      const nowModel = now.settings ? chatModelFor(now.settings.ai, now.providers, now.conversation?.id === conversationId ? now.conversation.messages : conversation.messages, pickFor(now.chatModels, conversationId)) : null;
      if (now.settingsSaving || !sameChatModel(nowModel, chatModel)) {
        setSending(false);
        return (toast('The AI model changed while your message waited. Check the model under the box and send again.', 'info'), false);
      }
    }
    // Sent for the model the composer names now: if Settings or the local server would send it elsewhere by the time it
    // runs, nothing is sent and the turn says so.
    let r: Awaited<ReturnType<typeof api.ai.send>>;
    // A colour still being picked is saved before the AI takes the project, which would refuse it.
    sendPicksAhead();
    try {
      r = await api.ai.send(text.trim(), ctx, conversationId, next ? { provider: next.provider, model: next.id, ...(next.provider === 'local' ? { localServer: next.localServer ?? null, ...(next.auto ? { auto: true as const } : {}) } : {}) } : undefined);
    } catch (e) {
      // A send that never got an answer leaves the composer usable, as a refused one does.
      r = { ok: false, message: e instanceof Error && e.message ? e.message : 'Could not start the request.' };
    }
    setSending(false);
    if (!r.ok) return (toast(r.message ?? 'Could not start the request.', 'error'), false);
    // A continuation was never typed, so whatever is in the composer is the user's own next message.
    if (context) return true;
    // Clear what was sent, but never text typed (or images attached) while the request was starting.
    const s = getState();
    if (s.snapshot?.workspaceKey !== opening) return true;
    const after = afterSendMessage(s.chatDrafts, s.chatImages, conversationId, text, ctx.assetIds ?? []);
    const files = afterSendTextFiles(s.chatTextFiles, conversationId, (ctx.textFiles ?? []).map((f) => f.id));
    const copies = afterSendCopy(s.chatCopiedComponent, conversationId, ctx.copiedComponent);
    if (after.drafts === s.chatDrafts && after.images === s.chatImages && files === s.chatTextFiles && copies === s.chatCopiedComponent) return true;
    setState({ chatDrafts: after.drafts, chatImages: after.images, chatTextFiles: files, chatCopiedComponent: copies });
    if (after.drafts !== s.chatDrafts && taRef.current && s.conversation?.id === conversationId) taRef.current.style.height = '';
    return true;
  };

  // A follow-up written while this conversation's request runs (#1998): queued by the composer, it is sent once that
  // request has ended cleanly, and otherwise waits here, held, for the author to send, edit or cancel.
  const queued = useStore((s) => {
    const q = queuedFor(s.chatQueue, s.conversation?.id);
    return q && q.workspaceKey === s.snapshot?.workspaceKey ? q : null;
  });
  /** Where the next message goes now, as a queued one records it: one queued for elsewhere waits for the author. */
  const destination = useMemo<QueuedMessage['recipient']>(
    () => (configured && next ? { provider: next.provider, id: next.id, ...(next.provider === 'local' ? { localServer: next.localServer ?? '' } : {}) } : null),
    [configured, next?.provider, next?.id, settings?.ai.local.baseURL]
  );
  const changeQueued = (q: QueuedMessage, change: Partial<QueuedMessage> | null) => setState({ chatQueue: updateQueued(getState().chatQueue, q.conversationId, q.id, change) });
  const STOPPED = 'You stopped the request before it.';
  /** Queue what the composer holds, with its mode, target, reach, images and text files as they are now. */
  const queueDraft = () => {
    // `/clear` is a command, from the Queue button as from Enter (#1356).
    if (isClearCommand(draft)) return void clearCommand();
    if (!conversation || !runHere || !activeRunId || sending || !draft.trim()) return;
    if (queued) return void toast('A follow-up is already queued. Edit or cancel it to queue another.', 'info');
    if (dropping) return void toast('The dropped files are still being added. Queue your message once they show under it.', 'info');
    if (attachingCopy) return void toast(ATTACHING_COPY, 'info');
    // Checked now as a send would be, so what is queued can be sent as it is.
    const about = askMode ? undefined : scope.component;
    const code = about ? codeDesign(st, about.id) : null;
    if (code && !getState().settings?.developerMode) return void toast(codeModeOff(code.name), 'info');
    // The items it names with `@` go with it as a sent message's do (#1999), within the same limit.
    const named = messageMentions(draft);
    if (named.length > MAX_MENTIONS) return void toast(`A message can name up to ${MAX_MENTIONS} pages, sections, components, entries or assets with @. Remove some and queue it again.`, 'info');
    const ctx = chatContextFor(st, scope, { enabled: ctxOn, viewport, assetIds: images, textFiles, mentions: named, copiedComponent: attachedCopy, ask: askMode, wide });
    const s = getState();
    // Questions the request asked before this was written were already seen: only a later one holds it.
    const asked = working ? turnQuestions(working).length : 0;
    // Queued behind a request already being stopped, it is the author's to send once they see how it ended.
    const stopping = s.runStatus === 'stopping' && s.activeRunId === activeRunId;
    const item: QueuedMessage = { id: newId('queued'), workspaceKey: snap.workspaceKey, conversationId: conversation.id, afterRunId: activeRunId, asked, text: draft, context: ctx, recipient: destination, ...(stopping ? { held: STOPPED } : {}) };
    // The message, its images and its files leave the box together, as a sent one does.
    const after = afterSendMessage(s.chatDrafts, s.chatImages, conversation.id, draft, ctx.assetIds ?? []);
    const files = afterSendTextFiles(s.chatTextFiles, conversation.id, (ctx.textFiles ?? []).map((f) => f.id));
    setState({ chatQueue: withQueued(s.chatQueue, conversation.id, item), chatDrafts: after.drafts, chatImages: after.images, chatTextFiles: files, chatCopiedComponent: afterSendCopy(s.chatCopiedComponent, conversation.id, ctx.copiedComponent) });
    if (taRef.current) taRef.current.style.height = '';
    setAnnounce(stopping ? 'Queued. It waits for you, as the request before it is stopping.' : 'Queued. It is sent if the current request finishes without a problem.');
  };
  /**
   * Stop a request. A follow-up queued behind it is held from the press: the request may finish cleanly before main
   * hears it, and the author has said they want to see how it ended first.
   */
  const stopRun = (runId: string) => {
    const held = holdQueuedAfter(getState().chatQueue, runId, STOPPED);
    if (held !== getState().chatQueue) setState({ chatQueue: held });
    void api.ai.stop(runId);
  };
  /** Hold the queued message for the author, saying why. */
  const holdQueued = (q: QueuedMessage, reason: string) => {
    changeQueued(q, { held: reason });
    setAnnounce(`Your queued message is waiting for you. ${reason}`);
  };
  /**
   * Send the queued message as it was queued, its target checked against the project as the request before it left
   * it. Refused, it stays here, held. `auto`: sent by itself, leaving focus where the author has it.
   */
  const sendQueued = (q: QueuedMessage, auto: boolean) => {
    const now = queuedFor(getState().chatQueue, q.conversationId);
    if (!now || now.id !== q.id || now.sending || now.editing) return;
    const state = getState().snapshot?.state;
    const checked = state ? queuedContext(q, state, viewport) : { error: 'The project is not open.' };
    if ('error' in checked) {
      if (!auto) toast(checked.error, 'info');
      return holdQueued(q, checked.error);
    }
    // Claimed before anything is awaited, so nothing that renders meanwhile sends it again.
    changeQueued(q, { sending: true });
    const failed = (reason: string) => () => {
      changeQueued(q, { sending: false, held: reason });
      if (auto) setAnnounce(`Your queued message could not be sent. ${reason}`);
    };
    const refused = q.held ?? 'It could not be sent. Send it again, or edit it.';
    void send(q.text, checked.ctx, { keepFocus: auto }).then((sent) => {
      if (!sent) return failed(refused)();
      changeQueued(q, null);
      setAnnounce('Your queued message was sent.');
    }, failed(refused));
  };
  /** Put the queued message back in the box with its own target, mode and attachments; it leaves the queue once it is there. */
  const editQueued = async (q: QueuedMessage) => {
    // Nothing sends or cancels it while it goes back; a hold that arrives meanwhile stays with it.
    changeQueued(q, { editing: true });
    const back = await putBackRequest(q.conversationId, { text: q.text, context: q.context }, 'Your queued message goes back into the message box, so you can change it and send it again.').catch(() => false);
    changeQueued(q, back ? null : { editing: false });
  };
  const cancelQueued = (q: QueuedMessage) => {
    changeQueued(q, null);
    setAnnounce('Queued message canceled.');
    focusComposer();
  };
  // A queued message is sent only into the conversation it was written in while the author is there: leaving it holds
  // the message, so coming back never sends it unseen.
  const queueThread = useRef(conversation?.id);
  useEffect(() => {
    const left = queueThread.current;
    queueThread.current = conversation?.id;
    if (!left || left === conversation?.id) return;
    const q = queuedFor(getState().chatQueue, left);
    if (q && !q.held && !q.sending) setState({ chatQueue: updateQueued(getState().chatQueue, left, q.id, { held: 'You left this conversation before it was sent.' }) });
  }, [conversation?.id]);
  // The turn of the request it waits for, as this conversation shows it: its questions and its result decide.
  const queuedTurn = queued ? msgs.find((m) => m.role === 'assistant' && m.runId === queued.afterRunId) : undefined;
  // The project is released only once main has finished with the request, after its result arrives.
  const aiBusy = !!snap.aiBusy;
  /** Nothing runs, is being sent or saved, or is still being added: a queued message can go now. */
  const queueIdle = !running && !sending && !aiBusy && !switching && !dropping;
  useEffect(() => {
    if (!queued) return;
    const step = queuedStep(queued, queuedTurn, queueIdle);
    if (step.kind === 'hold') return holdQueued(queued, step.reason);
    if (step.kind !== 'send') return;
    // It goes on its own only where it was meant to go when it was queued, and to a model known to have this
    // conversation's messages, as a handed request does.
    if (!destination) return holdQueued(queued, 'The AI is not set up. Connect a provider, then send it.');
    if (!sameDestination(queued, destination) || !!switchNotice(msgs, next) || (msgs.length > 0 && next?.id == null)) return holdQueued(queued, 'Your next message goes to another model now. Check the model under the box, then send it.');
    sendQueued(queued, true);
    // `send` reads the state it needs when it runs; `next` is compared by what it names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, queuedTurn, queueIdle, destination, msgs]);
  /** A queued follow-up waits to go by itself: nothing else is sent before it. */
  const queuePending = !!queued && !queued.held;

  // A request handed over from elsewhere in the editor (Create component's Build with AI) is sent as it was asked, with
  // its own page and task, when the chat can send it straight away. When it cannot (the AI is not set up, the switch
  // note says earlier messages would go to another model, or the send is refused), it waits by the composer until
  // the author sends or discards it: never sent behind a note they have not seen, and never lost.
  const handed = useStore((s) => s.chatRequest);
  const sendHanded = (req: NonNullable<typeof handed>) => {
    // Only the request still waiting: one discarded since this render is never sent.
    if (getState().chatRequest?.id !== req.id) return;
    // Held from the moment it starts, so whatever renders meanwhile never sends it twice.
    setState({ chatRequest: { ...req, held: true } });
    void send(req.text, req.context).then(
      (sent) => {
        if (sent && getState().chatRequest?.id === req.id) setState({ chatRequest: null });
      },
      () => undefined
    );
  };
  useEffect(() => {
    if (!handed) return;
    if (handed.workspaceKey !== snap.workspaceKey) return void setState({ chatRequest: null });
    // A follow-up queued behind the request that ran goes first, once that request's result says whether it may.
    if (handed.held || !conversation || running || sending || queuePending) return;
    // Earlier messages go with it, so it goes on its own only to a model known to have them: a server's model not known
    // yet could be another one than they went to.
    if (!configured || notice || (msgs.length > 0 && next?.id == null)) return void setState({ chatRequest: { ...handed, held: true } });
    sendHanded(handed);
    // `send` reads the state it needs when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handed, conversation, running, sending, queuePending, configured, notice, msgs.length, next?.id, snap.workspaceKey]);

  /** Whether Continue carries a turn on across the whole site: its request was allowed it, or was during the turn and
   *  this conversation still allows it, as `continueRequest` decides. */
  const continuesSite = (turn: ChatMessage, user?: ChatMessage) =>
    reachesSite(user) || (!turn.guest && turnQuestions(turn).some((q) => grantsWider(q, q?.answered)) && !!conversation && Object.hasOwn(siteGrants, conversation.id));
  /** Carry on with an unfinished request, with that request's own page and selection, leaving the draft alone. */
  const continueRequest = (user: ChatMessage | undefined, turn?: ChatMessage) => {
    // A page or selection request that was allowed the whole site part way through goes on from it, while its
    // conversation still allows it (#1412, #2787); one kept as it was goes on as it was. Widened before it is checked,
    // so an element the allowed work took away never stops it.
    const widenedTurn = !!turn && !turn.guest && turnQuestions(turn).some((q) => grantsWider(q, q?.answered));
    const allowed = widenedTurn && !!conversation && Object.hasOwn(getState().chatSiteGrants, conversation.id);
    const c = continueContext(user?.context ? { ...user, context: withGrant(user.context, allowed) } : user, st, viewport);
    if ('error' in c) {
      // The user picks the target in the editor and sends "Continue" from the composer, never over a draft.
      toast(c.error, 'info');
      const s = getState();
      // "Continue" carries on with an edit, so the composer goes back to Edit for it.
      if (conversation && !draftFor(s.chatDrafts, conversation.id).trim()) {
        setState({ chatDrafts: withDraft(s.chatDrafts, conversation.id, 'Continue'), chatMode: 'edit' });
        saveLocal({ chatMode: 'edit' });
      }
      focusComposer();
      return;
    }
    void send('Continue', c.ctx);
  };

  /** Send a request that failed on the AI setup again, as it was: same words, page, selection and images. */
  const retryRequest = (user: ChatMessage | undefined) => {
    const c = continueContext(user, st, viewport, 'send your request again');
    if ('error' in c) return toast(c.error, 'info');
    void send(user!.text, c.ctx);
  };

  // Switching conversations shows that conversation's own draft; a failed switch stays where it was. A reply that
  // arrives after the project changed is not this project's.
  const opening = snap.workspaceKey;
  const stillOpen = () => getState().snapshot?.workspaceKey === opening;
  // Only the latest switch shows, and a thread whose request is still going is shown as main has it (openThread).
  const show = (pending: Promise<NonNullable<typeof conversation>>, unsent?: (c: NonNullable<typeof conversation>) => Pick<ReturnType<typeof getState>, 'chatDrafts' | 'chatImages' | 'chatTextFiles' | 'chatModels'>) =>
    void openThread(pending, opening, unsent).then(
      (shown) => shown && focusComposer(),
      (e: Error) => stillOpen() && toast(e.message || 'Could not open that conversation.', 'error')
    );
  /** Back to the thread the request runs in, taken now, before the request can end: its question waits there. */
  const toRunThread = (id = runThreadId) => void openRunThread(id).then((shown) => shown && focusComposer());

  // Earlier conversations, managed: found, named and deleted one at a time (issue 235), in the opening of the project
  // the list was read from. Another project opening closes it.
  const [managing, setManaging] = useState<{ opening: string; list: ConversationSummary[] } | null>(null);
  useEffect(() => {
    if (managing && managing.opening !== snap.workspaceKey) setManaging(null);
  }, [managing, snap.workspaceKey]);
  // The history menu labels the running conversation as it was when opened, so it closes when that changes.
  const historyRun = useRef<string | null>(null);
  const runKey = `${anyRunStatus ?? ''}:${runThreadId ?? ''}`;
  useEffect(() => {
    if (historyRun.current !== null && historyRun.current !== runKey) {
      historyRun.current = null;
      menu.close();
    }
  }, [runKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const openHistory = async (el: HTMLElement) => {
    const listed = await api.ai.conversations().catch((e: Error) => {
      if (stillOpen()) toast(e.message || 'Could not list the earlier conversations.', 'error');
      return null;
    });
    if (!listed || !stillOpen()) return;
    const { list } = listed;
    // A new conversation left before anything was sent is not saved, so its draft is offered here instead.
    const unsent = unsentDrafts(getState().chatDrafts, list.map((c) => c.id), getState().conversation?.id, getState().chatImages, getState().chatTextFiles, getState().chatCopiedComponent);
    if (!list.length && !unsent.length) return toast('No earlier conversations yet.', 'info');
    const now = new Date();
    historyRun.current = `${getState().runStatus ?? ''}:${getState().runConversationId ?? ''}`;
    menu.openAt(
      el,
      [
        ...(unsent.length
          ? [
              { heading: 'Not sent yet' },
              ...unsent.map((d) => ({ label: plainMentions(d.text).trim().split('\n')[0].slice(0, 60) || `Message with ${d.images === 1 ? '1 attachment' : `${d.images} attachments`}`, hint: d.images ? `Draft · ${d.images === 1 ? '1 attachment' : `${d.images} attachments`}` : 'Draft', onSelect: () => show(api.ai.newConversation(), (c) => (moveWidened(d.id, c.id), { chatDrafts: moveDraft(getState().chatDrafts, d.id, c.id), chatImages: moveImages(getState().chatImages, d.id, c.id), chatTextFiles: moveTextFiles(getState().chatTextFiles, d.id, c.id), chatCopiedComponent: moveAttachedCopy(getState().chatCopiedComponent, d.id, c.id), chatModels: carryPick(getState().chatModels, d.id, c.id) })) }))
            ]
          : []),
        // Listed by their latest activity, so a conversation continued today is near the top.
        ...(list.length ? [{ heading: 'Recent conversations' }, ...list.map((c) => ({ label: c.title, hint: [runLabel(c.id, { status: getState().runStatus, conversationId: getState().runConversationId }), activityHint(c.updatedAt, now)].filter(Boolean).join(' · '), checked: c.id === conversation?.id, onSelect: () => show(api.ai.openConversation(c.id)) }))] : []),
        { separator: true },
        ...(list.length ? [{ label: 'Find, rename or delete…', icon: <Search />, onSelect: () => stillOpen() && setManaging({ opening, list }) }] : []),
        // Unsent drafts belong to the conversations being removed, so they go with them.
        // A request saves its own thread when it ends, which would bring a cleared conversation back.
        { label: 'Clear history…', icon: <Trash2 />, danger: true, disabled: !!getState().runStatus, ...(getState().runStatus ? { description: 'Available when the AI finishes.' } : {}), onSelect: () => void confirmDialog({ title: 'Clear AI conversation history?', body: 'Every AI conversation in this project is deleted, including this one and any message you haven’t sent yet.', details: [{ kind: 'keep', text: 'Changes the AI made to your site stay, and you can still undo them.' }, { kind: 'final', text: 'Deleted conversations can’t be brought back.' }], confirmLabel: 'Clear history', tone: 'danger', icon: 'delete' }).then((ok) => ok === true && stillOpen() && !getState().runStatus && clearHistory()) }
      ],
      'Conversations'
    );
  };

  // The Command Menu's New AI conversation and Find, rename or delete (#2057), once the chat shows in this project.
  const chatCommand = useStore((s) => s.chatCommand);
  useEffect(() => {
    if (!chatCommand) return;
    if (chatCommand.workspaceKey !== snap.workspaceKey) return void setState({ chatCommand: null });
    // Asked from the menu a moment ago: one that waited longer (the chat put away meanwhile) is let go.
    if (Date.now() - chatCommand.at > CHAT_FOCUS_WAIT_MS) return void setState({ chatCommand: null });
    if (!aiOpen || !conversation) return;
    setState({ chatCommand: null });
    if (clearingHistory || sending) return void toast('Try again when the AI finishes.', 'info');
    if (chatCommand.kind === 'new') {
      // As the New conversation button does: a draft stays with the conversation it was written in.
      if (!configured) return toast('Set up an AI provider to start a conversation.', 'info');
      if (msgs.length === 0) return void focusComposer();
      return show(api.ai.newConversation());
    }
    void api.ai.conversations().then(
      ({ list }) => {
        if (!stillOpen()) return;
        if (!list.length) return toast('No earlier conversations yet.', 'info');
        setManaging({ opening, list });
      },
      (e: Error) => stillOpen() && toast(e.message || 'Could not list the earlier conversations.', 'error')
    );
  }); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Every conversation goes, with the unsent drafts that belong to them; nothing is opened meanwhile, and what it leaves
   * open is shown over any switch still under way.
   */
  const clearHistory = () => {
    setClearingHistory(true);
    void api.ai
      .clearHistory(opening)
      .then(
        (c) => {
          if (!stillOpen()) return;
          retargetDrops(null, null);
          // A queued follow-up goes with the messages it followed (#1998).
          replaceThread(c, { chatDrafts: {}, chatImages: {}, chatTextFiles: {}, chatCopiedComponent: {}, chatQueue: {} });
          focusComposer();
        },
        (e: Error) => stillOpen() && toast(e.message || 'Could not clear the history.', 'error')
      )
      .finally(() => setClearingHistory(false));
  };

  /** A new conversation that takes the unsent message (and its images) along, so nothing earlier goes with it. */
  const startFresh = () => {
    // A second activation before the first opens would find the message already moved, and open another empty one.
    if (!conversation || freshing.current) return;
    freshing.current = true;
    const from = conversation.id;
    // The model the warning named goes along with the message, unless it is the one a new chat starts with anyway.
    const ai = getState().settings?.ai;
    const carried: ChatModel | null = chatModel && !sameChatModel(chatModel, defaultModel) ? { ...chatModel, ...(chatModel.provider === 'local' && ai ? { localServer: localServerKey(ai.local.baseURL) } : {}) } : null;
    const opened = api.ai.newConversation().finally(() => (freshing.current = false));
    show(opened, (c) => (moveWidened(from, c.id), { chatDrafts: moveDraft(getState().chatDrafts, from, c.id), chatImages: moveImages(getState().chatImages, from, c.id), chatTextFiles: moveTextFiles(getState().chatTextFiles, from, c.id), chatCopiedComponent: moveAttachedCopy(getState().chatCopiedComponent, from, c.id), chatModels: carryPick(getState().chatModels, from, c.id, carried) }));
  };

  /**
   * `/clear` typed in the composer (#1356): once confirmed, the same new conversation as the New conversation button,
   * with the earlier one kept under Earlier conversations. When the button would not start one, or a request is still
   * running, the chat says why and the text stays in the box.
   */
  const composerNow = useRef({ configured, clearingHistory, sending });
  /** A `/clear` being confirmed or opening its conversation: a second one meanwhile asks nothing more. */
  const clearing = useRef(false);
  const clearCommand = async () => {
    const refusal = () => {
      const s = getState();
      const shown = s.conversation;
      return clearRefusal({ ...composerNow.current, loaded: !!shown, running: !!s.runStatus, waiting: !!waitingQuestion(shown, s.activeRunId, s.runStatus), messages: shown?.messages.length ?? 0 });
    };
    if (clearing.current) return;
    const why = refusal();
    if (why) return toast(why, 'info');
    const from = getState().conversation!.id;
    clearing.current = true;
    try {
      const ok = await confirmDialog({
        title: 'Start a new conversation?',
        body: 'The chat is cleared so the AI starts fresh, without this conversation’s messages.',
        details: [
          { kind: 'keep', text: 'This conversation stays under Earlier conversations.' },
          { kind: 'keep', text: 'Changes the AI made to your site stay, and you can still undo them.' }
        ],
        confirmLabel: 'Clear chat'
      });
      // Cancelled, or the project or the conversation changed while the question was open.
      if (ok !== true || !stillOpen() || getState().conversation?.id !== from) return;
      // A request started, or history began to clear, while it was open.
      const late = refusal();
      if (late) return toast(late, 'info');
      // Once the new conversation shows, the command is not left behind as the earlier one's unsent message; its
      // images stay with it. A failed open leaves the box as it was.
      await openThread(api.ai.newConversation(), opening, () => {
        const drafts = getState().chatDrafts;
        return { chatDrafts: isClearCommand(draftFor(drafts, from)) ? withDraft(drafts, from, '') : drafts };
      }).then(
        (shown) => shown && focusComposer(),
        (e: Error) => stillOpen() && toast(e.message || 'Could not start a new conversation.', 'error')
      );
    } finally {
      clearing.current = false;
    }
  };


  // What leaves this computer with a message. A server that is not this computer already says where content goes,
  // in its own warning above the box, so the note does not say it twice.
  // A thread usually stays with one model and one target, so each is said where it starts or changes, not on every
  // turn: the model under the first turn it handled and any turn that went elsewhere (every turn keeps it in its
  // details), and a request's target on the first request that names it.
  const modelShown = modelLines(msgs, next);
  useLayoutEffect(() => {
    turnActions.current = { undoTurn, reviewTurn, continueRequest, retryRequest, msgs };
    composerNow.current = { configured, clearingHistory, sending };
  });
  const previousRequest: (ChatMessage | undefined)[] = [];
  let lastRequest: ChatMessage | undefined;
  msgs.forEach((m, i) => {
    if (m.role !== 'user') return;
    previousRequest[i] = lastRequest;
    lastRequest = m;
  });

  // A starter about another page, a new page or the whole site needs more than the page or element in the chip, so
  // picking it widens the chip to Whole site; in a component, or a question, nothing widens.
  const starterWidens = (kind: string) => !askMode && !component && kind !== 'page' && kind !== 'selection' && kind !== 'workspace';
  // Where the next message goes, as Settings say now: the provider statuses that carry the warning can lag behind.
  const remoteHost = provider?.id === 'local' ? remoteServerHost(next?.localServer) : null;
  // Where the page goes leads, in one line under the starters; what is sent of files and images is a click away.
  const privacyLead =
    provider?.id === 'local' && configured
      ? provider.warning
        ? ''
        : remoteHost
          ? `Page text and structure go to the server at ${remoteHost}, which is not this computer.`
          : 'Page text and structure go to your local model, on this computer.'
      : `Page text and structure go to ${configured && provider ? provider.label : 'the provider you choose'}.`;

  const runStrip = runHere ? (
    // Two rows: what the AI is doing now has the whole first row, and what it may change sits under it with Stop at
    // its end, beside the composer. Once stopping, Stop's room is kept, empty, so nothing rewraps and the box holds
    // its height. While its question waits in the card below, the strip steps back to plain status lines over the
    // card: the pause and Stop on one row, what it may change and the model it went to on the next, so the card's
    // question is the first thing read and only the card is a box.
    <div className={`run-strip${waiting ? ' waiting' : ''}${stripAsking ? ' asking' : ''}${runStatus === 'stopping' ? ' stopping' : ''}${runModelShown ? ' with-model' : ''}`} data-run-id={activeRunId ?? undefined}>
      {/* The one live indicator: it turns while the AI works and stops when it waits on you. Stopping starts it
          afresh, so its few last turns are counted from the press. */}
      <span className="run-icon" aria-hidden="true">
        {waiting ? <CircleHelp /> : <Spinner key={runStatus === 'stopping' ? 'stopping' : 'working'} decorative />}
      </span>
      <span className="run-phase">{stripAsking ? 'Paused' : phase}</span>
      {stripAsking ? (
        <span className="run-meta">
          {stripTarget}
          {stripModel}
        </span>
      ) : (
        <>
          {stripTarget}
          {stripModel}
        </>
      )}
      {/* Stopping an edit puts the site back as it was before the request, so the button says so. Once it is
          stopping there is nothing left to press. Quiet, as on the canvas: the run's words lead, and a question
          waiting below holds the one filled answer. */}
      {runStatus === 'stopping' ? (
        <span className="run-actions held" aria-hidden="true">
          <span className="btn btn-sm btn-ghost run-stop">
            <Square fill="currentColor" /> {runMode === 'ask' ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
          </span>
        </span>
      ) : (
        <span className="run-actions">
          <Tooltip state={runMode === 'ask' ? 'Stops this question' : capturing ? 'Stops capturing the client review edition; the changes are kept' : 'Stops this request and undoes its changes'}>
            <button
              className="btn btn-sm btn-ghost run-stop"
              onClick={() => {
                // This request only: one that ended meanwhile is not followed by another being stopped.
                if (activeRunId) stopRun(activeRunId);
                focusComposer();
              }}
            >
              <Square fill="currentColor" aria-hidden="true" /> {runMode === 'ask' ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
            </button>
          </Tooltip>
        </span>
      )}
    </div>
  ) : null;
  return (
    // Marked while a question waits (its card below), so the stylesheet need not ask with `:has()` at every change.
    <div className={`chat${asking ? ' asking' : ''}`}>
      {/* Shown with or without a provider, so earlier conversations stay reachable after one is removed. */}
      {conversation && (
        <div className="chat-head">
          <Tooltip label={title}>
            <span className="chat-title">{title}</span>
          </Tooltip>
          {/* Switching waits for the project's own conversation to load, for a message being sent, and for Clear
              history. A request goes on in its own thread meanwhile. */}
          <Tooltip label="Earlier conversations">
            <button className="icon-btn sm" aria-label="Earlier conversations" {...menu.triggerProps()} onClick={(e) => void openHistory(e.currentTarget)} disabled={clearingHistory || sending || !conversation}>
              <History />
            </button>
          </Tooltip>
          <Tooltip label="New conversation">
            <button className="icon-btn sm" aria-label="New conversation" disabled={clearingHistory || sending || !conversation || msgs.length === 0 || !configured} onClick={() => show(api.ai.newConversation())}>
              <Plus />
            </button>
          </Tooltip>
        </div>
      )}
      {managing && managing.opening === snap.workspaceKey && (
        <ConversationsModal
          list={managing.list}
          opening={managing.opening}
          onClose={() => setManaging(null)}
          onOpened={(c) => {
            setManaging(null);
            show(Promise.resolve(c));
          }}
        />
      )}
      <div className="chat-body">
      <div
        className="chat-log"
        ref={logRef}
        role="log"
        aria-label="AI conversation"
        // The thread, message and run each piece belongs to, for a test to tell them apart (tests/driver/assistant.ts).
        data-conversation-id={conversation?.id}
        // With turns in it, a Tab stop, so the conversation scrolls from the keyboard (arrows, Page Up and Down); empty,
        // it holds nothing to read.
        tabIndex={msgs.length ? 0 : -1}
        // Scrolling by hand during a jump ends it, so the way back can show again.
        onWheel={() => (jumping.current = false)}
        onPointerDown={() => (jumping.current = false)}
        // Busy while the AI works, so its updates are read once they settle rather than piece by piece. A pause for a
        // question is not busy: the author is the one to act, and the question and its answer box sit outside the log.
        aria-busy={chatBusy(runHere, waiting)}
        onScroll={(e) => {
          const el = e.currentTarget;
          const below = el.scrollHeight - el.scrollTop - el.clientHeight;
          // One line decides both: at the end, new output follows; scrolled back past it, the reader stays put and
          // Jump to latest appears.
          nearBottom.current = below < FOLLOW_PX;
          // A smooth jump passes through positions above the end; the button stays gone until it lands.
          if (jumping.current && below < FOLLOW_PX) jumping.current = false;
          if (!jumping.current) setAway(below >= FOLLOW_PX);
        }}
      >
        {msgs.length === 0 && (
          // Quiet on purpose: it sits beside the user's own site. It starts at the top of the log, where the first
          // request will land, so nothing jumps when one is sent.
          // Once the composer is there, what leaves the computer sits at the foot, just above the box it is about, in
          // every state: ready, typing (the starters step aside), Ask, and a draft written before a provider is connected.
          // Without one, it follows the way to connect.
          <div className={`chat-empty${configured || draftFirst ? ' composing' : ''}`}>
            {/* A local model that failed its check leads with the problem, not with what the panel could do. */}
            {!notReady && (
            <div className="chat-empty-head">
              <h3>
                {!configured ? (anyConnected && !draftFirst ? 'Choose another model' : 'Connect an AI provider') : askMode ? 'Ask how your site works' : 'Describe a change to your site'}
              </h3>
              <p>{!configured ? (anyConnected && !draftFirst ? `${provider?.label ?? 'The provider picked for this conversation'} isn’t set up. Another provider is.` : 'Then describe a change, or ask how your site works.') : askMode ? 'The AI answers without changing anything.' : 'You can undo anything the AI changes, like your own edits.'}</p>
            </div>
            )}
            {!configured ? (
              <div className="chat-connect-start">
                {/* Another provider may be set up already: switching to it is the way on, and leads; Settings follows. */}
                {!draftFirst && anyConnected ? (
                  <>
                    {connectedModelButton(true)}
                    <button className="btn" onClick={openSettings}>
                      <KeyRound /> Connect a provider
                    </button>
                  </>
                ) : (
                  <button className="btn btn-primary" onClick={openSettings}>
                    <KeyRound /> Connect a provider
                  </button>
                )}
                {/* Nothing connected yet: someone who means to work without AI can say so here. */}
                {!anyConnected && (
                  <p className="chat-off-choice">
                    Working without AI?{' '}
                    <button type="button" className="link-btn" onClick={turnAiOff}>
                      Turn off AI features
                    </button>
                  </p>
                )}
              </div>
            ) : notReady ? (
              <div className="chat-not-ready" role="status">
                <div className="scope-note danger">
                  <CircleAlert />
                  <span>
                    <strong>{notReady.stage === 'chat' ? `Your ${remoteHost ? 'remote' : 'local'} model did not answer.` : `Can't use your ${remoteHost ? 'remote' : 'local'} model server.`}</strong> {notReady.message}
                  </span>
                </div>
                <button className="btn btn-primary" onClick={openSettings}>
                  <Settings2 /> Open AI settings
                </button>
              </div>
            ) : (
              // Starters prefill an empty composer; once you have written something they step aside rather than replace it.
              conversation &&
              suggestions.length > 0 && (
                <div className="suggestions" role="group" aria-labelledby="chat-starters-label">
                  {/* Says what a starter does, since many chats send one at a click: here it only fills the box. */}
                  <p className="suggestions-label" id="chat-starters-label">
                    Choose one to fill the message box
                  </p>
                  {suggestions.slice(0, 3).map((s, i) => {
                    // A starter that will widen the chip says so on its card, before it is pressed.
                    const widensNow = starterWidens(s.kind) && chosen !== 'site';
                    return (
                    <button
                      key={s.text}
                      className="suggestion"
                      data-kind={s.kind}
                      aria-describedby={widensNow ? `chat-starter-${i}-scope` : undefined}
                      onClick={() => {
                        // A starter about another page, a new page or the whole site needs more than this page, so it
                        // widens the chip to Whole site, where the change shows before anything is sent.
                        if (widensNow) {
                          starterWidened.current.set(conversation.id, ctxChosen.scope);
                          widenedHere.current = conversation.id;
                          widen();
                          setAnnounce(WIDENED_SAY);
                        }
                        setChatDraft(conversation.id, s.text);
                        requestAnimationFrame(() => {
                          sizeToFit(taRef.current);
                          taRef.current?.focus();
                        });
                      }}
                    >
                      {/* What the starter works on, in the scope chip's own glyph: the page, the element, or the whole site
                          for one that widens the chip. */}
                      {starterWidens(s.kind) ? <Globe aria-hidden="true" /> : s.kind === 'selection' ? <MousePointerClick aria-hidden="true" /> : s.kind === 'page' ? <FileText aria-hidden="true" /> : (scopeNow?.icon ?? <FileText aria-hidden="true" />)}
                      <span className="suggestion-body">
                        <span className="suggestion-text">{s.text}</span>
                        {/* Its description, not part of its name: the button is named by what it fills in. */}
                        {widensNow && (
                          <span className="suggestion-scope" id={`chat-starter-${i}-scope`} aria-hidden="true">
                            Switches to Whole site
                          </span>
                        )}
                      </span>
                    </button>
                    );
                  })}
                </div>
              )
            )}
            {/* What leaves the computer, before the first message: where the page goes on its own line, then what is
                sent of files and images behind the house fold, one fact a line. Each line leads with its glyph in one
                column, so the fold reads as a control of its own, never as a heading for the line above it. */}
            <div className="chat-privacy">
              {privacyLead && (
                <p className="chat-privacy-lead" id={`${headroomId}-privacy`}>
                  <Info aria-hidden="true" />
                  <span>{privacyLead}</span>
                </p>
              )}
              <button
                className="disclosure-trigger chat-privacy-toggle"
                aria-expanded={privacyOpen}
                aria-controls={privacyId}
                onClick={() => {
                  setPrivacyOpen(!privacyOpen);
                  // Opened at the foot of a short log, the facts may land under its edge: they are brought into view.
                  if (!privacyOpen) requestAnimationFrame(() => document.getElementById(privacyId)?.scrollIntoView({ block: 'nearest' }));
                }}
              >
                <DisclosureMark />
                What happens to files and images
              </button>
              <ul id={privacyId} className="chat-privacy-more" hidden={!privacyOpen}>
                {AI_ATTACHMENT_FACTS.map((f) => (
                  <li key={f.what}>
                    <strong>{f.what}</strong> {f.sent}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {msgs.map((m, i) =>
          m.role === 'user' ? (
            <UserMessage key={m.id} m={m} previous={previousRequest[i]} />
          ) : (
            <AssistantMessage
              key={m.id}
              m={m}
              modelChanged={modelShown.has(m.id)}
              live={m.runId === activeRunId && runHere}
              awaiting={waiting}
              undoable={m.id === undoableId}
              reviewEntry={reviewEntryId(m, history, m.id === undoableId)}
              latest={i === msgs.length - 1}
              // Edit and try again puts a request back in the box, which waits until the current run is over.
              canCompose={configured && !pending && !sending}
              asking={asking}
              onUndo={onUndoTurn}
              onReview={onReviewTurn}
              continueNote={configured && notice ? noticeId : undefined}
              onContinue={m.id === resumable && !sending && configured ? onContinueTurn : undefined}
              // Continue sends the request it carries on with that request's own reach: said on the button when it is
              // the whole site and the composer, beside it, now says less.
              continueLabel={m.id === resumable && scopeValue !== 'site' && scopeValue !== 'wide' && continuesSite(m, previousUser(msgs, i)) ? 'Continue whole-site edit' : undefined}
              onRetry={m.id === retryable && !sending && configured ? onRetryTurn : undefined}
            />
          )
        )}
      </div>
      {/* Its own row under the log rather than over it, so it never covers the turn being read. */}
      {away && msgs.length > 0 && (
        <div className="chat-jump-row">
          <button className="chat-jump" onClick={jumpToLatest}>
            <ArrowDown aria-hidden="true" /> Jump to latest
          </button>
        </div>
      )}
      </div>
      {running && !runHere && (
        // Another thread's request goes on in the background: its question is answered there, so Answer goes back to
        // it, and Stop stops that request by its ID and goes back to it too, where its outcome shows (#1125). It is laid
        // out as this thread's strip is: what it is doing on the first row, its actions under it at the row's end.
        <div className={`run-strip elsewhere${anyRunStatus === 'awaiting-input' ? ' waiting' : ''}${anyRunStatus === 'stopping' ? ' stopping' : ''}`} data-elsewhere-run-id={anyRunId ?? undefined}>
          <span className="run-icon" aria-hidden="true">
            {anyRunStatus === 'awaiting-input' ? <CircleHelp /> : <Spinner key={anyRunStatus === 'stopping' ? 'stopping' : 'working'} decorative />}
          </span>
          <span className="run-phase" role="status">
            {anyRunStatus === 'awaiting-input' ? (reviewing ? 'The AI is waiting on the review that is open' : 'The AI needs your answer in another conversation') : anyRunStatus === 'stopping' ? 'Stopping in another conversation' : 'Working in another conversation'}
          </span>
          <span className="run-actions">
            {/* Not while the form-routing review is open over the chat: that question is answered there (#1322). */}
            {runThreadId && !(anyRunStatus === 'awaiting-input' && reviewing) && (
              // The one filled action is the answer it waits for; going there otherwise is quiet, like Stop.
              <button className={`btn btn-sm ${anyRunStatus === 'awaiting-input' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => toRunThread()}>
                {anyRunStatus === 'awaiting-input' ? 'Answer' : 'Go to conversation'}
              </button>
            )}
            {anyRunStatus !== 'stopping' && (
              <Tooltip state={anyRunMode === 'ask' ? 'Stops that question' : capturing ? 'Stops capturing the client review edition; the changes are kept' : 'Stops that request and undoes its changes'}>
                <button
                  className="btn btn-sm btn-ghost run-stop"
                  onClick={() => {
                    // That request only, and its thread as it is now: the request may end before the thread opens.
                    const id = runThreadId;
                    if (anyRunId) stopRun(anyRunId);
                    toRunThread(id);
                  }}
                >
                  <Square fill="currentColor" aria-hidden="true" /> {anyRunMode === 'ask' ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
                </button>
              </Tooltip>
            )}
          </span>
        </div>
      )}
      {/* Above the notes while the AI works; right over its question while one waits, so nothing comes between them. */}
      {!stripAsking && runStrip}
      {configured && provider?.warning && (
        <div className="scope-note danger" role="status">
          <TriangleAlert />
          <span>{provider.warning}</span>
        </div>
      )}
      {handed && (
        <div className="scope-note held-request" role="status">
          <Component />
          <span>
            <span>
              {handed.held ? 'Waiting to send' : 'About to send'}: {handed.text}
            </span>{' '}
            {handed.held && (
              <Tooltip state={running ? 'Available when the current request finishes' : undefined}>
                <button className="link" disabled={running || sending || !conversation} onClick={() => sendHanded(handed)}>
                  Send
                </button>
              </Tooltip>
            )}{' '}
            <button className="link" disabled={sending} onClick={() => setState({ chatRequest: null })}>
              Discard
            </button>
          </span>
        </div>
      )}
      {queued && (
        // Its changes are said once each through the chat's announcer, not by reading the whole card again.
        <div className={`scope-note queued-message${queued.held ? ' held' : ''}`} data-queued-id={queued.id}>
          <Clock />
          <span>
            <span className="queued-head">
              <strong>{queued.sending ? 'Sending' : queued.held ? 'Waiting for you' : 'Queued'}</strong>
              {!queued.sending && !queued.held && ' · sent if this request finishes without a problem'}
              {queued.held && !queued.sending && <span className="queued-why"> · {queued.held}</span>}
            </span>
            <span className="queued-text">{queued.text.trim()}</span>
            <span className="queued-target">{queuedTarget(queued.context)}</span>
            <span className="queued-actions">
              {queued.held && (
                <Tooltip state={running || aiBusy ? 'Available when the current request finishes' : !queueIdle ? 'Available in a moment' : undefined}>
                  <button className="link" disabled={!queueIdle || !configured || !!queued.sending || !!queued.editing} onClick={() => sendQueued(queued, false)}>
                    Send now
                  </button>
                </Tooltip>
              )}
              <Tooltip state={asking ? 'Answer the question first' : undefined}>
                <button className="link" disabled={!!queued.sending || !!queued.editing || !!asking} onClick={() => void editQueued(queued)}>
                  Edit
                </button>
              </Tooltip>
              <button className="link" disabled={!!queued.sending || !!queued.editing} onClick={() => cancelQueued(queued)}>
                Cancel
              </button>
            </span>
          </span>
        </div>
      )}
      {configured && notice && (
        <div className={`scope-note switch-note${notice.leavesComputer ? ' danger' : ''}`} role="status">
          {/* The danger notes' own glyph when messages leave this computer; otherwise it is information. */}
          {notice.leavesComputer ? <TriangleAlert /> : <Info />}
          <span>
            <span id={noticeId}>{switchNoticeText(notice)}</span>{' '}
            <Tooltip state="Starts a new conversation with your unsent message, without the earlier ones">
              <button className="link" disabled={clearingHistory || sending} onClick={startFresh}>
                Start fresh
              </button>
            </Tooltip>
          </span>
        </div>
      )}
      {/* Kept in place while a local model takes the message, so the note is announced when it appears. */}
      {localModel && (
        <div className="headroom-live" role="status">
          {headroom && (
            <div className="scope-note headroom-note">
              <TriangleAlert />
              <span>
                <span id={headroomId}>{headroom.text}</span>
                {headroom.kind !== 'history' ? (
                  <>
                    {' '}
                    <button className="link" onClick={openSettings}>
                      Open AI settings
                    </button>
                  </>
                ) : (
                  // The note about switching models, when it shows, already offers Start fresh.
                  !notice && (
                    <>
                      {' '}
                      <Tooltip state="Starts a new conversation with your unsent message, without the earlier ones">
                        <button className="link" disabled={clearingHistory || sending} onClick={startFresh}>
                          Start fresh
                        </button>
                      </Tooltip>
                    </>
                  )
                )}
              </span>
            </div>
          )}
        </div>
      )}
      {stripAsking && runStrip}
      {/* Shown whenever a question waits, even if the provider was changed meanwhile: the run still needs it. */}
      {asking && (
        // The question waiting for an answer sits by the composer, which answers it; a choice answers it in one click.
        <div className="question-card" role="group" aria-labelledby="ai-question-text" onScroll={markScrolled} data-run-id={asking.runId} data-message-id={asking.messageId} data-question-id={asking.question.id}>
          <div className="question-text" id="ai-question-text" ref={measureQuestion}>
            {asking.question.text}
          </div>
          {/* What the app asks the author to allow, as it would be written or sent: an endpoint's code or test request (#1974). */}
          {asking.question.detail && (
            <pre className="question-detail" tabIndex={0} aria-label="What you are asked to allow">
              {asking.question.detail}
            </pre>
          )}
          {/* What yes allows is said right under the question, before how to answer it and before it is given. */}
          {asking.question.widen && (
            <p className="question-scope" id="ai-question-scope">
              <Globe aria-hidden="true" /> {widenNote(conversation, asking.question, asking.messageId)}
            </p>
          )}
          {/* A collaborator's request never gets code, whatever the host's setting, so only the user's own offers it. */}
          {!msgs.find((m) => m.id === asking.messageId)?.guest && SAYS_DEVELOPER_MODE.test(asking.question.text) && <DeveloperModeOffer waiting />}
          {/* The app's question about where forms send is answered in its own dialog, which shows each address before
              and after (#1130); the card opens it again. A long list scrolls the card under its pinned question. */}
          {asking.question.formRouting ? (
            <div className="question-options">
              <div className="choices">
                <QuestionChoice label="Review changes" onChoose={() => requestRoutingReview()} />
              </div>
            </div>
          ) : (offeredImages(asking.question).length > 0 || asking.question.choices.length > 0) && (
            <div className="question-options">
              {offeredImages(asking.question).length > 0 && (
                <ImageChoices
                  key={askingKey}
                  images={offeredImages(asking.question)}
                  onChoose={(img) => {
                    void answer(asking, img, false);
                    focusComposer();
                  }}
                />
              )}
              {asking.question.choices.length > 0 && (
                <div className="choices">
                  {/* A widening question's first choice allows it. It is listed after the answer that keeps the
                      request where it was, so the quickest click never widens it, and it carries the site-wide
                      globe of the note above it. The answers sent are the choices as asked. */}
                  {(asking.question.widen ? asking.question.choices.map((c, i) => ({ c, i })).reverse() : asking.question.choices.map((c, i) => ({ c, i }))).map(({ c, i }) => {
                    const widens = !!asking.question.widen && i === 0;
                    const keeps = !!asking.question.widen && i === asking.question.choices.length - 1;
                    // A described choice answers with its label alone (#2537).
                    return (
                      <QuestionChoice
                        key={`${i}:${c}`}
                        label={c}
                        description={asking.question.widen ? null : choiceDescription(asking.question, i)}
                        widens={widens}
                        keeps={keeps}
                        scopeId={asking.question.widen && !keeps ? 'ai-question-scope' : undefined}
                        onChoose={() => {
                          void answer(asking, c, false);
                          focusComposer();
                        }}
                      />
                    );
                  })}
                </div>
              )}
              <MissingImageChoices images={offeredImages(asking.question)} />
            </div>
          )}
          {/* What else to know about answering, after the answers as a footnote: a typed "yes" allows a wider change, who
              the answer goes to, the unsent message kept. The answers and the composer already say how to answer. */}
          {askingHint && (
            <p className="question-hint" id="ai-question-hint">
              {askingHint}
            </p>
          )}
        </div>
      )}
      {configured || asking || draftFirst ? (
        // One box, written in first: the text, then one row of what goes with it. Answering, it is one row: the reply
        // and its Send. Anywhere in the box that is not a control puts the caret in the text.
        <div
          className={`composer${asking ? ' answering' : ''}${fileOver ? ' file-over' : ''}`}
          // Image files dropped here are imported into Assets and attached to this conversation's next message.
          onDragEnter={(e) => {
            // While a question waits, one image dropped here is its answer (#1968); a question about scope takes words.
            if (!isFileDrag([...e.dataTransfer.types]) || !conversation || (asking && !takesNewImage(asking))) return;
            e.preventDefault();
            fileDepth.current++;
            setFileOver(true);
          }}
          onDragOver={(e) => {
            if (!isFileDrag([...e.dataTransfer.types]) || !conversation) return;
            e.preventDefault();
            // A question about scope or where forms send takes words only: images go with the next message.
            const refuses = !!asking && !takesNewImage(asking);
            e.dataTransfer.dropEffect = refuses ? 'none' : 'copy';
            // A question that changed under the drag to one that takes words only ends the highlight.
            if (refuses && fileOver) {
              fileDepth.current = 0;
              setFileOver(false);
            } else if (!fileOver && !refuses) setFileOver(true);
          }}
          onDragLeave={(e) => {
            // Leaving the composer itself, whatever the drag carries, always ends its highlight.
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              fileDepth.current = 0;
              return setFileOver(false);
            }
            if (!isFileDrag([...e.dataTransfer.types])) return;
            fileDepth.current = Math.max(0, fileDepth.current - 1);
            if (!fileDepth.current) setFileOver(false);
          }}
          onDrop={(e) => {
            if (!isFileDrag([...e.dataTransfer.types])) return;
            e.preventDefault();
            fileDepth.current = 0;
            setFileOver(false);
            if (!conversation) return;
            if (asking && !takesNewImage(asking)) return void toast(takesImage(asking) ? 'Answer with a library image or in words: an image from your computer can’t answer a collaborator’s question.' : 'Answer the question first. Files can go with your next message.', 'info');
            // While a question waits, one image file dropped here answers it (#1968).
            if (asking) {
              const dropped = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
              return void (dropped.length && answerWithNewImage(asking, (target, still) => importAnswerImage(dropped, target, still)));
            }
            // Text files are source copy for the AI to read (#1925): attached whole, never imported into Assets.
            const { texts, others } = splitDrop([...e.dataTransfer.files]);
            const paths = others.map((f) => api.pathForFile(f)).filter(Boolean);
            // The composer is focused for what was added only while it shows their message, and nothing else has focus.
            const refocus = (added: number, to: string | null) => added && to === getState().conversation?.id && (document.activeElement === document.body || document.activeElement === taRef.current) && focusComposer();
            if (texts.length) {
              setDroppingCount((n) => n + 1);
              void attachTextFilesToChat(() => readDroppedTextFiles(texts), conversation.id)
                .then(({ added, to }) => refocus(added, to))
                .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
            }
            if (!paths.length) return;
            setDroppingCount((n) => n + 1);
            void importIntoChat(paths, conversation.id)
              .then(({ ids, to }) => refocus(ids.length, to))
              .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
          }}
          onMouseDown={(e) => {
            const t = e.target as HTMLElement;
            if (t === taRef.current || t.closest('button, a, input, textarea, [role="menu"], .mention-menu')) return;
            e.preventDefault();
            const ta = taRef.current;
            if (!ta) return;
            ta.focus();
            // A press beside or below the text lands at its end, where the next words go.
            if (document.activeElement === ta) ta.setSelectionRange(ta.value.length, ta.value.length);
          }}
        >
          {mentionOpen && mention && (
            <MentionMenu
              id={mentionListId}
              query={mention.query}
              rows={mentionRows}
              active={mentionAt}
              optionId={mentionOption}
              onHover={(i) => setMentionActive({ key: mentionKey, i })}
              onPick={(row) => pickMention(row)}
            />
          )}
          {/* What the next message does, and to what, before its words: Edit or Ask, then what it may change or is
              about. Both are the same quiet menu buttons in either mode. While a question waits, the composer only
              answers it, and both come back afterwards. */}
          {!asking && (
            <div className="composer-target" ref={targetRowRef}>
              {/* Edit or Ask, as one quiet menu button: the current mode is on it, the other one a click away. */}
              <Tooltip label="Change mode" state={askMode ? 'Ask is a read-only question: the AI reads the site and changes nothing.' : 'Edit: the AI makes the changes you describe.'}>
              <button
                type="button"
                className={`btn btn-sm btn-ghost composer-mode${askMode ? ' ask' : ''}`}
                aria-label={`What your next message does: ${askMode ? 'Ask, a read-only question' : 'Edit'}`}
                {...modeMenu.triggerProps()}
                onClick={(e) => openModeMenu(e.currentTarget)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                  e.preventDefault();
                  openModeMenu(e.currentTarget, e.key === 'ArrowUp');
                }}
              >
                {askMode ? <MessageCircleQuestionMark /> : <Pencil />}
                {askMode ? 'Ask' : 'Edit'}
                <ChevronDown className="caret" aria-hidden="true" />
              </button>
              </Tooltip>
              {scopeNow && (
                <>
                {scopeChoices.length > 1 ? (
                  <Tooltip label={askMode ? 'Change what the question is about' : 'Change what the AI may change'} state={scopeNow.title}>
                  <button
                    type="button"
                    className={`chip scope-chip${scopeTone}${keepWhere}`}
                    aria-label={scopeName}
                    {...scopeMenu.triggerProps()}
                    onClick={(e) => openScopeMenu(e.currentTarget)}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                      e.preventDefault();
                      openScopeMenu(e.currentTarget, e.key === 'ArrowUp');
                    }}
                  >
                    {scopeNow.icon}
                    <span className="scope-label ellipsis">{scopeNow.chip}</span>
                    {whereShown && <span className="scope-where ellipsis">{whereShown}</span>}
                    <ChevronDown className="caret" aria-hidden="true" />
                  </button>
                  </Tooltip>
                ) : (
                  <Tooltip state={scopeNow.title}>
                    <span id={scope.empty && !askMode ? `${headroomId}-scope` : undefined} className={`chip scope-chip${scopeTone}${keepWhere}`}>
                      <span className="sr-only">{askMode ? 'Your question is about: ' : 'What the AI may change: '}</span>
                      {scopeNow.icon}
                      <span className="scope-label ellipsis">{scopeNow.chip}</span>
                      {whereShown && <span className="scope-where ellipsis">{whereShown}</span>}
                    </span>
                  </Tooltip>
                )}
                </>
              )}
            </div>
          )}
          {/* What Enter does, for a screen reader arriving in the box: the mode, the full reach and the model, as the
              rows around it show them. */}
          {!asking && (
            <span id={`${headroomId}-sends`} className="sr-only">
              {[askMode ? 'Ask, read only' : 'Edit', scopeName.replace(/^[^:]*: /, ''), next ? (next.id ? next.label : providerLabel(next.provider, next.localServer)) : ''].filter(Boolean).join(', ')}
            </span>
          )}
          <textarea
            ref={taRef}
            value={composerText}
            // Emptied by the editor (a message sent, nothing typed yet), it holds no draft to undo: Cmd/Ctrl+Z and Edit → Undo
            // undo the project, such as the turn just sent (#2758). Emptied by the author's own edit, its Undo and Redo stay
            // with the text, so Redo after undoing a draft away brings the draft back rather than a project step.
            data-empty-history={composerText === '' && typedValue.current !== '' ? 'project' : undefined}
            placeholder={
              asking
                ? 'Type your answer…'
                : waiting
                  ? 'Waiting for the question…'
                  : runHere && !queued
                    ? 'Queue a follow-up…'
                    : running
                      ? 'Draft your next message…'
                      : // What it applies to is named on the chip above the text, so the prompt can simply ask.
                        askMode
                        ? 'What would you like to know?'
                        : 'What would you like to change?'
            }
            aria-label={asking ? 'Your answer' : 'Message'}
            aria-describedby={asking ? `ai-question-text${asking.question.widen ? ' ai-question-scope' : ''}${askingHint ? ' ai-question-hint' : ''}` : [`${headroomId}-sends`, `${headroomId}-keys`, headroom ? headroomId : '', scope.empty && !askMode && scopeChoices.length <= 1 ? `${headroomId}-scope` : '', msgs.length === 0 && privacyLead ? `${headroomId}-privacy` : ''].filter(Boolean).join(' ')}
            rows={1}
            // The `@` menu (#1999) lists what can be named; the cursor stays in the text while its rows are chosen.
            aria-autocomplete={asking ? undefined : 'list'}
            aria-controls={mentionOpen && mentionRows.length ? mentionListId : undefined}
            aria-activedescendant={mentionOpen && mentionRows.length ? mentionOption(mentionAt) : undefined}
            onFocus={(e) => {
              setBoxFocused(true);
              setCaret(e.currentTarget.selectionStart === e.currentTarget.selectionEnd ? e.currentTarget.selectionStart : null);
            }}
            onBlur={() => setBoxFocused(false)}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart === e.currentTarget.selectionEnd ? e.currentTarget.selectionStart : null)}
            // Until the project's conversation has loaded, there is no thread to write in.
            readOnly={!conversation}
            // Each keystroke timed with the render it sets off, while marks are on (scripts/perf: the chat scenario).
            onChange={perfOn ? (e) => perfWork('chat.keystroke', () => typed(e.target)) : (e) => typed(e.target)}
            // An image pasted here (a screenshot, a copied picture) is imported into Assets and attached, as a dropped
            // one is (#1410). Text pastes as it always has.
            onPaste={(e) => {
              const files = pastedImageFiles(e.clipboardData);
              if (!files.length || !conversation) return;
              e.preventDefault();
              if (asking && !takesNewImage(asking)) return void toast(takesImage(asking) ? 'Answer with a library image or in words: an image from your computer can’t answer a collaborator’s question.' : 'Answer the question first. Images can go with your next message.', 'info');
              if (asking) return answerWithNewImage(asking, (target, still) => importPastedAnswerImage(files, target, still));
              setDroppingCount((n) => n + 1);
              void importPastedIntoChat(files, conversation.id)
                .then(({ ids, to }) => ids.length && to === getState().conversation?.id && (document.activeElement === document.body || document.activeElement === taRef.current) && focusComposer())
                .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
            }}
            onKeyDown={(e) => {
              // While the `@` menu is open, its keys choose from it: the arrows move through its rows, Enter or Tab
              // writes in the highlighted one, and Escape puts it away (and nothing else) until another `@`.
              if (mentionOpen && mention && !isImeComposing(e) && !e.altKey && !e.metaKey && !e.ctrlKey) {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setMentionShut(mention.start);
                  return;
                }
                if (mentionRows.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey) {
                  e.preventDefault();
                  const last = mentionRows.length - 1;
                  setMentionActive({ key: mentionKey, i: e.key === 'ArrowDown' ? (mentionAt >= last ? 0 : mentionAt + 1) : mentionAt <= 0 ? last : mentionAt - 1 });
                  return;
                }
                if (mentionRows.length && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
                  e.preventDefault();
                  if (!e.repeat) pickMention(mentionRows[mentionAt]);
                  return;
                }
              }
              // ArrowUp in an empty box brings back the last message sent in this conversation, to edit and send again
              // (#1410). Its images and target stay as the composer has them now.
              if (e.key === 'ArrowUp' && !asking && conversation && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !isImeComposing(e) && e.currentTarget.value === '') {
                const last = lastSentText(conversation.messages);
                if (last === null) return;
                e.preventDefault();
                answeredAt.current = 0;
                setChatDraft(conversation.id, last);
                // The caret goes to the end of what came back, once the box shows it.
                requestAnimationFrame(() => {
                  const ta = taRef.current;
                  if (!ta || ta.value !== last) return;
                  ta.setSelectionRange(ta.value.length, ta.value.length);
                  sizeToFit(ta);
                });
                return;
              }
              const sendOnEnter = getState().settings?.ai.sendOnEnter ?? true;
              if (e.key === 'Enter' && !isImeComposing(e) && (sendOnEnter ? !e.shiftKey : e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                // A held-down Enter submits once; and the message that comes back after an answer is never sent
                // by an Enter meant for the answer.
                if (e.repeat) return;
                // An empty box sends nothing; a waiting question takes the text as its answer.
                const action = composerAction({ text: composerText, waiting: !!asking || waiting, running, queue: runHere, sinceAnswerMs: Date.now() - answeredAt.current });
                if (action === 'answer') {
                  // The run waits on a question that has not shown yet: the text is neither an answer nor a follow-up.
                  if (asking) void answer(asking, composerText, true);
                } else if (action === 'queue') queueDraft();
                else if (action === 'hold') toast('Your message is kept here. You can send it when the request in the other conversation finishes.', 'info');
                else if (action === 'send') void send();
                else if (action === 'clear') void clearCommand();
              }
            }}
          />
          {/* What goes with the message, under it: what it applies to, then its images. While a question waits, the
              composer only answers it, and both come back afterwards. */}
          {/* What goes with the message, under its text: its images and documents, then its text files. */}
          {!asking && (images.length > 0 || textFiles.length > 0 || !!attachedCopy || (!!offerCopyId && !!conversation)) && (
            <div className="composer-attachments">
              <ImageChips
                images={images.map((id) => {
                  const ref = Object.hasOwn(st.assets.assets, id) ? attachableRef(st.assets.assets[id]) : null;
                  return ref ? { ...ref, name: (typeof st.assets.assets[id].name === 'string' && st.assets.assets[id].name.trim()) || id } : { assetId: id, name: id };
                })}
                label="Images and documents in your next message"
                onRemove={(id) => {
                  if (!conversation) return;
                  setState({ chatImages: withImages(getState().chatImages, conversation.id, imagesFor(getState().chatImages, conversation.id).filter((x) => x !== id)) });
                  focusComposer();
                }}
              />
              <TextFileChips
                files={textFiles}
                label="Text files in your next message"
                onRemove={(id) => {
                  if (!conversation) return;
                  setState({ chatTextFiles: withTextFiles(getState().chatTextFiles, conversation.id, textFilesFor(getState().chatTextFiles, conversation.id).filter((f) => f.id !== id)) });
                  focusComposer();
                }}
              />
              {/* The copied component, attached (#3476), or offered while Copy component holds one of this project's. */}
              {attachedCopy ? (
                <CopiedComponentChip
                  copy={attachedCopy}
                  onRemove={() => {
                    if (!conversation) return;
                    setState({ chatCopiedComponent: withAttachedCopy(getState().chatCopiedComponent, conversation.id, null) });
                    setAnnounce(`${attachedCopy.label} is no longer attached to your message.`);
                    focusComposer();
                  }}
                />
              ) : (
                offerCopyId &&
                conversation && (
                  <AttachCopyOffer
                    label={offerCopyLabel}
                    onAttach={() => {
                      const offered = offerCopyId;
                      const opening = getState().snapshot?.workspaceKey;
                      // Only a copy the app has taken is attached, and only the one offered: a Copy refused meanwhile, or
                      // replaced by another, attaches nothing.
                      attachingCopy++;
                      void confirmedComponentCopy()
                        .finally(() => attachingCopy--)
                        .then((copy) => {
                        // Nor into a conversation left while the Copy was being taken (a message waits for it to settle).
                        if (!copy || copy.definitionId !== offered || getState().snapshot?.workspaceKey !== opening || getState().conversation?.id !== conversation.id) return;
                        setState({ chatCopiedComponent: withAttachedCopy(getState().chatCopiedComponent, conversation.id, copy) });
                        setAnnounce(`${copy.label} is attached to your message.`);
                      }, () => undefined);
                      focusComposer();
                    }}
                  />
                )
              )}
            </div>
          )}
          <div className="composer-foot">
            {!asking && modelButton}
            {/* The key to learn, as the Enter choice in App settings has it. It takes only the room left over, and goes
                whole where it does not fit. An answer's row has no room for it. */}
            {asking ? (
              <span className="grow" />
            ) : (
              <span className="composer-keys" id={`${headroomId}-keys`}>
                <span>{composerKeyHint(api.platform, sendOnEnter, runHere ? (queued || waiting ? null : 'queue') : running ? null : 'send')}</span>
              </span>
            )}
            {takesImage(asking) && (takesNewImage(asking) || attachable.some((i) => i.kind !== 'document')) && (
              // While a question waits, an image answers it (#1968): one from the library, or one added from the computer.
              <Tooltip label="Answer with an image">
              <button type="button" className="icon-btn sm composer-attach" aria-label="Answer with an image" {...attachMenu.triggerProps()}
                onClick={(e) => answerImages(e.currentTarget, asking)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                  e.preventDefault();
                  answerImages(e.currentTarget, asking, e.key === 'ArrowUp');
                }}
              >
                <ImagePlus />
              </button>
              </Tooltip>
            )}
            {!asking && (
              // Text files from this computer (#1925), and library images and documents in one click, by name and ID;
              // Assets is a click further for browsing.
              <Tooltip label="Attach files" state="Text files, or images and documents from Assets">
              <button type="button" className="icon-btn sm composer-attach" aria-label="Attach files" {...attachMenu.triggerProps()}
                onClick={(e) => addImages(e.currentTarget)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                  e.preventDefault();
                  addImages(e.currentTarget, e.key === 'ArrowUp');
                }}
              >
                <Paperclip />
              </button>
              </Tooltip>
            )}
            {asking ? (
              <Tooltip label="Send answer">
                <button
                  className="send-btn"
                  disabled={!answerText.trim()}
                  aria-label="Send answer"
                  onClick={(e) => {
                    // The second click of a double click would land on Send once the question is answered.
                    if (e.detail > 1) return;
                    void answer(asking, answerText, true);
                    focusComposer();
                  }}
                >
                  <ArrowUp />
                </button>
              </Tooltip>
            ) : runHere ? (
              // While this conversation's request runs, the message is queued to go after it (#1998).
              <Tooltip state={queued ? 'A follow-up is already queued' : dropping ? 'Available once the dropped files are added' : 'Sends when this request finishes'}>
                <button className="send-btn queue-btn" disabled={!draft.trim() || sending || waiting || dropping || !!queued} onClick={(e) => e.detail <= 1 && queueDraft()}>
                  <Clock aria-hidden="true" /> Queue
                </button>
              </Tooltip>
            ) : (
              <Tooltip label="Send" state={running ? 'You can send once the request in the other conversation finishes' : undefined}>
                <button className="send-btn" disabled={running || !draft.trim() || sending || switching} aria-label={running ? 'Send (available when the other conversation’s request finishes)' : 'Send'} onClick={(e) => e.detail <= 1 && void send()}>
                  <ArrowUp />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      ) : null}
      {!configured && !asking && (
        msgs.length > 0 && (
          <div className="chat-connect">
            {!draftFirst && anyConnected ? (
              <>
                <span>{provider?.label ?? 'This chat’s provider'} isn’t set up. Choose another model for this chat, or set it up again.</span>
                <span className="chat-connect-actions">
                  {connectedModelButton(true, true)}
                  <button className="btn btn-sm" onClick={() => (provider ? openProviderSettings(provider.id) : openSettings())}>
                    <KeyRound /> {provider ? `Reconnect ${provider.label}` : 'Connect'}
                  </button>
                </span>
              </>
            ) : (
              <>
                <span>Connect an AI provider to continue this conversation.</span>
                <span className="chat-connect-actions">
                  <button className="btn btn-sm btn-primary" onClick={openSettings}>
                    <KeyRound /> Connect
                  </button>
                </span>
              </>
            )}
          </div>
        )
      )}
      {menu.node}
      {attachMenu.node}
      {scopeMenu.node}
      {modeMenu.node}
      {modelMenu.node}
      {createPortal(
        <div className="sr-only" role="status" aria-live="polite">
          {announce}
        </div>,
        document.body
      )}
    </div>
  );
}

/** What a request was about, as its caption says it: a question, and what the AI was allowed to change. */
function captionOf(m: ChatMessage | undefined, state: ProjectState | undefined): string {
  if (!m) return '';
  const ask = m.context?.mode === 'ask';
  return [ask ? 'Question · read only' : '', scopeOf(m.context, state)].filter(Boolean).join(' · ');
}

/** What each kind of item an `@` names is called, for a chip's tooltip and a screen reader. */
const MENTION_KIND_NAMES: Record<MentionOption['mention']['kind'], string> = { page: 'Page', section: 'Section', component: 'Component', collection: 'Collection', entry: 'Entry', asset: 'Image or document' };

/** A sent message's words, with each item it names with `@` (#1999) shown as a chip of its name rather than its token. */
function MentionedText({ text }: { text: string }) {
  const spans = mentionSpans(text);
  if (!spans.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  spans.forEach((s, i) => {
    if (s.start > at) out.push(text.slice(at, s.start));
    const kind = MENTION_KIND_NAMES[s.mention.kind];
    out.push(
      <Tooltip key={i} label={kind}>
        <span className="mention-chip">
          @{s.mention.label}
          <span className="sr-only"> ({kind.toLowerCase()})</span>
        </span>
      </Tooltip>
    );
    at = s.end;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/**
 * The `@` menu over the composer (#1999): the project's items that match what is typed after the `@`, under a heading
 * for each kind. The cursor stays in the message: its arrows highlight a row, and Enter, Tab or a click writes it in.
 * While it is open the editor's shortcuts stay out of the way, as for any menu.
 */
function MentionMenu({ id, query, rows, active, optionId, onHover, onPick }: { id: string; query: string; rows: MentionOption[]; active: number; optionId: (i: number) => string; onHover: (i: number) => void; onPick: (row: MentionOption) => void }) {
  useEffect(() => {
    openMenus.count++;
    return () => {
      openMenus.count--;
    };
  }, []);
  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [active, optionId, rows.length]);
  const groups: Array<{ name: string; from: number; rows: MentionOption[] }> = [];
  rows.forEach((r, i) => {
    const last = groups.at(-1);
    if (last && last.name === r.group) last.rows.push(r);
    else groups.push({ name: r.group, from: i, rows: [r] });
  });
  return (
    // Pressing in it never takes the cursor out of the message.
    <div className="menu mention-menu" onMouseDown={(e) => e.preventDefault()}>
      {rows.length === 0 ? (
        <div className="mention-empty" role="status">
          No pages, sections, components, entries or assets match “{query}”
        </div>
      ) : (
        <div role="listbox" id={id} aria-label="Mention a page, section, component, entry or asset">
          {groups.map((g) => (
            <div key={g.name} role="group" aria-labelledby={`${id}-${g.from}-h`}>
              <div id={`${id}-${g.from}-h`} role="presentation" className="menu-label">
                {g.name}
              </div>
              {g.rows.map((r, j) => {
                const i = g.from + j;
                return (
                  <div
                    key={r.key}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    className={`menu-item mention-row${i === active ? ' focused' : ''}`}
                    onMouseMove={() => i !== active && onHover(i)}
                    onClick={() => onPick(r)}
                  >
                    <span className="grow">{r.label}</span>
                    {r.detail && <span className="hint">{r.detail}</span>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A request, with what it was about under it. Follow-ups about the same thing do not repeat it: the caption shows on
 * the first request of a run about one target and wherever the target changes, and is always read out.
 */
const UserMessage = memo(function UserMessage({ m, previous }: { m: ChatMessage; previous?: ChatMessage }) {
  perfCount('chat.messageRenders');
  const state = useStore((s) => s.snapshot?.state);
  const caption = captionOf(m, state);
  // The same words can name two different elements ("Home → Heading"), so the target itself must match too.
  const repeated = !!caption && caption === captionOf(previous, state) && requestTarget(m) === requestTarget(previous);
  const images = Array.isArray(m.images) ? m.images.filter((i) => typeof i?.assetId === 'string' && typeof i.name === 'string') : [];
  const files = Array.isArray(m.context?.textFiles) ? m.context.textFiles.flatMap((f) => readTextFile(f) ?? []) : [];
  const guest = typeof m.guest?.name === 'string' ? m.guest.name : null;
  return (
    <div className={`msg-user${guest ? ' from-guest' : ''}`} data-message-id={m.id}>
      {/* Who said it, for a reader who meets the log without its layout. A live-session collaborator's request (#769)
          says whose it is, on screen too. */}
      {guest ? <span className="msg-guest">{guest} (guest)</span> : <span className="sr-only">You: </span>}
      {guest && <span className="sr-only">: </span>}
      {typeof m.text === 'string' ? <MentionedText text={m.text} /> : ''}
      {images.length > 0 && <ImageChips images={images} label="Attached images and documents" />}
      {files.length > 0 && <TextFileChips files={files} label="Attached text files" />}
      {m.context?.copiedComponent && typeof m.context.copiedComponent.label === 'string' && <CopiedComponentChip copy={m.context.copiedComponent} />}
      {caption && <span className={repeated ? 'sr-only' : 'ctx'}>{repeated ? ` (${caption})` : caption}</span>}
    </div>
  );
});

/** A turn's steps. A step that went wrong is marked in red only on a turn that failed: on any other it is a finding the
 *  turn worked past, said in the quiet ink its checks use. */
function Steps({ items, waiting, stopped, failed, recent }: { items: ChatActivity[]; waiting?: boolean; stopped?: boolean; failed?: boolean; recent?: number }) {
  const [all, setAll] = useState(false);
  // Folding a single step saves nothing, so at least two fold or none do.
  const extra = recent && items.length > recent + 1 ? items.length - recent : 0;
  const hidden = all ? 0 : extra;
  return (
    <ul className={`activity-list${failed ? ' failed' : ''}`} aria-label="Steps">
      {extra > 0 && (
        <li className="activity earlier">
          <button className="steps-earlier" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Hide earlier steps' : `Show ${extra} earlier ${extra === 1 ? 'step' : 'steps'}`}
            <ChevronDown aria-hidden="true" />
          </button>
        </li>
      )}
      {items.slice(hidden).map((a) => {
        // A step cut short by Stop is not an error, and a pause for your answer is not work in progress.
        const wasStopped = stopped && a.status === 'error' && !a.detail;
        const icon = a.status === 'running' ? waiting ? <CircleHelp className="ask" /> : <Spinner decorative /> : a.status === 'done' ? <Check /> : wasStopped ? <CircleStop /> : failed ? <CircleAlert className="bad" /> : <TriangleAlert className="bad" />;
        return (
          <li key={a.id} className={`activity ${wasStopped ? 'stopped' : a.status}`}>
            <span className="activity-icon" aria-hidden="true">
              {icon}
            </span>
            <span className="activity-text">
              {a.label}
              {wasStopped && <span className="sr-only"> (stopped)</span>}
              {a.status === 'error' && !wasStopped && <span className="sr-only"> (failed)</span>}
              {a.detail && <span className="detail">{a.detail}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The model a finished turn went to, as its details say it. */
function HandledBy({ recipient }: { recipient: TurnModel }) {
  return (
    <p className="turn-handled">
      <Cpu aria-hidden="true" />
      <Tooltip label={fullModelId(recipient)}>
        <span>
          {recipient.unanswered ? 'Sent to ' : 'Handled by '}
          {turnModelText(recipient)}
        </span>
      </Tooltip>
    </p>
  );
}

/**
 * A finished turn that changed nothing, left nothing unfinished and found nothing to act on: an answer, read as one.
 * Its words lead with no card around them; under them, one quiet line says the site is unchanged and opens what the
 * turn did on the way (its steps, any passed checks, the model).
 */
/** Settings, opened at the Developer mode switch over the conversation, which stays as it is. */
const openDeveloperMode = () => setState({ modal: { kind: 'settings', tab: 'general', focus: 'developer-mode' } });

/**
 * Where Developer mode is turned on, under a turn (or the user's own waiting question) that said the request needs it
 * while it is off (#1329). Turning it on stays the user's to do in Settings; once it is on, a finished turn says to ask
 * again for what needs code (only that: what the turn kept stays), as an edit when it was a question, and puts the
 * request back in the message box to trim and send while there is one to write in (#2049). A request still waiting
 * started without it, so says no more.
 */
function DeveloperModeOffer({ question = false, waiting = false, onRetry }: { question?: boolean; waiting?: boolean; onRetry?: () => void }) {
  const devMode = useStore((s) => !!s.settings?.developerMode);
  if (devMode && waiting) return null;
  return (
    <div className="scope-note developer-mode-offer" role="note">
      <Info aria-hidden="true" />
      {devMode ? (
        <span>
          Developer mode is on now. Ask again{question ? ', as an edit,' : ''} for what needs code.
          {onRetry && (
            <>
              {' '}
              <button className="link" onClick={onRetry}>
                Edit and try again
              </button>
            </>
          )}
        </span>
      ) : (
        <span>
          Custom code needs Developer mode, which is off. Turn it on in App settings › General, then ask again for what needs code{waiting ? ' once this request finishes' : ''}.{' '}
          <button className="link" onClick={openDeveloperMode}>
            Open App settings
          </button>
        </span>
      )}
    </div>
  );
}

/**
 * "Save HTML review sheet…" for the client review edition a turn captured (#1984): the edition saved as one file that
 * opens from disk, as Client review saves it. Closing the chooser says nothing; what came of it is said in a toast.
 */
function SaveReviewSheet({ editionId }: { editionId: string }) {
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving) return;
    const opening = getState().snapshot?.workspaceKey;
    setSaving(true);
    try {
      const r = await api.project.exportReviewSheet(editionId);
      // Another project opened meanwhile: what came of it is not this one's to say.
      if (getState().snapshot?.workspaceKey !== opening) return;
      if (r.ok) toast(r.message, 'success', { label: 'Show file', run: () => void api.projects.reveal(r.path) });
      else if (r.message) toast(r.message, 'error');
    } catch (e) {
      if (getState().snapshot?.workspaceKey === opening) toast(`The review pages were not saved: ${(e as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };
  // Held, not disabled, while the chooser is open: the button keeps focus for when it closes.
  return (
    <button className="btn btn-sm btn-primary" onClick={() => void save()} aria-disabled={saving || undefined} aria-busy={saving || undefined}>
      <FileText /> Save HTML review sheet…
    </button>
  );
}

function Reply({ m, recipient, latest = false, canCompose = false, children }: { m: ChatMessage; recipient: TurnModel | null; latest?: boolean; canCompose?: boolean; children?: ReactNode }) {
  const history = useStore((s) => s.snapshot?.history);
  const devMode = useStore((s) => !!s.settings?.developerMode);
  const turn = turnState(m, history)!;
  const r = turn.result;
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const steps = m.activities ?? [];
  const { passes } = checksOf(r);
  const locations = storedLocations(r.locations);
  const files = storedGeneratedFiles(r.files);
  const head = outcome(r);
  const hasDetails = steps.length > 0 || passes.length > 0 || !!recipient;
  const replyText = summaryOf({ ...r, summary: summaryNow(turn) });
  const label = (
    <>
      <span className="reply-icon" aria-hidden="true">
        {head.icon}
      </span>
      <span className="reply-label">
        <span className="reply-outcome-label">{head.label}</span>
        {steps.length > 0 && (
          <>
            <span aria-hidden="true"> · </span>
            <span className="sr-only">, </span>
            {steps.length} {steps.length === 1 ? 'step' : 'steps'}
          </>
        )}
      </span>
    </>
  );
  return (
    <div className="reply" data-status={r.status}>
      {/* What was asked on the way comes first, so the answer it led to reads after it. */}
      {children && <div className="result-answers">{children}</div>}
      <div className="reply-text">
        <Md text={replyText} />
      </div>
      {locations.length > 0 && <Locations list={locations} />}
      {files.length > 0 && <GeneratedFiles files={files} />}
      {latest && r.needs === 'developer-mode' && <DeveloperModeOffer question={!!r.ask} onRetry={canCompose ? () => void putRequestBack(m, true) : undefined} />}
      <div className="reply-foot turn-foot">
        {hasDetails ? (
          <button className="reply-toggle" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)}>
            {label}
            <ChevronDown className="caret" aria-hidden="true" />
          </button>
        ) : (
          <span className="reply-outcome">{label}</span>
        )}
        {r.usage && devMode && <TokenCount usage={r.usage} />}
        {replyText.trim() && <CopyText text={replyText} what="reply" className="reply-copy" compact />}
      </div>
      {open && (
        <div id={detailsId} className="reply-details">
          {steps.length > 0 && <Steps items={steps} />}
          {passes.length > 0 && steps.length > 0 && (
            <span className="result-label" aria-hidden="true">
              Checks passed
            </span>
          )}
          {passes.length > 0 && (
            <ul className="checks" aria-label="Checks passed">
              {passes.map((v, i) => (
                <li key={i}>
                  <Check aria-hidden="true" />
                  <span>{v}</span>
                </li>
              ))}
            </ul>
          )}
          {recipient && <HandledBy recipient={recipient} />}
        </div>
      )}
    </div>
  );
}

/** The generated files being saved now, by opening, conversation and file, and the rows showing them (see GeneratedFileRow). */
const savingFiles = new Set<string>();
const savingRows = new Set<() => void>();
const watchSaving = (row: () => void) => {
  savingRows.add(row);
  return () => void savingRows.delete(row);
};
const markSaving = (key: string, on: boolean) => {
  if (on) savingFiles.add(key);
  else savingFiles.delete(key);
  for (const row of savingRows) row();
};

/** The files a turn made for the author to save (#1926), each with its name, format, size and Save…. */
function GeneratedFiles({ files }: { files: ChatGeneratedFile[] }) {
  return (
    <ul className="generated-files" aria-label="Files to save">
      {files.map((f) => (
        <GeneratedFileRow key={f.id} file={f} />
      ))}
    </ul>
  );
}

/**
 * One generated file and its Save…: the chooser offers its name with its format's extension. Closing the chooser says
 * nothing; what came of it is said in a toast.
 */
function GeneratedFileRow({ file }: { file: ChatGeneratedFile }) {
  const conversationId = useStore((s) => s.conversation?.id ?? null);
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const key = `${opening}\n${conversationId}\n${file.id}`;
  // Held across the row going and coming back (another thread opened meanwhile): one save of a file at a time.
  const saving = useSyncExternalStore(watchSaving, () => savingFiles.has(key));
  const save = async () => {
    if (savingFiles.has(key) || !conversationId || !opening) return;
    markSaving(key, true);
    try {
      const r = await api.ai.saveGeneratedFile(conversationId, file.id, opening);
      // Another project opened meanwhile: what came of it is not this one's to say.
      if (getState().snapshot?.workspaceKey !== opening) return;
      if (r.ok) toast(r.message, 'success', { label: 'Show file', run: () => void api.projects.reveal(r.path) });
      else if (r.message) toast(r.message, 'error');
    } catch (e) {
      if (getState().snapshot?.workspaceKey === opening) toast(`“${file.name}” was not saved: ${(e as Error).message}`, 'error');
    } finally {
      markSaving(key, false);
    }
  };
  const format = downloadFormatLabel(file.format);
  return (
    <li>
      <FileText className="generated-file-icon" aria-hidden="true" />
      <span className="generated-file-text">
        <span className="generated-file-name">{file.name}</span>{' '}
        <span className="generated-file-meta">
          {format} · {sizeLabel(file.bytes)}
        </span>
      </span>
      {/* Held, not disabled, while the chooser is open: the button keeps focus for when it closes. */}
      <Tooltip state={`Save this ${format} file`}>
        <button className="btn btn-sm" onClick={() => void save()} aria-disabled={saving || undefined} aria-busy={saving || undefined} aria-label={`Save ${file.name}…`}>
          <Download aria-hidden="true" /> Save…
        </button>
      </Tooltip>
    </li>
  );
}

/** Where a located place opens, for its button: Site settings, Site styles, the Inspector, or the entry in Content. */
function opensIn(l: FieldLocation): { label: string; icon: ReactNode } {
  const kind = l.destination.kind;
  // Every site setting is in Site settings (#2894, #2896); a colour is in Site styles.
  if (kind === 'site') return { label: 'Site settings', icon: <Settings2 /> };
  if (kind === 'colors') return { label: 'Site styles', icon: <Palette /> };
  if (kind === 'entry') return { label: 'Content', icon: <FileText /> };
  return { label: 'Inspector', icon: <SlidersHorizontal /> };
}

/** The places an answer points to, each with the way to open it. */
export function Locations({ list }: { list: FieldLocation[] }) {
  return (
    <ul className="locations" aria-label="Where to change it">
      {list.map((l, i) => {
        const at = opensIn(l);
        return (
          <li key={i}>
            {/* One row goes there: the place in the author's words, then where it opens, as the change rows do. */}
            <button className="location-link" onClick={() => openLocation(l)}>
              <span className="location-icon" aria-hidden="true">
                {at.icon}
              </span>
              <span className="location-text">
                {/* A short level keeps its words together, so a line breaks between levels, not inside a field's name. */}
                <span className="location-path">
                  {l.path.map((part, j) => (
                    <Fragment key={j}>
                      {j > 0 && ' → '}
                      <span className={part.length <= 28 ? 'whole' : undefined}>{part}</span>
                    </Fragment>
                  ))}
                </span>
                <span className="location-where">Open in {at.label}</span>
              </span>
              <ChevronRight className="change-go" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const AssistantMessage = memo(function AssistantMessage({
  m,
  modelChanged,
  live,
  awaiting,
  undoable,
  reviewEntry,
  latest,
  canCompose,
  asking,
  onUndo,
  onReview,
  onContinue,
  onRetry,
  continueNote,
  continueLabel
}: {
  m: ChatMessage;
  /** The first turn of the thread to go to its model, or one that went to another model than the turn before. */
  modelChanged?: boolean;
  live: boolean;
  awaiting: boolean;
  undoable: boolean;
  /** The turn's History step, which the card offers to review there. */
  reviewEntry?: string;
  latest: boolean;
  canCompose: boolean;
  asking: WaitingQuestion | null;
  onUndo: (runId: string) => void;
  onReview: (entryId: string) => void;
  /** Carry on from the request before this turn (given this turn's ID), when it can be. */
  onContinue?: (id: string) => void;
  /** Send the request before this turn again (given this turn's ID), when it can be. */
  onRetry?: (id: string) => void;
  continueNote?: string;
  /** Continue's words when the request it carries on reaches further than the composer does now. */
  continueLabel?: string;
}) {
  perfCount('chat.messageRenders');
  const r = m.result;
  const activities = m.activities ?? [];
  // A live turn of a run that waits for the author is paused: nothing in it spins, whichever message holds the
  // question, because the status and the question message arrive separately.
  const waitingHere = isPaused(asking, m.id, live, awaiting);
  // Every question of the turn stays with it, in order, with its answer.
  const questions = shownQuestions(m, asking);
  // A live turn lists the steps already taken; the step under way is named once, in the run strip.
  const taken = live ? activities.filter((a) => a.status !== 'running') : activities;
  const answers = questions.map((q) => {
    // A picture chosen from the offer, or the author's own (#1968), is shown with its name, told apart from any other
    // offered with the same one.
    const offered = offeredImages(q);
    const picked = answeredImage(q, offered);
    return (
      <div key={q.key} className={`answered${q.answered === undefined ? ' unanswered' : ''}`}>
        <span className="answered-q">{q.text}</span>
        {picked ? (
          <span className="answered-image">
            You chose: <ImageChips images={[picked]} among={offered} label="The image you chose" />
          </span>
        ) : q.answered !== undefined ? (
          <span>
            You answered: <strong>{q.answered}</strong>
          </span>
        ) : (
          <span>Not answered</span>
        )}
      </div>
    );
  });
  // The model this turn went to, as fixed when it started; old transcripts and turns that never reached one show none.
  const recipient = turnRecipient(m);
  const reply = !!r && answerOnly(r, !!(onContinue || onRetry));
  // Said under the turn where the thread starts with a model or moves to another, and where the turn has no details to
  // hold it; otherwise it is in the turn's details. A running turn's model is in the run strip.
  const modelLine = !!r && !!recipient && (modelChanged || (!reply && !(m.activities ?? []).length));
  return (
    <div className="msg-ai" aria-busy={chatBusy(live, waitingHere)} data-message-id={m.id} data-run-id={m.runId}>
      <span className="sr-only">AI: </span>
      {!r && taken.length > 0 && <Steps items={taken} waiting={waitingHere} recent={4} />}
      {!r && m.text && (
        <div className="text">
          <Md text={m.text} />
        </div>
      )}
      {/* Getting started is said in the run strip, the one place a run's progress is shown. */}
      {!r && answers}
      {/* A finished turn that changed nothing is its answer; any other is one card that leads with its result. What was
          asked and answered on the way sits inside either. */}
      {r && reply && (
        <Reply m={m} recipient={modelLine ? null : recipient} latest={latest} canCompose={canCompose}>
          {answers.length > 0 ? answers : null}
        </Reply>
      )}
      {r && !reply && (
        <ResultCard m={m} recipient={modelLine ? null : recipient} undoable={undoable} reviewEntry={reviewEntry} latest={latest} canCompose={canCompose} onUndo={onUndo} onReview={onReview} onContinue={onContinue && (() => onContinue(m.id))} onRetry={onRetry && (() => onRetry(m.id))} continueNote={continueNote} continueLabel={continueLabel}>
          {answers.length > 0 ? answers : null}
        </ResultCard>
      )}
      {modelLine && recipient && (
        <div className="turn-model">
          <Cpu aria-hidden="true" />
          <Tooltip label={fullModelId(recipient)}>
            <span>
              <span className="sr-only">{r && !recipient.unanswered ? 'Handled by ' : 'Sent to '}</span>
              {turnModelText(recipient)}
            </span>
          </Tooltip>
        </div>
      )}
    </div>
  );
});

/**
 * Open a located place where it is now: a component's field on its page, selected in the Inspector with the list item
 * open and the field focused; anything else where the editor edits it. Nothing in the site changes. A place that has
 * gone is said so, and nothing moves.
 */
export function openLocation(l: FieldLocation) {
  const s = getState();
  const st = s.snapshot?.state;
  if (!st || !s.snapshot) return;
  const target = locationTarget(st, s.pageId, l);
  if ('error' in target) return toast(target.error, 'info');
  if ('destination' in target) return openEditorDestination(target.destination);
  const d = l.destination;
  if (d.kind !== 'prop') return;
  selectPage(target.pageId);
  setState({
    selection: target.selection,
    mode: 'edit',
    rightTab: 'inspect',
    dockOpen: true,
    inspectorFocus: inspectorFocusRequest({ opening: s.snapshot.workspaceKey, owner: target.selection.owner, nodeId: d.nodeId, prop: d.prop, ...(d.itemId !== undefined ? { itemId: d.itemId, field: d.field } : d.field !== undefined ? { field: d.field } : {}), label: l.path.at(-1) ?? 'That field' })
  });
}

/** The latest change opened from a result card: one that waits for the open entry to save gives way to a newer click. */
let changeOpening = 0;

/**
 * Show a change: its page, a collection's layout on the canvas or a component in Component Studio (each at the
 * element when it is still there), an entry in the post writer, a collection's entries in Content, or a section of
 * Site styles, Assets or Site settings' Project group.
 */
export function openChange(c: ChatChange) {
  const snap = getState().snapshot;
  if (!snap) return;
  const target = changeTarget(snap.state, getState().pageId, c);
  if (!target) return;
  if ('error' in target) return toast(target.error, 'info');
  const seq = ++changeOpening;
  if ('view' in target) {
    openChangeView(target.view, snap.workspaceKey);
    if (target.note) toast(target.note, 'info');
    return;
  }
  // A newer click, another project, or a choice made in Content while the open entry saved: that stands instead.
  const { post, contentCollection } = getState();
  const choices = contentChoiceCount();
  const still = () => {
    const now = getState();
    return seq === changeOpening && choices === contentChoiceCount() && now.snapshot?.workspaceKey === snap.workspaceKey && now.post === post && now.contentCollection === contentCollection;
  };
  if ('entry' in target) return openFromChat({ kind: 'entry', ...target.entry }, still);
  if ('collectionId' in target) return void openCollectionList(target.collectionId, still);
  if ('owner' in target) {
    // An element is selected where it is, as a Project health finding opens one; else the layout or component itself.
    if (target.selection) openEditorDestination({ kind: 'element', owner: target.owner, nodeId: target.selection.nodeId });
    else if (target.owner.kind === 'template') openLayout(target.owner.id);
    else if (target.owner.kind === 'archive') showArchiveLayout(target.owner.id);
    else openComponentStudio(target.owner.id);
  } else {
    // The element changed, or the page itself when the change was to the page or the element has gone.
    selectPage(target.pageId, target.selection);
  }
  if (target.note) toast(target.note, 'info');
}

/**
 * Put a request back in the composer of the conversation it was written in, with its own target, mode, images and
 * text files, to edit and send again. Anything else in the box is replaced only once the author agrees (`confirmBody`
 * says what comes back). `asEdit` puts it back as an edit whatever it was sent as: a question whose answer said the
 * request needs Developer mode is asked again as an edit once it is on (#2049). True once it is back.
 */
/** Attaches of a copied component waiting on the app to take its Copy (#3476): the message they are for waits too. */
let attachingCopy = 0;
const ATTACHING_COPY = 'The copied component is still being attached. Try again once it shows under your message.';

async function putBackRequest(conversationId: string, request: Pick<ChatMessage, 'text' | 'context'> | undefined, confirmBody: string, asEdit = false): Promise<boolean> {
  if (attachingCopy) return (toast(ATTACHING_COPY, 'info'), false);
  const conv = getState().conversation;
  if (!conv || conv.id !== conversationId) return false;
  const typed = draftFor(getState().chatDrafts, conv.id).trim();
  const original = request?.text;
  // The request's images come back with it, whether or not they are still in Assets: a missing one is shown so.
  const originalImages = Array.isArray(request?.context?.assetIds) ? request.context.assetIds.filter((id): id is string => typeof id === 'string') : [];
  const attached = imagesFor(getState().chatImages, conv.id);
  // Its text files come back too, as they were when it was sent (#1925).
  const originalFiles = Array.isArray(request?.context?.textFiles) ? request.context.textFiles.flatMap((f) => readTextFile(f) ?? []) : [];
  const attachedFiles = textFilesFor(getState().chatTextFiles, conv.id);
  const filesKey = (list: readonly { id: string }[]) => list.map((f) => f.id).join('\n');
  // And the copied component it was sent with (#3476).
  const originalCopy = request?.context?.copiedComponent && typeof request.context.copiedComponent.definitionId === 'string' ? request.context.copiedComponent : null;
  const attachedCopyNow = attachedCopyFor(getState().chatCopiedComponent, conv.id);
  const otherImages = (attached.length > 0 && attached.join('\n') !== originalImages.join('\n')) || (attachedFiles.length > 0 && filesKey(attachedFiles) !== filesKey(originalFiles)) || (!!attachedCopyNow && attachedCopyNow.definitionId !== originalCopy?.definitionId);
  // Never discard something the user is writing without asking.
  if ((typed && typed !== original?.trim()) || otherImages) {
    const ok = await confirmDialog({
      title: 'Replace your draft?',
      body: confirmBody,
      details: [
        { kind: 'lose', text: typed && typed !== original?.trim() ? (otherImages ? 'The message you’re writing now, and what’s attached to it, are replaced.' : 'The message you’re writing now is replaced.') : 'What’s attached to your message now is replaced.' },
        { kind: 'final', text: 'What’s replaced can’t be brought back.' }
      ],
      confirmLabel: 'Replace draft',
      tone: 'caution',
      icon: 'replace'
    });
    // The request goes back into the conversation it came from, and only while that one is still open.
    if (ok !== true || getState().conversation?.id !== conv.id) return false;
  }
  const user = request;
  if (user) {
    // Retry with the original target: same page, same component edited everywhere and same selection, not
    // whatever is selected now. Each is checked against the project as it is now; a target that has since been
    // deleted is dropped rather than restored, and the note below asks for a new one.
    const ctx = user.context;
    const s = getState();
    const st = s.snapshot?.state;
    const view = st ? retryView(st, ctx, { pageId: s.pageId, definitionMode: s.definitionMode }) : null;
    // A request about a post goes back to that post, in the writer, before the request goes back into the box: one the
    // writer cannot leave yet (text it could not save) stays open, and the box keeps what it holds.
    if (view?.post && !(await openPost(view.post.collectionId, view.post.entryId))) return false;
    // Only into the conversation it came from, still open after the post's text was saved.
    if (getState().conversation?.id !== conv.id) return false;
    // Nor while a copied component the author attached meanwhile is still being taken (#3476).
    if (attachingCopy) return (toast(ATTACHING_COPY, 'info'), false);
    // Anything written into the box while the open post was saving is the author's own: it is never replaced unasked.
    if (view?.post && (draftFor(getState().chatDrafts, conv.id).trim() !== typed || imagesFor(getState().chatImages, conv.id).join('\n') !== attached.join('\n') || filesKey(textFilesFor(getState().chatTextFiles, conv.id)) !== filesKey(attachedFiles) || attachedCopyFor(getState().chatCopiedComponent, conv.id)?.definitionId !== attachedCopyNow?.definitionId)) {
      const nowState = getState().snapshot?.state;
      const openCol = nowState && Object.hasOwn(nowState.collections ?? {}, view.post.collectionId) ? nowState.collections[view.post.collectionId] : undefined;
      const openNoun = openCol ? entryNounLower(openCol) : inSentence(postEntryNoun(ctx?.post, nowState));
      return (toast(`The ${openNoun} is open. What you wrote meanwhile is kept, so the earlier request was not put back.`, 'info'), false);
    }
    // A request about a page leaves the Posts workspace or the SEO view, and a collection's layout behind it, whose
    // post, view or layout would otherwise stay in front of the page it is about. A request about a layout goes back
    // to that layout, in Edit, so the request put back is about it again (#679).
    const covering = activeWorkspace(getState());
    const previewing = postWorkspace(getState()) === 'preview';
    // One from the SEO view's Overview or an archive goes back to the view, on what it showed (#1962): an archive the
    // view no longer lists (its entries unpublished since) is said to have gone, and the view opens on its Overview. A
    // window with room for one panel keeps Chat, where the request goes back, with the view's list hidden (#2886).
    const seoSubjectBack = view?.seo?.subject && st && seoDocument(st, view.seo.subject) ? view.seo.subject : null;
    const seoGone = !!view?.seo?.subject && !seoSubjectBack ? `The ${seoViewName(ctx?.seo)} archive` : null;
    const onePanel = compactSidePanels(window.innerWidth) && !getState().leftTab;
    const backToSeo = view?.seo ? { ...(onePanel ? { workspace: 'seo' as const } : { leftTab: 'seo' as const }), seoSubject: seoSubjectBack, ...(previewing ? { mode: 'edit' as const } : {}) } : null;
    // Leaving a workspace whose list is hidden in such a window keeps Chat too: the sidebar stays hidden.
    const leaveWorkspace = !getState().workspace ? {} : onePanel ? { workspace: null } : { leftTab: 'pages' as const };
    const leavePosts = backToSeo ? backToSeo : ctx?.post === undefined && covering ? { ...leaveWorkspace, ...(previewing ? { mode: 'edit' as const } : {}) } : {};
    const layout = view?.template ? { templateMode: view.template, mode: 'edit' as const } : getState().templateMode && ctx?.post === undefined && !view?.definitionMode ? { templateMode: null } : {};
    // Images still being added to the draft this replaces were for that draft, not this one.
    retargetDrops(conv.id, null);
    setState({
      ...leavePosts,
      ...layout,
      chatDrafts: withDraft(getState().chatDrafts, conv.id, user.text),
      chatImages: withImages(getState().chatImages, conv.id, originalImages),
      chatTextFiles: withTextFiles(getState().chatTextFiles, conv.id, originalFiles),
      // The copied component it was sent with (#3476), by the ID it named then.
      chatCopiedComponent: withAttachedCopy(getState().chatCopiedComponent, conv.id, originalCopy),
      // Editing a component everywhere happens in Edit, never in Preview.
      ...(view ? { ...(view.pageId ? { pageId: view.pageId } : {}), definitionMode: view.definitionMode, ...(view.definitionMode ? { mode: 'edit' as const } : {}) } : {}),
      selection: view?.selection ?? null,
      // With the layers it was sent about together with it (#2064).
      layerSet: view?.layerSet ?? null,
      // As far as it reached when it was sent: its element, its page, or the whole site. A question says no scope, so one
      // put back as an edit keeps to its page rather than reaching the whole site unasked.
      chatContextEnabled: { page: true, scope: asEdit && ctx?.mode === 'ask' && ctx.scope === undefined && view?.scope === 'site' && view.pageId ? 'page' : (view?.scope ?? 'selection') },
      // Whole site, as it was chosen with its post, layout or component design open (#1961).
      chatTargetSite: view?.targetSite ?? null,
      // Tried again as it was sent: a question stays a question, unless it goes back as an edit.
      chatMode: ctx?.mode === 'ask' && !asEdit ? 'ask' : 'edit'
    });
    // Kept with the draft it comes back with, so reopening the project cannot send it the other way.
    saveLocal({ chatMode: ctx?.mode === 'ask' && !asEdit ? 'ask' : 'edit' });
    const missing = view?.missing ?? seoGone;
    if (missing) toast(`${missing} is no longer in the site. Choose what to change, then send again.`, 'info');
  }
  requestAnimationFrame(() => {
    const ta = document.querySelector<HTMLTextAreaElement>('.composer textarea');
    sizeToFit(ta);
    ta?.focus();
  });
  return true;
}

/** Put a turn's request back in the message box, on what it was sent about, to edit and send again (see putBackRequest). */
async function putRequestBack(m: ChatMessage, asEdit = false) {
  const conv = getState().conversation;
  if (!conv) return;
  const request = conv.messages[conv.messages.findIndex((x) => x.id === m.id) - 1];
  await putBackRequest(conv.id, request, 'The original request goes back into the message box, so you can edit it and try again.', asEdit);
}

function ResultCard({
  m,
  recipient,
  undoable,
  reviewEntry,
  latest,
  canCompose,
  onUndo,
  onReview,
  onContinue,
  onRetry,
  continueNote,
  continueLabel,
  children
}: {
  m: ChatMessage;
  /** The model the turn went to, said in its steps when it is not said under the turn. */
  recipient?: TurnModel | null;
  undoable: boolean;
  reviewEntry?: string;
  latest: boolean;
  canCompose: boolean;
  onUndo: (runId: string) => void;
  onReview: (entryId: string) => void;
  onContinue?: () => void;
  onRetry?: () => void;
  /** The note Continue and Try again are read with: what goes with them, when that is news to the model. */
  continueNote?: string;
  /** Continue's words, when the request it carries on reaches further than the composer does now. */
  continueLabel?: string;
  children?: ReactNode;
}) {
  const history = useStore((s) => s.snapshot?.history);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  // The turn as it was said, and where its change stands now: History's to say, however it was undone or redone.
  const turn = turnState(m, history)!;
  /** The turn's History step, when it changed components in place: they are pictured before and after it (#3477). */
  const pictured = picturedEntryId(m, history);
  const r = turn.result;
  const devMode = useStore((s) => !!s.settings?.developerMode);
  const [open, setOpen] = useState(false);
  const stepsId = useId();
  /** Project history holds the turn's change as undone now, from chat, the toolbar or History alike (issue 276). */
  const reverted = turn.standing === 'undone';
  const resultText = summaryOf({ ...r, summary: summaryNow(turn) });
  // Only the conversation's latest turn is ever continued, so only it is told how. Its Undo turn going once later
  // changes came after it is said too, beside the way to review it (issue 164).
  const note = standingNote(m, history, latest) ?? reviewNote(m, history, latest, !!reviewEntry);
  const reviewId = useId();
  const head = turn.undoneEarlier ? { icon: <RotateCcw />, label: 'Undone earlier' } : outcome(r);
  const steps = m.activities ?? [];
  const stopped = r.status === 'cancelled';
  /** The run's own changes were rolled back as it ended. */
  const failedOrStopped = r.status === 'failed' || r.status === 'cancelled';
  // A turn undone from project history keeps its record, with its changes listed as undone.
  const undone = failedOrStopped || reverted;
  /** The turn's own changes: a History step it took for the author (#2012) stays in History when they are undone. */
  const ownChanges = turnOwnChanges(r.changes);
  // Only the latest turn asks for a repair: once a later request has gone through, the setup it named works again.
  const repair = latest ? r.repair : undefined;
  // A rejected key, or an account with no credit, is the failed turn's provider's, whatever is chosen now.
  const failedProvider = turnRecipient(m)?.provider;
  const billingUrl = repair === 'billing' && failedProvider && failedProvider !== 'local' ? PROVIDER_BILLING_URLS[failedProvider] : undefined;
  const openAiSettings = () => setState({ modal: { kind: 'settings', tab: 'ai', ...(failedProvider ? { provider: failedProvider } : {}) } });
  const { issues, unverified, passes } = checksOf(r);
  const locations = storedLocations(r.locations);
  /** The client review edition the turn captured (#1984), offered to be saved however its changes ended. */
  const edition = typeof r.reviewEdition?.editionId === 'string' ? r.reviewEdition.editionId : null;
  /** The files the turn made (#1926): kept however its changes ended, so offered whatever became of them. */
  const files = storedGeneratedFiles(r.files);
  const [showReport, setShowReport] = useState(false);
  // What the final checks found, said beside the outcome so a finished turn never reads cleaner than it was.
  // Once project history holds a turn as undone, that is its outcome; what it reported stays below as its record. Its
  // check counts are left off the header, since they describe changes that are no longer there.
  const shown = reverted ? { icon: <RotateCcw />, label: 'Undone · its changes were reverted' } : head;
  const qualifiers = (
    reverted
      ? []
      : [
          issues.length ? { key: 'issue', text: `${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}` } : null,
          unverified.length ? { key: 'unverified', text: `${unverified.length} not checked` } : null
        ]
  ).filter((q): q is { key: string; text: string } => !!q);
  // An older turn that went cleanly and offers nothing to do steps back, so a long thread scans faster: its routine
  // passed checks move into its steps.
  const settled = !latest && !reverted && (r.status === 'completed' || r.status === 'no-changes') && !r.incomplete && !issues.length && !unverified.length && !undoable && !onContinue;
  // An older stopped or undone turn is history too: it keeps its retry, on the same quiet card.
  const quiet = settled || (!latest && ((failedOrStopped && !repair) || reverted));
  // Passed checks are routine: they are counted on the card's last row and listed with its steps.
  const passedText = passes.length ? `${passes.length} ${passes.length === 1 ? 'check' : 'checks'} passed` : '';
  // A failed, stopped or undone turn can be tried again from its original request, while there is a composer to write in.
  // Not beside Open billing: rewording the request cannot add credit, and Try again sends it once there is some.
  const retryable = (failedOrStopped || reverted) && canCompose && !billingUrl;
  const retry = () => putRequestBack(m);
  // Copy is for what the AI wrote: not the app's own words for a request stopped before it said anything, and not an
  // undone turn's report until it is opened.
  const stockStop = r.status === 'cancelled' && /^stopped\.?$/i.test(r.summary.trim());
  const copyable = !!resultText.trim() && !stockStop && (!reverted || showReport);
  // An older card whose only way on is to try again keeps that on its last row, quietly, rather than a footer of its own.
  const inlineRetry = quiet && retryable && !(r.canUndo && undoable) && !reviewEntry && !repair && !onContinue && !onRetry && !edition;
  return (
    <div className={`result-card ${r.status}${quiet ? ' settled' : ''}${reverted ? ' reverted' : ''}`}>
      <div className="result-head">
        <span className="result-icon" aria-hidden="true">
          {shown.icon}
        </span>
        <span className="result-heading">
          <span className="result-title">{shown.label}</span>
          {qualifiers.length > 0 && (
            <span className="result-qualifiers">
              {qualifiers.map((q, i) => (
                <span key={q.key} className={`result-qualifier ${q.key}`}>
                  {i > 0 && <span aria-hidden="true"> · </span>}
                  <span className="sr-only">, </span>
                  {q.key === 'issue' && <TriangleAlert aria-hidden="true" />}
                  {q.text}
                </span>
              ))}
            </span>
          )}
        </span>
      </div>
      <div className="result-body">
        {/* Undone: what was reverted leads, and what the turn reported at the time is kept one click away, so an old
            success or warning is never read as describing the site now. */}
        {reverted && (
          <>
            {ownChanges.length > 0 && (
              <div className="result-section">
                <span className="result-label">Reverted</span>
                <ul aria-label="Changes that were reverted">
                  {ownChanges.map((c, i) => (
                    <li key={i} className="faint">
                      {changeText(c).label}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {/* Whether it can still be continued is about the site now, so it is not tucked away with the old report. */}
            {note && <p id={reviewId} className="result-standing">{note}</p>}
            <button className="checks-toggle report-toggle" aria-expanded={showReport} onClick={() => setShowReport(!showReport)}>
              Before the undo
              <ChevronDown aria-hidden="true" />
            </button>
          </>
        )}
        {(!reverted || showReport) && (
        <>
        <div className="result-summary">
          <Md text={resultText} />
        </div>
        {!reverted && note && <p id={reviewId} className="result-standing">{note}</p>}
        {locations.length > 0 && <Locations list={locations} />}
        {issues.length + unverified.length > 0 && (
          <ul className="checks" aria-label="Checks that need attention">
            {/* Anything that needs attention comes before the list of changes. */}
            {issues.map((v, i) => (
              <li key={`i${i}`} className="issue">
                <TriangleAlert aria-hidden="true" />
                <span>
                  <span className="sr-only">Issue: </span>
                  {v}
                </span>
              </li>
            ))}
            {/* A check that could not run says nothing about the site, so it is not counted as a problem or a pass. */}
            {unverified.map((v, i) => (
              <li key={`u${i}`} className="unverified">
                <CircleHelp aria-hidden="true" />
                <span>
                  <span className="sr-only">Not checked: </span>
                  {v}
                </span>
              </li>
            ))}
          </ul>
        )}
        {r.changes.length > 0 &&
          !reverted &&
          (undone && ownChanges.length > 0 ? (
            <div className="result-section">
              <span className="result-label">Undone</span>
              <ul aria-label="Changes that were undone">
                {ownChanges.map((c, i) => (
                  <li key={i} className="faint">
                    {changeText(c).label}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="result-section">
            {/* A conflicted turn kept its changes for the author: they are what to review, so they are labelled that way.
                Every other list is labelled too, so a change that can't be opened still reads as one, not as prose. */}
            <span className="result-label">{r.status === 'conflicted' ? 'Changes kept' : 'Changes'}</span>
            <ul className="changes" aria-label={r.status === 'conflicted' ? 'Changes kept for your review' : 'Changes'}>
              {r.changes.map((c, i) => {
                const { label, operations } = changeText(c);
                return (
                  <li key={i}>
                    {/* A change that can be shown is a row that goes there, marked with the way; one that can't is its words. */}
                    {canOpen(c) ? (
                      <button className="change-link" onClick={() => openChange(c)}>
                        <span className="change-label">{label}</span>
                        <ChevronRight className="change-go" aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="change-label">{label}</span>
                    )}
                    {/* Technical detail: the operations behind the change, for people working on the site's code. */}
                    {devMode && operations.length > 0 && (
                      <code className="change-ops">
                        <span className="sr-only">Operations: </span>
                        {operations.join(', ')}
                      </code>
                    )}
                  </li>
                );
              })}
            </ul>
            {/* Kept changes with no History entry to review them in are reviewed where they are. */}
            {r.status === 'conflicted' && !reviewEntry && r.changes.some(canOpen) && <p className="result-hint">Open a change to check it on the page.</p>}
            </div>
          ))}
        {/* The components the turn changed, as they looked before it and after it (#3477). */}
        {pictured && workspaceKey && <TurnPictures entryId={pictured} workspaceKey={workspaceKey} load={api.project.aiTurnCaptures} />}
        </>
        )}
        {files.length > 0 && <GeneratedFiles files={files} />}
        {children && <div className="result-answers">{children}</div>}
        {/* The same last row as an answer's: its steps to the left, Copy to the right. What it did opens under it. */}
        {(steps.length > 0 || passes.length > 0 || copyable || inlineRetry) && (
          <div className="turn-foot">
            {(steps.length > 0 || passes.length > 0) && (
              <button className="reply-toggle" aria-expanded={open} aria-controls={stepsId} onClick={() => setOpen(!open)}>
                <span className="reply-label">
                  {[passedText, steps.length ? `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}` : ''].filter(Boolean).join(' · ')}
                </span>
                <ChevronDown className="caret" aria-hidden="true" />
              </button>
            )}
            {inlineRetry && (
              <button className="btn btn-sm btn-ghost turn-retry" onClick={() => void retry()}>
                <Pencil /> Edit and try again
              </button>
            )}
            {r.usage && devMode && <TokenCount usage={r.usage} />}
            {copyable && <CopyText text={resultText} what="summary" className="reply-copy" compact />}
          </div>
        )}
        {open && (
          <div id={stepsId} className="reply-details">
            {steps.length > 0 && <Steps items={steps} stopped={stopped} failed={r.status === 'failed'} />}
            {/* The row's two counts, apart: the checks that passed are labelled under the steps, not run on from them. */}
            {passes.length > 0 && steps.length > 0 && (
              <span className="result-label" aria-hidden="true">
                Checks passed
              </span>
            )}
            {passes.length > 0 && (
              <ul className="checks" aria-label="Checks passed">
                {passes.map((v, i) => (
                  <li key={i}>
                    <Check aria-hidden="true" />
                    <span>{v}</span>
                  </li>
                ))}
              </ul>
            )}
            {recipient && <HandledBy recipient={recipient} />}
          </div>
        )}
      </div>
      {/* A turn the foot already offers to edit and try again puts its request back from there alone. */}
      {latest && r.needs === 'developer-mode' && <DeveloperModeOffer question={!!r.ask} onRetry={canCompose && !retryable ? () => void putRequestBack(m, true) : undefined} />}
      {/* Retrying puts the request back in the composer, so it is offered only while there is one to write in. */}
      {!inlineRetry && ((r.canUndo && undoable) || reviewEntry || retryable || repair || onContinue || onRetry || edition) && (
        <div className="result-foot">
          {edition && <SaveReviewSheet editionId={edition} />}
          {onContinue && (
            // Continue sends a new message at once: what goes with it, when that is news to the model, is read with it.
            <button className="btn btn-sm btn-primary" onClick={onContinue} aria-describedby={continueNote}>
              <Play /> {continueLabel ?? 'Continue'}
            </button>
          )}
          {repair === 'key' && (
            <button className="btn btn-sm btn-primary" onClick={openAiSettings}>
              <KeyRound /> Update API key
            </button>
          )}
          {billingUrl && (
            <button className="btn btn-sm btn-primary" onClick={() => void api.app.openExternal(billingUrl)}>
              <ExternalLink /> Open billing
            </button>
          )}
          {repair === 'settings' && (
            <button className="btn btn-sm btn-primary" onClick={openAiSettings}>
              <Settings2 /> Open AI settings
            </button>
          )}
          {/* The same request again, once the setup is fixed: nothing to retype. It too is sent at once, so it is read
              with the same note as Continue. */}
          {onRetry && (
            <button className="btn btn-sm" onClick={onRetry} aria-describedby={continueNote}>
              <RefreshCw /> Try again
            </button>
          )}
          {r.canUndo && undoable && (
            <button className="btn btn-sm" onClick={() => onUndo(m.runId!)}>
              <RotateCcw /> Undo turn
            </button>
          )}
          {/* An earlier turn is reviewed in History: what it changed, what came after it, and the safe way to undo it. */}
          {reviewEntry && (
            <button className="btn btn-sm" onClick={() => onReview(reviewEntry)} aria-describedby={note ? reviewId : undefined}>
              <History /> Review in history
            </button>
          )}
          {retryable && (
            <button className="btn btn-sm" onClick={() => void retry()}>
              <Pencil /> Edit and try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}

