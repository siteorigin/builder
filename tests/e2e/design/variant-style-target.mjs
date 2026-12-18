// Design capture for which look a style change in Component Studio reaches (#6873): the Inspector's Variants section
// (its choices, the option each placement starts on, and the option being styled), the preview bar beside it, and the
// Style section that takes the change. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/variant-style-target.mjs
//
// A component with two choices (Tone and Spacing) is placed twice on one page, the first on its starting options and
// the second on Ink and Roomy, beside a component with one choice of two options. Both are made through the real edit
// pipeline. The captures follow the issue: styling Ink from its row, previewing Ink and Roomy while the base design is
// styled, the Style section with Ink chosen, and the simpler component. Each state is checked on screen after it
// settles, and the harness throws rather than write an image of a state that did not render. Files are named
// `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { MOD } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('variant style target capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-variant-target-')));
// The window the issue was captured in; the Inspector clips take a taller one, so a whole section fits.
const WINDOW = { width: 1440, height: 1000 };
const TALL = { width: 1440, height: 1500 };

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize(WINDOW);
await win.waitForSelector('.welcome', { timeout: 90000 });
await win.emulateMedia({ reducedMotion: 'reduce' });
const pause = (ms) => win.waitForTimeout(ms);
const inspector = win.locator('#dock-panel-inspect');
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

/**
 * Capture in each theme. Every `texts` entry must be visible in the Inspector. `clip` names Inspector sections, top
 * to bottom, to limit the image to them; `window` captures the whole window instead.
 */
async function shot(state, texts, { themes = ['light'], clip, window = false } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await win.mouse.move(2, 2);
    // Long enough for a tooltip the last click opened to fade.
    await pause(1200);
    for (const text of [].concat(texts)) {
      const visible = await inspector
        .getByText(text, { exact: false })
        .first()
        .isVisible()
        .catch(() => false);
      if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${text}"; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    if (window) await win.screenshot({ path });
    else {
      const box = await inspector.boundingBox();
      if (!box) throw new Error(`state "${state}": no Inspector on screen`);
      let region = box;
      if (clip) {
        const rects = [];
        for (const title of clip) {
          const section = inspector.locator('.section', { has: win.locator(`.section-head:has-text("${title}")`) }).first();
          const r = await section.boundingBox();
          if (!r) throw new Error(`state "${state}": no "${title}" section to clip to`);
          rects.push(r);
        }
        // From the Inspector's header (what it says the edit reaches) down to the end of the last section named.
        const head = await inspector.locator('.insp-head').first().boundingBox();
        const top = head ? head.y : Math.min(...rects.map((r) => r.y)) - 4;
        const bottom = Math.max(...rects.map((r) => r.y + r.height)) + 4;
        region = {
          x: box.x,
          y: Math.max(box.y, top),
          width: box.width,
          height: Math.min(box.y + box.height, bottom) - Math.max(box.y, top)
        };
      }
      await win.screenshot({ path, clip: region });
    }
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );

/** Open a section by its ID, scrolled to the top of the Inspector or left where it is. */
const openSection = async (id, scroll = false) => {
  for (let i = 0; i < 2; i++) {
    await win.evaluate(
      ([sid, scroll]) => window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: sid, scroll } })),
      [id, scroll]
    );
    await pause(350);
  }
};
const scrollTop = () => win.evaluate(() => document.querySelector('#dock-panel-inspect .panel-body')?.scrollTo({ top: 0 }));

// ---- A project with one page holding two placements of a component with two choices ----
const sites = join(WORK, 'sites');
const res = await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Cedar Editions', parentDir: dir, starter: 'blank', sampleImages: false }),
  sites
);
if (!res.ok) throw new Error(`project creation failed: ${res.message}`);
await win.waitForSelector('.editor');
const frame = win.frameLocator('.frame-box iframe');
await frame.locator('body *').first().waitFor({ timeout: 90000 });
await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30000 });

