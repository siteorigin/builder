/**
 * The stress tables (#3448): the shared fixtures, Component Studio's samples and inspect_component's cases made of
 * them, and, in a real browser, what the inspection reports for a table component that clips at phone width.
 */
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import type { ComponentPreviewResult, ComponentPreviewStep } from '@shared/component-preview';
import { PREVIEW_META, PREVIEW_MODULE } from '@shared/component-preview';
import type { ComponentDefinition, ProjectState, TableValue } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { generateComponentPreview } from '@generator/preview';
import { TABLE_LIMITS } from '@engine/table';
import { tableFixture, tableSamples } from '@engine/table-fixtures';
import { normalizeProp } from '@engine/values';
import {
  digestComponentInspection,
  INSPECT_WIDTHS,
  inspectionSteps,
  planComponentInspection,
  resolveInspectTarget,
  type InspectTarget
} from '@agent/component-inspection';
import { previewSpec } from '../../src/main/runtime/component-preview';
import { sampleChanges, studioSampleProps } from '@shared/studio-samples';
import { studioSpec } from '@shared/studio';
import { removeRendered, serverHtml } from './generated-site';
import { bridge } from './bridge-script';

const START: TableValue = {
  columns: [{ id: 'col_day', label: 'Day', align: 'end' }],
  rows: [{ id: 'row_mon', cells: { col_day: [{ text: 'Mon' }] } }]
};

/** A table component of the project's own, in code, whose wrapper treats what it cannot fit as `overflow` says. */
function tableComponent(
  overflow: 'hidden' | 'auto',
  properties?: ComponentDefinition['properties']
): { state: ProjectState; def: ComponentDefinition } {
  const state = createStarterState('blank', 'Table Stress', false);
  const def = {
    schemaVersion: 1,
    id: 'cmp_times',
    componentId: 'custom.times',
    contractVersion: 1,
    kind: 'code',
    owner: 'project',
    name: 'Times',
    description: '',
    category: 'content',
    tags: [],
    properties: properties ?? { table: { type: 'table', label: 'Times', default: START } },
    parts: {},
    sourcePath: 'src/lib/siteorigin/custom/Times.svelte',
    source: `<script>
  let { table } = $props();
</script>

<div class="wrap">
  <table>
    <tbody>
      {#each table.rows as row (row.id)}
        <tr>
          {#each table.columns as column (column.id)}
            <td>{(row.cells[column.id] ?? []).map((span) => span.text).join('')}</td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .wrap { overflow: ${overflow}; }
  table { white-space: nowrap; font: 16px/24px sans-serif; }
</style>
`
  } as unknown as ComponentDefinition;
  state.components[def.id] = def;
  return { state, def };
}

const target = (state: ProjectState, def: ComponentDefinition) => resolveInspectTarget(state, { definitionId: def.id }) as InspectTarget;

