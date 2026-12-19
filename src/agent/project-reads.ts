/**
 * Reading the project: read_project, read_page and inspect_element.
 */
import type { z } from 'zod';
import { isDraftPage } from '@engine/published-state';
import { siteTheme } from '@catalogue/index';
import { THEME_SECTIONS } from './budget';
import { isShopifyConnection } from '@shared/shopify/connection';
import { FILTER_KINDS, MAX_FILTER_LAYERS } from '@shared/filters';
import { MAX_BACKGROUND_LAYERS } from '@shared/background-image';
import { MAX_TRANSFORM_LAYERS } from '@shared/transforms';
import { MAX_TEXT_SHADOWS } from '@shared/text-shadows';
import { MAX_POLYGON_POINTS, MIN_POLYGON_POINTS } from '@shared/clip-path';
import { MAX_AREA_TRACKS } from '@shared/grid-areas';
import type { NodeTree, PageDoc, ProjectState } from '@shared/types';
import { pagesShowing, partsShown } from '@shared/page-shell';
import type { EditOperation } from '@shared/ops';
import { withoutStartStyles } from '@shared/start-styles';
import { BLUR_LIMITS, OUTLINE_LIMITS, MAX_GRID_TRACKS, STYLE_PROPS, TRANSLATE_LIMITS, type StylePropDef } from '@shared/styles';
import { ICONS } from '@shared/icons';
import { colorSchemeMode } from '@shared/color-scheme';
import { sitePresets } from '@shared/element-presets';
import { isLanguageCode } from '@shared/languages';
import type { VisitorTextKey } from '@shared/visitor-text';
import {
  placementProps,
  inheritedProps,
  catalogueIndex,
  compactNode,
  componentDetail,
  missingNodeMessage,
  pageDetail,
  pageIdFor,
  pageIndex,
  projectSummary,
  readField,
  redirectsRead,
  tokensSummary,
  visitorTextRead,
  entranceSummary
} from './context';
import { getTree, findParent, displayName } from '@engine/tree';
import { lockableOwner, lockedAt } from '@engine/locks';
import { hasCode } from '@shared/site-code';
import { readTasks } from './task-tools';
import { MAX_RESULT_CHARS, toolError, type ResultOutcome, type ToolOutcome } from './result';
import { themeUpdateNote } from './theme-update';
import { TASK_READ_LIMIT, type TOOL_ARGS } from './tool-args';
import type { ToolHost } from './tool-host';
import { pageSharing } from '@shared/sharing';
import { pageEvidence, imageAssignments } from './page-evidence';

/** The locked node a read node sits inside (#2404), named, when it is not the node itself (which says locked: true). */
function insideLock(state: ProjectState, tree: NodeTree | undefined, nodeId: string): { insideLocked?: { nodeId: string; name: string } } {
  const lock = tree ? lockedAt(tree, nodeId) : undefined;
  return lock && lock.id !== nodeId ? { insideLocked: { nodeId: lock.id, name: displayName(state, lock) } } : {};
}

/**
 * The most of each piece of the site's own code a run reads whole, and so may replace, measured as the result writes it
 * (JSON, where a line break or quote takes two characters): both pieces then fit in one result (MAX_RESULT_CHARS).
 */
export const SITE_CODE_READ_MAX = 10000;
/** Whether a piece of the site's code is short enough for a run to read whole. */
const readsWhole = (code: string) => JSON.stringify(code).length <= SITE_CODE_READ_MAX;
const SITE_CODE_FIELDS = [
  ['headCode', 'head code'],
  ['globalCss', 'custom CSS']
] as const;

/**
 * The site's own code as read_project's siteCode section gives it: each piece whole, as stored (site.update replaces
 * it whole, so an edit starts from this), or, past what a run may replace, its length and start alone.
 */
function siteCodeRead(state: ProjectState): Record<string, unknown> {
  return Object.fromEntries(
    SITE_CODE_FIELDS.map(([key]) => {
      const v = hasCode(state.site[key]) ? state.site[key] : '';
      return [
        key,
        readsWhole(v)
          ? v
          : {
              characters: v.length,
              start: v.slice(0, 2000),
              note: 'Too long to replace here: the author changes it in Site settings > Custom code.'
            }
      ];
    })
  );
}

/** Why a batch may not replace the site's code: code too long for a run to have read whole. Null when it may. */
export function siteCodeUnread(state: ProjectState, ops: EditOperation[]): string | null {
  for (const op of ops) {
    if (op.type !== 'site.update') continue;
    for (const [key, what] of SITE_CODE_FIELDS) {
      const saved = state.site[key];
      if (op[key] !== undefined && hasCode(saved) && !readsWhole(saved))
        return `The site's ${what} is ${saved.length} characters, more than a run reads whole, so it is not replaced here. Ask the author to change it in Site settings > Custom code.`;
    }
  }
  return null;
}

