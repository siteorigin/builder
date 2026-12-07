// The canvas as a visitor who asks for reduced motion sees it (#3491), through the real preview: a code component whose
// CSS and script each check the preference. Zoom's Reduced motion turns both to `reduce` at once (its media query and
// its `matchMedia` listener), while the editor itself keeps this computer's setting; a preview loaded afresh reads
// `reduce` from its first script; off, both go back. Nothing of it is saved: the project opened again starts off.
// (Playwright's own launch tells every page it prefers no reduction, which stands in for this computer's setting.)
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const PROBE = `<script>
\tlet { class: className = '' } = $props();
\t// Read as the component starts in the browser, before any effect: what a page's own first check sees.
\tconst query = typeof window === 'undefined' ? null : matchMedia('(prefers-reduced-motion: reduce)');
\tconst read = () => (query?.matches ? 'reduce' : 'no-preference');
\tconst first = query ? read() : 'unread';
\tlet now = $state(first);
\t$effect(() => {
\t\tif (!query) return;
\t\tconst changed = () => (now = read());
\t\tchanged();
\t\tquery.addEventListener('change', changed);
\t\treturn () => query.removeEventListener('change', changed);
\t});
</script>

<section class="motion-probe {className}" data-first={first} data-now={now}><p>Motion probe</p></section>

<style>
\t.motion-probe { --motion: moving; }
\t@media (prefers-reduced-motion: reduce) {
\t\t.motion-probe { --motion: still; }
\t}
</style>
`;

const { WORK, cleanup } = scratch('reduced-motion');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Motion Preview', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
const dir = (await win.evaluate(() => window.builder.projects.recents())).find((r) => r.name === 'Motion Preview').dir;
await win.evaluate(() => window.builder.app.setSettings({ developerMode: true }));
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r;
    },
    [operations, label]
  );
async function frame() {
  const content = await (await win.locator('.frame-box iframe').elementHandle()).contentFrame();
  if (!content) throw new Error('the preview frame has no page');
  return content;
}
/** What the probe's stylesheet and script say now, read in the canvas's page. */
const probe = () =>
  eventually(async () => {
    const r = await (
      await frame()
    ).evaluate(() => {
      const el = document.querySelector('.motion-probe');
      return el && el.dataset.first !== 'unread'
        ? { css: getComputedStyle(el).getPropertyValue('--motion').trim(), first: el.dataset.first, now: el.dataset.now }
        : null;
    });
    assert.ok(r, 'the probe is on the page and its script has run');
    return r;
  }, 30000);
const shows = (want, what) => eventually(async () => assert.deepEqual(await probe(), want, what), 15000);
const editorReduced = () => win.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
const zoom = win.locator('.toolbar .zoom-btn');
async function toggleReducedMotion() {
  await zoom.click();
  const row = win.getByRole('menuitemcheckbox', { name: /Reduced motion/ });
  await row.click();
  await win.getByRole('menu').waitFor({ state: 'detached' });
}

const s0 = await win.evaluate(() => window.builder.project.snapshot());
const home = s0.state.pages[s0.state.site.homePageId];
const made = await apply([{ type: 'component.createCode', name: 'Motion probe', source: PROBE }], 'Create Motion probe');
await apply(
  [{ type: 'node.insert', owner: { kind: 'page', id: home.id }, parentId: null, index: 1, definitionId: made.results[0].definitionId }],
  'Insert Motion probe'
);

step('off, the canvas follows this computer’s setting');
await shows(
  { css: 'moving', first: 'no-preference', now: 'no-preference' },
  'the probe moves, as for a visitor who has not asked for less motion'
);
assert.doesNotMatch(await zoom.getAttribute('aria-label'), /reduced motion/);

step('Reduced motion turns the page’s media query and its matchMedia listener to reduce at once, and only the page');
await zoom.click();
const row = win.getByRole('menuitemcheckbox', { name: /Reduced motion/ });
assert.equal(await row.getAttribute('aria-checked'), 'false', 'Zoom’s menu offers it, off');
await row.click();
await win.getByRole('menu').waitFor({ state: 'detached' });
await shows(
  { css: 'still', first: 'no-preference', now: 'reduce' },
  'the stylesheet and the listener both answer reduce, on the page already open'
);
assert.match(await zoom.getAttribute('aria-label'), /; reduced motion$/, 'Zoom says the canvas shows reduced motion');
assert.equal(await editorReduced(), false, 'the editor itself keeps this computer’s setting');
await zoom.click();
assert.equal(await win.getByRole('menuitemcheckbox', { name: /Reduced motion/ }).getAttribute('aria-checked'), 'true');
await win.keyboard.press('Escape');

step('a preview loaded afresh reads reduce from its first script');
const sessionBefore = await (await frame()).evaluate(() => window.name);
await win.evaluate(() => window.builder.project.retryPreview());
await eventually(
  async () => assert.notEqual(await (await frame()).evaluate(() => window.name), sessionBefore, 'the preview loads again'),
  60000
);
await shows({ css: 'still', first: 'reduce', now: 'reduce' }, 'a new page starts as for a visitor who asks for less motion');

step('off again, the page goes back to this computer’s setting');
await toggleReducedMotion();
await shows({ css: 'moving', first: 'reduce', now: 'no-preference' }, 'the stylesheet and the listener both answer as before');
assert.doesNotMatch(await zoom.getAttribute('aria-label'), /reduced motion/);

step('never saved: the project opened again starts off');
await toggleReducedMotion();
await shows({ css: 'still', first: 'reduce', now: 'reduce' }, 'on again before the project closes');
await win.evaluate(() => window.builder.projects.close());
assert.ok((await win.evaluate((d) => window.builder.projects.open(d), dir)).ok, 'the project opens again');
await zoom.waitFor({ timeout: 60000 });
await shows({ css: 'moving', first: 'no-preference', now: 'no-preference' }, 'the reopened canvas follows this computer’s setting');
assert.doesNotMatch(await zoom.getAttribute('aria-label'), /reduced motion/);

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nreduced-motion: passed');
