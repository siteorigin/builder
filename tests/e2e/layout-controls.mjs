// Layout controls on a project's own code component (#6333): the component is written in the project, and its Layout tab
// declares how many of twelve columns its copy takes (5 to 8) with a divider on the canvas. Two placements are dragged
// to values of their own, which Undo takes back one at a time and the generated site holds, and the phone layout stays
// stacked. Narrowing the bounds and removing the control name the placements before their values go.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clickPreview, createProject, eventually, launch, pageStyles, scratch, setDeveloperMode, step, withTimeout } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('layout-controls');
// Wide enough that the canvas isn't zoomed far out, where a section right under the header's menu has no handles (#5922).
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1800, height: 1000 } });
const frame = await createProject(win, { name: 'Clay Studio', parentDir: join(WORK, 's'), starter: 'blank', sampleImages: false });
const projectDir = join(WORK, 's', 'clay-studio');
const SOURCE = readFileSync(join(process.cwd(), 'tests/unit/fixtures/layout-controls/StudioIntro.svelte'), 'utf8');

const snap = () => win.evaluate(() => window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );

try {
  await setDeveloperMode(win, true);
  const [{ definitionId }] = await apply(
    [
      {
        type: 'component.createCode',
        name: 'Studio intro',
        source: SOURCE,
        properties: {
          heading: { type: 'string', label: 'Heading', default: 'Made by hand' },
          text: { type: 'string', label: 'Text', default: 'Pots thrown in a small studio.' }
        }
      }
    ],
    'Create Studio intro'
  );
  // Its other layout, stacked at every size, which a placement may choose.
  const axis = { type: 'component.setVariant', definitionId, axis: 'layout' };
  await apply(
    [
      { ...axis, variant: 'split', label: 'Split', makeDefault: true },
      { ...axis, variant: 'stacked', label: 'Stacked' }
    ],
    'Add layouts'
  );
  const homeId = (await snap()).state.site.homePageId;
  const owner = { kind: 'page', id: homeId };
  const insert = { type: 'node.insert', owner, parentId: null, definitionId };
  const [first, second] = (await apply([insert, insert], 'Insert two')).map((r) => r.nodeId);
  const share = (s, id) => s.state.pages[homeId].nodes[id].overrides?.row?.base?.['var:copyShare'];
  const def = async () => (await snap()).state.components[definitionId];
  // The new component's HTML can arrive before the page is listening for clicks after a reload.
  const intro = (id) => frame.locator(`html[data-so-editing] [data-so-node="${id}"] section.intro`).first();
  const width = (id, part) =>
    intro(id)
      .locator(`.intro-${part}`)
      .evaluate((el) => Math.round(el.getBoundingClientRect().width));
  await intro(second).waitFor({ timeout: 60000 });
  const select = async (id) => {
    // The preview may still be reloading with the components just placed.
    await eventually(async () => {
      await intro(id).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      // In the section's top padding, clear of the selected section's move handle at its corner.
      await clickPreview(win, intro(id), { position: { x: 132, y: 40 } });
    }, 30000);
  };
  const modal = win.locator('.modal').filter({ has: win.locator('.code-dialog') });
  const openLayout = async () => {
    await select(first);
    await win.locator('#dock-panel-inspect [data-edit-code]').first().click();
    await modal.getByRole('tab', { name: /^Layout/ }).click();
  };
  const field = (label) => modal.locator('.layout-form').getByLabel(label, { exact: true });

  step('the Layout tab declares the control and its divider, saying what is wrong beside a field first');
  await openLayout();
  await modal.getByText('No layout controls yet').waitFor();
  await modal.getByRole('button', { name: 'Add layout control' }).click();
  assert.equal(await field('CSS property').inputValue(), '--copy-share', 'the property the code sets is suggested');
  await field('Name').fill('Copy share');
  await field('Smallest').fill('8');
  await field('Largest').fill('5');
  await field('Starting value').fill('6');
  await field('Part').selectOption('row');
  await field('Canvas handle').selectOption('split');
  await field('First part').selectOption('copy');
  await field('Second part').selectOption('aside');
  await modal.getByRole('button', { name: 'Add control' }).click();
  await modal.getByText('Must be more than the smallest.').waitFor();
  await field('Smallest').fill('5');
  await field('Largest').fill('8');
  await win.screenshot({ path: join(OUT, 'layout-controls-form.png') });
  await modal.getByRole('button', { name: 'Add control' }).click();
  await eventually(async () => {
    const d = await def();
    assert.deepEqual(d.parts.row.variables, {
      copyShare: { css: '--copy-share', kind: 'number', label: 'Copy share', min: 5, max: 8, default: 6 }
    });
    assert.equal(d.handles?.length, 1);
  }, 30000);
  await modal.getByText('Divider between Copy and Aside').waitFor();
  await win.screenshot({ path: join(OUT, 'layout-controls-tab.png') });
  await modal.getByRole('button', { name: 'Close', exact: true }).last().click();
  await modal.waitFor({ state: 'detached' });

  step('the divider sets each placement apart, stops at the bounds, and Undo takes back one of them');
  const divider = win.getByTestId('split-variable-0');
  const drag = async (id, columns) => {
    await select(id);
    await divider.waitFor({ timeout: 15000 });
    const box = await win.locator('.frame-box iframe').boundingBox();
    const zoom = box.width / (await frame.locator('html').evaluate(() => innerWidth));
    // Both placements show the same handle. The first one's can still be there until the new pick reaches the editor.
    const row = await eventually(async () => {
      const rect = await intro(id)
        .locator('.intro-row')
        .evaluate((el) => el.getBoundingClientRect().toJSON());
      const b = await divider.boundingBox();
      const mid = (b.y + b.height / 2 - box.y) / zoom;
      assert.ok(mid > rect.top && mid < rect.bottom, 'the divider is on the selected placement');
      return rect.width;
    }, 15000);
    // Wait for a handle that has stopped moving and takes the pointer, as the section scrolls into view.
    await divider.hover();
    const b = await divider.boundingBox();
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await win.mouse.down();
    await win.mouse.move(at.x + (columns * row * zoom) / 12, at.y, { steps: 8 });
    if (id === first) await win.screenshot({ path: join(OUT, 'layout-controls-drag.png') });
    await win.mouse.up();
  };
  const even = await width(first, 'copy');
  await drag(first, 5);
  await eventually(async () => assert.equal(share(await snap(), first), 8, 'it stops at the largest'), 15000);
  await eventually(async () => assert.ok((await width(first, 'copy')) > even, 'the first is wider before the next drag'), 15000);
  await drag(second, -5);
  await eventually(async () => assert.equal(share(await snap(), second), 5, 'and at the smallest'), 15000);
  await eventually(async () => {
    assert.ok((await width(first, 'copy')) > even, 'the first is wider');
    assert.ok((await width(second, 'copy')) < even, 'the second is narrower');
  }, 15000);
  await win
    .locator('.toolbar')
    .getByRole('button', { name: /^Undo Set copy share/ })
    .click();
  await eventually(async () => {
    const s = await snap();
    assert.deepEqual([share(s, first), share(s, second)], [8, undefined]);
    assert.equal(await width(second, 'copy'), even, 'Undo puts the second placement back to even');
  }, 15000);
  await win
    .locator('.toolbar')
    .getByRole('button', { name: /^Redo Set copy share/ })
    .click();
  await eventually(async () => assert.equal(share(await snap(), second), 5), 15000);

  step('the site’s own files hold each placement’s value, and the component stacks on a phone');
  const css = await eventually(() => {
    const text = pageStyles(projectDir, homeId);
    assert.match(text, /--copy-share:\s*8/);
    assert.match(text, /--copy-share:\s*5/);
    return text;
  }, 15000);
  assert.doesNotMatch(css, /var:copyShare/);
  await win.locator('.toolbar').getByRole('radio', { name: /phone/i }).first().click();
  await eventually(async () => {
    const [copy, aside] = await Promise.all(
      ['copy', 'aside'].map((p) =>
        intro(first)
          .locator(`.intro-${p}`)
          .evaluate((el) => el.getBoundingClientRect().toJSON())
      )
    );
    assert.ok(aside.top >= copy.bottom, 'the aside is under the copy');
    assert.equal(Math.round(aside.width), Math.round(copy.width));
  }, 15000);
  await select(first);
  await win.waitForTimeout(500);
  assert.equal(await divider.count(), 0, 'no divider between stacked parts');
  await win.screenshot({ path: join(OUT, 'layout-controls-phone.png') });
  await win
    .locator('.toolbar')
    .getByRole('radio', { name: /desktop/i })
    .first()
    .click();

  step('narrower bounds name the placement they would reset, and Cancel changes nothing');
  await openLayout();
  await modal.getByRole('button', { name: 'Change Copy share' }).click();
  await field('Largest').fill('7');
  await win.keyboard.press('ControlOrMeta+s');
  const question = win.locator('.modal').filter({ has: win.locator('.confirm-icon') });
  await question.waitFor();
  assert.match(await question.innerText(), /Set on 1 placement \(Home\)/);
  await question.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));
  await win.waitForTimeout(400);
  await win.screenshot({ path: join(OUT, 'layout-controls-confirm.png') });
  await question.getByRole('button', { name: 'Cancel' }).click();
  await win.waitForTimeout(300);
  assert.equal((await def()).parts.row.variables.copyShare.max, 8);

  step('a form left open is asked about before it closes, and never puts back what changed elsewhere meanwhile');
  await modal.getByRole('button', { name: 'Close', exact: true }).last().click();
  await question.getByText('Discard your changes?').waitFor();
  await question.getByRole('button', { name: 'Keep editing' }).click();
  assert.equal(await field('Largest').inputValue(), '7', 'the form is still there');
  const { row } = (await def()).parts;
  await apply(
    [
      {
        type: 'component.setPartVariable',
        definitionId,
        partId: 'row',
        variable: 'copyShare',
        declaration: { ...row.variables.copyShare, description: 'How wide the words are.' }
      }
    ],
    'Describe the control'
  );
  await modal.getByRole('button', { name: 'Save control' }).click();
  await modal.getByText('This control was changed elsewhere while you were editing it.').waitFor();
  assert.deepEqual((await def()).parts.row.variables.copyShare, { ...row.variables.copyShare, description: 'How wide the words are.' });
  await modal.locator('.layout-form').getByRole('button', { name: 'Cancel' }).click();

  step('removing it names both placements, takes their values with it, and Undo brings everything back');
  await modal.getByRole('button', { name: 'Remove Copy share' }).click();
  await question.waitFor();
  assert.match(await question.innerText(), /Set on 2 placements \(Home\)/);
  await question.getByRole('button', { name: 'Remove control' }).click();
  await eventually(async () => {
    const s = await snap();
    assert.equal(s.state.components[definitionId].parts.row.variables, undefined);
    assert.deepEqual([share(s, first), share(s, second)], [undefined, undefined]);
  }, 15000);
  await modal.getByRole('button', { name: 'Close', exact: true }).last().click();
  await modal.waitFor({ state: 'detached' });
  await win.locator('[aria-label^="Undo"]').first().click();
  await eventually(async () => {
    const s = await snap();
    assert.equal(s.state.components[definitionId].handles?.length, 1);
    assert.deepEqual([share(s, first), share(s, second)], [8, 5]);
  }, 15000);
  assert.deepEqual(errors, [], 'no errors in the editor');
  console.log('\nlayout-controls: passed');
} catch (e) {
  await win.screenshot({ path: join(OUT, 'layout-controls-failed.png') }).catch(() => {});
  throw e;
} finally {
  // A run that failed with the form open would be asked about its changes: it is ended rather than answered.
  await withTimeout(app.close(), 20000, 'closing the app').catch(() => app.process().kill('SIGKILL'));
}
cleanup();
