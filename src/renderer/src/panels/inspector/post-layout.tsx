import { ArrowLeft, Eye, Library, Newspaper, FileText, House, MousePointerClick } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { postShown, postAt, postLive, postStandingWord } from '../../lib/posts';
import { isScheduledEntry } from '@shared/collections';
import { entryNounLower, isArticleCollection, previewShowingNote, isReadOnlyCollection } from '@shared/content';
import { useStore, setState } from '../../store';
import { Field } from '../../components/ui';
import { openInContent, showArchiveLayout } from '../../lib/actions';
import { contentJumpsOffered } from '../../lib/collection-jumps';
import type { PreviewPlace } from '../../lib/preview-place';
import { indexSettingsOffered, showIndexSettings } from '../collection-preview';
import { sampleEntries } from '@shared/template-view';
import { Header, LEVEL, Section } from './chrome';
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
  const unexported = useStore((s) => s.snapshot?.unexported);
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
  const design = useStore(indexSettingsOffered);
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
      <Section title="Entries" level={LEVEL}>
        <p className="insp-note">This page lists published entries from the {name} collection. Each entry opens on its own page.</p>
        {content && (
          <button className="btn btn-sm" onClick={() => void openInContent(id)}>
            Manage entries
          </button>
        )}
      </Section>
      {design && (
        <Section title="Listing page" level={LEVEL}>
          <p className="insp-note">
            Index settings control the layout, order and filters for this list. The entry layout applies to individual pages.
          </p>
          <button className="btn btn-sm" onClick={() => showIndexSettings(id)}>
            Index settings
          </button>
          {archiveTemplate && (
            <button className="btn btn-sm" onClick={() => showArchiveLayout(id)}>
              Edit index design
            </button>
          )}
        </Section>
      )}
    </div>
  );
}

/** A collection's layout with nothing selected: whose layout it is, what it changes, the entry it is shown on, and Done. */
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
  const samples = archive ? [] : sampleEntries(state, collectionId);
  if (archive)
    return (
      <>
        <Header
          title={`${c.settings.name} index layout`}
          kind="Collection index layout"
          tone="shared"
          icon={<FileText />}
          actions={
            <button className="btn btn-sm" onClick={() => setState({ templateMode: null, selection: null })}>
              Done
            </button>
          }
        >
          <OwnerScope owner={{ kind: 'archive', id: collectionId }} state={state} />
        </Header>
        <div className="insp-empty">
          <MousePointerClick aria-hidden="true" />
          <p>
            The {c.settings.name} index and its category and tag pages are shown with this layout, below their heading and above their page
            links. Its list repeats once for each entry a page lists. Click part of it on the page, or in Layers, to change it.
          </p>
        </div>
      </>
    );
  return (
    <>
      <Header
        title={`${c.settings.name} layout`}
        kind="Collection layout"
        tone="shared"
        icon={<FileText />}
        actions={
          <button className="btn btn-sm" onClick={() => setState({ templateMode: null, selection: null })}>
            Done
          </button>
        }
      >
        <OwnerScope owner={{ kind: 'template', id: collectionId }} state={state} />
      </Header>
      <div className="insp-empty">
        <MousePointerClick aria-hidden="true" />
        <p>
          Every entry of {c.settings.name} is shown with this layout, each with its own title, text, pictures and details. Click part of it
          on the page, or in Layers, to change it for all of them.
        </p>
      </div>
      {samples.length > 0 && (
        <Section title="Preview" id="layout-preview" level={LEVEL}>
          <Field
            label="Shown on"
            hint="The layout with this entry’s words and pictures. Switch to see it with another."
            controlId="layout-sample"
          >
            <select
              id="layout-sample"
              className="select"
              value={entryId ?? ''}
              onChange={(e) => setState({ templateMode: { collectionId, entryId: e.target.value } })}
            >
              {samples.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title || e.slug}
                  {e.draft !== false ? ' (draft)' : ''}
                </option>
              ))}
            </select>
          </Field>
        </Section>
      )}
    </>
  );
}
