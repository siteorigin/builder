/** Importing a frame from Figma by link. Part of `@shared/api`. */
import type { FigmaImages, FigmaNode } from '../figma-import';

/** Whether a Figma access token is saved on this computer (#5378), never the token itself; or why that can't be said. */
export type FigmaTokenStatus = { ok: true; saved: boolean } | { ok: false; message: string };

/**
 * Why a frame couldn't be fetched from Figma, by what the author fixes: the link, the token, the file or frame it names,
 * Figma's limit on reads, the frame's size, the connection, or a reply that couldn't be read.
 */
export type FigmaFetchProblem = 'link' | 'token' | 'file' | 'frame' | 'busy' | 'large' | 'network' | 'reply';

/**
 * A frame fetched from Figma by its link (#5378): its node as Figma's API gives it, or why there is none. `kept`, for a
 * token typed for the fetch: whether it is now the saved one. `images`, for a frame fetched for an open project: the
 * Asset each of its pictures was downloaded into (#5383), by imageRef, for the importer to place.
 */
export type FigmaFrameFetch = (
  { ok: true; node: FigmaNode; images?: FigmaImages } | { ok: false; problem: FigmaFetchProblem; message: string }
) & {
  kept?: boolean;
};
