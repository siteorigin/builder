import { useId, useState } from 'react';
import { FolderCheck, FolderPlus, FolderMinus, X } from 'lucide-react';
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
import { AssetPrimary } from './AssetPrimary';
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
 * then Add or Take out. Assets shows it for the images selected (`batch`), and in an image's details for that image.
 * The name can be held by the caller (`name` and `onName`), so the group being built stays put while the images shown
 * change; otherwise it starts as `start`.
 *
 * Its label says it puts images somewhere ("Put in group"), apart from the Group filter that only changes which images
 * show (#5984). For a batch each button counts what it would change: the images not yet in the group, and the ones in
 * it. Add is then the panel's one filled action (`primary`), and an Add with nothing to change says why rather than
 * telling the author afterwards.
 */
export function GroupEditor({
  ids,
  groups,
  start = '',
  name: held,
  onName,
  batch = false,
  primary = false,
  counted = false,
  onLeave,
  disabled
}: {
  /** The images it changes. */
  ids: readonly string[];
  /** Every group in the library, for the suggestions. */
  groups: AssetGroup[];
  start?: string;
  name?: string;
  onName?: (name: string) => void;
  /** For the images selected: the buttons count what they change, on one line with the name where there is room. */
  batch?: boolean;
  /** Add, while it would change something, is the filled action. */
  primary?: boolean;
  /** Some selected images are out of view: the buttons count even one, so they say they leave the rest alone. */
  counted?: boolean;
  /** Escape in the name: where the keyboard goes next (the images, for the selected ones), when it isn't reverting. */
  onLeave?: () => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [own, setOwn] = useState(start);
  const name = held ?? own;
  const setName = (next: string) => (onName ? onName(next) : setOwn(next));
  // What went wrong, and whether it is the name's fault (the field is then invalid) or the images' as they were then: a
  // note about the images goes once the images or the group change, so it never contradicts the marks and counts.
  const [said, setSaid] = useState<{ text: string; name: boolean; at: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const images = current(ids);
  const existing = groups.find((g) => g.key === groupKey(name));
  const inIt = existing ? images.filter((a) => groupsOf(a).some((g) => groupKey(g) === existing.key)).length : 0;
  const toAdd = images.length - inIt;
  // Remove is for a group some of the images are in.
  const removable = inIt > 0;
  const named = existing?.label ?? cleanGroupName(name);
  // Nothing to add: every image is in the group already. Said on the button, which stays focusable to say it.
  const allIn = !!existing && images.length > 0 && toAdd === 0;
  // Why a button can't run, said in its tooltip: it stays focusable, so the keyboard reaches the reason too.
  const addWhy = !images.length
    ? 'Select the images first.'
    : !name.trim()
      ? 'Choose a group or type a new name first.'
      : allIn
        ? images.length === 1
          ? `It is already in ${named}.`
          : `All ${images.length} are already in ${named}.`
        : undefined;
  const outWhy = !images.length
    ? 'Select the images first.'
    : !existing
      ? name.trim()
        ? `There is no group called ${cleanGroupName(name)} yet.`
        : 'Choose a group first.'
      : !removable
        ? images.length === 1
          ? `It isn’t in ${named}.`
          : `None of them are in ${named}.`
        : undefined;
  const canAdd = !disabled && !addWhy;
  const canOut = !disabled && !outWhy;
  const count = batch && images.length > 0 && (images.length > 1 || counted);
  // The words after the count are spoken always and shown where there is room (the sidebar shows "Add 3"). One span, so
  // the button's gap never opens inside its label.
  const tail = (words: string) => <span className="asset-group-tail">{words}</span>;
  // A new group is said in full everywhere, so a near-miss name never looks like the group it misses; with no name yet,
  // Add says neither.
  const typed = !!name.trim();
  const addLabel =
    count && !allIn && typed ? (
      <span>
        Add {toAdd}
        {existing ? tail(' to group') : ' to new group'}
      </span>
    ) : existing || !typed ? (
      'Add to group'
    ) : (
      'Add to new group'
    );
  const outLabel =
    count && removable ? (
      <span>
        Take {inIt} out{tail(' of group')}
      </span>
    ) : (
      'Take out of group'
    );
  // How many are in it already, with the mark their pictures carry (#5984).
  const legend =
    !existing || !inIt
      ? null
      : inIt === images.length
        ? images.length === 1
          ? 'It is in the group'
          : images.length === 2
            ? 'Both are in the group'
            : `All ${inIt} are in the group`
        : `${inIt} of ${images.length} selected ${inIt === 1 ? 'is' : 'are'} in the group`;
  const at = `${groupKey(name)}|${images.map((a) => a.id).join(',')}|${inIt}`;
  const problem = said && (said.name || said.at === at) ? said.text : null;
  const setProblem = (text: string | null, isName = false) => setSaid(text ? { text, name: isName, at } : null);
  const run = async (adding: boolean) => {
    // Pressed again while the last change saves: nothing happens. Pressed with a reason in its tooltip: it is said.
    if (busy || disabled) return;
    const why = adding ? addWhy : outWhy;
    if (why) return setProblem(why);
    const bad = groupNameProblem(name);
    if (bad) return setProblem(bad, true);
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
              said: `Took ${imagesWord(n)} out of ${named}. ${n === 1 ? 'It stays' : 'They stay'} in the library.`
            };
      });
      if (typeof r === 'string') setProblem(r);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className={`asset-group-form${batch ? ' batch' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        void run(true);
      }}
    >
      <label className="asset-order-label asset-group-label" htmlFor={`${id}-name`}>
        Put in group
      </label>
      <input
        id={`${id}-name`}
        className="input sm"
        list={`${id}-groups`}
        value={name}
        placeholder={groups.length ? 'Choose or name a group' : 'Name a new group'}
        aria-describedby={problem ? `${id}-problem` : undefined}
        aria-invalid={said?.name || undefined}
        disabled={disabled}
        // Read-only while the change saves rather than disabled, so focus stays here for the next one.
        readOnly={busy}
        onChange={(e) => {
          setName(e.target.value);
          setProblem(null);
        }}
        onKeyDown={(e) => {
          // Escape goes back to the images, where a second one stops selecting; the suggestions close on their own.
          if (e.key !== 'Escape' || !onLeave || e.defaultPrevented) return;
          e.preventDefault();
          e.stopPropagation();
          onLeave();
        }}
      />
      <datalist id={`${id}-groups`}>
        {groups.map((g) => (
          <option key={g.key} value={g.label} />
        ))}
      </datalist>
      <div className="asset-group-actions">
        {primary && <AssetPrimary on={canAdd} />}
        {/* Neither button is disabled while a change saves, so focus stays on the one pressed. */}
        <Tooltip label={disabled ? undefined : addWhy}>
          <button
            type="submit"
            className={`btn btn-sm${primary && canAdd ? ' btn-primary' : ''}`}
            aria-disabled={(!disabled && !canAdd) || undefined}
            disabled={disabled}
          >
            <FolderPlus /> {addLabel}
          </button>
        </Tooltip>
        <Tooltip label={disabled ? undefined : outWhy}>
          <button
            type="button"
            className="btn btn-sm"
            aria-disabled={(!disabled && !canOut) || undefined}
            disabled={disabled}
            onClick={() => void run(false)}
          >
            <FolderMinus /> {outLabel}
          </button>
        </Tooltip>
      </div>
      {batch && legend && (
        <span className="asset-group-in">
          <FolderCheck aria-hidden="true" />
          {legend}
        </span>
      )}
      {problem && (
        <p className="field-error asset-group-problem" id={`${id}-problem`} role="alert">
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
          <p className="field-error asset-group-problem" id={`${id}-problem`} role="alert">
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
