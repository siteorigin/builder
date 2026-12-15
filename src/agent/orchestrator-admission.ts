/**
 * What a message must be before it is admitted (Orchestrator.send): readable, about something the project still has, and
 * carrying only what its kind of request may. Nothing here waits, so send stays in one tick between its own awaits.
 */
import { CHAT_EDIT_SCOPES, type ChatContext, type ChatMessage } from '@shared/api';
import { linkableIndexes, type ArchiveTerm } from '@shared/archives';
import { seoArchive } from './seo-view-context';
import { entryLabel, inSentence, isArchiveGrouping, postEntryNoun, withArticle } from '@shared/collections';
import { newId } from '@shared/ids';
import { canCarryOn, turnState } from '@shared/turns';
import { rebuildRefusal } from '@engine/theme-rebuild';
import { themeDefinition } from '@engine/install';
import { messagePins, messageScreenshots, pinsBelong } from './screenshots';
import { MAX_CHAT_SCREENSHOTS, readScreenshots } from '@shared/chat-screenshots';
import { MAX_PIN_BATCH, readSentPins } from '@shared/comment-pins';
import { checkTextFiles } from '@shared/chat-text-files';
import { readCopiedComponent } from './copied-component';
import { MAX_CODE_DRAFT_CHARS, mentionSpans, readMentions } from '@shared/chat-mentions';
import { layoutLabel, liveEntry, liveLayout, selectionGroupProblem } from './scope';
import { contentModeOn } from '@pipeline/content-mode';
import { CONTINUE } from '@shared/chat-route';
import { readRecipient } from '@shared/turn-model';
import type { RunDelegation, RunSession } from './orchestrator-shared';
import { attachedImages, readableComponent, readableSelection } from './orchestrator-prompts';

/** Why a message is turned away. */
type Refusal = { ok: false; message: string };

/** What a message carries besides its words and target, as checked. */
type RequestParts = {
  ok: true;
  mentions: Exclude<ReturnType<typeof readMentions>, null>;
  copiedComponent: Exclude<ReturnType<typeof readCopiedComponent>, null>;
  /** The model the message was written for, as the composer named it. */
  intended: ReturnType<typeof readRecipient>;
  attached: Exclude<ReturnType<typeof attachedImages>, { error: string }>;
  texts: Exclude<ReturnType<typeof checkTextFiles>, { error: string }>;
  pins: Exclude<ReturnType<typeof readSentPins>, null> | undefined;
  screenshots: ReturnType<typeof readScreenshots>;
};

/** Why a message can't be read as a request of its kind, or chooses what it may not: null when it can go on. */
export function shapeRefusal(
  text: string,
  context: ChatContext,
  session: RunSession,
  delegation: RunDelegation | undefined,
  recipient: unknown
): Refusal | null {
  // A collaborator's request is an edit of the page, the selection or the whole site it sent, or a question about the
  // page or selection, which has no scope, and goes to whichever model the host's Settings choose: it names no model,
  // component, post, layout or images of its own.
  const delegatedShape =
    context?.mode === 'ask' ? context.scope === undefined : context?.mode === 'edit' && CHAT_EDIT_SCOPES.includes(context.scope as never);
  if (
    delegation &&
    (!delegatedShape ||
      recipient !== undefined ||
      context.component ||
      context.post ||
      context.template ||
      context.task ||
      context.assetIds?.length ||
      context.screenshots !== undefined ||
      context.pins !== undefined ||
      context.mentions !== undefined ||
      context.copiedComponent !== undefined)
  )
    return { ok: false, message: 'That request could not be read.' };
  // The message comes from the renderer: one that cannot be read never joins the conversation (nor starts a run that
  // could not name what it may change).
  if (
    typeof text !== 'string' ||
    !context ||
    typeof context !== 'object' ||
    Array.isArray(context) ||
    !readableSelection(context.selection) ||
    !readableComponent(context.component)
  )
    return { ok: false, message: 'Your message could not be read. Try sending it again.' };
  // A chosen scope is one the composer offers an edit on a page: a selection request has its selection, a page or
  // site request has none, and a page request is about a page the project still has (never another in its place).
  // An element chosen on a page is that page's own, or the shared header's or footer's: never another page, nor a
  // component's design (which is edited everywhere, with its own context). The whole site may also be chosen with a
  // post, a layout or a component's design open (#1961): it is then what "this" means, and nothing is selected.
  if (context.scope !== undefined) {
    const scope = context.scope as unknown;
    const selected = context.selection?.owner;
    if (
      !CHAT_EDIT_SCOPES.includes(scope as never) ||
      (context.component && (scope !== 'site' || context.selection)) ||
      (context.mode !== undefined && context.mode !== 'edit') ||
      (scope === 'selection') !== !!context.selection ||
      typeof context.pageId !== 'string' ||
      typeof context.pageTitle !== 'string' ||
      (selected && !(selected.kind === 'shell' || (selected.kind === 'page' && selected.id === context.pageId)))
    )
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    if (scope === 'page' && !Object.hasOwn(session.state.pages, context.pageId))
      return {
        ok: false,
        message: `${context.pageTitle || 'That page'} is no longer in the site. Choose what to change, then send again.`
      };
  }
  return null;
}

