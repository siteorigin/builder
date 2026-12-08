import { useId, useState } from 'react';
import { FolderPlus, FolderMinus, X } from 'lucide-react';
import {
  addToGroupOps,
  assetGroups,
  cleanGroupName,
  groupKey,
  groupNameProblem,
  groupsOf,
  GROUPS_PER_IMAGE,
  removeFromGroupOps,
  renameGroupOps,
  renameGroupProblem,
  removeGroupOps,
  type AssetGroup
} from '@shared/asset-groups';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord } from '@shared/types';
import { commitOps, getState, toast, undoAction } from '../store';
import { plural } from '../lib/storage';
import { Tooltip } from './Tooltip';

/** A change to groups as planned: its operations, its History label and what is said once it lands; or why not. */
type Planned = { ops: EditOperation[]; label: string; said: string } | { problem: string };

/**
 * Apply a change to the author's groups (#4223) as one step of History, planned, counted and named from the project as
 * it is at that moment, and sent against that revision: a change made meanwhile (another window, the AI) is refused
 * rather than undone by this one. True once it has landed (or there was nothing to change), the problem when there was
 * one to say, false when it was refused.
 */
async function applyGroupChange(plan: (images: AssetRecord[]) => Planned): Promise<true | false | string> {
  const snap = getState().snapshot;
  if (!snap) return false;
  const planned = plan(Object.values(snap.state.assets.assets).filter((a) => a?.kind === 'image'));
  if ('problem' in planned) return planned.problem;
  if (!planned.ops.length) return true;
  const r = await commitOps(planned.ops, planned.label, undefined, snap.revision);
  if (!r) return false;
  toast(planned.said, 'info', undoAction(r));
  return true;
}

const imagesWord = (n: number) => plural(n, 'image', 'images');

/** The images among `all` that `ids` names, in the order named. */
const among = (all: readonly AssetRecord[], ids: readonly string[]) => {
  const byId = new Map(all.map((a) => [a.id, a]));
  return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
};

/** The images still in the library among `ids`, as the project has them now. */
const current = (ids: readonly string[]) =>
  among(
    Object.values(getState().snapshot?.state.assets.assets ?? {}).filter((a) => a?.kind === 'image'),
    ids
  );

/**
 * Put images in a group of the author's, or take them out of one: a name, typed or chosen from the groups there are,
 * then Add to group or Remove from group. Assets shows it for the images selected, and in an image's details for that
 * image. `start` is the name it opens with (the group being shown).
 */
