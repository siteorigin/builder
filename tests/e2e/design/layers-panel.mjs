// Design capture harness for the Layers panel (left sidebar, Layers tab). Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/layers-panel.mjs
//
// It opens the business starter, then seeds the home page through the app's own edit seam
// (window.builder.project.apply) with a deeply nested section, a long layer name, a hidden layer and a
// project-made component, so every row treatment the panel has is on screen. Each state is verified
// after it settles; a state that did not render throws instead of writing a wrong image. Files are
// `{state}--{theme}.png`, clipped to the rail, the sidebar and the edge of the canvas.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openInspector } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('layers design capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// Defaults to a folder under the OS temp folder; set DESIGN_CAPTURE_DIR to keep the images elsewhere.
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'layers-panel');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-layers-')));
const THEMES = ['light', 'dark'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.welcome');
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/**
 * Capture a state per theme. `prepare` runs after the theme is set (hover, a drag, a focus), and
 * `check` must be visible at the moment of capture. The image is clipped to the rail, the sidebar and
 * a strip of canvas, so the panel is legible and its link to the canvas selection still shows.
 */
async function shot(state, check, { themes = THEMES, prepare, canvas = 300 } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (prepare) await prepare();
    else {
      await win.mouse.move(1430, 890);
      await pause(150);
    }
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const box = await win.locator('.side-panel').boundingBox();
    if (!box) throw new Error(`state "${state}": the sidebar is not on screen`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: { x: 0, y: 0, width: Math.round(box.x + box.width + canvas), height: 900 } });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

// ---- Project, seeded through the edit seam ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });

const seeded = await win.evaluate(async () => {
  const api = window.builder.project;
  const snap = await api.snapshot();
  const st = snap.state;
  const home = Object.values(st.pages).find((p) => p.route === '/') ?? Object.values(st.pages)[0];
  const owner = { kind: 'page', id: home.id };
  const apply = async (ops, label) => {
    const r = await api.apply({ operations: ops }, { label });
    if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
    return r.results ?? [];
  };
  const one = async (op, label) => (await apply([{ owner, ...op }], label))[0]?.nodeId;
  // A blank section after the hero, nested six levels deep, with a long name on one container.
  const section = await one({ type: 'node.insert', componentId: 'layout.section', index: 1 }, 'Seed section');
  await one({ type: 'node.rename', nodeId: section, name: 'Spring 2026 renovation showcase for the Harbour Lane studio' }, 'Name');
  const wrap = await one({ type: 'node.insert', parentId: section, slot: 'content', primitive: 'container' }, 'Seed container');
  await one({ type: 'node.rename', nodeId: wrap, name: 'Project gallery wrapper' }, 'Name');
  await one({ type: 'node.insert', parentId: wrap, primitive: 'heading', text: 'Recent work' }, 'Seed heading');
  const row = await one({ type: 'node.insert', parentId: wrap, primitive: 'row' }, 'Seed row');
  const grid = await one({ type: 'node.insert', parentId: row, primitive: 'grid' }, 'Seed grid');
  const stack = await one({ type: 'node.insert', parentId: grid, primitive: 'stack' }, 'Seed stack');
  await one({ type: 'node.rename', nodeId: stack, name: 'Kitchen and dining room before-and-after card' }, 'Name');
  await one({ type: 'node.insert', parentId: stack, primitive: 'image' }, 'Seed image');
  const caption = await one(
    { type: 'node.insert', parentId: stack, primitive: 'paragraph', text: 'Timber cabinets, stone worktop.' },
    'Seed caption'
  );
  await one({ type: 'node.insert', parentId: stack, primitive: 'button', text: 'See the project' }, 'Seed button');
  await one({ type: 'node.setStyle', nodeId: caption, scope: 'base', property: 'hidden', value: true }, 'Hide caption').catch(() => null);
  const second = await one({ type: 'node.insert', parentId: grid, primitive: 'stack' }, 'Seed stack 2');
  await one({ type: 'node.insert', parentId: second, primitive: 'image' }, 'Seed image 2');
  // Visibility that differs by screen size: the grid goes on phones (so its contents are hidden by it there), and
  // the second card goes on tablets.
  await one({ type: 'node.setStyle', nodeId: grid, scope: 'phone', property: 'hidden', value: true }, 'Hide grid on phone');
  await one({ type: 'node.setStyle', nodeId: second, scope: 'tablet', property: 'hidden', value: true }, 'Hide card on tablet');
  // A component with two slots, last on the page, for the drop that names which slot it goes into.
  const split = await one({ type: 'node.insert', componentId: 'layout.split' }, 'Seed split');
  if (split) await one({ type: 'node.rename', nodeId: split, name: 'Article beside the newsletter sign-up' }, 'Name');
  // A component made in this project ("Custom").
  const cta = await one({ type: 'node.insert', parentId: wrap, primitive: 'row' }, 'Seed cta');
  await one({ type: 'node.insert', parentId: cta, primitive: 'button', text: 'Book a consultation' }, 'Seed cta button');
  let custom = null;
  try {
    custom = await one({ type: 'component.createFromNode', nodeId: cta, name: 'Booking call-out' }, 'Make component');
  } catch (e) {
    custom = 'skipped: ' + String(e).slice(0, 120);
  }
  // The lists the multi-select states pick from, as the project has them after seeding.
  const now = (await api.snapshot()).state.pages[home.id];
  return { home: home.id, section, wrap, row, grid, stack, caption, custom, roots: now.rootIds, wrapKids: now.nodes[wrap].children };
});
if (seeded.roots.length < 5 || seeded.wrapKids.length < 3)
  throw new Error(`seed is too small for the multi-select states: ${seeded.roots.length} sections, ${seeded.wrapKids.length} children`);
console.log('seeded', JSON.stringify(seeded));
await pause(2500);

const rail = (name) => win.locator(`.rail [aria-label="${name}"]`);
const openRail = async (name) => {
  if ((await rail(name).getAttribute('aria-pressed')) !== 'true') await rail(name).click();
  // A pointer user's click leaves no focus ring; drop the rail button's focus so captures show the panel at rest.
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(300);
};
const row = (text) => win.locator('[role="tree"][aria-label="Layers"] [role="treeitem"]', { hasText: text }).first();
const nodeRow = (id) => win.locator(`[role="tree"][aria-label="Layers"] [role="treeitem"][data-node="${id}"]`);
const toastGone = () =>
  win
    .locator('.toast')
    .first()
    .waitFor({ state: 'hidden', timeout: 15000 })
    .catch(() => {});
const previewAt = async (size) => {
  await win.locator('.toolbar').getByRole('radio', { name: size, exact: true }).click();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(500);
};
/** Drag the sidebar's edge by `dx` pixels (-60 takes the default width to its 200px minimum). */
const resizeSidebar = async (dx) => {
  const handle = win.locator('.seam.left .resizer');
  const b = await handle.boundingBox();
  if (!b) throw new Error('the sidebar resizer is not on screen');
  await win.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await win.mouse.down();
  await win.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2, { steps: 6 });
  await win.mouse.up();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(300);
};
const expand = async (text) => {
  const r = row(text);
  if ((await r.getAttribute('aria-expanded')) === 'false') await r.locator('.tree-toggle').click();
  await pause(150);
};
/** Close every open menu. A follow-on menu (Move into…) can need more than one Escape: a tooltip takes the first. */
const closeMenus = async () => {
  for (
    let i = 0;
    i < 4 &&
    (await win
      .locator('.menu')
      .first()
      .isVisible()
      .catch(() => false));
    i++
  ) {
    await win.keyboard.press('Escape');
    await pause(150);
  }
  if (
    await win
      .locator('.menu')
      .first()
      .isVisible()
      .catch(() => false)
  )
    throw new Error('a menu would not close');
};
const clearSelection = async () => {
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');
  await pause(300);
};

