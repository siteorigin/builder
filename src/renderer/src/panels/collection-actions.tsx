/**
 * What a collection's options offer beyond how its list is shown: its page, settings and layout, what comes in and goes
 * out, its groupings and its source, with the dialogs those open. The sidebar's options menu holds them, and so does the
 * main list's while the Table view has put the sidebar away (#6273).
 */
import { useRef, useState } from 'react';
import { CalendarArrowDown, Eye, FileDown, FileUp, LayoutTemplate, Link2, Plug, Settings2, Tags } from 'lucide-react';
import { commitOps, confirmRemembering, getState, setState, toast, undoAction, useStore } from '../store';
import { viewRole } from '../lib/remote-session';
import { dialogOpener, type MenuItem } from '../components/ui';
import { openImport } from './ImportDialog';
import { exportCollectionCsv } from './RecordImportDialog';
import { collectionPages, indexRowId } from '../lib/collection-pages';
import { openCollectionPage, selectCollectionPage } from './collection-preview';
import { openContributors } from './ContributorsDialog';
import { CollectionSchemaDialog } from './CollectionSchemaDialog';
import { TermsManager, postTaxonomies, termsManagerTitle } from './PostTerms';
import { importOffer } from '@pipeline/content-import';
import { importHint } from '../lib/entry-list';
import { openConnect, pendingConnectFor } from '../lib/connect-pending';
import { openSaved } from '../lib/new-entry';
import { linksHome } from '@shared/source-links';
import { detachLinks, detachOps, sourceOfCollection } from '../lib/sources';
import { syncSourceNow } from '../lib/source-sync';
import { collectionDesignOffered, openLayout } from '../lib/actions';
import { saveOpenPost } from '../lib/post-draft';
import { editsDrafts, sourceFingerprint } from '@shared/sources';
import { entryNounLower, isReadOnlyCollection, pluralNoun } from '@shared/content';
import { collectionKind, hasDetailPages } from '@shared/collections';
import type { Collection } from '@shared/types';

/** The collection's commands, in the groups a menu sets apart. */
export interface CollectionCommands {
  /** Its page, settings, layout and contributor links, then what comes in and goes out. Each group ends in a separator. */
  main: MenuItem[];
  /** Its groupings' manager. */
  terms: MenuItem[];
  /** Its external source, for one that has or had one; an unconnected one's Connect is with what comes in. */
  source: MenuItem[];
  /** Its own order: back to date order, for one whose entries were put in an order of their own (#6718). */
  order: MenuItem[];
}

/**
 * `collection`'s commands and the dialogs they open (`dialogs`, drawn by whoever uses this). With no collection, only
 * Import is offered, which makes Posts. `onImport` hears that Import opened from here.
 */
