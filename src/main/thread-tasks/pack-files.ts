/**
 * Checking a batch of a theme release's files on a task thread (packs/verify.ts checkPackFiles): each read, sized and
 * hashed there, so none of their bytes reach the main process.
 */
import type { ThreadTask } from '../thread-protocol';
import { checkPackFiles, type FilesInput, type FilesResult } from '../packs/verify';

const packFiles: ThreadTask<FilesInput, FilesResult> = async (input) => {
  try {
    return { value: await checkPackFiles(input) };
  } catch (e) {
    // The batch's first file stands for it: nothing after a failure is reported as checked.
    return { value: { failure: { at: 0, error: e instanceof Error ? e.message : String(e) }, reads: 0, hashed: 0, hashedBytes: 0 } };
  }
};

export default packFiles;
