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
import { assetPlaceLabel, assetPlaces, type AssetPlace } from '@engine/asset-places';
import type { RequestedScope } from './scope';
import type { ToolHost, ToolOutcome } from './tools';
import { toolError } from './result';

/**
 * The author's answer for one file, kept for the rest of the run, with the uses they were shown: keep it with every
 * use; replace its uses with another file, then delete it; or delete it with the uses. A use they were not shown asks
 * again.
 */
export interface AssetRemovalChoice {
  choice: 'keep' | 'replace' | 'remove';
  uses: ReadonlySet<string>;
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

const useKeys = (places: readonly AssetPlace[]) => new Set(places.flatMap((p) => p.uses));

/** Whether `next` has lost a use of the file that `before` has: one of its uses gone, or fewer in all. */
function lostUse(before: ProjectState, next: ProjectState, assetId: string): boolean {
  const now = useKeys(assetPlaces(next, assetId));
  return [...useKeys(assetPlaces(before, assetId))].some((k) => !now.has(k)) || (assetUsages(before)[assetId] ?? 0) > (assetUsages(next)[assetId] ?? 0);
}

/**
 * Asks the author about each file the batch deletes that is used, or was when the run started (the run's checkpoint,
 * which takes in what the author saved during it), unless they already decided on it, having seen every use it has.
 * Null lets the batch go on to the engine, which still refuses a file with uses left; otherwise the outcome that says
 * why nothing was applied. A file the author keeps after the run already removed some of its uses ends the run, which
 * puts the whole project back as it was (ToolHost.revertRun).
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
    const start = host.runStart?.() ?? null;
    const before = start ? assetPlaces(start, op.assetId) : [];
    const after = assetPlaces(state, op.assetId);
    const lost = start ? lostUse(start, state, op.assetId) : false;
    const shown = new Set(before.map((p) => p.key));
    const places = [...before, ...after.filter((p) => !shown.has(p.key))];
    const uses = new Set([...useKeys(before), ...useKeys(after)]);
    const count = Math.max(assetUsages(state)[op.assetId] ?? 0, start ? (assetUsages(start)[op.assetId] ?? 0) : 0);
    // Unused all along: deleted as the request asks, with nothing to ask.
    if (!uses.size && !count) continue;
    const choice = decided?.get(op.assetId);
    if (choice?.choice === 'keep') return toolError('SCOPE_MISMATCH', `Nothing was applied: the author chose to keep ${name} and every place it is used. Do not delete it or change those uses in this request.`, { recoverable: false });
    const seen = !!choice && [...uses].every((u) => choice.uses.has(u));
    if (choice?.choice === 'remove' && seen) continue;
    if (choice?.choice === 'replace' && seen) {
      // Only the replacement the author chose clears its uses, sent with the deletion and nothing else.
      if (ops.every((o) => o.type === 'asset.replace' || o.type === 'asset.remove') && ops.some((o) => o.type === 'asset.replace' && o.assetId === op.assetId && o.withAssetId !== op.assetId)) continue;
      return toolError('SCOPE_MISMATCH', `Nothing was applied: the author chose to replace ${name} with another ${word(asset)} before it is deleted. Send asset.replace (assetId "${op.assetId}", withAssetId the ${word(asset)} they choose) and this asset.remove in one batch with nothing else, asking which ${word(asset)} with request_clarification first unless they already named it. Never remove its uses another way.`);
    }
    const labels = places.map(assetPlaceLabel);
    const where = labels.length ? labels.map((l) => `- ${l}`).join('\n') : `Used ${count} time${count === 1 ? '' : 's'} on the site.`;
    const detail = `${where}${lost ? '\n\nThis request has already removed some of these uses. Keeping the file puts back everything this request changed.' : ''}`;
    const options = assetRemovalChoices(asset);
    // A replacement takes over the uses there are: once some are gone, the author keeps them all or lets them all go.
    const offered = lost ? [options.keep, options.remove] : [options.keep, options.replace, options.remove];
    const question = places.length ? `Delete ${name}? It is used in ${places.length > 1 ? `${places.length} places` : 'one place'}, listed below.` : `Delete ${name}? It is used on the site.`;
    const answer = await (host.confirm ? host.confirm(question, offered, detail) : host.ask(`${question}\n${detail}`, offered));
    if (host.signal?.aborted) return toolError('CANCELLED', 'Canceled', { recoverable: false });
    const placesText = labels.length ? ` It is used in: ${labels.join('; ')}.` : '';
    if (answer === options.remove) {
      decided?.set(op.assetId, { choice: 'remove', uses });
      continue;
    }
    if (answer === options.replace && !lost) {
      decided?.set(op.assetId, { choice: 'replace', uses });
      return toolError('SCOPE_MISMATCH', `Nothing was applied: the author chose to replace ${name} with another ${word(asset)}, then delete it.${placesText} Ask which ${word(asset)} with request_clarification (assetIds lets them choose by sight) unless they already named it, then send asset.replace (assetId "${op.assetId}", withAssetId their choice) and asset.remove of "${op.assetId}" in one batch with nothing else. Never remove its uses another way.`);
    }
    if (answer === options.keep || lost) {
      // Not chosen to go, with uses this request already removed: they come back with everything else it changed, and
      // the run ends.
      decided?.set(op.assetId, { choice: 'keep', uses });
      if (lost) host.revertRun?.(answer === options.keep ? `Did not delete ${name}, as you chose.` : `Did not delete ${name}: you did not choose to delete it with its uses.`);
      return toolError('SCOPE_MISMATCH', `Nothing was applied: the author chose to keep ${name} and every place it is used.${placesText} Do not delete it or change those uses in this request.`, { recoverable: false });
    }
    // Their own words: no choice made, so nothing is deleted and nothing about the file is decided.
    return toolError('SCOPE_MISMATCH', `Nothing was applied: asked whether to delete ${name}, the author answered: "${answer}". Follow what they said. Deleting it asks them again.${placesText}`);
  }
  return null;
}

/**
 * Why a change the run is about to save is refused (#2838): it removes a use of a file the author chose to keep, or
 * to replace by any way but the replacement itself. Null when it removes none, or nothing has been decided.
 */
export function assetUseLoss(decided: ReadonlyMap<string, AssetRemovalChoice>, before: ProjectState, next: ProjectState, ops: readonly EditOperation[]): ToolError | null {
  for (const [assetId, d] of decided) {
    if (d.choice === 'remove') continue;
    if (d.choice === 'replace' && ops.every((o) => o.type === 'asset.replace' || o.type === 'asset.remove') && ops.some((o) => o.type === 'asset.replace' && o.assetId === assetId)) continue;
    if (!lostUse(before, next, assetId)) continue;
    const name = `“${before.assets.assets[assetId]?.name ?? assetId}”`;
    const why = d.choice === 'keep' ? `the author chose to keep ${name} and every place it is used` : `the author chose to replace ${name} with another file, which only asset.replace does`;
    return { code: 'SCOPE_MISMATCH', message: `Nothing in this batch was applied: it removes a use of ${name}, and ${why}. Leave its uses as they are.`, recoverable: true };
  }
  return null;
}
