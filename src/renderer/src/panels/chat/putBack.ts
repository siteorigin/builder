import { type ChatMessage } from '@shared/api';
import { inSentence, postEntryNoun } from '@shared/collections';
import { getState, saveLocal, setState, toast, confirmDialog } from '../../store';
import {
  draftFor,
  imagesFor,
  screenshotsFor,
  textFilesFor,
  withDraft,
  withImages,
  withScreenshots,
  withTextFiles
} from '../../lib/chatDrafts';
import { retargetDrops } from '../../lib/chat-drop';
import { retryView, seoViewName } from '../../lib/chatTarget';
import { readTextFile } from '@shared/chat-text-files';
import { readScreenshots } from '@shared/chat-screenshots';
import { openPost, selectPage } from '../../lib/actions';
import { previewAddress } from '../../lib/preview-place';
import { openCollectionPage } from '../collection-preview';
import { postWorkspace } from '../../lib/posts';
import { entryNounLower } from '@shared/content';
import { activeWorkspace } from '../../lib/workspace';
import { seoDocument } from '../../lib/seo-view';
import { compactSidePanels } from '../../lib/layout';
import { attachedCopyFor, withAttachedCopy } from '../../lib/chatCopiedComponent';
import { sizeToFit } from './layout';
import { openRebuild, rebuildChangeOf } from '../../lib/theme-rebuild';
import { placementRef } from '../../lib/switch-placements';

/** Attaches of a copied component waiting on the app to take its Copy (#3476): the message they are for waits too. */
let attachingCopy = 0;
/** Whether a Copy is being taken for the composer now, which holds a request back until it settles. */
export const isAttachingCopy = () => !!attachingCopy;
export const attachingCopyStarted = () => void attachingCopy++;
export const attachingCopyEnded = () => void attachingCopy--;
export const ATTACHING_COPY = 'The copied component is still being attached. Try again once it shows under your message.';

/**
 * Put a request back in the composer of the conversation it was written in, with its own target, mode, images and
 * text files, to edit and send again. Anything else in the box is replaced only once the author agrees (`confirmBody`
 * says what comes back). `asEdit` puts it back as an edit whatever it was sent as: a question whose answer said the
 * request needs Developer mode is asked again as an edit once it is on (#2049). True once it is back.
 */
