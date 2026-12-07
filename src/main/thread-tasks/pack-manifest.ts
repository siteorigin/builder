/**
 * Reading and checking a theme release's pack.json on a task thread (packs/verify.ts readPackManifest): its parse,
 * schema and signature never hold up the main process. The manifest comes back as a copy the main process reads in a
 * fraction of the time parsing it takes.
 */
import type { ThreadTask } from '../thread-protocol';
import { readPackManifest, type ManifestInput, type ManifestResult } from '../packs/verify';

const packManifest: ThreadTask<ManifestInput, ManifestResult> = async (input) => {
  try {
    return { value: await readPackManifest(input) };
  } catch (e) {
    // A pack's manifest holds nothing secret, so what stopped the check is said, as the main process would say it.
    return { value: { error: e instanceof Error ? e.message : String(e), reads: 0 } };
  }
};

export default packManifest;
