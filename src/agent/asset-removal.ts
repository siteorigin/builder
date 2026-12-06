/**
 * Deleting a library file that is in use (#2838). Assets refuses to delete an image, video, recording or document the
 * site still uses until its uses are replaced or removed, and the engine's asset.remove refuses it too. A run could get
 * past both by removing the uses itself first (a gallery row and its caption on another page), so a run deletes a file
 * that is used, or was used when the request started, only once the author has seen every place it is used and chosen
 * to: the app asks, in its own words, and the model never words or answers that question. What they choose holds for
 * the rest of the request, at every change it saves (assetUseLoss).
 */
import type { EditOperation, ToolError } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { assetUsages } from '@pipeline/apply';
import { assetPlaceLabel, assetPlaces } from '@engine/asset-places';
import type { RequestedScope } from './scope';
import type { ToolHost, ToolOutcome } from './tools';
import { toolError } from './result';

/**
 * The author's answer for one file, kept for the rest of the run, with the places they were shown: keep it with every
 * use; replace its uses with another file, then delete it; or delete it with the uses. `unanswered`: they answered in
 * their own words, which decides nothing, so deleting it asks again; its uses are kept meanwhile. A place they were not
 * shown asks again.
 */
export interface AssetRemovalChoice {
  choice: 'keep' | 'replace' | 'remove' | 'unanswered';
  places: ReadonlySet<string>;
}

/** Files whose deletion the author decides: fonts keep their own path, where the engine settles a used family's styles. */
const asked = (a: AssetRecord | undefined): a is AssetRecord => !!a && a.kind !== 'font';

const word = (a: AssetRecord) =>
  a.kind === 'document' ? 'document' : a.kind === 'video' ? 'video' : a.kind === 'audio' ? 'recording' : 'image';

/** The answers the app offers, worded for the kind of file. */
export function assetRemovalChoices(a: AssetRecord): { keep: string; replace: string; remove: string } {
  const w = word(a);
  return {
    keep: `Keep the ${w} and its uses`,
    replace: a.kind === 'document' ? 'Point its links at another document, then delete it' : `Replace it with another ${w}, then delete it`,
    remove: a.kind === 'document' ? 'Delete it and remove its links' : 'Delete it and remove its uses'
  };
}

/**
 * Whether `next` has fewer uses of the file than `before`, in all or in any one place `before` names: a use moved from
 * one page to another still takes it from the first.
 */
function lostUse(
  before: ProjectState,
  next: ProjectState,
  assetId: string,
  usages?: [Record<string, number>, Record<string, number>]
): boolean {
  const [then, now] = usages ?? [assetUsages(before), assetUsages(next)];
  if ((now[assetId] ?? 0) < (then[assetId] ?? 0)) return true;
  const after = new Map(assetPlaces(next, assetId).map((p) => [p.key, p.count]));
  return assetPlaces(before, assetId).some((p) => (after.get(p.key) ?? 0) < p.count);
}

/** Only the replacement itself, with the deletion: what a Replace answer lets a batch do to the file's uses. */
const onlyReplacing = (ops: readonly EditOperation[], assetId: string) =>
  ops.every((o) => o.type === 'asset.replace' || o.type === 'asset.remove') &&
  ops.some((o) => o.type === 'asset.replace' && o.assetId === assetId && o.withAssetId !== assetId);

/** A file the batch deletes that the author is asked about, with every place it is used, or was when the run started. */
interface Asking {
  assetId: string;
  asset: AssetRecord;
  name: string;
  keys: Set<string>;
  labels: string[];
  count: number;
  /** The run has already taken some of its uses away. */
  lost: boolean;
}

/**
 * Asks the author about the files the batch deletes that are used, or were when the run started (the run's checkpoint,
 * which takes in what the author saved during it), unless they already decided on each, having seen every place it is
 * used. Uses are counted as the engine and Assets count them. Every file the batch deletes is weighed before anything is
 * asked, so a batch the author's earlier answers refuse asks nothing, and the files that need an answer are asked about
 * together (#3098): one question for the whole batch, however many files it deletes. Null lets the batch go on to the
 * engine, which still refuses a file with uses left; otherwise the outcome that says why nothing was applied. A file the
 * author keeps after the run already removed some of its uses ends the run, which puts the whole project back as it was
 * (ToolHost.revertRun).
 */
