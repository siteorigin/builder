/** The canvas's context menu: what can be done with the element under the pointer, or the selection. */
import type { RefObject } from 'react';
import {
  Lock,
  MapPin,
  LockOpen,
  ArrowDown,
  Repeat,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  BookmarkPlus,
  Download,
  Component,
  Copy,
  Library,
  PanelRight,
  Pencil,
  Shuffle,
  Sparkles,
  Trash2,
  Unlink
} from 'lucide-react';
import { activeWorkspace, canvasCovered } from '../../lib/workspace';
import type { ElementRef, ProjectState } from '@shared/types';
import { sameRef } from '@shared/types';
import { applyOps, getState, setState } from '../../store';
import { repeatAsListTarget } from '../../lib/repeat-as-list';
import { createComponentTarget, refExists, resolveRef, treeFor, withoutSlot } from '@shared/model';
import { placeWords } from '../../lib/edit-label';
import { withinPlaces } from '../move-within';
import { layerRef } from '../../lib/layer-set';
import { partOffer } from '../../lib/part-delete';
import {
  askAiAbout,
  deletePart,
  deleteSelection,
  detachable,
  detachPlacement,
  duplicateSelection,
  moveSelection,
  planOne,
  structuralTarget,
  ungroupLayers,
  wrapLayers,
  inspectElement,
  tryVariationsOn,
  variationsOfferedOn
} from '../../lib/actions';
import { lockCommand, selectionLock, structuralLockWhy } from '../../lib/locks';
import { selectionVisibilityMenu } from '../../lib/visibility-menu';
import { exportComponentFile, placedDefinition, saveToLibrary } from '../../lib/saved-components';
import { wrapItems } from '../WrapItems';
import { layoutItems } from '../LayoutItems';
import { styleCopyItems } from '../StylePaste';
import type { MenuItem, useMenu } from '../../components/ui';
import { editWithAiOffered, structureOffered } from '../../lib/remote-session';
import { elementMenu } from '../../lib/element-menu';
import { notePinPage } from '../../lib/notes';
import { pinNoteOn } from '../../lib/pin-note';
import { contentJumpsOffered, entryJumpLabel, openEntryFrom, openSourceCollection, sectionOf } from '../../lib/collection-jumps';
import { entryAt, feedAt, sectionSources, shownFieldOf } from '../../lib/entry-source';
import { isReadOnlyCollection } from '@shared/content';
import { loopCollection } from '@engine/collection-sources';
import { copyPasteItems } from '../CopyPaste';
import { copySelection, cutOffered, cutSelection, pasteFromMenu } from '../../lib/clipboard';
import { askAiHint } from '../../lib/ask-ai-key';
import { keys } from './shortcut-text';
import type { MoveAxis } from './move-direction';
import { feedEntryItems } from './feed-entry-items';
import { chromeLabel, siblings } from './SelectionChrome';

/** What openCanvasContextMenu reaches in the canvas, bound for the render that calls it. */
export interface ContextMenuContext {
  state: ProjectState | undefined;
  mode: 'preview' | 'edit';
  devMode: boolean;
  definitionMode: ReturnType<typeof getState>['definitionMode'];
  menu: ReturnType<typeof useMenu>;
  wrapRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLElement | null>;
  startTextEditFromChrome: (ref: ElementRef) => void;
  canEditTextFromChrome: (ref: ElementRef) => boolean;
  announcedMove: (move: () => Promise<unknown>) => Promise<void>;
  /** Which way the selection's siblings sit on the page being previewed: what its Move commands are called. */
  moveAxis: MoveAxis;
}