export function GroupEditor({
  ids,
  groups,
  start = '',
  disabled
}: {
  /** The images it changes. */
  ids: readonly string[];
  /** Every group in the library, for the suggestions. */
  groups: AssetGroup[];
  start?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const [name, setName] = useState(start);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const images = current(ids);
  const existing = groups.find((g) => g.key === groupKey(name));
  // Remove is for a group some of the images are in.
  const removable = !!existing && images.some((a) => groupsOf(a).some((g) => groupKey(g) === existing.key));
  const run = async (adding: boolean) => {
    const why = groupNameProblem(name);
    if (why) return setProblem(why);
    setProblem(null);
    setBusy(true);
    try {
      // Which images change, and how many to say, are read from the project as it is when the button is pressed.
      const key = groupKey(name);
      const r = await applyGroupChange((all): Planned => {
        const chosen = among(all, ids);
        if (!chosen.length) return { problem: 'Select the images first.' };
        const named = assetGroups(all).find((g) => g.key === key)?.label ?? cleanGroupName(name);
        const changing = chosen.filter((a) => groupsOf(a).some((g) => groupKey(g) === key) !== adding);
        const full = adding ? changing.find((a) => groupsOf(a).length >= GROUPS_PER_IMAGE) : undefined;
        if (full) return { problem: `${full.name || 'An image'} is already in ${GROUPS_PER_IMAGE} groups, the most one image can be in.` };
        if (!changing.length)
          return {
            problem: adding
              ? `${chosen.length === 1 ? 'It is' : 'They are'} already in ${named}.`
              : `${chosen.length === 1 ? 'It isn’t' : 'None of them are'} in ${named}.`
          };
        const n = changing.length;
        return adding
          ? {
              ops: addToGroupOps(changing, name, all),
              label: `Add ${imagesWord(n)} to group ${named}`,
              said: `Added ${imagesWord(n)} to ${named}.`
            }
          : {
              ops: removeFromGroupOps(changing, key),
              label: `Take ${imagesWord(n)} out of group ${named}`,
              said: `Took ${imagesWord(n)} out of ${named}. They stay in the library.`
            };
      });
      if (typeof r === 'string') setProblem(r);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="asset-group-form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(true);
      }}
    >
      <label className="asset-order-label" htmlFor={`${id}-name`}>
        Group
      </label>
      <input
        id={`${id}-name`}
        className="input sm"
        list={`${id}-groups`}
        value={name}
        placeholder={groups.length ? 'Choose or name a group' : 'Name a new group'}
        aria-describedby={problem ? `${id}-problem` : undefined}
        aria-invalid={problem ? true : undefined}
        disabled={disabled || busy}
        onChange={(e) => {
          setName(e.target.value);
          setProblem(null);
        }}
      />
      <datalist id={`${id}-groups`}>
        {groups.map((g) => (
          <option key={g.key} value={g.label} />
        ))}
      </datalist>
      <div className="asset-group-actions">
        <button type="submit" className="btn btn-sm" disabled={disabled || busy || !name.trim() || !images.length}>
          <FolderPlus /> {existing ? 'Add to group' : 'Add to new group'}
        </button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={disabled || busy || !removable} onClick={() => void run(false)}>
          <FolderMinus /> Remove from group
        </button>
      </div>
      {problem && (
        <p className="asset-group-problem" id={`${id}-problem`} role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** The groups one image is in, each with a button that takes it out of that group (the image stays). */
export function ImageGroups({ image, disabled }: { image: AssetRecord; disabled?: boolean }) {
  const mine = groupsOf(image);
  if (!mine.length) return <p className="asset-group-none">Not in any group.</p>;
  return (
    <ul className="asset-group-chips" aria-label="Groups it is in">
      {mine.map((g) => (
        <li key={groupKey(g)} className="asset-group-chip">
          <span>{g}</span>
          {!disabled && (
            <Tooltip label={`Take it out of ${g}`}>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={`Take it out of ${g}`}
                onClick={() =>
                  void applyGroupChange((all) => ({
                    ops: removeFromGroupOps(among(all, [image.id]), groupKey(g)),
                    label: `Take ${image.name || 'image'} out of group ${g}`,
                    said: `Took it out of ${g}. It stays in the library.`
                  }))
                }
              >
                <X />
              </button>
            </Tooltip>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Rename or remove the group being shown. Neither touches an image's file or its uses: renaming changes the name every
 * image in it carries, and removing takes every image out of it, each as one step of History. A rename moves the filter
 * to the new name (`follow`), which it shows once its images arrive, and back (`unfollow`) if the rename doesn't land.
 */
export function GroupTools({
  group,
  follow,
  unfollow
}: {
  group: AssetGroup;
  follow: (to: string, from: string) => void;
  unfollow: (to: string, from: string) => void;
}) {
  const id = useId();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // One rename at a time: a second sent before the first lands would be refused, and take the filter back with it.
  const [sending, setSending] = useState(false);
  if (renaming !== null)
    return (
      <form
        className="asset-group-form"
        onSubmit={(e) =>
          void (async () => {
            e.preventDefault();
            const to = cleanGroupName(renaming);
            const toKey = groupKey(to);
            let changes = 0;
            const plan = (all: AssetRecord[]): Planned => {
              const why = renameGroupProblem(all, group.key, renaming);
              if (why) return { problem: why };
              const ops = renameGroupOps(all, group.key, to);
              changes = ops.length;
              return { ops, label: `Rename group ${group.label} to ${to}`, said: `Renamed ${group.label} to ${to}.` };
            };
            // Planned first without sending, so the filter follows only a rename that will be sent.
            const images = Object.values(getState().snapshot?.state.assets.assets ?? {}).filter((a) => a?.kind === 'image');
            const first = plan(images);
            if ('problem' in first) return setProblem(first.problem);
            // Every image already spelled that way: nothing to change.
            if (!changes) return setRenaming(null);
            if (sending) return;
            setSending(true);
            if (toKey !== group.key) follow(toKey, group.key);
            try {
              const r = await applyGroupChange(plan);
              if (r === true) setRenaming(null);
              else {
                if (toKey !== group.key) unfollow(toKey, group.key);
                if (typeof r === 'string') setProblem(r);
              }
            } finally {
              setSending(false);
            }
          })()
        }
      >
        <label className="asset-order-label" htmlFor={`${id}-rename`}>
          New name
        </label>
        <input
          id={`${id}-rename`}
          className="input sm"
          autoFocus
          value={renaming}
          disabled={sending}
          aria-describedby={problem ? `${id}-problem` : undefined}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => {
            setRenaming(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setRenaming(null);
            }
          }}
        />
        <div className="asset-group-actions">
          <button type="submit" className="btn btn-sm" disabled={sending || !renaming.trim()}>
            Rename
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRenaming(null)}>
            Cancel
          </button>
        </div>
        {problem && (
          <p className="asset-group-problem" id={`${id}-problem`} role="alert">
            {problem}
          </p>
        )}
      </form>
    );
  return (
    <div className="asset-group-actions asset-group-tools">
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRenaming(group.label)}>
        Rename group
      </button>
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        onClick={() =>
          void applyGroupChange((all) => {
            const ops = removeGroupOps(all, group.key);
            return {
              ops,
              label: `Remove group ${group.label}`,
              said: `Removed the group ${group.label}. Its ${imagesWord(ops.length)} stay in the library.`
            };
          })
        }
      >
        Remove group
      </button>
    </div>
  );
}
