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
import { assetUsages } from '@engine/apply';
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

const word = (a: AssetRecord) => (a.kind === 'document' ? 'document' : a.kind === 'video' ? 'video' : a.kind === 'audio' ? 'recording' : 'image');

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
function lostUse(before: ProjectState, next: ProjectState, assetId: string, usages?: [Record<string, number>, Record<string, number>]): boolean {
  const [then, now] = usages ?? [assetUsages(before), assetUsages(next)];
  if ((now[assetId] ?? 0) < (then[assetId] ?? 0)) return true;
  const after = new Map(assetPlaces(next, assetId).map((p) => [p.key, p.count]));
  return assetPlaces(before, assetId).some((p) => (after.get(p.key) ?? 0) < p.count);
}

/** Only the replacement itself, with the deletion: what a Replace answer lets a batch do to the file's uses. */
const onlyReplacing = (ops: readonly EditOperation[], assetId: string) => ops.every((o) => o.type === 'asset.replace' || o.type === 'asset.remove') && ops.some((o) => o.type === 'asset.replace' && o.assetId === assetId && o.withAssetId !== assetId);

/**
 * Asks the author about each file the batch deletes that is used, or was when the run started (the run's checkpoint,
 * which takes in what the author saved during it), unless they already decided on it, having seen every place it is
 * used. Uses are counted as the engine and Assets count them. Null lets the batch go on to the engine, which still
 * refuses a file with uses left; otherwise the outcome that says why nothing was applied. A file the author keeps after
 * the run already removed some of its uses ends the run, which puts the whole project back as it was
 * (ToolHost.revertRun).
 */
export async function confirmAssetRemovals(ops: readonly EditOperation[], state: ProjectState, host: ToolHost, expectedRevision: number, requested?: RequestedScope): Promise<ToolOutcome | null> {
  // A batch the app would refuse anyway is refused before the author is asked: one planned against an older revision,
  // or asking for less than the whole site, which a deletion always reaches.
  if (expectedRevision !== host.revision() || (requested && requested.kind !== 'site')) return null;
  const decided = host.assetRemovals;
  for (const op of ops) {
    if (op.type !== 'asset.remove') continue;
    const asset = Object.hasOwn(state.assets.assets, op.assetId) ? state.assets.assets[op.assetId] : undefined;
    if (!asked(asset)) continue;
    // So is a deletion beyond what the run may change: its scope says why, and widening it comes first.
    if (host.outsideReach?.([op])) continue;
    const name = `“${asset.name}”`;
    const choice = decided?.get(op.assetId);
    // Kept is kept, however many uses are left: the author may have changed one themselves since.
    if (choice?.choice === 'keep') return toolError('SCOPE_MISMATCH', `Nothing was applied: the author chose to keep ${name} and every place it is used. Do not delete it or change those uses in this request.`, { recoverable: false });
    const start = host.runStart?.() ?? null;
    const now = assetUsages(state)[op.assetId] ?? 0;
    const then = start ? (assetUsages(start)[op.assetId] ?? 0) : 0;
    // The replacement took over every use (nothing else may remove one, see assetUseLoss): it goes as they chose.
    if (choice?.choice === 'replace' && !now) continue;
    // Unused all along: deleted as the request asks, with nothing to ask. Not after an answer that chose nothing: the
    // author may have taken the uses away themselves since, which says nothing of the file.
    if (!now && !then && choice?.choice !== 'unanswered') continue;
    const lost = start ? lostUse(start, state, op.assetId) : false;
    const before = start ? assetPlaces(start, op.assetId) : [];
    const after = new Map(assetPlaces(state, op.assetId).map((p) => [p.key, p]));
    // Each place once, the run's start first, with the more uses it has had.
    const places = [...before.map((p) => ((after.get(p.key)?.count ?? 0) > p.count ? after.get(p.key)! : p)), ...[...after.values()].filter((p) => !before.some((b) => b.key === p.key))];
    const keys = new Set(places.map((p) => p.key));
    const seen = !!choice && [...keys].every((k) => choice.places.has(k));
    if (choice?.choice === 'remove' && seen) continue;
    if (choice?.choice === 'replace' && seen) {
      if (onlyReplacing(ops, op.assetId)) continue;
      return toolError('SCOPE_MISMATCH', `Nothing was applied: the author chose to replace ${name} with another ${word(asset)} before it is deleted. Send asset.replace (assetId "${op.assetId}", withAssetId the ${word(asset)} they choose) and this asset.remove in one batch with nothing else, asking which ${word(asset)} with request_clarification first unless they already named it. Never remove its uses another way.`);
    }
    const labels = places.map(assetPlaceLabel);
    const count = Math.max(now, then);
    const where = labels.length ? labels.map((l) => `- ${l}`).join('\n') : count ? `Used ${count} time${count === 1 ? '' : 's'} on the site.` : 'Not used anywhere on the site now.';
    const detail = `${where}${lost ? '\n\nThis request has already removed some of these uses. Keeping the file puts back everything this request changed.' : ''}`;
    const options = assetRemovalChoices(asset);
    // A replacement takes over the uses there are: once some are gone, the author keeps them all or lets them all go.
    const offered = lost ? [options.keep, options.remove] : [options.keep, options.replace, options.remove];
    const question = places.length ? `Delete ${name}? It is used in ${places.length > 1 ? `${places.length} places` : 'one place'}, listed below.` : count ? `Delete ${name}? It is used on the site.` : `Delete ${name}? It is not used on the site now.`;
    const answer = await (host.confirm ? host.confirm(question, offered, detail) : host.ask(`${question}\n${detail}`, offered));
    if (host.signal?.aborted) return toolError('CANCELLED', 'Canceled', { recoverable: false });
    const placesText = labels.length ? ` It is used in: ${labels.join('; ')}.` : '';
    if (answer === options.remove) {
      decided?.set(op.assetId, { choice: 'remove', places: keys });
      continue;
    }
    if (answer === options.replace && !lost) {
      decided?.set(op.assetId, { choice: 'replace', places: keys });
      return toolError('SCOPE_MISMATCH', `Nothing was applied: the author chose to replace ${name} with another ${word(asset)}, then delete it.${placesText} Ask which ${word(asset)} with request_clarification (assetIds lets them choose by sight) unless they already named it, then send asset.replace (assetId "${op.assetId}", withAssetId their choice) and asset.remove of "${op.assetId}" in one batch with nothing else. Never remove its uses another way.`);
    }
    if (answer === options.keep || lost) {
      // Not chosen to go, with uses this request already removed: they come back with everything else it changed, and
      // the run ends.
      decided?.set(op.assetId, { choice: 'keep', places: keys });
      if (lost) host.revertRun?.(answer === options.keep ? `Did not delete ${name}, as you chose.` : `Did not delete ${name}: you did not choose to delete it with its uses.`);
      return toolError('SCOPE_MISMATCH', `Nothing was applied: the author chose to keep ${name} and every place it is used.${placesText} Do not delete it or change those uses in this request.`, { recoverable: false });
    }
    // Their own words decide nothing: nothing is deleted, its uses stay, and deleting it asks again.
    decided?.set(op.assetId, { choice: 'unanswered', places: new Set() });
    return toolError('SCOPE_MISMATCH', `Nothing was applied: asked whether to delete ${name}, the author answered: "${answer}". Follow what they said, and leave its uses as they are. Deleting it asks them again.${placesText}`);
  }
  return null;
}

