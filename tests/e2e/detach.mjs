// Detaching a component placement into its own elements, against the real app (#373): Detach component is offered
// in the Inspector, Canvas and Layers menus for a component placed on a page, and the elements that replace it look
// the same at phone, tablet and desktop widths: its chosen tone, its repeated plan cards with their badge and their
// own styles, a dark call to action's button colours, and a section's slot content. The component library gains
// nothing, and one Undo brings the placement back as it was.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('detach');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Detach Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
const menu = win.getByRole('menu');
const openRail = async (name) => {
  if ((await win.locator(`.rail [aria-label="${name}"]`).getAttribute('aria-pressed')) !== 'true')
    await win.locator(`.rail [aria-label="${name}"]`).click();
};
const width = async (name, px) => {
  await win.locator('.toolbar').getByRole('radio', { name, exact: true }).click();
  await eventually(async () =>
    assert.equal(await frame.locator('body').evaluate(() => window.innerWidth), px, `the preview is ${px}px wide`)
  );
};

/**
 * Everything a visitor sees of one region, element by element in document order: its tag, its own words, where it
 * links, its box, and the computed styles a detached copy has to keep, the theme's surface colours included.
 */
const probe = (anchor) =>
  frame.locator(`#${anchor}`).evaluate((root) => {
    const PROPS = [
      'display',
      'color',
      'background-color',
      'background-image',
      'grid-template-columns',
      'flex-direction',
      'gap',
      'padding-top',
      'padding-left',
      'margin-top',
      'font-size',
      'font-weight',
      'line-height',
      'text-align',
      'border-top-width',
      'border-top-color',
      'border-top-left-radius',
      'opacity',
      'outline-color',
      '--so-surface-ink',
      '--so-btn-bg',
      '--so-btn-fg'
    ];
    return [root, ...root.querySelectorAll('*')].map((el) => {
      const cs = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const words = [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent.trim())
        .filter(Boolean)
        .join(' ');
      return [
        el.tagName,
        words,
        el.getAttribute('href') ?? '',
        Math.round(box.width),
        Math.round(box.height),
        ...PROPS.map((p) => cs.getPropertyValue(p).trim())
      ].join(' | ');
    });
  });
const SIZES = [
  ['Phone', 390],
  ['Tablet', 834],
  ['Desktop', 1280]
];
/** Each region renders as it did at every width, once the preview has caught up with the change. */
const rendersAs = async (expected, what) => {
  for (const [name, px] of SIZES) {
    await width(name, px);
    for (const key of Object.keys(expected).filter((k) => k.endsWith(`@${name}`)))
      await eventually(async () => assert.deepEqual(await probe(key.split('@')[0]), expected[key], `${key} ${what}`), 20000);
  }
};
const probeAll = async (anchors) => {
  const out = {};
  for (const [name, px] of SIZES) {
    await width(name, px);
    for (const a of anchors) out[`${a}@${name}`] = await probe(a);
  }
  return out;
};