/** What a transform, transition or grid property takes, for the read_project list: its range, unit or grammar. */
function valueHint(p: StylePropDef): string {
  if (p.id === 'aspectRatio')
    return ' or any two numbers above zero as "W/H", such as "21/9" or "2.39/1" (an image or a box, width over height)';
  if (p.id === 'objectFit')
    return ' (an image: cover crops to its box, contain shows all of it, fill stretches it, none keeps its own size, scale-down is the smaller of none and contain)';
  if (p.id === 'gridTemplate')
    return ` or up to ${MAX_GRID_TRACKS} column sizes (repeats counted in full): fr shares, lengths, auto, minmax(min, max) with a min that is not fr, and repeat(count, sizes), such as "16rem 1fr 14rem" or "2fr repeat(2, 1fr)"; "repeat(auto-fit, minmax(18rem, 1fr))" (or auto-fill) for as many columns as fit, each at least that plain length (or the whole grid when narrower); "site" follows the site's grid.columns (at most 8 on tablets, 4 on phones) and grid.gutter, holding spans inside. Set for all sizes it applies from tablet up; set it at scope phone to use it on phones`;
  if (p.id === 'gridAutoFlow')
    return ' (on a grid: "dense" packs gaps tightly, letting a later item show above an earlier one in a hole it left; keyboard and screen reader order stay as written)';
  if (p.id === 'gridAutoRows')
    return ` or up to ${MAX_GRID_TRACKS} row sizes used in turn: lengths, auto, min-content, max-content, fr shares or minmax(min, max) with a min that is not fr, such as "minmax(12rem, auto)" (on a grid: the height of each row it makes past gridTemplateRows; a fixed length lets taller content spill out)`;
  if (p.id === 'gridTemplateRows')
    return ` (on a grid: its first rows' heights in order, up to ${MAX_GRID_TRACKS} of fr shares, lengths, auto, minmax(min, max) and repeat(count, sizes), such as "auto 1fr auto"; rows past them take gridAutoRows)`;
  if (p.id === 'gridAutoColumns')
    return ` (on a grid: up to ${MAX_GRID_TRACKS} sizes used in turn for the columns it makes past gridTemplate, for items placed beyond them, such as "minmax(12rem, 1fr)")`;
  if (p.id === 'columnStart')
    return ' (a grid child: the column line it starts on, or "auto"; a line set for all sizes applies from tablet up, set it at scope phone to place it there; Full width always starts on line 1)';
  if (p.id === 'columnSpan' || p.id === 'rowSpan')
    return ' (a grid child; above 1 for all sizes it applies from tablet up, set it at scope phone to span there)';
  if (p.id === 'columnCount')
    return ' (text columns: flows one box\'s content down several columns, apart from a grid\'s "columns"; the box needs layout "block". It applies to every size as set, so give scope phone "1")';
  if (p.id === 'columnWidth')
    return ' or a length such as "18rem", never a percentage (text columns: the narrowest each should get, as many as fit; columnCount then caps them; columnGap is the space between)';
  if (p.id === 'multicolSpan')
    return ' (a heading or block inside a box with text columns: "all" runs it across every column; not the grid\'s columnSpan)';
  if (p.id === 'columnRuleWidth')
    return ` (0 or one length in px, rem or em up to ${OUTLINE_LIMITS.px}px; a rule draws once columnRuleStyle is set)`;
  if (p.id === 'gridTemplateAreas')
    return ` (on a grid: named regions as quoted rows of cells, such as '"hero hero" "side main"': every row as many cells, "." for an empty cell, each name one rectangle, at most ${MAX_AREA_TRACKS} columns and rows; "none" turns off areas set elsewhere. Set for all sizes it applies from tablet up; set it at scope phone to use it on phones)`;
  if (p.id === 'gridArea')
    return " (a grid child: the name of one of its grid's named areas, which places it there whatever its order in the page; columnStart, columnSpan and rowSpan set alongside it still move its edges. Set for all sizes it applies from tablet up; set it at scope phone to place it there)";
  if (p.kind === 'fontFeatures') return ` (tags in double quotes, 1 on or 0 off: '"tnum" 1, "liga" 0'; "normal" clears)`;
  if (p.kind === 'fontVariations')
    return ` (axis tags in double quotes with numbers, weight is fontWeight's: '"opsz" 32'; "normal" clears)`;
  if (p.id === 'backdropBlur')
    return ` or one length in px, rem or em up to ${BLUR_LIMITS.px}px or ${BLUR_LIMITS.rem}rem, 0 for none: blurs what shows through a background at less than full strength, for frosted glass`;
  if (p.kind === 'filter')
    return `: {"layers": up to ${MAX_FILTER_LAYERS}, applied in order}, each {"kind": ${FILTER_KINDS.join(', ')}, "amount"}: blur a length, hue-rotate degrees, the rest a number where 1 is 100%; drop-shadow takes "x", "y", "blur" and "color" (a color or a site color's var(--so-color-...)) instead; "hidden": true keeps a layer unapplied, and {"layers": []} turns off a filter set elsewhere`;
  if (p.kind === 'easing')
    return ' or a curve "cubic-bezier(x1, y1, x2, y2)", x1 and x2 from 0 to 1, or a spring "spring(damping, frequency)"';
  if (p.kind === 'textShadow')
    return `: {"shadows": up to ${MAX_TEXT_SHADOWS}, the first on top}, each {"x", "y", "blur", "color" (a color or a site color's var(--so-color-...))}; "hidden": true keeps one unapplied, and {"shadows": []} turns off shadows set elsewhere`;
  if (p.id === 'textDecorationThickness') return ' (auto, from-font, a length in px, rem or em, or a percentage)';
  if (p.id === 'truncate')
    return ' (ellipsis keeps one line and ends it with "…" where it runs out of width, so give it a limit such as maxWidth where nothing else does; none stops cutting off at a size, never a state)';
  if (p.kind === 'clipPath')
    return ` (an image or a container, never a state: a mask shape, every size and position a percentage of its own box: "circle(closest-side at 50% 50%)", "circle(40% at 50% 50%)", "ellipse(50% 35% at 50% 50%)", "inset(5% 5% 5% 5% round 10%)" (an arch is "inset(0% round 50% 50% 0% 0%)"), or "polygon(0% 0%, 100% 0%, 100% 85%, 0% 100%)" with ${MIN_POLYGON_POINTS} to ${MAX_POLYGON_POINTS} points; "none" turns off a shape set elsewhere)`;
  if (p.id === 'outlineWidth' || p.id === 'outlineOffset')
    return ` (0 or one length in px, rem or em up to ${OUTLINE_LIMITS.px}px${p.id === 'outlineOffset' ? ' either way, negative draws inside' : ''})`;
  if (p.kind === 'color')
    return ' (a color token at part strength is {"token": "color.surface", "alpha": 0.7} for 70%, a see-through surface)';
  if (p.kind === 'media')
    return `: {"layers": up to ${MAX_BACKGROUND_LAYERS}, the top one first}, each {"type": "image", "assetId": a library image's ID, "size": "cover" (default), "contain" or "tile" (its own size, for a pattern or grain), "tileSize": one tile's width in whole CSS pixels (tile only), "position": "X% Y%" focus (default center), "repeat": "repeat", "repeat-x", "repeat-y" or "no-repeat" (a tile repeats, any other doesn't by default), "attachment": "fixed" to stay put as the page scrolls}, {"type": "gradient", "gradient": one linear-gradient() or radial-gradient()} or {"type": "color", "color": a color}; any layer may take "origin" and "clip" (border-box, padding-box or content-box); put a color or gradient layer over a picture whenever text sits on top, so the text stays readable; {"layers": []} turns off layers set elsewhere`;
  if (p.group !== 'motion') return '';
  if (p.id === 'parallax')
    return ' (an image cropped to a frame, or a box whose backgroundImage fills it: the picture drifts gently inside its frame as the page scrolls, in CSS alone; "subtle" suits most, "standard" a hero or banner; "none" turns a design\'s off; resting styles only, never a state)';
  if (p.kind === 'transform')
    return `: {"transforms": up to ${MAX_TRANSFORM_LAYERS}, applied in order, "perspective": optional distance such as "800px", written first}, each {"kind": move, scale, rotate or skew, "x", "y", "z" (not skew)} as CSS text: move lengths ("12px", "10%"), scale factors ("1.1", z "1" when flat), rotate and skew angles ("30deg"); a calc() or var() also; "hidden": true keeps a layer unapplied, and {"transforms": []} turns off one set elsewhere. Hover, focus and group states may set it`;
  if (p.kind === 'origin') return ' ("X% Y%" across and down its own box, each 0 to 100; "50% 50%" is the middle)';
  if (p.id === 'perspective') return ' (on a box: a length such as "800px" for its children turned in 3D; 0 or "none" for none)';
  if (p.id === 'translateX' || p.id === 'translateY')
    return ` (0 or one length such as "-4px": at most ${TRANSLATE_LIMITS.px}px, ${TRANSLATE_LIMITS.rem}rem or em, or ${TRANSLATE_LIMITS['%']}% either way)`;
  if (p.kind === 'transition') return ' {"transitions":[{"property","duration","delay","easing"}]}, timed by itself';
  if (p.kind === 'number') return ` (${p.integer ? 'whole number ' : ''}${p.min} to ${p.max}${p.unit ? ` ${p.unit}` : ''})`;
  return '';
}

