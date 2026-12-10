import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundle, removeRendered, serverHtml } from './generated-site';
import { scopedStyles } from './fixtures/split-layout-styles';
import { existsSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import { chromium, type Browser, type Page } from 'playwright';
import type { ElementRef, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { listThemes } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { layerSlots } from '../../src/renderer/src/lib/layer-drop';
import { shownSlots } from '@shared/slot-target';
import { insertAt, insertOps } from '@shared/insert-at';
import { routeCss } from './fixtures/route-css';

/**
 * Foundation's Split layout (#669): two named slots side by side, whose proportions, tone, divider and pinned Secondary
 * column each placement chooses, stacked into one column on phones, and exported as plain Svelte and CSS. It ships as
 * a code component, so what its CSS does is measured in a browser.
 */

function placed(themeId = 'foundation') {
  let state: ProjectState = createStarterState('blank', 'Split', false, themeId);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const run = (ops: EditOperation[]) => {
    const out = applyOperations(state, ops);
    state = out.state;
    return out.results;
  };
  const [{ nodeId, definitionId }] = run([{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.split' }]);
  return {
    owner,
    id: nodeId as string,
    definitionId:
      (definitionId as string | undefined) ?? (state.pages[state.site.homePageId].nodes[nodeId as string] as InstanceNode).definitionId,
    run,
    state: () => state,
    node: () => state.pages[state.site.homePageId].nodes[nodeId as string] as InstanceNode
  };
}

/** Fill both slots: a heading and a Statistics section in Primary, a paragraph and a button in Secondary. */
function fill(p: ReturnType<typeof placed>) {
  const into = (slot: string, spec: Partial<Extract<EditOperation, { type: 'node.insert' }>>) =>
    p.run([{ type: 'node.insert', owner: p.owner, parentId: p.id, slot, ...spec } as EditOperation])[0].nodeId as string;
  // Secondary first: what goes there must not depend on Primary holding anything.
  const note = into('secondary', { primitive: 'paragraph', text: 'Get the monthly newsletter' });
  const heading = into('primary', { primitive: 'heading', text: 'This season in the garden' });
  const stats = into('primary', { componentId: 'stats.row' });
  const button = into('secondary', { primitive: 'button', text: 'Sign up' });
  const callout = into('secondary', { componentId: 'cta.banner' });
  return { primary: [heading, stats], secondary: [note, button, callout] };
}

/** The exported Home page, and the Split's own Svelte file. */
function exported(state: ProjectState) {
  const files = generateProject(state);
  const page = files.get(pageFile(state.pages[state.site.homePageId]))!;
  const split = [...files].find(([path]) => path.endsWith('-layout-split.svelte'))![1];
  return { files, page, split };
}

/** What a column of the exported static page holds, Svelte's hydration comments left out. */
const columnHtml = (html: string, which: 'primary' | 'secondary') =>
  html.replace(/<!--.*?-->/g, '').match(new RegExp(`<div class="[^"]*split__${which}[^"]*">([\\s\\S]*?)</div>`))?.[1];

afterAll(removeRendered);

describe('Split layout (#669)', () => {
  it('ships in Foundation and its fixture with two named slots and its five choices', () => {
    // Foundation's contract: another bundled theme offers the layouts it declares.
    for (const theme of listThemes().filter((t) => ['foundation', 'foundation-alt'].includes(t.id))) {
      const def = theme.components.find((c) => c.componentId === 'layout.split')!;
      expect(def, theme.id).toBeDefined();
      expect([def.name, def.kind, def.category]).toEqual(['Split layout', 'code', 'layout']);
      expect(Object.entries(def.slots!).map(([id, s]) => [id, s.label])).toEqual([
        ['primary', 'Primary'],
        ['secondary', 'Secondary']
      ]);
      expect(
        Object.fromEntries(Object.entries(def.variantAxes!).map(([axis, a]) => [axis, Object.values(a.options).map((o) => o.label)]))
      ).toEqual({
        ratio: [
          'Equal (1:1)',
          'First column wider (2:1)',
          'Second column wider (1:2)',
          'First column a little wider (3:2)',
          'Second column a little wider (2:3)'
        ],
        tone: ['Default', 'Soft background', 'Dark'],
        divider: ['None', 'Hairline between'],
        sticky: ['Scrolls with the page', 'Stays in view (sticky)'],
        side: ['First on wide screens', 'Second on wide screens']
      });
    }
  });

  it('lists both slots in Layers while empty, and takes basic elements and components into each', () => {
    const p = placed();
    expect(shownSlots(p.state(), p.definitionId)).toEqual(['primary', 'secondary']);
    expect(layerSlots(p.state(), p.node()).map((s) => [s.slot, s.label, s.ids, s.shown])).toEqual([
      ['primary', 'Primary', [], true],
      ['secondary', 'Secondary', [], true]
    ]);
    const content = fill(p);
    expect(p.node().slots).toEqual(content);
    const placedIn = (slot: string) =>
      p
        .node()
        .slots![slot].map((id) => p.state().pages[p.state().site.homePageId].nodes[id])
        .map((n) => (n.kind === 'instance' ? n.definitionId : n.kind === 'text' ? `${n.tag} ${String(n.text)}` : n.kind));
    expect(placedIn('primary')).toEqual(['h2 This season in the garden', 'foundation.stats.row']);
    expect(placedIn('secondary')).toEqual(['p Get the monthly newsletter', 'link', 'foundation.cta.banner']);
    expect(validateState(p.state()).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('takes an element inserted with a slot picked into that slot', () => {
    const p = placed();
    const selected: ElementRef = { owner: p.owner, instancePath: [], nodeId: p.id, slot: 'secondary' } as ElementRef;
    const at = insertAt(p.state(), p.owner, 'element', selected)!;
    p.run(insertOps(at, { primitive: 'paragraph', text: 'Aside' }, 'element'));
    expect(p.node().slots?.secondary?.map((id) => p.state().pages[p.state().site.homePageId].nodes[id])).toMatchObject([
      { kind: 'text', tag: 'p', text: 'Aside' }
    ]);
    expect(p.node().slots?.primary ?? []).toEqual([]);
  });

  // What each ratio and the pinned column look like is the theme's own CSS, measured in a browser below.
  it('keeps the slot content through every ratio, and passes each chosen ratio to the placement', () => {
    const p = placed();
    const content = fill(p);
    for (const ratio of ['equal', 'wide-left', 'wide-right', 'wider-left', 'wider-right', 'equal']) {
      p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'ratio', variant: ratio }]);
      expect(p.node().slots).toEqual(content);
      expect(p.node().variants?.ratio ?? 'equal').toBe(ratio);
      expect(exported(p.state()).page).toContain(`variant_ratio="${ratio}"`);
    }
  });

  it('passes Secondary’s pinning to the placement only when chosen', () => {
    const p = placed();
    fill(p);
    expect(exported(p.state()).page).toContain('variant_sticky="flow"');
    p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'sticky', variant: 'pin-secondary' }]);
    expect(exported(p.state()).page).toContain('variant_sticky="pin-secondary"');
    expect(exported(p.state()).page).not.toContain('variant_sticky="flow"');
  });

  it('passes the side Primary takes from tablet up to the placement, keeping the slot content (#4072)', () => {
    const p = placed();
    const content = fill(p);
    expect(exported(p.state()).page).toContain('variant_side="start"');
    p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'side', variant: 'end' }]);
    expect(p.node().slots).toEqual(content);
    expect(exported(p.state()).page).toContain('variant_side="end"');
    expect(exported(p.state()).page).not.toContain('variant_side="start"');
  });

  it('exports both columns as plain elements with no Builder runtime, and marks empty slots only in the editor', async () => {
    for (const themeId of ['foundation', 'foundation-alt']) {
      const p = placed(themeId);
      const dev = [...generateProject(p.state(), { instrument: true }).values()].join('\n');
      expect(dev.match(/data-so-slot-empty=\{"(primary|secondary)"\}/g), themeId).toHaveLength(2);

      const empty = exported(p.state());
      expect(empty.split).toMatch(
        /<section[\s\S]*split__primary[\s\S]*\{@render slot_primary\?\.\(\)\}[\s\S]*split__secondary[\s\S]*\{@render slot_secondary\?\.\(\)\}/
      );
      // The static page's empty columns hold nothing but comments, so `:empty` finds them.
      const bare = await serverHtml(empty.files, 'split-layout-');
      expect([columnHtml(bare, 'primary'), columnHtml(bare, 'secondary')], themeId).toEqual(['', '']);

      fill(p);
      const out = exported(p.state());
      const html = await serverHtml(out.files, 'split-layout-');
      const snippet = (slot: string) => out.page.match(new RegExp(`\\{#snippet slot_${slot}\\(\\)\\}([\\s\\S]*?)\\{/snippet\\}`))?.[1];
      expect(snippet('secondary')).toContain('Get the monthly newsletter');
      expect(snippet('secondary')).not.toContain('This season in the garden');
      expect(html.indexOf('This season in the garden')).toBeGreaterThan(html.indexOf('split__primary'));
      expect(html.indexOf('This season in the garden')).toBeLessThan(html.indexOf('split__secondary'));
      expect(html.indexOf('Get the monthly newsletter')).toBeGreaterThan(html.indexOf('split__secondary'));
      for (const [path, src] of out.files) {
        if (!path.startsWith('src/')) continue;
        expect(src, path).not.toMatch(
          /data-so-(slot|editor|node|ctx)|so-slot-empty|siteorigin\/bridge|bridge\.client|\.siteorigin\/|so_editing/
        );
        if (path.endsWith('.svelte')) expect(() => compile(src, { filename: path, generate: 'client', runes: true }), path).not.toThrow();
      }
    }
  });
});

