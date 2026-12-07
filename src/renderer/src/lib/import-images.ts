import { api, getState, setState, toast } from '../store';
import { trackApply, type ApplyOutcome } from './pending';
import { assetArrived, reviewImport } from './import-review';

/** Longer than the usual wait: a record not here yet would be left out of the choice without a word. */
const ARRIVAL_MS = 15_000;

/**
 * Import pictures from disk (through the file chooser when no `paths` are given) into Assets, as Assets does, and give
 * back the images that arrived, in the order of their files; one already in the library is among them. Null when nothing
 * did (the chooser or the review was closed, the files could not be added, or the project changed meanwhile). `wanted`
 * says whether whoever asked still wants the files once they have been read; once confirmed, they are imported.
 *
 * The import counts as a save in flight until it settles, so closing the project waits for it.
 */
export async function importImages(paths: string[] | undefined, wanted: () => boolean): Promise<string[] | null> {
  const failed = (e: Error) => `The images couldn’t be added: ${e.message}`;
  const plan = await reviewImport(paths, 'image', wanted).catch((e: Error) => (toast(failed(e), 'error'), null));
  if (!plan) return null;
  let landed!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((done) => (landed = done)));
  setState({ pendingSave: getState().pendingSave + 1 });
  let r: { assetIds: string[]; message?: string; note?: string } = { assetIds: [] };
  try {
    r = await api.project
      .importAssets(plan.paths, 'image', plan.choices)
      .catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: failed(e) }));
  } finally {
    setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
    landed(!r.assetIds.length && r.message ? { ok: false, message: r.message } : { ok: true });
  }
  if (r.note) toast(r.note, 'info');
  // A notice naming files that were not added stays until it is dismissed, whether or not others arrived.
  if (r.message) toast(r.message, 'error');
  const { opening } = plan.choices;
  // The new records reach this window with the next snapshot. Each is waited for: a file already in the library is
  // listed before the new ones arrive.
  await Promise.all(r.assetIds.map((id) => assetArrived(id, opening, ARRIVAL_MS)));
  const snap = getState().snapshot;
  if (snap?.workspaceKey !== opening) return null;
  const assets = snap.state.assets.assets;
  const images = r.assetIds.filter((id) => Object.hasOwn(assets, id) && assets[id].kind === 'image');
  return images.length ? images : null;
}