/** What read_project's icons say beside the names: the project's own SVGs are icons too (#2112). */
const ICONS_NOTE =
  'An icon can also be an SVG from Assets: search_assets lists each one that can be an icon with its iconValue ("asset:<assetId>"), to set exactly as given.';

// A theme can fill the whole result before the page summary and style reference even start.
// Keep complete entries in order. A partial JSON string would hide all components near the end.
function readCatalogue(state: ProjectState, revision: number) {
  const catalogue = catalogueIndex(state);
  const fits = (content: Record<string, unknown>) => JSON.stringify({ ok: true, revision, ...content }).length <= MAX_RESULT_CHARS;
  if (fits({ catalogue })) return { revision, catalogue };
  const contracts = {
    catalogue: catalogue.map(({ parts: _parts, ...entry }) => entry),
    catalogueNote: 'Use read_component with the componentId for style parts.'
  };
  if (fits(contracts)) return { revision, ...contracts };
  return {
    revision,
    catalogue: catalogue.map(({ props: _props, parts: _parts, variants: _variants, ...entry }) => entry),
    catalogueNote: 'Use read_component for properties, style parts and variants. Supply componentIds alone for up to 8 contracts.'
  };
}

/** Ask needs every schema here. The local editor can open individual designs with read_component,
 * so show it more names at a time and leave room for the reference it chooses. */
