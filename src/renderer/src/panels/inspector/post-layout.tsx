import { ArrowLeft, ChevronRight, Eye, Library, Newspaper, FileText, House, LayoutTemplate, MousePointerClick } from 'lucide-react';
import type { Collection, ElementRef, EntryDoc, ProjectState } from '@shared/types';
import { postShown, postAt, postLive, postStandingWord, postsExport } from '../../lib/posts';
import { isDraftEntry, isScheduledEntry } from '@shared/collections';
import { entryNounLower, isArticleCollection, pluralNoun, previewShowingNote, isReadOnlyCollection } from '@shared/content';
import { entryFieldPresent, entryFieldValue } from '@shared/entry-fields';
import { useStore, setState, getOverlay, setOverlay, showLayer } from '../../store';
import { useEffect, useMemo, useRef } from 'react';
import { collectionDesignOffered, openArchiveLayout, openInContent, showArchiveLayout } from '../../lib/actions';
import { contentJumpsOffered } from '../../lib/collection-jumps';
import { Tooltip } from '../../components/Tooltip';
import type { PreviewPlace } from '../../lib/preview-place';
import { selectCollectionPage, showIndexSettings } from '../collection-preview';
import { entryContext, layoutParts, partCount, partVaries, partVisibility, ruleWords } from '../../lib/layout-parts';
import { richTextToPlain } from '@shared/richtext';
import { Header, LEVEL, Section } from './chrome';
import { CollectionIndexLayout } from '../CollectionIndexLayout';
import { OwnerScope } from './scopes';

/** The workspaces that cover the canvas, by name, for the Inspector's line beside them. */
const COVERING: Record<'seo' | 'site', string> = { seo: 'the SEO view', site: 'Site settings' };

/** While the SEO view or Site settings covers the canvas (#2899): nothing to inspect, in one line. */
export function WorkspaceNote({ workspace }: { workspace: 'seo' | 'site' }) {
  return (
    <div className="panel-body insp" key={`covered:${workspace}`}>
      {/* F6 lands on the line, the Inspector having nothing else to focus (lib/pane-cycle). The canvas is covered, so a
          click that focuses it takes nothing from a selection on the page. */}
      <p className="insp-note muted insp-workspace-note" tabIndex={-1}>
        Nothing to inspect in {COVERING[workspace]}.
      </p>
    </div>
  );
}

/**
 * The Inspector while a post is previewed in the site (#578): the post previewed, or where a visitor went on to from it.
 * The page under the preview, its sections and its settings stay out of reach until it shows again, so nothing changed
 * here lands on it. The post's own details are edited beside the writer, in the Inspector (#5309).
 */