step('a section holding Pricing, and a dark call to action, styled per placement');
const pageId = (await snapshot()).site.homePageId;
const owner = { kind: 'page', id: pageId };
const [{ definitionId: sectionDef }, { definitionId: pricingDef }, { definitionId: ctaDef }] = await apply(
  [
    {
      type: 'component.upsert',
      name: 'Section',
      properties: {},
      slots: { content: { label: 'Content' } },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['content'] },
        { kind: 'slot', id: 'content', slot: 'content' }
      ]
    },
    {
      type: 'component.upsert',
      name: 'Pricing',
      properties: {
        plans: {
          type: 'list',
          label: 'Plans',
          itemLabel: 'Plan',
          fields: {
            name: { type: 'string', label: 'Name', default: 'Plan' },
            price: { type: 'string', label: 'Price', default: '$100' }
          },
          default: [
            { id: 'basic', name: 'Basic', price: '$100' },
            { id: 'plus', name: 'Plus', price: '$200' },
            { id: 'premium', name: 'Premium', price: '$300' }
          ]
        }
      },
      parts: {
        heading: { nodeId: 'heading', label: 'Heading', styleControls: ['color'] },
        grid: { nodeId: 'grid', label: 'Grid', styleControls: ['columns'] },
        plan: { nodeId: 'plan', label: 'Plan', styleControls: ['background', 'hidden'] }
      },
      variantAxes: {
        tone: {
          label: 'Tone',
          default: 'default',
          options: {
            default: { label: 'Default' },
            inverse: {
              label: 'Dark',
              styles: { root: { base: { background: { token: 'color.inverse' }, color: { token: 'color.on-inverse' } } } }
            }
          }
        }
      },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['heading', 'grid'] },
        { kind: 'text', id: 'heading', tag: 'h2', text: 'Pricing' },
        { kind: 'element', id: 'grid', tag: 'div', styles: { base: { layout: 'grid', columns: 3 } }, children: ['plans'] },
        { kind: 'repeat', id: 'plans', list: 'plans', children: ['plan'] },
        { kind: 'element', id: 'plan', tag: 'article', children: ['plan-name', 'plan-price'] },
        { kind: 'text', id: 'plan-name', tag: 'h3', text: { $item: 'name' } },
        { kind: 'text', id: 'plan-price', tag: 'p', text: { $item: 'price' } }
      ]
    },
    {
      type: 'component.upsert',
      name: 'Call to action',
      properties: { secondaryLabel: { type: 'string', label: 'Secondary label', default: '' } },
      variantAxes: {
        tone: {
          label: 'Tone',
          default: 'default',
          options: {
            default: { label: 'Default' },
            inverse: {
              label: 'Dark',
              styles: { panel: { base: { background: { token: 'color.inverse' }, color: { token: 'color.on-inverse' } } } }
            }
          }
        }
      },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['panel'] },
        { kind: 'element', id: 'panel', tag: 'div', children: ['heading', 'secondary'] },
        { kind: 'text', id: 'heading', tag: 'h2', text: 'Ready to start?' },
        { kind: 'text', id: 'secondary', tag: 'p', text: { $prop: 'secondaryLabel' } }
      ]
    }
  ],
  'Make detachable fixtures'
);
const [{ nodeId: section }] = await apply([{ type: 'node.insert', owner, parentId: null, definitionId: sectionDef }], 'Insert section');
const [{ nodeId: pricing }] = await apply(
  [{ type: 'node.insert', owner, parentId: section, slot: 'content', definitionId: pricingDef, variants: { tone: 'inverse' } }],
  'Insert pricing'
);
const [{ nodeId: cta }] = await apply(
  [{ type: 'node.insert', owner, parentId: null, definitionId: ctaDef, variants: { tone: 'inverse' } }],
  'Insert call to action'
);
// A new placement's items get IDs of their own.
const plans = (await snapshot()).pages[pageId].nodes[pricing].props.plans;
await apply(
  [
    { type: 'node.setContent', owner, nodeId: section, field: 'anchor', value: 'area' },
    { type: 'node.setContent', owner, nodeId: pricing, field: 'anchor', value: 'plans' },
    { type: 'node.setContent', owner, nodeId: cta, field: 'anchor', value: 'cta' },
    { type: 'instance.setProp', owner, nodeId: cta, prop: 'secondaryLabel', value: 'Our process' },
    { type: 'node.setStyle', owner, nodeId: pricing, partId: 'heading', scope: 'base', property: 'color', value: '#ffcc00' },
    { type: 'node.setStyle', owner, nodeId: pricing, partId: 'grid', scope: 'tablet', property: 'columns', value: 2 },
    {
      type: 'node.setStyle',
      owner,
      nodeId: pricing,
      partId: 'plan',
      itemId: plans[1].id,
      scope: 'base',
      property: 'background',
      value: '#e8f0ff'
    },
    { type: 'node.setStyle', owner, nodeId: pricing, partId: 'plan', itemId: plans[2].id, scope: 'phone', property: 'hidden', value: true }
  ],
  'Style the placements'
);
/** The colour the theme gives buttons drawn on the dark call to action's panel, through its class hooks. */
const panelInk = () =>
  frame
    .locator('#cta div')
    .first()
    .evaluate((el) => getComputedStyle(el).color);
const before = await probeAll(['area', 'plans', 'cta']);
const inkBefore = await panelInk();
assert.notEqual(inkBefore, '', 'the dark panel sets the colour drawn on it');
assert.ok(
  before['plans@Phone'].length >= 12 && before['plans@Phone'].some((line) => line.includes('Premium')),
  'the probe reads all three pricing plans'
);
const libraryBefore = Object.keys((await snapshot()).components).sort();