export async function putBackRequest(
  conversationId: string,
  request: Pick<ChatMessage, 'text' | 'context'> | undefined,
  confirmBody: string,
  asEdit = false
): Promise<boolean> {
  if (attachingCopy) return (toast(ATTACHING_COPY, 'info'), false);
  const conv = getState().conversation;
  if (!conv || conv.id !== conversationId) return false;
  // Make it my own (#3478) goes back to its own dialog, with the change it asked for: from the box it would be sent as an
  // ordinary request, without what keeps it to one new design.
  const rebuild = request?.context?.task === 'rebuild' ? request.context.rebuild : undefined;
  if (rebuild && typeof rebuild.definitionId === 'string' && typeof rebuild.name === 'string') {
    openRebuild({ id: rebuild.definitionId }, rebuildChangeOf(request?.text ?? '', rebuild.name), placementRef(rebuild.placement));
    return true;
  }
  const typed = draftFor(getState().chatDrafts, conv.id).trim();
  const original = request?.text;
  // The request's images come back with it, whether or not they are still in Assets: a missing one is shown so.
  const originalImages = Array.isArray(request?.context?.assetIds)
    ? request.context.assetIds.filter((id): id is string => typeof id === 'string')
    : [];
  const attached = imagesFor(getState().chatImages, conv.id);
  // Its text files come back too, as they were when it was sent (#1925).
  const originalFiles = Array.isArray(request?.context?.textFiles) ? request.context.textFiles.flatMap((f) => readTextFile(f) ?? []) : [];
  const attachedFiles = textFilesFor(getState().chatTextFiles, conv.id);
  const filesKey = (list: readonly { id: string }[]) => list.map((f) => f.id).join('\n');
  // And its canvas screenshots (#4538), whose pictures the conversation keeps.
  const originalShots = readScreenshots(request?.context?.screenshots);
  const attachedShots = screenshotsFor(getState().chatScreenshots, conv.id);
  // And the copied component it was sent with (#3476).
  const originalCopy =
    request?.context?.copiedComponent && typeof request.context.copiedComponent.definitionId === 'string'
      ? request.context.copiedComponent
      : null;
  const attachedCopyNow = attachedCopyFor(getState().chatCopiedComponent, conv.id);
  const otherImages =
    (attached.length > 0 && attached.join('\n') !== originalImages.join('\n')) ||
    (attachedFiles.length > 0 && filesKey(attachedFiles) !== filesKey(originalFiles)) ||
    (attachedShots.length > 0 && filesKey(attachedShots) !== filesKey(originalShots)) ||
    (!!attachedCopyNow && attachedCopyNow.definitionId !== originalCopy?.definitionId);
  // Never discard something the user is writing without asking.
  if ((typed && typed !== original?.trim()) || otherImages) {
    const ok = await confirmDialog({
      title: 'Replace your draft?',
      body: confirmBody,
      details: [
        {
          kind: 'lose',
          text:
            typed && typed !== original?.trim()
              ? otherImages
                ? 'The message you’re writing now, and what’s attached to it, are replaced.'
                : 'The message you’re writing now is replaced.'
              : 'What’s attached to your message now is replaced.'
        },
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
    if (view?.listing && !(await openCollectionPage(view.listing))) return false;
    // Only into the conversation it came from, still open after the post's text was saved.
    if (getState().conversation?.id !== conv.id) return false;
    // Nor while a copied component the author attached meanwhile is still being taken (#3476).
    if (attachingCopy) return (toast(ATTACHING_COPY, 'info'), false);
    // Anything written into the box while the open post was saving is the author's own: it is never replaced unasked.
    if (
      (view?.post || view?.listing) &&
      (draftFor(getState().chatDrafts, conv.id).trim() !== typed ||
        imagesFor(getState().chatImages, conv.id).join('\n') !== attached.join('\n') ||
        filesKey(textFilesFor(getState().chatTextFiles, conv.id)) !== filesKey(attachedFiles) ||
        filesKey(screenshotsFor(getState().chatScreenshots, conv.id)) !== filesKey(attachedShots) ||
        attachedCopyFor(getState().chatCopiedComponent, conv.id)?.definitionId !== attachedCopyNow?.definitionId)
    ) {
      if (view.listing)
        return (toast('The listing is open. What you wrote meanwhile is kept, so the earlier request was not put back.', 'info'), false);
      const nowState = getState().snapshot?.state;
      const openCol =
        nowState && view.post && Object.hasOwn(nowState.collections ?? {}, view.post.collectionId)
          ? nowState.collections[view.post.collectionId]
          : undefined;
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
    const backToSeo = view?.seo
      ? {
          ...(onePanel ? { workspace: 'seo' as const } : { leftTab: 'seo' as const }),
          seoSubject: seoSubjectBack,
          ...(previewing ? { mode: 'edit' as const } : {})
        }
      : null;
    // Leaving a workspace whose list is hidden in such a window keeps Chat too: the sidebar stays hidden.
    const leaveWorkspace = !getState().workspace ? {} : onePanel ? { workspace: null } : { leftTab: 'pages' as const };
    const leavePosts = backToSeo
      ? backToSeo
      : ctx?.post === undefined && covering
        ? { ...leaveWorkspace, ...(previewing ? { mode: 'edit' as const } : {}) }
        : {};
    const layout = view?.template
      ? { templateMode: view.template, mode: 'edit' as const }
      : getState().templateMode && ctx?.post === undefined && !view?.definitionMode
        ? { templateMode: null }
        : {};
    // Images still being added to the draft this replaces were for that draft, not this one.
    retargetDrops(conv.id, null);
    if (view?.pageId && !view.post && !view.template && !view.definitionMode && previewAddress(getState()) !== null)
      selectPage(view.pageId);
    setState({
      ...leavePosts,
      ...layout,
      // A compact window has room for one sidebar. Keep the request being edited in view.
      ...(view?.listing && s.aiOpen ? { aiOpen: true } : {}),
      chatDrafts: withDraft(getState().chatDrafts, conv.id, user.text),
      chatImages: withImages(getState().chatImages, conv.id, originalImages),
      chatTextFiles: withTextFiles(getState().chatTextFiles, conv.id, originalFiles),
      chatScreenshots: withScreenshots(getState().chatScreenshots, conv.id, originalShots),
      // The copied component it was sent with (#3476), by the ID it named then.
      chatCopiedComponent: withAttachedCopy(getState().chatCopiedComponent, conv.id, originalCopy),
      // Editing a component everywhere happens in Edit, never in Preview.
      ...(view
        ? {
            ...(view.pageId ? { pageId: view.pageId } : {}),
            definitionMode: view.definitionMode,
            ...(view.definitionMode ? { mode: 'edit' as const } : {})
          }
        : {}),
      selection: view?.selection ?? null,
      // With the layers it was sent about together with it (#2064).
      layerSet: view?.layerSet ?? null,
      // As far as it reached when it was sent: its element, its page, or the whole site. A question says no scope, so one
      // put back as an edit keeps to its page rather than reaching the whole site unasked.
      chatContextEnabled: {
        page: true,
        scope:
          asEdit && ctx?.mode === 'ask' && ctx.scope === undefined && view?.scope === 'site' && view.pageId
            ? 'page'
            : (view?.scope ?? 'selection')
      },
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
export async function putRequestBack(m: ChatMessage, asEdit = false) {
  const conv = getState().conversation;
  if (!conv) return;
  const request = conv.messages[conv.messages.findIndex((x) => x.id === m.id) - 1];
  await putBackRequest(conv.id, request, 'The original request goes back into the message box, so you can edit it and try again.', asEdit);
}
