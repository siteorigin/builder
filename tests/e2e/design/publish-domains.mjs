// Design capture for the Your own domain section of the Publish dialog. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/publish-domains.mjs
//
// Drives the real (built) app and writes `{state}--{theme}.png`, cropped to the section; `context` is the whole dialog at
// the window size most authors have. The host is a fake (src/main/hosting/test-hook.ts) given the domains of each state,
// so every row, check, refusal and confirmation is the section's own. Each capture checks its state on screen after it
// settles and throws rather than writing a wrong image; DESIGN_CAPTURE_ONLY=a,b writes only those states.
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, withTimeout } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('publish domains capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must name a directory outside the repository');
mkdirSync(OUT, { recursive: true });
const ONLY = (process.env.DESIGN_CAPTURE_ONLY ?? '').split(',').filter(Boolean);
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
// Tall enough that the longest state is on screen whole, so a crop never cuts it.
const TALL = { width: 1440, height: 2000 };
const USUAL = { width: 1440, height: 900 };
const APEX = 'harbourlane.co';
const WWW = `www.${APEX}`;
const SHOP = `shop.${APEX}`;

const { WORK, cleanup } = scratch('design-domains');
const { app, win, errors } = await launch(WORK, {}, { viewport: TALL });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const skipped = [];
const dialog = win.getByRole('dialog', { name: 'Publish your website' });
// By test id alone: an open menu hides the dialog behind it from every role locator.
const section = win.getByTestId('publish-domains');
const row = (name) => section.locator(`[data-testid="publish-domain"][data-domain="${name}"]`);
const hosting = (method, ...args) => win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
/** A change to the fake host: `fn` is run in the main process with the fake and `arg`. */
// oxlint-disable-next-line typescript/no-implied-eval -- the app's main process is handed the function as text
const fake = (fn, arg) => app.evaluate(new Function('electron', 'arg', `return (${fn})(globalThis.__fakeHost, arg)`), arg);

await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

// ---- One fake, standing in for Cloudflare Pages and for Netlify ----
await app.evaluate(() => {
  const hook = globalThis[Symbol.for('siteorigin.hostingTestHook')];
  if (!hook) throw new Error('an automated run has the hosting test hook');
  const host = (globalThis.__fakeHost = {
    domains: [],
    held: null,
    hold: false,
    failList: null,
    refuseAdd: null,
    refuseRemove: null,
    deploys: 0
  });
  const account = { id: 'acc-1', name: 'Harbour Lane' };
  hook.smokeFetch(
    async () =>
      new Response('<!doctype html><title>Harbour Lane</title><h1>Harbour Lane</h1>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      })
  );
  const adapter = (kind, url) => {
    const sites = [{ id: 'harbour-lane', name: 'harbour-lane', accountId: 'acc-1', kind, url }];
    return {
      verifyToken: async () => ({ accounts: [account], user: 'Sam Example' }),
      listSites: async () => ({ accounts: [account], sites, user: 'Sam Example' }),
      createSite: async () => sites[0],
      readProductionUrl: async () => url,
      liveDeployment: async () => null,
      deployFiles: async (_t, { files, onProgress }) => {
        onProgress?.(files.length, files.length);
        return { deployId: `dep-${++host.deploys}`, url };
      },
      listEnv: async () => [],
      setEnv: async () => undefined,
      removeEnv: async () => undefined,
      listDomains: async () => {
        if (host.hold) await new Promise((r) => (host.held = r));
        if (host.failList) throw new hook.HostingError('failed', host.failList);
        return structuredClone(host.domains);
      },
      getDomain: async (_t, _target, name) => {
        const d = host.domains.find((x) => x.name === name);
        if (!d) throw new hook.HostingError('not-found', 'No such domain.');
        return structuredClone(d);
      },
      addDomain: async (_t, _target, name) => {
        if (host.refuseAdd) throw new hook.HostingError(host.refuseAdd.code, host.refuseAdd.message);
        const d = { name, status: 'waiting-dns', records: [{ type: 'CNAME', name, value: new URL(url).hostname }], needsManagedDns: false };
        host.domains = [...host.domains.filter((x) => x.name !== name), d];
        return structuredClone(d);
      },
      removeDomain: async (_t, _target, name) => {
        if (host.refuseRemove) throw new hook.HostingError('failed', host.refuseRemove);
        host.domains = host.domains.filter((x) => x.name !== name);
      }
    };
  };
  hook.use('cloudflare', {
    capabilities: {
      targets: { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } }
    },
    ...adapter('pages', 'https://harbour-lane.pages.dev/')
  });
  hook.use('netlify', {
    capabilities: { targets: { site: { modes: ['static', 'full'], env: false, domains: true } } },
    ...adapter('site', 'https://harbour-lane.netlify.app/')
  });
});