function deviceCatalogue(state: ProjectState, offset = 0, indexOnly = false) {
  const entries = catalogueIndex(state);
  const catalogue = [];
  let room = indexOnly ? 6000 : 4000;
  for (const full of entries.slice(offset)) {
    const { props: _props, variants: _variants, parts: _parts, ...brief } = full;
    const entry = indexOnly ? brief : full;
    room -= JSON.stringify(entry).length + 1;
    if (room < 0 && catalogue.length) break;
    catalogue.push(entry);
  }
  const next = offset + catalogue.length;
  return {
    total: entries.length,
    offset,
    catalogue,
    catalogueNote: indexOnly
      ? 'Use read_component for the properties, variants and parts of a theme design. For more designs use offset with nextOffset.'
      : 'These are available theme designs. For the actual site and navigation use read_project with no sections. For more designs use offset with nextOffset.',
    ...(next < entries.length ? { nextOffset: next } : {})
  };
}

/** Offer the same choices as the theme pickers, without their full trees, previews or styles. */
function themeChoices(state: ProjectState, section: (typeof THEME_SECTIONS)[number], offset = 0) {
  const cards = siteTheme(state)[section] ?? [];
  const items: Array<{ id: string; name: string; description: string; category?: string }> = [];
  let room = 6000;
  for (const card of cards.slice(offset, offset + 30)) {
    const { id, name, description } = card;
    const item = { id, name, description, ...('category' in card ? { category: card.category } : {}) };
    room -= JSON.stringify(item).length + 1;
    if (room < 0 && items.length) break;
    items.push(item);
  }
  const next = offset + items.length;
  return { total: cards.length, offset, items, ...(next < cards.length ? { nextOffset: next } : {}) };
}

const presetList = (state: ProjectState) =>
  Object.entries(sitePresets(state.tokens)).map(([presetId, p]) => ({ presetId, name: p.name, styles: p.styles }));

/** Keep whole token records, including the two values of a color. A large project can have
 * hundreds of custom tokens and presets. Offset counts tokens first and presets after them. */
function readTokens(state: ProjectState, offset = 0) {
  const tokens = tokensSummary(state);
  const presets = presetList(state);
  const total = tokens.length + presets.length;
  let end = Math.min(offset, total),
    room = MAX_RESULT_CHARS - 512;
  while (end < total) {
    const entry = end < tokens.length ? tokens[end] : presets[end - tokens.length];
    room -= JSON.stringify(entry).length + 1;
    if (room < 0 && end > offset) break;
    end++;
  }
  const shown = presets.slice(Math.max(0, offset - tokens.length), Math.max(0, end - tokens.length));
  return {
    offset,
    tokens: tokens.slice(offset, end),
    colorSchemeMode: colorSchemeMode(state.tokens),
    ...(shown.length ? { stylePresets: shown } : {}),
    ...(end < total ? { nextOffset: end } : {})
  };
}