/** Why what the request is about (selected layers, a post, a layout, a listing, an SEO view, a rebuild) can't be taken. */
export function targetRefusal(context: ChatContext, session: RunSession): Refusal | null {
  // Layers selected together (#2064) are whole layers beside the selection, in one list of its page or design, as the
  // author saw them: one gone or moved since is not guessed past, as it would change what the request is about.
  if (context.additionalSelections !== undefined) {
    // Bound to what the request is about: the component edited everywhere, or the request's own page.
    const owner = context.selection?.owner;
    const bound = context.component
      ? owner?.kind === 'component' && owner.id === context.component.id
      : owner?.kind === 'page' && owner.id === context.pageId;
    const problem =
      (context.scope !== undefined && context.scope !== 'selection') || !bound
        ? 'unreadable'
        : selectionGroupProblem(session.state, context.selection, context.additionalSelections);
    if (problem === 'unreadable') return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    if (problem === 'gone')
      return { ok: false, message: 'Some of the selected layers are no longer where they were. Choose what to change, then send again.' };
  }
  // A request about a post names it alone: the post the author had open, which its collection still has. It carries no
  // selection, component or scope, so nothing on the page under the writer can be taken for its target.
  if (context.post !== undefined) {
    const post = context.post as unknown as Record<string, unknown> | null;
    if (
      !post ||
      typeof post !== 'object' ||
      Array.isArray(post) ||
      typeof post.collectionId !== 'string' ||
      typeof post.entryId !== 'string' ||
      typeof post.title !== 'string' ||
      (post.noun !== undefined && typeof post.noun !== 'string') ||
      context.component ||
      context.selection ||
      (context.scope !== undefined && context.scope !== 'site')
    )
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    if (!liveEntry(session.state, post.collectionId, post.entryId)) {
      const noun = postEntryNoun(post, session.state);
      const label = entryLabel(post.title, noun);
      return {
        ok: false,
        message: `${label[0].toUpperCase()}${label.slice(1)} is no longer in the site. Open ${withArticle(inSentence(noun))}, then send again.`
      };
    }
  }
  // A request about a collection's layout names it alone: the layout open on the canvas, which its collection still
  // has. It carries no selection, component, post or scope, so the page behind it is never its target.
  if (context.template !== undefined) {
    const t = context.template as unknown as Record<string, unknown> | null;
    if (
      !t ||
      typeof t !== 'object' ||
      Array.isArray(t) ||
      typeof t.collectionId !== 'string' ||
      typeof t.name !== 'string' ||
      (t.archive !== undefined && t.archive !== true) ||
      (t.entryId !== undefined && typeof t.entryId !== 'string') ||
      context.component ||
      context.selection ||
      context.post ||
      (context.scope !== undefined && context.scope !== 'site')
    )
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    const owner = { kind: t.archive ? ('archive' as const) : ('template' as const), id: t.collectionId };
    if (!liveLayout(session.state, owner)) {
      const label = layoutLabel(session.state, owner);
      return {
        ok: false,
        message: `${label[0].toUpperCase()}${label.slice(1)} is no longer in the site. Open it again, or a page, then send again.`
      };
    }
  }
  // A ready-made listing uses the collection's settings. It names no ordinary page, selection or editable layout.
  if (context.listing !== undefined) {
    const listing = context.listing;
    if (
      !listing ||
      typeof listing.collectionId !== 'string' ||
      typeof listing.name !== 'string' ||
      context.component ||
      context.selection ||
      context.post ||
      context.template ||
      context.seo ||
      context.task ||
      (context.mode === 'ask' ? context.scope !== undefined : context.scope !== 'site')
    )
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    if (!linkableIndexes(session.state).some((index) => index.id === listing.collectionId))
      return { ok: false, message: `The ${listing.name} index is no longer on the site. Choose a page, then send again.` };
  }
  // A request from the SEO view's Overview or an archive (#1962) reaches the whole site, or is a question: it carries no
  // selection, component, post or layout, and an archive is one the website still publishes.
  if (context.seo !== undefined) {
    const v = context.seo as unknown as Record<string, unknown> | null;
    const term = v?.term as Record<string, unknown> | undefined;
    const readable =
      !!v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      (v.view === 'overview' ||
        (v.view === 'archive' &&
          typeof v.collectionId === 'string' &&
          typeof v.title === 'string' &&
          (term === undefined || (!!term && typeof term === 'object' && isArchiveGrouping(term.taxonomy) && typeof term.id === 'string'))));
    if (
      !readable ||
      context.component ||
      context.selection ||
      context.post ||
      context.template ||
      context.task ||
      (context.mode === 'ask' ? context.scope !== undefined : context.scope !== 'site')
    )
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    if (v.view === 'archive' && !seoArchive(session.state, v.collectionId as string, term as ArchiveTerm | undefined))
      return {
        ok: false,
        message: `${(v.title as string) || 'That archive'} is no longer on the site. Choose something in the SEO list, then send again.`
      };
  }
  // Make it my own (#3478): an edit that names one theme code component to rebuild as a design of the author's own,
  // and nothing else (no selection, component, post, layout, archive or scope). One that can't be made their own is
  // refused with its reason before the request joins the conversation, so no model is asked.
  if (context.task !== undefined && context.task !== 'component' && context.task !== 'rebuild')
    return { ok: false, message: 'Your message could not be read. Try sending it again.' };
  if (context.task === 'rebuild' || context.rebuild !== undefined) {
    const r = context.rebuild as unknown as Record<string, unknown> | null | undefined;
    if (
      context.task !== 'rebuild' ||
      !r ||
      typeof r !== 'object' ||
      Array.isArray(r) ||
      typeof r.definitionId !== 'string' ||
      typeof r.name !== 'string' ||
      (context.mode !== undefined && context.mode !== 'edit') ||
      context.selection ||
      context.additionalSelections !== undefined ||
      context.component ||
      context.post ||
      context.template ||
      context.seo ||
      context.scope !== undefined
    )
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    const source = themeDefinition(session.state, r.definitionId);
    if (!source)
      return {
        ok: false,
        message: `${r.name ? `“${r.name}”` : 'That component'} is no longer in the site or its theme, so it can’t be made your own.`
      };
    const refused = rebuildRefusal(source);
    if (refused) return { ok: false, message: refused };
    if (contentModeOn(session.state))
      return {
        ok: false,
        message:
          'Content mode is on: the site’s design is protected, so no component can be made your own. The site’s owner can unlock design editing first.'
      };
  }
  return null;
}

