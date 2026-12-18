import type { ProjectState } from '@shared/types';
import { localStudentName } from '@shared/ai-students';
import { remoteServerHost } from '@shared/turn-model';
import { componentReachText } from '../../lib/component-reach';
import {
  chatContextFor,
  codeDesign,
  composerScope,
  editScope,
  seoChatView,
  targetKey,
  grantedScope,
  starterScope,
  untouchedSite
} from '../../lib/chatTarget';
import { chatSuggestions, workspaceStarters, type FormDestination } from '@shared/chatSuggestions';
import { continuesLowerTier, routeFacts } from '@shared/chat-route';
import { automaticMeter, deviceMeter, estimatedContext, headroomWarning, meterWindow, smallToolsCover } from '../../lib/chatHeadroom';
import { groupName, liveGroup } from '../../lib/actions';
import { postShown } from '../../lib/posts';
import { entryNounLower } from '@shared/content';
import { activeWorkspace } from '../../lib/workspace';
import { seoDocument } from '../../lib/seo-view';
import { messageMentions } from '@shared/chat-mentions';
import { contentModeOn } from '@shared/content-mode';
import { formDestinationLookup } from '@engine/form-destinations';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { ChatRecipient } from './useChatRecipient';
import type { Starters } from './useStarters';

/** Where a project's contact forms send, for the starters in Content mode (#5244): read once per project state. */
const formDestinations = new WeakMap<ProjectState, FormDestination>();
function startersFormDestination(state: ProjectState): FormDestination | undefined {
  if (!contentModeOn(state)) return undefined;
  let lookup = formDestinations.get(state);
  if (!lookup) formDestinations.set(state, (lookup = formDestinationLookup(state)));
  return lookup;
}

