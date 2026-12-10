/**
 * What the editor asks of Figma (#5378): whether a token is saved, removing (or saving) one, and fetching a frame by its
 * link, with the saved token or one just typed. The token goes one way, in: no answer here ever holds it. A token typed
 * is kept only once Figma has taken it, so a mistyped one never replaces a working one. One frame is fetched at a time,
 * each within the client's size and time, and the editor can call off the one under way when its dialog closes.
 *
 * A frame fetched to be placed in a project brings its pictures (#5383): those its image fills show, as the importer
 * walks it, are asked of Figma and downloaded as part of the same fetch, called off with it, and handed to `stage` to
 * write into the project. The answer names the Asset each picture is now; one that didn't come is left out of it, and
 * the frame comes in all the same.
 */
import type { FigmaFetchProblem, FigmaFrameFetch, FigmaTokenStatus } from '@shared/api';
import { figmaImageRefs, type FigmaImages } from '@shared/figma-import';
import { figmaTokenProblem, parseFigmaLink, type FigmaLink } from '@shared/figma-link';
import type { SafeFetch } from '../safe-fetch';
import { downloadFigmaImages, fetchFigmaFrame, fetchFigmaImageUrls, type FigmaImageDownload } from './client';
import { FigmaCredentialError, type FigmaTokenStore } from './tokens';

/** Write a frame's downloaded pictures into the project it is for, as Assets: the Asset each now is, by imageRef. */
export type FigmaImageStage = (images: FigmaImageDownload[], signal: AbortSignal) => Promise<FigmaImages>;

export interface FigmaService {
  tokenStatus(): Promise<FigmaTokenStatus>;
  setToken(token: string | null): Promise<FigmaTokenStatus>;
  /**
   * Fetch the frame `link` names with `token`, or with the saved token when it is null; with `stage`, its pictures too,
   * written into the project by it.
   */
  fetchFrame(link: string, token?: string | null, stage?: FigmaImageStage): Promise<FigmaFrameFetch>;
  /** Call off the fetch under way, if any: it answers as unreachable, and another may start at once. */
  cancelFetch(): void;
}

const NO_TOKEN = 'Paste your Figma access token to import from a link.';
const RUNNING = 'A frame is still being fetched from Figma. Try again once it has arrived.';
/** Answers that came from Figma with the token taken: what it said was about the file or frame, not the token. */
const TOKEN_TAKEN = new Set<FigmaFetchProblem>(['file', 'frame', 'large', 'busy']);

/** Why the saved token couldn't be read or saved, as the store says it, or a plain line for anything else. */
const why = (e: unknown, fallback: string) => (e instanceof FigmaCredentialError ? e.message : fallback);

/**
 * The pictures of `node`, the frame `link` names, as Assets: asked of Figma with `token`, downloaded, and written by
 * `stage`. Those that didn't come (Figma gave no address, the download failed, the fetch was called off) are left out.
 */
async function framePictures(
  node: unknown,
  link: FigmaLink,
  token: string,
  fetch: SafeFetch,
  stage: FigmaImageStage,
  signal: AbortSignal
): Promise<FigmaImages> {
  const wanted = figmaImageRefs(node);
  if (!wanted.length) return {};
  const urls = await fetchFigmaImageUrls(
    link,
    token,
    wanted.map((w) => w.ref),
    fetch,
    signal
  );
  const listed = wanted.flatMap((w) => (urls && Object.hasOwn(urls, w.ref) ? [{ ...w, url: urls[w.ref] }] : []));
  const got = listed.length ? await downloadFigmaImages(listed, fetch, signal) : [];
  if (!got.length || signal.aborted) return {};
  return stage(got, signal);
}

export function createFigmaService({ store, fetch }: { store: FigmaTokenStore; fetch: SafeFetch }): FigmaService {
  /** The fetch under way, one at a time. */
  let running: AbortController | null = null;
  /** Counts the author's own saves and removals: a token typed for a fetch is never kept over one made since it began. */
  let chosen = 0;
  const status = async (): Promise<FigmaTokenStatus> => {
    try {
      return { ok: true, saved: (await store.token()) !== null };
    } catch (e) {
      return { ok: false, message: why(e, 'Your saved Figma credentials couldn’t be read.') };
    }
  };
  return {
    tokenStatus: status,
    async setToken(token) {
      chosen++;
      try {
        await store.save(token);
      } catch (e) {
        return {
          ok: false,
          message: why(
            e,
            token === null ? 'The Figma token couldn’t be removed. Try again.' : 'The Figma token couldn’t be saved. Try again.'
          )
        };
      }
      return status();
    },
    async fetchFrame(text, typed = null, stage) {
      const parsed = parseFigmaLink(text);
      if (!parsed.ok) return { ok: false, problem: 'link', message: parsed.message };
      if (typed !== null) {
        const problem = typeof typed === 'string' ? figmaTokenProblem(typed) : NO_TOKEN;
        if (problem) return { ok: false, problem: 'token', message: problem };
      }
      if (running) return { ok: false, problem: 'busy', message: RUNNING };
      const mine = new AbortController();
      running = mine;
      const since = chosen;
      try {
        let token = typed?.trim() ?? null;
        if (token === null) {
          try {
            token = await store.token();
          } catch (e) {
            return { ok: false, problem: 'token', message: why(e, 'Your saved Figma credentials couldn’t be read.') };
          }
        }
        if (!token) return { ok: false, problem: 'token', message: NO_TOKEN };
        const frame = await fetchFigmaFrame(parsed.link, token, fetch, mine.signal);
        const got: FigmaFrameFetch =
          frame.ok && stage && !mine.signal.aborted
            ? {
                ...frame,
                // Pictures are the frame's extra: whatever goes wrong with them, the frame comes in without them.
                images: await Promise.resolve()
                  .then(() => framePictures(frame.node, parsed.link, token, fetch, stage, mine.signal))
                  .catch(() => ({}))
              }
            : frame;
        if (typed === null || mine.signal.aborted || !(got.ok || TOKEN_TAKEN.has(got.problem))) return got;
        // A token typed is kept for next time once Figma has taken it (one it refused, or that never reached it, is not),
        // unless the fetch was called off or the author saved or removed a token meanwhile. The answer says whether it
        // was, for the dialog to stop asking for it; the frame comes in either way.
        const kept = await store.save(token, () => !mine.signal.aborted && chosen === since).catch(() => false);
        return { ...got, kept };
      } finally {
        if (running === mine) running = null;
      }
    },
    cancelFetch() {
      running?.abort();
      running = null;
    }
  };
}
