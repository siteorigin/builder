/**
 * The check that a task thread starts and loads its tasks (the packaged smoke, tests/e2e/packaged.mjs): the sum of the
 * bytes it is given, the bytes themselves moved back, and where this module was loaded from.
 */
import { dedicatedBytes, type ThreadTask } from '../thread-protocol';

const handshake: ThreadTask<{ bytes: Uint8Array }, { sum: number; bytes: Uint8Array; url: string }> = ({ bytes }) => {
  const back = dedicatedBytes(bytes);
  return { value: { sum: back.reduce((total, b) => total + b, 0), bytes: back, url: import.meta.url }, transfer: [back] };
};

export default handshake;
