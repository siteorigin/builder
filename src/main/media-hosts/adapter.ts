/**
 * What every external media host does for the editor (#4643), whatever its API: S3's for R2 and S3-compatible buckets
 * (s3.ts), Bunny Storage's own (bunny.ts). Keys are checked by the caller (shared/media-hosts.ts) before they get here,
 * and every failure is a MediaHostError in words the author can act on.
 */
import type { Readable } from 'node:stream';
import type { MediaResponse } from './net';

export class MediaHostError extends Error {}

/** A folder's contents as the host lists them, without public addresses (the caller adds those). */
export interface AdapterListing {
  folders: string[];
  files: Array<{ key: string; size: number; modified: number | null }>;
  truncated: boolean;
}

/** A body to send: opened afresh for each pass over it (S3 hashes it first), of a known length. */
export interface UploadBody {
  length: number;
  open(): Readable;
  /** Its SHA-256 in hex, when the caller already has it. */
  sha256?: string;
}

export interface MediaHostAdapter {
  /** Prove the host is reachable and takes the credentials: a listing of the top, as small as the host allows. */
  probe(signal?: AbortSignal): Promise<void>;
  /** The folders and files directly in `folder` ("" for the top, otherwise ending in "/"). */
  list(folder: string, signal?: AbortSignal): Promise<AdapterListing>;
  /** The file at `key`, or null when there is none. */
  stat(key: string, signal?: AbortSignal): Promise<{ size: number } | null>;
  /**
   * Write `body` to `key`. With `create`, the caller found no file there: a host that can refuses to write over one that
   * appeared since; without it, it writes over the file there (a replace).
   */
  put(key: string, body: UploadBody, contentType: string, signal?: AbortSignal, opts?: { create?: boolean }): Promise<void>;
  /** Whether folder `folder` (ending in "/") is there: anything at all is under it, its marker included. */
  folderExists(folder: string, signal?: AbortSignal): Promise<boolean>;
  /** Make folder `folder` (ending in "/"), so it lists while it is empty. */
  createFolder(folder: string, signal?: AbortSignal): Promise<void>;
  /** Copy the file at `from` (of `size` bytes) to `to`, where the caller found nothing: a host that can refuses to copy over a file that appeared since. */
  copy(from: string, to: string, size: number, contentType: string, signal?: AbortSignal): Promise<void>;
  /** Remove the file at `key`. */
  remove(key: string, signal?: AbortSignal): Promise<void>;
  /**
   * The host's reply to a read of the file at `key`, whatever its status: the bytes `range` asks for (a `bytes=` range,
   * checked by the caller) or all of them. The caller reads or lets go of its body.
   */
  read(key: string, range: string | undefined, signal?: AbortSignal): Promise<MediaResponse>;
}

/** What a host's refusal says, by its status. */
export function statusProblem(status: number, what: string): string {
  if (status === 401 || status === 403)
    return `${what} refused the credentials. Check the keys, and that they may read and write this bucket or zone.`;
  if (status === 404) return `${what} has no such bucket or zone.`;
  if (status === 429) return `${what} is busy. Try again in a minute.`;
  if (status >= 500) return `${what} had a problem (${status}). Try again later.`;
  return `${what} answered ${status}.`;
}
