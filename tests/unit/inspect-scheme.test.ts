/**
 * The AI's layout and component checks, and the preview check a run passes before it finishes, measure a site with a
 * dark palette in the palette asked for, or the one the canvas previews, and say which (#2001). Before, the measuring
 * frames took no palette at all: after set_preview switched the canvas to dark, inspect_layout still measured light
 * colors and the assistant reported dark-mode contrast as checked.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { ComponentPreviewResult, ComponentPreviewStep } from '@shared/component-preview';
import type { InspectLayoutOptions } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { executeTool, type ToolHost } from '@agent/tools';
import { InspectionLog } from '@agent/report';
import { PreviewCheck, schemesOf } from '@agent/preview-check';
import { measuringScheme, withMeasuredScheme } from '../../src/renderer/src/lib/measuring-frame';

const dual = (state: ProjectState, mode: 'system' | 'toggle' = 'system'): ProjectState => ({
  ...state,
  tokens: { ...state.tokens, colorSchemeMode: mode }
});

describe('the palette the editor measures in', () => {
  it('is the one asked for, else the canvas’s, else the device’s; a site with one palette has none to choose', () => {
    expect(measuringScheme('dark', true, 'light', false)).toBe('dark');
    expect(measuringScheme(undefined, true, 'dark', false)).toBe('dark');
    expect(measuringScheme(undefined, true, 'light', true)).toBe('light');
    expect(measuringScheme(undefined, true, 'system', true)).toBe('dark');
    expect(measuringScheme(undefined, true, 'system', false)).toBe('light');
    expect(measuringScheme(undefined, false, 'dark', true)).toBeUndefined();
    expect(measuringScheme('junk', false, 'dark', true)).toBeUndefined();
    // Asked for by name, whatever this editor knows of the palettes yet, so a check is never filed under the other.
    expect(measuringScheme('dark', false, 'system', false)).toBe('dark');
  });

  it('is named in the report only once the page itself read it', () => {
    expect(withMeasuredScheme({ issues: [], colorScheme: 'dark' }, 'dark')).toEqual({ issues: [], scheme: 'dark' });
    expect(withMeasuredScheme({ issues: [], colorScheme: 'light' }, 'light')).toEqual({ issues: [], scheme: 'light' });
    expect(withMeasuredScheme({ issues: [], colorScheme: 'light' }, 'dark')).toEqual({
      error: 'The preview did not show the page in its dark colors.',
      scheme: 'dark'
    });
    // A bridge that said nothing measured nothing it can vouch for.
    expect(withMeasuredScheme({ issues: [] }, 'light')).toEqual({
      error: 'The preview did not show the page in its light colors.',
      scheme: 'light'
    });
    expect(withMeasuredScheme({ issues: [], colorScheme: 'light' }, undefined)).toEqual({ issues: [] });
    // A check that could not run says which palette it was for, so it is never filed under the other.
    expect(withMeasuredScheme({ error: 'Timed out.' }, 'dark')).toEqual({ error: 'Timed out.', scheme: 'dark' });
    expect(withMeasuredScheme({ error: 'Timed out.' }, undefined)).toEqual({ error: 'Timed out.' });
  });
});

describe('inspect_layout and inspect_component on a site with a dark palette', () => {
  function host(
    state: ProjectState,
    report: (opts?: InspectLayoutOptions) => unknown = (o) => ({ issues: [], ...(o?.scheme ? { scheme: o.scheme } : {}) })
  ) {
    const layouts: unknown[][] = [];
    const components: unknown[][] = [];
    const h = {
      state: () => state,
      revision: () => 3,
      diagnostics: () => [],
      apply: async () => ({ ok: true, revision: 4 }),
      compileAll: async () => [],
      inspectLayout: async (...args: unknown[]) => (layouts.push(args), report(args[2] as InspectLayoutOptions | undefined)),
      inspectComponent: async (...args: unknown[]) => {
        components.push(args);
        const steps = args[0] as ComponentPreviewStep[];
        return steps.map((st): ComponentPreviewResult => ({
          state: 'ready',
          width: st.width,
          definitionId: 'x',
          bounds: null,
          text: '',
          report: {
            viewportWidth: st.width,
            issues: [],
            runtimeErrors: [],
            checks: { contrast: { checked: 2, failed: 0, unverified: 0 } },
            gaps: [],
            scheme: (args[1] as string | undefined) ?? 'light'
          }
        }));
      },
      ask: async () => ''
    } as unknown as ToolHost;
    return { h, layouts, components };
  }

  it('measures a page in the palette asked for, and the result names it', async () => {
    const state = dual(createStarterState('blank', 'Dark', false));
    const { h, layouts } = host(state);
    const out = await executeTool(
      'inspect_layout',
      JSON.stringify({ pageId: state.site.homePageId, viewport: 'desktop', scheme: 'dark' }),
      h,
      'c1'
    );
    expect(out.ok).toBe(true);
    expect(layouts[0]).toEqual([state.site.homePageId, 1280, { scheme: 'dark' }]);
    const content = out.content as unknown as { scheme?: string; report: Record<string, unknown> };
    expect(content.scheme).toBe('dark');
    expect(content.report.scheme).toBeUndefined();
    // Light by name, and the narrowed check of chosen elements, both carry it.
    await executeTool('inspect_layout', JSON.stringify({ pageId: state.site.homePageId, viewport: 'desktop', scheme: 'light' }), h, 'c2');
    expect(layouts[1]).toEqual([state.site.homePageId, 1280, { scheme: 'light' }]);
  });

  it('names the palette a check that could not run was for: asked for, or the one the editor tried', async () => {
    const state = dual(createStarterState('blank', 'Dark', false));
    const failing = host(state, (o) => ({ error: 'Timed out measuring the page.', ...(o?.scheme ? {} : { scheme: 'dark' }) }));
    const tried = await executeTool(
      'inspect_layout',
      JSON.stringify({ pageId: state.site.homePageId, viewport: 'desktop' }),
      failing.h,
      'c1'
    );
    expect(tried.ok).toBe(false);
    expect(JSON.stringify(tried.content)).toContain('"scheme":"dark"');
    const asked = await executeTool(
      'inspect_layout',
      JSON.stringify({ pageId: state.site.homePageId, viewport: 'desktop', scheme: 'light' }),
      failing.h,
      'c2'
    );
    expect(JSON.stringify(asked.content)).toContain('"scheme":"light"');
  });

  it('keeps each palette asked for apart on the card for an address that is no page (#2697)', async () => {
    const state = dual(createStarterState('blank', 'Dark', false));
    const { h } = host(state);
    const log = new InspectionLog();
    for (const scheme of ['light', 'dark']) {
      const args = JSON.stringify({ pageId: '/team/ada/', viewport: 'phone', scheme });
      const out = await executeTool('inspect_layout', args, h, scheme);
      log.record(`?${args}`, 'phone', out.ok, (out.content as unknown as { error: { details: unknown } }).error.details);
    }
    expect(log.checks(state).map((c) => c.text)).toEqual([
      "Couldn't check the layout at phone width on /team/ada/ in light mode.",
      "Couldn't check the layout at phone width on /team/ada/ in dark mode."
    ]);
  });

  it('leaves the palette to the editor when none is asked for, and says the one the editor measured', async () => {
    const state = dual(createStarterState('blank', 'Dark', false));
    // The canvas previews dark colors: the editor measures in them and says so.
    const { h, layouts } = host(state, () => ({ issues: [], scheme: 'dark' }));
    const out = await executeTool('inspect_layout', JSON.stringify({ pageId: state.site.homePageId, viewport: 'phone' }), h, 'c1');
    expect(layouts[0]).toEqual([state.site.homePageId, 390]);
    expect((out.content as unknown as { scheme?: string }).scheme).toBe('dark');
  });

  it('refuses dark colors on a site with one palette, without measuring', async () => {
    const state = createStarterState('blank', 'Single', false);
    const { h, layouts, components } = host(state);
    const page = await executeTool(
      'inspect_layout',
      JSON.stringify({ pageId: state.site.homePageId, viewport: 'desktop', scheme: 'dark' }),
      h,
      'c1'
    );
    expect(page.ok).toBe(false);
    expect(JSON.stringify(page.content)).toContain('single color palette');
    const component = await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid', scheme: 'dark' }), h, 'c2');
    expect(component.ok).toBe(false);
    expect(JSON.stringify(component.content)).toContain('single color palette');
    expect(layouts).toEqual([]);
    expect(components).toEqual([]);
    // The refusal is filed under the palette asked for, never as a failed check of the page's one palette.
    expect(JSON.stringify(page.content)).toContain('"scheme":"dark"');
    // Nothing named: one palette, nothing said about it.
    const plain = await executeTool('inspect_layout', JSON.stringify({ pageId: state.site.homePageId, viewport: 'desktop' }), h, 'c3');
    expect(plain.ok).toBe(true);
    expect((plain.content as unknown as { scheme?: string }).scheme).toBeUndefined();
    // Light by name is measured as the preview shows the site, never forced to the device's light setting.
    const light = await executeTool(
      'inspect_layout',
      JSON.stringify({ pageId: state.site.homePageId, viewport: 'desktop', scheme: 'light' }),
      h,
      'c4'
    );
    expect(light.ok).toBe(true);
    expect(layouts.at(-1)).toEqual([state.site.homePageId, 1280]);
    await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid', scheme: 'light' }), h, 'c5');
    expect(components.at(-1)).toHaveLength(1);
  });

  it('shows a component in the palette asked for, and its result and summary name it', async () => {
    const state = dual(createStarterState('blank', 'Dark', false));
    const { h, components } = host(state);
    const out = await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid', scheme: 'dark' }), h, 'c1');
    expect(out.ok).toBe(true);
    expect(components[0][1]).toBe('dark');
    const content = out.content as unknown as { scheme?: string; summary: string };
    expect(content.scheme).toBe('dark');
    expect(content.summary).toContain('in dark mode');
  });
});

describe('the result card and the run’s checks keep each palette apart', () => {
  it('lists a page’s light and dark checks as their own rows, each naming its palette', () => {
    const state = dual(createStarterState('blank', 'Dark', false));
    const home = state.site.homePageId;
    const log = new InspectionLog();
    const report = (failed: number) => ({
      issues: [],
      documentWidth: 1280,
      viewportWidth: 1280,
      checks: { contrast: { checked: 4, failed, unverified: 0 } }
    });
    log.record(home, 'desktop', true, { pageId: home, viewport: 'desktop', scheme: 'light', report: report(0) }, report(0));
    log.record(home, 'desktop', true, { pageId: home, viewport: 'desktop', scheme: 'dark', report: report(2) }, report(2));
    expect(log.fresh(home, 'desktop')?.report).toEqual(report(0));
    expect(log.fresh(home, 'desktop', 'dark')?.report).toEqual(report(2));
    const rows = log.checks(state).map((r) => r.text);
    expect(rows.some((t) => t.includes('in light mode'))).toBe(true);
    expect(rows.filter((t) => t.includes('in dark mode')).length).toBeGreaterThan(0);
    // A failed dark check names its palette too, and leaves the light one standing.
    log.record(home, 'desktop', false, { pageId: home, viewport: 'desktop', scheme: 'dark' });
    expect(log.fresh(home, 'desktop')?.ok).toBe(true);
    expect(log.checks(state).map((r) => r.text)).toContain(
      `Couldn't check the layout at desktop width on ${state.pages[home].title} in dark mode.`
    );
  });
});

describe('the preview check a run passes before it finishes (#742) on a site with a dark palette', () => {
  const remove = (state: ProjectState): EditOperation[] => {
    const home = state.pages[state.site.homePageId];
    return [{ type: 'node.remove', owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0] } as EditOperation];
  };
  const wide = { documentWidth: 1600, viewportWidth: 1280, issues: [{ kind: 'horizontal-overflow', message: 'Wide.' }] };
  const fits = { documentWidth: 1280, viewportWidth: 1280, issues: [] };

  it('checks every changed page in both palettes; a site with one palette in its one', () => {
    const single = createStarterState('blank', 'Single', false);
    const state = dual(single);
    expect(schemesOf(single)).toEqual([undefined]);
    expect(schemesOf(state)).toEqual(['light', 'dark']);
    const check = new PreviewCheck(state, 'Tidy the home page', 1280);
    check.landed(remove(state), state, state);
    expect(check.plan(state).targets).toEqual([
      { pageId: state.site.homePageId, viewport: 'desktop', scheme: 'light' },
      { pageId: state.site.homePageId, viewport: 'desktop', scheme: 'dark' }
    ]);
    const plain = new PreviewCheck(single, 'Tidy the home page', 1280);
    plain.landed(remove(single), single, single);
    expect(plain.plan(single).targets).toEqual([{ pageId: single.site.homePageId, viewport: 'desktop' }]);
  });

  it('measures each palette before the change, and sends back what the change broke in dark colors, saying so', async () => {
    const state = dual(createStarterState('blank', 'Dark', false));
    const home = state.site.homePageId;
    const check = new PreviewCheck(state, 'Tidy the home page', 1280);
    const asked: unknown[][] = [];
    // Already too wide in light colors before the run, not in dark ones.
    await check.beforeApply(
      remove(state),
      state,
      async (...args) => (asked.push(args), { ok: true, report: args[2] === 'light' ? wide : fits }),
      () => undefined
    );
    expect(asked).toEqual([
      [home, 'desktop', 'light'],
      [home, 'desktop', 'dark'],
      [home, 'phone', 'light'],
      [home, 'phone', 'dark']
    ]);
    check.landed(remove(state), state, state);
    // Each palette against its own baseline: light was already wide, dark is wide only now.
    const found = check.introduced(state, [
      { pageId: home, viewport: 'desktop', scheme: 'light', m: { ok: true, report: wide } },
      { pageId: home, viewport: 'desktop', scheme: 'dark', m: { ok: true, report: wide } }
    ]);
    expect(found).toHaveLength(1);
    expect(found[0].scheme).toBe('dark');
    expect(found[0].problems).toContain('at desktop width in dark mode');
    expect(found[0].card).toContain('in dark mode:');
    // Sent back for repair, so checked again in dark colors; not checked again it is a row of its own.
    expect(check.plan(state).targets).toContainEqual({ pageId: home, viewport: 'desktop', scheme: 'dark' });
    expect(check.unresolved(state, []).map((r) => r.text)).toEqual([
      `Found problems at desktop width on ${state.pages[home].title} in dark mode that could not be checked again after the last change.`
    ]);
    // A light check of the same page and width does not stand for the dark one checked again.
    expect(check.unresolved(state, [{ pageId: home, viewport: 'desktop', scheme: 'light', m: { ok: true, report: wide } }])).toHaveLength(
      1
    );
    expect(check.unresolved(state, [{ pageId: home, viewport: 'desktop', scheme: 'dark', m: { ok: true, report: fits } }])).toEqual([]);
    // The dark palette turned off: nothing is left to check or fix in it.
    const single = { ...state, tokens: { ...state.tokens, colorSchemeMode: 'single' as const } };
    expect(check.plan(single).targets.some((t) => t.scheme === 'dark')).toBe(false);
    expect(check.unresolved(single, [])).toEqual([]);
  });

  it('holds a dark palette the run turned on to the problems the page already had in its light colors', async () => {
    const start = createStarterState('blank', 'Light', false);
    const home = start.site.homePageId;
    const check = new PreviewCheck(start, 'Add a dark mode and tidy the home page', 1280);
    // Measured before the run reached it, with one palette: already too wide.
    await check.beforeApply(
      remove(start),
      start,
      async () => ({ ok: true, report: wide }),
      () => undefined
    );
    const after = dual(start);
    check.landed(remove(start), start, after);
    // Still too wide in both palettes: the page's own problem, never sent back as the run's.
    expect(
      check.introduced(after, [
        { pageId: home, viewport: 'desktop', scheme: 'light', m: { ok: true, report: wide } },
        { pageId: home, viewport: 'desktop', scheme: 'dark', m: { ok: true, report: wide } }
      ])
    ).toEqual([]);
    // A script the dark palette breaks is the run's, beside the overflow the page already had.
    const broken = { ...wide, runtimeErrors: ['dark.js failed'] };
    const found = check.introduced(after, [{ pageId: home, viewport: 'desktop', scheme: 'dark', m: { ok: true, report: broken } }]);
    expect(found.map((f) => f.problems)).toEqual([expect.stringMatching(/in dark mode: A script failed: dark\.js failed$/)]);
  });

  it('still compares a dark palette the run turned on after the run went on to edit the page again', async () => {
    const start = createStarterState('blank', 'Light', false);
    const home = start.site.homePageId;
    const check = new PreviewCheck(start, 'Add a dark mode, then tidy the home page', 1280);
    // One batch turns the dark palette on (a change every page shows), measured before in its one palette.
    const enable = [{ type: 'token.setColorScheme', mode: 'system' } as unknown as EditOperation];
    await check.beforeApply(
      enable,
      start,
      async () => ({ ok: true, report: fits }),
      () => undefined
    );
    const after = dual(start);
    check.landed(enable, start, after);
    // The next edits Home, on a site that now has both palettes: nothing can be measured from before the run there.
    await check.beforeApply(
      remove(after),
      after,
      async () => ({ ok: true, report: wide }),
      () => undefined
    );
    check.landed(remove(after), after, after);
    const found = check.introduced(after, [{ pageId: home, viewport: 'desktop', scheme: 'dark', m: { ok: true, report: wide } }]);
    expect(found.map((f) => f.scheme)).toEqual(['dark']);
  });
});