// 1. Rest: the page's outline, nothing selected, every branch closed.
await openRail('Layers');
await win.locator('[role="tree"][aria-label="Layers"]').waitFor();
await clearSelection();
await shot('layers-rest', '[role="tree"][aria-label="Layers"] [role="treeitem"]');

// 2. A section selected, another row hovered (its actions showing).
await row('Services grid').click();
await pause(500);
await shot('layers-selected-hover', '[role="tree"][aria-label="Layers"] [aria-selected="true"]', {
  prepare: async () => {
    await row('Logo strip').hover();
    await pause(200);
  }
});

// 3. A component instance opened, one of its parts selected.
await expand('Services grid');
await row('Card title').click();
await pause(600);
await shot('layers-part-selected', '[role="tree"][aria-label="Layers"] [aria-selected="true"]');
await row('Services grid').locator('.tree-toggle').click();
await pause(200);

// 4. Deep nesting: the seeded section opened to its deepest layer, which is selected; long names,
//    a hidden layer and a project component are all on screen.
await expand('Spring 2026');
await expand('Project gallery wrapper');
await expand('Row');
await expand('Grid');
await expand('Kitchen and dining');
await row('Button')
  .click()
  .catch(() => {});
await win
  .locator('[role="tree"][aria-label="Layers"] [role="treeitem"]', { hasText: 'See the project' })
  .first()
  .click()
  .catch(() => {});
