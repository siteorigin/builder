import { type ChatContext, type ChatMessage, type ChatQuestion } from '@shared/api';
import { entryLabel, postEntryNoun } from '@shared/collections';
import { type ElementRef, type ProjectState } from '@shared/types';
import { refLabel, resolveRef } from '@shared/model';
import { selectsWholePlacement } from '@shared/part-selection';
import { layoutName, seoViewName, targetOf } from '../../lib/chatTarget';

/** The entry or collection layout a request was sent with open, as "Whole site, from …" names it. */
export function openFrom(ctx: ChatContext, state?: ProjectState): string | null {
  if (ctx.post && typeof ctx.post === 'object' && typeof ctx.post.title === 'string')
    return entryLabel(ctx.post.title, postEntryNoun(ctx.post, state));
  if (ctx.template && typeof ctx.template === 'object' && typeof ctx.template.collectionId === 'string')
    return `the ${layoutName(ctx.template)}`;
  return null;
}

/** Whether a sent edit was allowed the whole site: its caption, by the same rule, says "Whole site". */
export function reachesSite(m?: ChatMessage): boolean {
  return !!m?.context && m.context.mode !== 'ask' && scopeOf(m.context).startsWith('Whole site');
}

/**
 * What a sent request was allowed to change, as its caption and the run strip name it. An edit with no element
 * chosen reaches its page, or the whole site (as every one sent before the page could be chosen could), and says which
 * rather than naming only the page it started on.
 */
export function scopeOf(ctx?: ChatContext | null, state?: ProjectState): string {
  if (!ctx) return '';
  // Whole site, chosen with an entry, a layout or a component's design open (#1961), from what was open.
  if (ctx.mode !== 'ask' && ctx.scope === 'site' && !ctx.selection) {
    const from = openFrom(ctx, state) ?? (typeof ctx.component?.name === 'string' ? ctx.component.name : null);
    if (from) return `Whole site, from ${from}`;
  }
  // An entry's request reaches that entry alone, which its target names.
  if (ctx.post !== undefined)
    return ctx.post && typeof ctx.post === 'object' && typeof ctx.post.title === 'string'
      ? targetOf(ctx, state)
      : postEntryNoun(ctx.post, state);
  // So does a layout's.
  if (ctx.template && typeof ctx.template === 'object') return targetOf(ctx, state);
  if (typeof ctx.listing?.name === 'string') {
    const index = targetOf(ctx, state);
    return ctx.mode === 'ask' ? index : `Whole site, from the ${index}`;
  }
  // One sent from the SEO view's Overview or an archive reaches the whole site, from what the view showed (#1962).
  const seo = seoViewName(ctx.seo);
  if (seo) {
    const view = ctx.seo?.view === 'archive' ? `${seo} archive` : seo;
    return ctx.mode === 'ask' ? view : `Whole site, from the ${view}`;
  }
  const inComponent = typeof ctx.component?.name === 'string';
  if (ctx.mode !== 'ask' && !ctx.selectionLabel && !inComponent && ctx.pageTitle)
    return ctx.scope === 'page' ? `This page: ${ctx.pageTitle}` : `Whole site, from ${ctx.pageTitle}`;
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
    const def =
      placement?.kind === 'instance' && Object.hasOwn(state.components, placement.definitionId)
        ? state.components[placement.definitionId]
        : undefined;
    const nested = selection.instancePath.length > 1;
    return (
      !!def &&
      !selectsWholePlacement(def, {
        regionNodeId: selection.instancePath[1] ?? selection.nodeId,
        ...(!nested && selection.partId ? { partId: selection.partId } : {}),
        nested
      })
    );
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

/**
 * Said under a scope-widening question, and with it when it is announced: what allowing it does, and for how long
 * (#1412). A live-session guest's turn widens that turn alone: the host's own requests keep their scope. When the
 * question also offers one page alone (`Just Workshop`, #2611, #2904), the note says what each choice allows (#3179):
 * that page is allowed for this request only, and the conversation's scope stays as it was.
 */
export const widenNote = (
  conversation: { messages: ChatMessage[] } | null | undefined,
  question: Pick<ChatQuestion, 'choices'>,
  messageId: string
) => widenNoteFor(question, !!conversation?.messages.find((m) => m.id === messageId)?.guest);
/** What a guest's yes allows: that request alone reaches the whole site. Every widening yes starts "Yes", so the note
 * names the answer before what it does. */
const GUEST_WIDEN_NOTE = 'Yes lets this request change the whole site.';
const HOST_WIDEN_NOTE = 'Yes lets this request change the whole site, and later requests here start from Whole site until you narrow it.';
/** The page alone a widening question also offers, as its middle choice (orchestrator: yes, that page, no), if any. */
const singlePageOffered = (question: Pick<ChatQuestion, 'choices'>): string | null =>
  question.choices.length === 3 ? question.choices[1] : null;
/** The note under a widening question, for the host's own request or a guest's. */
export function widenNoteFor(question: Pick<ChatQuestion, 'choices'>, guest: boolean): string {
  const single = singlePageOffered(question);
  const whole = guest ? GUEST_WIDEN_NOTE : HOST_WIDEN_NOTE;
  return single ? `${whole} ${single} allows that page alone, for this request only.` : whole;
}

/** What a request was about, as its caption says it: a read-only question and what it was about, or what the AI was
 * allowed to change. */
export function captionOf(m: ChatMessage | undefined, state: ProjectState | undefined): string {
  if (!m) return '';
  const ctx = m.context;
  const scope = scopeOf(ctx, state);
  if (ctx?.mode !== 'ask') return scope;
  return scope ? readOnlyAbout(ctx, scope) : 'Read-only question';
}

/** A read-only question's line, for its caption and the run strip alike. A view or a layout is "the" one, as its edit
 * caption says it ("Whole site, from the SEO overview"). */
export function readOnlyAbout(ctx: ChatContext, scope: string): string {
  const view =
    !ctx.selection &&
    !ctx.selectionLabel &&
    (!!seoViewName(ctx.seo) || !!ctx.listing || (!!ctx.template && typeof ctx.template === 'object'));
  return `Read-only question about ${view ? `the ${scope}` : scope}`;
}
