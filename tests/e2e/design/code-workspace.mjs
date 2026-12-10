// Design capture for the code workspace in Developer mode (CodeWorkspace.tsx, WorkspacePreview.tsx,
// WorkspaceChecks.tsx, WorkspaceEndpoint.tsx): the file list with no code of the project's own yet and populated,
// the first component opened on its own, a code component beside its preview, unsaved property defaults in that preview, a project file clean
// and edited, a newer version on disk under unsaved edits, the checks below with Svelte problems and with failed
// tests, an endpoint with its tools in the side pane, the new-file and rename forms, and a narrow window.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/code-workspace.mjs
//
// Each state is checked on screen after it settles and the harness throws rather than write an image of a state that
// did not render. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openAppSettings } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('code workspace capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'code-workspace');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-cw-')));
const THEMES = (process.env.DESIGN_CAPTURE_THEMES ?? 'light,dark').split(',');
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const KILN = `<script>
  let { heading = 'The next kiln opening', opensAt = '2026-12-12T10:00', note = 'Come and watch us unload: the first pick of the firing is yours.' } = $props();

  let now = $state(Date.now());
  $effect(() => {
    const tick = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(tick);
  });

  const left = $derived(Math.max(0, new Date(opensAt).getTime() - now));
  const units = $derived([
    ['days', Math.floor(left / 86_400_000)],
    ['hours', Math.floor(left / 3_600_000) % 24],
    ['minutes', Math.floor(left / 60_000) % 60]
  ]);
</script>

<section class="kiln">
  <p class="eyebrow">From the kiln</p>
  <h2>{heading}</h2>
  <div class="units">
    {#each units as [label, value] (label)}
      <div class="unit"><strong>{value}</strong><span>{label}</span></div>
    {/each}
  </div>
  <p class="note">{note}</p>
</section>

<style>
  .kiln {
    display: grid;
    align-content: center;
    min-height: 24rem;
    padding: 4rem 1.5rem;
    text-align: center;
    background: #1f2a2e;
    color: #f4efe6;
  }
  .eyebrow {
    color: #e3a75b;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    font-size: 0.75rem;
  }
  .units {
    display: flex;
    justify-content: center;
    gap: 2.5rem;
    margin: 2rem 0;
  }
  .unit strong {
    display: block;
    font-size: 3rem;
    font-variant-numeric: tabular-nums;
  }
</style>
`;

const FILES = {
  'src/lib/format.ts': `/** Prices and opening times as the studio writes them on its signs. */
export function price(pence: number, currency = 'GBP'): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(pence / 100);
}

export function openingTimes(open: string, close: string): string {
  const fmt = (t: string) => {
    const [h, m] = t.split(':').map(Number);
    const suffix = h >= 12 ? 'pm' : 'am';
    const hour = h % 12 || 12;
    return m ? \`\${hour}.\${String(m).padStart(2, '0')}\${suffix}\` : \`\${hour}\${suffix}\`;
  };
  return \`\${fmt(open)} to \${fmt(close)}\`;
}

export const CLASS_SIZES = { wheel: 6, handbuilding: 10, glazing: 8 } as const;

export function seatsLeft(kind: keyof typeof CLASS_SIZES, booked: number): number {
  return Math.max(0, CLASS_SIZES[kind] - booked);
}
`,
  'src/lib/format.test.ts': `import { describe, expect, it } from 'vitest';
import { openingTimes, price, seatsLeft } from './format';

describe('format', () => {
  it('writes prices in pounds', () => expect(price(4500)).toBe('£45.00'));
  it('writes opening times', () => expect(openingTimes('09:30', '17:00')).toBe('9.30am to 5pm'));
  it('never goes below zero seats', () => expect(seatsLeft('wheel', 9)).toBe(0));
});
`,
  'src/lib/opening-hours.ts': `export const HOURS = [
  { day: 'Tuesday', open: '10:00', close: '17:00' },
  { day: 'Wednesday', open: '10:00', close: '17:00' },
  { day: 'Thursday', open: '10:00', close: '20:00' },
  { day: 'Saturday', open: '09:30', close: '16:00' }
];
`,
  'src/routes/api/hours/+server.ts': `import { json } from '@sveltejs/kit';
import { HOURS } from '$lib/opening-hours';
import { openingTimes } from '$lib/format';

export function GET() {
  return json(HOURS.map((h) => ({ day: h.day, times: openingTimes(h.open, h.close) })));
}
`,
  'src/routes/classes/+page.server.ts': `import { CLASS_SIZES, seatsLeft } from '$lib/format';

export async function load() {
  return { classes: Object.keys(CLASS_SIZES).map((kind) => ({ kind, left: seatsLeft(kind as keyof typeof CLASS_SIZES, 3) })) };
}
`
};