/** read_project: the project in brief, with the sections asked for, or one long section read on its own. */
export function readProject(
  a: z.infer<(typeof TOOL_ARGS)['read_project']>,
  state: ProjectState,
  host: ToolHost,
  parsed: unknown
): ToolOutcome | ResultOutcome {
  // Each argument goes with the section it reads, never silently ignored.
  if (a.sections?.includes('pageIndex')) {
    if (a.sections.length !== 1 || a.language !== undefined || a.keys !== undefined)
      return toolError('INVALID_ARGUMENT', 'Read pageIndex on its own with just pageQuery or offset.');
    return { ok: true, content: { revision: host.revision(), pageIndex: pageIndex(state, a.offset, a.pageQuery) } };
  }
  if (a.pageQuery !== undefined) return toolError('INVALID_ARGUMENT', 'To find pages send pageQuery with sections ["pageIndex"].');
  const device = host.pageEvidence || host.deviceSections;
  if (device && a.sections?.includes('catalogue')) {
    if (a.sections.length !== 1 || a.language !== undefined || a.keys !== undefined)
      return toolError('INVALID_ARGUMENT', 'Read the theme catalog on its own with only an optional offset.');
    return { ok: true, content: { revision: host.revision(), ...deviceCatalogue(state, a.offset, !host.pageEvidence) } };
  }
  if (a.sections?.length === 1 && a.sections[0] === 'tokens') {
    if (a.language !== undefined || a.keys !== undefined) return toolError('INVALID_ARGUMENT', 'Read tokens with only an optional offset.');
    return { ok: true, content: { revision: host.revision(), ...readTokens(state, a.offset) } };
  }
  const choices = THEME_SECTIONS.find((key) => a.sections?.includes(key));
  if (choices) {
    if (a.sections?.length !== 1 || a.language !== undefined || a.keys !== undefined)
      return toolError('INVALID_ARGUMENT', `Read ${choices} on its own with only an optional offset.`);
    return { ok: true, content: { revision: host.revision(), [choices]: themeChoices(state, choices, a.offset) } };
  }
  if (a.offset !== undefined && !a.sections?.includes('redirects') && !a.sections?.includes('tasks'))
    return toolError(
      'INVALID_ARGUMENT',
      'offset continues a single section with nextOffset. Read tokens, redirects, tasks, pageIndex, pageLayouts, patterns or styleVariations on its own.'
    );
  if ((a.language !== undefined || a.keys !== undefined) && a.sections?.includes('redirects'))
    return toolError(
      'INVALID_ARGUMENT',
      'language and keys read visitorText: send them with sections ["visitorText"], not with redirects.'
    );
  // The icon names are read alone too: beside a large project's summary, or the catalogue, a cut result would lose them.
  if (a.sections?.includes('icons')) {
    if (a.sections.length > 1)
      return toolError('INVALID_ARGUMENT', 'Read icons on its own: sections ["icons"]. Read the other sections in another call.');
    return { ok: true, content: { revision: host.revision(), icons: Object.keys(ICONS), note: ICONS_NOTE } };
  }
  // The site's own code is read alone, so no summary beside it can push it past what one result holds.
  if (a.sections?.includes('siteCode')) {
    if (a.sections.length > 1)
      return toolError('INVALID_ARGUMENT', 'Read siteCode on its own: sections ["siteCode"]. Read the other sections in another call.');
    return { ok: true, content: { revision: host.revision(), siteCode: siteCodeRead(state) } };
  }
  // The to-do list is read alone, a page at a time: the author's own, never a guest's to read (#1928).
  if (a.sections?.includes('tasks')) {
    if (a.sections.length > 1)
      return toolError('INVALID_ARGUMENT', 'Read tasks on its own: sections ["tasks"]. Read the other sections in another call.');
    if (host.tasksReadable && !host.tasksReadable())
      return toolError('SCOPE_MISMATCH', "The project's to-do list is the author's own: this request cannot read it.", {
        recoverable: false
      });
    // A small window's read of fewer at a time (tasksReadTool): kept off the general signature every model reads.
    const limit = TASK_READ_LIMIT.safeParse((parsed as { limit?: unknown } | null)?.limit);
    return {
      ok: true,
      content: { revision: host.revision(), tasks: readTasks(state, a.offset ?? 0, limit.success ? limit.data : undefined) }
    };
  }
  // The visitor wording is read alone as well: it is long, and each language is its own read.
  if (a.sections?.includes('visitorText')) {
    if (a.sections.length > 1)
      return toolError(
        'INVALID_ARGUMENT',
        'Read visitorText on its own: sections ["visitorText"]. Read the other sections in another call.'
      );
    if (a.language !== undefined && !isLanguageCode(a.language))
      return toolError('INVALID_ARGUMENT', 'language must be a code such as "fr" or "pt-BR".');
    return {
      ok: true,
      content: { revision: host.revision(), visitorText: visitorTextRead(state, a.language, a.keys as VisitorTextKey[] | undefined) }
    };
  }
  // The old addresses the site keeps are read alone too, a part at a time: an imported site can keep thousands.
  if (a.sections?.includes('redirects')) {
    if (a.sections.length > 1)
      return toolError('INVALID_ARGUMENT', 'Read redirects on its own: sections ["redirects"]. Read the other sections in another call.');
    return { ok: true, content: { revision: host.revision(), redirects: redirectsRead(state, a.offset ?? 0) } };
  }
  if (a.sections?.length === 1 && a.sections[0] === 'catalogue') return { ok: true, content: readCatalogue(state, host.revision()) };
  const installed = () =>
    Object.values(state.components).map((d) => ({
      definitionId: d.id,
      componentId: d.componentId,
      name: d.name,
      owner: d.owner,
      kind: d.kind
    }));
  // The full style reference can be longer than all installed components combined.
  if (device && a.sections?.length === 1 && a.sections[0] === 'components')
    return {
      ok: true,
      content: {
        revision: host.revision(),
        installedComponents: installed(),
        note: 'For navigation and the style reference use read_project without sections.'
      }
    };
  const out: Record<string, unknown> = projectSummary(state, host.revision());
  // Only the configured mode, never a store identifier or a claim that checkout was tested.
  if (host.shopify) {
    const store = state.site.shopify;
    if (!store) out.shopifyConfiguration = 'none';
    else if (isShopifyConnection(store)) out.shopifyConfiguration = store.mode === 'mock' ? 'demo' : 'live';
  }
  if (a.sections?.includes('tokens')) {
    out.tokens = tokensSummary(state);
    // Which palettes visitors get: "single", or a dark palette beside the light one ("system", "toggle").
    out.colorSchemeMode = colorSchemeMode(state.tokens);
    // The style presets an element can link with node.setStylePresets (#5388).
    const presets = presetList(state);
    if (presets.length) out.stylePresets = presets;
  }
  if (a.sections?.includes('catalogue')) out.catalogue = catalogueIndex(state);
  if (a.sections?.includes('components')) out.installedComponents = installed();
  out.styleProperties = STYLE_PROPS.map(
    (p) =>
      `${p.id}${p.tokenGroup ? ` (token: ${p.tokenGroup}${p.containerTokens ? `, of container only ${p.containerTokens.join(' or ')}` : ''})` : ''}${p.options && p.kind !== 'transition' ? ` [${p.options.map((o) => o.value).join('|')}]` : ''}${p.kind === 'focus' ? ' or "X% Y%": the focal point across and down a cropped image, each 0 to 100 with at most one decimal, such as "50% 20%"' : ''}${valueHint(p)}`
  );
  if (host.deviceSections?.sharedLinks) {
    const hint = {
      ...out,
      sharedRead: 'For a shared header or footer link use read_page with a pageId showing it and the shared nodeId. Then use edit_section.'
    };
    if (fitsPageRead(hint)) return { ok: true, content: hint };
  }
  return { ok: true, content: out };
}

