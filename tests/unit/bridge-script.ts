/**
 * The preview bridge as the preview server serves it (src/runtime/dev-plugin.ts): src/runtime/bridge.client.js with
 * every module it imports, bundled. Imported rather than read from disk, so a change to any of those modules selects
 * the tests that run it (`vitest --changed`).
 */
import bundled from '../../src/runtime/bridge.client.js?bundle';

export const bridge: string = bundled;
