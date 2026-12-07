// Design capture for the API endpoints workspace (EndpointsPanel.tsx, EndpointTools.tsx, WorkspaceEndpoint.tsx): Site
// settings' Deployment and API endpoints group with Developer mode on, and the code workspace's side pane for an endpoint.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/endpoints-panel.mjs
//
// Drives the real (built) app with a business project. Its endpoints are made and saved, and its variables declared and
// given values, through the same project calls the panel makes; one more variable is written into .env by hand, as an
// author does, so the list shows one in .env and not declared. Writes `{state}--{theme}.png` in light and dark:
//
//   empty            the group before the project has an endpoint (window, 1440 × 900)
//   top              the group as it opens, five endpoints listed (window)
//   column-rest      the whole group, nothing open (the column, cut from a window tall enough to hold it)
//   editor           /api/hours open in the editor (window, scrolled to it)
//   tester-ok        a GET answered 200 with JSON (window, scrolled to the tester)
//   env              the variables, private, public and one only in .env, a value being set (window, scrolled to them)
//   column-working   the whole group with an endpoint open, its answer and a value being set
//   tester-error     a POST with a body, answered 422 (window, scrolled to the tester)
//   tester-params    an address with a parameter left to fill in (window, scrolled to the tester)
//   new-error        an address the New endpoint form refuses (window, scrolled to the form)
//   narrow           the group at 1180 × 760 with an endpoint open
//   cw-request       the code workspace with an endpoint open, its Request tab answered
//   cw-variables     the same, its Variables tab
//
// Every capture is checked on screen after it settles, and a state that did not render throws instead of writing.
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, MOD, setDeveloperMode } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('endpoints panel capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'endpoints-panel');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-endpoints-')));
const THEMES = (process.env.DESIGN_CAPTURE_THEMES ?? 'light,dark').split(',');
const { app, win } = await launch(WORK);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.setDefaultTimeout(30000);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 1180, height: 760 };

const ENDPOINTS = [
  {
    route: '/api/hours',
    language: 'ts',
    text: `import { json } from '@sveltejs/kit';

/** The studio's opening hours, as the footer and the contact page show them. */
const HOURS = [
  { day: 'Tuesday', opens: '10:00', closes: '17:00' },
  { day: 'Wednesday', opens: '10:00', closes: '17:00' },
  { day: 'Thursday', opens: '10:00', closes: '20:00' },
  { day: 'Saturday', opens: '09:30', closes: '16:00' }
];

export function GET() {
  return json({ timezone: 'Europe/London', hours: HOURS });
}
`
  },
  {
    route: '/api/contact',
    language: 'js',
    text: `import { json } from '@sveltejs/kit';

export async function POST({ request }) {
  const form = await request.json().catch(() => ({}));
  if (!form.email) return json({ error: 'An email address is needed.', field: 'email' }, { status: 422 });
  return json({ received: true, name: form.name ?? null });
}
`
  },
  {
    route: '/api/appointments/[id]',
    language: 'ts',
    text: `import { error, json } from '@sveltejs/kit';

export function GET({ params }) {
  if (!/^\\d+$/.test(params.id)) error(404, 'No such appointment');
  return json({ id: Number(params.id), kind: 'wheel', starts: '2026-12-12T10:00' });
}

export async function PATCH({ params, request }) {
  return json({ id: Number(params.id), ...(await request.json()) });
}

export function DELETE() {
  return new Response(null, { status: 204 });
}
`
  },
  {
    route: '/api/newsletter/subscribe',
    language: 'ts',
    text: `import { json } from '@sveltejs/kit';
import { MAILCHIMP_API_KEY } from '$app/env/private';

export async function POST({ request }) {
  const { email } = await request.json();
  if (!MAILCHIMP_API_KEY) return json({ error: 'The mailing list is not set up yet.' }, { status: 503 });
  return json({ subscribed: email });
}
`
  },
  {
    route: '/api/classes/[kind]/sessions/[date]/availability',
    language: 'ts',
    text: `import { json } from '@sveltejs/kit';

export function GET({ params }) {
  return json({ kind: params.kind, date: params.date, seatsLeft: 4 });
}
`
  }
];

