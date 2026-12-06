// Design capture harness for the table editor (panels/TableEditor.tsx) and its Import rows dialog
// (panels/TableImportDialog.tsx): the grid of a data table's values with its rows opening in place, the columns list
// below it, and the dialog that pastes or reads rows in with a preview. Drives the real built app through a Data
// table placed on the Business starter's home page, and writes one PNG per state and theme: the editor cropped to the
// dock around it, the dialog cropped to itself. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/table-editor.mjs
//
// Every table goes through the app's own edit seam (project.apply). Each capture is verified after it settles; a
// state that did not render throws instead of writing a plausible-looking wrong image. Files are named
// `table-{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showRightPanel } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('table editor capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must be set to a directory outside the repo');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-tabled-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 1400 });
await win.waitForSelector('.welcome', { timeout: 120000 });
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

async function until(check, what, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(150);
  }
}

const fail = async (state, theme) => {
  await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
  throw new Error(`state "${state}" (${theme}) did not render; refusing to write (see debug-${state}--${theme}.png)`);
};

/** The table editor, cropped to the dock's width around it, in the given themes; `verify` must hold. */
async function shot(state, verify, { themes = LIGHT, pad = 12, mouse = true, scroll = true } = {}) {
  if (scroll)
    await tableEd.evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      let box = el.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      if (!box) return;
      // Below whatever sticks to the top of the Inspector's scroller (its header card), so the label shows.
      const stuck = [...box.querySelectorAll('*')]
        .filter((x) => getComputedStyle(x).position === 'sticky' && !x.closest('.table-editor'))
        .reduce((m, x) => Math.max(m, x.getBoundingClientRect().bottom), box.getBoundingClientRect().top);
      const gap = stuck + 24 - el.getBoundingClientRect().top;
      if (gap > 0) box.scrollTop -= gap;
    });
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(260);
    if (mouse) await win.mouse.move(2, 1390);
    await pause(120);
    if (!(await verify().catch(() => false))) await fail(state, theme);
    const dock = await win.locator('.dock').boundingBox();
    const box = await tableEd.boundingBox();
    if (!dock || !box) await fail(state, theme);
    const top = Math.max(dock.y, box.y - pad);
    const bottom = Math.min(dock.y + dock.height, box.y + box.height + pad);
    const path = join(OUT, `table-${state}--${theme}.png`);
    await win.screenshot({ path, clip: { x: dock.x, y: top, width: dock.width, height: bottom - top } });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await pause(100);
}

/** The open dialog, cropped to itself, in the given themes; `verify` must hold. */
async function dialogShot(state, verify, { themes = LIGHT } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(260);
    if (!(await verify().catch(() => false))) await fail(state, theme);
    const box = await win.locator('.modal').boundingBox();
    if (!box) await fail(state, theme);
    const path = join(OUT, `table-${state}--${theme}.png`);
    await win.screenshot({ path, clip: { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 } });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await pause(100);
}

async function dockWidth(key) {
  await win.getByRole('separator', { name: 'Resize right panel' }).focus();
  await win.keyboard.press(key);
  await pause(500);
  await win.evaluate(() => document.activeElement?.blur());
}

// ---- The Business starter, with a Data table on its home page ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: false }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor', { timeout: 120000 });
await frame.locator('h1').first().waitFor({ timeout: 180000 });
await pause(1500);
await showRightPanel(win, 'inspect');
await win.getByRole('button', { name: 'Insert', exact: true }).click();
await win.getByLabel('Search items to add').fill('table');
await until(
  async () => /^Data table/.test(await win.getByRole('listbox', { name: 'Results' }).getByRole('option').first().innerText()),
  'the Data table result'
);
await win.getByLabel('Search items to add').press('Enter');
await win.locator('#dock-panel-inspect .insp-name h3', { hasText: 'Data table' }).waitFor({ timeout: 30000 });
const tableEd = win.locator('#dock-panel-inspect [data-table="table"]');
await tableEd.waitFor({ timeout: 15000 });

