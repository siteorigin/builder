// Design capture for the first layout Studio makes for an entry's list (#6305): a list of simple values (viewing
// times, access notes) and a list of named rows (rooms, each with its size and a note), placed at the end of a
// collection's layout from the Insert panel with its defaults, as an author does. A Business site from the Foundation
// kit, its posts given the three lists through the app's own apply seam, each inserted from Insert's search, then the
// page shown with an entry holding all three, one with access notes alone, one with none, one with a single time and
// long translated notes, and one with many times; in the editor, in Preview at Desktop and at Phone. Opt-in only,
// never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/entry-value-lists.mjs
//
// Runs headless. Each capture is verified on screen after it settles; a state that did not render throws instead of
// writing a plausible-looking wrong image. Files are named `{state}--light.png`.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { _electron as electron } from 'playwright';
import { createProject, launchEnv } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('entry value lists capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-entry-lists-')));
const STRIP = '[data-testid="template-strip"]';
const SAMPLE = '[data-testid="template-sample"]';

const app = await electron.launch({ args: ['.'], env: launchEnv(WORK), timeout: 90000 });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
const cdp = await win.context().newCDPSession(win);
await win.waitForSelector('.welcome', { timeout: 90000 });
const written = [];
const pause = (ms) => win.waitForTimeout(ms);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'light' }));
await win.emulateMedia({ colorScheme: 'light' });
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const apply = async (label, ...operations) => {
  const r = await win.evaluate(([ops, label]) => window.builder.project.apply({ operations: ops }, { label }), [operations, label]);
  if (!r?.ok) throw new Error(`${label} failed: ${JSON.stringify(r?.error)}`);
  await pause(600);
};

/** Capture the window, or the canvas's frame alone, once `check` holds. */
async function shot(state, check, { area = 'window' } = {}) {
  await win.mouse.move(2, 2);
  await pause(500);
  if (!(await check())) throw new Error(`state "${state}" did not render; refusing to write`);
  const vp = win.viewportSize();
  const box = area === 'frame' ? await win.locator('.frame-box').first().boundingBox() : { x: 0, y: 0, width: vp.width, height: vp.height };
  if (!box) throw new Error(`state "${state}": no frame to capture`);
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: box.x, y: box.y, width: Math.min(box.width, vp.width - box.x), height: Math.min(box.height, vp.height - box.y), scale: 1 }
  });
  const path = join(OUT, `${state}--light.png`);
  writeFileSync(path, Buffer.from(data, 'base64'));
  written.push(path);
  console.log('wrote', path);
}

// ---- A Business site with its sample photos ----
const frame = await createProject(win, {
  name: 'Grove Appointments',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: true
});
await pause(1500);
// Its posts, started as an author starts them, from Content.
await win.locator('.rail [aria-label="Content"]').click();
await win.locator('.post-writer [data-starter="posts"]').click();
for (const end = Date.now() + 30000; !(await snapshot()).state.collections?.posts; await pause(300))
  if (Date.now() > end) throw new Error('the posts collection never appeared');
let { state } = await snapshot();
const collectionId = 'posts';
// The kit's sample room photos, one on each home.
const rooms = Object.values(state.assets?.assets ?? {})
  .filter((a) => a.kind === 'image' && a.file && !/portrait|logo/i.test(a.name ?? ''))
  .map((a) => a.id);
// Five homes to let, each its own entry, as the issue's letting agent has them.
const HOMES = ['Chapel View', 'Dairy Lane', 'North Loft', 'The Print Room', 'Canal Wharf'];
await apply(
  'Five homes',
  ...HOMES.map((title, i) => ({
    type: 'entry.create',
    collectionId,
    entryId: `en_home${i}`,
    title,
    draft: false,
    excerpt: `${title}: a furnished home to let near Maple Grove, ready for viewings this week.`,
    ...(rooms.length ? { featuredImage: rooms[i % rooms.length] } : {}),
    body: [
      'A quiet, light-filled home a short walk from the canal, with storage in every room and a kitchen that seats four.',
      'Viewings run with a member of the letting team. Arrive a few minutes early and we will walk you through the building.'
    ]
  }))
);
({ state } = await snapshot());
const collection = state.collections[collectionId];
const entries = HOMES.map((_, i) => collection.entries[`en_home${i}`]);
if (entries.some((e) => !e)) throw new Error(`creating the homes in ${collectionId} failed`);
const [full, notesOnly, none, translated, many] = entries;