export function openCanvasContextMenu(
  ctx: ContextMenuContext,
  x: number,
  y: number,
  ref: ElementRef | null,
  trigger?: HTMLElement,
  focusLast?: boolean
) {
  const {
    state,
    mode,
    devMode,
    definitionMode,
    menu,
    wrapRef,
    canvasRef,
    startTextEditFromChrome,
    canEditTextFromChrome,
    announcedMove,
    moveAxis
  } = ctx;
  if (!ref || !state) return;
  const t = structuralTarget(ref);
  // Elements and basic elements, and a section together with its content: the same as Layers and the inspector.
  const create = createComponentTarget(getState().snapshot, t);
  // A container of the design edited everywhere: the same as Layers and the inspector.
  const repeat = repeatAsListTarget(getState().snapshot, t);
  const parent =
    ref.slot !== undefined
      ? withoutSlot(ref)
      : ref.instancePath.length
        ? { owner: ref.owner, instancePath: ref.instancePath.slice(0, -1), nodeId: ref.instancePath[ref.instancePath.length - 1] }
        : null;
  const locked = !t || t.owner.kind === 'shell';
  const lockCmd = mode === 'edit' ? lockCommand(state, ref) : null;
  // Locked (#2404), inside a locked layer or holding one: never moved, wrapped, made a component or deleted here.
  const fixed = !!t && !!structuralLockWhy(state, t);
  // Inside a locked layer: a copy beside it would go into the locked layer, which takes none.
  const within = !!t && selectionLock(state, t)?.own === false;
  const kept = definitionMode ? undefined : placedDefinition(state, t, devMode);
  const sib = siblings(state, t);
  const reorderable = !fixed && !!sib && sib.count > 1;
  const name = chromeLabel(state, ref);
  // Commands act on the element the menu names, even if the selection moved on while it was open (a
  // Duplicate that finished selects its copy); one that no longer exists does nothing.
  const on = (fn: () => unknown) => () => {
    const now = getState().snapshot?.state;
    if (!now || !resolveRef(now, ref).node) return;
    // The menu names one element: layers selected with it in Layers are let go, so it acts on that one alone.
    if (!sameRef(getState().selection, ref) || getState().layerSet) setState({ selection: ref });
    void fn();
  };
  // A menu left open while the project changed (the AI, the files on disk) never selects what has gone since.
  const live = (target: ElementRef, fn: () => unknown) => () => {
    const now = getState().snapshot?.state;
    if (now && refExists(now, target)) void fn();
  };
  // Every place in its own list, in one step (#4170): for what the menu moves (a part's placement), as the project is now.
  // Not the shared header or footer, whose list holds each language's own (Layers moves neither).
  const alone = reorderable && t && t.owner.kind !== 'shell' ? planOne(t) : null;
  const aloneTree = alone && !alone.several ? treeFor(alone.snap.state, alone.group.owner) : undefined;
  const moved = alone ? chromeLabel(alone.snap.state, layerRef(alone.group.owner, alone.group.ids[0])) : '';
  const placesWithin = alone && aloneTree ? withinPlaces(alone.snap.state, aloneTree, alone.group, moved) : null;
  // Opens where this menu did: under its trigger, or at the pointer.
  const followOn = (items: MenuItem[], label: string) =>
    trigger
      ? menu.openAt(trigger, items, label)
      : menu.open(x, y, items, label, wrapRef.current?.querySelector<HTMLElement>('.ov-chip [aria-haspopup="menu"]') ?? canvasRef.current);
  const moveWithin =
    alone && placesWithin?.places.length
      ? () =>
          followOn(
            [
              { heading: placesWithin.heading },
              ...placesWithin.places.map((p) => ({
                label: p.label,
                description: p.description,
                icon: p.icon,
                onSelect: on(() =>
                  announcedMove(() =>
                    applyOps(p.ops, `Move ${moved} ${placeWords(alone.snap.state, alone.group.owner)}`, undefined, alone.snap.revision)
                  )
                )
              }))
            ],
            placesWithin.label
          )
      : null;
  // Text that can be edited on the page can be reached without a double-click: the keyboard's way in. Focus goes
  // into the page with the text, where Tab reaches its formatting toolbar.
  const editable = mode === 'edit' && canEditTextFromChrome(ref);
  const editText = live(ref, () => startTextEditFromChrome(ref));
  // Copy takes content from a page; Paste goes after (or inside) what the menu names, here or in a component edited
  // everywhere. The shared header and footer take neither.
  const clipboard =
    ref.owner.kind === 'shell'
      ? []
      : copyPasteItems({
          // Copied and deleted in one (#4170): the element itself, where both Copy and Delete are offered for it.
          cut:
            t && !fixed && t.owner.kind === 'page' && !definitionMode && sameRef(t, ref) && cutOffered(getState())
              ? on(() => cutSelection())
              : null,
          copy: t && t.owner.kind === 'page' ? on(() => copySelection()) : null,
          paste: on(() => pasteFromMenu())
        });
  // Wrap the element in a Stack, Row or Grid, or ungroup it, where it is: the same as Layers and the inspector.
  const wraps = locked ? [] : wrapItems(planOne(t), { wrap: (k) => on(() => wrapLayers(k))(), ungroup: on(() => ungroupLayers()) });
  // Switch a container to a Stack, Row or Grid, or add, remove or swap a grid's columns (#4898): the same as the
  // Inspector's Layout header.
  const restructure = locked || fixed ? [] : layoutItems(getState().snapshot, t, (run) => on(run)());
  // Copy style and Paste style for what the menu names, a section, part or element: the same as Layers and the inspector.
  // A menu left open while the element went (the AI, the files on disk) copies nothing and opens no review for it.
  const styleItems = styleCopyItems(ref).map((it) => (it.onSelect ? { ...it, onSelect: live(ref, it.onSelect) } : it));
  // A live session's viewer or copy editor is offered only what its role can use (#2778).
  const shown = getState();
  const partOffered = partOffer(shown, ref);
  // A card or row showing one entry of a collection opens that entry in Content's writer; a section or loop showing a
  // collection opens its list there, one for each collection it shows (#3018). None for whoever has no Content.
  const sample = shown.templateMode && !shown.templateMode.archive ? shown.templateMode.entryId : null;
  const fromEntry = contentJumpsOffered(shown) ? entryAt(state, ref, sample) : null;
  // A part of a post feed shows the entries the section lists (#6428).
  const fromFeed = contentJumpsOffered(shown) && !fromEntry && !definitionMode ? feedAt(state, ref, sample) : null;
  const placed =
    contentJumpsOffered(shown) && !fromEntry && !ref.instancePath.length && ref.slot === undefined
      ? resolveRef(state, ref).node
      : undefined;
  const shows =
    placed?.kind === 'instance'
      ? sectionSources(state, ref.owner, placed).map((x) => x.collection)
      : placed?.kind === 'repeat'
        ? [loopCollection(state, ref.owner, placed)].filter((c) => !!c)
        : [];
  // A part that shows one field of the entry (its picture, its excerpt) opens the writer at that field (#6933).
  const entryField = fromEntry ? shownFieldOf(state, ref, fromEntry, sample) : undefined;
  const entryItems = fromEntry
    ? [
        {
          label: entryJumpLabel(fromEntry, entryField),
          icon: <Library />,
          onSelect: () => void openEntryFrom(fromEntry, { section: sectionOf(state, ref), item: ref }, entryField)
        }
      ]
    : fromFeed
      ? feedEntryItems(state, ref, fromFeed, followOn, sample)
      : [...new Map(shows.map((c) => [c!.settings.id, c!])).values()].map((c) => ({
          label: `${isReadOnlyCollection(c) ? 'View' : 'Open'} ${c.settings.name}`,
          icon: <Library />,
          onSelect: () => void openSourceCollection(c.settings.id, { section: ref })
        }));
  const items = elementMenu(
    { ai: editWithAiOffered(shown), structure: structureOffered(shown) },
    {
      heading: { heading: name },
      editText: editable ? [{ label: 'Edit text', icon: <Pencil />, onSelect: editText }] : [],
      entry: entryItems,
      selectParent: parent
        ? [
            {
              label: `Select ${chromeLabel(state, parent)}`,
              icon: <Component />,
              onSelect: live(parent, () => setState({ selection: parent }))
            }
          ]
        : [],
      inspect: { label: 'Inspect', icon: <PanelRight />, onSelect: () => inspectElement(ref) },
      pin: notePinPage(shown, ref) ? [{ label: 'Pin a note…', icon: <MapPin />, onSelect: () => pinNoteOn(ref) }] : [],
      ask: { label: 'Edit with AI…', icon: <Sparkles />, shortcut: keys(askAiHint()), onSelect: live(ref, () => askAiAbout(ref)) },
      variations: variationsOfferedOn(shown, ref)
        ? [{ label: 'Try variations…', icon: <Shuffle />, onSelect: live(ref, () => tryVariationsOn(ref)) }]
        : [],
      style: styleItems,
      structure: [
        // A part of a placed section has no place of its own to paste at (nor a Duplicate): only a component's own root, edited everywhere, does.
        ...(!t && clipboard.length && ref.owner.kind === 'component' && !ref.instancePath.length
          ? [{ separator: true }, ...clipboard]
          : []),
        ...(t
          ? [
              ...(reorderable || !locked || (create && !fixed) ? [{ separator: true }] : []),
              ...(reorderable
                ? [
                    {
                      label: moveAxis === 'vertical' ? 'Move up' : moveAxis === 'ltr' ? 'Move left' : 'Move right',
                      icon: moveAxis === 'vertical' ? <ArrowUp /> : moveAxis === 'ltr' ? <ArrowLeft /> : <ArrowRight />,
                      shortcut: keys('⇧⌘↑'),
                      disabled: sib!.index === 0,
                      onSelect: on(() => announcedMove(() => moveSelection(-1)))
                    },
                    {
                      label: moveAxis === 'vertical' ? 'Move down' : moveAxis === 'ltr' ? 'Move right' : 'Move left',
                      icon: moveAxis === 'vertical' ? <ArrowDown /> : moveAxis === 'ltr' ? <ArrowRight /> : <ArrowLeft />,
                      shortcut: keys('⇧⌘↓'),
                      disabled: sib!.index >= sib!.count - 1,
                      onSelect: on(() => announcedMove(() => moveSelection(1)))
                    },
                    ...(moveWithin ? [{ label: 'Move within…', icon: <ArrowUpDown />, onSelect: () => setTimeout(moveWithin, 0) }] : [])
                  ]
                : []),
              ...(restructure.length ? [...(reorderable ? [{ separator: true }] : []), ...restructure] : []),
              ...(wraps.length ? [...(reorderable || restructure.length ? [{ separator: true }] : []), ...wraps, { separator: true }] : []),
              ...(restructure.length && !wraps.length ? [{ separator: true }] : []),
              ...(locked
                ? []
                : [
                    ...clipboard,
                    ...(within ? [] : [{ label: 'Duplicate', icon: <Copy />, shortcut: keys('⌘D'), onSelect: on(duplicateSelection) }])
                  ]),
              ...(create && !fixed
                ? [
                    {
                      label: 'Create component…',
                      icon: <Component />,
                      onSelect: on(() => setState({ modal: { kind: 'create-component' as const, ref: create } }))
                    }
                  ]
                : []),
              ...(repeat && !fixed
                ? [
                    {
                      label: 'Repeat as list…',
                      icon: <Repeat />,
                      onSelect: on(() =>
                        setState({
                          modal: { kind: 'repeat-as-list' as const, ref: repeat, workspaceKey: getState().snapshot?.workspaceKey }
                        })
                      )
                    }
                  ]
                : []),
              ...(!definitionMode && !fixed && detachable(state, ref)
                ? [{ label: 'Detach component', icon: <Unlink />, onSelect: on(() => detachPlacement(ref)) }]
                : []),
              // Kept for every project, or sent as a file (#372).
              ...(kept
                ? [
                    { label: 'Save to personal library', icon: <BookmarkPlus />, onSelect: live(ref, () => saveToLibrary(kept)) },
                    { label: 'Export component…', icon: <Download />, onSelect: live(ref, () => exportComponentFile(kept)) }
                  ]
                : []),
              ...(locked || fixed
                ? []
                : [{ separator: true }, { label: 'Delete', icon: <Trash2 />, shortcut: '⌫', danger: true, onSelect: on(deleteSelection) }])
            ]
          : // A part of a placed section that shows an optional property (#3356).
            partOffered !== null
            ? [
                { separator: true },
                { label: 'Delete', icon: <Trash2 />, shortcut: '⌫', danger: true, onSelect: live(ref, () => deletePart(ref, partOffered)) }
              ]
            : [])
      ],
      // Lock it against every change, or unlock it (#2404): inside a locked section, that section is unlocked by name.
      lock: [
        ...(mode === 'edit' ? selectionVisibilityMenu(state, ref, !!getState().layerSet) : []),
        ...(lockCmd
          ? [
              { separator: true },
              { label: lockCmd.label, icon: lockCmd.locked ? <LockOpen /> : <Lock />, onSelect: live(ref, () => lockCmd.run()) }
            ]
          : [])
      ]
    }
  );
  if (trigger) return menu.openAt(trigger, items, `${name} actions`, { focusLast });
  // A right-click on the page: once the chip for the new selection has rendered, its More actions button
  // is where focus returns, so the keyboard picks up in the toolbar rather than inside the page.
  // A workspace that covered the canvas meanwhile (#700) leaves the menu unopened: it would act on the page out of sight.
  requestAnimationFrame(
    () =>
      !canvasCovered(activeWorkspace(getState())) &&
      menu.open(
        x,
        y,
        items,
        `${name} actions`,
        wrapRef.current?.querySelector<HTMLElement>('.ov-chip [aria-haspopup="menu"]') ?? canvasRef.current
      )
  );
}