/** What the message carries, each checked against the project as it is now, or why it is turned away. */
export function readParts(
  text: string,
  context: ChatContext,
  session: RunSession,
  delegation: RunDelegation | undefined,
  recipient: unknown
): RequestParts | Refusal {
  // The items the message names with `@` (#1999): read as IDs alone, and told to the AI as the project has them when it
  // runs. One that is gone by then is said to be removed, never refused: the words still say what the author meant.
  const mentions = readMentions(context.mentions);
  if (mentions === null) return { ok: false, message: 'Your message could not be read. Try sending it again.' };
  // Code added from the code editor (#4545) is carried in the words, within what such a message holds: a longer one is
  // refused whole, never cut.
  if (text.length > MAX_CODE_DRAFT_CHARS && mentionSpans(text).some((x) => x.mention.kind === 'code'))
    return {
      ok: false,
      message: `A message with code from the code editor can be up to ${MAX_CODE_DRAFT_CHARS.toLocaleString('en-US')} characters. Remove some code and send again.`
    };
  // The copied component the author attached (#3476): read as its ID alone, and told to the AI as the project has it
  // when it runs (one deleted by then is said to be removed). Only ever what the author attached, never the clipboard.
  const copiedComponent = readCopiedComponent(context.copiedComponent);
  if (copiedComponent === null) return { ok: false, message: 'Your message could not be read. Try sending it again.' };
  // The model the message was written for, as the composer named it; one that cannot be read is not guessed at.
  const intended = recipient === undefined ? null : readRecipient(recipient, { allowOnDevice: !delegation });
  if (recipient !== undefined && !intended) return { ok: false, message: 'Your message could not be read. Try sending it again.' };
  // Attached images are checked against the project as it is now, before the request joins the conversation.
  const attached = attachedImages(session.state, context.assetIds);
  if ('error' in attached) return { ok: false, message: attached.error };
  // So are its text files (#1925): each a whole, readable text file, within what a message carries.
  const texts = checkTextFiles(context.textFiles);
  if ('error' in texts) return { ok: false, message: texts.error };
  // And its comment pins (#4547), sent together from the canvas: each one the editor dropped, an edit of the page it
  // was sent from (or its shared header or footer), with its crop among the message's screenshots and its images among
  // those attached. A Send brings one crop for each pin, so such a message carries more screenshots than one written.
  const pins = context.pins === undefined ? undefined : readSentPins(context.pins);
  if (pins === null || (pins && !pinsBelong(pins, context, attached.images)))
    return { ok: false, message: 'Your message could not be read. Try sending it again.' };
  // And its canvas screenshots (#4538): each one the editor captured, at most as many as a message carries. Their
  // pictures are read from the project's private folder when the run starts.
  const screenshots = readScreenshots(context.screenshots, pins ? MAX_PIN_BATCH : MAX_CHAT_SCREENSHOTS);
  if (context.screenshots !== undefined && (!Array.isArray(context.screenshots) || screenshots.length !== context.screenshots.length))
    return { ok: false, message: 'Your message could not be read. Try sending it again.' };
  // Each pin's crop is one of them.
  if (pins?.some((p) => p.screenshotId !== undefined && !screenshots.some((x) => x.id === p.screenshotId)))
    return { ok: false, message: 'Your message could not be read. Try sending it again.' };
  return { ok: true, mentions, copiedComponent, intended, attached, texts, pins, screenshots };
}