/** Put a table in the project through the same edit the Inspector sends; `aligns` sets columns' alignments. */
async function setTable(columns, rows, aligns = {}) {
  const value = {
    columns: columns.map((label, i) => ({ id: `col_c${i}`, label, ...(aligns[i] ? { align: aligns[i] } : {}) })),
    rows: rows.map((cells, r) => ({ id: `row_r${r}`, cells: Object.fromEntries(cells.map((text, i) => [`col_c${i}`, text])) }))
  };
  await win.evaluate(async (v) => {
    const s = await window.builder.project.snapshot();
    for (const page of Object.values(s.state.pages)) {
      const node = Object.values(page.nodes).find(
        (n) => n.kind === 'instance' && s.state.components[n.definitionId]?.componentId === 'data.table'
      );
      if (!node) continue;
      const r = await window.builder.project.apply(
        { operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: page.id }, nodeId: node.id, prop: 'table', value: v }] },
        { label: 'Seed table' }
      );
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return;
    }
    throw new Error('no data table on any page');
  }, value);
  const count = `${columns.length} column${columns.length === 1 ? '' : 's'} · ${rows.length} row${rows.length === 1 ? '' : 's'}`;
  await until(async () => (await tableEd.locator('.insp-count').first().innerText()).trim() === count, `the table to show ${count}`);
  await pause(300);
}
const shows = (text) => async () => (await tableEd.isVisible()) && (await tableEd.innerText()).includes(text);
const rowHead = (i) => tableEd.locator('.list-editor-head button.title').nth(i);
const openRow = async (i) => {
  if ((await rowHead(i).getAttribute('aria-expanded')) !== 'true') await rowHead(i).click();
  await until(async () => (await rowHead(i).getAttribute('aria-expanded')) === 'true', `row ${i + 1} to open`);
  await pause(200);
};
const closeRows = async () => {
  const n = await tableEd.locator('.list-editor-head button.title[aria-expanded="true"]').count();
  if (n) await tableEd.locator('.list-editor-head button.title[aria-expanded="true"]').first().click();
  await win.evaluate(() => document.activeElement?.blur());
  await pause(200);
};

const PLANS = ['Plan', 'Pages', 'Support', 'Price'];
const PLAN_ROWS = [
  ['Starter', '5', 'Email', '$19'],
  ['Studio', '25', 'Email and chat', '$49'],
  ['Agency', 'Unlimited', 'Priority', '$129'],
  ['Enterprise', 'Unlimited', 'Dedicated manager', 'Ask us']
];

// 1. At rest: a pricing table, its prices set at the end.
await setTable(PLANS, PLAN_ROWS, { 3: 'end' });
await closeRows();
await shot('rest', shows('Enterprise'), { themes: BOTH });

// 2. Pointing at a row: its value is marked and its Remove shows.
await tableEd.locator('.table-grid-row').nth(1).locator('td').nth(1).hover();
await shot('row-hover', shows('Studio'), { mouse: false, scroll: false });

// 3. A row open, its fields below it.
await openRow(1);
await shot('row-open', async () => (await tableEd.getByLabel('Support', { exact: true }).inputValue()) === 'Email and chat', {
  themes: BOTH
});
await closeRows();

// 4. Long column names and values, with an untitled row, the first row open.
await setTable(
  ['Workshop or course name as printed in the brochure', 'Who it suits best', 'Starts'],
  [
    [
      'Wheel throwing for complete beginners, including all clay, glazes and two firings',
      'Anyone who has never touched clay before',
      'Monday 18:30'
    ],
    ['Hand building', 'Returning students', 'Wednesday 18:30'],
    ['', 'To be confirmed', '']
  ]
);
await shot('long-text', shows('Wheel throwing'));
await openRow(0);
await shot('long-text-open', shows('two firings'));
await closeRows();