describe('stress tables', () => {
  it('keep the starting columns, and the largest adds to them up to the most a table holds', () => {
    const { state } = tableComponent('auto');
    const schema = { type: 'table' as const, label: 'Times', default: START };
    for (const fixture of ['empty', 'long', 'rtl', 'largest'] as const) {
      const made = tableFixture(START, fixture);
      // Stored as made: an edit would take it unchanged.
      expect(normalizeProp(schema, made, state, 'Times'), fixture).toEqual(made);
      expect(made.columns[0], fixture).toEqual(START.columns[0]);
      expect(tableFixture(START, fixture), fixture).toEqual(made);
    }
    expect(tableFixture(START, 'empty').rows).toEqual([]);
    expect(JSON.stringify(tableFixture(START, 'long'))).toContain('"link"');
    expect(JSON.stringify(tableFixture(START, 'rtl'))).toMatch(/[؀-ۿ]/);
    const largest = tableFixture(START, 'largest');
    expect([largest.columns.length, largest.rows.length]).toEqual([TABLE_LIMITS.columns, TABLE_LIMITS.rows]);
  });

  it('keep every column and row ID of a wider table, adding IDs none of them uses', () => {
    const wide: TableValue = {
      columns: [
        { id: 'col_sample1', label: 'Day' },
        { id: 'col_time', label: 'Time', align: 'center' }
      ],
      rows: [{ id: 'row_sample1', cells: { col_sample1: [], col_time: [] } }]
    };
    for (const fixture of ['empty', 'long', 'rtl'] as const) expect(tableFixture(wide, fixture).columns, fixture).toEqual(wide.columns);
    const largest = tableFixture(wide, 'largest');
    expect(largest.columns.slice(0, 2)).toEqual(wide.columns);
    expect(largest.rows[0].id).toBe('row_sample1');
    for (const list of [largest.columns, largest.rows]) expect(new Set(list.map((x) => x.id)).size).toBe(list.length);
  });

  it('are made from the table a component holds now, and not from one without columns', () => {
    const { def } = tableComponent('auto');
    const held: TableValue = { columns: [{ id: 'col_held', label: 'Held' }], rows: [] };
    expect(tableSamples(def, { table: held }, 'long').table.columns).toEqual(held.columns);
    expect(tableSamples(def, { table: { columns: [], rows: [] } }, 'long')).toEqual({});
  });

  it('leave a required table its rows, and make only the first table the largest', () => {
    const { def } = tableComponent('auto', {
      first: { type: 'table', label: 'First', required: true, default: START },
      second: { type: 'table', label: 'Second', default: START }
    });
    expect(Object.keys(tableSamples(def, {}, 'empty'))).toEqual(['second']);
    expect(Object.keys(tableSamples(def, {}, 'long'))).toEqual(['first', 'second']);
    expect(Object.keys(tableSamples(def, {}, 'largest'))).toEqual(['first']);
    expect(tableSamples(def, {}, 'largest').first.rows).toHaveLength(TABLE_LIMITS.rows);
  });

  it('are Component Studio’s samples, the right-to-left one on a right-to-left page', () => {
    const { state, def } = tableComponent('auto');
    expect((studioSampleProps(def, 'long')!.table as TableValue).rows).toHaveLength(4);
    expect((studioSampleProps(def, 'empty')!.table as TableValue).rows).toEqual([]);
    for (const sample of ['long', 'empty', 'rtl', 'largest'] as const) {
      expect(sampleChanges(def, sample), sample).toBe(true);
      const spec = previewSpec(studioSpec(def, { sample, variants: {} } as never, undefined, state))!;
      expect(spec.dir, sample).toBe(sample === 'rtl' ? 'rtl' : undefined);
      const made = generateComponentPreview(state, spec);
      if ('error' in made) throw new Error(made.error);
      expect(JSON.parse(made.files.get(PREVIEW_META)!).dir, sample).toBe(sample === 'rtl' ? 'rtl' : 'ltr');
    }
    expect(JSON.stringify(studioSampleProps(def, 'rtl'))).toMatch(/[\u0600-\u06FF]/);
    expect((studioSampleProps(def, 'largest')!.table as TableValue).rows).toHaveLength(TABLE_LIMITS.rows);
    // Neither is offered where there is no table to fill.
    const plain = { ...def, properties: {} };
    expect(sampleChanges(plain, 'rtl')).toBe(false);
    expect(sampleChanges(plain, 'largest')).toBe(false);
    expect(previewSpec({ definitionId: def.id, dir: 'sideways' })).toBeNull();
  });

  it('are cases of an inspection, the largest in the starting variant options only', () => {
    const { state, def } = tableComponent('auto');
    def.variantAxes = {
      tone: { label: 'Tone', default: 'plain', options: { plain: { label: 'Plain' }, loud: { label: 'Loud' }, soft: { label: 'Soft' } } }
    };
    const cases = planComponentInspection(target(state, def));
    expect(cases.map((c) => c.label)).toEqual([
      'defaults + filled',
      'empty table',
      'long table',
      'right-to-left table',
      'largest table',
      'tone=loud',
      'tone=soft'
    ]);
    const largest = cases.filter((c) => (c.props.table as TableValue).rows.length === TABLE_LIMITS.rows);
    expect(largest.map((c) => [c.label, c.variants])).toEqual([['largest table', {}]]);
    const rtl = inspectionSteps(target(state, def), cases).filter((s) => s.spec.dir === 'rtl');
    expect(rtl.map((s) => s.width)).toEqual([390, 1280]);
    expect(JSON.stringify(rtl[0].spec.props)).toMatch(/[\u0600-\u06FF]/);
  });

  it('are not sent to the preview where a table is as the component starts it, beside the rest of the content', () => {
    const { state, def } = tableComponent('auto', {
      table: { type: 'table', label: 'Times', default: START },
      other: { type: 'table', label: 'Other', default: START },
      title: { type: 'string', label: 'Title', default: 'Opening times' }
    });
    const t = target(state, def);
    const cases = planComponentInspection(t);
    const sent = (label: string) =>
      inspectionSteps(
        t,
        cases.filter((c) => c.label.endsWith(label))
      )[0].spec.props!;
    expect(sent('filled')).toEqual({ title: 'Opening times' });
    expect(Object.keys(sent('largest table')).sort()).toEqual(['table', 'title']);
  });
});

