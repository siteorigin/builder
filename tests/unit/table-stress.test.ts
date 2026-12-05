/**
 * The stress tables (#3448): the shared fixtures, Component Studio's samples and inspect_component's cases made of
 * them, and, in a real browser, what the inspection reports for a table component that clips at phone width.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
import { digestComponentInspection, inspectionSteps, planComponentInspection, resolveInspectTarget, type InspectTarget } from '@agent/component-inspection';
import { previewSpec } from '../../src/main/runtime/component-preview';
import { sampleChanges, studioSampleProps } from '../../src/renderer/src/lib/studio-samples';
import { studioSpec } from '../../src/renderer/src/lib/studio';
import { removeRendered, serverHtml } from './generated-site';

const START: TableValue = {
  columns: [{ id: 'col_day', label: 'Day', align: 'end' }],
  rows: [{ id: 'row_mon', cells: { col_day: [{ text: 'Mon' }] } }]
};

/** A table component of the project's own, in code, whose wrapper treats what it cannot fit as `overflow` says. */
function tableComponent(overflow: 'hidden' | 'auto', properties?: ComponentDefinition['properties']): { state: ProjectState; def: ComponentDefinition } {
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

  it('leave a required table its rows, and make only the first table the largest', () => {
    const { def } = tableComponent('auto', {
      first: { type: 'table', label: 'First', required: true, default: START },
      second: { type: 'table', label: 'Second', default: START }
    });
    expect(Object.keys(tableSamples(def, {}, 'empty'))).toEqual(['second']);
    expect(Object.keys(tableSamples(def, {}, 'long'))).toEqual(['first', 'second']);
    expect(Object.keys(tableSamples(def, {}, 'largest'))).toEqual(['first']);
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
    // Neither is offered where there is no table to fill.
    const plain = { ...def, properties: {} };
    expect(sampleChanges(plain, 'rtl')).toBe(false);
    expect(sampleChanges(plain, 'largest')).toBe(false);
    expect(previewSpec({ definitionId: def.id, dir: 'sideways' })).toBeNull();
  });

  it('are cases of an inspection, the largest in the starting variant options only', () => {
    const { state, def } = tableComponent('auto');
    def.variantAxes = { tone: { label: 'Tone', default: 'plain', options: { plain: { label: 'Plain' }, loud: { label: 'Loud' }, soft: { label: 'Soft' } } } };
    const cases = planComponentInspection(target(state, def));
    expect(cases.map((c) => c.label)).toEqual(['defaults + filled', 'empty table', 'long table', 'right-to-left table', 'largest table', 'tone=loud', 'tone=soft']);
    const largest = cases.filter((c) => (c.props.table as TableValue).rows.length === TABLE_LIMITS.rows);
    expect(largest.map((c) => [c.label, c.variants])).toEqual([['largest table', {}]]);
    expect(inspectionSteps(target(state, def), cases).filter((s) => s.spec.dir === 'rtl')).toHaveLength(2);
  });
});

const bridge = readFileSync(resolve('src/runtime/bridge.client.js'), 'utf8');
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
    pages.set(key, `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><style>body{margin:0}</style></head><body><main id="main">${body}</main><script>window.__siteoriginPreview = {"key":"abcdefabcdefabcdef","mounted":true};</script><script type="module" src="/bridge.js"></script></body></html>`);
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
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: path === ROUTE ? pages.get(JSON.stringify(step.spec))! : '<!doctype html><title>host</title>' });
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
    return (digest.content.findings ?? []) as Array<{ kind: string; in: string[] }>;
  };

  it.runIf(browserInstalled)('reports a table that clips at phone width, which its starting content does not show', async () => {
    expect((await findings('hidden')).filter((f) => f.kind === 'clipped-text').map((f) => f.in)).toEqual([['long table: phone']]);
  }, 60_000);

  it.runIf(browserInstalled)('reports nothing cut off where the table scrolls sideways instead', async () => {
    expect((await findings('auto')).filter((f) => f.kind === 'clipped-text')).toEqual([]);
  }, 60_000);
});
