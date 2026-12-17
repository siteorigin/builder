// The Site styles color controls against the real app: every saved CSS color shows on its swatch, opens the
// editor's picker on itself (never on black), keeps its opacity through an adjustment, and undoes cleanly.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step, showRightPanel, showStylesSection } from './harness.mjs';

const { WORK, cleanup } = scratch('colors');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Harbour Colors', parentDir: join(WORK, 'sites'), starter: 'business' });
const dir = join(WORK, 'sites', 'harbour-colors');

await showRightPanel(win, 'styles');
await win.locator('#dock-panel-styles').waitFor();

// Brand is the first row of Basics, and shows again under Colors; every check here reads the Basics one.
// Site styles shows one section at a time (#6719): a check reads its own section's rows, and opens that section from
// the list before acting on them.
const PANES = { Basics: 'tok-basics', Colors: 'tok-color', Text: 'tok-text', Yours: 'tok-custom' };
const section = (name) => win.locator(`#site-styles-panel-${PANES[name]}`);
const showTab = (name) => showStylesSection(win, PANES[name]);
/** Open the section that holds a control, as a person does before using it. */
const reveal = async (control) => {
  const id = await control.first().evaluate((el) => el.closest('.ss-section')?.dataset.section ?? null);
  if (id) await showStylesSection(win, id);
};
const row = () => section('Basics').locator('[data-ss-row]').first();
const text = () => row().locator('input.ss-hex');
const picker = () => row().locator('button.color-pick');
const pop = win.locator('.color-pop');
const fill = () => row().locator('.color-pick-fill');
const saved = () => win.evaluate(async () => (await window.builder.project.snapshot()).state.tokens.overrides['color.brand']);
const revision = () => win.evaluate(async () => (await window.builder.project.snapshot()).revision);
/**
 * The revision once every save has landed and it has stopped moving. A snapshot taken mid-apply shows the new state
 * with the old revision, and on a slow disk (Windows) that can last longer than any pause: the toolbar says Saved only
 * once the save has come back.
 */
const settled = async () => {
  await eventually(async () => assert.equal(await win.locator('.toolbar .save-state').innerText(), 'Saved', 'every save has landed'));
  let last = await revision();
  for (;;) {
    await win.waitForTimeout(250);
    const now = await revision();
    if (now === last) return now;
    last = now;
  }
};
const swatch = () => fill().evaluate((el) => getComputedStyle(el).backgroundColor);
const cta = () =>
  frame
    .locator('.so-btn--primary')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
const undo = () => win.evaluate(() => window.builder.project.undo());
const paste = async (value) => {
  await reveal(text());
  await text().fill(value);
  await text().press('Enter');
  await eventually(async () => assert.equal(await saved(), value, `${value} is saved as typed`));
};
const openPicker = async (swatch = picker()) => {
  if (await pop.isVisible().catch(() => false)) return;
  await reveal(swatch);
  await swatch.click();
  await pop.waitFor();
  // Open once it has placed itself and taken focus, as a person sees it before typing in it.
  await win.waitForFunction(() => !!document.activeElement?.closest('.color-pop'));
};
const closePicker = async () => {
  await win.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
};
/** What the open picker holds: its value field, and whether a colour is placed in its area. */
const pickerState = async (swatch = picker()) => {
  await openPicker(swatch);
  const state = {
    text: await pop.locator('input.color-pop-hex').inputValue(),
    placed: await pop.locator('.color-pop-area .color-pop-thumb').isVisible()
  };
  await closePicker();
  return state;
};
/** Move the hue `n` steps with the keyboard, as a person adjusts a colour: a real pick through the picker. */
const nudge = async (n = 1, swatch = picker()) => {
  await openPicker(swatch);
  const hue = pop.getByRole('slider', { name: 'Hue' });
  await hue.focus();
  for (let i = 0; i < n; i++) await hue.press('ArrowRight');
  await closePicker();
};
/** Type a colour into the picker's own value field. */
const typeInPicker = async (value, swatch = picker()) => {
  await openPicker(swatch);
  const before = await revision();
  await pop.locator('input.color-pop-hex').fill(value);
  await pop.locator('input.color-pop-hex').press('Enter');
  await eventually(async () => assert.ok((await revision()) > before, 'the picker change is saved before it closes'));
  await closePicker();
};