await pause(600);
await shot('layers-deep', '[role="tree"][aria-label="Layers"] [aria-selected="true"]');

// 4b. The same at the narrowest sidebar (200px): the resizer dragged 60px to the left, then back.
await resizeSidebar(-60);
await shot('layers-deep-narrow', '[role="tree"][aria-label="Layers"] [aria-selected="true"]', { themes: ['light'] });
await resizeSidebar(60);

// 5. Keyboard focus moved off the selection without changing it (Cmd/Ctrl+↑ twice): the focus ring on an unselected
//    row, the selection where it was, and the focused row's full name if it is cut short.
await shot('layers-keyboard-focus', '[role="tree"][aria-label="Layers"] [role="treeitem"][aria-selected="false"]:focus', {
  // Menus and the peek open beside the sidebar: a wider strip of canvas keeps them whole.
  canvas: 440,
  themes: ['light'],
  prepare: async () => {
    await win.locator('[role="tree"][aria-label="Layers"] [aria-selected="true"]').first().focus();
    await win.keyboard.press('ControlOrMeta+ArrowUp');
    await win.keyboard.press('ControlOrMeta+ArrowUp');
    await win.keyboard.press('ControlOrMeta+ArrowUp');
    await pause(300);
  }
});

// 6. The shared header selected (green, shared across pages).
await clearSelection();
await row('Header')
  .click()
  .catch(async () => {
    await win.locator('[role="tree"][aria-label="Layers"] [role="treeitem"]').first().click();
  });
await pause(500);
await shot('layers-shell-selected', '[role="tree"][aria-label="Layers"] [aria-selected="true"]');

// 7. Row options menu, from the hover button.
await shot('layers-row-menu', '.menu', {
  // Menus and the peek open beside the sidebar: a wider strip of canvas keeps them whole.
  canvas: 440,
  themes: ['light'],
  prepare: async () => {
    const r = row('Services grid');
    await r.hover();
    await r.locator('.actions button').click();
    await pause(300);
  }
});
await closeMenus();

// 8. Inline rename.
await row('Logo strip').dblclick();
await pause(300);
await shot('layers-rename', '[role="tree"][aria-label="Layers"] input', { themes: ['light'], prepare: async () => {} });
await win.keyboard.press('Escape');
await pause(300);

// 9. Dragging: a section held over another, first between rows, then into a container.
async function dragOver(source, target, rel) {
  const src = typeof source === 'string' ? row(source) : source;
  const dst = typeof target === 'string' ? row(target) : target;
  const dt = await win.evaluateHandle(() => new DataTransfer());
  await src.dispatchEvent('dragstart', { dataTransfer: dt });
  const b = await dst.boundingBox();
  await dst.dispatchEvent('dragover', { dataTransfer: dt, clientX: b.x + 60, clientY: b.y + b.height * rel });
  await pause(200);
  return { src, dst, dt };
}
async function dragEnd({ src, dst, dt }) {
  await dst.dispatchEvent('dragleave', { dataTransfer: dt });
  await src.dispatchEvent('dragend', { dataTransfer: dt });
  await pause(200);
}
{
  let d;
  await shot('layers-drag-between', '[role="tree"][aria-label="Layers"] .drop-before, [role="tree"][aria-label="Layers"] .drop-after', {
    themes: ['light'],
    prepare: async () => {
      d = await dragOver('Logo strip', 'Split hero', 0.1);
    }
  });
  await dragEnd(d);
  await shot(
    'layers-drag-into',
    '[role="tree"][aria-label="Layers"] [role="treeitem"][data-drop="inside"], [role="tree"][aria-label="Layers"] .drop-inside, [role="tree"][aria-label="Layers"] [role="treeitem"][style*="solid"]',
    {
      themes: ['light'],
      prepare: async () => {
        d = await dragOver('Logo strip', 'Spring 2026', 0.5);
      }
    }
  );
  await dragEnd(d);
  // Into a component with two slots: the slot it goes into is named on the ring's edge, not in the row.
  await shot('layers-drag-into-slot', '[role="tree"][aria-label="Layers"] .drop-inside', {
    themes: ['light'],
    prepare: async () => {
      await row('Article beside').scrollIntoViewIfNeeded();
      // A real drag moves no :hover; the pointer leaves the tree so none is left on a row from earlier states.
      await win.mouse.move(1430, 890);
      await pause(200);
      d = await dragOver('Logo strip', 'Article beside', 0.5);
    }
  });
  await dragEnd(d);
  await win.locator('#layers-view-tree').evaluate((el) => (el.scrollTop = 0));
  await shot('layers-drag-first', '[role="tree"][aria-label="Layers"] .drop-after', {
    themes: ['light'],
    prepare: async () => {
      d = await dragOver('Logo strip', 'Project gallery wrapper', 0.85);
    }
  });
  await dragEnd(d);
}

