import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Component, FileText, Globe, LayoutTemplate, MessageCircleQuestionMark, MousePointerClick, Pencil } from 'lucide-react';
import type { ChatEditScope } from '@shared/api';
import { refLabel } from '@shared/model';
import { getState, saveLocal, setState } from '../../store';
import { layoutName, seoViewName } from '../../lib/chatTarget';
import { listedCollection } from '../../lib/posts';
import { entryNounLower, isReadOnlyCollection, nothingOpenStep } from '@shared/content';
import { boundaryOf, selectsPart, editPrompt } from './scope';
import { contentModeOn } from '@shared/content-mode';
import { WIDENED_SAY, type Starters } from './useStarters';
import { withoutKey } from './withoutKey';
import type { ChatState } from './useChatState';
import type { MessageTarget } from './messageTarget';

/** What the next message may change (Edit) or is about (Ask), shown as one chip whose menu holds the other choices.
 *  An element inside a placed component is limited by that component, or the part of it selected (agent/scope.ts),
 *  so it is named by it. A question changes nothing, so it is about the selection or the page, never "the whole site". */
type ScopeChoice = {
  value: ChatEditScope | 'wide';
  label: string;
  description: string;
  icon: ReactNode;
  title: string;
  chip: string;
  where?: string;
  keepWhere?: boolean;
};