/** Keep the resolved page adjacent to the link without introducing extra editable props. */
function withPageLinks(state: ProjectState, tree: NodeTree, id: string, detail: Record<string, unknown>) {
  const node = tree.nodes[id];
  if (node?.kind !== 'instance') return detail;
  const def = state.components[node.definitionId];
  if (!def) return detail;
  const pageLinks = [];
  for (const [field, value] of Object.entries(node.props)) {
    if (
      !Object.hasOwn(def.properties, field) ||
      def.properties[field].type !== 'link' ||
      !value ||
      typeof value !== 'object' ||
      !('type' in value) ||
      value.type !== 'page' ||
      !('target' in value) ||
      typeof value.target !== 'string'
    )
      continue;
    if (!Object.hasOwn(state.pages, value.target)) continue;
    const target = state.pages[value.target];
    pageLinks.push({
      field,
      target: target.id,
      route: target.route,
      title: target.title,
      ...(isDraftPage(state, target) ? { draft: true } : {})
    });
  }
  return pageLinks.length ? { ...detail, pageLinks } : detail;
}

/** A short 1-based index helps distinguish list entries without introducing
 * fictitious writable props. Count only the rows actually sent on this read. */
function withItemOrder(
  state: ProjectState,
  tree: NodeTree,
  id: string,
  detail: Record<string, unknown>,
  options: { expand?: boolean; names?: boolean } = {}
) {
  const node = tree.nodes[id];
  if (node?.kind !== 'instance') return detail;
  const def = state.components[node.definitionId];
  if (!def || !detail.props) return detail;
  const props = options.expand ? placementProps(def, node, state.pages, 'section') : (detail.props as Record<string, unknown>);
  const names: Array<[string, string[]]> = [];
  const partial: Array<[string, { shown: number; total: number }]> = [];
  for (const [key, schema] of Object.entries(def.properties)) {
    if (schema.type !== 'list' || schema.feed || Object.hasOwn(node.listSources ?? {}, key)) continue;
    const rows = props[key];
    const original = Object.hasOwn(node.props, key) ? node.props[key] : schema.default;
    if (!Array.isArray(rows) || !Array.isArray(original)) continue;
    if (rows.length < original.length) partial.push([key, { shown: rows.length, total: original.length }]);
    const field = schema.titleField;
    if (options.names === false || !field || rows.length < 2 || rows.length > 40) continue;
    const titles = rows.map((row: unknown) =>
      row && typeof row === 'object' && Object.hasOwn(row, field) ? (row as Record<string, unknown>)[field] : undefined
    );
    if (titles.every((v): v is string => typeof v === 'string' && !!v.trim()))
      names.push([key, titles.map((title, i) => `${i + 1}. ${title.length > 64 ? title.slice(0, 63) + '…' : title}`)]);
  }
  return {
    ...detail,
    props,
    ...(names.length ? { itemOrder: Object.fromEntries(names) } : {}),
    ...(partial.length ? { incompleteLists: Object.fromEntries(partial) } : {})
  };
}

const fitsPageRead = (content: object) => JSON.stringify(content).length + 32 < MAX_RESULT_CHARS;

/** A local Ask session has no general project tree. Give it the actual shared
 * placements on this page, respecting languages and hidden headers/footers. */
function sharedRoots(state: ProjectState, page: PageDoc) {
  return partsShown(page).flatMap((part) =>
    state.site.shell[part].rootIds
      .filter((nodeId) => pagesShowing(state, part, nodeId).some((p) => p.id === page.id))
      .map((nodeId) => ({ part, nodeId }))
  );
}

