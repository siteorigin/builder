/**
 * Which of the Node.js modules a module of a Worker's build imports, that Workers do not run, the site's own code
 * imports, by the module's source map (hosting/worker-source-maps.ts), read in a task thread (#4286) so a map's JSON is
 * never parsed on the main process. Given the map's text, as the main process decoded it when it was read.
 */
import { firstOwnImport } from '../hosting/worker-source-maps';
import type { ThreadTask } from '../thread-protocol';

export interface OwnImportInput {
  map: string;
  specifiers: string[];
}

const workerOwnImport: ThreadTask<OwnImportInput, string | null> = ({ map, specifiers }) => ({ value: firstOwnImport(map, specifiers) });

export default workerOwnImport;