/** The request as the conversation keeps it. */
export function requestMessageOf(text: string, context: ChatContext, parts: RequestParts): { userMsg: ChatMessage; stored: ChatContext } {
  const { mentions, copiedComponent, attached, texts, pins, screenshots } = parts;
  // The request keeps the IDs it was checked with, so "Continue" and "Edit and try again" carry the same images.
  const stored = structuredClone(context);
  if (attached.images.length) stored.assetIds = attached.images.map((i) => i.assetId);
  else delete stored.assetIds;
  // And the files as checked: their text is kept with the request alone, in the project's private conversation.
  if (texts.files.length) stored.textFiles = texts.files;
  else delete stored.textFiles;
  if (screenshots.length) stored.screenshots = screenshots;
  else delete stored.screenshots;
  if (pins) stored.pins = pins;
  else delete stored.pins;
  if (mentions?.length) stored.mentions = mentions;
  else delete stored.mentions;
  if (copiedComponent) stored.copiedComponent = copiedComponent;
  else delete stored.copiedComponent;
  const userMsg: ChatMessage = {
    id: newId('m'),
    role: 'user',
    text: text.trim(),
    time: new Date().toISOString(),
    context: stored,
    ...(attached.images.length ? { images: attached.images } : {})
  };
  return { userMsg, stored };
}

/** Gives a typed "continue" the screenshots and comment pins of the unfinished turn it carries on, in `stored`. */
export function carryCaptures(
  userMsg: ChatMessage,
  stored: ChatContext,
  context: ChatContext,
  { attached, pins, screenshots }: RequestParts,
  earlier: ChatMessage[],
  session: RunSession,
  delegation: RunDelegation | undefined
): void {
  // A typed "continue" that attached no screenshots and carries an unfinished turn on (as the run decides: an edit,
  // after a turn `canCarryOn`) brings that turn's request's screenshots (#4538), as the result card's Continue sends
  // them again: the model sees them once more, and routing sends it where they can be seen. Anything else that says
  // "continue" is a request of its own, with what it attached.
  if (!delegation && !screenshots.length && !pins && context.mode !== 'ask' && CONTINUE.test(userMsg.text)) {
    const turnAt = earlier.findLastIndex((m) => m.role === 'assistant');
    const asked = turnAt > 0 ? earlier[turnAt - 1] : undefined;
    if (asked?.role === 'user' && canCarryOn(turnState(earlier[turnAt], session.historyInfo()))) {
      // And its comment pins (#4547), whose crops those are, when this "continue" is an edit of the page they are on:
      // told to continue on another page, or with an element selected, it carries none of them, nor their crops. The
      // images a pin names go with it only as far as this request attached them.
      const kept = new Set(attached.images.map((i) => i.assetId));
      const carriedPins = messagePins(asked).map(({ assetIds, ...p }) => {
        const still = (assetIds ?? []).filter((id) => kept.has(id));
        return still.length ? { ...p, assetIds: still } : p;
      });
      if (!carriedPins.length || (asked.context?.pageId === context.pageId && pinsBelong(carriedPins, context, attached.images))) {
        const carried = messageScreenshots(asked);
        if (carried.length) stored.screenshots = carried;
        if (carriedPins.length) stored.pins = carriedPins;
      }
    }
  }
}
