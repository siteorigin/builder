/**
 * The media worker for tests, run in this process by the code the real worker runs (handleVariantRequest), as
 * Electron's utility process. Importing a font or an SVG needs it (#4282): a test that imports one gives its electron
 * mock `utilityProcess: { fork: () => new InlineMediaWorker() }`, loading this file in the mock's factory.
 */
import { EventEmitter } from 'node:events';
import type { VariantRequest } from '../../src/main/project/media-client';

/** What the workers were asked for, in order (each request's kind, 'variants' when it names none), and whether they fail. */
export const inlineMedia: { kinds: string[]; fail: boolean } = { kinds: [], fail: false };

export class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    inlineMedia.kinds.push(m.kind ?? 'variants');
    // A worker that fails says nothing of the file, as one that crashed or stalled would not.
    if (inlineMedia.fail) return void queueMicrotask(() => this.emit('message', { id: m.id, ok: false, error: 'the worker failed' }));
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}