step('Detach component is offered in the Inspector, Canvas and Layers menus for the placement');
await openRail('Layers');
const sectionRow = win.locator(`[role="treeitem"][data-node="${section}"]`);
const pricingRow = win.locator(`[role="treeitem"][data-node="${pricing}"]`);
// Pricing sits in the section's slot: its row shows once the section's branch is open.
if ((await sectionRow.getAttribute('aria-expanded')) === 'false') await sectionRow.locator('.tree-toggle').click();
await pricingRow.click();
await openInspector(win);
await win.locator('#dock-panel-inspect .insp-name h3', { hasText: 'Pricing' }).waitFor();
await win
  .locator('#dock-panel-inspect')
  .getByRole('button', { name: /^More actions for / })
  .click();
await menu.getByRole('menuitem', { name: /Detach component/ }).waitFor();
await win.keyboard.press('Escape');
await win.locator('.ov-chip').getByRole('button', { name: 'More actions' }).click();
await menu.getByRole('menuitem', { name: /Detach component/ }).waitFor();
await win.keyboard.press('Escape');
await pricingRow.click({ button: 'right' });
await menu.getByRole('menuitem', { name: /Detach component/ }).waitFor();
await win.keyboard.press('Escape');

step('detaching Pricing from Layers puts its elements in the section’s slot and selects them');
await pricingRow.click({ button: 'right' });
await menu.getByRole('menuitem', { name: /Detach component/ }).click();
await eventually(async () => {
  const st = await snapshot();
  assert.equal(st.pages[pageId].nodes[pricing], undefined, 'the placement is gone');
  const slotted = st.pages[pageId].nodes[section].slots.content;
  assert.equal(slotted.length, 1, 'one element in the slot, where the placement was');
  assert.equal(st.pages[pageId].nodes[slotted[0]].kind, 'element');
});
const detachedRoot = (await snapshot()).pages[pageId].nodes[section].slots.content[0];
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.querySelector('#dock-panel-inspect .insp-name h3')?.textContent),
    'Pricing',
    'what replaced it is selected'
  )
);
assert.deepEqual(Object.keys((await snapshot()).components).sort(), libraryBefore, 'no component was added or removed');

step('the Canvas menu detaches the call to action, and the section (with its slot content) from the Inspector');
await win.locator(`[role="treeitem"][data-node="${cta}"]`).click();
await win.locator('.ov-chip').getByRole('button', { name: 'More actions' }).click();
await menu.getByRole('menuitem', { name: /Detach component/ }).click();
await eventually(async () => assert.equal((await snapshot()).pages[pageId].nodes[cta], undefined, 'the call to action is detached'));
await sectionRow.click();
await win
  .locator('#dock-panel-inspect')
  .getByRole('button', { name: /^More actions for / })
  .click();
await menu.getByRole('menuitem', { name: /Detach component/ }).click();
await eventually(async () => {
  const st = await snapshot();
  assert.equal(st.pages[pageId].nodes[section], undefined, 'the section is detached');
  assert.ok(
    Object.values(st.pages[pageId].nodes).every((n) => n.kind !== 'instance'),
    'the page holds no placements now'
  );
  assert.ok(st.pages[pageId].nodes[detachedRoot], 'the detached pricing moved with the slot, under its own ID');
});
await win.screenshot({ path: join(SHOTS, 'detach-after.png') });

step('the detached elements look the same at every width');
await rendersAs(before, 'renders as it did');
assert.equal(await panelInk(), inkBefore, 'the detached panel still takes the theme’s colours for a dark ground');
assert.deepEqual(Object.keys((await snapshot()).components).sort(), libraryBefore, 'the library is unchanged');

step('Undo brings back each placement as it was');
const pageBefore = async () => (await snapshot()).pages[pageId];
for (let i = 0; i < 3; i++) await win.evaluate(() => window.builder.project.undo());
await eventually(async () => {
  const page = await pageBefore();
  assert.equal(page.nodes[section]?.kind, 'instance', 'the section is a placement again');
  assert.equal(page.nodes[pricing]?.kind, 'instance', 'Pricing is a placement again');
  assert.equal(page.nodes[cta]?.kind, 'instance', 'the call to action is a placement again');
  assert.deepEqual(page.nodes[section].slots.content, [pricing], 'Pricing is back in the section’s slot');
  assert.equal(page.nodes[pricing].itemOverrides.plan.items[plans[1].id].base.background, '#e8f0ff', 'with its own card styles');
});
await rendersAs(before, 'renders as it did before detaching');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\ndetach: all checks passed');