export async function confirmAssetRemovals(
  ops: readonly EditOperation[],
  state: ProjectState,
  host: ToolHost,
  expectedRevision: number,
  requested?: RequestedScope
): Promise<ToolOutcome | null> {
  // A batch the app would refuse anyway is refused before the author is asked: one planned against an older revision,
  // or asking for less than the whole site, which a deletion always reaches.
  if (expectedRevision !== host.revision() || (requested && requested.kind !== 'site')) return null;
  const decided = host.assetRemovals;
  const start = host.runStart?.() ?? null;
  let usages: [Record<string, number> | null, Record<string, number>] | undefined;
  const asking: Asking[] = [];
  for (const op of ops) {
    if (op.type !== 'asset.remove' || asking.some((a) => a.assetId === op.assetId)) continue;
    const asset = Object.hasOwn(state.assets.assets, op.assetId) ? state.assets.assets[op.assetId] : undefined;
    if (!asked(asset)) continue;
    // So is a deletion beyond what the run may change: its scope says why, and widening it comes first.
    if (host.outsideReach?.([op])) continue;
    const name = `“${asset.name}”`;
    const choice = decided?.get(op.assetId);
    // Kept is kept, however many uses are left: the author may have changed one themselves since.
    if (choice?.choice === 'keep')
      return toolError(
        'SCOPE_MISMATCH',
        `Nothing was applied: the author chose to keep ${name} and every place it is used. Do not delete it or change those uses in this request.`,
        { recoverable: false }
      );
    usages ??= [start ? assetUsages(start) : null, assetUsages(state)];
    const now = usages[1][op.assetId] ?? 0;
    const then = usages[0]?.[op.assetId] ?? 0;
    // The replacement took over every use (nothing else may remove one, see assetUseLoss): it goes as they chose.
    if (choice?.choice === 'replace' && !now) continue;
    // Unused all along: deleted as the request asks, with nothing to ask. Not after an answer that chose nothing: the
    // author may have taken the uses away themselves since, which says nothing of the file.
    if (!now && !then && choice?.choice !== 'unanswered') continue;
    const lost = start ? lostUse(start, state, op.assetId) : false;
    const before = start ? assetPlaces(start, op.assetId) : [];
    const after = new Map(assetPlaces(state, op.assetId).map((p) => [p.key, p]));
    // Each place once, the run's start first, with the more uses it has had.
    const places = [
      ...before.map((p) => ((after.get(p.key)?.count ?? 0) > p.count ? after.get(p.key)! : p)),
      ...[...after.values()].filter((p) => !before.some((b) => b.key === p.key))
    ];
    const keys = new Set(places.map((p) => p.key));
    const seen = !!choice && [...keys].every((k) => choice.places.has(k));
    if (choice?.choice === 'remove' && seen) continue;
    if (choice?.choice === 'replace' && seen) {
      if (onlyReplacing(ops, op.assetId)) continue;
      return toolError(
        'SCOPE_MISMATCH',
        `Nothing was applied: the author chose to replace ${name} with another ${word(asset)} before it is deleted. Send asset.replace (assetId "${op.assetId}", withAssetId the ${word(asset)} they choose) and this asset.remove in one batch with nothing else, asking which ${word(asset)} with request_clarification first unless they already named it. Never remove its uses another way.`
      );
    }
    asking.push({ assetId: op.assetId, asset, name, keys, labels: places.map(assetPlaceLabel), count: Math.max(now, then), lost });
  }
  if (!asking.length) return null;
  return asking.length === 1 ? askOne(asking[0], host) : askAll(asking, host);
}