export function PostOverview({ state }: { state: ProjectState }) {
  const post = useStore((s) => s.post);
  const at = useStore((s) => s.postPreviewAt);
  const listed = useStore((s) => s.contentCollection);
  const shown = postShown(state, 'preview', post, at, listed);
  const opened = postAt(state, post);
  // Where the entry previewed stands against the website, so its heading says what the post bar's badge does.
  const publishStatus = useStore((s) => s.snapshot?.publishStatus);
  const unexported = useStore((s) => postsExport(s.snapshot));
  // The entry the writer has open, by its own collection's noun: a visitor's link may go on to another's.
  const openedCollection = post ? state.collections[post.collectionId] : undefined;
  const openedTitle = opened ? `“${opened.title || 'Untitled'}”` : `the ${openedCollection ? entryNounLower(openedCollection) : 'entry'}`;
  // The writer shows again even when the sidebar was hidden or showed another panel during the preview.
  const back = (
    <button className="btn btn-sm" onClick={() => setState({ postView: 'write', leftTab: 'posts' })}>
      <ArrowLeft aria-hidden="true" /> Back to writing
    </button>
  );
  const key = `post:preview:${post?.collectionId ?? ''}:${post?.entryId ?? ''}`;
  if (shown.kind === 'post') {
    // The entry previewed, or, gone since (deleted elsewhere), the collection it was in: never another collection listed.
    const collection = shown.ref ? state.collections[shown.ref.collectionId] : undefined;
    if (!shown.ref || !collection)
      return (
        <div className="panel-body insp" key={key}>
          <Header title={openedCollection?.settings.name ?? 'Preview'} kind="Preview" icon={<Eye />} actions={back} />
          <p className="insp-note muted insp-workspace-note">Nothing to inspect.</p>
        </div>
      );
    const other = !!post && (shown.ref.entryId !== post.entryId || shown.ref.collectionId !== post.collectionId);
    const entry = postAt(state, shown.ref);
    const standing = entry
      ? postStandingWord(postLive(shown.ref.entryId, entry.draft !== false, publishStatus, unexported, false, isScheduledEntry(entry)))
      : shown.draft
        ? 'Draft'
        : 'Ready';
    return (
      <div className="panel-body insp" key={key}>
        <Header
          title={shown.title}
          kind={`${standing} ${entryNounLower(collection)} (preview)`}
          icon={isArticleCollection(collection) ? <Newspaper /> : <FileText />}
          actions={back}
        />
        <div className="insp-empty">
          {isArticleCollection(collection) ? <Newspaper aria-hidden="true" /> : <FileText aria-hidden="true" />}
          <p>
            {other
              ? `A visitor’s link went on from ${openedTitle}. Back to writing returns to it.`
              : `${previewShowingNote(collection, !!shown.draft)}${isReadOnlyCollection(collection) ? '' : ' Back to writing to change it.'}`}
          </p>
        </div>
      </div>
    );
  }
  const page = shown.kind === 'page' && Object.hasOwn(state.pages, shown.pageId) ? state.pages[shown.pageId] : undefined;
  const home = !!page && page.id === state.site.homePageId;
  return (
    <div className="panel-body insp" key={key}>
      <Header
        title={page ? page.title : shown.kind === 'address' ? shown.path : ''}
        kind={page ? (home ? 'Home page (preview)' : 'Page (preview)') : 'Preview'}
        icon={home ? <House /> : page ? <FileText /> : <Eye />}
        actions={back}
      />
      <div className="insp-empty">
        <Eye aria-hidden="true" />
        <p>A visitor’s link went on from {openedTitle}. Back to writing returns to it; pages are changed once the preview ends.</p>
      </div>
    </div>
  );
}

/** The site has gone to a listing or another address without an editable page document. */
export function SitePreviewOverview({ state, place }: { state: ProjectState; place: PreviewPlace }) {
  const content = useStore(contentJumpsOffered);
  const design = useStore(collectionDesignOffered);
  const editing = useStore((s) => s.mode === 'edit');
  if (place.kind === 'address')
    return (
      <div className="panel-body insp">
        <Header title={place.path} kind="Preview" icon={<Eye />} />
        <p className="insp-note muted insp-workspace-note" tabIndex={-1}>
          This address has no page settings of its own.
        </p>
      </div>
    );
  const id = place.collectionId;
  const { name, archiveTemplate } = state.collections[id].settings;
  return (
    <div className="panel-body insp" key={id}>
      <Header
        title={name}
        kind={
          <>
            Collection page at{' '}
            <bdi dir="ltr" className="insp-kind-route">
              {place.path}
            </bdi>
          </>
        }
        icon={<Library />}
      />
      {editing && design && !archiveTemplate && (
        <Section title="Index design" level={LEVEL}>
          <p className="insp-note">Choose a ready-made layout or design your own for the index and its archive pages.</p>
          <CollectionIndexLayout
            collectionId={id}
            name={name}
            settings={state.collections[id].settings}
            actions={
              <button className="btn btn-sm" onClick={() => void openArchiveLayout(id)}>
                Design index
              </button>
            }
          />
        </Section>
      )}
      <Section title="Entries" level={LEVEL}>
        <p className="insp-note">This page lists published entries from the {name} collection. Each entry opens on its own page.</p>
        {content && (
          <button className="btn btn-sm" onClick={() => void openInContent(id)}>
            Manage entries
          </button>
        )}
      </Section>
      {design && (
        <Section title="Index" level={LEVEL}>
          <p className="insp-note">
            {editing
              ? 'Change the order, filters, entries per page and search description.'
              : 'Index settings choose this page’s layout, order and filters. Each entry’s own page uses the entry layout.'}
          </p>
          <button className="btn btn-sm" onClick={() => showIndexSettings(id)}>
            Index settings
          </button>
          {archiveTemplate ? (
            <button className="btn btn-sm" onClick={() => showArchiveLayout(id)}>
              Edit index design
            </button>
          ) : (
            !editing && (
              <button className="btn btn-sm" onClick={() => void selectCollectionPage(id)}>
                Edit index
              </button>
            )
          )}
        </Section>
      )}
    </div>
  );
}