// DESIGN_CAPTURE_USER_DATA keeps the app's data (its website tools above all) between runs, so a run after the first
// skips their install; without it each run starts from nothing.
const USER_DATA = process.env.DESIGN_CAPTURE_USER_DATA ?? join(WORK, 'userdata');
const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: USER_DATA, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.welcome', { timeout: 120000 });
await win.emulateMedia({ reducedMotion: 'reduce' });
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

/** Capture the workspace dialog in each theme; every `checks` selector must be visible then. */
async function shot(state, checks, { themes = THEMES, full = false, hover = false } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    if (!hover) await win.mouse.move(2, 2);
    await pause(450);
    for (const check of [].concat(checks)) {
      const visible = await win
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false);
      if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    if (full) await win.screenshot({ path });
    else await win.locator('.modal:has(.code-workspace)').screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/** Replace the editor's document the way a paste does, so no auto-indent rewrites the fixture. */
async function setDoc(text) {
  await win.locator('.code-workspace .cm-content').click();
  await win.keyboard.press(`${MOD}+A`);
  await win.keyboard.insertText(text);
  await pause(150);
}

const fileButton = (name) => win.locator('.cw-files .cw-file', { hasText: name }).first();
async function openFile(name, check) {
  await fileButton(name).click();
  await win.locator(check).first().waitFor({ timeout: 30000 });
  await pause(600);
}

// A busy Mac holds the first load of every newly installed native binary (the bundler's) for its policy check, which
// can take Vite past the preview's start limit. The project's copies are swapped for links to this checkout's own,
// already loaded (the main checkout's first, when this is a worktree), and the preview's own Try again starts it again.
const checkouts = [
  (() => {
    try {
      return dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim());
    } catch {
      return null;
    }
  })(),
  process.cwd()
].filter((c, i, all) => c && all.indexOf(c) === i);
/** Swap each native binary npm wrote under `root` for a link to the same file in a checkout; how many were swapped. */
function relinkNative(root) {
  if (process.platform !== 'darwin') return 0;
  let n = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const at = join(d, e.name);
      if (e.isDirectory()) walk(at);
      else if (
        e.isFile() &&
        (e.name.endsWith('.node') || e.name.endsWith('.dylib') || /[/\\]@esbuild[/\\][^/\\]+[/\\]bin[/\\]esbuild$/.test(at))
      ) {
        const inside = at.lastIndexOf(`node_modules`);
        if (inside < 0) continue;
        for (const checkout of checkouts) {
          const mine = join(checkout, at.slice(inside));
          try {
            const theirs = statSync(at);
            const ours = statSync(mine);
            if (ours.size !== theirs.size) continue;
            if (ours.ino === theirs.ino) break;
            unlinkSync(at);
            linkSync(mine, at);
            n++;
            break;
          } catch {
            // Not in that checkout, or on another volume: the next, or left as installed.
          }
        }
      }
    }
  };
  walk(root);
  return n;
}
// ---- A populated project, in Developer mode ----
// The website tools are swapped as npm writes them (below), before the app first loads them.
let relinked = 0;
const relinking = setInterval(() => {
  relinked += relinkNative(join(WORK, 'sites')) + relinkNative(join(USER_DATA, 'tools-staging'));
}, 150);
const created = await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
if (!created.ok) throw new Error(`project creation failed: ${created.message}`);
await win.waitForSelector('.editor');
const siteDir = () => join(WORK, 'sites', readdirSync(join(WORK, 'sites'))[0]);
clearInterval(relinking);
console.log(`relinked ${relinked + relinkNative(join(WORK, 'sites'))} native binaries`);
for (let attempt = 1; ; attempt++) {
  const started = await frame
    .locator('h1')
    .first()
    .waitFor({ timeout: 150000 })
    .then(
      () => true,
      () => false
    );
  if (started) break;
  await win.screenshot({ path: join(OUT, '..', `code-workspace-start-${attempt}.png`) }).catch(() => undefined);
  if (attempt === 3) throw new Error('the preview did not start in three tries; refusing to capture');
  console.log(`relinked ${relinkNative(join(WORK, 'sites'))} native binaries`);
  await win
    .getByRole('button', { name: 'Try again' })
    .first()
    .click({ timeout: 5000 })
    .catch(() => undefined);
}
await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60000 });
await pause(1200);
await openAppSettings(win);
const devSwitch = win.getByRole('switch', { name: 'Developer mode' });
if ((await devSwitch.getAttribute('aria-checked')) !== 'true') await devSwitch.click();
await win.keyboard.press('Escape');
await win.locator('.modal').waitFor({ state: 'detached' });
await pause(400);

