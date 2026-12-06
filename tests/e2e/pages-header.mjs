// The Pages panel header (#556): Pages, Add page and the options button fit inside it, with their right padding intact, at the
// default sidebar width and every width down to the sidebar's minimum.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('pages-header');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business' });

const head = win.locator('.side-panel-view:not([hidden]) .pages-panel .panel-head');
await head.waitFor();

step('the header fits at the default width and down to the minimum');
for (const width of [null, 260, 270, 280, 240, 233, 220, 200]) {
  const m = await win.evaluate((w) => {
    const panel = document.querySelector('.side-panel-view:not([hidden]) .pages-panel');
    const host = panel.parentElement;
    if (w !== null) {
      host.style.width = `${w}px`;
      host.style.flex = 'none';
    }
    const h = panel.querySelector('.panel-head');
    const r = h.getBoundingClientRect();
    const add = panel.querySelector('.pages-head-add').getBoundingClientRect();
    const title = h.querySelector('h3').getBoundingClientRect();
    const options = panel.querySelector('.pages-head-options').getBoundingClientRect();
    return {
      scroll: h.scrollWidth,
      client: h.clientWidth,
      optionsLeft: options.left,
      optionsRight: options.right,
      optionsW: options.width,
      addRight: add.right,
      headRight: r.right,
      addLeft: add.left,
      titleRight: title.right,
      addW: add.width
    };
  }, width);
  assert.ok(m.scroll <= m.client, `no horizontal overflow at ${width ?? 'the untouched default'}px: ${JSON.stringify(m)}`);
  assert.ok(
    m.optionsRight <= m.headRight - 10 + 0.5,
    `the options button keeps the right padding at ${width ?? 'the untouched default'}px: ${JSON.stringify(m)}`
  );
  assert.ok(
    m.optionsW > 0 && m.addRight <= m.optionsLeft + 0.5,
    `the options button is visible and clear of Add page at ${width ?? 'the untouched default'}px`
  );
  assert.ok(
    m.addW > 0 && m.titleRight <= m.addLeft + 0.5,
    `the title is clear of Add page at ${width ?? 'the untouched default'}px: ${JSON.stringify(m)}`
  );
}

if (process.env.SHOT_DIR) {
  for (const width of [260, 250, 200]) {
    await win.evaluate((w) => {
      const host = document.querySelector('.side-panel-view:not([hidden]) .pages-panel').parentElement;
      host.style.width = `${w}px`;
    }, width);
    await head.screenshot({ path: join(process.env.SHOT_DIR, `pages-head-${width}.png`) });
  }
}

assert.deepEqual(errors, [], 'no renderer errors');
await app.close();
cleanup();