// ---- Three lists on the collection: two of simple values (as a WordPress import makes them) and one of named rows ----
const value = (label) => ({
  type: 'list',
  label,
  itemLabel: label,
  titleField: 'value',
  fields: { value: { type: 'string', label: 'Value' } },
  default: []
});
await apply('Three lists', {
  type: 'collection.update',
  collectionId,
  fields: {
    ...(collection.settings.fields ?? {}),
    viewingSlot: value('Viewing slot'),
    accessNotes: value('Access notes'),
    rooms: {
      type: 'list',
      label: 'Rooms',
      itemLabel: 'Room',
      titleField: 'name',
      fields: {
        name: { type: 'string', label: 'Name' },
        size: { type: 'string', label: 'Size' },
        note: { type: 'string', label: 'Note' }
      },
      default: []
    }
  }
});
const rows = (prefix, values) => values.map((v, i) => ({ id: `i_${prefix}${i}`, value: v }));
const valuesOf = (e) => ({ ...(collection.entries[e.id].values ?? {}) });
await apply(
  'Rows on five entries',
  {
    type: 'entry.update',
    collectionId,
    entryId: full.id,
    values: {
      ...valuesOf(full),
      viewingSlot: rows('s', ['Tue 09:30', 'Fri 15:00', 'Sat 11:45']),
      accessNotes: rows('a', ['Approach from Canal Side', 'Ring for Eddie Lane']),
      rooms: [
        { id: 'i_r0', name: 'Front bedroom', size: '3.6 × 3.1 m', note: 'Bay window onto the canal' },
        { id: 'i_r1', name: 'Kitchen', size: '4.2 × 2.8 m' }
      ]
    }
  },
  {
    type: 'entry.update',
    collectionId,
    entryId: notesOnly.id,
    values: { ...valuesOf(notesOnly), accessNotes: rows('a', ['Approach from Canal Side', 'Ring for Eddie Lane']) }
  },
  {
    type: 'entry.update',
    collectionId,
    entryId: translated.id,
    values: {
      ...valuesOf(translated),
      viewingSlot: rows('s', ['Do 18:15']),
      accessNotes: rows('a', [
        'Bitte nutzen Sie den Hintereingang über den Innenhof an der Kanalseite, nicht den Haupteingang.',
        'Klingeln Sie bei der Hausverwaltung, wenn niemand am vereinbarten Treffpunkt wartet.'
      ])
    }
  },
  {
    type: 'entry.update',
    collectionId,
    entryId: many.id,
    values: {
      ...valuesOf(many),
      viewingSlot: rows('s', [
        'Mon 09:00',
        'Mon 12:30',
        'Tue 09:30',
        'Wed 17:45',
        'Thu 10:15',
        'Fri 15:00',
        'Sat 11:45',
        'Sat 14:00',
        'Sun 10:30'
      ])
    }
  }
);
console.log('collection', collectionId, 'entries', entries.map((e) => `${e.id}:${e.title}`).join(', '));

// ---- The collection's layout, opened as an author does, shown with the entry holding all three ----
const pagesButton = win.locator('.rail [aria-label="Pages"]');
if ((await pagesButton.getAttribute('aria-pressed')) !== 'true') await pagesButton.click();
await pause(300);
await win.locator(`[data-testid="edit-layout-${collectionId}"]`).click();
await win.locator(STRIP).waitFor({ timeout: 20000 });
async function showWith(entry) {
  await win.locator(SAMPLE).first().selectOption(entry.id);
  const end = Date.now() + 40000;
  while (
    (await win
      .locator(STRIP)
      .getAttribute('aria-busy')
      .catch(() => 'true')) === 'true'
  ) {
    if (Date.now() > end) throw new Error('the layout never finished opening');
    await pause(200);
  }
  await frame.getByText(entry.title, { exact: true }).first().waitFor({ timeout: 30000 });
  await pause(1500);
}
await showWith(full);