const projectDir = siteDir();
const opening = await win.evaluate(async () => (await window.builder.project.snapshot()).workspaceKey);

// Two code components of the project's own.
for (const [name, source, properties] of [
  [
    'Kiln countdown',
    KILN,
    {
      heading: { type: 'string', label: 'Heading', default: 'The next kiln opening' },
      opensAt: { type: 'string', label: 'Opens at', default: '2026-12-12T10:00' },
      note: { type: 'string', label: 'Note', default: 'Come and watch us unload: the first pick of the firing is yours.' }
    }
  ],
  [
    'Class timetable',
    `<script>\n  let { heading = 'This week at the wheel' } = $props();\n</script>\n\n<section><h2>{heading}</h2></section>\n`,
    { heading: { type: 'string', label: 'Heading', default: 'This week at the wheel' } }
  ]
]) {
  const r = await win.evaluate(
    ([n, src, props]) =>
      window.builder.project.apply(
        { operations: [{ type: 'component.createCode', name: n, description: n, source: src, properties: props }] },
        { label: n }
      ),
    [name, source, properties]
  );
  if (!r?.ok) throw new Error(`could not create ${name}: ${JSON.stringify(r)}`);
}
await pause(800);

const openWorkspace = async () => {
  await win.evaluate(() => window.dispatchEvent(new Event('focus')));
  await win.mouse.move(4, 4);
  await win.keyboard.press(`${MOD}+K`);
  await win.locator('.cmdk').waitFor({ timeout: 15000 });
  await win.locator('.cmdk input').fill('Code workspace');
  await pause(500);
  await win.keyboard.press('Enter');
  await win.locator('.code-workspace .cw-files').waitFor({ timeout: 30000 });
  await pause(1200);
};
const closeWorkspace = async () => {
  await win.locator('.modal:has(.code-workspace)').getByRole('button', { name: 'Close', exact: true }).last().click();
  await win.locator('.code-workspace').waitFor({ state: 'detached' });
};

// ---- No code of the project's own yet ----
await openWorkspace();
await win.locator('.cw-files-empty').waitFor({ timeout: 30000 });
await shot('files-empty', ['.cw-files-empty', '.cw-file.component']);
await closeWorkspace();

// ---- The project's own files, made through the app as the file list makes them ----
for (const [path, text] of Object.entries(FILES)) {
  const made = await win.evaluate(([o, p]) => window.builder.project.createCodeFile(o, p), [opening, path]);
  if (!made?.ok) throw new Error(`could not make ${path}: ${JSON.stringify(made)}`);
  const read = await win.evaluate(([o, p]) => window.builder.project.readCodeFile(o, p), [opening, path]);
  if (!read?.ok) throw new Error(`could not read ${path}: ${JSON.stringify(read)}`);
  const saved = await win.evaluate(([o, p, t, h]) => window.builder.project.saveCodeFile(o, p, t, h), [opening, path, text, read.hash]);
  if (!saved?.ok) throw new Error(`could not save ${path}: ${JSON.stringify(saved)}`);
}

await openWorkspace();
await win.locator('.cw-file', { hasText: 'format.ts' }).first().waitFor({ timeout: 30000 });
// Opened with nothing named, the first file in the list opens on its own (#5242).
await win.locator('.cw-file.component[aria-current="true"]', { hasText: 'Class timetable' }).waitFor({ timeout: 30000 });
await win.locator('.code-workspace .cm-content', { hasText: 'This week at the wheel' }).waitFor({ timeout: 30000 });
await shot('rest', ['.cw-file:has-text("format.ts")', '.cw-file:has-text("+server.ts")', '.cw-file.component[aria-current="true"]']);

// ---- A code component beside its preview ----
await openFile('Kiln countdown', '.code-workspace .cm-content');
await win.locator('.cw-preview iframe').waitFor({ timeout: 60000 });
await win.locator('.cw-preview-what', { hasText: 'Kiln countdown, on its own' }).waitFor({ timeout: 60000 });
await pause(3000);
await shot('component', ['.code-workspace .cm-content', '.cw-preview iframe', '.cw-file.component[aria-current="true"]']);
// The component's own file, as a check names it, so its problem row opens it.
const kilnFile = (await win.locator('.modal .code-title-file').first().textContent())?.trim();
if (!kilnFile?.endsWith('.svelte')) throw new Error(`the component's file was not shown: ${kilnFile}`);