await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

const view = '.site-settings-view';
const group = `${view} .ssv-group[data-ssv-group="deployment"]:not([hidden])`;
const scroller = `${view} .ssv-scroll`;
const panel = `${group} .ep-panel`;
// The environment variables: a card of their own beside the endpoints'.
const env = `${group} .ep-env`;

const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
const visible = (sel) =>
  win
    .locator(sel)
    .first()
    .isVisible()
    .catch(() => false);
/** Scroll the group so `sel` sits `offset` pixels below the scroller's top edge. */
const scrollToEl = (sel, offset = 24) =>
  win.evaluate(
    ([s, scr, o]) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`nothing matches ${s}`);
      const box = document.querySelector(scr);
      box.scrollTop = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o;
    },
    [sel, scroller, offset]
  );
const scrollTop = () => win.evaluate((s) => (document.querySelector(s).scrollTop = 0), scroller);

/** Capture `state` per theme, the whole window. Every `checks` selector must be visible at the moment of capture. */
async function shot(state, checks, { before } = {}) {
  for (const theme of THEMES) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    if (before) await before();
    await win.mouse.move(2, 600);
    await pause(250);
    for (const check of [].concat(checks))
      if (!(await visible(check))) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

/** Capture the group's whole column, from a window tall enough to hold it, so the stack reads as one page. */
async function columnShot(state, checks) {
  for (const theme of THEMES) {
    await win.emulateMedia({ colorScheme: theme });
    const height = await win.evaluate((s) => document.querySelector(s).scrollHeight, scroller);
    await win.setViewportSize({ width: WIDE.width, height: Math.min(height + 120, 4800) });
    await scrollTop();
    await win.mouse.move(2, 600);
    await pause(600);
    for (const check of [].concat(checks))
      if (!(await visible(check))) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const box = await win.locator(group).boundingBox();
    if (!box || box.height < 200) throw new Error(`state "${state}" (${theme}): no column to cut; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({
      path,
      clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 16), width: box.width + 16, height: box.height + 24 }
    });
    written.push(path);
    console.log('wrote', path);
  }
  await win.setViewportSize(WIDE);
  await win.emulateMedia({ colorScheme: 'light' });
  await pause(400);
}

/** Send what the tester holds and wait for the answer: Send waits for the preview to be ready. */
async function send(tester, expect) {
  const go = win.locator(`${tester} button:has-text("Send")`).first();
  await go.waitFor();
  for (let i = 0; i < 240 && (await go.isDisabled()); i++) await pause(500);
  if (await go.isDisabled()) throw new Error('the preview never got ready to send a request');
  await go.click();
  await win.locator(`${tester} ${expect}`).first().waitFor({ timeout: 60000 });
  await pause(400);
}

const openEndpoint = async (route, check) => {
  await win
    .locator(`${panel} .ep-item`, { has: win.locator('.ep-route', { hasText: new RegExp(`^${route.replace(/[[\]/]/g, '\\$&')}$`) }) })
    .click();
  await win.locator(`${panel} .ep-editor .cm-content`, { hasText: check }).waitFor();
  await blur();
  await pause(500);
};

// ---- A business site, Developer mode on, at Site settings' Deployment and API endpoints ----
await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
await pause(1200);
await setDeveloperMode(win, true);
const opening = await win.evaluate(async () => (await window.builder.project.snapshot()).workspaceKey);
const projectDir = join(WORK, 'sites', readdirSync(join(WORK, 'sites'))[0]);

await win.locator('[data-rail="site"]').first().click();
await win.locator(view).waitFor();
await win.locator('.ssg-row[data-group="deployment"]').click();
await win.locator(group).waitFor();
const endpointsHead = win.locator(`${group} [data-section="site-endpoints"] .section-head`);
if ((await endpointsHead.count()) && (await endpointsHead.getAttribute('aria-expanded')) === 'false') await endpointsHead.click();
await win.locator(panel).waitFor();
await blur();
await pause(800);

// ---- No endpoints yet ----
await win.locator(`${panel} p`, { hasText: 'no endpoints yet' }).waitFor({ timeout: 30000 });
await shot('empty', [`${panel} p:has-text("no endpoints yet")`, env], { before: scrollTop });

// ---- Five endpoints and their variables, made through the project calls the panel uses ----
for (const ep of ENDPOINTS) {
  const made = await win.evaluate(([r, l, o]) => window.builder.project.createEndpoint(r, l, o), [ep.route, ep.language, opening]);
  if (!made?.ok) throw new Error(`could not make ${ep.route}: ${JSON.stringify(made)}`);
  const saved = await win.evaluate(
    ([f, t, h, o]) => window.builder.project.saveEndpoint(f, t, h, o),
    [made.endpoint.file, ep.text, made.hash, opening]
  );
  if (!saved?.ok) throw new Error(`could not save ${made.endpoint.file}: ${JSON.stringify(saved)}`);
}
for (const change of [
  { name: 'MAILCHIMP_API_KEY', declare: true, value: 'mc-4f2a9c71e0-us21' },
  { name: 'BOOKING_WEBHOOK_SECRET', declare: true },
  { name: 'PUBLIC_MAPS_KEY', declare: true, value: 'pk.harbour-lane-2026' },
  { name: 'PUBLIC_ANALYTICS_ID', declare: true }
]) {
  const r = await win.evaluate(([c, o]) => window.builder.project.changeEndpointVariable(c, o), [change, opening]);
  if (!r?.ok) throw new Error(`could not change ${change.name}: ${JSON.stringify(r)}`);
}
// One the author wrote into .env by hand, and has yet to declare.
appendFileSync(join(projectDir, '.env'), 'LEGACY_CRM_TOKEN=crm-7781\n');
const reloaded = await win.evaluate((o) => window.builder.project.reloadEndpointEnvironment(o), opening);
if (!reloaded?.ok) throw new Error(`could not read .env again: ${JSON.stringify(reloaded)}`);
// As Chat brings the author here: the panel reads its endpoints and variables again.
await win.evaluate(() => window.dispatchEvent(new Event('siteorigin:endpoints-shown')));
await win
  .locator(`${panel} .ep-item`)
  .nth(ENDPOINTS.length - 1)
  .waitFor({ timeout: 30000 });
await win.locator(`${env} li`, { hasText: 'LEGACY_CRM_TOKEN' }).waitFor({ timeout: 30000 });
// The preview up, so the tester is shown ready to send rather than waiting on it.
await win.waitForSelector(`${panel} .ep-tester button.ep-send:not([disabled])`, { timeout: 90000 }).catch(() => undefined);
await blur();
await pause(800);

// ---- The group as it opens, and its whole column ----
await shot('top', [`${panel} .ep-item`, `${group} [data-section="site-deployment"]`], { before: scrollTop });
await columnShot('column-rest', [`${panel} .ep-item`, `${env} li:has-text("LEGACY_CRM_TOKEN")`]);

// ---- An endpoint open, and a request answered ----
await openEndpoint('/api/hours', 'HOURS');
const tester = `${panel} .ep-tester`;
await send(tester, '.ep-answer');
await shot('editor', [`${panel} .ep-editor .cm-content`], { before: () => scrollToEl(`${panel} .ep-editor`, 72) });
await shot('tester-ok', [`${tester} .ep-answer`, `${tester} .ep-body`], { before: () => scrollToEl(tester, 24) });

// ---- The variables, one being given its value ----
const bookingRow = win.locator(`${env} li`, { hasText: 'BOOKING_WEBHOOK_SECRET' });
await bookingRow.getByRole('button', { name: 'Set value' }).click();
await bookingRow.locator('input[type="password"]').waitFor();
await bookingRow.locator('input[type="password"]').fill('whsec_live_5d8a');
await blur();
await shot('env', [`${env} li:has-text("LEGACY_CRM_TOKEN")`, `${env} input[type="password"]`], {
  before: () => scrollToEl(env, 24)
});
await columnShot('column-working', [`${panel} .ep-editor`, `${tester} .ep-answer`, `${env} input[type="password"]`]);
await bookingRow.getByRole('button', { name: 'Cancel' }).click();
await pause(300);

// ---- A POST with a body, refused ----
await openEndpoint('/api/contact', 'An email address');
const body = win.locator(`${tester} textarea`).nth(1);
await body.fill('{ "name": "Ada Lovelace" }');
await send(tester, '.ep-answer');
await shot('tester-error', [`${tester} .ep-answer`, `${tester} .ep-code`], { before: () => scrollToEl(tester, 24) });

// ---- An address with parameters to fill in ----
await openEndpoint('/api/appointments/[id]', 'No such appointment');
// Send pressed with the part in brackets still there: refused at the address.
await win.locator(`${tester} button:has-text("Send")`).first().click();
await blur();
await shot('tester-params', [`${tester} .ep-path-hint`], { before: () => scrollToEl(tester, 24) });

// ---- The New endpoint form, opened from the list's head, refusing an address ----
await win.locator(`${panel} .ep-list-head button`, { hasText: 'New endpoint' }).click();
await win.locator(`${panel} .ep-new input`).fill('/api/Opening Hours!');
await win.locator(`${panel} .ep-new button[type="submit"]`).click();
await win.locator(`${panel} .ep-new .field-error`).waitFor();
await blur();
await shot('new-error', [`${panel} .ep-new .field-error`], { before: () => scrollToEl(`${panel} .ep-new`, 24) });
await win.locator(`${panel} .ep-new input`).fill('');
await win.locator(`${panel} .ep-new button`, { hasText: 'Cancel' }).click();

// ---- A narrower window, an endpoint open ----
await openEndpoint('/api/hours', 'HOURS');
await win.setViewportSize(NARROW);
await pause(800);
await shot('narrow', [`${panel} .ep-item.is-open`, `${panel} .ep-editor .cm-content`], {
  before: () => scrollToEl(`${panel} .ep-list-head`, 72)
});
await win.setViewportSize(WIDE);
await pause(600);

// ---- The code workspace's side pane for the same endpoint ----
await blur();
await win.keyboard.press('Escape');
await win
  .locator(view)
  .waitFor({ state: 'hidden' })
  .catch(() => undefined);
await pause(600);
await win.evaluate(() => window.dispatchEvent(new Event('focus')));
await win.mouse.move(4, 4);
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor({ timeout: 15000 });
await win.locator('.cmdk input').fill('Code workspace');
await pause(500);
await win.keyboard.press('Enter');
await win.locator('.code-workspace .cw-files').waitFor({ timeout: 30000 });
await win.locator('.cw-group[aria-label="src/routes/api/hours/"] .cw-file').first().click();
await win.locator('.code-workspace .cm-content', { hasText: 'HOURS' }).waitFor();
await win.locator('.cw-side-tabs').waitFor();
await pause(800);
const cwTester = '.cw-side-panel:not([hidden]) .ep-tester';
await send(cwTester, '.ep-answer');
const modal = '.modal:has(.code-workspace)';
async function modalShot(state, checks) {
  for (const theme of THEMES) {
    await win.emulateMedia({ colorScheme: theme });
    await win.mouse.move(2, 2);
    await pause(450);
    for (const check of [].concat(checks))
      if (!(await visible(check))) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.locator(modal).screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
await modalShot('cw-request', [`${cwTester} .ep-answer`]);
await win.locator('.cw-side-tabs').getByRole('tab', { name: 'Variables' }).click();
await win.locator('.cw-side-panel:not([hidden]) .ep-env li', { hasText: 'MAILCHIMP_API_KEY' }).waitFor();
await pause(500);
await modalShot('cw-variables', ['.cw-side-panel:not([hidden]) .ep-env li:has-text("MAILCHIMP_API_KEY")']);

await app.close();
rmSync(WORK, { recursive: true, force: true, maxRetries: 3 });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`endpoints panel capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