// ---- Each list inserted from Insert's search with its defaults, nothing selected, as the issue does ----
const insertButton = win.locator('.rail [aria-label="Insert"]');
// Nothing selected, without Escape (which leaves the layout): a click on the canvas's margin, beside the page.
const clearSelection = async () => {
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const box = await win.locator('.canvas-scroll').boundingBox();
  await win.mouse.click(box.x + 8, box.y + box.height - 8);
  await pause(500);
};
// Only the first starts from nothing selected. The second goes in right after it, with the row that insert selected
// still selected, as an author adding several lists does; the third with the first list picked on the canvas (a click
// on one of its rows, which selects its whole block). Neither may land inside the first list.
await clearSelection();
for (const name of ['Viewing slot rows', 'Access notes rows', 'Rooms rows']) {
  if (name === 'Rooms rows') {
    await frame.getByText('Fri 15:00', { exact: true }).first().dispatchEvent('click');
    await pause(800);
  }
  if ((await insertButton.getAttribute('aria-pressed')) !== 'true') await insertButton.click();
  await pause(400);
  const panel = win.locator('.side-panel-view:not([hidden])');
  await panel.getByRole('searchbox').or(panel.locator('.search input')).first().fill('rows');
  await pause(500);
  const item = panel.locator('button, [role="option"], [role="button"]', { hasText: name }).first();
  if (!(await item.isVisible().catch(() => false))) {
    console.log('insert panel shows:', (await panel.innerText()).slice(0, 1500));
    await win.screenshot({ path: join(OUT, `debug-insert.png`) });
  }
  await item.click();
  await pause(1500);
}
({ state } = await snapshot());
const tree = state.collections[collectionId].settings.template;
const describe = (id, depth) => {
  const n = tree.nodes[id];
  console.log(
    `${'  '.repeat(depth)}${n.kind} ${n.tag ?? n.primitive ?? n.componentId ?? ''} "${n.name ?? ''}" ${JSON.stringify(n.text ?? '')} ${JSON.stringify(n.styles ?? {})}`
  );
  for (const c of n.children ?? []) describe(c, depth + 1);
  for (const ids of Object.values(n.slots ?? {})) for (const c of ids) describe(c, depth + 1);
};
for (const id of tree.rootIds) describe(id, 0);
// Each list is its own block on the layout's top level, never inside the list inserted before it.
const blocks = tree.rootIds.map((id) => tree.nodes[id].name);
for (const name of ['Viewing slot', 'Access notes', 'Rooms'])
  if (!blocks.includes(name)) throw new Error(`"${name}" is not a top-level block: ${JSON.stringify(blocks)}`);
await clearSelection();

/** `text` is on the page and inside the canvas's view, not merely in the document. */
const visible = (text) => () =>
  frame
    .locator('body')
    .evaluate((body, t) => {
      const el = [...body.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent?.trim() === t);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.bottom > 0 && r.top < window.innerHeight && r.left >= 0 && r.right <= window.innerWidth;
    }, text)
    .catch(() => false);
/** The page reflows: nothing wider than the canvas, so it never scrolls sideways (WCAG 1.4.10). */
const reflows = () =>
  frame
    .locator('body')
    .evaluate((body) => body.ownerDocument.scrollingElement.scrollWidth <= window.innerWidth)
    .catch(() => false);
const all =
  (...checks) =>
  async () => {
    for (const c of checks) if (!(await c())) return false;
    return true;
  };
/** Scroll the page so `text` sits a third of the way down the canvas, or the page to its end when there is none. */
async function scrollTo(text) {
  await frame.locator('body').evaluate((body, t) => {
    const el = t && [...body.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent?.trim() === t);
    const doc = body.ownerDocument.scrollingElement;
    if (el) doc.scrollTo({ top: el.getBoundingClientRect().top + doc.scrollTop - window.innerHeight / 3, behavior: 'instant' });
    else {
      const footer = body.querySelector('footer');
      doc.scrollTo({
        top: (footer ? footer.getBoundingClientRect().top + doc.scrollTop : doc.scrollHeight) - window.innerHeight * 0.8,
        behavior: 'instant'
      });
    }
  }, text);
  await pause(700);
}
const device = (name) => win.locator(`.toolbar .segmented[aria-label="Preview width"] [role="radio"][aria-label="${name}"]`);
const mode = (name) => win.locator(`.toolbar .segmented[aria-label="Mode"] [role="radio"]`, { hasText: name }).first();
/** None of `texts` is anywhere on the page, in view or not. */
const absent =
  (...texts) =>
  () =>
    frame
      .locator('body')
      .evaluate(
        (body, ts) => !ts.some((t) => [...body.querySelectorAll('*')].some((e) => e.children.length === 0 && e.textContent?.trim() === t)),
        texts
      )
      .catch(() => false);