const browserInstalled = existsSync(chromium.executablePath());
const ROUTE = '/__siteorigin/component/abcdefabcdefabcdef/';

/** Each step rendered as the preview prepares it and measured by the preview bridge in a frame of its width. */
async function measure(state: ProjectState, steps: ComponentPreviewStep[]): Promise<ComponentPreviewResult[]> {
  const pages = new Map<string, string>();
  for (const step of steps) {
    const key = JSON.stringify(step.spec);
    if (pages.has(key)) continue;
    const made = generateComponentPreview(state, previewSpec(step.spec)!);
    if ('error' in made) throw new Error(made.error);
    const { lang, dir } = JSON.parse(made.files.get(PREVIEW_META)!) as { lang: string; dir: string };
    const body = await serverHtml(made.files as Map<string, string>, 'table-stress-', PREVIEW_MODULE, true);
    pages.set(
      key,
      `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><style>body{margin:0}</style></head><body><main id="main">${body}</main><script>window.__siteoriginPreview = {"key":"abcdefabcdefabcdef","mounted":true};</script><script type="module" src="/bridge.js"></script></body></html>`
    );
  }
  const browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  try {
    const results: ComponentPreviewResult[] = [];
    for (const step of steps) {
      const page = await browser.newPage();
      const origin = 'http://preview.test';
      await page.route(`${origin}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: path === ROUTE ? pages.get(JSON.stringify(step.spec))! : '<!doctype html><title>host</title>'
        });
      });
      await page.goto(`${origin}/`);
      const report = await page.evaluate<unknown>(`new Promise((done, fail) => {
        const frame = document.createElement('iframe');
        frame.name = 'so-test';
        Object.assign(frame.style, { width: '${step.width}px', height: '900px', border: '0' });
        window.addEventListener('message', (e) => {
          if (e.data?.type === 'ready') frame.contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'inspect', payload: { requestId: 'r', readability: true, gaps: true } }, '*');
          if (e.data?.type === 'inspectResult') done(e.data.payload.report);
        });
        setTimeout(() => fail(new Error('No inspection result.')), 15000);
        frame.src = '${ROUTE}';
        document.body.appendChild(frame);
      })`);
      results.push({ state: 'ready', width: step.width, report });
      await page.close();
    }
    return results;
  } finally {
    await browser.close();
  }
}

describe('inspect_component on a table component', () => {
  afterAll(removeRendered);

  const findings = async (overflow: 'hidden' | 'auto') => {
    const { state, def } = tableComponent(overflow);
    const t = target(state, def);
    const cases = planComponentInspection(t).filter((c) => c.label === 'defaults + filled' || c.label === 'long table');
    const digest = digestComponentInspection(t, cases, await measure(state, inspectionSteps(t, cases)), { offset: 0, total: cases.length });
    expect(digest.measured).toBe(4);
    return (digest.content.findings ?? []) as Array<{ kind: string; message: string; in: string[] }>;
  };

  it.runIf(browserInstalled)(
    'reports a table that clips at phone width, which its starting content does not show',
    async () => {
      const clipped = (await findings('hidden')).filter((f) => f.kind === 'clipped-text');
      expect(clipped.map((f) => f.in)).toEqual([['long table: phone']]);
      expect(clipped[0].message).toMatch(/side|horizontal|wid/i);
    },
    60_000
  );

  it.runIf(browserInstalled)(
    'reports nothing cut off where the table scrolls sideways instead',
    async () => {
      // Nor wider than the screen: the wrapper holds the table.
      expect((await findings('auto')).filter((f) => f.kind === 'clipped-text' || f.kind === 'horizontal-overflow')).toEqual([]);
    },
    60_000
  );
});

describe('inspect_component on Foundation’s tables', () => {
  afterAll(removeRendered);

  // A link alone in its cell (the right-to-left table's third) has no sentence around it, so at phone width the
  // runtime Table gives it a fingertip's height and width rather than its line of text (#3996).
  it.runIf(browserInstalled).each(['block.table', 'data.table'])(
    'measures %s’s lone links as tap targets of full size at phone width',
    async (componentId) => {
      const state = createStarterState('blank', 'Table Stress', false, 'foundation');
      const t = resolveInspectTarget(state, { componentId }) as InspectTarget;
      const cases = planComponentInspection(t).filter((c) => c.label === 'right-to-left table');
      const steps = inspectionSteps(t, cases).filter((s) => s.width === INSPECT_WIDTHS.phone);
      expect(steps).toHaveLength(1);
      const [{ report }] = (await measure(state, steps)) as Array<{
        report: { checks: { tapTargets: { checked: number; failed: number } }; issues: Array<{ kind: string }> };
      }>;
      // Each of the stress table's three rows has a link alone in one of its cells, and each is measured.
      expect(report.checks.tapTargets).toMatchObject({ checked: 3, failed: 0 });
      expect(report.issues.filter((i) => i.kind === 'small-tap-target')).toEqual([]);
    },
    60_000
  );

  // A link's words marked differently are still one link, and a full stop beside it is not a sentence, so each is a
  // tap target of full size; a link among words stays the size of its line, as the check allows.
  it.runIf(browserInstalled)(
    'takes a link split by its marks, or with a full stop after it, as alone in its cell',
    async () => {
      const state = createStarterState('blank', 'Table Stress', false, 'foundation');
      const book = { type: 'url', target: 'https://example.com/book' };
      const call = { type: 'tel', target: '+15550142' };
      const terms = { type: 'url', target: 'https://example.com/terms' };
      const table = {
        columns: [{ id: 'col_more', label: 'More' }],
        rows: [
          { id: 'row_book', cells: { col_more: [{ text: 'Book', strong: true, link: book }, { text: ' ' }, { text: 'now', link: book }] } },
          { id: 'row_call', cells: { col_more: [{ text: 'Call', link: call }, { text: '.' }] } },
          { id: 'row_terms', cells: { col_more: [{ text: 'Read the ' }, { text: 'terms', link: terms }] } }
        ]
      } as unknown as TableValue;
      const def = {
        ...tableComponent('auto').def,
        properties: { table: { type: 'table', label: 'More', default: table } },
        source: `<script>
  import SoTable from '../runtime/Table.svelte';
  let { table } = $props();
</script>

<SoTable {table} />
`
      } as ComponentDefinition;
      state.components[def.id] = def;
      const t = target(state, def);
      const cases = planComponentInspection(t).filter((c) => c.label.split(' + ').includes('defaults'));
      const steps = inspectionSteps(t, cases).filter((s) => s.width === INSPECT_WIDTHS.phone);
      expect(steps).toHaveLength(1);
      const [{ report }] = (await measure(state, steps)) as Array<{
        report: { checks: { tapTargets: { checked: number; failed: number } }; issues: Array<{ kind: string }> };
      }>;
      // "Book now" is one link and "Call" another, each measured and of full size; "terms" sits in a sentence.
      expect(report.checks.tapTargets).toMatchObject({ checked: 2, failed: 0 });
      expect(report.issues.filter((i) => i.kind === 'small-tap-target')).toEqual([]);
    },
    60_000
  );
});
