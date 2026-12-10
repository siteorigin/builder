import { Lock, Trash2, Sparkles, Ellipsis, Shuffle } from 'lucide-react';
import type { ProjectState, ElementRef, OwnerRef } from '@shared/types';
import { lockCommand } from '../../lib/locks';
import { selectionVisibilityMenu } from '../../lib/visibility-menu';
import { useStore } from '../../store';
import { Tooltip } from '../../components/Tooltip';
import { type MenuItem, useMenu } from '../../components/ui';
import type { CopyPasteActions } from '../CopyPaste';
import { copySelection, pasteFromMenu } from '../../lib/clipboard';
import { editWithAiOffered } from '../../lib/remote-session';
import { partDeletable } from '../../lib/part-delete';
import {
  planLayers,
  asPlanned,
  wrapLayers,
  ungroupLayers,
  groupCount,
  deletePart,
  askAiAbout,
  tryVariationsOn,
  variationsOfferedOn
} from '../../lib/actions';
import { wrapItems } from '../WrapItems';

/**
 * The selection's commands, grouped by what they reach when several layers are selected together: the ones for
 * the selected layer alone under its name, then Duplicate and Delete under the count they act on.
 */
/**
 * Wrap in Stack, Row or Grid, and Ungroup, for what the Inspector's menu acts on (the layers selected together, or the
 * selection), followed by a separator unless `trail` is false: planned again as one is chosen, as Duplicate and Delete are.
 */
export function wrapMenu(plan: ReturnType<typeof planLayers>, trail = true): MenuItem[] {
  const items = wrapItems(
    plan,
    {
      wrap: (k) => void asPlanned(plan, async (p) => void (await wrapLayers(k, p)))(),
      ungroup: () => void asPlanned(plan, async (p) => void (await ungroupLayers(p)))()
    },
    plan?.several ? groupCount(plan.group) : undefined
  );
  return items.length && trail ? [...items, { separator: true }] : items;
}

/** Lock the selection against every change (#2404); a locked one is unlocked from the notice above its fields. */
export function lockMenu(state: ProjectState, selection: ElementRef | null): MenuItem[] {
  const cmd = lockCommand(state, selection);
  return cmd && !cmd.locked
    ? [{ separator: true }, { label: 'Lock', icon: <Lock />, hint: 'Against changes', onSelect: () => void cmd.run() }]
    : [];
}

/** Hide and Show for the selection, as Layers offers them on its row (none for what Layers can't hide, or with layers selected together). */
export function useVisibilityMenu(state: ProjectState, selection: ElementRef | null, several = false): MenuItem[] {
  // Followed, so the commands name the size being previewed now and not the one when the Inspector last rendered.
  useStore((s) => s.viewport);
  return selectionVisibilityMenu(state, selection, several);
}

/** Delete for a part of a placed section that shows an optional property (#3356), as the canvas's menu offers it: what
 *  it offers is read with the revision it was read at, so the author's own text landing as the menu opens keeps it (#4099). */
export function useDeletePartItems(selection: ElementRef): MenuItem[] {
  const seen = useStore((s) => partDeletable(s, selection));
  const revision = useStore((s) => s.snapshot?.revision);
  return seen !== null && revision !== undefined
    ? [
        { separator: true },
        {
          label: 'Delete',
          icon: <Trash2 />,
          shortcut: '⌫',
          danger: true,
          onSelect: () => void deletePart(selection, { seen, revision })
        }
      ]
    : [];
}

export function groupedItems(plan: ReturnType<typeof planLayers>, title: string, own: MenuItem[], batch: MenuItem[]): MenuItem[] {
  const ownItems = own.filter((it, i, all) => !(it.separator && (i === 0 || i === all.length - 1 || all[i - 1]?.separator)));
  if (!plan?.several) return [...ownItems, ...(ownItems.length && batch.length ? [{ separator: true }] : []), ...batch];
  return [
    ...(ownItems.length ? [{ heading: title }, ...ownItems, { separator: true }] : []),
    { heading: groupCount(plan.group) },
    ...batch
  ];
}

/** What the Copy and Paste of the Inspector's actions do: Copy takes content from a page (the layers selected together
 *  with it, as planned when the menu was built), Paste goes after or inside the selection, on a page or in a component
 *  edited everywhere. */
export function clipboardActions(owner: OwnerRef, plan: ReturnType<typeof planLayers>): CopyPasteActions {
  return {
    copy: plan && owner.kind === 'page' ? () => void asPlanned(plan, async (p) => void copySelection(p))() : null,
    paste: () => void pasteFromMenu()
  };
}

/** Edit with AI, plus a menu of everything else that can be done to the selection. */
export function SelectionActions({
  title,
  selection,
  items,
  group,
  ask = true
}: {
  title: string;
  selection: ElementRef;
  items: MenuItem[];
  group?: string;
  ask?: boolean;
}) {
  const menu = useMenu();
  // A live session's viewer has no AI, and a collaborator only while the host allows it (#2778).
  const offered = useStore(editWithAiOffered);
  // A collection layout's request is about the whole layout, as one of its layers' is: never named as about these alone.
  const together = !!group && selection.owner.kind !== 'template' && selection.owner.kind !== 'archive';
  // Try variations… (#5176): the author's own, on an element of a page or the shared header or footer.
  const variations = useStore((s) => variationsOfferedOn(s, selection));
  return (
    <>
      {ask && offered && (
        <Tooltip label="Edit with AI" shortcut="askAi">
          <button
            className="icon-btn"
            aria-label={`Edit ${together ? `the ${group} selected` : title} with AI…`}
            onClick={() => askAiAbout(selection, true)}
          >
            <Sparkles />
          </button>
        </Tooltip>
      )}
      {ask && offered && variations && (
        <Tooltip label="Try variations">
          <button
            className="icon-btn"
            aria-label={`Try variations of ${together ? `the ${group} selected` : title}…`}
            onClick={() => tryVariationsOn(selection, true)}
          >
            <Shuffle />
          </button>
        </Tooltip>
      )}
      {items.length > 0 && (
        <Tooltip label="More actions">
          <button
            className="icon-btn"
            {...menu.triggerProps()}
            aria-label={group ? `More actions for ${title} and the ${group} selected` : `More actions for ${title}`}
            onClick={(e) =>
              menu.openAt(e.currentTarget, items, group ? `Actions for ${title} and the ${group} selected` : `Actions for ${title}`)
            }
          >
            <Ellipsis />
          </button>
        </Tooltip>
      )}
      {menu.node}
    </>
  );
}
