/**
 * Component files: the Svelte file of a component definition, with its props and design imports.
 */
/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type { ComponentDefinition, ProjectState, PropSchema } from '@shared/types';
import { axesOf } from '@shared/variants';
import { repeatedPartList } from '@shared/item-styles';
import { prepareLoops } from './collection-loops';
import { paintPropertiesCss } from './background';
import { designRises, scrollMotionCss } from './scroll-motion';
import { inGenerationRun } from './structured-data';
import { type GenerateOptions, propLocals, propKey, js, RUNTIME_DIR, HEADER_NOTE, indentBlock } from './primitives';
import { defFile } from '@shared/component-paths';
import { type ResolveContext, valueExpr } from './resolve';
import {
  stateLocals,
  repeatFilters,
  appearPlumbing,
  designFileCss,
  emitRules,
  definitionRules,
  filterCss,
  drawsBand,
  bandCss,
  saysWhenEmpty,
  listEmptyCss,
  STATE_ENTER_ARMED_MS,
  STATE_ENTER_CLASS,
  STATE_ENTER_SETTLE_MS
} from './style-rules';
import { variantProp } from '@shared/component-names';
import {
  type EmitCtx,
  stateWidgets,
  emitNodes,
  filterScript,
  slotLocal,
  treeTakesEager,
  treeRowNeeds,
  overlayScript,
  useImport,
  itemListExpr,
  conditionExpr,
  renderImports,
  editingState,
  hotBoundary,
  type PlacedEntrance
} from './markup';
import { slotIdent } from '@shared/component-names';

function propDefaultExpr(name: string, schema: PropSchema, ctx: ResolveContext): string {
  // A computed list is filled by each placement, for its page; the component's own file never holds its rows.
  if (schema.type === 'list' && schema.feed) return '[]';
  return valueExpr(name, schema, schema.default, ctx);
}

export function generateManagedComponent(
  state: ProjectState,
  def: ComponentDefinition,
  opts: GenerateOptions,
  standalone?: EmitCtx['standalone']
): string {
  // One run, also when asked for alone: what every node asks of the whole site is worked out once (perRun).
  return inGenerationRun(() => managedComponent(state, def, opts, standalone));
}