// 5. Wide: eight columns, at rest, scrolled sideways, then a row open in it.
const WEEKS = ['Week', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
await setTable(WEEKS, [
  ['1', 'Clay prep', 'Wedging', 'Centering', 'Pulling', 'Trimming', 'Open studio', 'Closed'],
  ['2', 'Bowls', 'Cylinders', 'Handles', 'Lids', 'Trimming', 'Open studio', 'Closed'],
  ['3', 'Glazing', 'Glazing', 'Firing', 'Firing', 'Review', 'Open studio', 'Closed']
]);
await tableEd.locator('.table-grid-scroll').evaluate((el) => (el.scrollLeft = 0));
await shot('wide', async () => (await tableEd.locator('.table-grid-frame.is-wide').count()) === 1);
await tableEd.locator('.table-grid-scroll').evaluate((el) => (el.scrollLeft = 220));
await shot('wide-scrolled', async () => (await tableEd.locator('.table-grid-frame.more-left').count()) === 1);
await tableEd.locator('.table-grid-scroll').evaluate((el) => (el.scrollLeft = 0));
await openRow(1);
await shot('wide-open', shows('Cylinders'));
await closeRows();

// 6. Empty: columns and no rows.
await setTable(['Day', 'Workshop', 'Start time'], []);
await shot('empty', shows('0 rows'), { themes: BOTH });

// 7. One column: it can't be removed.
await setTable(['Opening hours'], [['Monday to Friday, 9 to 5'], ['Saturday, 10 to 2']]);
await shot('one-column', shows('at least one column'));

// 7b. Tall: more rows than the frame holds, scrolled in it, with the way to the columns in the Rows heading.
await setTable(
  ['Date', 'Class', 'Places'],
  Array.from({ length: 24 }, (_, i) => [`${i + 1} March`, ['Wheel throwing', 'Hand building', 'Glazing'][i % 3], String(6 + (i % 4))])
);
await closeRows();
await shot('tall', async () => (await tableEd.getByRole('button', { name: 'Go to columns' }).count()) === 1);

// 8. The narrowest Inspector: the pricing table at rest and with a row open.
await setTable(PLANS, PLAN_ROWS, { 3: 'end' });
await dockWidth('Home');
await closeRows();
await shot('narrow', shows('Enterprise'));
await openRow(2);
await shot('narrow-open', async () => (await tableEd.getByLabel('Support', { exact: true }).inputValue()) === 'Priority');
await closeRows();
await win
  .locator('.resizer[aria-label="Resize right panel"]')
  .dblclick()
  .catch(() => {});
await pause(500);

// ---- The Import rows dialog ----
const openImport = async () => {
  await tableEd.getByRole('button', { name: 'Import rows…' }).click();
  await win.locator('.modal').waitFor({ timeout: 10000 });
  await pause(300);
};
const closeImport = async () => {
  await win.locator('.modal').getByRole('button', { name: 'Cancel' }).click();
  await win.locator('.modal').waitFor({ state: 'detached', timeout: 10000 });
  await pause(200);
};
const paste = async (text) => {
  await win.getByTestId('table-import-text').fill(text);
  await pause(350);
};
const dialogShows = (text) => async () => (await win.locator('.modal').innerText()).includes(text);

// 9. Just opened, nothing pasted.
await openImport();
await dialogShot('import-empty', async () => (await win.getByTestId('table-import-text').inputValue()) === '');

// 10. Spreadsheet cells pasted with a header row: the preview, adding after the rows here.
await paste('Plan\tPages\tSupport\tPrice\nFreelancer\t10\tEmail\t$29\nNonprofit\t25\tEmail and chat\t$25');
await dialogShot('import-pasted', dialogShows('Freelancer'), { themes: BOTH });

// 10b. Added under a header that names some of the columns in another order: each value goes where its name says.
await paste('Price\tPlan\tPages\n$29\tFreelancer\t10\n$25\tNonprofit\t25');
await dialogShot('import-reordered', dialogShows('is left empty'));

// 11. Replacing the rows with a file's worth that names a different column: what goes is said first.
await paste(['Plan,Pages,Price', ...Array.from({ length: 9 }, (_, i) => `Tier ${i + 1},${(i + 1) * 5},$${(i + 1) * 10}`)].join('\n'));
await win.getByTestId('table-import-replace').check();
await pause(300);
await dialogShot('import-replace', dialogShows('First 5 of 9 rows'));

// 12. A row with too many cells: the problem, and nothing to import.
await win.locator('.modal input[type="radio"]').first().check();
await paste('Plan\tPages\tSupport\tPrice\nFreelancer\t10\tEmail\t$29\t(monthly)\textra');
await dialogShot(
  'import-problem',
  async () => (await win.getByTestId('table-import-problem').isVisible()) && (await win.getByTestId('table-import-confirm').isDisabled())
);

// 13. No header row: values pasted straight in, wider than the dialog.
await paste(
  [
    'Wheel throwing for complete beginners, including all clay, glazes and two firings\tAnyone who has never touched clay before\tMonday 18:30\t$240',
    'Hand building\tReturning students\tWednesday 18:30\t$180'
  ].join('\n')
);
await dialogShot('import-no-header', dialogShows('Hand building'));

// 13b. Values too long for two lines of the preview, shown whole.
await paste(
  [
    'Wheel throwing for complete beginners: six evenings at the wheel, all clay and glazes, two firings, tea and biscuits, and a take-home set of four mugs, bowls or whatever you throw best, glazed in the colours you choose on the last night\tAnyone who has never touched clay before, or who tried once at school and would like a second go with someone patient beside them\tMonday 18:30\t$240',
    'Hand building\tReturning students\tWednesday 18:30\t$180'
  ].join('\n')
);
await win.getByRole('button', { name: 'Show whole values' }).click();
await pause(300);
await dialogShot(
  'import-whole',
  async () => (await win.getByRole('button', { name: 'Show whole values' }).getAttribute('aria-pressed')) === 'true'
);

// 13c. Comma-separated, with one line that has no comma: read split, said so, and the short line named.
await paste('Freelancer,10,Email,$29\nNonprofit\nAgency,Unlimited,Priority,$129');
await dialogShot('import-guessed', dialogShows('some lines have no comma'));
await closeImport();

// 14. The import button in the narrowest Inspector, on an empty table.
await setTable(['Day', 'Workshop', 'Start time'], []);
await dockWidth('Home');
await shot('narrow-empty', shows('0 rows'));
await win
  .locator('.resizer[aria-label="Resize right panel"]')
  .dblclick()
  .catch(() => {});
await pause(400);

await app.close();
rmSync(WORK, { recursive: true, force: true });
if (errors.length) throw new Error(`page errors during capture:\n${errors.join('\n')}`);
const pngs = readdirSync(OUT).filter((f) => f.startsWith('table-') && f.endsWith('.png'));
if (pngs.length < written.length) throw new Error(`expected ${written.length} PNGs, found ${pngs.length}`);
console.log(`table editor capture: ${written.length} images in ${OUT}`);
