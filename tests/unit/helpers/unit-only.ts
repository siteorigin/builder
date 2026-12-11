import { vi } from 'vitest';

/**
 * The unit suite runs no browser (vitest.config.ts). A unit test may import a module that imports Playwright (the test
 * driver, the perf scripts), but whatever it uses of Playwright here fails, rather than launching Chromium or skipping
 * itself where Chromium is missing: a test that needs a browser is named `*-browser.test.ts` and runs in the browser
 * suite (`npm run test:browser`).
 */
vi.mock('playwright', () => import('./no-browser'));
vi.mock('playwright-core', () => import('./no-browser'));
vi.mock('@playwright/test', () => import('./no-browser'));