function managedComponent(
  state: ProjectState,
  def: ComponentDefinition,
  opts: GenerateOptions,
  standalone?: EmitCtx['standalone']
): string {
  const file = defFile(def);
  // A collection loop in a design shows the same entries wherever the design is placed: its rows are written in.
  const { tree, loops } = prepareLoops(state, def.tree!, { state }, true);
  const locals = propLocals(def);
  const ctx: EmitCtx = {
    state,
    file,
    imports: new Map(),
    instrument: !!opts.instrument,
    def,
    tree,
    loops,
    ctxExpr: '',
    items: [],
    rctx: { state },
    indent: 0,
    locals,
    standalone,
    states: stateLocals(def),
    previewOpen: !!opts.instrument && opts.previewOpen === def.id
  };
  ctx.widgets = stateWidgets(ctx);
  ctx.filters = repeatFilters(def);
  const markup = emitNodes(ctx, tree.rootIds);
  const filters = filterScript(ctx);
  const propDecls = Object.entries(def.properties)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, schema]) => {
      const key = propKey(def, name);
      const local = locals.get(name)!;
      const head = key === local ? local : `${/^[a-zA-Z_$][\w$]*$/.test(key) ? key : js(key)}: ${local}`;
      return `\t\t${head} = ${propDefaultExpr(name, schema, ctx.rctx)},`;
    });
  for (const [axis, a] of axesOf(def)) propDecls.push(`\t\t${variantProp(axis)} = ${js(a.default)},`);
  for (const slotName of Object.keys(def.slots ?? {}).sort()) {
    const local = slotLocal(state, def, slotName);
    propDecls.push(local === slotIdent(slotName) ? `\t\t${local} = undefined,` : `\t\t${slotIdent(slotName)}: ${local} = undefined,`);
  }
  propDecls.push(`\t\tso_o = undefined,`);
  if (Object.keys(def.parts).some((pid) => repeatedPartList(def, pid))) propDecls.push(`\t\tso_oi = undefined,`);
  propDecls.push(`\t\tso_id = undefined,`);
  if (appearPlumbing(state) && !standalone)
    propDecls.push(
      `\t\tso_appear = undefined,`,
      `\t\tso_appear_from = undefined,`,
      `\t\tso_appear_delay = undefined,`,
      `\t\tso_stagger = undefined,`
    );
  // A converted copy is generated before its source exists, so its markup decides, not the source.
  if (treeTakesEager(state, def, new Map(), new Set())) propDecls.push(`\t\tso_eager = false,`);
  // A converted copy is generated before its source exists, so its tree decides, as for `so_eager`.
  if (treeRowNeeds(state, def)) propDecls.push(`\t\tso_pages = undefined,`);
  // Where it is placed, for the names of the listings inside it (see listingName).
  if (ctx.usesBrowseAt) propDecls.push(`\t\tso_browse_at = '',`);
  if (opts.instrument) propDecls.push(`\t\t__so = '',`, `\t\t__so_at = '',`);
  propDecls.push(`\t\tclass: className = ''`);
  const overlays = overlayScript(ctx);
  const uid = ctx.usesUid ? `\tconst uid = $props.id();\n` : '';
  // Each placement holds its own UI state, starting where the design says. A tab list with optional tabs shows its
  // starting option while the tab chosen is not there (a change to the placement's properties took it away).
  // An item state holds the item a visitor chose (none at first), and works out the active item from it and the list:
  // the chosen one while the list has it, else the one at the position the design starts at.
  const states = [...ctx.states!]
    .map(([name, s]) => {
      if (s.item) {
        useImport(ctx, '{ activeItem }', `${RUNTIME_DIR}/util.js`);
        return `\tlet ${s.local} = $state(null);\n\tconst ${s.item} = $derived(activeItem(${itemListExpr(ctx, s)}, ${s.local}, ${js(s.schema.initial)}));\n`;
      }
      const gone = ctx.widgets?.gates
        .get(name)
        ?.map(({ value, gate }) => `(${s.local} === ${js(value)} && !(${conditionExpr(ctx, gate, false)}))`);
      const shown = gone?.length
        ? `\tconst ${s.local}_shown = $derived(${gone.join(' || ')} ? ${js(s.schema.initial)} : ${s.local});\n`
        : '';
      return `\tlet ${s.local} = $state(${js(s.schema.initial)});\n${shown}`;
    })
    .join('');
  // Content that comes into view as its state shows it plays only just after a visitor changes some state of this
  // placement (see stateEnterCss), reading only its states (never `so_enter`, which it only sets). The first run, as
  // the placement mounts, notes when it did, and so does a change
  // that comes before what showed then has settled (whose still entrance a duration would play again): such a change
  // shows its content at once. Each change after that arms the placement for a moment longer than any entrance plays,
  // so what shows later for another reason (back from print, an element drawn afresh) simply shows. Focus reaching
  // content that is entering finishes its entrance (and only that), for good (see stateEnterCss). The page's own globals, through `globalThis`,
  // which no property's local can hide.
  const enter = ctx.usesEnter
    ? [
        `\tlet so_enter = $state(false);`,
        `\tlet so_enter_from;`,
        `\tlet so_enter_until = 0;`,
        `\t$effect.pre(() => {`,
        `\t\tvoid [${[...ctx.states!.values()].map((s) => s.local).join(', ')}];`,
        `\t\tconst now = globalThis.performance.now();`,
        `\t\tif (so_enter_from === undefined || (now >= so_enter_until && now - so_enter_from < ${STATE_ENTER_SETTLE_MS})) {`,
        `\t\t\tso_enter_from = now;`,
        `\t\t\treturn void (so_enter = false);`,
        `\t\t}`,
        `\t\tso_enter = true;`,
        `\t\tso_enter_until = now + ${STATE_ENTER_ARMED_MS};`,
        `\t\tconst so_enter_end = globalThis.setTimeout(() => (so_enter = false), ${STATE_ENTER_ARMED_MS});`,
        `\t\treturn () => globalThis.clearTimeout(so_enter_end);`,
        `\t});`,
        `\t$effect(() => {`,
        `\t\tconst done = (event) => {`,
        `\t\t\tfor (let el = event.target.closest?.('.${STATE_ENTER_CLASS}'); el; el = el.parentElement?.closest('.${STATE_ENTER_CLASS}'))`,
        `\t\t\t\tfor (const a of el.getAnimations()) if (a.animationName?.startsWith('so-enter-') && a.playState === 'running') a.finish();`,
        `\t\t};`,
        `\t\tglobalThis.document.addEventListener('focusin', done);`,
        `\t\treturn () => globalThis.document.removeEventListener('focusin', done);`,
        `\t});`,
        ''
      ].join('\n')
    : '';
  // A design's own pictures: a converted copy's <style> block holds every rule already.
  const pictures = standalone ? '' : designFileCss(state, def);
  const imports = renderImports(ctx.imports);
  return (
    HEADER_NOTE(`siteorigin/components/${def.id}/component.json`) +
    `<script>\n${imports ? imports + '\n\n' : ''}\tlet {\n${propDecls.join('\n')}\n\t} = $props();\n${uid}${states}${enter}${filters}${editingState(ctx)}${overlays}</script>\n\n${opts.instrument ? hotBoundary(markup, tree.rootIds.length) : markup}\n` +
    (pictures ? `\n<style>\n${indentBlock(pictures)}\n</style>\n` : '')
  );
}

/**
 * A managed definition as one self-contained Svelte file: its markup plus a <style> block with every node,
 * responsive, nested-override and variant rule, under the definition's own class names. Used to convert a copy
 * to code, so the result keeps its appearance without the original definition's stylesheet. `appear` is the entrance
 * the placement being converted chose for the root (see EmitCtx.standalone), since a code component takes none.
 */
export function generateStandaloneComponent(state: ProjectState, def: ComponentDefinition, entrance: PlacedEntrance = {}): string {
  const body = generateManagedComponent(state, def, { instrument: false }, entrance);
  // A category filter's hiding and print rules, and the decorative dividers' layout, come along, as the site's own
  // stylesheet has them only for designs.
  // The layers' variables registered here too: a copy may outlive every stylesheet that registers them.
  const own = emitRules(definitionRules(state, def, true));
  // Its containers' scroll motion (#5379), as on its design's placements: the copy no longer has components.css's.
  const rises = designRises(state, def);
  const css = [
    paintPropertiesCss(own) + own,
    rises.length ? scrollMotionCss(rises, false, true).trimEnd() : '',
    repeatFilters(def).length ? filterCss(true) : '',
    drawsBand(def.tree) ? bandCss(true) : '',
    saysWhenEmpty(def.tree) ? listEmptyCss(true) : ''
  ]
    .filter(Boolean)
    .join('\n');
  return css ? `${body}\n<style>\n${indentBlock(css)}\n</style>\n` : body;
}
