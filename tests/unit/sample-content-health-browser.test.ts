/**
 * Sample content in Project health, in a real browser (#1640, #1782): listed apart from the warnings, by place, each
 * finding leads to its field and can be kept as it is, which this project's workspace state remembers for that finding
 * alone, with an Undo; a read-only project offers no keeping.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { uncheckedAltMessage, validateState } from '@pipeline/validate';
import { ASSET_ALT_UNCHECKED } from '@shared/asset-alt';
import { isSampleFinding, keptSampleKey, samplePlace } from '@pipeline/sample-content';
import { sampleDiagnostics, sampleGroups, sampleInventory } from '../../src/renderer/src/lib/sample-review';
import { draftBlockers } from '../../src/renderer/src/lib/draft-page';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://sample-health.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { DeletePageModal, DraftPageModal } from ${renderer('panels/Dialogs')};`,
  `import { useStore } from ${renderer('store')};`,
  'const snapshot = (diagnostics) => ({ state: window.__project, revision: 1, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics, ...(window.__readOnly ? { readOnly: { reason: "Another copy has it open." } } : {}) });',
  // Opened at a section when a test asks, as the Export dialog's line opens it at its warnings (#4050).
  "flushSync(() => useStore.setState({ screen: 'editor', modal: window.__section ? { kind: 'health', section: window.__section } : { kind: 'health' }, keptSampleContent: [], snapshot: snapshot(window.__diagnostics) }));",
  // Project health, or the page review it hands over to (#6940): the editor shows one dialog at a time.
  // Each visit of Project health its own (window.__reopen).
  'let visit = 0;',
  'const Shown = () => { const m = useStore((s) => s.modal); return m?.kind === "delete-page" ? h(DeletePageModal, { pageId: m.pageId, back: m.back }) : m?.kind === "draft-page" ? h(DraftPageModal, { pageId: m.pageId, label: m.label, opening: m.opening, back: m.back }) : h(HealthModal, { key: visit }); };',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Shown)));",
  // The project as main sends it again, without what was kept; `extra` sets its revision and History when a test needs them.
  'window.__send = (diagnostics, extra) => flushSync(() => useStore.setState({ snapshot: { ...snapshot(diagnostics), ...extra } }));',
  'window.__kept = () => useStore.getState().keptSampleContent;',
  'window.__selected = () => useStore.getState().selection;',
  'window.__opened = () => ((s) => [s.post, s.postReveal?.text?.words, s.sampleReview?.at?.area])(useStore.getState());',
  'window.__where = () => [useStore.getState().modal, useStore.getState().leftTab];',
  'window.__review = () => useStore.getState().sampleReview;',
  // Project health closed and opened again at its sample content.
  "window.__reopen = () => { visit++; flushSync(() => useStore.setState({ modal: { kind: 'health', section: 'samples' } })); };"
].join('\n');

/**
 * The preload bridge: every call answers nothing, and each workspace state saved is recorded on window.__saved; each
 * edit applied (window.__applied) and History step undone (window.__undone) is recorded and answered as done.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__saved = [];
  window.__applied = [];
  window.__undone = [];
  const own = {
    saveLocalState: async (state, key) => void window.__saved.push([state, key]),
    resolveConflict: async () => ({ ok: true, saved: [] }),
    // Answered at once, or, with window.__holdApply set, when the test calls window.__answer (with a reply of its own, or done).
    apply: async (batch, opts) => {
      window.__applied.push([batch, opts?.label]);
      const done = { ok: true, revision: 2, entryId: 'e' + window.__applied.length };
      return window.__holdApply ? new Promise((resolve) => { window.__answer = (r) => resolve(r ?? done); }) : done;
    },
    undoEntry: async (entryId, key) => (
      window.__undone.push([entryId, key]),
      window.__refuseUndo ? { ok: false, revision: 2, error: { code: 'CONFLICT', message: 'That step can’t be undone on its own.' } } : { ok: true, revision: 3 }
    )
  };
  const project = new Proxy({}, { get: (_, key) => (Object.hasOwn(own, key) ? own[key] : any('project.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'sample-health',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Project health did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('sample content in Project health (#1640)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const found = validateState(state).filter((d) => d.code.startsWith('SAMPLE_'));
  // The starter's sample contact details (#1633), which Project health lists beside them with their own choices.
  const contacts = sampleDiagnostics(sampleGroups(state), []);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (
    readOnly = false,
    {
      section,
      diagnostics = found,
      project = state,
      height = 900
    }: { section?: string; diagnostics?: object[]; project?: typeof state; height?: number } = {}
  ) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__diagnostics = ${json(diagnostics)}; window.__readOnly = ${readOnly}; window.__section = ${json(section ?? null)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('[data-group="review"] .health-row').first().waitFor();
  };

  const warnings = () => page.locator('[data-group="warnings"] .health-row');
  // An unpublished starter's sample contact details are review before publishing, as the status bar counts them (#4080).
  const review = () => page.locator('[data-group="review"] .health-row');
  // Sample content is listed apart from the warnings, by place and section (#1782).
  const panel = () => page.locator('[data-group="samples"]');
  const items = () => panel().locator('.health-row');
  const row = (text: string) => items().filter({ hasText: text });
  const toggle = (place: string) => panel().locator('.sample-area-toggle', { hasText: place });
  /** A row's own actions, without its check's options (#4553), which every advisory row ends with. */
  const actions = (r: ReturnType<Page['locator']>) => r.getByRole('button').and(page.locator(':not(.health-rule-menu)'));
  /** The footer's receipt that says something (the other stays mounted, empty, so its first words are said). */
  const receipt = () => page.locator('.health-receipt-item:not(.empty) .health-receipt-text');

  it('lists each finding apart from the warnings, with the way to its field and a way to keep it, and remembers the one kept', async () => {
    await open();
    expect(contacts.map((d) => d.code)).toEqual(['SAMPLE_CONTACT', 'SAMPLE_CONTACT', 'SAMPLE_CONTACT']);
    // The starter's contact details are review before publishing, not warnings; its sample content is counted under its own heading.
    expect(await review().count()).toBe(contacts.length);
    expect(await panel().locator('h3').textContent()).toBe(`Sample content ${found.length}`);
    // So many places are folded to their names and counts, which add up to every item, and draw none of their items
    // until opened (#5315).
    const counts = await panel().locator('.sample-area-toggle .health-count').allTextContents();
    expect(counts.reduce((n, c) => n + Number(c), 0)).toBe(found.length);
    expect(await items().count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Keep as is' }).count()).toBe(0);
    expect(await toggle('Home page').getAttribute('aria-expanded')).toBe('false');
    await toggle('Home page').click();
    await toggle('Site settings').click();
    expect(await toggle('Home page').getAttribute('aria-expanded')).toBe('true');
    const heading = 'Calm, considered spaces for everyday life';
    const kept = found.find((d) => d.message.includes(heading))!;
    // The words lead the row, with what holds them under them; each action is named by its item (#5886).
    await expect.poll(() => actions(row(heading)).allTextContents()).toEqual(['Go to field', ' ', 'Keep']);
    expect(await row(heading).locator('.sample-words').textContent()).toBe(heading);
    expect(await row(heading).locator('.sample-what').textContent()).toBe(', Heading');
    expect(
      await row(heading)
        .getByRole('button', { name: /^Keep as is, Heading “Calm, considered spaces for everyday…”/ })
        .count()
    ).toBe(1);
    expect(
      await row(heading)
        .getByRole('button', { name: /^Fix with AI, Heading “Calm, considered spaces for everyday…”/ })
        .count()
    ).toBe(1);
    expect(await actions(row('Site description')).allTextContents()).toEqual(['Go to Default search description', ' ', 'Keep']);
    const homeCount = () => toggle('Home page').locator('.health-count').textContent();
    const before = Number(await homeCount());
    await row(heading).getByRole('button', { name: 'Keep as is' }).click();
    expect(await page.evaluate('window.__saved')).toEqual([[{ keptSampleContent: [keptSampleKey(kept)] }, 'w1']]);
    expect(await page.evaluate('window.__kept()')).toEqual([keptSampleKey(kept)]);
    // What was kept, and what is left, is said in the footer with a way to take it back (the receipt shown: each kind
    // keeps its own live region mounted, empty until it has something to say).
    await expect
      .poll(() => page.locator('.health-receipt-item:not(.empty) .health-receipt-text').textContent())
      .toBe(`Kept “Calm, considered spaces for everyday…” as it is. ${found.length - 1} sample items left.`);
    // Main sends the project again without it: its row goes, the others stay.
    await page.evaluate(`window.__send(${json(found.filter((d) => d !== kept))})`);
    // (The place lists its first items, so the next one takes the kept one's place in the list.)
    await expect.poll(homeCount).toBe(String(before - 1));
    expect(await row(heading).count()).toBe(0);
    // Undo takes back exactly what that keep kept.
    await page.locator('.health-receipt').getByRole('button', { name: 'Undo' }).click();
    expect(await page.evaluate('window.__kept()')).toEqual([]);
    expect(await page.evaluate('window.__saved.at(-1)')).toEqual([{ keptSampleContent: [] }, 'w1']);
  });

  it('lists the starter’s entries under their collection, each opened by its own name and kept on its own (#6443)', async () => {
    const journal = createStarterState('journal', 'Kitchen notes', false);
    const samples = validateState(journal).filter((d) => d.code.startsWith('SAMPLE_'));
    const entries = samples.filter((d) => d.code === 'SAMPLE_STARTER_ENTRY');
    expect(entries).toHaveLength(3);
    await open(false, { project: journal, diagnostics: samples });
    const area = panel().locator('[data-area="collection:journal"]');
    expect(await area.locator('.sample-area-name').textContent()).toBe('Journal');
    expect(await area.locator('.health-count').textContent()).toBe('3');
    await area.locator('.sample-area-toggle').click();
    const title = 'Three questions to ask before you plan a kitchen';
    const entry = area.locator('.health-row').filter({ hasText: title });
    expect(await entry.locator('.sample-words').textContent()).toBe(title);
    expect(await entry.locator('.sample-what').textContent()).toBe(', Post');
    expect(await actions(entry).allTextContents()).toEqual(['Open post', 'Keep']);
    if (process.env.SHOT) await page.locator('.modal').first().screenshot({ path: process.env.SHOT });
    await entry.getByRole('button', { name: 'Keep as is' }).click();
    expect(await page.evaluate('window.__kept()')).toEqual([keptSampleKey(entries.find((d) => d.sample!.words === title)!)]);
  });

  it('names each field of a starter’s entry still the starter’s, each a way to it, and keeps the entry at once (#6931)', async () => {
    const journal = createStarterState('journal', 'Kitchen notes', true);
    const entry = Object.values(journal.collections.journal.entries).find((e) => e.title.startsWith('Three questions'))!;
    const project = applyOperations(journal, [
      { type: 'entry.update', collectionId: 'journal', entryId: entry.id, title: 'Our first job' }
    ]).state;
    const samples = validateState(project).filter((d) => d.code === 'SAMPLE_STARTER_ENTRY');
    await open(false, { project, diagnostics: [...contacts, ...samples] });
    const item = row('Our first job');
    expect(await item.locator('.sample-fields').textContent()).toBe('. Still from the starter: Excerpt, Featured image and Text');
    expect(await item.locator('.sample-fields button').allTextContents()).toEqual(['Excerpt', 'Featured image', 'Text']);
    if (process.env.SHOT) await panel().screenshot({ path: process.env.SHOT });
    await item.getByRole('button', { name: 'Keep as is, Post “Our first job”' }).click();
    expect(await page.evaluate('window.__kept()')).toEqual([keptSampleKey(samples.find((d) => d.owner!.id === entry.id)!)]);
    // Each link goes to its own field, and the review remembers where it was left.
    const words = samples.find((d) => d.owner!.id === entry.id)!.sample!.fields!.find((x) => x.label === 'Text')!.at.text!.words;
    for (const [label, text] of [
      ['Text', words],
      ['Excerpt', undefined],
      ['Featured image', undefined]
    ] as const) {
      await page.context().close();
      await open(false, { project, diagnostics: [...contacts, ...samples] });
      // Stand-ins for the writer's controls: the one the link is for takes the focus.
      const writer = `<div class="post-writer-holder"><input class="post-title-input" aria-label="Title"></div><div class="post-inspector">
        <div data-entry-field="excerpt"><textarea aria-label="Excerpt"></textarea></div>
        <div data-entry-field="featuredImage"><div class="insp-image-acts"><button aria-label="Featured image">Change</button></div></div>
      </div>`;
      await page.evaluate(`document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(writer)})`);
      await row('Our first job')
        .getByRole('button', { name: `${label}, Post “Our first job”` })
        .click();
      await expect.poll(() => page.evaluate('window.__where()')).toEqual([null, 'posts']);
      expect(await page.evaluate('window.__opened()')).toEqual([
        { collectionId: 'journal', entryId: entry.id },
        text,
        'collection:journal'
      ]);
      if (!text) await expect.poll(() => page.evaluate('document.activeElement?.ariaLabel')).toBe(label);
    }
  });

  describe('retiring what the starter put there (#6940)', () => {
    const journal = createStarterState('journal', 'Kitchen notes', false);
    const pageId = (s: ProjectState, title: string) => s.site.pageOrder.find((id) => s.pages[id].title === title)!;
    const sampleOf = (s: ProjectState) => validateState(s).filter(isSampleFinding);
    const place = (key: string) => panel().locator(`[data-area="${key}"]`);
    /** The project as main sends it once the step `e1` has made it `next`, with `findings` (its own, unless said). */
    const arrive = (next: ProjectState, findings = sampleOf(next)) =>
      page.evaluate(
        `window.__project = ${json(next)}; window.__send(${json(findings)}, ${json({
          revision: 2,
          history: {
            canUndo: true,
            canRedo: false,
            entries: [{ id: 'e1', label: 'e1', source: 'user', time: '', revision: 2, applied: true }]
          }
        })})`
      );
    /** The place keyboard focus is on, by its name. */
    const focusedPlace = () =>
      page.evaluate(`document.activeElement?.closest('.sample-area-head')?.querySelector('.sample-area-name')?.textContent ?? null`);
    const undoRetire = () => page.locator('.health-receipt .health-receipt-undo');

    it('makes a page a draft from its place, saying when the whole page is the starter’s, and offers Home nothing of the kind', async () => {
      // Contact out of both menus: no link the website shows holds its draft back, so it is made at once, as in Pages.
      const project = structuredClone(journal);
      const contact = pageId(project, 'Contact');
      for (const part of ['header', 'footer'] as const)
        for (const n of Object.values(project.site.shell[part]?.nodes ?? {}))
          if (n.kind === 'instance' && Array.isArray(n.props.links))
            n.props.links = n.props.links.filter((l) => (l as { link?: { target?: string } })?.link?.target !== contact);
      expect(draftBlockers(project, contact)).toEqual([]);
      await open(false, { project, diagnostics: sampleOf(project) });
      // Home is never retired here, though it says it is the starter's as a whole.
      await toggle('Home page').click();
      const home = place(`page:${project.site.homePageId}`);
      expect(await home.locator('.sample-retire-note').textContent()).toBe(
        'Every section on this page and its search settings are still as the starter made them, so the whole page is sample content. '
      );
      expect(await home.locator('.sample-retire-act').count()).toBe(0);
      await toggle('Contact page').click();
      expect(await place(`page:${contact}`).locator('.sample-retire-note').textContent()).toBe(
        'Every section on this page and its search settings are still as the starter made them, so the whole page is sample content. Taking a page out of the menu leaves it on the website.'
      );
      // Up and Down go from the place to its actions and on to its items.
      await toggle('Contact page').focus();
      await page.keyboard.press('ArrowDown');
      expect(await page.evaluate('document.activeElement?.textContent')).toBe('Make draft');
      await page.keyboard.press('ArrowDown');
      expect(await page.evaluate('document.activeElement?.textContent')).toBe('Delete page…');
      await page.keyboard.press('ArrowDown');
      expect(await page.evaluate(`!!document.activeElement?.closest('.health-row')`)).toBe(true);
      // A second click while the first is on its way asks for nothing more.
      await place(`page:${contact}`).getByRole('button', { name: 'Make draft, the Contact page' }).dblclick();
      const step: EditOperation[] = [{ type: 'page.update', pageId: contact, draft: true }];
      await expect
        .poll(() => page.evaluate('window.__applied'))
        .toEqual([[{ operations: step, expectedRevision: 1 }, 'Make page Contact a draft']]);
      await expect.poll(() => receipt().textContent()).toBe('Made the Contact page a draft, so the website leaves it out.');
      // Gone from the review once the project says so: focus carries on at the place that takes its row. Not before, when
      // another place's findings change first.
      const after = applyOperations(project, step).state;
      const homeArea = sampleInventory(project, sampleOf(project)).find((a) => a.key === `page:${project.site.homePageId}`)!;
      const homeFirst = keptSampleKey(homeArea.sections[0].items[0].d);
      expect(
        await panel()
          .locator(`[data-sample=${JSON.stringify(homeFirst)}]`)
          .count()
      ).toBe(1);
      await arrive(
        after,
        sampleOf(project).filter((d) => keptSampleKey(d) !== homeFirst)
      );
      await expect
        .poll(() =>
          panel()
            .locator(`[data-sample=${JSON.stringify(homeFirst)}]`)
            .count()
        )
        .toBe(0);
      expect(await page.evaluate(`!!document.activeElement?.closest('[data-group="samples"]')`)).toBe(false);
      const next = sampleInventory(after, sampleOf(after))[2].name;
      await arrive(after);
      await expect.poll(focusedPlace).toBe(next);
      // One Undo takes the step back.
      await undoRetire().click();
      await expect.poll(() => page.evaluate('window.__undone')).toEqual([['e1', 'w1']]);
    });

    it('leaves focus to the author once they have moved it elsewhere while a retirement was on its way', async () => {
      const project = structuredClone(journal);
      const contact = pageId(project, 'Contact');
      for (const part of ['header', 'footer'] as const)
        for (const n of Object.values(project.site.shell[part]?.nodes ?? {}))
          if (n.kind === 'instance' && Array.isArray(n.props.links))
            n.props.links = n.props.links.filter((l) => (l as { link?: { target?: string } })?.link?.target !== contact);
      await open(false, { project, diagnostics: sampleOf(project) });
      await toggle('Contact page').click();
      await place(`page:${contact}`).getByRole('button', { name: 'Make draft, the Contact page' }).click();
      await expect.poll(() => receipt().textContent()).toBe('Made the Contact page a draft, so the website leaves it out.');
      // On to another place, then nowhere, before the project says the page has gone.
      await toggle('Home page').focus();
      await page.evaluate('document.activeElement.blur()');
      await arrive(applyOperations(project, [{ type: 'page.update', pageId: contact, draft: true }]).state);
      await expect.poll(() => toggle('Contact page').count()).toBe(0);
      expect(await page.evaluate(`!!document.activeElement?.closest('[data-group="samples"]')`)).toBe(false);
    });

    it('hands focus to the footer’s Undo once the last place is retired', async () => {
      const project = structuredClone(journal);
      const contact = pageId(project, 'Contact');
      for (const part of ['header', 'footer'] as const)
        for (const n of Object.values(project.site.shell[part]?.nodes ?? {}))
          if (n.kind === 'instance' && Array.isArray(n.props.links))
            n.props.links = n.props.links.filter((l) => (l as { link?: { target?: string } })?.link?.target !== contact);
      const only = sampleInventory(project, sampleOf(project))
        .find((a) => a.key === `page:${contact}`)!
        .sections.flatMap((sec) => sec.items.map((it) => it.d));
      await open(false, { project, diagnostics: only });
      // The only place is open already.
      if ((await toggle('Contact page').getAttribute('aria-expanded')) !== 'true') await toggle('Contact page').click();
      await place(`page:${contact}`).getByRole('button', { name: 'Make draft, the Contact page' }).click();
      await expect.poll(() => receipt().textContent()).toBe('Made the Contact page a draft, so the website leaves it out.');
      await arrive(applyOperations(project, [{ type: 'page.update', pageId: contact, draft: true }]).state, []);
      await expect.poll(() => page.evaluate(`document.activeElement?.classList.contains('health-receipt-undo') ?? false`)).toBe(true);
    });

    it('comes back from deleting the last place with focus on the footer’s Undo, the place passed over for good', async () => {
      const about = pageId(journal, 'About');
      const only = sampleInventory(journal, sampleOf(journal))
        .find((a) => a.key === `page:${about}`)!
        .sections.flatMap((sec) => sec.items.map((it) => it.d));
      await open(false, { project: journal, diagnostics: only });
      if ((await toggle('About page').getAttribute('aria-expanded')) !== 'true') await toggle('About page').click();
      await place(`page:${about}`).getByRole('button', { name: 'Delete page, the About page' }).click();
      await page.getByRole('dialog', { name: 'Delete “About”?' }).getByRole('button', { name: 'Delete page' }).click();
      await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
      const [{ operations: batch }] = await page.evaluate<[{ operations: EditOperation[] }]>('window.__applied[0]');
      // The findings say nothing is left before Project health is back.
      await arrive(applyOperations(journal, batch).state, []);
      await expect.poll(() => page.evaluate('window.__where()[0]')).toEqual({ kind: 'health', section: 'samples' });
      await expect.poll(() => page.evaluate(`document.activeElement?.classList.contains('health-receipt-undo') ?? false`)).toBe(true);
      expect(await page.evaluate('window.__review()?.at?.retired')).toBeUndefined();
    });

    it('deletes a page through the review Pages gives, and comes back to the next place, or to where it was on Cancel', async () => {
      const about = pageId(journal, 'About');
      await open(false, { project: journal, diagnostics: sampleOf(journal) });
      await toggle('About page').click();
      const remove = () => place(`page:${about}`).getByRole('button', { name: 'Delete page, the About page' }).click();
      const dialog = page.getByRole('dialog', { name: 'Delete “About”?' });
      await remove();
      await dialog.waitFor();
      expect(await page.evaluate('window.__where()[0]')).toEqual({ kind: 'delete-page', pageId: about, back: 'samples' });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => page.evaluate('window.__where()[0]')).toEqual({ kind: 'health', section: 'samples' });
      await expect.poll(focusedPlace).toBe('About page');
      expect(await page.evaluate('window.__applied')).toEqual([]);
      await remove();
      await dialog.getByRole('button', { name: 'Delete page' }).click();
      await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
      const [{ operations: batch, expectedRevision }, label] =
        await page.evaluate<[{ operations: EditOperation[]; expectedRevision: number }, string]>('window.__applied[0]');
      expect(label).toBe('Delete page About');
      expect(expectedRevision).toBe(1);
      expect(batch.at(-1)).toMatchObject({ type: 'page.remove', pageId: about });
      const after = applyOperations(journal, batch).state;
      // The change arrives before its findings do: the review comes back on the place for now, and carries on past it
      // once they come.
      await arrive(after, sampleOf(journal));
      await expect.poll(() => page.evaluate('window.__where()[0]')).toEqual({ kind: 'health', section: 'samples' });
      await expect.poll(() => receipt().textContent()).toBe('Deleted the About page.');
      await expect.poll(() => page.evaluate(`document.activeElement?.closest('[data-area]')?.dataset.area`)).toBe(`page:${about}`);
      await arrive(after);
      await expect.poll(focusedPlace).toBe(sampleInventory(after, sampleOf(after))[1].name);
      expect(await undoRetire().count()).toBe(1);
    });

    it('makes a linked page a draft through the review Pages gives, and comes back to the next place', async () => {
      const about = pageId(journal, 'About');
      expect(draftBlockers(journal, about).length).toBeGreaterThan(0);
      await open(false, { project: journal, diagnostics: sampleOf(journal) });
      await toggle('About page').click();
      await place(`page:${about}`).getByRole('button', { name: 'Make draft, the About page' }).click();
      const dialog = page.getByRole('dialog', { name: 'Make “About” a draft?' });
      await dialog.waitFor();
      expect(await page.evaluate('window.__applied')).toEqual([]);
      // Kept published, it is back on the place.
      await dialog.getByRole('button', { name: 'Keep published' }).click();
      await expect.poll(() => page.evaluate('window.__where()[0]')).toEqual({ kind: 'health', section: 'samples' });
      await expect.poll(focusedPlace).toBe('About page');
      await place(`page:${about}`).getByRole('button', { name: 'Make draft, the About page' }).click();
      await dialog.getByRole('button', { name: 'Make draft' }).click();
      // Its links pointed at Home and its menu items dropped, as the dialog offers by default.
      const step: EditOperation[] = [
        { type: 'page.update', pageId: about, draft: true, linksTo: journal.site.homePageId, dropMenuItems: true }
      ];
      await expect
        .poll(() => page.evaluate('window.__applied'))
        .toEqual([[{ operations: step, expectedRevision: 1 }, 'Make page About a draft']]);
      const after = applyOperations(journal, step).state;
      await arrive(after);
      await expect.poll(() => page.evaluate('window.__where()[0]')).toEqual({ kind: 'health', section: 'samples' });
      await expect.poll(() => receipt().textContent()).toBe('Made the About page a draft, so the website leaves it out.');
      await expect.poll(focusedPlace).toBe(sampleInventory(after, sampleOf(after))[1].name);
      expect(await undoRetire().count()).toBe(1);
    });

    it('asks once for a retirement until the project shows it, even with Project health opened again', async () => {
      await open(false, { project: journal, diagnostics: sampleOf(journal) });
      await toggle('Journal').click();
      const move = () => place('collection:journal').getByRole('button', { name: 'Move all 3 posts to drafts, in Journal' });
      await move().click();
      await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
      await page.evaluate('window.__reopen()');
      if ((await toggle('Journal').getAttribute('aria-expanded')) !== 'true') await toggle('Journal').click();
      expect(await move().getAttribute('aria-disabled')).toBe('true');
      // Held, though it still takes a click (Playwright waits for a held button to be enabled unless forced).
      await move().click({ force: true });
      await new Promise((r) => setTimeout(r, 300));
      expect(await page.evaluate('window.__applied.length')).toBe(1);
    });

    it('lets a refused retirement be asked again, in a Project health opened since', async () => {
      await open(false, { project: journal, diagnostics: sampleOf(journal) });
      await page.evaluate('window.__holdApply = true');
      await toggle('Journal').click();
      const move = () => place('collection:journal').getByRole('button', { name: 'Move all 3 posts to drafts, in Journal' });
      await move().click();
      await expect.poll(() => page.evaluate('window.__applied.length')).toBe(1);
      await page.evaluate('window.__reopen()');
      if ((await toggle('Journal').getAttribute('aria-expanded')) !== 'true') await toggle('Journal').click();
      expect(await move().getAttribute('aria-disabled')).toBe('true');
      // Refused (the project changed meanwhile): it can be asked for again, and says so, with nothing else drawn since.
      await page.evaluate(`window.__answer({ ok: false, revision: 1, error: { code: 'CONFLICT', message: 'The project changed.' } })`);
      await expect.poll(() => move().getAttribute('aria-disabled')).toBe(null);
      await page.evaluate('window.__holdApply = false');
      await move().click();
      await expect.poll(() => page.evaluate('window.__applied.length')).toBe(2);
    });

    it('moves a collection’s sample entries to drafts in one step, saying what still leads to it', async () => {
      await open(false, { project: journal, diagnostics: sampleOf(journal) });
      await toggle('Journal').click();
      const area = place('collection:journal');
      expect(await area.locator('.sample-retire-note').textContent()).toBe('Drafts stay in Content and leave the website.');
      // A second click while the first is on its way asks for nothing more.
      await area.getByRole('button', { name: 'Move all 3 posts to drafts, in Journal' }).dblclick();
      const ids = sampleOf(journal)
        .filter((d) => d.code === 'SAMPLE_STARTER_ENTRY')
        .map((d) => d.owner!.id);
      const step = ids.map((entryId) => ({ type: 'entry.update', collectionId: 'journal', entryId, draft: true }) as EditOperation);
      await expect
        .poll(() => page.evaluate('window.__applied'))
        .toEqual([[{ operations: step, expectedRevision: 1 }, 'Move the 3 sample posts in Journal to drafts']]);
      await expect
        .poll(() => receipt().textContent())
        .toBe(
          'Moved the 3 sample posts in Journal to drafts. Its index page at /journal/ and a section on the Home page still lead to Journal.'
        );
      const after = applyOperations(journal, step).state;
      const at = sampleInventory(journal, sampleOf(journal)).findIndex((a) => a.key === 'collection:journal');
      await arrive(after);
      await expect.poll(focusedPlace).toBe(sampleInventory(after, sampleOf(after))[at].name);
      await undoRetire().click();
      await expect.poll(() => page.evaluate('window.__undone')).toEqual([['e1', 'w1']]);
    });
  });

  it('shows every detail left of a sample row written over in part, and keeps them together (#6851)', async () => {
    const blank = createStarterState('blank', 'Spokes', false);
    const owner = { kind: 'page' as const, id: blank.site.homePageId };
    const menu = applyOperations(blank, [{ type: 'node.insert', owner, parentId: null, componentId: 'pricing.menu' }]).state;
    const node = Object.values(menu.pages[owner.id].nodes).find((n) => n.kind === 'instance')!;
    const [first] = (node as unknown as { props: { items: object[] } }).props.items;
    const project = applyOperations(menu, [
      { type: 'instance.setProp', owner, nodeId: node.id, prop: 'items', value: [{ ...first, name: 'Puncture repair' }] }
    ]).state;
    const left = validateState(project).filter((d) => isSampleFinding(d) && samplePlace(d)?.kind === 'prop' && d.site!.includes('"items"'));
    expect(left).toHaveLength(1);
    await open(false, { project, diagnostics: [...contacts, ...left] });
    const words = row('Two hours in your home');
    expect(await words.locator('.sample-also').textContent()).toBe(
      '. Other sample details: Price “$350”, Course or category “Consultations” and Badges “2 hours”'
    );
    if (process.env.SHOT) await panel().screenshot({ path: process.env.SHOT });
    await words.getByRole('button', { name: /^Keep as is, Item 1 → Description “.*” and 3 other details$/ }).click();
    expect(await page.evaluate('window.__kept()')).toEqual([keptSampleKey(left[0])]);
    await expect.poll(() => receipt().textContent()).toMatch(/^Kept “Two hours in your home.*” and 3 other details as they are\./);
  });

  it('offers Site details for each contact detail the publisher has none of, and not once it has its own (#4114)', async () => {
    await open();
    const buttons = async () => Promise.all((await review().all()).map((r) => actions(r).allTextContents()));
    const choices = ['Go to Site details', 'Replace everywhere…', 'Keep it'];
    expect(await buttons()).toEqual([choices, choices, choices]);
    // The publisher gives an email of its own while the pages still show the sample: that row is as before.
    await page.evaluate(
      `window.__project = { ...window.__project, site: { ...window.__project.site, identity: { email: 'studio@example.org' } } }`
    );
    await page.evaluate(`window.__send(${json(found)})`);
    await expect.poll(buttons).toEqual([['Replace everywhere…', 'Keep it'], choices, choices]);
    await review().nth(1).getByRole('button', { name: 'Go to Site details' }).click();
    expect(await page.evaluate('window.__where()')).toEqual([null, 'site']);
  });

  it('opens a large file’s asset from its warning (#2173)', async () => {
    await open();
    await page.evaluate(
      `window.__project.assets.assets.a_tour = { id: 'a_tour', name: 'Tour', kind: 'video', mime: 'video/mp4', bytes: 11_200_000 }`
    );
    await page.evaluate(
      `window.__send(${json([{ severity: 'warning', code: 'ASSET_LARGE', message: 'Tour is 10.7 MB.', owner: { kind: 'asset', id: 'a_tour' } }])})`
    );
    const large = warnings().filter({ hasText: 'Tour is 10.7 MB.' });
    await expect.poll(() => actions(large).allTextContents()).toEqual(['Open in Assets']);
    await page.evaluate(`window.__shown = []; window.addEventListener('builder-show-asset', (e) => window.__shown.push(e.detail.assetId))`);
    await large.getByRole('button', { name: 'Open in Assets' }).click();
    expect(await page.evaluate('window.__shown')).toEqual(['a_tour']);
    expect(await page.evaluate('window.__where()')).toEqual([null, 'assets']);
  });

  it('offers a warning’s check options, and shows a check the project changed at its level or folds it away turned off (#4553)', async () => {
    await open();
    await page.evaluate(
      `window.__project.assets.assets.a_tour = { id: 'a_tour', name: 'Tour', kind: 'video', mime: 'video/mp4', bytes: 11_200_000 }`
    );
    const large = { severity: 'warning', code: 'ASSET_LARGE', message: 'Tour is 10.7 MB.', owner: { kind: 'asset', id: 'a_tour' } };
    await page.evaluate(`window.__send(${json([large])})`);
    const tour = (group: string) => page.locator(`[data-group="${group}"] .health-row`).filter({ hasText: 'Tour is 10.7 MB.' });
    await tour('warnings').getByRole('button', { name: 'Check options: Large files' }).click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    expect(await menu.getByRole('menuitem', { name: /^Turn off/ }).count()).toBe(1);
    expect(await menu.getByRole('menuitemradio').allTextContents()).toEqual(['Error', 'Warning', 'Info']);
    expect(await menu.getByRole('menuitemradio', { name: 'Warning', checked: true }).count()).toBe(1);
    await page.keyboard.press('Escape');
    expect(await page.getByTestId('health-turned-off').count()).toBe(0);

    // Choosing one saves it to the project, with its Undo in the footer, reachable while Project health is open.
    await tour('warnings').getByRole('button', { name: 'Check options: Large files' }).click();
    await page.getByRole('menuitem', { name: /^Turn off/ }).click();
    await expect
      .poll(() => page.evaluate('window.__applied'))
      .toEqual([[{ operations: [{ type: 'health.setRule', code: 'ASSET_LARGE', level: 'off' }] }, 'Turn off “Large files”']]);
    await expect.poll(() => receipt().textContent()).toBe('Turned off “Large files” for this project.');
    // History's refusal is said in its place, and the change stays.
    await page.evaluate('window.__refuseUndo = true');
    await page.locator('.health-receipt').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => receipt().textContent()).toBe('That step can’t be undone on its own.');
    expect(await page.locator('.health-receipt').getByRole('button', { name: 'Undo' }).count()).toBe(0);
    expect(await page.evaluate('window.__undone')).toEqual([['e1', 'w1']]);
    // A severity is kept as chosen, even the one the check reports, since one check can report both.
    await tour('warnings').getByRole('button', { name: 'Check options: Large files' }).click();
    await page.getByRole('menuitemradio', { name: 'Warning' }).click();
    await expect
      .poll(() => page.evaluate('window.__applied.at(-1)[0].operations'))
      .toEqual([{ type: 'health.setRule', code: 'ASSET_LARGE', level: 'warning' }]);

    // Shown as a problem: listed with the problems, its options still offered, since its check reports a warning.
    await page.evaluate(
      `window.__project.manifest = { ...window.__project.manifest, healthRules: { ASSET_LARGE: 'error' } }; window.__send(${json([large])})`
    );
    await expect.poll(() => tour('problems').count()).toBe(1);
    expect(await tour('warnings').count()).toBe(0);
    expect(await tour('problems').getByRole('button', { name: 'Check options: Large files' }).count()).toBe(1);

    // Turned off: gone from every list, and listed last with a switch to turn it on again.
    await page.evaluate(
      `window.__project.manifest = { ...window.__project.manifest, healthRules: { ASSET_LARGE: 'off' } }; window.__send(${json([large])})`
    );
    await expect.poll(() => page.locator('.health-row').filter({ hasText: 'Tour is 10.7 MB.' }).count()).toBe(0);
    const folded = page.getByTestId('health-turned-off');
    expect(await folded.locator('summary').textContent()).toBe('Turned off (1)');
    expect(await folded.getAttribute('open')).toBeNull();
    await folded.locator('summary').click();
    const again = folded.getByRole('switch', { name: 'Large files' });
    expect(await again.getAttribute('aria-checked')).toBe('false');
    expect(await again.isEnabled()).toBe(true);
  });

  it('offers a rule change’s Undo only while History can take it back, and says it undone once History has (#4553)', async () => {
    await open();
    const large = { severity: 'warning', code: 'ASSET_LARGE', message: 'Tour is 10.7 MB.', owner: { kind: 'asset', id: 'a_tour' } };
    await page.evaluate(
      `window.__project.assets.assets.a_tour = { id: 'a_tour', name: 'Tour', kind: 'video', mime: 'video/mp4', bytes: 11_200_000 }; window.__send(${json([large])})`
    );
    await page.getByRole('button', { name: 'Check options: Large files' }).click();
    await page.getByRole('menuitem', { name: /^Turn off/ }).click();
    await expect.poll(() => receipt().textContent()).toBe('Turned off “Large files” for this project.');
    const undo = () => page.locator('.health-receipt').getByRole('button', { name: 'Undo' });
    // The project arrives with the check off and the change as History's newest step: still offered back.
    const entry = (id: string, applied: boolean) => ({ id, label: id, source: 'user', time: '', revision: 2, applied });
    const send = (revision: number, entries: object[]) =>
      page.evaluate(
        `window.__project.manifest = { ...window.__project.manifest, healthRules: { ASSET_LARGE: 'off' } }; window.__send(${json([large])}, ${json({ revision, history: { canUndo: true, canRedo: false, entries } })})`
      );
    await send(2, [entry('e1', true)]);
    expect(await page.locator('.health-row').filter({ hasText: 'Tour is 10.7 MB.' }).count()).toBe(0);
    expect(await undo().count()).toBe(1);
    // An edit made since is History's newest step: a rule change is only undone as the newest, so nothing is offered.
    await send(3, [entry('e1', true), entry('e2', true)]);
    await expect.poll(() => undo().count()).toBe(0);
    expect(await receipt().count()).toBe(0);
    // That edit undone, the rule change is the newest again.
    await send(4, [entry('e1', true), entry('e2', false)]);
    await expect.poll(() => undo().count()).toBe(1);
    // Undone: said only once History has taken it back, and the receipt goes with it.
    await undo().click();
    await expect.poll(() => page.evaluate('window.__undone')).toEqual([['e1', 'w1']]);
    await expect.poll(() => receipt().textContent()).toBe('Change undone.');
    expect(await undo().count()).toBe(0);
    await expect.poll(() => page.evaluate('document.activeElement?.classList.contains("health-summary")')).toBe(true);
  });

  it('takes back an earlier removal’s Undo once a rule change is History’s newest step (#4553)', async () => {
    await open();
    // A code component whose file was deleted outside the app, removed from the project here: its Undo takes back
    // History's newest step.
    const path = 'src/lib/components/Promo.svelte';
    const conflict = {
      path,
      reason: 'Its file was deleted.',
      kind: 'canonical',
      diskMissing: true,
      deletedCode: { definitionId: 'cmp_promo' }
    };
    const large = { severity: 'warning', code: 'ASSET_LARGE', message: 'Tour is 10.7 MB.', owner: { kind: 'asset', id: 'a_tour' } };
    await page.evaluate(
      `window.__project.components.cmp_promo = { id: 'cmp_promo', name: 'Promo', kind: 'code', sourcePath: ${json(path)}, props: [] };
       window.__project.assets.assets.a_tour = { id: 'a_tour', name: 'Tour', kind: 'video', mime: 'video/mp4', bytes: 11_200_000 };
       window.__send(${json([large])}, { conflicts: [${json(conflict)}] })`
    );
    await page.getByRole('button', { name: 'Remove Promo' }).click();
    const undos = () => page.locator('.health-receipt').getByRole('button', { name: 'Undo' });
    await expect.poll(() => receipt().allTextContents()).toEqual(['Promo was removed.']);
    expect(await undos().count()).toBe(1);
    // A rule changed since: History's newest step is the rule change, so only its own Undo is offered.
    await page.getByRole('button', { name: 'Check options: Large files' }).click();
    await page.getByRole('menuitem', { name: /^Turn off/ }).click();
    await expect.poll(() => receipt().allTextContents()).toEqual(['Promo was removed.', 'Turned off “Large files” for this project.']);
    expect(await undos().count()).toBe(1);
    await undos().click();
    await expect.poll(() => page.evaluate('window.__undone')).toEqual([['e1', 'w1']]);
  });

  it('lists a read-only project’s checks turned off with no way to change them (#4553)', async () => {
    await open(true);
    await page.evaluate(
      `window.__project.manifest = { ...window.__project.manifest, healthRules: { SECTION_EMPTY: 'off' } }; window.__send([])`
    );
    const folded = page.getByTestId('health-turned-off');
    await expect.poll(() => folded.locator('summary').textContent()).toBe('Turned off (1)');
    await folded.locator('summary').click();
    expect(await folded.getByRole('switch', { name: 'Empty sections' }).isDisabled()).toBe(true);
    expect(await page.locator('.health-rule-menu').count()).toBe(0);
  });

  it('notes an image whose AI-written alt text is unchecked, with its name first, and opens it in Assets (#4263)', async () => {
    await open();
    await page.evaluate(
      `window.__project.assets.assets.a_door = { id: 'a_door', name: 'Door', kind: 'image', mime: 'image/jpeg', bytes: 10, altSuggestion: 'A red door', altSuggestionUnchecked: true }`
    );
    const message = uncheckedAltMessage({ name: 'Door' });
    await page.evaluate(
      `window.__send(${json([{ severity: 'info', code: ASSET_ALT_UNCHECKED, message, owner: { kind: 'asset', id: 'a_door' } }])})`
    );
    const note = page.locator('[data-group="notes"] .health-row').filter({ hasText: message.slice('Door '.length) });
    await expect.poll(() => note.locator('strong').allTextContents()).toEqual(['Door']);
    expect(await actions(note).allTextContents()).toEqual(['Open in Assets']);
    await page.evaluate(`window.__shown = []; window.addEventListener('builder-show-asset', (e) => window.__shown.push(e.detail.assetId))`);
    await note.getByRole('button', { name: 'Open in Assets' }).click();
    expect(await page.evaluate('window.__shown')).toEqual(['a_door']);
    expect(await page.evaluate('window.__where()')).toEqual([null, 'assets']);
  });

  it('heads an entry’s findings with the entry, apart from the page above them, and sets a loose row apart from both (#2821)', async () => {
    await open();
    const withPosts = applyOperations(state, [
      { type: 'page.create', pageId: 'pg_reading', title: 'Reading', route: '/reading/' },
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_digest',
        title: 'Monthly digest',
        publishedAt: '2026-11-02',
        draft: false
      },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_count', title: 'Workshop count', publishedAt: '2026-11-01', draft: true },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_digest', body: [`[Workshop count](/blog/workshop-count/)`] }
    ]).state;
    const posts = withPosts.collections.posts.settings.name;
    // The post's finding as validation words it, so a change to how it names the post is caught here.
    const entryLink = validateState(withPosts).filter((d) => d.code === 'LINK_TO_DRAFT');
    expect(entryLink.map((d) => d.owner)).toEqual([{ kind: 'entry', id: 'en_digest' }]);
    const draft = entryLink[0].message.slice(entryLink[0].message.indexOf(' goes to '));
    const diagnostics = [
      {
        severity: 'error',
        code: 'LINK_TO_DRAFT',
        message: `Reading: a link in the text${draft}`,
        owner: { kind: 'page', id: 'pg_reading' }
      },
      entryLink[0],
      // Collection checks name an entry the other way round; it is the same place.
      {
        severity: 'error',
        code: 'ROUTE_INVALID',
        message: `${posts}: “Monthly digest”: its slug is not one lowercase part of an address.`,
        owner: { kind: 'entry', id: 'en_digest' }
      },
      { severity: 'error', code: 'LINK_TO_DRAFT', message: `Header: a link${draft}`, owner: { kind: 'shell', id: 'header' } },
      { severity: 'error', code: 'LINK_TO_DRAFT', message: `Footer: a link${draft}`, owner: { kind: 'shell', id: 'footer' } }
    ];
    await page.evaluate(`window.__project = ${json(withPosts)}; window.__send(${json(diagnostics)})`);
    const problems = page.locator('[data-group="problems"] .health-list');
    const places = problems.locator(':scope > .health-place');
    await expect.poll(() => places.locator('h4').allTextContents()).toEqual(['Reading page', `Monthly digest (${posts})`]);
    // Each place holds only its own findings.
    expect(await places.nth(0).locator('.health-row .health-text').allTextContents()).toEqual([
      expect.stringMatching(/^A link in the text goes to Workshop count/)
    ]);
    expect(await places.nth(1).locator('.health-row .health-text').allTextContents()).toEqual([
      expect.stringMatching(/^“Workshop count” goes to Workshop count \(\/blog\/workshop-count\/\)/),
      expect.stringMatching(/^Its slug is not one lowercase part of an address\./)
    ]);
    // Findings about no one place stay in the list itself, the first below a heavier rule than the rows between them.
    const loose = problems.locator(':scope > .health-row');
    expect(await loose.locator('.health-text').allTextContents()).toEqual([
      expect.stringMatching(/^Header: /),
      expect.stringMatching(/^Footer: /)
    ]);
    expect(
      await page.evaluate(
        `[...document.querySelectorAll('[data-group="problems"] .health-list > .health-row')].map((r) => getComputedStyle(r).borderTopWidth)`
      )
    ).toEqual(['2px', '1px']);
  });

  it('opens at its warnings when the Export dialog asks, and at the summary while a problem is listed above them (#4050)', async () => {
    // Where focus is: the group whose heading has it, or the summary.
    const focused = () =>
      page.evaluate(
        `(() => { const el = document.activeElement; return el?.closest('[data-group]')?.getAttribute('data-group') ?? (el?.classList.contains('health-summary') ? 'summary' : (el?.tagName ?? null)); })()`
      );
    // A warning of the project's own: Home left blank beside the starter's other pages.
    const blank = {
      severity: 'warning',
      code: 'PAGE_EMPTY',
      message: 'Home: the page is blank.',
      owner: { kind: 'page', id: state.site.homePageId }
    };
    await open(false, { section: 'warnings', diagnostics: [...found, blank] });
    await expect.poll(focused).toBe('warnings');
    expect(await page.evaluate('document.activeElement?.tagName')).toBe('H3');
    // Each open starts its own list of page errors: this one's are read before it goes.
    expect(errors).toEqual([]);
    await page.context().close();
    // No warning left (the starter's contact details are review before publishing): the summary takes focus.
    await open(false, { section: 'warnings' });
    expect(await warnings().count()).toBe(0);
    await expect.poll(focused).toBe('summary');
    expect(errors).toEqual([]);
    await page.context().close();
    // A problem is listed above the warnings: the summary, which leads to both, takes focus instead.
    const problem = { severity: 'error', code: 'LINK_SECTION_MISSING', message: 'Home: a link goes to a section that was removed.' };
    await open(false, { section: 'warnings', diagnostics: [...found, blank, problem] });
    expect(await warnings().count()).toBe(1);
    await expect.poll(focused).toBe('summary');
  });

  it('keeps Sample content’s heading in view as checks above it come in, until the author scrolls (#6783)', async () => {
    // Opened from Get started at Sample content, before the checks above it have all come in.
    await open(false, { section: 'samples', height: 800 });
    const heading = () => panel().locator('h3');
    await expect.poll(() => heading().and(page.locator(':focus')).count()).toBe(1);
    // Where the heading and the start of its list sit in the dialog's scroller.
    const place = () =>
      page.evaluate(`(() => {
        const body = document.querySelector('.health-body').getBoundingClientRect();
        const group = document.querySelector('[data-group="samples"]');
        const head = group.querySelector('h3').getBoundingClientRect();
        const first = group.querySelector('.sample-area-toggle, .health-row').getBoundingClientRect();
        return { head: head.top - body.top, first: first.bottom - body.top, height: body.height };
      })()`) as Promise<{ head: number; first: number; height: number }>;
    // The project's own warnings, listed above Sample content once they come in.
    const blanks = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        severity: 'warning',
        code: 'PAGE_EMPTY',
        message: `Page ${i + 1}: the page is blank.`,
        owner: { kind: 'page', id: state.site.homePageId }
      }));
    await page.evaluate(`window.__send(${json([...found, ...blanks(12)])})`);
    await page.locator('[data-group="warnings"] .health-row').first().waitFor();
    // The heading and the start of its list are still in view, with the heading near the top.
    await expect
      .poll(async () => {
        const at = await place();
        return at.head >= 0 && at.head < at.height / 3 && at.first <= at.height;
      })
      .toBe(true);
    // Search & AI readiness coming in above does not move it out of view either.
    await page.locator('[data-group="seo"]').waitFor();
    await expect
      .poll(async () => {
        const at = await place();
        return at.head >= 0 && at.head < at.height / 3 && at.first <= at.height;
      })
      .toBe(true);
    expect(await heading().and(page.locator(':focus')).count()).toBe(1);

    // Once the author scrolls, where they scrolled to is theirs: more coming in above doesn't bring the heading back.
    await page.locator('.health-body').hover();
    await page.mouse.wheel(0, -400);
    await expect.poll(async () => (await place()).head).toBeGreaterThan(200);
    await page.evaluate(`window.__send(${json([...found, ...blanks(20)])})`);
    await expect.poll(() => page.locator('[data-group="warnings"] .health-row').count()).toBeGreaterThan(12);
    // Past the frame a correction would land in.
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100))))');
    expect((await place()).head).toBeGreaterThan(200);
  });

  it('leads from a link to a hidden section to the link’s field and to the section (#6028)', async () => {
    const home = state.pages[state.site.homePageId];
    const [link, section] = ['hero.split', 'features.grid'].map(
      (id) => Object.values(home.nodes).find((n) => n.kind === 'instance' && state.components[n.definitionId]?.componentId === id)!.id
    );
    const owner = { kind: 'page', id: home.id };
    const hidden = {
      severity: 'warning',
      code: 'LINK_SECTION_HIDDEN',
      message:
        'Home: the “Plan your visit” link goes to “Visit and opening hours” (#visit), but that section is hidden on desktop and the link is not, so visitors who follow it there don’t reach the section. Show the section there, hide the link there too, or choose another section for the link.',
      owner,
      nodeId: link,
      at: { prop: 'primaryLink' },
      related: { owner, nodeId: section }
    };
    await open(false, { diagnostics: [...found, hidden] });
    // The row's last button is its menu, an icon alone.
    expect((await warnings().getByRole('button').allTextContents()).filter(Boolean)).toEqual(['Go to field', 'Show section']);
    await warnings().getByRole('button', { name: 'Show section' }).click();
    await expect.poll(() => page.evaluate('window.__selected()')).toEqual({ owner, instancePath: [], nodeId: section });
  });

  it('offers no keeping in a project open read-only', async () => {
    await open(true);
    await toggle('Home page').click();
    await expect.poll(() => items().count()).toBeGreaterThan(0);
    expect(await panel().locator('.sample-keep').count()).toBe(0);
    expect(await panel().getByRole('button', { name: /^Keep/ }).count()).toBe(0);
    expect(await panel().locator('.health-note').textContent()).toContain('You can replace or keep them once the project is editable.');
    // Nor any way to retire a page, though a page still the starter's as a whole says so (#6940).
    await toggle('About page').click();
    await expect.poll(() => toggle('About page').getAttribute('aria-expanded')).toBe('true');
    expect(await panel().locator('.sample-retire-act').count()).toBe(0);
    expect(
      await panel()
        .locator('[data-area]')
        .filter({ has: page.locator('.sample-area-toggle', { hasText: 'Home page' }) })
        .locator('.sample-retire-note')
        .textContent()
    ).toBe('Every section on this page and its search settings are still as the starter made them, so the whole page is sample content. ');
  });

  it('keeps what a large site’s findings draw bounded, the rest a Show more away (#5315)', async () => {
    // The stress test's 62 warnings beside the starter's 95 sample items: each a warning of its own, on the Home page.
    const images = validateState(state).filter((d) => d.code === 'IMAGE_UNFILLED');
    const extra = Array.from({ length: 62 - images.length }, (_, i) => ({ ...images[0], message: `${images[0].message} (${i + 1})` }));
    const samples = found;
    expect(samples).toHaveLength(95);
    await open(false, { diagnostics: [...found, ...images, ...extra] });
    // Every finding is still counted.
    expect(await page.locator('[data-group="warnings"] h3 .health-count').textContent()).toBe('62');
    expect(await panel().locator('h3').textContent()).toBe('Sample content 95');
    // Only the first rows are drawn, and no folded place's items: the dialog stays a few hundred elements, not thousands.
    expect(await warnings().count()).toBe(20);
    expect(await items().count()).toBe(0);
    const size = () => page.evaluate<number>(`document.querySelector('.modal').querySelectorAll('*').length`);
    expect(await size()).toBeLessThan(1500);
    const more = page.getByRole('button', { name: 'Show more warnings' });
    expect(await page.locator('[data-group="warnings"] .health-more-count').textContent()).toBe('20 of 62 shown');
    // Show more adds the next rows, and focus goes to the first of them.
    await more.press('Enter');
    await expect.poll(() => warnings().count()).toBe(40);
    await expect.poll(() => page.evaluate(`document.activeElement?.getAttribute('data-item')`)).toBe('finding:w:20');
    await more.click();
    await more.click();
    // The last of them: the button goes, and focus is on the first row it added.
    await expect.poll(() => warnings().count()).toBe(62);
    expect(await more.count()).toBe(0);
    await expect.poll(() => page.evaluate(`document.activeElement?.getAttribute('data-item')`)).toBe('finding:w:60');
    // A place opened lists its first items, and its others on request.
    const home = Number(await toggle('Home page').locator('.health-count').textContent());
    expect(home).toBeGreaterThan(20);
    await toggle('Home page').click();
    await expect.poll(() => items().count()).toBe(20);
    expect(await size()).toBeLessThan(2500);
    await panel()
      .getByRole('button', { name: /^Show more on the Home page/ })
      .click();
    await expect.poll(() => items().count()).toBe(Math.min(40, home));
    // Focus is on the first action of the first item it added: the twenty-first of the place.
    await expect
      .poll(() =>
        page.evaluate(
          `[...document.querySelectorAll('[data-group="samples"] .sample-area-body:not([hidden]) .health-row')].indexOf(document.activeElement?.closest('.health-row'))`
        )
      )
      .toBe(20);
    expect(await page.evaluate(`document.activeElement?.classList.contains('sample-go')`)).toBe(true);
    // Folded again, it draws none.
    await toggle('Home page').click();
    await expect.poll(() => items().count()).toBe(0);

    // One finding said of a great many elements of a page is one row, listing its first places and the rest on request.
    // Thirty sections on the Home page, each a copy of its first.
    const big = structuredClone(state);
    const homePage = big.pages[big.site.homePageId];
    const first = homePage.nodes[homePage.rootIds[0]];
    const nodes = Array.from({ length: 30 }, (_, i) => `n_repeat${i + 1}`);
    for (const [i, id] of nodes.entries()) homePage.nodes[id] = { ...structuredClone(first), id, name: `Section ${i + 1}` };
    homePage.rootIds.push(...nodes);
    await page.evaluate(`window.__project = ${json(big)}`);
    const same = nodes.map((nodeId) => ({
      severity: 'warning',
      code: 'NODE_REPEATED_TEST',
      message: 'Home: This is said of many elements.',
      owner: { kind: 'page', id: state.site.homePageId },
      nodeId
    }));
    await page.evaluate(`window.__send(${json(same)})`);
    const placesGroup = page.locator('[data-group="warnings"] .health-places');
    await expect.poll(() => placesGroup.locator('.health-places-label').textContent()).toBe(`In ${nodes.length} places`);
    expect(await placesGroup.getByRole('button', { name: /on the page$/ }).count()).toBe(20);
    await placesGroup.getByRole('button', { name: /^Show more places/ }).click();
    await expect.poll(() => placesGroup.getByRole('button', { name: /on the page$/ }).count()).toBe(nodes.length);
    expect(await placesGroup.getByRole('button', { name: /^Show more places/ }).count()).toBe(0);
  });
});
