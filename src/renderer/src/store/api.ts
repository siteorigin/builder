/** The editor's API, and what a closed project leaves in this renderer. */
import { createTransport } from '../lib/transport';
import { createMemoryRelease } from '../lib/release-memory';

/**
 * The editor's API: this computer's own, or, while the editor shows another computer's project as a guest in its
 * live session, that project's (lib/transport.ts, lib/remote-session.ts).
 */
export const transport = createTransport(() => window.builder);
export const api = transport.api;
/** What a closed project left in this renderer, given back once Welcome has stood a while (lib/release-memory.ts, #1941). */
export const memoryRelease = createMemoryRelease(() => api.app.releaseMemory());