/** read_page: a page whole, or one of its nodes. */
export async function readPage(
  a: z.infer<(typeof TOOL_ARGS)['read_page']>,
  state: ProjectState,
  host: ToolHost
): Promise<ToolOutcome | ResultOutcome> {
  const resolved = pageIdFor(state, a.pageId);
  if (resolved) a.pageId = resolved;
  const detail = resolved ? pageDetail(state, resolved) : null;
  if (!detail) return toolError('INVALID_ARGUMENT', `No page "${a.pageId}". Pages: ${state.site.pageOrder.join(', ')}`);
  if (a.nodeId) {
    const page = state.pages[a.pageId];
    if (!Object.hasOwn(page.nodes, a.nodeId)) {
      const shared = host.pageEvidence || host.deviceSections?.sharedLinks ? sharedRoots(state, page) : [];
      const match = shared.filter((s) => s.nodeId === a.nodeId);
      if (match.length === 1) {
        const owner = { kind: 'shell' as const, id: match[0].part };
        const tree = state.site.shell[owner.id];
        const node = compactNode(state, tree, a.nodeId, 0, owner);
        const content = {
          revision: host.revision(),
          owner,
          node,
          ...insideLock(state, tree, a.nodeId),
          ...(host.deviceSections?.sharedLinks
            ? {
                pageId: page.id,
                note: 'Shared across pages. Only existing page links can change. Set the link field to a page route, with item starting at 1 for links.link.'
              }
            : {})
        };
        const linked = { ...content, node: withPageLinks(state, tree, a.nodeId, node) };
        if (host.deviceSections?.sharedLinks) {
          const ordered = { ...linked, node: withItemOrder(state, tree, a.nodeId, linked.node) };
          if (fitsPageRead(ordered)) return { ok: true, content: ordered };
        }
        return { ok: true, content: fitsPageRead(linked) ? linked : content };
      }
      const hint = shared.length
        ? ' Shared sections on this page: ' +
          shared
            .slice(0, 8)
            .map((s) => s.part + ' nodeId ' + s.nodeId)
            .join(', ') +
          '.'
        : '';
      return toolError('INVALID_ARGUMENT', missingNodeMessage(page, { kind: 'page', id: page.id }, a.nodeId) + hint);
    }
    const content = {
      revision: host.revision(),
      owner: detail.owner,
      node: compactNode(state, page, a.nodeId, 0, { kind: 'page', id: page.id }),
      ...insideLock(state, page, a.nodeId)
    };
    if (host.deviceSections || host.pageEvidence) {
      const node = host.deviceSections ? withPageLinks(state, page, a.nodeId, content.node) : content.node;
      const placement = page.nodes[a.nodeId];
      const peers =
        host.deviceSections && placement?.kind === 'instance'
          ? page.rootIds.filter((id) => {
              const other = page.nodes[id];
              return other?.kind === 'instance' && other.definitionId === placement.definitionId;
            })
          : [];
      const position = peers.indexOf(a.nodeId) + 1;
      const sameComponent =
        position && peers.length > 1
          ? { position, count: peers.length, note: 'Count from 1. Use read_page with pageId alone to compare these sections.' }
          : undefined;
      for (const options of [{ expand: true }, { expand: true, names: false }, { names: false }]) {
        const expanded = { ...content, node: withItemOrder(state, page, a.nodeId, node, options) };
        if (sameComponent && fitsPageRead({ ...expanded, sameComponent })) return { ok: true, content: { ...expanded, sameComponent } };
        if (fitsPageRead(expanded)) return { ok: true, content: expanded };
      }
      if (fitsPageRead({ ...content, node })) return { ok: true, content: { ...content, node } };
    }
    return { ok: true, content };
  }
  const revision = host.revision();
  const page = state.pages[detail.id];
  const ordered = (data: { sections: Record<string, unknown>[] }) => {
    const result = { ...data, sections: data.sections.map((s, i) => withItemOrder(state, page, page.rootIds[i], s)) };
    return { ok: true as const, content: fitsPageRead(result) ? result : data };
  };
  // Keep the body, measurements and positions ahead of the optional shared IDs.
  const withShared = (data: ReturnType<typeof ordered>) => {
    const sharedSections = sharedRoots(state, page);
    if (!sharedSections.length || sharedSections.length > 8) return data;
    const content = {
      ...data.content,
      sharedSections,
      sharedRead: 'For shared settings call read_page with this pageId and the shared nodeId.'
    };
    return fitsPageRead(content) ? { ok: true as const, content } : data;
  };
  if (host.pageEvidence) {
    const preview = await pageEvidence(state, page, host, revision);
    if (host.revision() !== revision) return toolError('STALE_REVISION', 'The page changed during the preview. Read it again.');
    const sections = detail.sections.map((section, i) => {
      const id = page.rootIds[i];
      const assignments = imageAssignments(state, page, id);
      return {
        ...section,
        ...(assignments ? { imageFiles: assignments } : {}),
        desktopHTML: Object.hasOwn(preview.sections, id) ? preview.sections[id] : 'not measured'
      };
    });
    const content = { revision, ...detail, sections, ...(preview.siteNameLink ? { headerSiteNameLink: preview.siteNameLink } : {}) };
    // SEO overrides alone cannot tell an author what the generator will publish.
    const { title, description, descriptionSource } = pageSharing(state, page);
    const sharing = { ...content, publishedMetadata: { title, description, descriptionSource } };
    // The small model can keep opening Inspector fields for individual rows
    // even when the page already answered the question. Distinguish the
    // measured page from the stored copy, without displacing either.
    const guided = {
      ...sharing,
      note: 'Answer from this page if you can. desktopHTML counts rendered elements. Alt text alone does not show an image. headerSiteNameLink is the site brand. Use locate_field only for missing values or requested directions.'
    };
    // A page title, first heading and label on the final section are distinct.
    // Mark the ends of a complete body only. Never displace preview or shared data.
    const withPositions = (data: ReturnType<typeof ordered>) => {
      const result = withShared(data);
      const body = result.content.sections;
      if (body.length < 2 || body.length !== page.rootIds.length || body.some((section, i) => section.id !== page.rootIds[i]))
        return result;
      const sections = body.map((section, i) =>
        i === 0 ? { ...section, position: 'first' } : i === body.length - 1 ? { ...section, position: 'last' } : section
      );
      const content = { ...result.content, sections };
      return fitsPageRead(content) ? { ok: true as const, content } : result;
    };
    if (fitsPageRead(guided)) {
      const data = ordered(guided);
      if (!preview.headingTags.size) return withPositions(data);
      // Never trade a position or existing preview evidence for optional tag labels.
      const tagged = {
        ...data.content,
        sections: data.content.sections.map((section, i) => {
          const headingTags = preview.headingTags.get(page.rootIds[i]);
          return headingTags ? { ...section, headingTags } : section;
        })
      };
      return withPositions(fitsPageRead(tagged) ? { ok: true as const, content: tagged } : data);
    }
    if (fitsPageRead(sharing)) return withShared(ordered(sharing));
    // Optional labels must never displace measured preview evidence.
    if (fitsPageRead(content)) return withShared(ordered(content));
  }
  if (host.deviceSections) {
    const sections = detail.sections.map((s, i) => withPageLinks(state, page, page.rootIds[i], s));
    const content = { revision, ...detail, sections };
    if (fitsPageRead(content)) {
      const data = ordered(content);
      if (host.deviceSections.sharedLinks) return withShared(data);
      return data;
    }
  }
  const content = { revision, ...detail };
  if (host.deviceSections || host.pageEvidence) return ordered(content);
  return { ok: true, content };
}

