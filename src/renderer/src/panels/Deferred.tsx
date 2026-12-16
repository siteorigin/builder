/**
 * The editor's dialogs and panels whose code loads the first time they show (lib/deferred.tsx), so opening a project
 * never evaluates it: the code editor and what is built on it (CodeMirror, its languages and the Svelte grammar), an
 * external source's settings, and the publish dialog with every host's panel. Their stylesheets stay in the editor's
 * own (Editor.tsx imports them where these components were imported), so the cascade is the same before and after
 * they load.
 */
import { Columns2, Eye, Plug, Upload } from 'lucide-react';
import { sourceOfCollection } from '@shared/sources';
import { deferred, type DeferredLoad } from '../lib/deferred';
import { setState, useStore } from '../store';
import { DialogSkeleton, Loading } from './DialogSkeleton';

const closeModal = () => setState({ modal: null });

function ComponentSourceSkeleton({ definitionId, load }: { definitionId: string; load: DeferredLoad }) {
  const name = useStore((s) => s.snapshot?.state.components[definitionId]?.name);
  return <DialogSkeleton wide title={name ?? 'Component'} load={load} onClose={closeModal} />;
}

function PageSourceSkeleton({ pageId, load }: { pageId: string; load: DeferredLoad }) {
  const title = useStore((s) => s.snapshot?.state.pages[pageId]?.title);
  return <DialogSkeleton wide title={title ?? 'Page'} load={load} onClose={closeModal} />;
}

function SourceSettingsSkeleton({ collectionId, onClose, load }: { collectionId: string; onClose: () => void; load: DeferredLoad }) {
  const title = useStore((s) => {
    const state = s.snapshot?.state;
    if (!state || !Object.hasOwn(state.collections, collectionId)) return 'Source settings';
    const existing = sourceOfCollection(state, collectionId);
    return existing
      ? `${existing.name}: source settings`
      : `Connect ${state.collections[collectionId].settings.name} to an external source`;
  });
  return <DialogSkeleton wide title={title} icon={<Plug aria-hidden="true" />} onClose={onClose} load={load} />;
}

const dialog = { dialog: true };

export const SourceModal = deferred(
  () => import('./SourceModal').then((m) => m.SourceModal),
  (p, load) => <ComponentSourceSkeleton definitionId={p.definitionId} load={load} />,
  dialog
);
export const PageSourceModal = deferred(
  () => import('./SourceModal').then((m) => m.PageSourceModal),
  (p, load) => <PageSourceSkeleton pageId={p.pageId} load={load} />,
  dialog
);
export const NewCodeComponentModal = deferred(
  () => import('./SourceModal').then((m) => m.NewCodeComponentModal),
  (_p, load) => <DialogSkeleton wide title="New code component" load={load} onClose={closeModal} />,
  dialog
);
export const CodeWorkspace = deferred(
  () => import('./CodeWorkspace').then((m) => m.CodeWorkspace),
  (p, load) => <DialogSkeleton wide title={p.start?.kind === 'file' ? p.start.path : 'Code'} load={load} onClose={closeModal} />,
  dialog
);
export const SourceDialog = deferred(
  () => import('./SourceDialog').then((m) => m.SourceDialog),
  (p, load) => <SourceSettingsSkeleton collectionId={p.collectionId} onClose={p.onClose} load={load} />,
  dialog
);
export const SanityDraftsDialog = deferred(
  () => import('./SanityDraftsDialog').then((m) => m.SanityDraftsDialog),
  (p, load) => <DialogSkeleton wide title="Sanity drafts" icon={<Plug aria-hidden="true" />} load={load} onClose={p.onClose} />,
  dialog
);
export const ExportModal = deferred(
  () => import('./ExportModal').then((m) => m.ExportModal),
  (_p, load) => <DialogSkeleton title="Publish your website" icon={<Upload />} load={load} onClose={closeModal} />,
  dialog
);
/** A theme update's pages before and after it, opened from Project health, whose code has its styles (#6335). */
export const ThemeReleaseCompare = deferred(
  () => import('./health/ThemeReleaseCompare').then((m) => m.ThemeReleaseCompare),
  (p, load) => <DialogSkeleton wide title="Compare your pages" icon={<Columns2 />} load={load} onClose={p.onClose} />,
  dialog
);
/** Another theme on the site's own pages beside its theme, opened from Site styles' theme picker (#6763). */
export const ThemeCompare = deferred(
  () => import('./health/ThemeReleaseCompare').then((m) => m.ThemeCompare),
  (p, load) => <DialogSkeleton wide title={p.change.title} icon={<Eye />} load={load} onClose={p.onClose} />,
  dialog
);
/**
 * Site settings' cards, not a dialog: the API endpoints card shows it loading (where a link waits for it; lib/site-settings),
 * and the environment variables' card comes with the code.
 */
export const EndpointsPanel = deferred(
  () => import('./EndpointsPanel').then((m) => m.EndpointsPanel),
  (p, load) =>
    p.frame ? p.frame({ endpoints: <Loading load={load} />, variables: null, count: null, tally: null }) : <Loading load={load} />
);
