import { useContext, useId, useState, useEffect, useRef, useMemo, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Search, Check } from 'lucide-react';
import type { LinkValue, ProjectState } from '@shared/types';
import { hasStorefront } from '@engine/storefront-templates';
import { storefrontPath } from '@shared/storefront/routes';
import { checkPaymentLink, PAYMENT_PRICE_MAX, PAYMENT_PROVIDERS, paymentLinkCaution, priceText, providerList } from '@shared/payment-links';
import { type PendingEdit, toast, useStore } from '../../store';
import { pageContentLanguage } from '../../lib/content-language';
import { ltrPath } from '../../lib/ltr-path';
import { isImeComposing } from '../../lib/ime';
import { linkFieldProblem } from '../../lib/link-problems';
import { OPEN_FILE_LABEL } from '../../lib/article-links';
import { DraftInput, SwitchRow } from '../../components/ui';
import { LinkRelDisclosure } from '../../components/LinkRelControls';
import { withRels } from '@shared/link-rel';
import { withCount, countable } from '@shared/link-count';
import { LinkCountControls } from '../../components/LinkCountControls';
import { sharedPageIds, pageIds } from '@generator/checks';
import { isDraftPage } from '@engine/published-state';
import { siteContactLink } from '@engine/business-details';
import { sectionOptions } from '../../lib/sections';
import { hasDetailPages, findEntry } from '@shared/collections';
import { listedInFeed, RSS_HREF } from '@shared/rss-files';
import { siteFeedGap } from '@generator/rss';
import { linkIndexes, linkTerms } from '../../lib/link-indexes';
import { archiveAuthorName, linkShown } from '@shared/archives';
import { linkableDue, linkableEntries, linkableLabel } from '../../lib/linkable-entries';
import { useScheduleTick } from '../../lib/schedule-tick';
import { isShellPart, type ShellPart } from '@shared/page-shell';
import { documentMode, textPlaces, type TextPlace } from '@shared/richtext';
import { isLibraryDocument, isLinkedFile, documentDetails } from '../../lib/documents';
import { CountsLinks, DraftStops } from './shared';
import { DocumentPicker, SectionPicker } from './media-editors';

/** "Home", "Home and About", "Home, About and Contact". */
const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''));

/** Whether a record has any key, without listing them. */
const hasAny = (o: object | undefined): boolean => {
  for (const k in o) if (Object.hasOwn(o, k)) return true;
  return false;
};

/**
 * Link editor: what kind of destination, then the destination itself. `label` names the field it belongs to
 * ("Primary button"), so each control has a name that still makes sense out of context. Choosing a section that
 * has no ID yet passes the edit that gives it one, to be saved with the link.
 */
/**
 * A link's kind and destination. `everywhere` is for a link in a component's design, which shows on every page that
 * places it: it offers no section "on this page", since one page's section is not on the others. Any link can go to a
 * collection entry with a page of its own (#2764).
 */