/** One file to ask about: its places, and the answers worded for its kind, Replace among them while it has every use. */
async function askOne(a: Asking, host: ToolHost): Promise<ToolOutcome | null> {
  const { assetId, asset, name, keys, labels, count, lost } = a;
  const decided = host.assetRemovals;
  const where = labels.length
    ? labels.map((l) => `- ${l}`).join('\n')
    : count
      ? `Used ${count} time${count === 1 ? '' : 's'} on the site.`
      : 'Not used anywhere on the site now.';
  const detail = `${where}${lost ? '\n\nThis request has already removed some of these uses. Keeping the file puts back everything this request changed.' : ''}`;
  const options = assetRemovalChoices(asset);
  // A replacement takes over the uses there are: once some are gone, the author keeps them all or lets them all go.
  const offered = lost ? [options.keep, options.remove] : [options.keep, options.replace, options.remove];
  const question = labels.length
    ? `Delete ${name}? It is used in ${labels.length > 1 ? `${labels.length} places` : 'one place'}, listed below.`
    : count
      ? `Delete ${name}? It is used on the site.`
      : `Delete ${name}? It is not used on the site now.`;
  const answer = await (host.confirm ? host.confirm(question, offered, detail) : host.ask(`${question}\n${detail}`, offered));
  if (host.signal?.aborted) return toolError('CANCELLED', 'Canceled', { recoverable: false });
  const placesText = labels.length ? ` It is used in: ${labels.join('; ')}.` : '';
  if (answer === options.remove) {
    decided?.set(assetId, { choice: 'remove', places: keys });
    return null;
  }
  if (answer === options.replace && !lost) {
    decided?.set(assetId, { choice: 'replace', places: keys });
    return toolError(
      'SCOPE_MISMATCH',
      `Nothing was applied: the author chose to replace ${name} with another ${word(asset)}, then delete it.${placesText} Ask which ${word(asset)} with request_clarification (assetIds lets them choose by sight) unless they already named it, then send asset.replace (assetId "${assetId}", withAssetId their choice) and asset.remove of "${assetId}" in one batch with nothing else. Never remove its uses another way.`
    );
  }
  if (answer === options.keep || lost) {
    // Not chosen to go, with uses this request already removed: they come back with everything else it changed, and
    // the run ends.
    decided?.set(assetId, { choice: 'keep', places: keys });
    if (lost)
      host.revertRun?.(
        answer === options.keep
          ? `Did not delete ${name}, as you chose.`
          : `Did not delete ${name}: you did not choose to delete it with its uses.`
      );
    return toolError(
      'SCOPE_MISMATCH',
      `Nothing was applied: the author chose to keep ${name} and every place it is used.${placesText} Do not delete it or change those uses in this request.`,
      { recoverable: false }
    );
  }
  // Their own words decide nothing: nothing is deleted, its uses stay, and deleting it asks again.
  decided?.set(assetId, { choice: 'unanswered', places: new Set() });
  return toolError(
    'SCOPE_MISMATCH',
    `Nothing was applied: asked whether to delete ${name}, the author answered: "${answer}". Follow what they said, and leave its uses as they are. Deleting it asks them again.${placesText}`
  );
}

/** The answers to the one question about several files (#3098): all of them go with their uses, or all of them stay. */
export const ASSET_REMOVALS_KEEP = 'Keep these files and their uses';
export const ASSET_REMOVALS_REMOVE = 'Delete them all and remove their uses';

/**
 * Several files to ask about, in one question: each file with its places. The answer holds for every file listed: Delete
 * lets them all go, and anything else keeps them all, putting back everything the request changed when it already took
 * some of their uses away. Replacing one with another file is a single file's answer: the author asks for it in their
 * own words, which keeps them all for now, and deleting one again asks about it alone.
 */
