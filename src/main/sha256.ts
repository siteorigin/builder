/** Node's implementation of @shared/sha256 for the main bundle and its workers (electron.vite.config.ts). */
import { createHash } from 'node:crypto';

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