/**
 * The exported page in a real browser, server-rendered and then hydrated, with the theme's stylesheet: what the CSS
 * does, which its text cannot show.
 */
describe.skipIf(!existsSync(chromium.executablePath()))('Split layout in a browser (#669)', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(state: ProjectState): Promise<Page> {
    const files = generateProject(state);
    const dev = generateProject(state, { instrument: true });
    // The Split layout's columns, ratios and pinning are its own scoped styles: they go in the page beside the site's stylesheets.
    const scoped = scopedStyles(files, dev, await serverHtml(files, 'split-layout-browser-'));
    const ssr = scoped.ssr;
    const css = [
      ...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''),
      routeCss(files),
      scoped.css
    ].join('\n');
    const script = await bundle(files, dev);
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body><div id="app">${ssr}</div></body></html>`);
    await page.addScriptTag({ content: script, type: 'module' });
    await page.waitForFunction("'startSite' in window");
    await page.evaluate("window.startSite('clean')");
    return page;
  }

  /** Both columns as the browser lays them out, and the section's own colors. */
  const MEASURE = `(() => {
    const el = (name) => document.querySelector('#app .' + name);
    const column = (which) => {
      const node = el('split__' + which);
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        shown: style.display !== 'none', position: style.position, x: box.x, y: box.y, width: box.width, bottom: box.bottom,
        border: { left: parseFloat(style.borderLeftWidth), right: parseFloat(style.borderRightWidth), bottom: parseFloat(style.borderBottomWidth) }
      };
    };
    return { primary: column('primary'), secondary: column('secondary'), inner: el('split__inner').getBoundingClientRect().width, ground: getComputedStyle(el('split')).backgroundColor };
  })()`;
  type Column = {
    shown: boolean;
    position: string;
    x: number;
    y: number;
    width: number;
    bottom: number;
    border: { left: number; right: number; bottom: number };
  };
  const measure = (page: Page) => page.evaluate<{ primary: Column; secondary: Column; inner: number; ground: string }>(MEASURE);
  const at = async (page: Page, width: number) => {
    await page.setViewportSize({ width, height: 800 });
    return measure(page);
  };
  /**
   * How many of the site grid's twelve columns the first of two columns side by side spans (#4903): each is whole
   * columns and the gutters inside it, a gutter apart, so `first` over a column and a gutter is its count.
   */
  const columnsOf = (first: Column, second: Column) => {
    const gutter = Math.abs(second.x - first.x) - (second.x > first.x ? first.width : second.width);
    const column = (first.width + second.width - 10 * gutter) / 12;
    return (first.width + gutter) / (column + gutter);
  };

  it.each(['foundation', 'foundation-alt'])(
    'stacks on phones and keeps each ratio from tablet up in %s',
    async (themeId) => {
      // The first column's share of the grid's twelve columns.
      for (const [ratio, expected] of [
        ['equal', 6],
        ['wide-left', 8],
        ['wide-right', 4]
      ] as const) {
        const p = placed(themeId);
        fill(p);
        p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'ratio', variant: ratio }]);
        const page = await open(p.state());
        const phone = await at(page, 390);
        expect(phone.secondary.y, ratio).toBeGreaterThan(phone.primary.bottom);
        for (const c of [phone.primary, phone.secondary]) expect(Math.abs(c.width - phone.inner), ratio).toBeLessThan(1);
        for (const width of [834, 1280]) {
          const wide = await at(page, width);
          expect(wide.secondary.x, `${ratio} at ${width}`).toBeGreaterThan(wide.primary.x + wide.primary.width);
          expect(columnsOf(wide.primary, wide.secondary), `${ratio} at ${width}`).toBeCloseTo(expected, 1);
        }
        await page.close();
      }
    },
    120_000
  );

  it.each(['primary', 'secondary'] as const)(
    'drops an empty column on phones only, when %s is the one filled',
    async (filled) => {
      const p = placed();
      p.run([
        { type: 'node.insert', owner: p.owner, parentId: p.id, slot: filled, primitive: 'paragraph', text: 'Only this' } as EditOperation
      ]);
      const empty = filled === 'primary' ? 'secondary' : 'primary';
      const page = await open(p.state());
      const phone = await at(page, 390);
      expect([phone[filled].shown, phone[empty].shown]).toEqual([true, false]);
      for (const width of [834, 1280]) {
        const wide = await at(page, width);
        expect([wide.primary.shown, wide.secondary.shown]).toEqual([true, true]);
        expect(wide.secondary.x).toBeGreaterThan(wide.primary.x + wide.primary.width);
      }
      await page.close();
    },
    60_000
  );

  it('pins Secondary only when chosen, from tablet up, and prints it in its place', async () => {
    const p = placed();
    fill(p);
    for (const [sticky, wide] of [
      ['flow', 'static'],
      ['pin-secondary', 'sticky']
    ] as const) {
      p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'sticky', variant: sticky }]);
      const page = await open(p.state());
      const positions = [];
      for (const width of [390, 834, 1280]) positions.push((await at(page, width)).secondary.position);
      expect(positions, sticky).toEqual(['static', wide, wide]);
      await page.emulateMedia({ media: 'print' });
      expect((await at(page, 834)).secondary.position, `${sticky} in print`).toBe('static');
      await page.close();
    }
  }, 60_000);

  /** Primary's column is on the left of Secondary's, in the same row. */
  const primaryLeft = (m: { primary: Column; secondary: Column }) =>
    m.secondary.x >= m.primary.x + m.primary.width ? true : m.primary.x >= m.secondary.x + m.secondary.width ? false : null;

  it.each(['foundation', 'foundation-alt'])(
    'puts Primary on the end side from tablet up with every ratio, the wide column keeping its side, and on top on phones in %s (#4072)',
    async (themeId) => {
      // The left column's share of the grid's twelve columns, whichever slot is in it.
      for (const [ratio, left] of [
        ['equal', 6],
        ['wide-left', 8],
        ['wide-right', 4],
        ['wider-left', 7],
        ['wider-right', 5]
      ] as const) {
        const p = placed(themeId);
        fill(p);
        p.run([
          { type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'ratio', variant: ratio },
          { type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'side', variant: 'end' }
        ]);
        const page = await open(p.state());
        // Stacked, Primary on top, up to the tablet breakpoint; side by side from it.
        for (const width of [390, 767]) {
          const phone = await at(page, width);
          expect(phone.secondary.y, `${ratio} at ${width}`).toBeGreaterThan(phone.primary.bottom);
        }
        for (const width of [768, 834, 1280]) {
          const wide = await at(page, width);
          expect(primaryLeft(wide), `${ratio} at ${width}`).toBe(false);
          expect(Math.abs(wide.primary.y - wide.secondary.y), `${ratio} at ${width}`).toBeLessThan(1);
          expect(columnsOf(wide.secondary, wide.primary), `${ratio} at ${width}`).toBeCloseTo(left, 1);
        }
        await page.close();
      }
    },
    120_000
  );

  it('mirrors in a right-to-left site: Primary on the right by default and on the left when second, the first column wider and the hairline between (#4072)', async () => {
    const p = placed();
    fill(p);
    p.run([
      { type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'ratio', variant: 'wide-left' },
      { type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'divider', variant: 'line' }
    ]);
    const seen: Record<string, unknown> = {};
    for (const side of ['start', 'end']) {
      if (side === 'end') p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'side', variant: side }]);
      const page = await open(p.state());
      await page.evaluate("document.documentElement.dir = 'rtl'");
      const wide = await at(page, 1280);
      // The first column, on the right in a right-to-left page, is the wide one (eight of the twelve columns) whichever slot it holds.
      const right = primaryLeft(wide) ? wide.secondary : wide.primary;
      const left = primaryLeft(wide) ? wide.primary : wide.secondary;
      const phone = await at(page, 390);
      seen[side] = {
        primaryLeft: primaryLeft(wide),
        // Whole columns: the hairline's 1px border is in the measured width.
        firstColumns: Math.round(columnsOf(right, left)),
        hairline: wide.primary.border,
        phonePrimaryOnTop: phone.secondary.y > phone.primary.bottom
      };
      await page.close();
    }
    expect(seen).toEqual({
      start: { primaryLeft: false, firstColumns: 8, hairline: { left: 1, right: 0, bottom: 0 }, phonePrimaryOnTop: true },
      end: { primaryLeft: true, firstColumns: 8, hairline: { left: 0, right: 1, bottom: 0 }, phonePrimaryOnTop: true }
    });
  }, 60_000);

  it('draws the hairline between the columns whichever side Primary takes, and under Primary on phones (#4072)', async () => {
    const p = placed();
    fill(p);
    p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'divider', variant: 'line' }]);
    const lines: Record<string, unknown> = {};
    for (const side of ['start', 'end']) {
      p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'side', variant: side }]);
      const page = await open(p.state());
      const phone = await at(page, 390);
      const wide = await at(page, 1280);
      // The hairline faces Secondary: Primary's right edge when it is on the left, its left edge when it is on the right.
      lines[side] = { phone: phone.primary.border, wide: wide.primary.border, primaryLeft: primaryLeft(wide) };
      await page.close();
    }
    expect(lines).toEqual({
      start: { phone: { left: 0, right: 0, bottom: 1 }, wide: { left: 0, right: 1, bottom: 0 }, primaryLeft: true },
      end: { phone: { left: 0, right: 0, bottom: 1 }, wide: { left: 1, right: 0, bottom: 0 }, primaryLeft: false }
    });
  }, 60_000);

  it('pins Secondary with Primary on the end side too, from tablet up', async () => {
    const p = placed();
    fill(p);
    p.run([
      { type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'sticky', variant: 'pin-secondary' },
      { type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'side', variant: 'end' }
    ]);
    const page = await open(p.state());
    const positions = [];
    for (const width of [390, 834, 1280]) positions.push((await at(page, width)).secondary.position);
    expect(positions).toEqual(['static', 'sticky', 'sticky']);
    expect(primaryLeft(await at(page, 1280))).toBe(false);
    await page.close();
  }, 60_000);

  it('reads picture then text on phones in alternating rows, with the picture in Primary each time (#4072)', async () => {
    let state: ProjectState = createStarterState('blank', 'Rows', false, 'foundation');
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const run = (ops: EditOperation[]) => {
      const out = applyOperations(state, ops);
      state = out.state;
      return out.results;
    };
    const rows = [0, 1].map(
      (index) => run([{ type: 'node.insert', owner, parentId: null, index, componentId: 'layout.split' }])[0].nodeId as string
    );
    rows.forEach((row, i) => {
      run([
        { type: 'node.insert', owner, parentId: row, slot: 'primary', primitive: 'paragraph', text: `Picture ${i + 1}` } as EditOperation,
        { type: 'node.insert', owner, parentId: row, slot: 'secondary', primitive: 'paragraph', text: `Text ${i + 1}` } as EditOperation
      ]);
    });
    run([{ type: 'instance.setVariant', owner, nodeId: rows[1], axis: 'side', variant: 'end' }]);
    const page = await open(state);
    // Each row: whether its picture (Primary) is above its text with both drawn, beside it, and on which side.
    const READ = `(() => [...document.querySelectorAll('#app .split')].map((s) => {
      const box = (c) => s.querySelector('.split__' + c).getBoundingClientRect();
      const [p, t] = [box('primary'), box('secondary')];
      const drawn = p.width > 0 && p.height > 0 && t.width > 0 && t.height > 0;
      return {
        pictureAbove: drawn && p.bottom <= t.y + 0.5,
        beside: drawn && Math.abs(p.y - t.y) < 1,
        pictureSide: p.right <= t.x + 0.5 ? 'left' : t.right <= p.x + 0.5 ? 'right' : 'overlap'
      };
    }))()`;
    type Row = { pictureAbove: boolean; beside: boolean; pictureSide: string };
    await page.setViewportSize({ width: 390, height: 800 });
    expect((await page.evaluate<Row[]>(READ)).map((r) => r.pictureAbove)).toEqual([true, true]);
    await page.setViewportSize({ width: 1280, height: 800 });
    expect((await page.evaluate<Row[]>(READ)).map((r) => [r.beside, r.pictureSide])).toEqual([
      [true, 'left'],
      [true, 'right']
    ]);
    await page.close();
  }, 60_000);

  it('paints each tone its own ground', async () => {
    const p = placed();
    const grounds = [];
    for (const tone of ['default', 'muted', 'inverse']) {
      p.run([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.id, axis: 'tone', variant: tone }]);
      const page = await open(p.state());
      grounds.push((await measure(page)).ground);
      await page.close();
    }
    expect(new Set(grounds).size).toBe(3);
  }, 60_000);
});