/**
 * Why a change the run is about to save is refused (#2838): it leaves fewer uses of a file the author chose to keep,
 * did not choose to delete, or chose to replace (but for the replacement itself). Null when it leaves as many, or
 * nothing has been decided. Uses are counted as the engine counts them.
 */
export function assetUseLoss(decided: ReadonlyMap<string, AssetRemovalChoice>, before: ProjectState, next: ProjectState, ops: readonly EditOperation[]): ToolError | null {
  let usages: [Record<string, number>, Record<string, number>] | undefined;
  for (const [assetId, d] of decided) {
    if (d.choice === 'remove') continue;
    const name = `“${before.assets.assets[assetId]?.name ?? assetId}”`;
    if (d.choice === 'replace' && onlyReplacing(ops, assetId)) {
      // The replacement changes every place: only the places the author was shown.
      if (assetPlaces(before, assetId).every((p) => d.places.has(p.key))) continue;
      return { code: 'SCOPE_MISMATCH', message: `Nothing in this batch was applied: ${name} is now used in a place the author was not shown when they chose to replace it. Send asset.remove of it on its own to ask them again.`, recoverable: true };
    }
    usages ??= [assetUsages(before), assetUsages(next)];
    if (!lostUse(before, next, assetId, usages)) continue;
    const why = d.choice === 'replace' ? `the author chose to replace ${name} with another file, which only asset.replace does` : d.choice === 'keep' ? `the author chose to keep ${name} and every place it is used` : `the author has not chosen to delete ${name}`;
    return { code: 'SCOPE_MISMATCH', message: `Nothing in this batch was applied: it removes a use of ${name}, and ${why}. Leave its uses as they are.`, recoverable: true };
  }
  return null;
}
