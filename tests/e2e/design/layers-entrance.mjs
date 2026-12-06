// Design capture harness for the entrance tags on Layers rows. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/layers-entrance.mjs
//
// It opens the business starter, whose sections all follow the site's motion style (Site styles), then gives some of
// them an entrance of their own through the app's edit seam (window.builder.project.apply): one set here, one turned
// off here, one from its component's design. Each state is verified after it settles; a state that did not render
// throws instead of writing a wrong image. Files are `{state}--{theme}.png`, clipped to the rail, the sidebar and the
// edge of the canvas.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('layers entrance design capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'layers-entrance');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-entrance-')));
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

/** Capture a state per theme; `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = THEMES, prepare, canvas = 120 } = {}) {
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
    await win.screenshot({ path, clip: { x: 0, y: 0, width: Math.round(box.x + box.width + canvas), height: 640 } });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });

const tree = '[role="tree"][aria-label="Layers"]';
const rail = (name) => win.locator(`.rail [aria-label="${name}"]`);
const openRail = async (name) => {
  if ((await rail(name).getAttribute('aria-pressed')) !== 'true') await rail(name).click();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(300);
};
const row = (text) => win.locator(`${tree} [role="treeitem"]`, { hasText: text }).first();
const clearSelection = async () => {
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');
  await pause(300);
};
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

// The site's motion style, as the starter ships it: every top-level section follows it.
const motion = await win.evaluate(async () => (await window.builder.project.snapshot()).state.tokens?.motion ?? null);
console.log('site motion', JSON.stringify(motion));
if (!motion || motion.entrance === 'none') {
  await win.evaluate(async () => {
    const r = await window.builder.project.apply(
      { operations: [{ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'standard' } }] },
      { label: 'Site motion' }
    );
    if (!r.ok) throw new Error(r.error?.message);
  });
}

await openRail('Layers');
await win.locator(tree).waitFor();
await clearSelection();
await pause(800);

// 1. Every section follows Site styles: the common case.
await shot('entrance-site-default', `${tree} [role="treeitem"]`);

// 2. Exceptions: one section with its own entrance, one turned off here, one whose design brings its own.
const seeded = await win.evaluate(async () => {
  const api = window.builder.project;
  const st = (await api.snapshot()).state;
  const home = Object.values(st.pages).find((p) => p.route === '/') ?? Object.values(st.pages)[0];
  const owner = { kind: 'page', id: home.id };
  const name = (id) => {
    const n = home.nodes[id];
    return n.name ?? (n.kind === 'instance' ? st.components[n.definitionId]?.name : n.kind) ?? id;
  };
  const roots = home.rootIds.map((id) => ({ id, name: name(id), kind: home.nodes[id].kind }));
  const apply = async (ops, label) => {
    const r = await api.apply({ operations: ops }, { label });
    if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
  };
  await apply([{ type: 'node.setContent', owner, nodeId: home.rootIds[1], field: 'appear', value: 'fade' }], 'Fade here');
  await apply([{ type: 'node.setContent', owner, nodeId: home.rootIds[2], field: 'appear', value: 'none' }], 'Off here');
  // A design's own entrance: a component made here from a container, whose design gives its root Subtle scale.
  let design = 'skipped';
  try {
    const r = await api.apply(
      { operations: [{ type: 'node.insert', owner, primitive: 'container', index: 5 }] },
      { label: 'Seed container' }
    );
    if (!r.ok) throw new Error(r.error?.message);
    const box = r.results?.[0]?.nodeId;
    await apply([{ type: 'node.insert', owner, parentId: box, primitive: 'heading', text: 'Book a consultation' }], 'Seed heading');
    await apply([{ type: 'component.createFromNode', owner, nodeId: box, name: 'Booking call-out' }], 'Make component');
    const now = (await api.snapshot()).state;
    const inst = Object.values(now.pages[home.id].nodes).find(
      (n) => n.kind === 'instance' && now.components[n.definitionId]?.name === 'Booking call-out'
    );
    const def = inst && now.components[inst.definitionId];
    if (!def?.tree) throw new Error('no managed design was made');
    await apply(
      [
        {
          type: 'node.setContent',
          owner: { kind: 'component', id: def.id ?? inst.definitionId },
          nodeId: def.tree.rootIds[0],
          field: 'appear',
          value: 'scale-subtle'
        }
      ],
      'Design entrance'
    );
    design = 'set on Booking call-out';
  } catch (e) {
    design = 'failed: ' + String(e).slice(0, 200);
  }
  return { roots, design };
});
console.log('seeded', JSON.stringify(seeded));
await pause(1200);
await shot('entrance-exceptions', `${tree} [role="treeitem"]`);

// 3. The section set here, selected; another row under the pointer (its actions showing).
await row(seeded.roots[1].name).click();
await pause(500);
await shot('entrance-selected-hover', `${tree} [aria-selected="true"]`, {
  prepare: async () => {
    await row(seeded.roots[3].name).hover();
    await pause(250);
  }
});

// 4. The tooltip of a section's own entrance tag: what it is and where it comes from.
await clearSelection();
await shot('entrance-tooltip', '.tip', {
  themes: ['light'],
  canvas: 320,
  prepare: async () => {
    await win.mouse.move(700, 500, { steps: 4 });
    await win
      .locator('.tip')
      .waitFor({ state: 'detached' })
      .catch(() => {});
    // The row under the pointer first: its eye and options take room, so the tag is measured where it then sits.
    await row(seeded.roots[1].name).locator('.layer-kind').hover();
    await pause(250);
    const box = await row(seeded.roots[1].name).locator('.layer-entrance').boundingBox();
    if (!box) throw new Error('entrance-tooltip: the row has no entrance tag on screen');
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
    await win
      .locator('.tip')
      .waitFor({ state: 'visible', timeout: 5000 })
      .catch(() => {});
    await pause(350);
  }
});
await win.mouse.move(1430, 890);
await pause(300);

// 4b. Keyboard focus moved onto the section set here (Cmd/Ctrl+↓ from the hero, selection unchanged): the detail beside
//     the sidebar names its entrance and where it comes from, as the tag's tooltip does for the pointer.
await row(seeded.roots[0].name).click();
await pause(400);
await shot('entrance-keyboard-peek', '.layers-peek', {
  themes: ['light'],
  canvas: 320,
  prepare: async () => {
    await win.mouse.move(1430, 890);
    await win.locator(`${tree} [aria-selected="true"]`).first().focus();
    await win.keyboard.press('ControlOrMeta+ArrowDown');
    await pause(400);
  }
});
await clearSelection();

// 5. The narrowest sidebar (200px), at rest and with the pointer on the row whose entrance is turned off (its options
//    button taking room from the name and the tag).
await resizeSidebar(-60);
await shot('entrance-narrow', `${tree} [role="treeitem"]`, { themes: ['light'] });
await shot('entrance-narrow-hover', `${tree} [role="treeitem"]`, {
  themes: ['light'],
  prepare: async () => {
    await row(seeded.roots[2].name).locator('.layer-kind').hover();
    await pause(250);
  }
});
await resizeSidebar(60);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`layers entrance design capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
if (!seeded.design.startsWith('set')) throw new Error(`the design's own entrance was not seeded: ${seeded.design}`);