/**
 * A collection's layout with nothing selected: whose layout it is, who an edit reaches, and its map. The band over the
 * page holds the entry it is shown with and Done, so the Inspector repeats neither (#5922).
 */
export function LayoutOverview({
  state,
  collectionId,
  entryId,
  archive
}: {
  state: ProjectState;
  collectionId: string;
  entryId: string | null;
  archive?: boolean;
}) {
  const c = state.collections[collectionId];
  const design = useStore(collectionDesignOffered);
  const content = useStore(contentJumpsOffered);
  const hover = usePartHover();
  if (archive)
    return (
      <>
        <Header title={`${c.settings.name} index layout`} kind="Collection index layout" tone="shared" icon={<LayoutTemplate />}>
          <OwnerScope owner={{ kind: 'archive', id: collectionId }} state={state} />
        </Header>
        {(design || content) && (
          <Section title="Index" level={LEVEL}>
            {design && (
              <button className="btn btn-sm" onClick={() => showIndexSettings(collectionId)}>
                Index settings
              </button>
            )}
            {content && (
              <button className="btn btn-sm" onClick={() => void openInContent(collectionId)}>
                Manage entries
              </button>
            )}
          </Section>
        )}
        <div className="insp-empty">
          <MousePointerClick aria-hidden="true" />
          {Object.values(c.entries).some((entry) => !isDraftEntry(entry)) ? (
            <p>The list repeats for each entry on the page. Select an item on the page or in Layers to change the layout.</p>
          ) : (
            <p>
              This collection has no published entries to show yet. You can still edit the layout in Layers.
              {content && ' Choose Manage entries to see the collection.'}
            </p>
          )}
        </div>
      </>
    );
  // The layout's map (#5922): which of its parts change with each entry, and which show on only some; everything else
  // is the same on every entry. The band over the page names the layout, holds the entry it is shown with and the way
  // back, so none of them is repeated here: the header names the map instead.
  const parts = layoutParts(state, collectionId);
  const sample = entryId && Object.hasOwn(c.entries, entryId) ? c.entries[entryId] : undefined;
  const noun = entryNounLower(c);
  const refTo = (nodeId: string) => ({ owner: { kind: 'template' as const, id: collectionId }, instancePath: [], nodeId });
  return (
    <>
      <Header
        title={`From each ${noun}`}
        kind={parts.length ? `Select one to change it on every ${noun}` : `${c.settings.name} layout`}
        tone="shared"
        icon={<LayoutTemplate />}
      >
        <OwnerScope owner={{ kind: 'template', id: collectionId }} state={state} />
      </Header>
      <div className="insp-layout-map" data-testid="layout-parts">
        {parts.length === 0 ? (
          <p className="insp-note muted">Nothing in this layout shows anything of its {pluralNoun(noun)} yet.</p>
        ) : (
          <>
            <ul className="insp-layout-parts">
              {parts.map((part) => {
                // Shown and counted as the website decides it, as the part's own Inspector says (#6854).
                const shown = sample ? partVisibility(state, collectionId, part.nodeId, sample) : null;
                const hidden = !!shown && !shown.shown;
                const reach = partVaries(state, collectionId, part.nodeId) ? partCount(state, collectionId, part.nodeId) : null;
                const count = reach && reach.shown < reach.of ? `${reach.shown} of ${reach.of}` : '';
                const found = sample && part.fields.length ? sampleText(state, c, sample, part.fields[0].key) : null;
                // A value that only repeats the part's own name tells nothing.
                const value = found && found.text.toLowerCase() !== part.label.toLowerCase() ? found : null;
                // Its source is said only where its name does not already say it ("Date": each post's publication date).
                const from = part.fields.filter((f) => !sameName(part.label, f.label)).map((f) => f.label.toLowerCase());
                const spoken = [
                  part.label,
                  hidden ? `hidden on this ${noun}` : '',
                  from.length ? `each ${noun}’s ${from.join(' and ')}` : '',
                  value ? (value.none || value.plain ? value.text : `here “${value.text}”`) : '',
                  count ? `on ${count} ${pluralNoun(noun)}` : ''
                ]
                  .filter(Boolean)
                  .join(', ');
                return (
                  <li key={part.nodeId}>
                    <button
                      type="button"
                      className="insp-layout-part"
                      aria-label={spoken}
                      // Lit on the page while pointed at or focused, as a Layers row is, and shown there when chosen.
                      onMouseEnter={() => hover.enter(refTo(part.nodeId))}
                      onMouseLeave={hover.leave}
                      onFocus={() => hover.enter(refTo(part.nodeId))}
                      onBlur={hover.leave}
                      onClick={() => showLayer(refTo(part.nodeId))}
                    >
                      <span className="insp-layout-part-name">
                        {hidden && <span className="badge">Hidden here</span>}
                        <span className="grow ellipsis">{part.label}</span>
                        {count && (
                          <Tooltip label={part.rule ? ruleWords(c, part.rule) : undefined}>
                            <span className="insp-layout-part-count">{count}</span>
                          </Tooltip>
                        )}
                        <ChevronRight className="insp-layout-part-go" aria-hidden="true" />
                      </span>
                      {(from.length > 0 || value) && (
                        <span className={`insp-layout-part-value${value?.none ? ' none' : ''}`}>
                          {from.length > 0 && `Each ${noun}’s ${from.join(' and ')}${value ? ': ' : ''}`}
                          {value &&
                            (value.none || value.plain ? (
                              value.text
                            ) : (
                              // The quotes stay whole when the words are cut: the closing one after the ellipsis.
                              <span className="insp-layout-part-quote">
                                “<bdi className="ellipsis">{value.text}</bdi>”
                              </span>
                            ))}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </>
  );
}

/** Whether a part's name already says which field it shows: "Title" for the title, "Date" for the publication date. */
function sameName(label: string, field: string): boolean {
  const a = label.toLowerCase();
  const b = field.toLowerCase();
  return a.includes(b) || b.includes(a) || (a.length >= 6 && b.length >= 6 && a.slice(0, 6) === b.slice(0, 6));
}

/**
 * What the entry the layout is shown with has in a field, on one line: its words (a picture by its description, rich
 * text by its first words), or that it has none.
 */
function sampleText(
  state: ProjectState,
  collection: Collection,
  entry: EntryDoc,
  field: string
): { text: string; none?: boolean; plain?: boolean } | null {
  const ctx = entryContext(state, collection, entry);
  const value = entryFieldValue(ctx, field);
  if (!entryFieldPresent(ctx, field, value)) return { text: `None on this ${entryNounLower(collection)}`, none: true };
  if (typeof value === 'string' || typeof value === 'number') return { text: String(value) };
  if (Array.isArray(value)) {
    const words = richTextToPlain(value as never).trim();
    return words ? { text: words.length > 80 ? `${words.slice(0, 80).trimEnd()}…` : words } : null;
  }
  if (value && typeof value === 'object' && 'assetId' in value) {
    const alt = (value as { alt?: unknown }).alt;
    return typeof alt === 'string' && alt.trim()
      ? { text: `Picture: ${alt.trim()}`, plain: true }
      : { text: 'A picture with no description', none: true };
  }
  return null;
}

/** A map row's part lit on the page while the row is pointed at or focused, as a Layers row's is; cleared on leaving. */
function usePartHover() {
  const mine = useRef<ElementRef | null>(null);
  useEffect(
    () => () => {
      if (mine.current && getOverlay().hover === mine.current) setOverlay({ hover: null });
    },
    []
  );
  return useMemo(
    () => ({
      enter: (r: ElementRef) => setOverlay({ hover: (mine.current = r) }),
      leave: () => {
        if (mine.current && getOverlay().hover === mine.current) setOverlay({ hover: null });
        mine.current = null;
      }
    }),
    []
  );
}