/** The chip that names what the next message may change or is about, its menu, and the Edit or Ask menu beside it. */
export function useScopeChip(chat: { state: ChatState; starters: Starters; target: MessageTarget }) {
  const { conversation, openPostRef, listed, askMode, scopeMenu, modeMenu, setAnnounce, focusComposer } = chat.state;
  const { starterWidened, narrowings, pagePick, order, widenedHere } = chat.starters;
  const { st, scope, page, component, componentReach, openKey, wide, selLabel, chosen, toSelection } = chat.target;

  // The element a message is limited to, named as the agent limits it: an element inside a placed component, by that
  // component, or by the part of it selected.
  const boundary = boundaryOf(st, scope.selection);
  const partOnly = selectsPart(st, scope.selection);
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
  const listingName = scope.listing ? `${scope.listing.name} index` : null;
  const emptyWhere = listingName ?? (listedNow ? `no ${openNoun} open` : 'nothing open');
  // From the SEO view's Overview or an archive (#1962), the chip says which, and its title how to change one page alone.
  const seoName = seoViewName(scope.seo);
  const emptyTitle = listingName
    ? `Whole site, from the ${listingName}. This page uses the collection’s settings. To change one entry alone, open it in Content.`
    : seoName
      ? `Whole site, from the ${scope.seo?.view === 'archive' ? `${seoName} archive` : seoName}. To change one page or entry alone, choose it in the SEO list first`
      : listedNow && !isReadOnlyCollection(listedNow)
        ? `Whole site, ${emptyWhere}. To change one ${openNoun} alone, ${nothingOpenStep(listedNow)} first`
        : `Whole site, ${emptyWhere}`;
  // With a post, a layout or a component's design open, an edit keeps to it unless the author chooses the whole site
  // (#1961): what is open stays what "this" means. A question changes nothing, so it is never offered.
  const openName = scope.post
    ? `the ${openNoun} “${scope.post.title || 'Untitled'}”`
    : scope.template
      ? `the ${layoutName(scope.template)}`
      : component
        ? component.name
        : '';
  const sharedSelection =
    !component && scope.selection?.owner.kind === 'shell'
      ? scope.selection.owner.id === 'footer'
        ? 'shared footer'
        : 'shared header'
      : null;
  const shellItself = sharedSelection === `shared ${selName?.toLowerCase()}`;
  const sharedReach = shellItself ? 'Shared across pages' : `In the ${sharedSelection}, across pages`;
  const contentOnly = contentModeOn(st);
  const siteDescription = contentOnly ? 'Text, images, links and entries across the site' : 'Pages, menus, shared styles and collections';
  const wholeFrom: ScopeChoice[] =
    askMode || !openKey
      ? []
      : [
          {
            value: 'wide',
            label: 'Whole site',
            description: siteDescription,
            icon: <Globe />,
            title: `Whole site, from ${openName}`,
            chip: 'Whole site',
            where: `from ${openName}`
          }
        ];
  const scopeOptions: ScopeChoice[] = scope.post
    ? // A post is what the message is about by default. The AI asks before changing more.
      [
        {
          value: 'page' as const,
          label: `This ${openNoun}`,
          description: askMode ? `The ${openNoun} you have open` : 'Its words and details',
          icon: <Pencil />,
          title: askMode ? `The ${openNoun} “${scope.post.title}”` : `Only the ${openNoun} “${scope.post.title}”`,
          chip: scope.post.title,
          where: `this ${openNoun}`,
          keepWhere: true
        },
        ...wholeFrom
      ]
    : scope.empty
      ? // The writer with no post open shows no page: a change reaches the whole site, never the page out of sight under
        // the writer (#895, #1424), and a question reads the site.
        [
          askMode
            ? {
                value: 'page' as const,
                label: 'Whole site',
                description: 'Its entries and pages',
                icon: <Globe />,
                title: listingName
                  ? `The ${listingName}`
                  : seoName
                    ? `The whole site, from the ${scope.seo?.view === 'archive' ? `${seoName} archive` : seoName}`
                    : 'The whole site',
                chip: listingName ?? 'Whole site',
                ...(seoName ? { where: seoName } : {})
              }
            : {
                value: 'site' as const,
                label: 'Whole site',
                description: siteDescription,
                icon: <Globe />,
                title: emptyTitle,
                chip: 'Whole site',
                where: seoName ?? emptyWhere,
                keepWhere: !!listingName
              }
        ]
      : scope.template
        ? // So is a collection's layout: every entry's page shown through it, never the page behind it.
          [
            {
              value: 'page' as const,
              label: 'This layout',
              description: askMode
                ? 'The layout you have open'
                : scope.template.archive
                  ? 'The collection’s listing page'
                  : 'Every entry shown through it',
              icon: <LayoutTemplate />,
              title: askMode
                ? `The ${layoutName(scope.template)}`
                : `Only the ${layoutName(scope.template)}${scope.template.archive ? '' : ', for every entry'}`,
              chip: layoutName(scope.template),
              where: scope.template.archive ? 'the index' : 'every entry',
              keepWhere: true
            },
            ...wholeFrom
          ]
        : component
          ? [
              ...(selLabel
                ? [
                    {
                      value: 'selection' as const,
                      label: selLabel,
                      description: more ? 'These layers wherever the component is used' : 'This element wherever the component is used',
                      icon: <MousePointerClick />,
                      title: askMode ? `${groupWho}, in ${component.name}` : `Only ${groupWho}, in ${component.name} everywhere it is used`,
                      chip: selLabel,
                      where: `${component.name} everywhere`
                    }
                  ]
                : []),
              // The chip says how far a change to the design reaches, as the studio's band does (#3471).
              {
                value: 'site' as const,
                label: `All of ${component.name}`,
                description: 'Everywhere it is used',
                icon: <Component />,
                title: askMode
                  ? `${component.name}, the component you are editing everywhere`
                  : `All of ${component.name}, everywhere it is used`,
                chip: component.name,
                where: componentReach
              },
              ...wholeFrom
            ]
          : page
            ? [
                ...(selLabel && selName
                  ? [
                      {
                        value: 'selection' as const,
                        label: selName,
                        description: sharedSelection
                          ? sharedReach
                          : more
                            ? askMode
                              ? 'The selected layers'
                              : 'Only these layers'
                            : askMode
                              ? 'The selected element'
                              : partOnly
                                ? 'Only this part of the component'
                                : boundary
                                  ? `The component that holds ${selLabel}`
                                  : 'Only this element',
                        icon: <MousePointerClick />,
                        title: sharedSelection
                          ? `${selName}, ${sharedReach.toLowerCase()}`
                          : askMode
                            ? `${groupWho} on ${page.title}`
                            : partOnly
                              ? `Only ${boundary}`
                              : scope.selection?.instancePath.length
                                ? `Only ${boundary ?? 'the component'}, the component containing ${selLabel}`
                                : `Only ${groupWho}`,
                        chip: selName,
                        where: page.title
                      }
                    ]
                  : []),
                {
                  value: 'page' as const,
                  label: 'This page',
                  description: askMode
                    ? `${page.title}, as a whole`
                    : contentOnly
                      ? `Content on ${page.title}`
                      : `Sections and settings on ${page.title}`,
                  icon: <FileText />,
                  title: `This page: ${page.title}`,
                  chip: page.title
                },
                ...(askMode
                  ? []
                  : [
                      {
                        value: 'site' as const,
                        label: 'Whole site',
                        description: siteDescription,
                        icon: <Globe />,
                        title: `Whole site, from ${page.title}`,
                        chip: 'Whole site',
                        where: `from ${page.title}`
                      }
                    ])
              ]
            : [];
  const scopeValue: ScopeChoice['value'] = wide
    ? 'wide'
    : scope.empty
      ? askMode
        ? 'page'
        : 'site'
      : component
        ? toSelection
          ? 'selection'
          : 'site'
        : askMode && chosen === 'site'
          ? 'page'
          : chosen;
  const found = scopeOptions.find((o) => o.value === scopeValue) ?? scopeOptions[0] ?? null;
  // A selection in the shared header or footer reaches every page, so the chip says so in words, not only in green.
  const shell = found?.value === 'selection' ? sharedSelection : null;
  const scopeNow = found && shell ? { ...found, where: shellItself ? 'across pages' : shell } : found;
  const [editHeading, editDetail] = editPrompt(found?.value ?? scopeValue, scope, { shell, openNoun, contentOnly, partOnly, boundary });
  // A question changes nothing, so what it is about is shown, not chosen: the element or page the next edit would
  // start from (switch to Edit to change it). Ask never rewrites the Edit choice.
  const scopeChoices = askMode ? (scopeNow ? [scopeNow] : []) : scopeOptions;
  // The chip says how far an edit reaches in the house hues: plum for a component edited everywhere, amber for the
  // whole site, green for the shared header or footer. A question changes nothing, so it stays neutral.
  const keepWhere = scopeNow?.keepWhere && !shell ? ' keep-where' : '';
  const scopeTone =
    askMode || !scopeNow ? '' : wide ? ' site' : component ? ' def' : scopeNow.value === 'site' ? ' site' : shell ? ' shared' : '';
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
  const scopeName = scopeNow
    ? `${askMode ? 'Your question is about' : 'What the AI may change'}: ${scopeNow.chip}${scopeNow.where ? `, ${scopeNow.where}` : ''}`
    : '';
  const openScopeMenu = (el: HTMLElement, focusLast = false) =>
    scopeMenu.openAt(
      el,
      [
        { heading: askMode ? 'Your question is about' : 'What the AI may change' },
        ...scopeOptions.map((o) => ({
          label: o.label,
          description: o.description,
          ariaLabel: o.title,
          icon: o.icon,
          checked: o.value === scopeNow?.value,
          onSelect: () => {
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
            setState({
              chatContextEnabled: setting,
              chatTargetSite: null,
              ...(narrowed !== grants ? { chatSiteGrants: narrowed } : {}),
              ...(narrows ? { chatSetAside: withoutKey(now.chatSetAside, here.id) } : {})
            });
            focusComposer();
          }
        }))
      ],
      askMode ? 'Your question is about' : 'What the AI may change',
      { focusLast, above: true }
    );
  const pickMode = (v: 'edit' | 'ask') => {
    setState({ chatMode: v });
    saveLocal({ chatMode: v });
    focusComposer();
  };
  const openModeMenu = (el: HTMLElement, focusLast = false) => {
    modeMenu.openAt(
      el,
      [
        {
          label: 'Edit',
          description: 'Makes the changes you describe',
          icon: <Pencil />,
          checked: !askMode,
          onSelect: () => pickMode('edit')
        },
        {
          label: 'Ask',
          description: 'Answers without changing anything',
          icon: <MessageCircleQuestionMark />,
          checked: askMode,
          onSelect: () => pickMode('ask')
        }
      ],
      'What your next message does',
      { focusLast, above: true }
    );
  };

  return {
    scopeValue,
    scopeNow,
    editHeading,
    editDetail,
    scopeChoices,
    keepWhere,
    scopeTone,
    targetRowRef,
    whereShown,
    scopeName,
    openScopeMenu,
    pickMode,
    openModeMenu
  };
}

export type ScopeChip = ReturnType<typeof useScopeChip>;
