/**
 * What the editor asks of Figma (#5378): whether a token is saved, saving or removing one, and fetching a frame by its
 * link with it. The token goes one way, in: no answer here ever holds it. One frame is fetched at a time, each within
 * the client's size and time, so nothing waits on another for long and none is left running.
 */
import type { FigmaFrameFetch, FigmaTokenStatus } from '@shared/api';
import { parseFigmaLink } from '@shared/figma-link';
import type { SafeFetch } from '../safe-fetch';
import { fetchFigmaFrame } from './client';
import { FigmaCredentialError, type FigmaTokenStore } from './tokens';

export interface FigmaService {
  tokenStatus(): Promise<FigmaTokenStatus>;
  setToken(token: string | null): Promise<FigmaTokenStatus>;
  fetchFrame(link: string): Promise<FigmaFrameFetch>;
}

const NO_TOKEN = 'Paste your Figma access token to import from a link.';
const RUNNING = 'A frame is still being fetched from Figma. Try again once it has arrived.';

/** Why the saved token couldn't be read or saved, as the store says it, or a plain line for anything else. */
const why = (e: unknown, fallback: string) => (e instanceof FigmaCredentialError ? e.message : fallback);

export function createFigmaService({ store, fetch }: { store: FigmaTokenStore; fetch: SafeFetch }): FigmaService {
  let running = false;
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
      try {
        await store.save(token);
      } catch (e) {
        return { ok: false, message: why(e, 'The Figma token couldn’t be saved. Try again.') };
      }
      return status();
    },
    async fetchFrame(text) {
      const parsed = parseFigmaLink(text);
      if (!parsed.ok) return { ok: false, problem: 'link', message: parsed.message };
      if (running) return { ok: false, problem: 'busy', message: RUNNING };
      running = true;
      try {
        let token: string | null;
        try {
          token = await store.token();
        } catch (e) {
          return { ok: false, problem: 'token', message: why(e, 'Your saved Figma credentials couldn’t be read.') };
        }
        if (!token) return { ok: false, problem: 'token', message: NO_TOKEN };
        return await fetchFigmaFrame(parsed.link, token, fetch);
      } finally {
        running = false;
      }
    }
  };
}