// 1. The editor: the layout with all three lists, nothing selected, the lists in view.
await scrollTo('Tue 09:30');
await shot('edit', async () => (await visible('Tue 09:30')()) && (await win.locator(STRIP).isVisible()));
// 1b. A value of the first list selected, as an author designing a row does.
await frame.getByText('Fri 15:00', { exact: true }).first().dispatchEvent('click');
await win.locator('.ov-chip').first().waitFor({ timeout: 8000 });
await pause(800);
await shot('edit-selected', async () => (await win.locator('.ov-chip').first().isVisible()) && (await visible('Fri 15:00')()));
await clearSelection();

// 2. Preview, Desktop, then Phone: the entry with all three.
await mode('Preview').click();
await pause(1200);
await device('Desktop').click();
await pause(1200);
await scrollTo('Tue 09:30');
await shot('desktop-full', visible('Tue 09:30'), { area: 'frame' });
await scrollTo('Approach from Canal Side');
await shot('desktop-full-lower', visible('Kitchen'), { area: 'frame' });
await device('Phone').click();
await pause(1500);
await scrollTo('Tue 09:30');
await shot('phone-full', all(visible('Tue 09:30'), reflows), { area: 'frame' });
await scrollTo('Ring for Eddie Lane');
await shot('phone-full-lower', all(visible('Ring for Eddie Lane'), reflows), { area: 'frame' });

// 3. Access notes alone, at Desktop and at Phone.
await mode('Edit').click();
await pause(800);
await showWith(notesOnly);
await mode('Preview').click();
await pause(1200);
await device('Desktop').click();
await pause(1200);
await scrollTo('Approach from Canal Side');
await shot('desktop-notes-only', async () => (await visible('Approach from Canal Side')()) && (await absent('Tue 09:30')()), {
  area: 'frame'
});
await device('Phone').click();
await pause(1500);
await scrollTo('Approach from Canal Side');
await shot('phone-notes-only', all(visible('Approach from Canal Side'), reflows), { area: 'frame' });

// 4. An entry with none: no lists, no blank band before the footer.
await mode('Edit').click();
await pause(800);
await showWith(none);
await mode('Preview').click();
await pause(1200);
await device('Desktop').click();
await pause(1200);
await scrollTo(null);
await shot('desktop-none', absent('Tue 09:30', 'Approach from Canal Side', 'Viewing slot', 'Access notes'), { area: 'frame' });

// 5. One time and long translated notes, at Desktop and at Phone.
await mode('Edit').click();
await pause(800);
await showWith(translated);
await mode('Preview').click();
await pause(1200);
await device('Desktop').click();
await pause(1200);
await scrollTo('Do 18:15');
await shot('desktop-translated', visible('Do 18:15'), { area: 'frame' });
await device('Phone').click();
await pause(1500);
await scrollTo('Do 18:15');
await shot('phone-translated', all(visible('Do 18:15'), reflows), { area: 'frame' });
// At 320 px, the narrowest width a page must reflow at, the long notes still wrap inside the page.
await win.locator('.width-input').fill('320');
await win.locator('.width-input').press('Enter');
await pause(1500);
await scrollTo('Do 18:15');
await shot('w320-translated', all(visible('Do 18:15'), reflows), { area: 'frame' });

// 6. Many times, at Desktop and at Phone.
await mode('Edit').click();
await pause(800);
await showWith(many);
await mode('Preview').click();
await pause(1200);
await device('Desktop').click();
await pause(1200);
await scrollTo('Mon 09:00');
await shot('desktop-many', visible('Mon 09:00'), { area: 'frame' });
await device('Phone').click();
await pause(1500);
await scrollTo('Mon 09:00');
await shot('phone-many', all(visible('Mon 09:00'), reflows), { area: 'frame' });

await app.close();
rmSync(WORK, { recursive: true, force: true });
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
for (const p of written) if (!files.includes(p.split('/').pop())) throw new Error(`missing capture ${p}`);
if (errors.length) console.log('page errors:', errors);
console.log(`entry value lists capture: ${written.length} images in ${OUT}`);
