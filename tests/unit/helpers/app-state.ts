/**
 * What the website's root layout reads of SvelteKit's `$app/state` beside the page (runtime/new-version.js), in a
 * page the test never moves from and whose website is never published again: appended to a test's stand-in for it.
 */
export const IDLE_STATE =
  'export const navigating = { from: null, to: null, type: null, willUnload: null, delta: null, complete: null }; export const updated = { current: false, check: async () => false };';
