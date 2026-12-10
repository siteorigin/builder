/**
 * The assistant's set_preview (#1405): the canvas's width, preview colors and Edit or Preview, changed as the toolbar
 * changes them and held to what the toolbar allows now, and while Component Studio is open, its sample content, variant
 * options and UI states, as its preview bar changes them (#1980), and the page the canvas shows, opened as Pages opens it
 * (#2747). The answer says what the controls show afterwards, so the assistant reports what happened rather than what it
 * asked for.
 */
import { hasDarkPalette } from '@shared/color-scheme';
import type { PreviewControlRefusal, PreviewControlRequest, PreviewControlResult, PreviewStudioSettings } from '@shared/preview-control';
import { VIEWPORT_PRESETS, presetForWidth } from '@shared/styles';
import { axesOf } from '@shared/variants';
import { declaredState, stateValueFits } from '@engine/schema';
import { api, getState, setState, setViewport, type State } from '../store';
import { selectPage, setMode, setStudioView } from './actions';
import { VIEWPORT_LIMITS } from './layout';
import { studioContent, studioStates, studioVariants, type StudioView } from '@shared/studio';
import { STUDIO_SAMPLES, sampleChanges } from '@shared/studio-samples';
import { itemStatePositions } from '@shared/ui-state';
import { activeWorkspace, canvasCovered } from './workspace';
import { assetsExpandedShown } from './asset-view';

/** The component open in Component Studio and how its bar is set, while there is one. */
function openStudio(s: State) {
  const dm = s.definitionMode;
  const def =
    dm?.studio && s.snapshot && Object.hasOwn(s.snapshot.state.components, dm.definitionId)
      ? s.snapshot.state.components[dm.definitionId]
      : undefined;
  return dm?.studio && def ? { def, view: dm.studio } : null;
}

/** What Component Studio's bar shows now, for the answer. */
function studioNow(s: State): NonNullable<Extract<PreviewControlResult, { now: unknown }>['now']['studio']> | undefined {
  const open = openStudio(s);
  if (!open) return undefined;
  const { def, view } = open;
  return {
    component: def.name,
    content: view.placement ? 'placement' : view.sample,
    variants: studioVariants(def, view, s.variantStyle),
    states: studioStates(def, view)
  };
}

/**
 * The bar's new view for `req`, checked whole against the component as it is: every part asked for, or the reason
 * none of it can be shown. A sample chosen takes the place of a placement's content, as the bar's Sample select does.
 */
function studioPatch(s: State, req: PreviewStudioSettings): { patch: Partial<StudioView> } | { reason: string } {
  const open = openStudio(s);
  if (!open)
    return {
      reason:
        'Component Studio is not open, so it has no sample content, variants or UI states to show. The author opens a component in Component Studio to see them.'
    };
  const { def, view } = open;
  if (req.definitionId !== undefined && req.definitionId !== def.id)
    return { reason: `Component Studio now shows ${def.name}, not the component this request is about, so its preview was left as it is.` };
  const problems: string[] = [];
  const patch: Partial<StudioView> = {};
  if (req.sample !== undefined) {
    // The bar offers a sample only when it fills some field differently from the starting content, and the one it shows.
    const offered = STUDIO_SAMPLES.filter((o) => o.value === 'defaults' || o.value === view.sample || sampleChanges(def, o.value));
    const sample = offered.find((o) => o.value === req.sample);
    if (!sample)
      problems.push(
        `${def.name} has no sample "${req.sample}" that differs from its starting content (it offers ${offered.map((o) => `${o.value} (${o.label})`).join(', ')}).`
      );
    else Object.assign(patch, { sample: sample.value, placement: undefined });
  }
  const axes = new Map(axesOf(def));
  if (req.variants?.length) {
    const variants = { ...view.variants };
    for (const { axis, option } of req.variants) {
      const a = axes.get(axis);
      if (!a)
        problems.push(
          axes.size
            ? `${def.name} has no variant axis "${axis}" (its axes: ${[...axes.keys()].join(', ')}).`
            : `${def.name} has no variants.`
        );
      else if (!Object.hasOwn(a.options, option))
        problems.push(`The ${a.label || axis} axis has no option "${option}" (its options: ${Object.keys(a.options).join(', ')}).`);
      else variants[axis] = option;
    }
    patch.variants = variants;
  }
  if (req.states?.length) {
    const states = { ...view.states };
    // An item is previewed at a position among the items the content shows once this applies (Long copy has more).
    const content = studioContent(s.snapshot?.state, def, { ...view, ...patch });
    for (const { name, value } of req.states) {
      const declared = declaredState(def, name);
      const names = Object.keys(def.state ?? {}).filter((n) => declaredState(def, n));
      if (!declared) {
        problems.push(
          names.length ? `${def.name} has no UI state "${name}" (its states: ${names.join(', ')}).` : `${def.name} has no UI states.`
        );
        continue;
      }
      if (value === null) {
        delete states[name];
        continue;
      }
      const items = declared.type === 'item' && Array.isArray(content?.[declared.list]) ? (content[declared.list] as unknown[]) : undefined;
      // The positions the bar offers: the items shown, and the one previewed now.
      const current = view.states?.[name];
      const positions =
        declared.type === 'item'
          ? itemStatePositions(def, declared, items, typeof current === 'number' ? current : declared.initial).map((p) => p.value)
          : [];
      const fits =
        declared.type === 'item'
          ? typeof value === 'number' && positions.includes(value) && stateValueFits(declared, value)
          : stateValueFits(declared, value);
      if (!fits)
        problems.push(
          declared.type === 'boolean'
            ? `The ${declared.label || name} state is on or off: true or false.`
            : declared.type === 'item'
              ? `The ${declared.label || name} state is an item's position: ${positions.join(', ')}.`
              : `The ${declared.label || name} state has no value "${String(value)}" (its values: ${declared.options.map((o) => o.value).join(', ')}).`
        );
      else states[name] = value;
    }
    patch.states = states;
  }
  return problems.length ? { reason: problems.join(' ') } : { patch };
}