/** What the next message is about and how far it reaches, the context it goes with, and the starters that fit it. */
export function messageTarget(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  recipient: ChatRecipient;
  starters: Starters;
}) {
  const { snap } = chat;
  const {
    conversation,
    draft,
    images,
    textFiles,
    shots,
    attachedCopy,
    selection,
    layerSet,
    pageId,
    definitionMode,
    templateMode,
    openPostRef,
    listed,
    centre,
    postView,
    editorMode,
    postPreviewAt,
    previewAt,
    seoSubject,
    viewport,
    ctxChosen,
    siteGrants,
    targetSite,
    setAside,
    askMode,
    providers,
    settings,
    aiOpen
  } = chat.state;
  const { routed, pinned, predictRecipient, loaded, offline, provider, configured } = chat.model;
  const { asking, replayed, meterReplay } = chat.run;
  const { next, contextModel, reportedWindow } = chat.recipient;
  const { pagePick, grantedAt, shownStarters, fresh, seoFindings } = chat.starters;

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
    previewAt,
    post:
      seoChosen?.kind === 'entry'
        ? { collectionId: seoChosen.collectionId, entryId: seoChosen.entryId }
        : shownPost?.kind === 'post'
          ? shownPost.ref
          : null,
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
  const pickYields =
    granted &&
    !!conversation &&
    !!pick &&
    pick.setting === ctxChosen &&
    ctxChosen.scope === 'page' &&
    (pick.conversationId !== conversation.id || (grantedAt.current.get(conversation.id) ?? -1) > pick.order);
  // A site still as its starter made it (#3842): its first edit with nothing selected starts from the whole site, as
  // the chip shows before it is sent. A page chosen in the SEO view is what the request is about there. Worked out only
  // while that is in question: the site is read whole for it.
  const starterSite =
    !askMode && !granted && workspace !== 'seo' && ctxChosen.scope === 'selection' && !scope.selection && untouchedSite(st);
  const grantScope = granted
    ? grantedScope(scope, pickYields ? 'selection' : ctxChosen.scope, true, !!conversation && Object.hasOwn(setAside, conversation.id))
    : starterScope(scope, ctxChosen.scope, starterSite);
  const ctxOn = grantScope === ctxChosen.scope ? ctxChosen : { ...ctxChosen, scope: grantScope };
  /** How far the next message goes, as the composer sends it: the selection only while something is selected. */
  const chosen = editScope(scope, ctxOn.scope);
  const toSelection = chosen === 'selection';
  // A message too long for the local model's context (a whole page's copy, pasted) says so while it is written, so it
  // can be split, or the model loaded with more room, before it is sent.
  const localModel = configured && provider?.id === 'local';
  /** The next request may build pages, and so carries the page tools; `pageOnly`: only the open page. */
  const pageTools =
    !askMode &&
    (wide ||
      (toSelection && !!scope.additionalSelections) ||
      (!component && !scope.post && !scope.template && !(toSelection && !!scope.selection && smallToolsCover(st, scope.selection))));
  const pageOnly = !askMode && !wide && chosen === 'page' && !component && !scope.post && !scope.template;
  /** Without the page tools, and no question, component, post or layout: one selected element the small tools cover. */
  const smallSelection = !pageTools && !askMode && !component && !scope.post && !scope.template;
  const headroom =
    localModel && !asking && settings
      ? headroomWarning({
          draft,
          history: replayed,
          contextWindow: settings.ai.local.contextWindow,
          model: contextModel,
          reportedWindow,
          toolMode: settings.ai.local.toolMode,
          pageTools,
          pageOnly,
          site: wide || chosen === 'site',
          selection: smallSelection
        })
      : null;
  // Use one context for the estimate, sending now and the queue.
  const draftContext = (mentions: ReturnType<typeof messageMentions>) =>
    chatContextFor(st, scope, {
      enabled: ctxOn,
      viewport,
      assetIds: images,
      textFiles,
      screenshots: shots,
      mentions,
      copiedComponent: attachedCopy,
      ask: askMode,
      wide
    });
  // Estimate the first recipient of this draft. The actual turn records the model main chose at send time.
  const forecast =
    predictRecipient && configured && settings && conversation && !asking
      ? automaticMeter(
          routeFacts(draftContext(messageMentions(draft)), {
            codeComponent: !askMode && !!component && !!settings.developerMode && !!codeDesign(st, component.id),
            continuesLowerTier: continuesLowerTier(draft, conversation.messages),
            conversationId: conversation.id,
            // As main counts the message it is sent: trimmed.
            text: draft.trim()
          }),
          loaded,
          providers.find((p) => p.id === settings.ai.frontier),
          settings.ai.models,
          offline
        )
      : null;
  const meterOn = predictRecipient
    ? forecast
    : configured && settings && conversation
      ? pinned
        ? deviceMeter(loaded)
        : meterWindow(next, provider, settings.ai.local, reportedWindow)
      : null;
  const meterUsed = meterOn
    ? estimatedContext({
        window: meterOn,
        pageTools,
        pageOnly,
        site: wide || chosen === 'site',
        selection: smallSelection,
        history: meterReplay.words,
        draft: asking ? '' : draft
      })
    : 0;
  // Starters come from what this project holds: the page, the selection, the pages and the images that exist. With a
  // workspace in front of the canvas (the SEO view's Overview or an archive, a post, a component edited everywhere, a
  // collection layout), they come from what it shows instead, never from the page out of sight under it (#2059).
  // A local server or model that failed its last check is said instead, so no starters are offered.
  // Worked out only while the panel shows: they read the page, the selection, the site's images and its search
  // findings, which a hidden panel need not follow. Hidden, it keeps the ones it last showed; shown again, it works
  // them out in that same render.
  const chatShown = aiOpen;
  const suggestions: Array<{ text: string; kind: string }> = !chatShown
    ? shownStarters.current
    : (shownStarters.current = !fresh
        ? []
        : (workspaceStarters({
            state: st,
            scope,
            ask: askMode,
            toSelection,
            developerMode: !!settings?.developerMode,
            seoFindings: scope.seo ? seoFindings : undefined,
            entryNoun: scope.post ? entryNounLower(st.collections[scope.post.collectionId]) : undefined,
            formDestination: startersFormDestination(st)
          }) ??
          (askMode
            ? // A question's strongest use is finding where something is edited, so its starters ask that about what is here.
              page
              ? [
                  selLabel && toSelection && !scope.additionalSelections
                    ? `Where do I change the ${sel} in the Inspector?`
                    : `What can I change on the “${page.title}” page, and where?`,
                  `Which parts of the “${page.title}” page are shared with other pages?`
                ].map((text) => ({ text, kind: 'ask' }))
              : []
            : // Starters are about the page or one element: layers selected together have none of their own (#2064).
              toSelection && scope.additionalSelections
              ? []
              : chatSuggestions({
                  state: st,
                  assetUsage: snap.assetUsage,
                  pageId: page?.id ?? null,
                  selection: workspace ? null : selection,
                  context: { page: ctxOn.page, selection: toSelection },
                  seoFindings,
                  formDestination: startersFormDestination(st),
                  // Studio One, chosen for this chat, is offered one small edit to what this page or selection shows (#6981).
                  focused: !!pinned
                }))));

  // A starter about another page, a new page or the whole site needs more than the page or element in the chip, so
  // picking it widens the chip to Whole site; in a component, or a question, nothing widens.
  const starterWidens = (kind: string) => !askMode && !component && kind !== 'page' && kind !== 'selection' && kind !== 'workspace';
  // Where the next message goes, as Settings say now: the provider statuses that carry the warning can lag behind.
  const remoteHost = provider?.id === 'local' ? remoteServerHost(next?.localServer) : null;
  // What leaves this computer with a message. A server that is not this computer already says where content goes,
  // in its own warning above the box, so the note does not say it twice.
  // Where the page goes leads, in one line under the starters; what is sent of files and images is a click away.
  // A chat that routes (#3866) may send to the free tier, the author's fine-tuned local model, or the frontier model
  // Settings choose for routing.
  const frontierLabel = settings?.ai.frontier ? providers.find((p) => p.id === settings.ai.frontier && p.configured)?.label : undefined;
  const privacyLead = routed
    ? `Page text and structure go to SiteOrigin AI over the internet${frontierLabel ? ` or, for bigger work, to ${frontierLabel}` : ''}, or to a fine-tuned model on this computer when one is set up.`
    : pinned
      ? `${localStudentName(pinned)} runs this chat on this computer.${chat.model.installed && !askMode ? ' Optional design advice sends only what you approve to OpenAI.' : ''}`
      : provider?.id === 'local' && configured
        ? provider.warning
          ? ''
          : remoteHost
            ? `Page text and structure go to the server at ${remoteHost}, which is not this computer.`
            : 'Page text and structure go to your local model, on this computer.'
        : provider?.id === 'siteorigin' && configured
          ? 'Page text and structure go to SiteOrigin AI, over the internet.'
          : `Page text and structure go to ${configured && provider ? provider.label : 'the provider you choose'}.`;

  return {
    st,
    workspace,
    scope,
    page,
    component,
    componentReach,
    openKey,
    wide,
    selLabel,
    ctxOn,
    chosen,
    toSelection,
    localModel,
    headroom,
    draftContext,
    forecast,
    meterOn,
    meterUsed,
    suggestions,
    starterWidens,
    remoteHost,
    privacyLead
  };
}

export type MessageTarget = ReturnType<typeof messageTarget>;
