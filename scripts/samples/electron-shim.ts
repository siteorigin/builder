/**
 * What the sample photos' import (src/main/project/assets.ts) takes from Electron, for scripts/build-samples.ts to run
 * it in plain Node at packaging: the media worker becomes the very code the worker runs (image-variants.ts), called in
 * this process, so the copies are the bytes the app's worker makes with the same image library.
 */
import { EventEmitter } from 'node:events';
import type { VariantRequest } from '../../src/main/project/media-client';

class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest): void {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m, (early) => this.emit('message', early)))
      .then((reply) => this.emit('message', reply))
      .catch((e: unknown) => this.emit('message', { id: m.id, ok: false, error: String(e) }));
  }
  kill(): boolean {
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

export const utilityProcess = { fork: () => new InlineMediaWorker() };
export const app = {
  isPackaged: false,
  getPath: () => {
    throw new Error('No app folders while packaging.');
  },
  getVersion: () => '0.0.0',
  getAppPath: () => process.cwd()
};
export default { utilityProcess, app };