const openDialog = async () => {
  await win.keyboard.press(`${MOD}+e`);
  await dialog.waitFor();
  await dialog.getByTestId('publish-target').waitFor({ timeout: 30000 });
};
const closeDialog = async () => {
  await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
};
/** Opens the section's fold when the dialog leaves it closed. */
const openFold = async () => {
  const fold = section.locator('details.publish-domains-fold');
  if ((await fold.count()) && (await fold.getAttribute('open')) === null) await fold.locator('summary').click();
};

/**
 * Capture a state: `check` must be visible at the moment of capture. Cropped to the section with `pad` around it, or to
 * `region` (a selector, unioned with the section); `full` is the dialog at the usual window size.
 */
async function shot(state, check, themes = BOTH, { region, full = false } = {}) {
  if (ONLY.length && !ONLY.includes(state)) return;
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    if (!region) await win.mouse.move(4, 4);
    await pause(300);
    const target = typeof check === 'string' ? win.locator(check).first() : check.first();
    if (!(await target.isVisible().catch(() => false)))
      throw new Error(`state "${state}" (${theme}) did not render ${check}; refusing to write`);
    const size = win.viewportSize();
    let clip;
    if (full) {
      const b = await win.locator('.modal').first().boundingBox();
      clip = {
        x: Math.max(0, b.x - 16),
        y: Math.max(0, b.y - 16),
        width: Math.min(size.width, b.width + 32),
        height: Math.min(size.height, b.height + 32)
      };
    } else {
      const boxes = [await section.boundingBox()];
      if (region) boxes.push(await win.locator(region).first().boundingBox());
      const list = boxes.filter(Boolean);
      const x = Math.max(0, Math.min(...list.map((b) => b.x)) - 20);
      const y = Math.max(0, Math.min(...list.map((b) => b.y)) - 14);
      const r = Math.min(size.width, Math.max(...list.map((b) => b.x + b.width)) + 20);
      const bottom = Math.min(size.height, Math.max(...list.map((b) => b.y + b.height)) + 14);
      if (bottom >= size.height) throw new Error(`state "${state}" runs past the ${size.height}px window; refusing to write a cut crop`);
      clip = { x, y, width: r - x, height: bottom - y };
    }
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

/** Skip a state this version of the section has nothing to show for, said in the log and in the count. */
const skip = (state, why) => {
  skipped.push(`${state}: ${why}`);
  console.log('SKIPPED', state, '-', why);
};

const CNAME = (name, value = 'harbour-lane.pages.dev') => ({ type: 'CNAME', name, value });
const D = (name, status, extra = {}) => ({ name, status, records: [], needsManagedDns: false, ...extra });

/** Give the host these domains and open the dialog on them, the fold open. Every named domain must be listed. */
async function at(domains, names = domains.map((d) => d.name)) {
  if (await dialog.count()) await closeDialog();
  await fake(
    '(h, d) => { h.domains = d; h.hold = false; h.held = null; h.failList = null; h.refuseAdd = null; h.refuseRemove = null; }',
    domains
  );
  await openDialog();
  await section.waitFor({ timeout: 30000 });
  await openFold();
  for (const n of names) await row(n).waitFor({ timeout: 30000 });
  await pause(400);
}
/** Check now, wherever the section keeps it, by its name. */
const checkNow = () => section.getByRole('button', { name: /^Check now/ }).first();

// ---- Cloudflare Pages, connected and chosen, published once so the receipt is there ----
const connected = await hosting('hostingConnect', 'cloudflare', 'cloudflare-design-token-0123456789');
if (!connected.ok) throw new Error(`connect: ${JSON.stringify(connected)}`);
const bound = await hosting('hostingSetBinding', {
  provider: 'cloudflare',
  accountId: 'acc-1',
  kind: 'pages',
  siteId: 'harbour-lane',
  siteName: 'harbour-lane',
  mode: 'static'
});
if (!bound.ok) throw new Error(`bind: ${JSON.stringify(bound)}`);
await openDialog();
await dialog.getByTestId('publish-target').getByRole('button', { name: 'Publish', exact: true }).click();
await withTimeout(
  eventually(
    async () => {
      if (
        (await dialog
          .getByTestId('publish-outcome')
          .getAttribute('data-outcome')
          .catch(() => null)) !== 'live'
      )
        throw new Error('not live yet');
    },
    600000,
    500
  ),
  605000,
  'The publish'
);

// ---- No domain yet, then its form with one refused until the host manages its DNS ----
await at([], []);
await section.getByRole('textbox', { name: 'Your domain' }).waitFor();
await shot('empty', section.getByTestId('publish-domain-form'));
await fake(
  "(h) => { h.refuseAdd = { code: 'managed-dns-required', message: 'Cloudflare can only serve harbourlane.co once it manages its DNS.' }; }"
);
await section.getByRole('textbox', { name: 'Your domain' }).fill(APEX);
await section.getByRole('button', { name: 'Add domain' }).click();
await section.getByTestId('publish-domain-failure').waitFor();
await section.getByTestId('publish-domain-managed').waitFor();
await pause(300);
await shot('refused-managed', section.getByTestId('publish-domain-managed'), LIGHT);

// ---- Nothing for the author to do: two domains on their way ----
await at([D(WWW, 'issuing-certificate'), D(SHOP, 'verifying')]);
await shot('waiting', row(WWW));
await at([D(WWW, 'live'), D(SHOP, 'issuing-certificate')]);
await shot('live-offer', row(WWW));

// ---- A subdomain with a record to add, beside one that is live ----
await at([D(WWW, 'waiting-dns', { records: [CNAME(WWW)] }), D(SHOP, 'live')]);
await shot('records', row(WWW));
await win.setViewportSize(USUAL);
await pause(500);
await shot('context', '.modal', LIGHT, { full: true });
await win.setViewportSize(TALL);
await pause(300);

// ---- A bare domain whose DNS is elsewhere ----
await at([D(APEX, 'waiting-dns', { needsManagedDns: true }), D(SHOP, 'issuing-certificate')]);
await shot('apex-choice', section.getByTestId('publish-domain-managed'));
const choices = section.getByTestId('publish-domain-managed');
for (const [state, name] of [
  ['apex-choice-www', /^Use www/],
  ['apex-choice-move', /^Move/]
]) {
  const radio = choices.getByRole('radio', { name });
  if (await radio.count()) {
    await radio.click();
    await pause(300);
    await shot(state, choices.getByRole('radio', { name, checked: true }), state === 'apex-choice-www' ? BOTH : LIGHT);
  } else skip(state, 'this version draws both ways open');
}
// Left for its www one: forwarded at the registrar.
await at([D(APEX, 'waiting-dns', { needsManagedDns: true }), D(WWW, 'waiting-dns', { records: [CNAME(WWW)] })]);
await shot('apex-not-used', row(APEX));

// ---- Setup failed, and a host that refuses a removal ----
await at([D(WWW, 'failed', { reason: 'The CNAME record for www.harbourlane.co points at another host.' }), D(SHOP, 'live')]);
await shot('failed', row(WWW));

// ---- Every state in one list, with names long enough to wrap ----
const LONG = 'members-and-volunteers-area.harbourlane-studio-and-gallery.co.uk';
await at([
  D('harbourlane-studio.co.uk', 'waiting-dns', { needsManagedDns: true }),
  D('www.harbourlane-studio.co.uk', 'issuing-certificate'),
  D(LONG, 'waiting-dns', { records: [{ type: 'CNAME', name: LONG, value: 'harbour-lane.pages.dev' }] }),
  D('book.harbourlane.co', 'verifying'),
  D('shop.harbourlane.co', 'live')
]);
await shot('wall', row(LONG));
// The same list in the smallest window the app opens in: how much of it an author sees before scrolling.
await win.setViewportSize({ width: 1100, height: 700 });
await section.evaluate((el) => el.scrollIntoView({ block: 'start' }));
await pause(400);
await shot('wall-min-window', '.modal', LIGHT, { full: true });
await win.setViewportSize(TALL);
await pause(300);

// ---- The section's own behaviours: checking, a check that changed nothing, and an unreadable host ----
await at([D(WWW, 'waiting-dns', { records: [CNAME(WWW)] }), D(SHOP, 'issuing-certificate')]);
await fake('(h) => { h.hold = true; }');
await checkNow().click();
await pause(400);
await shot('checking', section.getByText('Checking…').first(), LIGHT);
await fake('(h) => { h.hold = false; h.held?.(); h.held = null; }');
await pause(500);
await shot('checked', section.getByText(/checked/i).first(), LIGHT);
await fake("(h) => { h.failList = 'Cloudflare could not be reached. Check your connection.'; }");
await checkNow().click();
await section.getByTestId('publish-domains-problem').waitFor();
await pause(300);
await shot('problem', section.getByTestId('publish-domains-problem'), LIGHT);

// ---- The overflow menu, its Remove, and a removal the host refuses ----
await at([D(WWW, 'issuing-certificate'), D(SHOP, 'live')]);
const menuButton = row(WWW).getByTestId('publish-domain-menu');
if (await menuButton.count()) {
  await menuButton.click();
  await win.getByRole('menu').waitFor();
  await pause(300);
  await shot('menu-open', win.getByRole('menu'), BOTH, { region: '[role="menu"]' });
  await win.keyboard.press('Escape');
  await pause(200);
  await fake("(h) => { h.refuseRemove = 'Cloudflare is still setting up this domain. Try again in a few minutes.'; }");
  await menuButton.click();
  await win.getByRole('menuitem', { name: /^Remove/ }).click();
  await win.getByRole('dialog', { name: `Remove ${WWW}?` }).waitFor();
  await pause(300);
  await win.getByRole('button', { name: 'Remove domain' }).click();
  await row(WWW).getByTestId('publish-domain-remove-error').waitFor();
  await pause(300);
  await shot('remove-refused', row(WWW).getByTestId('publish-domain-remove-error'), LIGHT);
} else skip('menu-open, remove-refused', 'this version has no overflow menu');

// ---- Folded, with nothing for the author to do ----
await at([D(WWW, 'live'), D(SHOP, 'live')]);
await section.locator('summary').click();
await pause(300);
await shot('folded', section.locator('summary'), LIGHT);

// ---- The form for another domain, beside rows ----
await section.locator('summary').click();
await section.getByTestId('publish-domain-add-another').click();
await section.getByTestId('publish-domain-form').waitFor();
await pause(300);
await shot('add-another', section.getByTestId('publish-domain-form'), LIGHT);

// ---- Netlify: its ownership TXT record, and a bare domain's ALIAS with the A record that does instead ----
if (await dialog.count()) await closeDialog();
const netlify = await hosting('hostingConnect', 'netlify', 'netlify-design-token-0123456789');
if (!netlify.ok) throw new Error(`connect netlify: ${JSON.stringify(netlify)}`);
const boundNetlify = await hosting('hostingSetBinding', {
  provider: 'netlify',
  accountId: 'acc-1',
  kind: 'site',
  siteId: 'harbour-lane',
  siteName: 'harbour-lane',
  mode: 'static'
});
if (!boundNetlify.ok) throw new Error(`bind netlify: ${JSON.stringify(boundNetlify)}`);
await at([
  D(SHOP, 'waiting-dns', {
    records: [
      { type: 'TXT', name: `_netlify-challenge.${SHOP}`, value: 'b1946ac92492d2347c6235b4d2611184' },
      CNAME(SHOP, 'harbour-lane.netlify.app')
    ]
  }),
  D('harbourlane.studio', 'waiting-dns', {
    records: [
      {
        type: 'ALIAS',
        name: 'harbourlane.studio',
        value: 'apex-loadbalancer.netlify.com',
        or: [{ type: 'A', name: 'harbourlane.studio', value: '75.2.60.5' }]
      }
    ]
  })
]);
await shot('netlify-records', row(SHOP));

await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`publish domains capture: ${written.length} written, ${skipped.length} skipped, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
