/**
 * Playwright as the unit suite sees it (unit-only.ts): each of its exports is there to import, and using any of them
 * fails with where the test belongs.
 */
const refused = (name: string): unknown =>
  new Proxy(() => {}, {
    get(_, key) {
      // Read when a module is awaited or printed, not used.
      if (key === 'then' || typeof key === 'symbol') return undefined;
      throw new Error(`A unit test cannot use Playwright (${name}.${String(key)}): name the file *-browser.test.ts (vitest.config.ts).`);
    },
    apply() {
      throw new Error(`A unit test cannot use Playwright (${name}()): name the file *-browser.test.ts (vitest.config.ts).`);
    }
  });

export const chromium = refused('chromium');
export const firefox = refused('firefox');
export const webkit = refused('webkit');
export const _electron = refused('_electron');
export const _android = refused('_android');
export const devices = refused('devices');
export const request = refused('request');
export const selectors = refused('selectors');
export const errors = refused('errors');
export const test = refused('test');
export const expect = refused('expect');
export default { chromium, firefox, webkit, _electron, _android, devices, request, selectors, errors };