// ---- Its Properties, with a default edited and not saved: the preview shows it ----
await win
  .locator('.code-workspace')
  .getByRole('tab', { name: /^Properties/ })
  .click();
await win.locator('.code-workspace .schema-row').first().waitFor();
await win.locator('.code-workspace .schema-row-toggle').first().click();
const def = win.locator('.code-workspace .schema-row').first().locator('[aria-label$="default" i]').first();
await def.waitFor({ timeout: 10000 });
await def.fill('Next firing: the winter kiln');
await def.press('Tab');
await win.locator('.cw-preview-what', { hasText: 'unsaved defaults' }).waitFor({ timeout: 60000 });
await pause(3000);
await shot('component-defaults', ['.cw-preview-what:has-text("unsaved defaults")', '.code-workspace .schema-row']);
// Put it back so leaving needs no question.
await win
  .locator('.modal:has(.code-workspace)')
  .getByRole('button', { name: 'Revert', exact: true })
  .click()
  .catch(() => undefined);
const confirmRevert = win.getByRole('button', { name: /^Revert changes$|^Discard changes$/ });
if (await confirmRevert.isVisible().catch(() => false)) await confirmRevert.click();
await pause(600);
await win
  .locator('.code-workspace')
  .getByRole('tab', { name: /Svelte source/ })
  .click()
  .catch(() => undefined);

// ---- A project file, clean, beside the page preview ----
await openFile('format.ts', '.code-workspace .cm-content');
const discard = win.getByRole('button', { name: 'Discard changes' });
if (await discard.isVisible().catch(() => false)) {
  await discard.click();
  await win.locator('.cw-file[aria-current="true"]', { hasText: 'format.ts' }).waitFor();
}
await win.locator('.code-workspace .cm-content', { hasText: 'openingTimes' }).waitFor({ timeout: 30000 });
await win.locator('.cw-preview-address input').waitFor({ timeout: 30000 });
await pause(3000);
await shot('file', ['.code-workspace .cm-content', '.cw-preview-address input', '.cw-file[aria-current="true"]']);

// ---- Edited, not saved ----
await setDoc(
  FILES['src/lib/format.ts'].replace(
    'export const CLASS_SIZES = { wheel: 6, handbuilding: 10, glazing: 8 } as const;',
    'export const CLASS_SIZES = { wheel: 6, handbuilding: 12, glazing: 8, raku: 4 } as const;'
  )
);
await win.locator('.modal .code-chip.unsaved').waitFor({ timeout: 5000 });
await shot('file-dirty', ['.modal .code-chip.unsaved', '.modal .code-save:not([disabled])']);

// ---- Checks below: Svelte problems, then failed tests, as the main process sends them ----
await win.locator('.cw-pane-toggle[aria-label="Checks"]').click();
await win.locator('.cw-checks').waitFor();
const now = Date.now();
/** Send a run as the main process does, again until `shows` is on screen (the pane may not be listening yet). */
const send = async (run, shows) => {
  for (let i = 0; i < 20; i++) {
    await app.evaluate(({ BrowserWindow }, r) => BrowserWindow.getAllWindows()[0].webContents.send('project-check:update', r), run);
    if (
      await win
        .locator(shows)
        .first()
        .waitFor({ timeout: 1500 })
        .then(
          () => true,
          () => false
        )
    )
      return;
  }
  throw new Error(`the ${run.task} run never showed "${shows}"; refusing to capture`);
};
await send(
  {
    runId: 'design-svelte',
    task: 'svelte',
    opening,
    status: 'failed',
    startedAt: now - 4200,
    endedAt: now - 1200,
    files: 31,
    exitCode: 1,
    summary: '3 problems in 2 of 31 Svelte files',
    lines: [],
    problems: [
      { file: kilnFile, line: 17, message: "'units' is possibly undefined: Svelte cannot infer the shape of this $derived value." },
      { file: 'src/routes/classes/+page.svelte', line: 4, message: 'Expected a closing tag for <section> before the end of the file.' },
      {
        file: 'src/routes/classes/+page.svelte',
        line: 12,
        message: 'A form label must be associated with a control (a11y_label_has_associated_control).'
      }
    ]
  },
  '.cw-checks .cw-check-problems'
);
await pause(800);
await shot('checks-svelte', ['.cw-checks .cw-check-problems', '.cw-checks .cw-run-mark.failed', '.cw-checks .cw-problem-at.go']);

await win
  .locator('.cw-checks')
  .getByRole('tab', { name: /^Tests/ })
  .click();