const original = await saved();
assert.equal(original, undefined, 'the theme brand color is not overridden yet');
const themeBrand = await pickerState();
assert.match(themeBrand.text, /^#[0-9a-f]{6}$/, 'the picker opens on the theme color');
assert.ok(themeBrand.placed, 'with the color placed in its area, not black');

// What a hue step saves for each notation: an opaque colour as #rrggbb, a see-through one in its own notation at its own opacity.
const cases = [
  { label: 'rgb()', value: 'rgb(209, 65, 49)', fill: 'rgb(209, 65, 49)', adjusted: /^#[0-9a-f]{6}$/ },
  { label: 'short hex', value: '#d43', fill: 'rgb(221, 68, 51)', adjusted: /^#[0-9a-f]{6}$/ },
  { label: 'six-digit hex', value: '#d14131', fill: 'rgb(209, 65, 49)', adjusted: /^#[0-9a-f]{6}$/ },
  {
    label: 'translucent rgba()',
    value: 'rgba(209, 65, 49, 0.5)',
    fill: 'rgba(209, 65, 49, 0.5)',
    adjusted: /^rgba\(\d+, \d+, \d+, 0\.5\)$/
  },
  { label: 'translucent hex', value: '#d1413180', fill: 'rgba(209, 65, 49, 0.5)', adjusted: /^#[0-9a-f]{6}80$/ },
  { label: 'modern rgb()', value: 'rgb(209 65 49 / 40%)', fill: 'rgba(209, 65, 49, 0.4)', adjusted: /^rgb\(\d+ \d+ \d+ \/ 0\.4\)$/ },
  { label: 'hsl()', value: 'hsl(5 63% 51%)', adjusted: /^#[0-9a-f]{6}$/ },
  { label: 'zero opacity', value: '#d1413100', fill: 'rgba(209, 65, 49, 0)', adjusted: /^#[0-9a-f]{6}00$/ }
];

for (const c of cases) {
  step(`${c.label}: save, adjust, undo`);
  await paste(c.value);
  // The editor redraws a moment after the project saves: the picker opens on the color once the editor has it.
  await eventually(async () => {
    const opened = await pickerState();
    assert.equal(opened.text, c.value, `${c.label}: the picker opens on the saved color`);
    assert.ok(opened.placed, `${c.label}: with it placed in the area, not black`);
  });
  assert.equal(await text().inputValue(), c.value, `${c.label}: the text field keeps what was typed`);
  if (c.fill) await eventually(async () => assert.equal(await swatch(), c.fill, `${c.label}: the swatch shows the color as it renders`));

  // Opening and closing the picker rewrites nothing.
  const rev = await settled();
  await openPicker();
  await closePicker();
  assert.equal(await settled(), rev, `${c.label}: opening the picker does not touch the project`);
  assert.equal(await saved(), c.value, `${c.label}: and leaves the saved text alone`);

  // Adjusting straight after the paste is its own undo step, so undo comes back to the pasted text.
  await nudge();
  await eventually(async () => {
    const now = await saved();
    assert.notEqual(now, c.value, `${c.label}: the hue step changed the color`);
    assert.match(now, c.adjusted, `${c.label}: the adjusted color keeps its notation and opacity`);
  });
  const adjusted = await saved();
  await eventually(async () => assert.equal(await text().inputValue(), adjusted, `${c.label}: the text field follows the picker`));
  await undo();
  await eventually(async () => assert.equal(await saved(), c.value, `${c.label}: undo returns the typed text`));
  await eventually(async () => assert.equal(await text().inputValue(), c.value, `${c.label}: the text field follows the undo`));
}

step('a run of steps in the picker is one undo step');
await paste('rgb(209, 65, 49)');
await eventually(async () => assert.equal(await swatch(), 'rgb(209, 65, 49)', 'the editor shows the pasted color before the run starts'));
await nudge(12);
await eventually(async () => assert.match(await saved(), /^#[0-9a-f]{6}$/, 'the last step reached is what is saved'));
await settled();
await undo();
await eventually(async () => assert.equal(await saved(), 'rgb(209, 65, 49)', 'the whole run is one undo step'));

step('each format survives closing and reopening the project');
/** A colour in Colors: its row, which opens its picker (#6742), the value it shows and its swatch. */
const named = (name) => {
  const picker = section('Colors').locator(`button.color-pick-row[aria-label^="${name} color,"]`);
  return { picker, value: picker.locator('.ss-color-value'), fill: picker.locator('.color-pick-fill') };
};
/** A row in Colors by its own name: another row's picker can mention a color by name, so matching text would pick that row too. */
const colorRow = (name) =>
  section('Colors')
    .locator('[data-ss-row]')
    .filter({ has: win.locator('.ss-color-name', { hasText: new RegExp(`^${name.replace(/[()]/g, '\\$&')}\\s*$`) }) });
const reopenCases = [
  { name: 'Accent', value: '#d43', fill: 'rgb(221, 68, 51)' },
  { name: 'Cards and panels', value: '#d14131', fill: 'rgb(209, 65, 49)' },
  { name: 'Primary text', value: 'rgba(209, 65, 49, 0.5)', fill: 'rgba(209, 65, 49, 0.5)' }
];
await showTab('Colors');
for (const c of reopenCases) {
  // Typed in the colour's picker, the one place it is changed in Colors.
  await typeInPicker(c.value, named(c.name).picker);
  await eventually(async () =>
    assert.equal(
      await win.evaluate(
        async (id) => (await window.builder.project.snapshot()).state.tokens.overrides[id],
        { Accent: 'color.accent', 'Cards and panels': 'color.surface', 'Primary text': 'color.text' }[c.name]
      ),
      c.value,
      `${c.name} is saved as typed`
    )
  );
}
await eventually(async () => assert.equal(await cta(), 'rgb(209, 65, 49)', 'the preview button has exactly the pasted color'), 20000);
await settled();
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
const reopened = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(reopened.ok, `the project reopens: ${JSON.stringify(reopened)}`);
await win.waitForSelector('.editor');
await showRightPanel(win, 'styles');
await win.locator('#dock-panel-styles').waitFor();
await eventually(async () => assert.equal(await text().inputValue(), 'rgb(209, 65, 49)', 'the saved RGB text is still there'));
await eventually(async () =>
  assert.equal((await pickerState()).text, 'rgb(209, 65, 49)', 'the reopened picker opens on the saved red, not black')
);
assert.equal(await swatch(), 'rgb(209, 65, 49)', 'the reopened swatch shows the saved red');
for (const c of reopenCases) {
  const row = named(c.name);
  await eventually(async () => assert.equal(await row.value.innerText(), c.value, `${c.name}: the saved text is still there`));
  await eventually(async () =>
    assert.equal((await pickerState(row.picker)).text, c.value, `${c.name}: the reopened picker opens on the saved color, not black`)
  );
  assert.equal(
    await row.fill.evaluate((el) => getComputedStyle(el).backgroundColor),
    c.fill,
    `${c.name}: the reopened swatch shows the saved color`
  );
}
await typeInPicker('#b03a2e');
await eventually(async () => assert.equal(await saved(), '#b03a2e', 'an adjustment on a reopened project saves'));
await undo();
await eventually(async () => assert.equal(await saved(), 'rgb(209, 65, 49)', 'undo returns the typed text'));

step('a color only the browser can resolve still starts the picker from itself');
await paste('color-mix(in srgb, #ff0000 50%, #0000ff)');
await eventually(async () => {
  const opened = await pickerState();
  assert.equal(opened.text, 'color-mix(in srgb, #ff0000 50%, #0000ff)', 'the picker shows the saved mix');
  assert.ok(opened.placed, 'the mixed color is placed in the picker');
});
await typeInPicker('#336699');
await eventually(async () => assert.equal(await saved(), '#336699', 'a pick replaces the mix with a plain color'));
await eventually(async () => assert.equal(await text().inputValue(), '#336699', 'the editor shows that pick before the next draft'));

step('a color that follows the surrounding text shows its link and can be given its own color');
await paste('currentcolor');
await eventually(async () => assert.equal(await saved(), 'currentcolor'));
await row().locator('.color-pick.linked').waitFor();
await row().getByText('Same as the text around it').waitFor();
assert.equal(await swatch(), 'rgba(0, 0, 0, 0)', 'the linked color has no swatch of its own');
await row().getByRole('button', { name: 'Use its own color' }).click();
await eventually(async () => assert.notEqual(await saved(), 'currentcolor', 'the color is independent again'));
await typeInPicker('#336699');
await eventually(async () => assert.equal(await saved(), '#336699', 'a pick replaces it with a plain color'));
await eventually(async () => assert.equal(await text().inputValue(), '#336699', 'the editor shows the replacement before the next draft'));
await paste('rgb(255, 0 0)');
await eventually(async () =>
  assert.equal(await swatch(), 'rgba(0, 0, 0, 0)', 'text that is not a color leaves nothing painted, not the color before it')
);

step('a white brand color is flagged where it is set, with a readable text color on offer');
const overrideOf = (id) => win.evaluate(async (t) => (await window.builder.project.snapshot()).state.tokens.overrides[t], id);
const overridesNow = () => win.evaluate(async () => (await window.builder.project.snapshot()).state.tokens.overrides);
const basics = () => section('Basics').locator('.ss-contrast');
const pairRow = (use) =>
  basics()
    .locator('.ss-pair')
    .filter({ has: win.locator('.ss-pair-use', { hasText: new RegExp(`^${use}$`) }) });
const headerCta = frame.locator('.so-header__cta').first();
const colorsOf = (loc) => loc.evaluate((el) => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
await paste('#ffffff');
await eventually(async () =>
  assert.match(
    await pairRow('Button text').innerText(),
    /1\.00:1\s+Needs 4\.5:1/,
    'the button at rest reads as unreadable beside the color that was just set'
  )
);
assert.match(await pairRow('Button text on hover').innerText(), /10\.92:1\s+Readable/, 'the hover state is shown separately, and readable');
assert.match(await pairRow('Brand-colored links on the page').innerText(), /Needs 4\.5:1/, 'brand-colored text on the page is flagged too');
const contrastAnnouncement = win
  .locator('#dock-panel-styles')
  .getByRole('status')
  .filter({ hasText: /^Low contrast:/ });
await eventually(async () =>
  assert.match(await contrastAnnouncement.innerText(), /Low contrast: .*Button text/, 'the unreadable pair is announced')
);
await eventually(
  async () =>
    assert.deepEqual(
      await colorsOf(headerCta),
      { color: 'rgb(255, 255, 255)', background: 'rgb(255, 255, 255)' },
      'the header button in the preview really is white on white'
    ),
  20000
);
// In Colors each problem is said once, on the colour to change, and the list holds no warning text (#6742). No shade
// of a white brand fixes both, so the links are Brand's to fix and the button text is Text on brand color's.
await showTab('Colors');
await colorRow('Border').waitFor();
await eventually(async () =>
  assert.equal(await colorRow('Brand').locator('.ss-color-warn').count(), 1, 'Brand carries a warning for the links in it')
);
assert.equal(
  await colorRow('Text on brand color').locator('.ss-color-warn').count(),
  1,
  'Text on brand color carries one for the button text it can fix'
);
assert.equal(await colorRow('Border').locator('.ss-color-warn').count(), 0, 'a color in no pair carries no warning');
assert.equal(await section('Colors').locator('.ss-flag').count(), 0, 'the list says what is wrong only in a picker');
await openPicker(colorRow('Brand').locator('[data-color-pick]'));
const brandSays = await pop.locator('.ss-pick-contrast').innerText();
assert.match(brandSays, /links/i, "Brand's picker says its links are hard to read");
assert.doesNotMatch(brandSays, /button text/i, 'and leaves the button text to the colour that fixes it');
await closePicker();
await openPicker(colorRow('Text on brand color').locator('[data-color-pick]'));
assert.match(await pop.locator('.ss-pick-contrast').innerText(), /button text/i, 'the button text is said in its own picker');
assert.equal(await pop.getByRole('button', { name: /Use dark text/ }).count(), 1, 'with the dark text that fixes it');
await closePicker();
await showTab('Basics');
assert.match(
  await basics().innerText(),
  /To keep the brand color as it is: dark text fixes button text, but makes [\s\S]*hard to read\.[\s\S]*Links stay hard to read\.[\s\S]*Change Brand \(strong\) to fix what dark text breaks/,
  'the offer says what it would leave hard to read, before it is taken, as the alternative to darkening the brand'
);
const rest = await settled();
const before = await overridesNow();
await basics()
  .getByRole('button', { name: /Use dark button text/ })
  .click();
await eventually(async () => assert.equal(await overrideOf('color.on-brand'), '#14181a', 'the offer sets the foreground token'));
assert.deepEqual(await overridesNow(), { ...before, 'color.on-brand': '#14181a' }, 'and changes nothing else');
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Brand color value',
    'focus lands on the Brand value, not on the page, when the offer goes'
  )
);
await eventually(async () =>
  assert.match(await pairRow('Button text').innerText(), /17\.86:1\s+Readable/, 'the button is readable at rest')
);
assert.match(
  await pairRow('Button text on hover').innerText(),
  /1\.63:1\s+Needs 4\.5:1/,
  'and the cost to the hover state is shown, not hidden'
);
assert.match(await basics().innerText(), /Brand \(strong\)/, 'with the other color to change for it named');
await showTab('Colors');
await openPicker(colorRow('Brand (strong)').locator('[data-color-pick]'));
await pop.locator('.ss-pick-fold > summary').click();
await eventually(async () =>
  assert.match(
    await pop.locator('.ss-contrast-block').innerText(),
    /Button text on hover[\s\S]*Needs 4\.5:1/i,
    "the hover color's picker lists the hover pair, with its ratio, in its fold"
  )
);
await closePicker();
await eventually(
  async () =>
    assert.deepEqual(
      await colorsOf(headerCta),
      { color: 'rgb(20, 24, 26)', background: 'rgb(255, 255, 255)' },
      'the header button in the preview now reads'
    ),
  20000
);
// The editor's overlay catches the pointer, so a real hover is out of reach; the :hover rule paints --so-btn-bg-hover, which is the color the hover ratio is measured on.
await eventually(
  async () =>
    assert.equal(
      await headerCta.evaluate((el) => getComputedStyle(el).getPropertyValue('--so-btn-bg-hover').trim()),
      '#16443a',
      'the preview button hovers to the color the hover ratio is measured on'
    ),
  20000
);
await undo();
await eventually(async () => assert.equal(await overrideOf('color.on-brand'), undefined, 'one undo takes back the offer'));
assert.deepEqual(await overridesNow(), before, 'and only the offer');
await showTab('Basics');
await eventually(async () => assert.match(await pairRow('Button text').innerText(), /1\.00:1\s+Needs 4\.5:1/, 'the flag returns with it'));
assert.ok((await settled()) > rest, 'the offer was a change of its own');
await paste('rgba(209, 65, 49, 0.5)');

step('a color that follows another stays linked');
await paste('rgba(209, 65, 49, 0.5)');
await showTab('Colors');
// Linked from its picker, where Colors keeps everything about a colour (#6742).
await openPicker(colorRow('Brand (strong)').locator('[data-color-pick]'));
await pop.getByRole('combobox', { name: 'Link to' }).selectOption('color.brand');
await eventually(async () => assert.match(await pop.innerText(), /Same as Brand/, 'the open picker turns to the link'));
await closePicker();
const linked = colorRow('Brand (strong)');
await eventually(async () =>
  assert.match(await linked.locator('.color-pick').getAttribute('class'), /\blinked\b/, 'a linked color is drawn as linked')
);
await eventually(async () =>
  assert.match(await linked.locator('[data-color-pick]').getAttribute('aria-label'), /same as Brand/, 'and its row says what it follows')
);
await eventually(async () =>
  assert.equal(
    await linked.locator('.color-pick-fill').evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgba(209, 65, 49, 0.5)',
    'it shows the color it follows, opacity included'
  )
);
await openPicker(linked.locator('[data-color-pick]'));
assert.match(await pop.innerText(), /Same as Brand/, 'its picker says what it follows, with no controls of its own');
assert.equal(await pop.locator('.color-pop-area').count(), 0, 'nothing to drag');
await closePicker();
await eventually(async () => {
  const link = await win.evaluate(async () => (await window.builder.project.snapshot()).state.tokens.overrides['color.brand-strong']);
  assert.deepEqual(link, { token: 'color.brand' }, 'the link is saved as a link');
});

step('a color of your own keeps its picker, and follows another color until it is given its own again');
const customs = () => win.evaluate(async () => (await window.builder.project.snapshot()).state.tokens.custom);
const customValue = async (id) => (await customs()).find((t) => t.id === id)?.value;
await showTab('Yours');
const yours = section('Yours');
const form = yours.locator('.ss-new-style');
// The form opens on demand, from Add style.
await yours.locator('.ss-custom-add').click();
await form.getByLabel('Name').fill('Sea');
await form.getByLabel('Value').fill('#2e8b57');
await form.getByRole('button', { name: 'Add style' }).click();
await eventually(async () => assert.equal(await customValue('color.custom-sea'), '#2e8b57', 'the new color is saved'));
const sea = yours.locator('[data-token-id="color.custom-sea"]');
// A style of your own is a summary row that opens to edit.
await sea.locator('.ss-custom-toggle').click();
await typeInPicker('#225544', sea.locator('.color-pick'));
await eventually(async () => assert.equal(await customValue('color.custom-sea'), '#225544', 'its picker saves a color of its own'));
await sea.getByLabel('Same as', { exact: true }).selectOption('color.brand');
await eventually(async () =>
  assert.deepEqual(await customValue('color.custom-sea'), { token: 'color.brand' }, 'it follows Brand as a link')
);
await eventually(async () => assert.equal(await sea.locator('.color-pick').count(), 0, 'a linked color has no picker of its own'));
const seaSwatch = () => sea.locator('.ss-custom-mark.color i').evaluate((el) => getComputedStyle(el).backgroundColor);
await eventually(async () => assert.equal(await seaSwatch(), 'rgba(209, 65, 49, 0.5)', 'the linked swatch paints the color it follows'));
await paste('#336699');
await eventually(async () => assert.equal(await seaSwatch(), 'rgb(51, 102, 153)', 'and follows it when Brand changes'));
const brandNow = await saved();
await showTab('Yours');
await sea.getByLabel('Same as', { exact: true }).selectOption('');
await eventually(async () => assert.equal(await customValue('color.custom-sea'), brandNow, 'unlinking keeps the color it showed'));
await undo();
await eventually(async () =>
  assert.deepEqual(await customValue('color.custom-sea'), { token: 'color.brand' }, 'one undo returns to the link')
);
await sea.getByLabel('Same as', { exact: true }).selectOption('');
await eventually(async () => assert.equal(await customValue('color.custom-sea'), brandNow, 'and it can be unlinked again'));
await eventually(async () =>
  assert.doesNotMatch(await sea.locator('.color-pick').getAttribute('class'), /\blinked\b/, 'and its picker is back')
);

step('a text style of your own opens in Text');
await yours.locator('.ss-custom-add').click();
await form.getByLabel('Kind').selectOption('text');
await form.getByLabel('Name').fill('Callout');
await form.getByRole('button', { name: 'Add style' }).click();
await eventually(async () => assert.ok(await customValue('text.custom-callout'), 'the text style is saved'));
// A new text style opens where it lands in Yours, with its way to Text showing.
await eventually(async () =>
  assert.equal(
    await yours.locator('[data-token-id="text.custom-callout"] .ss-custom-toggle').getAttribute('aria-expanded'),
    'true',
    'the new text style opens where it lands'
  )
);
await yours
  .locator('[data-token-id="text.custom-callout"]')
  .getByRole('button', { name: /Edit text style/ })
  .click();
const callout = section('Text').locator('[data-token-id="text.custom-callout"] .ss-text-toggle');
await eventually(async () => assert.equal(await win.locator('#site-styles-section-tok-text').isVisible(), true, 'the jump opens Text'));
await eventually(async () => assert.equal(await callout.getAttribute('aria-expanded'), 'true', 'opened at that style'));
await eventually(async () => assert.equal(await callout.evaluate((el) => el === document.activeElement), true, 'and lands on it'));
await eventually(async () => {
  const inView = await callout.evaluate((el) => {
    const scroller = el.closest('.panel-body');
    const top = scroller.querySelector('.insp-head')?.getBoundingClientRect().bottom ?? scroller.getBoundingClientRect().top;
    const r = el.getBoundingClientRect();
    return r.top >= top - 1 && r.bottom <= scroller.getBoundingClientRect().bottom + 1;
  });
  assert.equal(inView, true, 'scrolled into view below the panel header');
});
await section('Text').locator('[data-token-id="text.custom-callout"]').getByLabel('Weight of Callout').selectOption('700');
await eventually(async () =>
  assert.equal((await customValue('text.custom-callout'))?.weight, 700, 'its editor changes the custom text style')
);

step('a palette made from the brand previews without saving, applies in one step, and one undo puts every color back');
await showTab('Colors');
const palette = section('Colors').getByTestId('ss-harmony-fold');
if ((await palette.getAttribute('open')) === null) await palette.getByText('Make a palette from brand', { exact: true }).click();
const harmony = palette.locator('.ss-harmony');
await harmony.waitFor();
await harmony.getByText('Colors in this palette', { exact: true }).click();
const proposedColors = harmony.getByRole('list', { name: 'Proposed colors', exact: true });
await proposedColors.waitFor();
const overrides = () => win.evaluate(async () => (await window.builder.project.snapshot()).state.tokens.overrides);
const pageBackground = () => frame.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor);
const rgbOf = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const beforePalette = await overrides();
const beforeBackground = await pageBackground();
const atRest = await settled();
const chips = async () =>
  Object.fromEntries(await proposedColors.getByRole('listitem').evaluateAll((els) => els.map((el) => [el.dataset.role, el.dataset.value])));
const drawnPage = () =>
  harmony
    .locator('.ss-harmony-pair .ss-specimen')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
assert.equal(
  await harmony.getByRole('radio', { name: 'Neutral', exact: true }).getAttribute('aria-checked'),
  'true',
  'Neutral is offered first'
);
const neutral = await chips();
const neutralPage = await drawnPage();
const tinted = harmony.getByRole('radio', { name: 'Tinted', exact: true });
await tinted.click();
await eventually(async () => assert.equal(await tinted.getAttribute('aria-checked'), 'true', 'the mood is chosen'));
const proposed = await chips();
assert.notEqual(proposed['color.background'], neutral['color.background'], 'each mood proposes its own colors');
assert.notEqual(await drawnPage(), neutralPage, 'and the preview is drawn in them');
assert.equal(await drawnPage(), rgbOf(proposed['color.background']), 'its page in the proposed background');
for (const id of [
  'color.background',
  'color.surface',
  'color.surface-alt',
  'color.border',
  'color.text',
  'color.muted',
  'color.brand',
  'color.brand-strong',
  'color.on-brand',
  'color.accent',
  'color.inverse',
  'color.on-inverse',
  'color.focus'
])
  assert.match(proposed[id] ?? '', /^#[0-9a-f]{6}$/, `the preview names ${id}`);
assert.match(
  await harmony.locator('.ss-harmony-pair .ss-harmony-verdict').first().textContent(),
  /^Readable$/,
  'and says, under it, that the proposal is readable'
);
assert.equal(await settled(), atRest, 'choosing a mood only previews it');
assert.deepEqual(await overrides(), beforePalette, 'and saves nothing');
assert.equal(await pageBackground(), beforeBackground, 'nor changes the page');
const useTinted = harmony.getByRole('button', { name: 'Use the tinted palette' });
await useTinted.click();
// What the site shows: a color the palette shares with the theme needs no saved value of its own.
const siteColor = (id) =>
  frame
    .locator('html')
    .evaluate((el, name) => getComputedStyle(el).getPropertyValue(name).trim().toLowerCase(), `--so-${id.replace(/[^a-zA-Z0-9]+/g, '-')}`);
await eventually(async () => {
  for (const [id, value] of Object.entries(proposed)) assert.equal(await siteColor(id), value, `${id} is the previewed color`);
});
assert.equal((await overrides())['color.background'], proposed['color.background'], 'saved as the site background');
assert.equal(await settled(), atRest + 1, 'in one step');
await eventually(async () =>
  assert.equal(await pageBackground(), rgbOf(proposed['color.background']), 'the page shows the new background')
);
await eventually(async () =>
  assert.equal(
    await win.locator('.toast', { hasText: 'Your site now uses the tinted palette.' }).getByRole('button', { name: 'Undo' }).count(),
    1,
    'and says so, with an Undo'
  )
);
await eventually(async () =>
  assert.equal(await useTinted.getAttribute('aria-disabled'), 'true', 'the palette in use is not offered again')
);
await undo();
await eventually(async () => assert.deepEqual(await overrides(), beforePalette, 'one undo puts every color back, links included'));
await eventually(async () => assert.equal(await pageBackground(), beforeBackground, 'and the page with them'));
await eventually(async () => assert.equal(await useTinted.getAttribute('aria-disabled'), null, 'and offers the palette again'));

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ncolors: passed');