const [invitation] = await apply(
  [
    {
      type: 'component.upsert',
      name: 'Workshop invitation',
      properties: {
        heading: { type: 'string', label: 'Heading', default: 'Watercolour in the courtyard' },
        details: { type: 'string', label: 'Details', multiline: true, default: 'Saturday mornings in May, paper and paints provided.' }
      },
      nodes: [
        {
          kind: 'element',
          id: 'root',
          tag: 'section',
          children: ['heading', 'details'],
          styles: { base: { paddingBlock: '24px', paddingInline: '40px' } }
        },
        { kind: 'text', id: 'heading', name: 'Heading', tag: 'h2', text: { $prop: 'heading' }, styles: { base: { fontSize: '40px' } } },
        { kind: 'text', id: 'details', name: 'Details', text: { $prop: 'details' } }
      ],
      parts: { heading: { nodeId: 'heading', label: 'Heading' } },
      // As the issue has it: an option called Default that placements do not start on, and three options with styles.
      variantAxes: {
        tone: {
          label: 'Tone',
          default: 'paper',
          options: {
            plain: { label: 'Default' },
            paper: { label: 'Paper', styles: { root: { base: { background: '#f4efe3' } } } },
            ink: { label: 'Ink', styles: { root: { base: { background: '#17211c', color: '#f4f1e8' } } } }
          }
        },
        spacing: {
          label: 'Spacing',
          default: 'normal',
          options: {
            normal: { label: 'Default' },
            roomy: { label: 'Roomy', styles: { root: { base: { paddingBlock: '48px' } } } }
          }
        }
      }
    }
  ],
  'Make Workshop invitation'
);
const [notice] = await apply(
  [
    {
      type: 'component.upsert',
      name: 'Notice banner',
      properties: { text: { type: 'string', label: 'Text', default: 'The studio is closed on public holidays.' } },
      nodes: [
        {
          kind: 'element',
          id: 'root',
          tag: 'section',
          children: ['text'],
          styles: { base: { paddingBlock: '16px', paddingInline: '40px' } }
        },
        { kind: 'text', id: 'text', name: 'Text', text: { $prop: 'text' } }
      ],
      variantAxes: {
        tone: {
          label: 'Tone',
          default: 'light',
          options: {
            light: { label: 'Light' },
            dark: { label: 'Dark', styles: { root: { base: { background: '#1b2433', color: '#f5f7fa' } } } }
          }
        }
      }
    }
  ],
  'Make Notice banner'
);
const pageId = await win.evaluate(async () => (await window.builder.project.snapshot()).state.site.homePageId);
await apply([{ type: 'page.update', pageId, title: 'Our services & pricing' }], 'Name the page');
const owner = { kind: 'page', id: pageId };
await apply([{ type: 'node.insert', owner, parentId: null, index: 0, definitionId: invitation.definitionId }], 'Place it');
const [second] = await apply(
  [{ type: 'node.insert', owner, parentId: null, index: 1, definitionId: invitation.definitionId }],
  'Place it again'
);
await apply(
  [
    { type: 'instance.setVariant', owner, nodeId: second.nodeId, axis: 'tone', variant: 'ink' },
    { type: 'instance.setVariant', owner, nodeId: second.nodeId, axis: 'spacing', variant: 'roomy' }
  ],
  'Ink and Roomy for the second'
);
await apply([{ type: 'node.insert', owner, parentId: null, index: 2, definitionId: notice.definitionId }], 'Place the notice');

// ---- Component Studio ----
async function openStudio(name, id) {
  await win.locator('.canvas').focus();
  await win.keyboard.press(`${MOD}+K`);
  await win.locator('.cmdk').waitFor();
  await win.keyboard.type(`${name} studio`);
  await win.locator('.cmdk [role="option"]', { hasText: 'in Component Studio' }).first().click();
  await win
    .locator('.mode-band')
    .filter({ hasText: `${name} in Component Studio` })
    .waitFor({ timeout: 30000 });
  await frame
    .locator(`[data-so-ctx="preview:${id}|preview"] [data-so-node="root"], [data-so-ctx="preview:${id}|preview"][data-so-node="root"]`)
    .first()
    .waitFor({ timeout: 60000 });
  await pause(1200);
}
const openRail = async (name) => {
  if ((await win.locator(`.rail [aria-label="${name}"]`).getAttribute('aria-pressed')) !== 'true')
    await win.locator(`.rail [aria-label="${name}"]`).click();
};
async function selectNode(id, nodeId) {
  await openRail('Layers');
  const row = win.locator(`[role="tree"][aria-label="Layers"] [data-owner="component:${id}"][data-node="${nodeId}"]`).first();
  if (!(await row.isVisible().catch(() => false)))
    await frame.locator(`[data-so-ctx="preview:${id}|preview"] [data-so-node="${nodeId}"]`).first().dispatchEvent('click');
  else await row.click();
  for (let i = 0; i < 40 && (await row.getAttribute('aria-selected').catch(() => null)) !== 'true'; i++) await pause(250);
  if ((await row.getAttribute('aria-selected')) !== 'true') throw new Error(`could not select ${nodeId}`);
  const tab = win.locator('.rail-right [data-rail="inspect"]');
  if ((await tab.getAttribute('aria-pressed')) !== 'true') await tab.click();
  await inspector.waitFor();
  await pause(700);
  await scrollTop();
}
/** The option each preview choice shows, from the bar's selects. */
async function previewShows(axis) {
  return win.locator(`.mode-band select[data-studio-axis="${axis}"]`).first().inputValue();
}
async function preview(axis, option) {
  await win.locator(`.mode-band select[data-studio-axis="${axis}"]`).first().selectOption(option);
  await pause(600);
  const now = await previewShows(axis);
  if (now !== option) throw new Error(`the preview shows ${now} on ${axis}, not ${option}`);
}
/** Choose the option to style from its row in Variants (the issue's paintbrush), and check it took. */
async function styleFromRow(axisLabel, optionLabel) {
  const group = inspector.locator(`[role="group"][aria-label="${axisLabel} choice"]`).first();
  const control = group.locator(`[data-variant-style="${optionLabel}"], button[aria-label="Style ${optionLabel}"]`).first();
  await control.click();
  // Focus left on the control would keep its tooltip open over the captures.
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  // The pointer leaves the control before the Inspector scrolls, or its tooltip never hears it go.
  await win.mouse.move(2, 2);
  await pause(800);
}

