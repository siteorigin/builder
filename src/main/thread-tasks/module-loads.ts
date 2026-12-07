/**
 * What one module of a website's server code loads (hosting/module-loads.ts), read in a task thread (#4287) so a
 * server bundle's Acorn parsing never holds up the main process. Given the module's own bytes, decoded as the main
 * process decodes them. A statement with more nodes than the thread's memory allows is answered as too large, never
 * read until the thread runs out (which can take the whole process down); a module that cannot be parsed is answered as
 * such, since a thrown error reaches the main process only as a code.
 */
import { scanModule, type ModuleScan } from '../hosting/module-loads';
import type { ThreadTask } from '../thread-protocol';

/** The most nodes one statement may make in a thread: some 45 MB of tree, about a third of a thread's heap. */
export const THREAD_SCAN_NODES = 400_000;

const moduleLoads: ThreadTask<{ source: Uint8Array }, ModuleScan> = ({ source }) => {
  // A Buffer's decoding, as the main process's own: a byte-order mark kept, and each bad sequence replaced alike.
  const text = Buffer.from(source.buffer, source.byteOffset, source.byteLength).toString('utf8');
  return { value: scanModule(text, THREAD_SCAN_NODES) };
};

export default moduleLoads;