async function askAll(asking: Asking[], host: ToolHost): Promise<ToolOutcome | null> {
  const decided = host.assetRemovals;
  const lost = asking.some((a) => a.lost);
  const used = asking.filter((a) => a.labels.length || a.count).length;
  const files = asking.map(({ name, labels, count, lost: gone }) => {
    const where = labels.length
      ? labels.map((l) => `- ${l}`).join('\n')
      : count
        ? `- Used ${count} time${count === 1 ? '' : 's'} on the site`
        : '- Not used anywhere on the site now';
    return `${name}${gone ? ' (this request has already removed some of its uses)' : ''}\n${where}`;
  });
  const detail = `${lost ? 'This request has already removed some of these uses. Keeping the files puts back everything this request changed.\n\n' : ''}${files.join('\n\n')}`;
  const question = `Delete ${asking.length} files? ${used === asking.length ? 'Each is used on the site, or was before this request' : used ? 'Some are used on the site, or were before this request' : 'None is used on the site now'}: where is listed below.`;
  const offered = [ASSET_REMOVALS_KEEP, ASSET_REMOVALS_REMOVE];
  const answer = await (host.confirm ? host.confirm(question, offered, detail) : host.ask(`${question}\n${detail}`, offered));
  if (host.signal?.aborted) return toolError('CANCELLED', 'Canceled', { recoverable: false });
  const names = asking.map((a) => a.name).join(', ');
  const placesText = asking
    .filter((a) => a.labels.length)
    .map((a) => ` ${a.name} is used in: ${a.labels.join('; ')}.`)
    .join('');
  if (answer === ASSET_REMOVALS_REMOVE) {
    for (const a of asking) decided?.set(a.assetId, { choice: 'remove', places: a.keys });
    return null;
  }
  if (answer === ASSET_REMOVALS_KEEP || lost) {
    for (const a of asking) decided?.set(a.assetId, { choice: 'keep', places: a.keys });
    if (lost)
      host.revertRun?.(
        answer === ASSET_REMOVALS_KEEP
          ? `Did not delete ${names}, as you chose.`
          : `Did not delete ${names}: you did not choose to delete them with their uses.`
      );
    return toolError(
      'SCOPE_MISMATCH',
      `Nothing was applied: the author chose to keep ${names} and every place each is used.${placesText} Do not delete them or change those uses in this request.`,
      { recoverable: false }
    );
  }
  for (const a of asking) decided?.set(a.assetId, { choice: 'unanswered', places: new Set() });
  return toolError(
    'SCOPE_MISMATCH',
    `Nothing was applied: asked whether to delete ${names}, the author answered: "${answer}". Follow what they said, and leave their uses as they are. To replace one with another file, delete it in a batch of its own, which asks about it alone; deleting any of them asks them again.${placesText}`
  );
}

/**
 * Why a change the run is about to save is refused (#2838): it leaves fewer uses of a file the author chose to keep,
 * did not choose to delete, or chose to replace (but for the replacement itself). Null when it leaves as many, or
 * nothing has been decided. Uses are counted as the engine counts them.
 */
export function assetUseLoss(
  decided: ReadonlyMap<string, AssetRemovalChoice>,
  before: ProjectState,
  next: ProjectState,
  ops: readonly EditOperation[]
): ToolError | null {
  let usages: [Record<string, number>, Record<string, number>] | undefined;
  for (const [assetId, d] of decided) {
    if (d.choice === 'remove') continue;
    const name = `“${before.assets.assets[assetId]?.name ?? assetId}”`;
    if (d.choice === 'replace' && onlyReplacing(ops, assetId)) {
      // The replacement changes every place: only the places the author was shown.
      if (assetPlaces(before, assetId).every((p) => d.places.has(p.key))) continue;
      return {
        code: 'SCOPE_MISMATCH',
        message: `Nothing in this batch was applied: ${name} is now used in a place the author was not shown when they chose to replace it. Send asset.remove of it on its own to ask them again.`,
        recoverable: true
      };
    }
    usages ??= [assetUsages(before), assetUsages(next)];
    if (!lostUse(before, next, assetId, usages)) continue;
    const why =
      d.choice === 'replace'
        ? `the author chose to replace ${name} with another file, which only asset.replace does`
        : d.choice === 'keep'
          ? `the author chose to keep ${name} and every place it is used`
          : `the author has not chosen to delete ${name}`;
    return {
      code: 'SCOPE_MISMATCH',
      message: `Nothing in this batch was applied: it removes a use of ${name}, and ${why}. Leave its uses as they are.`,
      recoverable: true
    };
  }
  return null;
}