// 9b. Several layers selected together. Three sections by Shift-click, with the group's bar on show.
const PICKED = '.layers-picked';
// The bar's commands button: the labelled Actions button, or the bar's only button in older markup.
const groupActions = () => win.locator(`${PICKED} .layers-picked-actions, ${PICKED} button[title^="Commands"]`).first();
// Opens the group's menu, and waits for it.
const openGroupActions = async () => {
  await groupActions().click();
  await win.locator('.menu').first().waitFor({ timeout: 5000 });
};
const pickSections = async () => {
  await clearSelection();
  await nodeRow(seeded.roots[2]).click();
  await nodeRow(seeded.roots[4]).click({ modifiers: ['Shift'] });
  await pause(400);
  if ((await win.locator('[role="tree"][aria-label="Layers"] [aria-selected="true"]').count()) !== 3)
    throw new Error('three sections were not selected together');
};
await pickSections();
await shot('layers-multi-sections', PICKED);

// The group's commands, and its Move into… list (long, path-qualified destinations).
await shot('layers-multi-menu', '.menu', {
  // Menus and the peek open beside the sidebar: a wider strip of canvas keeps them whole.
  canvas: 440,
  themes: ['light', 'dark'],
  prepare: async () => {
    if (
      !(await win
        .locator('.menu')
        .first()
        .isVisible()
        .catch(() => false))
    )
      await openGroupActions();
    await pause(300);
  }
});
await closeMenus();
await shot('layers-multi-move-into', '.menu', {
  // Menus and the peek open beside the sidebar: a wider strip of canvas keeps them whole.
  canvas: 440,
  themes: ['light'],
  prepare: async () => {
    await openGroupActions();
    await pause(250);
    await win.getByRole('menuitem', { name: /Move into/ }).click();
    // The pointer leaves the bar, so no tooltip from where it was stays in the picture.
    await win.mouse.move(1430, 890);
    await pause(400);
  }
});
await closeMenus();

// The group's Move within list: every place in their own list they can be put together.
await shot('layers-multi-within', '.menu', {
  // Menus and the peek open beside the sidebar: a wider strip of canvas keeps them whole.
  canvas: 440,
  themes: ['light'],
  prepare: async () => {
    await openGroupActions();
    await pause(250);
    await win.getByRole('menuitem', { name: /Move within/ }).click();
    // The pointer leaves the bar, so no tooltip from where it was stays in the picture.
    await win.mouse.move(1430, 890);
    await pause(400);
  }
});
await closeMenus();

// Keyboard focus moved off the group without changing it (Cmd/Ctrl+↓), ready for Space. Checked with :focus, not
// :focus-visible: after a mouse pick Chromium does not count a modified key as keyboard use, and the image must show
// whether the row is marked anyway.
await pickSections();
await shot('layers-multi-focus', '[role="tree"][aria-label="Layers"] [role="treeitem"]:focus', {
  themes: ['light'],
  prepare: async () => {
    await nodeRow(seeded.roots[4]).focus();
    await win.keyboard.press('ControlOrMeta+ArrowDown');
    await pause(200);
  }
});

// The same group at the 200px minimum sidebar.
await pickSections();
await resizeSidebar(-60);
await shot('layers-multi-narrow', PICKED, { themes: ['light'] });
await resizeSidebar(60);

// A group nested inside a container, with the deep branch open around it.
await clearSelection();
await nodeRow(seeded.wrapKids[0]).click();
await nodeRow(seeded.wrapKids[seeded.wrapKids.length - 1]).click({ modifiers: ['Shift'] });
await pause(400);
await shot('layers-multi-nested', PICKED);