await send(
  {
    runId: 'design-test',
    task: 'test',
    opening,
    status: 'failed',
    startedAt: now - 9000,
    endedAt: now - 600,
    exitCode: 1,
    summary: '1 of 3 tests failed',
    problems: [],
    lines: [
      '> harbour-lane-studio@0.1.0 test',
      '> vitest run',
      '',
      ' RUN  v3.2.4 /Users/sam/Sites/harbour-lane-studio',
      '',
      ' ✓ src/lib/format.test.ts > format > writes prices in pounds 2ms',
      ' × src/lib/format.test.ts > format > writes opening times 4ms',
      "   → expected '9.30am to 5pm' to be '9.30am to 5pm '",
      ' ✓ src/lib/format.test.ts > format > never goes below zero seats 1ms',
      '',
      ' Test Files  1 failed (1)',
      '      Tests  1 failed | 2 passed (3)',
      '   Duration  612ms'
    ]
  },
  '.cw-checks .cw-output'
);
await pause(800);
await shot('checks-tests', ['.cw-checks .cw-output', '.cw-checks .cw-run-mark.failed']);
await win.locator('.cw-pane-toggle[aria-label="Checks"]').click();
await win.locator('.cw-checks').waitFor({ state: 'hidden' });

// ---- A newer version on disk under the unsaved edits ----
writeFileSync(join(projectDir, 'src/lib/format.ts'), FILES['src/lib/format.ts'].replace("currency = 'GBP'", "currency = 'EUR'"));
await win.evaluate(() => window.dispatchEvent(new Event('focus')));
await win.locator('.code-workspace .source-stale').waitFor({ timeout: 15000 });
await pause(400);
await shot('conflict', ['.code-workspace .source-stale', '.modal .code-chip.unsaved']);
await win.locator('.code-workspace .source-stale').getByRole('button', { name: 'Use the newer version' }).click();
await win.locator('.code-workspace .source-stale').waitFor({ state: 'detached' });
await pause(400);

// ---- Rename, above the editor ----
await win.locator('.modal:has(.code-workspace)').getByRole('button', { name: 'Rename', exact: true }).click();
await win.locator('.code-dialog > .cw-path-form').waitFor();
await win.locator('.code-dialog > .cw-path-form input').fill('src/lib/formatting.ts');
await shot('rename', ['.code-dialog > .cw-path-form']);
await win.locator('.code-dialog > .cw-path-form').getByRole('button', { name: 'Cancel' }).click();

// ---- The new-file form in the file list ----
await win.locator('.cw-files-head').getByRole('button', { name: 'New file' }).click();
await win.locator('.cw-files > .cw-path-form').waitFor();
await shot('new-file', ['.cw-files > .cw-path-form', '.cw-path-suggestion']);
await win.keyboard.press('Escape');
await win.locator('.cw-files > .cw-path-form').waitFor({ state: 'detached' });

// ---- The preview's address refused, then an address that did not load ----
const address = win.locator('.cw-preview-address input');
await address.click();
await address.fill('about');
await address.press('Enter');
await win.locator('.cw-preview-problem').waitFor({ timeout: 5000 });
await shot('preview-address', ['.cw-preview-problem', '.cw-preview-address input[aria-invalid="true"]']);
await address.press('Escape');
await win.locator('.cw-preview-problem').waitFor({ state: 'detached' });
const frameName = await win.locator('.cw-preview iframe').getAttribute('name');
await app.evaluate(
  ({ BrowserWindow }, frame) => BrowserWindow.getAllWindows()[0].webContents.send('preview:load-failed', { url: '/nowhere', frame }),
  frameName
);
await win.locator('.cw-preview-note.over').waitFor({ timeout: 5000 });
await shot('preview-failed', ['.cw-preview-note.over']);
await win.locator('.cw-preview').getByRole('button', { name: 'Reload the preview' }).click();
await win.locator('.cw-preview-note.over').waitFor({ state: 'detached', timeout: 15000 });

// ---- An endpoint, with the request tester in the side pane ----
await openFile('+server.ts', '.cw-side-tabs');
await win.locator('.code-workspace .cm-content', { hasText: 'json(HOURS' }).waitFor({ timeout: 30000 });
await pause(1500);
await shot('endpoint', ['.cw-side-tabs', '.cw-side-panel:not([hidden])']);

// ---- A narrow window: the side panes give the editor its room ----
await openFile('format.ts', '.code-workspace .cm-content');
await win.setViewportSize({ width: 1024, height: 680 });
await pause(1200);
await shot('narrow', ['.code-workspace .cm-content'], { full: true });
await win.setViewportSize({ width: 1440, height: 900 });
await pause(600);

await app.close();
rmSync(WORK, { recursive: true, force: true, maxRetries: 3 });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`code workspace capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