// ---- The issue's component: its root selected, Variants at the top of the Inspector ----
await openStudio('Workshop invitation', invitation.definitionId);
await selectNode(invitation.definitionId, 'root');
await openSection('def-variants', true);
await shot('tone-spacing-rest', ['Variants', 'Each placement starts on'], { window: true });

// The first capture in the issue: the row's paintbrush beside Ink, with Roomy previewed.
await preview('spacing', 'roomy');
await styleFromRow('Tone', 'Ink');
if ((await previewShows('tone')) !== 'ink') throw new Error('styling Ink did not show Ink in the preview');
await openSection('def-variants', true);
await shot('ink-styled-window', ['Variants', 'Each placement starts on'], { window: true });

// Back to the base design from the Inspector's header: the preview keeps Ink and Roomy.
await inspector.locator('[data-style-base]').first().click();
await win.mouse.move(2, 2);
await pause(800);
if ((await previewShows('tone')) !== 'ink' || (await previewShows('spacing')) !== 'roomy')
  throw new Error('going back to the base design changed the preview');
await openSection('def-variants', true);
await shot('ink-back-to-base-window', ['Variants', 'Each placement starts on'], { window: true });

// The second: Paper tried in the preview, then Ink again. The base design is what Style changes now.
await preview('tone', 'paper');
await preview('tone', 'ink');
await openSection('def-variants', true);
await shot('ink-previewed-base-window', ['Variants', 'Each placement starts on'], { window: true });

// The Inspector whole, tall enough for the Variants section, in each case and in dark.
await win.setViewportSize(TALL);
await pause(600);
await openSection('def-variants', true);
await shot('ink-previewed-base-inspector', ['Variants'], { clip: ['Variants'] });
await styleFromRow('Tone', 'Ink');
await openSection('def-variants', true);
await shot('ink-styled-inspector', ['Variants'], { clip: ['Variants'], themes: ['light', 'dark'] });

// Style, with Ink chosen: what it says the next change reaches.
await openSection('def-style', true);
await pause(400);
await shot('ink-style-section', ['Style'], { clip: ['Style'] });

// Roomy styled from its row: the other choice's option.
await openSection('def-variants', true);
await styleFromRow('Spacing', 'Roomy');
await openSection('def-variants', true);
await shot('roomy-styled-inspector', ['Variants'], { clip: ['Variants'] });

// Ink styled again, then Paper shown in the preview: Style goes back to the base design and the header says so.
await styleFromRow('Tone', 'Ink');
await preview('tone', 'paper');
await openSection('def-variants', true);
await shot('ink-left-by-preview-inspector', ['Variants', 'Styling the base design again.'], { clip: ['Variants'] });

// Style for the base design while the preview shows Paper and Roomy: the rows those options set say so.
await openSection('def-style', true);
await pause(400);
await shot('base-style-section', ['Style'], { clip: ['Style'] });

// Ink shown in the preview again: still the base design, and Ink is still offered.
await preview('tone', 'ink');
await openSection('def-variants', true);
await shot('ink-shown-again-inspector', ['Variants', 'Style Ink again'], { clip: ['Variants'] });

await win.setViewportSize(WINDOW);
await win
  .getByRole('button', { name: 'Done editing' })
  .first()
  .click()
  .catch(() => {});
await pause(900);

// ---- A component with one choice of two options ----
await openStudio('Notice banner', notice.definitionId);
await selectNode(notice.definitionId, 'root');
await win.setViewportSize(TALL);
await pause(600);
await openSection('def-variants', true);
await shot('two-option-rest', ['Variants', 'Each placement starts on'], { clip: ['Variants'] });
await styleFromRow('Tone', 'Dark');
await openSection('def-variants', true);
await shot('two-option-dark-styled', ['Variants', 'Each placement starts on'], { clip: ['Variants'] });

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`variant style target capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
