/**
 * Deleting a library file that is in use (#2838). Assets refuses to delete an image, video, recording or document the
 * site still uses until its uses are replaced or removed, and the engine's asset.remove refuses it too. A run could get
 * past both by removing the uses itself first (a gallery row and its caption on another page), so a run deletes a file
 * that is used, or was used when the request started, only once the author has seen every place it is used and chosen
 * to: the app asks, in its own words, and the model never words or answers that question.
 */
import type { EditOperation } from "@shared/ops";
import type { AssetRecord, ProjectState } from "@shared/types";
import { assetUsages } from "@engine/apply";
import {
  assetPlaceLabel,
  assetPlaces,
  type AssetPlace,
} from "@engine/asset-places";
import type { ToolHost, ToolOutcome } from "./tools";
import { toolError } from "./result";

/**
 * The author's answer for one file, kept for the rest of the run: keep it with every use; replace its uses with another
 * file, then delete it (`replaced` once a batch has replaced them); or delete it with the uses.
 */
export type AssetRemovalChoice = "keep" | "replace" | "replaced" | "remove";

/** Files whose deletion the author decides: fonts keep their own path, where the engine settles a used family's styles. */
const asked = (a: AssetRecord | undefined): a is AssetRecord =>
  !!a && a.kind !== "font";

const word = (a: AssetRecord) =>
  a.kind === "document"
    ? "document"
    : a.kind === "video"
      ? "video"
      : a.kind === "audio"
        ? "recording"
        : "image";

/** The three answers the app offers, worded for the kind of file. */
export function assetRemovalChoices(a: AssetRecord): {
  keep: string;
  replace: string;
  remove: string;
} {
  const w = word(a);
  return {
    keep: `Keep the ${w} and its uses`,
    replace:
      a.kind === "document"
        ? "Point its links at another document, then delete it"
        : `Replace it with another ${w}, then delete it`,
    remove:
      a.kind === "document"
        ? "Delete it and remove its links"
        : `Delete it and remove its uses`,
  };
}

/** Every place the file is used now or was used when the run started, each once, the run's start first. */
function placesOf(
  start: ProjectState | null,
  now: ProjectState,
  assetId: string,
): { places: AssetPlace[]; lost: boolean } {
  const before = start ? assetPlaces(start, assetId) : [];
  const after = assetPlaces(now, assetId);
  const current = new Map(after.map((p) => [p.key, p]));
  // A place the run took the file out of, or fewer of its uses: the request already removed something the author may keep.
  const lost =
    before.some((p) => (current.get(p.key)?.count ?? 0) < p.count) ||
    (start
      ? (assetUsages(start)[assetId] ?? 0) > (assetUsages(now)[assetId] ?? 0)
      : false);
  const seen = new Set(before.map((p) => p.key));
  return {
    places: [...before, ...after.filter((p) => !seen.has(p.key))],
    lost,
  };
}

/**
 * Asks the author about each file the batch deletes that is used, or was when the run started, and that they have not
 * already decided on in this run. Null lets the batch go on to the engine, which still refuses a file with uses left;
 * otherwise the outcome that says why nothing was applied. A file the author keeps after the run already removed some of
 * its uses ends the run, which puts the whole project back as it was (ToolHost.revertRun).
 */
