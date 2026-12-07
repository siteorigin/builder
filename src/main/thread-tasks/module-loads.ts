/**
 * What one module of a website's server code loads (hosting/module-loads.ts), read in a task thread (#4287) so a
 * server bundle's Acorn parsing never holds up the main process. Given the module's own bytes, decoded as the main
 * process decodes them; a module that cannot be parsed is answered as such, since a thrown error reaches the main
 * process only as a code.
 */
import { scanModuleLoads, type ModuleLoad } from '../hosting/module-loads';
import type { ThreadTask } from '../thread-protocol';

export type ModuleLoadsOutput = { loads: ModuleLoad[] } | { unreadable: true };

const moduleLoads: ThreadTask<{ source: Uint8Array }, ModuleLoadsOutput> = ({ source }) => {
  // A Buffer's decoding, as the main process's own: a byte-order mark kept, and each bad sequence replaced alike.
  const loads = scanModuleLoads(Buffer.from(source.buffer, source.byteOffset, source.byteLength).toString('utf8'));
  return { value: loads ? { loads } : { unreadable: true } };
};

export default moduleLoads;
