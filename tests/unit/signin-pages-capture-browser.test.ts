/**
 * Design captures of the pages a browser is shown while signing in to a host from SiteOrigin Builder: the app's own
 * loopback listener answering the host's redirect (src/main/hosting/loopback.ts), and the sign-in Worker's callback
 * when it can't send the browser on (signin/src/index.ts). Opt-in: it runs only with DESIGN_CAPTURE_DIR set, and
 * writes one PNG per state, width and theme there (`<state>--<width>--<theme>.png`). It never runs in CI.
 *
 *   DESIGN_CAPTURE_DIR=/abs/dir npx vitest run tests/unit/signin-pages-capture-browser.test.ts
 *   DESIGN_CAPTURE_ONLY=loopback-received-cloudflare,worker-expired narrows it to some states.
 *
 * Every page is the real one: a real listener on 127.0.0.1 and the Worker in Cloudflare's local simulator, each
 * reached by the browser the way a person's browser reaches it.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { chromium, type Browser, type Page, type Response } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unstable_startWorker } from 'wrangler';
import { startLoopback } from '../../src/main/hosting/loopback';
import { SIGNIN_START_PATH } from '../../src/shared/signin/protocol';

const OUT = process.env.DESIGN_CAPTURE_DIR ?? '';
const ONLY = (process.env.DESIGN_CAPTURE_ONLY ?? '').split(',').filter(Boolean);
const browserInstalled = existsSync(chromium.executablePath());

const WIDTHS = {
  desktop: { viewport: { width: 1280, height: 800 } },
  narrow: { viewport: { width: 520, height: 760 } }
} as const;
const THEMES = ['light', 'dark'] as const;
const PATH = '/oauth/callback';
const state = () => randomBytes(32).toString('base64url');
const address = () => `10.${[...randomBytes(3)].join('.')}`;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

interface Scene {
  name: string;
  status: number;
  /** Opens the page in the tab, and resolves with the answer the tab rendered. */
  open: (page: Page) => Promise<Response>;
}

/**
 * A fresh listener for one sign-in, as the app starts one, reached with the scene's query. Its 410 for a link used twice
 * is left out: the listener stops listening as it answers the first, so a browser can't reach it on demand.
 */
const loopback = (hostLabel: string, query: (s: string) => string) => async (page: Page) => {
  const s = state();
  const port = await freePort();
  const lb = await startLoopback({ ports: [port], path: PATH, state: s, hostLabel });
  lb.code.catch(() => undefined);
  try {
    return (await page.goto(`http://127.0.0.1:${port}${PATH}?${query(s)}`))!;
  } finally {
    setTimeout(() => lb.close(), 2000);
  }
};

type Worker = Awaited<ReturnType<typeof unstable_startWorker>>;
let worker: Worker;
let workerUrl: string;

/** A Netlify sign-in the Worker has started, and the code its fake authorize page issued. */
async function started() {
  const challenge = randomBytes(32).toString('base64url');
  const res = await worker.fetch(`http://signin.localhost${SIGNIN_START_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': address() },
    body: JSON.stringify({ provider: 'netlify', port: 49152, codeChallenge: challenge, codeChallengeMethod: 'S256' })
  });
  const { authorizeUrl } = (await res.json()) as { authorizeUrl: string };
  return { state: new URL(authorizeUrl).searchParams.get('state')!, code: `code-${randomBytes(12).toString('hex')}` };
}

const atWorker = (query: () => Promise<string> | string) => async (page: Page) =>
  (await page.goto(`${workerUrl}/callback/netlify?${await query()}`))!;

const scenes = (): Scene[] => [
  { name: 'loopback-received-cloudflare', status: 200, open: loopback('Cloudflare', (s) => `code=the-code&state=${s}`) },
  { name: 'loopback-received-netlify', status: 200, open: loopback('Netlify', (s) => `code=the-code&state=${s}`) },
  { name: 'loopback-declined', status: 400, open: loopback('Cloudflare', (s) => `error=access_denied&state=${s}`) },
  { name: 'loopback-host-error', status: 400, open: loopback('Netlify', (s) => `error=server_error&state=${s}`) },
  { name: 'loopback-not-the-apps', status: 400, open: loopback('Cloudflare', () => `code=the-code&state=${state()}`) },
  { name: 'worker-expired', status: 400, open: atWorker(() => `code=the-code&state=${state().slice(0, 43)}`) },
  {
    name: 'worker-replayed',
    status: 400,
    open: atWorker(async () => {
      const { state: s, code } = await started();
      await (
        await fetch(`${workerUrl}/callback/netlify?code=${code}&state=${s}`, {
          redirect: 'manual',
          headers: { 'cf-connecting-ip': address() }
        })
      ).arrayBuffer();
      return `code=${code}&state=${s}`;
    })
  },
  { name: 'worker-malformed', status: 400, open: atWorker(() => `code=a&code=b&state=${state().slice(0, 43)}`) }
];

describe.skipIf(!OUT || !browserInstalled)('design captures of the sign-in pages', { timeout: 600_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    const secret = (value: string) => ({ type: 'secret_text' as const, value });
    worker = await unstable_startWorker({
      config: 'signin/wrangler.toml',
      bindings: { NETLIFY_CLIENT_ID: secret('capture-client'), NETLIFY_CLIENT_SECRET: secret('capture-secret') },
      dev: { server: { hostname: '127.0.0.1', port: 0 }, inspector: false, watch: false, persist: false, logLevel: 'none' }
    });
    await worker.ready;
    workerUrl = (await worker.url).origin;
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await worker?.dispose();
  }, 60_000);

  it('captures every page at each width and theme', async () => {
    const chosen = ONLY.length ? scenes().filter((s) => ONLY.includes(s.name)) : scenes();
    const written: string[] = [];
    for (const scene of chosen) {
      for (const [width, device] of Object.entries(WIDTHS)) {
        for (const theme of THEMES) {
          const context = await browser.newContext({
            ...device,
            colorScheme: theme,
            reducedMotion: 'reduce',
            extraHTTPHeaders: { 'cf-connecting-ip': address() }
          });
          const page = await context.newPage();
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          // A refused stylesheet or image is an error; the browser's note that the page itself answered 4xx is not.
          page.on(
            'console',
            (message) => message.type() === 'error' && !message.text().startsWith('Failed to load resource') && errors.push(message.text())
          );
          const answer = await scene.open(page);
          await page.waitForLoadState('load');
          await page.waitForTimeout(150);
          // Verify after the settle: the page answered as the state says, as a page, its heading on screen, nothing refused.
          expect(answer.status(), `${scene.name} answered`).toBe(scene.status);
          expect(answer.headers()['content-type'], `${scene.name} is a page`).toMatch(/^text\/html/);
          expect(await page.locator('h1').first().isVisible(), `${scene.name} shows its heading`).toBe(true);
          expect(errors, `${scene.name} ran without errors or refusals`).toEqual([]);
          const file = `${OUT}/${scene.name}--${width}--${theme}.png`;
          await page.screenshot({ path: file });
          written.push(file);
          await context.close();
        }
      }
    }
    const onDisk = readdirSync(OUT).filter((f) => f.endsWith('.png'));
    for (const file of written) expect(onDisk).toContain(file.split('/').pop());
    expect(written.length).toBe(chosen.length * Object.keys(WIDTHS).length * THEMES.length);
  });
});