/** Apply what `req` asks to the editor as it is now, and say what it shows. */
export function applyPreviewControl(req: Omit<PreviewControlRequest, 'requestId' | 'deadline' | 'workspaceKey'>): PreviewControlResult {
  const s = getState();
  if (s.screen !== 'editor' || !s.snapshot) return { error: 'No project is open in the editor.' };
  if (s.leaving) return { error: 'The project is closing.' };
  const refused: PreviewControlRefusal[] = [];
  const changed: PreviewControlRefusal['setting'][] = [];
  // The page first, as Pages opens it: it puts away the post writer, the SEO view or Assets widened covering the canvas
  // (#5228), so the width, colors and mode asked with it apply to that page.
  if (req.pageId !== undefined) {
    const page = Object.hasOwn(s.snapshot.state.pages, req.pageId) ? s.snapshot.state.pages[req.pageId] : undefined;
    // Gone since the request found it: nothing asked with it applies to the page left on screen instead.
    if (!page)
      return { error: 'That page is no longer in the site, so the editor stays on the page it shows and nothing in the preview changed.' };
    if (
      req.pageId !== s.pageId ||
      s.definitionMode ||
      s.templateMode ||
      canvasCovered(activeWorkspace(s)) ||
      assetsExpandedShown(s) ||
      s.postView === 'preview'
    ) {
      selectPage(req.pageId);
      changed.push('page');
    } else {
      // Already on screen: Pages still unfolds the branch it is in, so its row can be seen.
      setState({ pageReveal: { opening: s.snapshot.workspaceKey, pageId: req.pageId } });
    }
  }
  const workspace = activeWorkspace(getState());
  const covered = canvasCovered(workspace);
  const seo = workspace === 'seo';
  // Site settings (#2894) covers the canvas as the SEO view does.
  const site = workspace === 'site';
  const over = seo
    ? 'The SEO view covers the canvas. Close the SEO view (Esc)'
    : 'Site settings covers the canvas. Close Site settings (Esc)';
  const dark = hasDarkPalette(s.snapshot.state.tokens);
  const width = req.width ?? (req.viewport ? VIEWPORT_PRESETS[req.viewport] : undefined);
  const widthSetting = req.width !== undefined ? 'width' : 'viewport';
  if (width !== undefined) {
    if (!Number.isInteger(width) || width < VIEWPORT_LIMITS.min || width > VIEWPORT_LIMITS.max)
      refused.push({
        setting: widthSetting,
        reason: `The preview width is a whole number from ${VIEWPORT_LIMITS.min} to ${VIEWPORT_LIMITS.max} px.`
      });
    else if (covered)
      refused.push({
        setting: widthSetting,
        reason:
          seo || site
            ? `${over} to see the page at another width.`
            : 'The post writer covers the canvas. Preview in site shows the post at another width.'
      });
    else if (width !== getState().viewport) {
      setViewport(width);
      changed.push(widthSetting);
    }
  }
  if (req.scheme !== undefined) {
    // A site with one palette looks the same in either: the toolbar offers the choice only beside a dark one.
    if (!dark)
      refused.push({
        setting: 'scheme',
        reason:
          'This site has a single color palette, so it has no dark colors to preview. Adding a dark palette in Site styles would give it one.'
      });
    else if (seo || site) refused.push({ setting: 'scheme', reason: `${over} to preview the page in other colors.` });
    else if (req.scheme !== getState().previewScheme) {
      setState({ previewScheme: req.scheme });
      changed.push('scheme');
    }
  }
  // Component Studio's bar: checked whole before anything changes.
  if (req.studio !== undefined) {
    const r =
      workspace !== null
        ? {
            reason:
              seo || site
                ? `${over} to change Component Studio's preview.`
                : "The Posts workspace is in front of the canvas, so Component Studio's preview cannot change now."
          }
        : studioPatch(getState(), req.studio);
    if ('reason' in r) refused.push({ setting: 'studio', reason: r.reason });
    else {
      const before = JSON.stringify(studioNow(getState()));
      // Showing another option of the axis whose look is being styled: the Style section goes back to the base design,
      // as the bar does, so a style is never set on a look that is not on screen.
      // Only an axis the request names: the others keep the options they show.
      const look = getState().variantStyle;
      const asked = req.studio.variants?.findLast((v) => v.axis === look?.axis);
      if (look && asked && openStudio(getState())?.def.id === look.definitionId && asked.option !== look.variant)
        setState({ variantStyle: null });
      setStudioView(r.patch);
      if (JSON.stringify(studioNow(getState())) !== before) changed.push('studio');
    }
  }
  if (req.mode !== undefined) {
    if (seo || site) refused.push({ setting: 'mode', reason: `${over} to edit or preview the page.` });
    // The writer saves the post before its preview opens, and may stay open: what the controls would show is not known yet.
    // A Preview already chosen there may still be waiting for that save, and is not known to open either.
    else if (covered && (req.mode === 'preview' || req.mode !== getState().mode))
      refused.push({ setting: 'mode', reason: 'The post writer is open. Its Preview in site saves the post and shows it in the site.' });
    else if (req.mode !== getState().mode) {
      setMode(req.mode);
      changed.push('mode');
    }
  }
  const now = getState();
  // The palette the canvas shows: a single-palette site shows its one palette, whatever was chosen while it had two.
  const studio = studioNow(now);
  const shown =
    req.pageId !== undefined && now.pageId && Object.hasOwn(s.snapshot.state.pages, now.pageId)
      ? s.snapshot.state.pages[now.pageId]
      : undefined;
  const page = shown ? { page: { id: shown.id, title: shown.title, route: shown.route } } : {};
  return {
    now: {
      width: now.viewport,
      preset: presetForWidth(now.viewport),
      scheme: dark ? now.previewScheme : 'system',
      mode: now.mode,
      darkPalette: dark,
      ...page,
      ...(studio ? { studio } : {})
    },
    changed,
    refused
  };
}

/** Answer the main process's request (see App's preview-control:request), whatever happens. */
export function runPreviewControl(req: PreviewControlRequest) {
  let result: PreviewControlResult;
  try {
    const { requestId: _id, deadline, workspaceKey, ...settings } = req;
    // Arrived after the main process stopped waiting (the editor was still loading): the request was answered already.
    // Nor is another project's preview changed for it: one opened while the editor loaded is not the run's.
    const shown = getState().snapshot?.workspaceKey;
    result =
      Date.now() > deadline
        ? { error: 'The editor answered too late.' }
        : shown !== undefined && shown !== workspaceKey
          ? { error: 'Another project is open now, so the preview was not changed.' }
          : applyPreviewControl(settings);
  } catch (e) {
    result = { error: e instanceof Error ? e.message : String(e) };
  }
  api.previewControlResult(req.requestId, result);
}