/** inspect_element: one node with its full props, or one long field of it, a part at a time. */
export function inspectElement(
  a: z.infer<(typeof TOOL_ARGS)['inspect_element']>,
  state: ProjectState,
  host: ToolHost
): ToolOutcome | ResultOutcome {
  // A run limited to a collection's layout reads that layout alone, never the page behind it.
  const layout = host.layoutLimit?.() ?? null;
  if (layout && (a.owner.kind !== layout.owner.kind || a.owner.id !== layout.owner.id))
    return toolError(
      'SCOPE_MISMATCH',
      `This request is about ${layout.label}: read its nodes with owner { "kind": "${layout.owner.kind}", "id": "${layout.owner.id}" }.`
    );
  // A theme's released source is a design reference. Its internal markup has no editable node IDs.
  if (a.owner.kind === 'component' && Object.hasOwn(state.components, a.owner.id)) {
    const def = state.components[a.owner.id];
    if (def.kind === 'code' && def.owner === 'theme')
      return toolError(
        'INVALID_ARGUMENT',
        `"${def.name}" has no editable internal nodes. Use read_component with definitionId "${def.id}" for its parts. Inspect a placement with its containing owner and nodeId.`
      );
  }
  if (a.prop !== undefined) {
    const read = readField(state, {
      owner: a.owner,
      nodeId: a.nodeId,
      prop: a.prop,
      itemId: a.itemId,
      field: a.field,
      offset: a.offset
    });
    if (!read.ok) return toolError('INVALID_ARGUMENT', read.message);
    return { ok: true, content: { revision: host.revision(), ...read.content } };
  }
  if (a.itemId !== undefined || a.field !== undefined || a.offset !== undefined)
    return toolError('INVALID_ARGUMENT', 'itemId, field and offset read one field: name its prop too.');
  try {
    const tree = getTree(state, a.owner);
    const n = Object.hasOwn(tree.nodes, a.nodeId) ? tree.nodes[a.nodeId] : undefined;
    if (!n) return toolError('INVALID_ARGUMENT', missingNodeMessage(tree, a.owner, a.nodeId));
    const parent = findParent(tree, a.nodeId);
    const out: Record<string, unknown> = {
      revision: host.revision(),
      owner: a.owner,
      // Full props, with a table too large to show whole given every row ID and its cells shortened.
      node:
        n.kind === 'instance'
          ? { ...n, props: placementProps(state.components[n.definitionId], n, state.pages, true) }
          : { ...withoutStartStyles(n) },
      // Props shown from the component's default, which follow it when it changes (instance.resetProp restores that).
      ...(n.kind === 'instance' && inheritedProps(state.components[n.definitionId], n.props, n.listSources).length
        ? { inheritsDefault: inheritedProps(state.components[n.definitionId], n.props, n.listSources) }
        : {}),
      displayName: displayName(state, n),
      // The entrance it gets as the website shows it, and from where (its own, its design's or the site's).
      ...entranceSummary(state, a.owner, n),
      parent: parent ? { parentId: parent.parentId, slot: parent.slot, index: parent.index, siblings: parent.list.length } : null,
      ...insideLock(state, lockableOwner(a.owner) ? tree : undefined, a.nodeId)
    };
    if (n.kind === 'instance' && state.components[n.definitionId]) {
      out.component = componentDetail(state.components[n.definitionId]);
      // What a newer theme version adds, and whether this project can take it.
      const update = themeUpdateNote(state, state.components[n.definitionId]);
      if (update) out.themeUpdate = update;
    }
    return { ok: true, content: out };
  } catch (e) {
    return toolError('INVALID_ARGUMENT', (e as Error).message);
  }
}