export async function confirmAssetRemovals(
  ops: readonly EditOperation[],
  state: ProjectState,
  host: ToolHost,
  expectedRevision: number,
): Promise<ToolOutcome | null> {
  // A batch the app would refuse anyway (planned against an older revision) is refused before the author is asked.
  if (expectedRevision !== host.revision()) return null;
  const decided = host.assetRemovals;
  for (const op of ops) {
    if (op.type !== "asset.remove") continue;
    // So is a deletion beyond what the run may change: its scope says why, and widening it comes first.
    if (host.outsideReach?.([op])) continue;
    const asset = Object.hasOwn(state.assets.assets, op.assetId)
      ? state.assets.assets[op.assetId]
      : undefined;
    if (!asked(asset)) continue;
    const name = `“${asset.name}”`;
    const choice = decided?.get(op.assetId);
    if (choice === "keep")
      return toolError(
        "SCOPE_MISMATCH",
        `Nothing was applied: the author chose to keep ${name} and every place it is used. Do not delete it or change those uses in this request.`,
        { recoverable: false },
      );
    if (choice === "remove" || choice === "replaced") continue;
    if (choice === "replace") {
      // Only the replacement the author chose clears its uses; removing them some other way is not what they allowed.
      if (
        ops.some((o) => o.type === "asset.replace" && o.assetId === op.assetId)
      )
        continue;
      return toolError(
        "SCOPE_MISMATCH",
        `Nothing was applied: the author chose to replace ${name} with another ${word(asset)} before it is deleted. Send asset.replace (assetId "${op.assetId}", withAssetId the ${word(asset)} they choose) and this asset.remove in one batch, asking which ${word(asset)} with request_clarification first unless they already named it. Never remove its uses another way.`,
      );
    }
    const start = host.runStart?.() ?? null;
    const { places, lost } = placesOf(start, state, op.assetId);
    const uses = Math.max(
      assetUsages(state)[op.assetId] ?? 0,
      start ? (assetUsages(start)[op.assetId] ?? 0) : 0,
      places.reduce((n, p) => n + p.count, 0),
    );
    // Unused all along: deleted as the request asks, with nothing to ask.
    if (!uses) continue;
    const labels = places.map(assetPlaceLabel);
    const where = labels.length
      ? labels.map((l) => `- ${l}`).join("\n")
      : `Used ${uses} time${uses === 1 ? "" : "s"} on the site.`;
    const detail = `${where}${lost ? "\n\nThis request has already removed some of these uses. Keeping the file puts back everything this request changed." : ""}`;
    const options = assetRemovalChoices(asset);
    const question = places.length
      ? `Delete ${name}? It is used in ${places.length > 1 ? `${places.length} places` : "one place"}, listed below.`
      : `Delete ${name}? It is used on the site.`;
    const answer = await (host.confirm
      ? host.confirm(
          question,
          [options.keep, options.replace, options.remove],
          detail,
        )
      : host.ask(`${question}\n${detail}`, [
          options.keep,
          options.replace,
          options.remove,
        ]));
    if (host.signal?.aborted)
      return toolError("CANCELLED", "Canceled", { recoverable: false });
    const placesText = labels.length
      ? ` It is used in: ${labels.join("; ")}.`
      : "";
    if (answer === options.remove) {
      decided?.set(op.assetId, "remove");
      continue;
    }
    if (answer === options.replace) {
      decided?.set(op.assetId, "replace");
      return toolError(
        "SCOPE_MISMATCH",
        `Nothing was applied: the author chose to replace ${name} with another ${word(asset)}, then delete it.${placesText} Ask which ${word(asset)} with request_clarification (assetIds lets them choose by sight) unless they already named it, then send asset.replace (assetId "${op.assetId}", withAssetId their choice) and asset.remove of "${op.assetId}" in one batch. Never remove its uses another way.`,
      );
    }
    if (answer === options.keep) {
      decided?.set(op.assetId, "keep");
      // Uses this request already removed come back with everything else it changed: the run ends, rolled back.
      if (lost)
        host.revertRun?.(
          `Kept ${name} and every place it is used, as you chose.`,
        );
      return toolError(
        "SCOPE_MISMATCH",
        `Nothing was applied: the author chose to keep ${name} and every place it is used.${placesText} Do not delete it or change those uses in this request.`,
        { recoverable: false },
      );
    }
    // Their own words: no choice made, so nothing is deleted and nothing about the file is decided.
    return toolError(
      "SCOPE_MISMATCH",
      `Nothing was applied: asked whether to delete ${name}, the author answered: "${answer}". Follow what they said. Deleting it asks them again.${placesText}`,
    );
  }
  return null;
}

/** After a batch lands: a file the author chose to replace, now replaced, can be deleted (`replaced`). */
export function noteAssetReplacements(
  ops: readonly EditOperation[],
  host: ToolHost,
): void {
  for (const o of ops)
    if (
      o.type === "asset.replace" &&
      host.assetRemovals?.get(o.assetId) === "replace"
    )
      host.assetRemovals.set(o.assetId, "replaced");
}
