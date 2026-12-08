import { useId, useState } from 'react';
import { FolderPlus, FolderMinus, X } from 'lucide-react';
import {
  addToGroupOps,
  cleanGroupName,
  groupKey,
  groupNameProblem,
  groupsOf,
  GROUP_NAME_LIMIT,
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

/**
 * Apply a change to the author's groups (#4223) as one step of History, planned against the project as it is now: a
 * change made meanwhile (another window, the AI) is refused rather than undone by this one. True once it has landed.
 */
export async function applyGroupChange(plan: (images: AssetRecord[]) => EditOperation[], label: string, said: string): Promise<boolean> {
  const snap = getState().snapshot;
  if (!snap) return false;
  const images = Object.values(snap.state.assets.assets).filter((a) => a?.kind === 'image');
  const ops = plan(images);
  if (!ops.length) return true;
  const r = await commitOps(ops, label, undefined, snap.revision);
  if (!r) return false;
  toast(said, 'info', undoAction(r));
  return true;
}

const imagesWord = (n: number) => plural(n, 'image', 'images');

/** The images still in the library among `ids`, as the project has them now. */
const current = (ids: readonly string[]) => {
  const doc = getState().snapshot?.state.assets.assets ?? {};
  return ids.flatMap((id) => (Object.hasOwn(doc, id) && doc[id]?.kind === 'image' ? [doc[id]] : []));
};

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
  const label = existing?.label ?? cleanGroupName(name);
  // Remove is for a group some of the images are in.
  const removable = !!existing && images.some((a) => groupsOf(a).some((g) => groupKey(g) === existing.key));
  const run = async (adding: boolean) => {
    const why = groupNameProblem(name);
    if (why) return setProblem(why);
    if (!images.length) return setProblem('Select the images first.');
    setProblem(null);
    setBusy(true);
    try {
      const key = groupKey(name);
      const changing = images.filter((a) => groupsOf(a).some((g) => groupKey(g) === key) !== adding);
      if (!changing.length)
        return setProblem(
          adding
            ? `${images.length === 1 ? 'It is' : 'They are'} already in ${label}.`
            : `${images.length === 1 ? 'It isn’t' : 'None of them are'} in ${label}.`
        );
      const n = changing.length;
      const said = adding ? `Added ${imagesWord(n)} to ${label}.` : `Took ${imagesWord(n)} out of ${label}. They stay in the library.`;
      await applyGroupChange(
        (all) =>
          adding
            ? addToGroupOps(current(changing.map((a) => a.id)), name, all)
            : removeFromGroupOps(current(changing.map((a) => a.id)), key),
        adding ? `Add ${imagesWord(n)} to group ${label}` : `Take ${imagesWord(n)} out of group ${label}`,
        said
      );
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
        maxLength={GROUP_NAME_LIMIT}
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
                  void applyGroupChange(
                    () => removeFromGroupOps(current([image.id]), groupKey(g)),
                    `Take ${image.name || 'image'} out of group ${g}`,
                    `Took it out of ${g}. It stays in the library.`
                  )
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
 * image in it carries, and removing takes every image out of it, each as one step of History.
 */
export function GroupTools({ group, onRenamed }: { group: AssetGroup; onRenamed: (key: string) => void }) {
  // `onRenamed` is told the new name's group as the rename is sent, so the filter follows it once its images arrive,
  // and told the old one back if the rename doesn't land.
  const id = useId();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const all = () => (getState().snapshot ? Object.values(getState().snapshot!.state.assets.assets).filter((a) => a?.kind === 'image') : []);
  if (renaming !== null)
    return (
      <form
        className="asset-group-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const why = renameGroupProblem(all(), group.key, renaming);
          if (why) return setProblem(why);
          const to = cleanGroupName(renaming);
          if (to === group.label) return setRenaming(null);
          onRenamed(groupKey(to));
          const done = await applyGroupChange(
            (images) => renameGroupOps(images, group.key, to),
            `Rename group ${group.label} to ${to}`,
            `Renamed ${group.label} to ${to}.`
          );
          if (done) setRenaming(null);
          else onRenamed(group.key);
        }}
      >
        <label className="asset-order-label" htmlFor={`${id}-rename`}>
          New name
        </label>
        <input
          id={`${id}-rename`}
          className="input sm"
          autoFocus
          value={renaming}
          maxLength={GROUP_NAME_LIMIT}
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
          <button type="submit" className="btn btn-sm" disabled={!renaming.trim()}>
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
          void applyGroupChange(
            (images) => removeGroupOps(images, group.key),
            `Remove group ${group.label}`,
            `Removed the group ${group.label}. Its ${imagesWord(group.count)} stay in the library.`
          )
        }
      >
        Remove group
      </button>
    </div>
  );
}