export function LinkEditor({
  value,
  onChange,
  state,
  label,
  everywhere,
  invalid,
  describedBy,
  sameTab,
  kindId: givenKindId,
  caption,
  words,
  detailWords = words,
  startAs
}: {
  value: LinkValue;
  onChange: (v: LinkValue, edit?: PendingEdit) => void;
  state: ProjectState;
  label?: string;
  everywhere?: boolean;
  invalid?: boolean;
  describedBy?: string;
  sameTab?: boolean;
  /** The ID of the kind of link's select, for a caller whose visible label (“Link”) is a label for it. */ kindId?: string;
  /** That visible label, kept in the select's name when its own name ("… link type") doesn't already say it. */ caption?: string;
  /** The link's own words, when the caller knows them: a counted click's name while it has none of its own. */ words?: string;
  /**
   * The words the link shows, where they may be one of the site's own details: offered then as its destination. Apart
   * from `words` for a link whose words are a field of their own, which leaves a counted click's name as it was.
   */
  detailWords?: string;
  /**
   * The kind a link with no destination opens as, its field ready to type in (a footer's social link starts as a web
   * address, #4049). It saves nothing until something is typed, and choosing No link keeps the link as it is.
   */
  startAs?: 'url';
}) {
  const v = value ?? { type: 'none', target: '' };
  const counts = useContext(CountsLinks);
  const stopsAt = useContext(DraftStops);
  const sectionId = useId();
  const missingId = useId();
  const placeNoteId = useId();
  // While a section ID is being typed, the note about the saved one waits: the typed one may replace it.
  const [typingSection, setTypingSection] = useState(false);
  const pendingId = useId();
  const currentPageId = useStore((s) => s.pageId);
  const revision = useStore((s) => s.snapshot?.revision);
  // A link in the shared header or footer shows on every page that shows that part.
  const shared = useStore((s) =>
    s.selection?.owner.kind === 'shell' && isShellPart(s.selection.owner.id) ? s.selection.owner.id : undefined
  );
  // A type that needs a destination before it is a valid link (an address, a number) waits here until one
  // is entered; a new value (an undo, another selection) ends the wait.
  const [chosen, setPending] = useState<LinkValue['type'] | null>(null);
  // No link chosen here, for a link that opens as another kind: it then stays No link, cleared or not.
  const [declined, setDeclined] = useState(false);
  // The kind a link that goes nowhere opens as (startAs), read from the saved value as it is now, so its field stays
  // in place while the saved link is cleared under it (an undo, a change on disk).
  const opening = startAs && v.type === 'none' && !declined ? startAs : null;
  const pending = chosen ?? opening;
  // What is wrong with a destination typed for an address, email or phone link, shown beside the field, which
  // keeps the text, unsent, until it is corrected or discarded with Escape (the project would refuse it).
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  // Whether the destination field holds text of the author's own, which nothing offered may go over.
  const [typed, setTyped] = useState(false);
  const valueKey = JSON.stringify(value ?? null);
  useEffect(() => setPending(null), [valueKey]);
  // The note about a section a page change let go lasts only while the link is still that page's top.
  useEffect(() => {
    const d = dropped.current;
    if (d && !(value?.type === 'page' && value.target === d.page && !value.anchor)) dropped.current = null;
  }, [valueKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const type = pending ?? v.type;
  // Another kind of link is another field (keyed by type): what the last one kept goes with it.
  useEffect(() => setProblem(null), [type]);
  const target = pending ? '' : v.target;
  const base = label?.replace(/ link$/i, '');
  const named = (what: string) => (base && base.toLowerCase() !== 'link' ? `${base} ${what.toLowerCase()}` : what);
  // The section a link jumps to survives a change of link type: a page link's #section becomes the anchor
  // link's target and back again. A place in an entry's text is the entry's alone.
  const anchor = v.type === 'anchor' ? v.target : v.type === 'page' ? v.anchor : undefined;
  const withAnchor = (l: LinkValue, a: string | undefined): LinkValue => {
    const out: LinkValue = { ...l };
    if (a) out.anchor = a;
    else delete out.anchor;
    return out;
  };
  // The page a link last pointed at, so a trip through another link type comes back to it.
  const lastPage = useRef<string | null>(null);
  // An index just chosen in the page search, whose Collection list takes the focus when it shows.
  const indexPicked = useRef(false);
  // The section a page change let go, and the page it was let go for.
  const dropped = useRef<{ page: string; section: string } | null>(null);
  if (v.type === 'page' && state.pages[v.target]) lastPage.current = v.target;
  // The collections whose index a link can go to, and the one it last went to.
  const indexes = useMemo(() => linkIndexes(state), [state]);
  const lastIndex = useRef<string | null>(null);
  if (v.type === 'collection' && indexes.some((x) => x.id === v.target)) lastIndex.current = v.target;
  // The categories, tags and other terms of the linked collection whose archive the link can go to instead (#3140).
  const termGroups = useMemo(
    () => (!pending && v.type === 'collection' && indexes.some((x) => x.id === v.target) ? linkTerms(state, v.target) : []),
    [state, pending, v.type, v.target, indexes]
  );
  const archiveId = `${pendingId}-archive`;
  const termNoteId = `${pendingId}-term`;
  const priceId = `${pendingId}-price`;
  const priceHintId = `${pendingId}-price-hint`;
  const linkedTerm =
    v.type === 'collection' && v.term
      ? termGroups.find((g) => g.taxonomy === v.term!.taxonomy)?.terms.find((t) => t.id === v.term!.id)
      : undefined;
  // Only an archive the website has is offered; the linked one stays listed while it has none, so the field shows it.
  const termOptions = termGroups
    .map((g) => ({ ...g, terms: g.terms.filter((t) => t.route || t === linkedTerm) }))
    .filter((g) => g.terms.length > 0);
  // Likewise the document it last went to.
  const lastDocument = useRef<string | null>(null);
  const linkedDocument =
    v.type === 'document' && Object.hasOwn(state.assets.assets, v.target) && isLinkedFile(state.assets.assets[v.target])
      ? state.assets.assets[v.target]
      : undefined;
  if (linkedDocument) lastDocument.current = v.target;
  // The entries a link can go to (each with a page of its own), listed only while an entry is being chosen, and the
  // one it last went to. Whether there is any decides whether Entry is offered.
  const linkable = useMemo(() => (type === 'entry' || v.type === 'entry' ? linkableEntries(state) : []), [state, type, v.type]);
  const anyLinkable = useMemo(
    () => Object.values(state.collections ?? {}).some((c) => hasDetailPages(c.settings) && hasAny(c.entries)),
    [state.collections]
  );
  // Whether the site lists any collection in its RSS feed, which decides whether the feed is offered (#3139), and what
  // a feed link still waits for before it goes anywhere.
  const anyFeed = useMemo(() => Object.values(state.collections ?? {}).some((c) => listedInFeed(c?.settings)), [state.collections]);
  const feedGap = useMemo(() => (type === 'feed' && !pending ? siteFeedGap(state) : null), [state, type, pending]);
  // A design's section "on this page" (#6046): where the design's links to it find no section, as Project health
  // found them (pages placing it through other designs, the header and footer, and layouts included), in words.
  const designId = useStore((s) => s.definitionMode?.definitionId);
  const designSection = everywhere && type === 'anchor' && !pending ? v.target : '';
  const diagnostics = useStore((s) => s.snapshot?.diagnostics);
  const sectionlessPlaces = useMemo(() => {
    if (!designSection || !designId) return [];
    const pages = new Set<string>();
    let entries = false;
    let archives = false;
    for (const d of diagnostics ?? []) {
      const at = d.designLink;
      if (!at || at.definitionId !== designId || at.fragment !== designSection) continue;
      at.pages.forEach((p) => pages.add(p));
      entries ||= !!at.entries;
      archives ||= !!at.archives;
    }
    return [
      ...[...pages].filter((id) => Object.hasOwn(state.pages, id)).map((id) => state.pages[id].title),
      ...(entries ? ['collection entries'] : []),
      ...(archives ? ['collection index pages'] : [])
    ];
  }, [diagnostics, state.pages, designId, designSection]);
  // A scheduled entry is marked until its time (#6021), and no longer once that has come.
  useScheduleTick();
  const lastEntry = useRef<string | null>(null);
  if (v.type === 'entry' && linkable.some((e) => e.id === v.target)) lastEntry.current = v.target;
  const pickType = (t: LinkValue['type']) => {
    setDeclined(t === 'none');
    if (t === v.type) return setPending(null);
    if (t === 'none') onChange({ type: 'none', target: '' });
    else if (t === 'collection' && indexes.length)
      onChange({
        type: t,
        target: indexes.find((x) => x.id === lastIndex.current)?.id ?? indexes[0].id,
        ...(v.newTab ? { newTab: true } : {})
      });
    // The storefront starts at the shop's own page; which page it goes to is then typed beside it (#3219).
    else if (t === 'storefront') onChange({ type: t, target: 'shop', ...(v.newTab ? { newTab: true } : {}) });
    else if (t === 'feed') onChange({ type: t, target: RSS_HREF, ...(v.newTab ? { newTab: true } : {}) });
    else if (t === 'entry' && lastEntry.current && linkableEntries(state).some((e) => e.id === lastEntry.current))
      onChange({ type: t, target: lastEntry.current, ...(v.newTab ? { newTab: true } : {}) });
    else if (
      t === 'document' &&
      lastDocument.current &&
      Object.hasOwn(state.assets.assets, lastDocument.current) &&
      isLibraryDocument(state.assets.assets[lastDocument.current])
    )
      onChange({ type: t, target: lastDocument.current });
    else if (t === 'page') {
      // Back to the page it pointed at before; else the page being edited, where a carried section lives; else Home.
      const page =
        lastPage.current && state.pages[lastPage.current]
          ? lastPage.current
          : anchor && currentPageId && state.pages[currentPageId]
            ? currentPageId
            : state.site.homePageId;
      onChange(withAnchor({ type: t, target: page, newTab: v.newTab }, anchor));
    }
    // A section carries over only when it is on this page; otherwise one is chosen first.
    else if (
      t === 'anchor' &&
      anchor &&
      currentPageId &&
      (shared ? sharedPageIds(state, shared) : pageIds(state, currentPageId)).has(anchor)
    )
      onChange({ type: t, target: anchor });
    else setPending(t);
  };
  // A section the link jumps to that is no longer there: the picker keeps it, and says so under it.
  const sectionPage = type === 'anchor' ? currentPageId : type === 'page' ? v.target : null;
  const sectionValue = pending ? '' : type === 'anchor' && !everywhere ? target : type === 'page' ? (v.anchor ?? '') : '';
  const missing = !!sectionValue && !sectionOptions(state, sectionPage, type === 'anchor' ? shared : undefined).ids.has(sectionValue);
  // The same, for the saved link while another kind is being set up: what it does now is what the hint says.
  const savedSection = v.type === 'anchor' && !everywhere ? v.target : v.type === 'page' ? (v.anchor ?? '') : '';
  const savedSectionGone =
    !!savedSection &&
    !sectionOptions(state, v.type === 'anchor' ? currentPageId : v.target, v.type === 'anchor' ? shared : undefined).ids.has(savedSection);
  const onPage = type === 'page' && state.pages[v.target] ? state.pages[v.target].title : null;
  const stops = type === 'page' && !pending && !!onPage && isDraftPage(state, state.pages[v.target]) && stopsAt(v.target);
  const stopsId = `${pendingId}-draft`;
  const missingText =
    !missing || typingSection
      ? null
      : onPage
        ? `“#${sectionValue}” isn’t on ${onPage} any more, so the link opens the top of the page. Choose another section.`
        : shared
          ? `“#${sectionValue}” isn’t on every page with this ${shared}, so the link does nothing there. Choose another section.`
          : `“#${sectionValue}” isn’t on this page any more, so the link does nothing. Choose another section.`;
  // What visitors get while the field shows something else: a kind still waiting for its destination, or typed text
  // the project would refuse. Said once, after the reason, so the author knows the saved link still works.
  const saved = savedDestination(v, state, savedSectionGone, shared);
  const still =
    pending && v.type !== 'none'
      ? `Until you choose where it goes, the link still ${saved}.`
      : problem && v.type === type && v.target
        ? `Until it’s corrected, the link still ${saved}.`
        : null;
  const kindId = givenKindId ?? `${pendingId}-kind`;
  const destId = `${pendingId}-dest`;
  useEffect(() => {
    if (!indexPicked.current || type !== 'collection') return;
    indexPicked.current = false;
    // Unless the author has moved on while it saved.
    const at = document.activeElement;
    if (!at || at === document.body) document.getElementById(destId)?.focus();
  }, [type, destId]);
  // Words that are the site's own email or phone get it offered as the destination, so it isn't typed again. Only where
  // nothing is linked or typed yet: a destination already there is the author's.
  const siteLink =
    (type === 'email' || type === 'tel') && v.type === 'none' && !typed && detailWords
      ? siteContactLink(state.site, type, detailWords)
      : null;
  // Site details takes some numbers a link can't dial.
  const fromSite = siteLink && !linkFieldProblem(type, siteLink.target, state) ? siteLink : null;
  const fromSiteId = `${pendingId}-from-site`;
  const destLabel =
    type === 'page'
      ? 'Page'
      : type === 'collection'
        ? 'Collection'
        : type === 'entry'
          ? 'Entry'
          : type === 'document'
            ? 'Document'
            : type === 'feed'
              ? 'Feed'
              : type === 'storefront'
                ? 'Page'
                : type === 'payment'
                  ? 'Checkout'
                  : type === 'anchor'
                    ? 'Section'
                    : type === 'tel'
                      ? 'Number'
                      : 'Address';
  const destMissing = !pending && v.type === 'collection' && !indexes.some((x) => x.id === v.target);
  // An entry link whose entry is gone, or has no page of its own any more.
  const linkedEntry = v.type === 'entry' ? findEntry(state, v.target) : undefined;
  // The headings and other places in its text that a link can go to (#6187), and the sections of its page’s layout.
  const layout = Object.values(linkedEntry?.collection.settings.template?.nodes ?? {});
  const inLayout = layout.flatMap((n) => (n.anchor ? [{ id: n.anchor, words: '', heading: true }] : []));
  const places = linkedEntry ? [...textPlaces(linkedEntry.entry.body), ...inLayout] : [];
  const placeMissing = !!linkedEntry && !!v.anchor && !places.some((p) => p.id === v.anchor);
  const chosenLinkable = !pending && v.type === 'entry' ? linkable.find((e) => e.id === v.target) : undefined;
  const entryMissing = !pending && v.type === 'entry' && !chosenLinkable;
  const entryDue = chosenLinkable && linkableDue(chosenLinkable, state.site.language);
  const dueId = `${pendingId}-due`;
  // A section the newly chosen page doesn't have was let go: said once, quietly, while the link still opens that page's top.
  const droppedNote =
    dropped.current &&
    v.type === 'page' &&
    v.target === dropped.current.page &&
    !v.anchor &&
    !pageIds(state, v.target).has(dropped.current.section)
      ? `${state.pages[v.target]?.title ?? 'That page'} has no “#${dropped.current.section}” section, so the link opens at its top.`
      : null;
  return (
    <div className="insp-link">
      {/* The kind of link is named by the field's own label ("Link"), so it takes no second name on screen; each
          control after it is named above it, and what is wrong with a control is said under that control, once. */}
      <div className="insp-link-grid">
        <select
          id={kindId}
          className="select sm"
          value={type}
          aria-label={
            caption && !named('Link type').toLowerCase().includes(caption.toLowerCase())
              ? `${caption}, ${named('Link type').toLowerCase()}`
              : named('Link type')
          }
          aria-invalid={(invalid && !pending) || undefined}
          aria-describedby={[describedBy, feedGap || designSection ? missingId : ''].filter(Boolean).join(' ') || undefined}
          onChange={(e) => pickType(e.target.value as LinkValue['type'])}
        >
          <option value="none">No link</option>
          <optgroup label="On this site">
            <option value="page">Page</option>
            {((!everywhere && !sameTab) || type === 'anchor') && <option value="anchor">Section on this page</option>}
            {(indexes.length > 0 || type === 'collection' || v.type === 'collection') && (
              <option value="collection">Collection index</option>
            )}
            {(anyLinkable || type === 'entry' || v.type === 'entry') && <option value="entry">Entry</option>}
            <option value="document">Document</option>
            {(anyFeed || type === 'feed' || v.type === 'feed') && <option value="feed">RSS feed</option>}
            {(hasStorefront(state.site) || type === 'storefront') && <option value="storefront">Shopify storefront</option>}
          </optgroup>
          <optgroup label="Elsewhere">
            <option value="url">Web address</option>
            {/* A hosted checkout (#5508): a button that takes a payment, without a store. */}
            {(!sameTab || type === 'payment') && <option value="payment">Payment link</option>}
            {(!sameTab || type === 'email') && <option value="email">Email</option>}
            {(!sameTab || type === 'tel') && <option value="tel">Phone</option>}
          </optgroup>
        </select>
        {type !== 'none' && (
          <>
            <label className="insp-link-sub" htmlFor={destId}>
              {destLabel}
            </label>
            <div className="insp-link-control">
              {type === 'page' ? (
                <PagePicker
                  state={state}
                  id={destId}
                  value={v.target}
                  // A search finds the collections' indexes too: choosing one is the link Collection index makes.
                  indexes={indexes}
                  onPickIndex={(id) => {
                    onChange({ type: 'collection', target: id, ...(v.newTab ? { newTab: true } : {}) });
                    // The picker gives way to the Collection list once the link is saved: focus goes on to that.
                    indexPicked.current = true;
                  }}
                  label={named('Page')}
                  describedBy={stops ? stopsId : undefined}
                  // A section the new page also has goes with the link; one it lacks is dropped, so it opens at the top.
                  // A query (an import's, #6136) was the old page's to read: another page goes without it.
                  onPick={(id) => {
                    const keep = !!v.anchor && (id === v.target || pageIds(state, id).has(v.anchor));
                    dropped.current = v.anchor && !keep ? { page: id, section: v.anchor } : null;
                    const { query: _query, ...rest } = v;
                    onChange(withAnchor({ ...(id === v.target ? v : rest), target: id }, keep ? v.anchor : undefined));
                  }}
                />
              ) : type === 'collection' ? (
                <select
                  id={destId}
                  className="select sm"
                  value={indexes.some((x) => x.id === v.target) ? v.target : ''}
                  aria-label={named('Collection')}
                  aria-invalid={destMissing || undefined}
                  aria-describedby={destMissing ? missingId : undefined}
                  data-link-gone={destMissing || undefined}
                  onChange={(e) =>
                    e.target.value && onChange({ type: 'collection', target: e.target.value, ...(v.newTab ? { newTab: true } : {}) })
                  }
                >
                  {!indexes.some((x) => x.id === v.target) && (
                    <option value="" disabled>
                      {indexName(state, v.target) ?? 'Missing collection'}
                    </option>
                  )}
                  {indexes.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} ({x.route})
                    </option>
                  ))}
                </select>
              ) : type === 'entry' ? (
                // Its own element (keyed), so choosing Entry while another destination list shows still focuses it.
                <select
                  key="entry"
                  id={destId}
                  className="select sm"
                  value={!pending && linkable.some((e) => e.id === v.target) ? v.target : ''}
                  aria-label={named('Entry')}
                  aria-invalid={entryMissing || undefined}
                  aria-describedby={entryMissing ? missingId : still ? pendingId : entryDue ? dueId : undefined}
                  data-link-gone={entryMissing || undefined}
                  autoFocus={!!pending}
                  // Escape lets go of a kind of link still waiting for its entry: the saved link stays as it was.
                  onKeyDown={(e) => {
                    if (!pending || e.key !== 'Escape') return;
                    e.preventDefault();
                    e.stopPropagation();
                    setPending(null);
                    // The list goes with the wait (unless the saved link is an entry's): focus goes back to the kind.
                    if (v.type !== 'entry') requestAnimationFrame(() => document.getElementById(kindId)?.focus());
                  }}
                  // Another entry is another address: what followed the old one's "?" goes with it. The same entry keeps it.
                  onChange={(e) =>
                    e.target.value &&
                    e.target.value !== (pending ? '' : v.target) &&
                    onChange({ type: 'entry', target: e.target.value, ...(v.newTab ? { newTab: true } : {}) })
                  }
                >
                  {(pending || !linkable.some((e) => e.id === v.target)) && (
                    <option value="" disabled>
                      {pending ? 'Choose an entry…' : linkedEntry ? `${linkedEntry.entry.title} (no page of its own)` : 'Missing entry'}
                    </option>
                  )}
                  {[...new Set(linkable.map((e) => e.collectionId))].map((c) => (
                    <optgroup key={c} label={linkable.find((e) => e.collectionId === c)!.collection}>
                      {linkable
                        .filter((e) => e.collectionId === c)
                        .map((e) => (
                          <option key={e.id} value={e.id}>
                            {linkableLabel(e)}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              ) : type === 'document' ? (
                <DocumentPicker
                  state={state}
                  id={destId}
                  value={target}
                  label={named('Document')}
                  importFor={base && base.toLowerCase() !== 'link' ? base.toLowerCase() : 'this link'}
                  invalid={!pending && !linkedDocument && !!v.target}
                  describedBy={!pending && !linkedDocument && v.target ? missingId : still ? pendingId : undefined}
                  // Another document in place of this one is still counted as it was, and still opens if this one did;
                  // the place in this one it went to (#6192) is no place in another.
                  onPick={(id) =>
                    onChange(
                      v.type === 'document' && v.target === id
                        ? v
                        : withCount(
                            {
                              type: 'document',
                              target: id,
                              ...(v.type === 'document' && v.open ? { open: true as const, ...(v.newTab ? { newTab: true } : {}) } : {})
                            },
                            v.type === 'document' ? v.count : undefined
                          )
                    )
                  }
                  // A file on a connected media host is linked by its public address, as a web address, keeping what
                  // the link said about the site and whether its clicks are counted.
                  onPickAddress={(url) => {
                    const wrong = linkFieldProblem('url', url, state);
                    if (wrong) return toast(wrong, 'error');
                    onChange(
                      withCount(
                        withRels({ type: 'url', target: url, newTab: v.newTab }, v.type === 'url' ? v.rel : undefined),
                        v.type === 'url' || v.type === 'document' ? v.count : undefined
                      )
                    );
                  }}
                  details={
                    pending ? null : linkedDocument ? (
                      <p className="insp-link-file">
                        {documentDetails(linkedDocument)}.{' '}
                        {v.type === 'document' && v.open ? (
                          <>
                            Visitors open it in their browser
                            {v.fragment ? (
                              <>
                                , at <code>#{v.fragment}</code>
                              </>
                            ) : null}
                            .
                          </>
                        ) : (
                          'Visitors download it.'
                        )}
                      </p>
                    ) : v.target ? (
                      <div className="field-error" id={missingId}>
                        This document is no longer in Assets, so the link goes nowhere. Choose another, or import it again.
                      </div>
                    ) : null
                  }
                />
              ) : type === 'feed' ? (
                // The site has one feed: its address is shown, not picked, and what it still waits for is said under it.
                <>
                  <span className="insp-link-fixed" id={destId} aria-describedby={feedGap ? missingId : undefined}>
                    {RSS_HREF}
                  </span>
                  {feedGap && (
                    <div className="field-hint" id={missingId} data-feed-gap={feedGap}>
                      {feedGap === 'public-url'
                        ? 'The site makes its RSS feed once it has a Public URL: set one in Site details. Until then the link shows its words alone.'
                        : 'The RSS feed lists no published entry yet, so the link shows its words alone until one is published.'}
                    </div>
                  )}
                </>
              ) : type === 'anchor' && everywhere ? (
                // A design's section "on this page" is one every page placing it must have: shown, not re-picked here,
                // with what that means and how to change it, since no list of one page's sections fits every placement.
                <>
                  <span className="insp-link-fixed" id={destId} aria-describedby={missingId}>
                    #{target}
                  </span>
                  <div className="field-hint" id={missingId} data-design-section>
                    {`Each placement goes to the section with the ID “${target}” on its own page.`}
                    {sectionlessPlaces.length > 0 &&
                      ` ${listed(sectionlessPlaces)} ${sectionlessPlaces.length > 1 || sectionlessPlaces[0].startsWith('collection ') ? 'have' : 'has'} no such section, so links to it from this design do nothing there.`}
                    {' Give a section that ID where it’s missing, or choose Page to link to one page’s section.'}
                  </div>
                </>
              ) : type === 'anchor' ? (
                <SectionPicker
                  state={state}
                  id={destId}
                  pageId={currentPageId}
                  value={target}
                  label={named('Section')}
                  shared={shared}
                  invalid={missing}
                  describedBy={missing ? missingId : still ? pendingId : undefined}
                  onTyping={setTypingSection}
                  note={still ?? (v.type === 'none' ? undefined : `Until it’s corrected, the link still ${saved}.`)}
                  always={!!still}
                  onPick={(a, edit) => a && onChange({ type: 'anchor', target: a }, edit)}
                />
              ) : (
                <DraftInput
                  key={type}
                  id={destId}
                  className={`input sm${type === 'tel' ? '' : ' insp-link-address'}`}
                  // A long address wraps, so the part that tells two links on one site apart is never hidden.
                  wrap={type !== 'tel'}
                  value={target}
                  autoFocus={!!chosen}
                  aria-describedby={
                    [problem ? problemId : '', still ? pendingId : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined
                  }
                  aria-invalid={problem ? true : undefined}
                  check={(t) => {
                    const wrong = linkFieldProblem(type, t, state);
                    return wrong ? { message: wrong } : null;
                  }}
                  onProblem={(p) => setProblem(p?.message ?? null)}
                  onDirty={setTyped}
                  ariaLabel={named(
                    type === 'storefront'
                      ? 'Storefront page'
                      : type === 'payment'
                        ? 'Checkout link'
                        : type === 'url'
                          ? 'Web address'
                          : type === 'email'
                            ? 'Email address'
                            : 'Phone number'
                  )}
                  placeholder={
                    type === 'storefront'
                      ? 'products/handle'
                      : type === 'payment'
                        ? 'https://buy.stripe.com/…'
                        : type === 'url'
                          ? 'https://example.com'
                          : type === 'email'
                            ? 'hello@example.com'
                            : '+1 555 0100'
                  }
                  onCommit={(t) => {
                    if (!t.trim()) return;
                    // A checkout link typed over another keeps its price and whether it opens a new tab.
                    if (type === 'payment')
                      return onChange({
                        type,
                        target: t.trim(),
                        ...(v.type === 'payment' && v.price ? { price: v.price } : {}),
                        ...(v.newTab ? { newTab: true } : {})
                      });
                    // A web address typed over another keeps what the author said about the site, and whether its
                    // clicks are counted; any other kind has neither.
                    onChange(
                      withCount(
                        withRels(
                          { type, target: t.trim(), newTab: type === 'url' || type === 'storefront' ? v.newTab : undefined },
                          v.type === type ? v.rel : undefined
                        ),
                        v.type === type ? v.count : undefined
                      )
                    );
                  }}
                />
              )}
              {fromSite && (
                <div className="insp-link-offer">
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-describedby={fromSiteId}
                    onClick={() => {
                      // The button goes with the link it makes: the focus moves to the field showing where it goes.
                      document.getElementById(destId)?.focus();
                      // Only on the project this shows: a destination saved meanwhile is never written over.
                      onChange({ type, target: fromSite.target }, { operations: [], separate: true, expectedRevision: revision });
                    }}
                  >
                    {type === 'email' ? 'Use email from Site details' : 'Use phone from Site details'}
                  </button>
                  <span className="field-hint" id={fromSiteId} dir="ltr">
                    {fromSite.shown}
                  </span>
                </div>
              )}
              {type === 'storefront' && !problem && (
                <div className="field-hint">
                  {hasStorefront(state.site)
                    ? 'shop, search, cart, products/handle or collections/handle.'
                    : 'The site is no longer connected to a Shopify store, so the link shows its words alone.'}
                </div>
              )}
              {type === 'payment' && !problem && <div className="field-hint">{paymentHint(v)}</div>}
              {/* Mounted with a page link, so the note a page change leaves is announced. */}
              {type === 'page' && (
                <div className="field-hint insp-link-status" role="status">
                  {droppedNote}
                </div>
              )}
              {problem && (
                <div className="field-error" id={problemId} role="alert">
                  {problem}
                </div>
              )}
              {type === 'anchor' && missingText && (
                <div className="field-error" id={missingId}>
                  {missingText}
                </div>
              )}
              {destMissing && (
                <div className="field-error" id={missingId}>
                  {indexName(state, v.target)
                    ? `${indexName(state, v.target)} has no index on the website, so the link shows its words alone. Turn on its index, or choose another destination.`
                    : 'This collection is no longer in the project, so the link goes nowhere. Choose another destination.'}
                </div>
              )}
              {type === 'entry' && entryDue && (
                <div className="field-hint" id={dueId}>
                  {entryDue}
                </div>
              )}
              {entryMissing && (
                <div className="field-error" id={missingId}>
                  {linkedEntry
                    ? `${linkedEntry.collection.settings.name} entries have no pages of their own, so the link goes nowhere. Choose another entry.`
                    : 'This entry is no longer in the project, so the link goes nowhere. Choose another entry.'}
                </div>
              )}
              {/* Mounted before the warning is, so one that arrives with a saved choice is announced. */}
              {type === 'page' && (
                <div className="insp-link-live" role="status">
                  {stops && (
                    <div className="field-hint" id={stopsId}>
                      <span className="field-warning">
                        {onPage} is a draft, so the website export stops while this link goes to it. Publish the page or choose another.
                      </span>
                    </div>
                  )}
                </div>
              )}
              {/* A kind of link that still needs its destination, or text that can't be saved: the saved link is the one visitors get. */}
              {still && !(type === 'anchor' && typingSection) && (
                <div className="field-hint" id={pendingId}>
                  {still}
                </div>
              )}
            </div>
          </>
        )}
        {type === 'collection' && termOptions.length > 0 && (
          <>
            <label className="insp-link-sub" htmlFor={archiveId}>
              Archive
            </label>
            <div className="insp-link-control">
              <select
                id={archiveId}
                className="select sm"
                value={linkedTerm ? `${linkedTerm.taxonomy}/${linkedTerm.id}` : ''}
                aria-label={named('Archive')}
                aria-describedby={linkedTerm && !linkedTerm.route ? termNoteId : undefined}
                // The whole index, or one term's archive: the same collection, so a new tab stays as it was.
                onChange={(e) => {
                  const [taxonomy, ...id] = e.target.value.split('/');
                  onChange({
                    type: 'collection',
                    target: v.target,
                    ...(e.target.value ? { term: { taxonomy, id: id.join('/') } } : {}),
                    ...(v.newTab ? { newTab: true } : {})
                  });
                }}
              >
                <option value="">Whole index</option>
                {termOptions.map((g) => (
                  <optgroup key={g.taxonomy} label={g.name}>
                    {g.terms.map((t) => (
                      <option key={t.id} value={`${t.taxonomy}/${t.id}`}>
                        {t.label} ({t.route ?? 'no archive'})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {linkedTerm && !linkedTerm.route && (
                <div className="field-hint" id={termNoteId}>
                  {`${linkedTerm.label} has no archive on the website right now (no published entry is filed under it, or the collection’s archives for it are off), so the link goes nowhere until it has one.`}
                </div>
              )}
            </div>
          </>
        )}
        {type === 'payment' && !pending && v.type === 'payment' && (
          <>
            <label className="insp-link-sub" htmlFor={priceId}>
              Price
            </label>
            <div className="insp-link-control">
              <DraftInput
                id={priceId}
                className="input sm"
                value={v.price ?? ''}
                limit={PAYMENT_PRICE_MAX}
                quietCount
                ariaLabel={named('Price')}
                placeholder="Optional, such as USD 50"
                aria-describedby={priceHintId}
                onCommit={(t) => {
                  const price = priceText(t);
                  const { price: _was, ...rest } = v;
                  onChange(price ? { ...rest, price } : rest);
                }}
              />
              <div className="field-hint" id={priceHintId}>
                Shown after the button’s words. Your payment provider decides what is charged.
              </div>
            </div>
          </>
        )}
        {type === 'entry' && !pending && linkedEntry && (places.length > 0 || v.anchor) && (
          <>
            <label className="insp-link-sub" htmlFor={sectionId}>
              Section
            </label>
            <div className="insp-link-control">
              <select
                id={sectionId}
                className="select sm"
                value={v.anchor ?? ''}
                aria-label={named('Section of the entry')}
                aria-invalid={placeMissing || undefined}
                aria-describedby={placeMissing ? placeNoteId : undefined}
                onChange={(e) => onChange(withAnchor(v, e.target.value || undefined))}
              >
                <option value="">Top of page</option>
                {placeMissing && <option value={v.anchor}>#{v.anchor} (not found)</option>}
                {places.map((p) => (
                  <option key={p.id} value={p.id}>
                    {placeLabel(p)}
                  </option>
                ))}
              </select>
              {placeMissing && (
                <div className="field-error" id={placeNoteId}>
                  {`“#${v.anchor}” isn’t in the text of “${linkedEntry.entry.title}”. Choose another section, or the top of the page.`}
                </div>
              )}
            </div>
          </>
        )}
        {type === 'page' && (
          <>
            <label className="insp-link-sub" htmlFor={sectionId}>
              Section
            </label>
            <div className="insp-link-control">
              <div className="insp-link-row">
                <SectionPicker
                  state={state}
                  pageId={v.target}
                  value={v.anchor ?? ''}
                  label={named('Section on the page')}
                  top
                  id={sectionId}
                  invalid={missing}
                  describedBy={missing ? missingId : undefined}
                  onTyping={setTypingSection}
                  note={`Until it’s corrected, the link still ${saved}.`}
                  onPick={(a, edit) => {
                    dropped.current = null;
                    onChange(withAnchor(v, a || undefined), edit);
                  }}
                />
              </div>
              {missingText && (
                <div className="field-error" id={missingId}>
                  {missingText}
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {!pending && !sameTab && v.type === 'document' && linkedDocument && (
        <SwitchRow
          checked={!!v.open}
          onChange={(open) => {
            const { newTab: _tab, ...rest } = v;
            onChange(open ? documentMode(v, true) : documentMode(rest, false));
          }}
          label={OPEN_FILE_LABEL}
        />
      )}
      {/* A new tab only means something for pages, web addresses and opened files; mail and phone links open their own apps. */}
      {!pending &&
        !sameTab &&
        ((v.type === 'document' && v.open) ||
          v.type === 'page' ||
          v.type === 'url' ||
          v.type === 'collection' ||
          v.type === 'entry' ||
          v.type === 'feed' ||
          v.type === 'storefront' ||
          v.type === 'payment') && (
          <SwitchRow checked={!!v.newTab} onChange={(n) => onChange({ ...v, newTab: n })} label="Open in a new tab" />
        )}
      {/* A form's next page is gone to by script, never by a link: nothing there is read by search engines. */}
      {!pending && !sameTab && v.type === 'url' && <LinkRelDisclosure value={v.rel} onChange={(rel) => onChange(withRels(v, rel))} />}
      {/* Clicks that leave the site or download a file can be counted in its analytics; a form's next page is no click. */}
      {!pending && !sameTab && counts && countable(v.type) && (
        <LinkCountControls value={v.count} site={state.site} words={words} onChange={(count) => onChange(withCount(v, count))} />
      )}
    </div>
  );
}

/**
 * A link's page, chosen from a list that can be searched by title or address. Closed, it shows the page's title and
 * its address apart, so the address is never what a long title pushes out of view. Open, it is a search field over
 * the site's pages (the APG combobox: focus stays in the field, the arrow keys move through the pages, Enter chooses,
 * Escape closes and changes nothing).
 */
export function PagePicker({
  state,
  value,
  label,
  id,
  onPick,
  pages,
  currentNote = 'linked now',
  describedBy,
  onActive,
  indexes,
  onPickIndex
}: {
  state: ProjectState;
  value: string;
  label: string;
  id?: string;
  onPick: (id: string) => void;
  /** Only these pages, in Pages order (a page list offers the pages it doesn't list yet). */ pages?: readonly string[];
  /** What the chosen page is, said after its name in the list. */ currentNote?: string;
  describedBy?: string;
  /** The highlighted page while open (null when the search matches none), undefined once closed. */ onActive?: (
    id: string | null | undefined
  ) => void;
  /** Collection indexes listed after the pages, for a field whose link can go to one; without them, pages only. */
  indexes?: ReadonlyArray<{ id: string; name: string; route: string }>;
  onPickIndex?: (collectionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState<string | null>(null);
  // The highlight the keys set (not a passing pointer), for what onActive reports.
  const keyed = useRef<string | null>(null);
  const listId = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // A click between rows or on the scrollbar focuses the list, which hands focus straight back to the field.
  const field = useRef<HTMLInputElement>(null);
  const page = Object.hasOwn(state.pages, value) ? state.pages[value] : undefined;
  // Rows are keyed by page ID, or by a collection's ID behind a prefix no page ID has.
  const byKey = new Map((indexes ?? []).map((x) => [`index:${x.id}`, x]));
  const all = [...state.site.pageOrder.filter((p) => Object.hasOwn(state.pages, p) && (!pages || pages.includes(p))), ...byKey.keys()];
  const needle = q.trim().toLowerCase();
  const named = (p: string) => byKey.get(p)?.name ?? state.pages[p].title;
  const addressed = (p: string) => byKey.get(p)?.route ?? state.pages[p].route;
  const shown = needle ? all.filter((p) => named(p).toLowerCase().includes(needle) || addressed(p).toLowerCase().includes(needle)) : all;
  // The highlighted page: the one moved to while it is still shown, else the linked one, else the first.
  // While searching, the first match: Enter takes what was typed for, not the page already linked.
  const current = active && shown.includes(active) ? active : !needle && shown.includes(value) ? value : (shown[0] ?? null);
  const optionId = (p: string) => `${listId}-${p}`;
  // A draft can be chosen while the site is assembled; it says so wherever it is named, in words.
  const draft = !!page && isDraftPage(state, page);
  // Reported while open: the page the keys or the search point at (the chosen one while neither does), so a pointer
  // crossing the list on its way to a button beside it doesn't change what that button takes.
  const reported =
    keyed.current && shown.includes(keyed.current) ? keyed.current : !needle && shown.includes(value) ? value : (shown[0] ?? null);
  useEffect(() => onActive?.(open ? reported : undefined), [open, reported]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onActive?.(undefined), []); // eslint-disable-line react-hooks/exhaustive-deps
  // The highlighted page is kept in view by scrolling the list alone, never the Inspector around it.
  useEffect(() => {
    const box = list.current;
    const row = open && current ? document.getElementById(optionId(current)) : null;
    if (!box || !row) return;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, [open, current, needle]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = (focus: boolean) => {
    setOpen(false);
    setQ('');
    setActive(null);
    keyed.current = null;
    if (focus) requestAnimationFrame(() => btn.current?.focus());
  };
  const choose = (p: string) => {
    const index = byKey.get(p);
    if (index) {
      close(true);
      onPickIndex?.(index.id);
      return;
    }
    if (p !== value) onPick(p);
    close(true);
  };
  const keys = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    const at = current ? shown.indexOf(current) : -1;
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : e.key === 'PageDown' ? 8 : e.key === 'PageUp' ? -8 : 0;
    if (step && shown.length) {
      e.preventDefault();
      const next = shown[Math.max(0, Math.min(shown.length - 1, at + step))];
      keyed.current = next;
      setActive(next);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (current) choose(current);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };
  return (
    <div
      className="insp-page-picker"
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) close(false);
      }}
    >
      <button
        ref={btn}
        type="button"
        id={id}
        className="select sm insp-page-btn"
        aria-label={page ? `${label}: ${page.title}, ${draft ? 'Draft, ' : ''}${page.route}` : label}
        aria-describedby={describedBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(e) => {
          if (open || isImeComposing(e)) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') (e.preventDefault(), setOpen(true));
          // Typing on it, as on the selects beside it, opens the list searched for what was typed (Space stays a press).
          else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey)
            (e.preventDefault(), setQ(e.key), setOpen(true));
        }}
      >
        {page ? (
          <>
            <span className="insp-page-title" {...pageContentLanguage(state.site, page)}>
              {page.title}
            </span>
            {draft && <span className="badge">Draft</span>}
            <span className="insp-page-route" dir="ltr">
              {ltrPath(page.route)}
            </span>
          </>
        ) : (
          <span className="insp-page-title faint">Choose a page…</span>
        )}
      </button>
      {open && (
        <div className="insp-pick insp-page-pick">
          <label className="insp-page-search-label" htmlFor={`${listId}-q`}>
            Search pages
          </label>
          <div className="insp-page-search">
            <Search aria-hidden="true" />
            <input
              ref={field}
              id={`${listId}-q`}
              type="text"
              role="combobox"
              className="input sm"
              placeholder="By title or address"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={current ? optionId(current) : undefined}
              autoFocus
              value={q}
              onChange={(e) => ((keyed.current = null), setQ(e.target.value), setActive(null))}
              onKeyDown={keys}
            />
          </div>
          {/* Mounted while open, empty or not, so the field always controls a list; never a tab stop of its own. */}
          <div
            ref={list}
            className="insp-page-list"
            role="listbox"
            id={listId}
            aria-label={label}
            tabIndex={-1}
            hidden={!shown.length}
            onFocus={(e) => e.target === e.currentTarget && field.current?.focus()}
          >
            {shown.map((p) => (
              <div
                key={p}
                id={optionId(p)}
                role="option"
                aria-selected={p === current}
                className={`insp-page-option${p === value ? ' current' : ''}${p === current ? ' active' : ''}`}
                // The field keeps focus: a click chooses without the list closing first.
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => p !== current && setActive(p)}
                onClick={() => choose(p)}
              >
                <span className="insp-page-name">
                  <span className="insp-page-title">
                    <bdi {...(byKey.has(p) ? {} : pageContentLanguage(state.site, state.pages[p]))}>{named(p)}</bdi>
                  </span>
                  {byKey.has(p) && <span className="badge">Collection index</span>}
                  {!byKey.has(p) && isDraftPage(state, state.pages[p]) && <span className="badge">Draft</span>}
                </span>
                <span className="insp-page-route">
                  <bdi dir="ltr">{ltrPath(addressed(p))}</bdi>
                </span>
                {p === value && (
                  <>
                    <Check aria-hidden="true" className="insp-page-check" />
                    <span className="sr-only">, {currentNote}</span>
                  </>
                )}
              </div>
            ))}
          </div>
          {!shown.length && <p className="faint insp-note">No pages match “{q.trim()}”.</p>}
          {/* Mounted with the list, so a search's count is announced as it changes. */}
          <span className="sr-only" role="status">
            {needle ? (shown.length ? `${shown.length} ${shown.length === 1 ? 'page' : 'pages'}` : `No pages match “${q.trim()}”.`) : ''}
          </span>
        </div>
      )}
    </div>
  );
}

/** A place in an entry's text as the Section list names it: its first words, or its ID when it has none. */
const placeLabel = (p: TextPlace): string =>
  !p.words.trim() ? `#${p.id}` : p.words.length > 60 ? `${p.words.slice(0, 59).trimEnd()}…` : p.words;

/** A collection's name, while the project has it. */
const indexName = (state: ProjectState, id: string): string | null =>
  Object.hasOwn(state.collections ?? {}, id) ? state.collections[id].settings.name : null;

/** Where a saved link takes visitors, as the end of "the link still …", for while another kind of link is being set up. */
function savedDestination(v: LinkValue, state: ProjectState, sectionGone: boolean, shellPart?: ShellPart): string {
  const page = v.type === 'page' && Object.hasOwn(state.pages, v.target) ? state.pages[v.target] : null;
  // A section by the name the picker gives it, when it has one.
  const section = (pageId: string | null | undefined, id: string) =>
    sectionOptions(state, pageId, undefined).options.find((o) => o.value === `#${id}`)?.text ?? `#${id}`;
  // A title another page shares is told apart by its address, since the page list isn't showing while this is said.
  const shared =
    page && Object.values(state.pages).some((p) => p.id !== page.id && p.title.trim().toLowerCase() === page.title.trim().toLowerCase());
  if (page)
    return `goes to ${sectionGone || !v.anchor ? 'the top of ' : ''}${page.title}${shared ? ` (${page.route})` : ''}${v.anchor && !sectionGone ? `, ${section(page.id, v.anchor)}` : ''}`;
  if (v.type === 'collection') {
    const index = linkIndexes(state).find((x) => x.id === v.target);
    if (!index) return 'goes nowhere';
    const term = v.term
      ? linkTerms(state, v.target)
          .flatMap((g) => g.terms)
          .find((t) => t.taxonomy === v.term!.taxonomy && t.id === v.term!.id)
      : undefined;
    // An author's archive (#4339), by the author's name, while the website has it.
    if (!term && v.authorId) {
      const shown = linkShown(state)(v);
      return shown ? `goes to ${archiveAuthorName(state, v.authorId)}’s archive` : 'goes nowhere';
    }
    return term ? (term.route ? `goes to the ${term.label} archive` : 'goes nowhere') : `goes to the ${index.name} index`;
  }
  if (v.type === 'entry') {
    const found = findEntry(state, v.target);
    if (!found || !hasDetailPages(found.collection.settings)) return 'goes nowhere';
    const place = v.anchor ? textPlaces(found.entry.body).find((p) => p.id === v.anchor) : undefined;
    return `goes to ${found.entry.title}${place ? `, ${placeLabel(place)}` : ''}`;
  }
  if (v.type === 'document')
    return Object.hasOwn(state.assets.assets, v.target) && isLinkedFile(state.assets.assets[v.target])
      ? `${v.open ? 'opens' : 'downloads'} ${state.assets.assets[v.target].name}`
      : 'goes nowhere';
  if (v.type === 'feed') return siteFeedGap(state) ? 'goes nowhere' : 'goes to the RSS feed';
  if (v.type === 'storefront') return hasStorefront(state.site) ? `goes to ${storefrontPath(v.target) ?? v.target}` : 'goes nowhere';
  if (v.type === 'payment') {
    const c = checkPaymentLink(v.target);
    // As the site renders it: a stand-in that is no https:// address (`TODO`) goes nowhere.
    if (typeof v.target !== 'string' || !/^https:\/\//i.test(v.target.trim())) return 'goes nowhere';
    return c.status === 'ok'
      ? `goes to the ${PAYMENT_PROVIDERS[c.provider]} checkout`
      : c.status === 'test'
        ? `goes to the ${PAYMENT_PROVIDERS[c.provider]} checkout in test mode`
        : c.status === 'placeholder'
          ? 'goes to a placeholder checkout'
          : 'goes nowhere';
  }
  if (v.type === 'email') return `emails ${v.target}`;
  if (v.type === 'tel') return `calls ${v.target}`;
  // In a shared header or footer, a section some of its pages lack still works on the ones that have it.
  if (v.type === 'anchor')
    return !sectionGone ? `goes to #${v.target}` : shellPart ? `goes to #${v.target} on the pages that have it` : 'does nothing';
  if (v.type === 'url' && v.target) return `goes to ${v.target}`;
  return 'goes nowhere';
}

/**
 * What a payment link's field says under it (#5508): which providers it takes while none is set, the provider a set one
 * checks out with, and a stand-in or test-mode link's caution, which Project health repeats before publishing.
 */
function paymentHint(v: LinkValue): string {
  if (v.type !== 'payment' || typeof v.target !== 'string' || !v.target) return `A checkout link from ${providerList()}.`;
  const caution = paymentLinkCaution(v.target);
  if (caution) return caution;
  const c = checkPaymentLink(v.target);
  return c.status === 'ok' ? `Visitors check out with ${PAYMENT_PROVIDERS[c.provider]}.` : `A checkout link from ${providerList()}.`;
}