export function useCollectionActions(collection: Collection | undefined, onImport?: () => void) {
  const snap = useStore((s) => s.snapshot);
  const state = snap?.state;
  // A live session's guest (#2187): imports, groupings and sources are the host's.
  const guest = useStore(viewRole) !== null;
  const canDesign = useStore(collectionDesignOffered);
  /** The collection whose source is syncing now, however the sync was asked for. */
  const sourceSyncing = useStore((s) => s.sourceSyncing);
  const syncing = sourceSyncing && sourceSyncing.opening === snap?.workspaceKey ? sourceSyncing.collectionId : null;
  const [managing, setManaging] = useState(false);
  const [schema, setSchema] = useState<{ collectionId: string; at?: 'fields'; opener: HTMLElement } | null>(null);
  /** Held from the moment Import is asked for until it opens, while the entry being written is saved: it opens once. */
  const importing = useRef(false);

  // Import (#3695) takes into any collection that is the project's to write, or that can still take an export's pages
  // (Posts): posts from WordPress or a Markdown folder into one of articles, records into one of records. With none, the
  // import makes Posts. The files are the project's own computer's (#1964): never a guest's, nor a project open read-only.
  const offer = state && collection ? importOffer(state, { collectionId: collection.settings.id }) : null;
  const synced = isReadOnlyCollection(collection);
  const canImport = !!snap && !guest && !snap.readOnly && (!collection || !offer!.refused || (!synced && !!offer!.note));

  /** A Sanity source's drafts (#4651), or one document's when `documentId` is given. */
  const openDrafts = (collectionId: string, documentId?: string) => {
    const opening = getState().snapshot?.workspaceKey;
    if (opening) setState({ modal: { kind: 'sanity-drafts', collectionId, opening, ...(documentId ? { documentId } : {}) } });
  };
  /** Connect external source for a collection: the editor's own dialog, which Chat opens too (#1964). */
  const setConnecting = (collectionId: string) => {
    const opening = getState().snapshot?.workspaceKey;
    if (opening) openConnect(collectionId, opening);
  };
  /** The service Import chose before a collection could take it (#6235): the Connect action of one that can opens at it. */
  const pendingConnect = useStore((s) => s.pendingConnect);
  const connectingTo = (collectionId: string) => pendingConnectFor(pendingConnect, snap?.state, snap?.workspaceKey, collectionId);

  /**
   * Open Import (#3695) for the collection shown (Posts, made by the import, while there is none), once the entry being
   * written is saved: what it reads is reviewed there.
   */
  const startImport = async () => {
    // Asked for in this project, of this collection: saving the open entry first changes neither.
    const target = { collectionId: collection?.settings.id ?? null };
    const opening = snap!.workspaceKey;
    // What focus goes back to, before saving lets a menu Import was chosen in go.
    const opener = dialogOpener();
    if (importing.current) return;
    importing.current = true;
    try {
      if ((await openSaved()) && openImport(target, opening, opener)) onImport?.();
    } finally {
      importing.current = false;
    }
  };
  /** Save structured collection `collectionId` as a spreadsheet, with the entry being written saved first. */
  const exportRecords = async (collectionId: string) => {
    const opening = snap!.workspaceKey;
    if (await openSaved()) await exportCollectionCsv(collectionId, opening);
  };

  /** Sync a collection's source now, and say what changed; the panel says it is syncing until it is done. */
  const syncNow = (collectionId: string, sourceId: string, name: string) => syncSourceNow(collectionId, sourceId, name);

  /** Detach a collection from its source: its entries become local ones, and the source's settings go. */
  const detach = async (collectionId: string) => {
    const was = getState().snapshot;
    const now = was?.state;
    const c = now && Object.hasOwn(now.collections, collectionId) ? now.collections[collectionId] : undefined;
    const source = now && sourceOfCollection(now, collectionId);
    if (!was || !now || !c || (!source && c.settings.sourceId === undefined)) return;
    const homeward = detachLinks(linksHome(now, collectionId));
    const { ok, remember: bringLinks } = await confirmRemembering({
      title: 'Detach to local collection?',
      body: source
        ? `Its entries stay as they are and become ones you edit here. “${source.name}” and its settings are removed, so changes made in the source no longer reach them.`
        : 'Its entries stay as they are and become ones you edit here. The source its settings named is no longer in the project.',
      confirmLabel: 'Detach',
      tone: 'caution',
      icon: 'unlock',
      subject: c.settings.name,
      details: [...(homeward.left ? [{ kind: 'risk' as const, text: homeward.left }] : []), { kind: 'undo', text: 'You can undo it.' }],
      remember: homeward.bring,
      rememberTicked: true
    });
    if (!ok) return;
    // Only what was asked about: the same project, and the same source.
    const fresh = getState().snapshot;
    if (!fresh || fresh.workspaceKey !== was.workspaceKey) return;
    const cNow = Object.hasOwn(fresh.state.collections, collectionId) ? fresh.state.collections[collectionId] : undefined;
    if (
      sourceFingerprint(sourceOfCollection(fresh.state, collectionId)) !== sourceFingerprint(source) ||
      cNow?.settings.sourceId !== c.settings.sourceId
    )
      return toast('The collection’s source changed meanwhile. Look at it again before detaching it.', 'error');
    // Nor other links than the question said: another source's sync may have brought or taken what they go to.
    if (JSON.stringify(detachLinks(linksHome(fresh.state, collectionId))) !== JSON.stringify(homeward))
      return toast('What the collection’s links go to changed meanwhile. Detach it again to see which would change.', 'error');
    const r = await commitOps(
      detachOps(fresh.state, collectionId, bringLinks),
      source ? `Detach ${c.settings.name} from “${source.name}”` : `Detach ${c.settings.name}`,
      undefined,
      fresh.revision
    );
    if (r?.ok)
      toast(
        `${c.settings.name} is a local collection now: its entries are edited here.`,
        'info',
        r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined
      );
  };

  /**
   * Put a collection's entries back in date order, newest first (#6718): the order chosen for them goes, whatever it
   * listed, as one change to undo.
   */
  const resetOrder = async (collectionId: string) => {
    const s = getState().snapshot;
    if (!s || s.readOnly || viewRole(getState()) !== null) return;
    const c = Object.hasOwn(s.state.collections ?? {}, collectionId) ? s.state.collections[collectionId] : undefined;
    if (!c || isReadOnlyCollection(c) || c.settings.entryOrder === undefined) return;
    const r = await commitOps([{ type: 'entry.reorder', collectionId, entryIds: null }], `Reset ${c.settings.name} to date order`);
    if (r?.ok)
      toast(
        `${c.settings.name} is in date order again, newest first.`,
        'success',
        r.entryId ? undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey }) : undefined
      );
  };

  /** What can be done with a collection's external source, as items of its options menu. */
  const sourceItems = (collectionId: string): MenuItem[] => {
    const c = state!.collections[collectionId];
    const source = sourceOfCollection(state!, collectionId);
    // Synced from a source the project has no settings for: it can only be detached.
    const orphan = !source && c.settings.sourceId !== undefined;
    // A project open read-only changes nothing: each change is there, unavailable, and says why.
    const locked = (item: MenuItem): MenuItem =>
      snap!.readOnly && 'onSelect' in item ? { ...item, disabled: true, description: 'The project is open read-only.' } : item;
    if (orphan)
      return [
        locked({
          label: 'Detach to local collection',
          icon: <Plug />,
          description: 'Its source is no longer in the project. Keep its entries here, to edit them in the app.',
          onSelect: () => void detach(collectionId)
        })
      ];
    if (source)
      return [
        { heading: `Synced from ${source.name}` },
        {
          label: syncing === collectionId ? 'Syncing…' : 'Sync now',
          icon: <Plug />,
          description: snap!.readOnly
            ? 'The project is open read-only.'
            : syncing && syncing !== collectionId
              ? 'Another collection is syncing: this one can sync once it is done.'
              : 'Bring in what changed in the source.',
          disabled: !!syncing || !!snap!.readOnly,
          onSelect: () => void syncNow(collectionId, source.id, source.name)
        },
        // Its drafts edited from here (#4651): read and changed in Sanity, never in the collection.
        ...(editsDrafts(source)
          ? [
              {
                label: 'Sanity drafts…',
                description: guest
                  ? 'In a live session, the host edits its Sanity drafts.'
                  : 'Edit, publish and unpublish its documents in Sanity.',
                disabled: guest,
                onSelect: () => openDrafts(collectionId)
              }
            ]
          : []),
        { label: 'Source settings…', onSelect: () => setConnecting(collectionId) },
        locked({
          label: 'Detach to local collection',
          description: 'Keep its entries here, to edit them in the app. A collection with entries cannot be connected to a source again.',
          onSelect: () => void detach(collectionId)
        })
      ];
    if (!canDesign) return [];
    return [
      {
        label: connectingTo(collectionId) ? `Connect to ${connectingTo(collectionId)!.name}…` : 'Connect external source…',
        icon: <Plug />,
        description: Object.keys(c.entries).length
          ? 'Only an empty collection can be connected: its first sync brings in every entry.'
          : 'Keep it in sync with a CMS, sheet, feed or API.',
        disabled: Object.keys(c.entries).length > 0,
        onSelect: () => setConnecting(collectionId)
      }
    ];
  };

  /** The layout every entry's page is shown with, on the canvas, once the entry being written is saved. */
  const editLayout = async (id: string) => {
    if (!(await saveOpenPost())) return;
    const post = getState().post;
    openLayout(id, post?.collectionId === id ? post.entryId : undefined);
  };

  /** Collection settings, at its Fields when asked, once the entry being written is saved. */
  const openSchema = (collectionId: string, at?: 'fields') => {
    // What focus goes back to, before saving lets a menu it was chosen in go.
    const opener = dialogOpener();
    void openSaved().then((ok) => ok && setSchema({ collectionId, at, opener }));
  };
  const manageTerms = () => setManaging(true);

  const commands = (): CollectionCommands => {
    if (!collection || !state || !snap) return { main: [], terms: [], source: [], order: [] };
    const id = collection.settings.id;
    const noun = entryNounLower(collection);
    const dated = collectionKind(collection.settings) === 'editorial';
    // A project open read-only (another window has it, or it is a copy) changes nothing, whoever is looking.
    const readOnly = synced || guest || !!snap.readOnly;
    // Synced from a source, or once was (its source gone): its source's own group.
    const linked = !!sourceOfCollection(state, id) || collection.settings.sourceId !== undefined;
    // What comes in and goes out, after its settings (#5458): a one-time copy and a collection kept in step sit
    // together, to be chosen between. The host's, never a guest's.
    const bringIn: MenuItem[] = guest
      ? []
      : [
          // One Import for every kind of file (#3695): a collection that can take none says why.
          ...(canImport
            ? [
                {
                  label: 'Import…',
                  icon: <FileDown />,
                  description: offer?.note ?? importHint(collection),
                  disabled: !!offer?.refused,
                  onSelect: () => void startImport()
                }
              ]
            : []),
          ...(linked ? [] : sourceItems(id)),
          ...(!dated
            ? [
                {
                  label: 'Export as a spreadsheet (.csv)…',
                  icon: <FileUp />,
                  description: readOnly
                    ? `Every ${noun}, to read in a spreadsheet.`
                    : `Every ${noun}, to edit in a spreadsheet and import again.`,
                  onSelect: () => void exportRecords(id)
                }
              ]
            : [])
        ];
    // A listing is still reachable from the collection while one entry is open in the writer.
    const page = collectionPages(state).get(indexRowId(id));
    const main: MenuItem[] = [
      ...(page
        ? [
            {
              label: 'View collection page',
              icon: <Eye />,
              hint: page.route,
              hintDir: 'ltr' as const,
              onSelect: () => void openCollectionPage(id)
            }
          ]
        : []),
      ...(canDesign
        ? [
            {
              label: 'Collection settings…',
              icon: <Settings2 />,
              description: 'Fields, groupings and pages.',
              onSelect: () => openSchema(id)
            },
            ...(page
              ? [
                  {
                    label: 'Edit index',
                    icon: <LayoutTemplate />,
                    description: 'The page that lists this collection’s entries.',
                    onSelect: () => void selectCollectionPage(id)
                  }
                ]
              : []),
            {
              label: 'Edit entry layout',
              icon: <LayoutTemplate />,
              description: hasDetailPages(collection.settings)
                ? `The layout every ${noun}’s page is shown with.`
                : 'Turn on entry pages in Collection settings to edit their layout.',
              disabled: !hasDetailPages(collection.settings),
              onSelect: () => void editLayout(id)
            }
          ]
        : []),
      ...(guest
        ? []
        : ([
            {
              label: 'Contributor links…',
              icon: <Link2 />,
              description: `Personal links for writers to draft ${pluralNoun(noun)} and pages.`,
              onSelect: () => openContributors(id)
            },
            { separator: true }
          ] as MenuItem[])),
      ...(bringIn.length ? [...bringIn, { separator: true } as MenuItem] : [])
    ];
    // A synced collection's too (#6183): its entries stay read-only, but a sync files them only under terms it has.
    const terms: MenuItem[] =
      !guest && canDesign && postTaxonomies(collection).length > 0
        ? [
            {
              label: `${termsManagerTitle(collection)}…`,
              icon: <Tags />,
              description: synced
                ? `Add the ${termsManagerTitle(collection).toLowerCase()} its source names, for a sync to file ${pluralNoun(noun)} under.`
                : `Add, rename or delete ${termsManagerTitle(collection).toLowerCase()}.`,
              onSelect: manageTerms
            }
          ]
        : [];
    // Not a synced collection's, which its source orders (#2245); a hand-edited order, however damaged, goes too.
    const order: MenuItem[] =
      readOnly || collection.settings.entryOrder === undefined
        ? []
        : [
            {
              label: 'Reset to date order',
              icon: <CalendarArrowDown />,
              description: `Forget the order chosen for its entries: newest first again, wherever a list follows the collection’s order.`,
              onSelect: () => void resetOrder(id)
            }
          ];
    return { main, terms, source: !guest && linked ? sourceItems(id) : [], order };
  };

  const dialogs = (
    <>
      {schema && (
        <CollectionSchemaDialog collectionId={schema.collectionId} at={schema.at} opener={schema.opener} onClose={() => setSchema(null)} />
      )}
      {managing && collection && <TermsManager collectionId={collection.settings.id} onClose={() => setManaging(false)} />}
    </>
  );

  return { canImport, commands, dialogs, startImport, openSchema, manageTerms, setConnecting, connectingTo, openDrafts, syncNow };
}