// A pick that can't join the group (a layer from another list) says why.
await toastGone();
await shot('layers-multi-refused', '.toast', {
  themes: ['light'],
  prepare: async () => {
    await nodeRow(seeded.roots[0]).click({ modifiers: ['ControlOrMeta'] });
    await pause(300);
  }
});
await toastGone();

// Dragging one of the group: whatever the panel does with it (a moving group, or a notice).
await pickSections();
{
  let d;
  await shot('layers-multi-drag', '.toast, [role="tree"][aria-label="Layers"] .layer-row[data-dragging]', {
    themes: ['light'],
    prepare: async () => {
      d = await dragOver(nodeRow(seeded.roots[3]), nodeRow(seeded.roots[0]), 0.1);
    }
  });
  await dragEnd(d);
  await toastGone();
}

// 9c. Visibility at a screen size: the preview at phone width, where the grid and everything in it are hidden.
await clearSelection();
await previewAt('Phone');
await nodeRow(seeded.grid).scrollIntoViewIfNeeded();
await shot('layers-visibility-phone', `[role="tree"][aria-label="Layers"] [data-node="${seeded.grid}"].is-hidden`);
// The same at the 200px minimum sidebar, where the size tags give up their words.
await resizeSidebar(-60);
await shot('layers-visibility-phone-narrow', `[role="tree"][aria-label="Layers"] [data-node="${seeded.grid}"].is-hidden`, {
  themes: ['light']
});
await resizeSidebar(60);
await shot('layers-visibility-menu', '.menu', {
  // Menus and the peek open beside the sidebar: a wider strip of canvas keeps them whole.
  canvas: 440,
  themes: ['light'],
  prepare: async () => {
    const r = nodeRow(seeded.stack);
    await r.hover();
    await r.locator('.actions button').click();
    await pause(300);
  }
});
await closeMenus();
await previewAt('Desktop');

// 10. Definition mode: editing a component everywhere (the panel lists the component's own layers).
// The way in goes through the inspector, whose layout changes on its own; when it can't be reached the state is skipped,
// said, and nothing is written for it.
try {
  await clearSelection();
  await row('Services grid').click();
  await openInspector(win);
  await pause(400);
  const compSection = win.locator('.section-head', { hasText: 'Component' });
  if ((await compSection.getAttribute('aria-expanded', { timeout: 8000 })) === 'false') await compSection.click();
  await win.getByRole('button', { name: /Edit everywhere/ }).click();
  await pause(300);
  await win
    .getByRole('button', { name: /Make a copy and edit|Edit everywhere/ })
    .last()
    .click();
  await pause(1800);
  await openRail('Layers');
  {
    const first = win.locator('[role="tree"][aria-label="Layers"] [role="treeitem"]').first();
    if ((await first.getAttribute('aria-expanded')) === 'false') await first.locator('.tree-toggle').click();
    await pause(200);
    const rows = win.locator('[role="tree"][aria-label="Layers"] [role="treeitem"]');
    if ((await rows.count()) > 2) await rows.nth(2).click();
    await pause(500);
  }
  await shot('layers-definition', '.mode-band');
  await win.locator('.mode-band-done').click();
  await pause(800);
} catch (e) {
  console.log('skipped layers-definition:', String(e).split('\n')[0]);
  await closeMenus().catch(() => {});
  await win.keyboard.press('Escape');
}

// 11. An empty page.
await openRail('Pages');
await win.locator('.side-panel .btn', { hasText: 'Add page' }).click();
await win.keyboard.type('Journal');
await win.keyboard.press('Enter');
await pause(1200);
await win.locator('.side-panel .list-item', { hasText: 'Journal' }).first().click();
await pause(1200);
const empty = await win.evaluate(async () => {
  const s = (await window.builder.project.snapshot()).state;
  const p = Object.values(s.pages).find((x) => x.title === 'Journal');
  if (!p) return null;
  for (const id of [...p.rootIds])
    await window.builder.project.apply(
      { operations: [{ type: 'node.remove', owner: { kind: 'page', id: p.id }, nodeId: id }] },
      { label: 'Empty' }
    );
  return p.id;
});
await pause(800);
await openRail('Layers');
if (empty)
  await shot('layers-empty-page', '[role="tree"][aria-label="Layers"] .faint, [role="tree"][aria-label="Layers"] .layers-empty', {
    themes: ['light']
  });
else console.log('skipped layers-empty-page: no page was created');

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`layers design capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
