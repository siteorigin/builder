/**
 * Component Studio: a component edited everywhere, shown on its own in the editor's isolated preview (see
 * @shared/component-preview) rather than through a placement on a page, so a component placed nowhere (or used only
 * inside other designs) has a canvas too. What the studio shows (the variant option on each axis, the sample content,
 * the value of each UI state variable) is the author's view, never saved: only edits to the design itself change the
 * project.
 */
import type { BooleanProp, ComponentDefinition, ElementRef, EnumProp, NumberProp, OwnerRef, ProjectState, StringProp } from '@shared/types';
import { declaredState, stateValueFits } from '@engine/schema';
import { DEFAULT_TEXT_MAX } from '@engine/values';
import { isCalendarDate } from '@shared/dates';
import { isEmptyPropValue } from '@shared/required';
import { instancesOf, placementContent, type PlacementContent, type PlacementRef } from '@engine/tree';
import { resolveInstanceProps } from '@generator/index';
import { previewSurround, type ComponentPreviewSpec, type PreviewSurround } from '@shared/component-preview';
import { axesOf } from '@shared/variants';
import { STUDIO_SAMPLES, isStudioSample, sampleChanges, studioSampleProps, type StudioSample } from '@shared/studio-samples';

/** What the studio shows the component with. Kept in the view only: never in the project, its history or the chat. */
export interface StudioView {
  /** The option shown on each variant axis, by axis ID; an axis left out (or naming an option gone since) shows its default. */
  variants: Record<string, string>;
  sample: StudioSample;
  /**
   * A placement of the component whose own content the studio shows in place of the sample, to tune the design for a
   * real page's edge case. One no longer there (deleted, or now another component) shows the starting content.
   */
  placement?: StudioPlacementRef;
  /**
   * The value each UI state variable is previewed at, by name (a hidden tab chosen, a drawer open); one left out, or
   * naming a value the state no longer has, shows where the design starts it.
   */
  states?: Record<string, boolean | string | number>;
  /**
   * A code component's property values tried in the preview, by name, over the sample content (a layout mode, a
   * filter, an item ID): never stored on the design or any placement. One no longer declared, or no longer fitting
   * its property, shows the sample's value.
   */
  props?: Record<string, StudioPropValue>;
  /**
   * The variant axis shown on the board (#3465), by ID: every option of it side by side, each in a frame of its own,
   * in place of the one preview. Closed while unset, or once the axis is gone.
   */
  board?: string;
  /**
   * Which run of the board's axis's options the board shows, counted from 0, STUDIO_BOARD_MAX to a run; unset (as the
   * board opens), the run holding the option on the canvas.
   */
  boardPage?: number;
  /**
   * The surroundings of the placement the studio was opened from (#4533): what its page gives it (a dark band's
   * colours, a section's type), taken from the page as the studio opened, or the request for them while the page is
   * asked. Kept in the view only, like the rest of it. None when opened from anywhere else: the site's own surface.
   */
  surround?: StudioSurround | StudioCapture;
  /** The author chose the site's own surface over the page's surroundings ("Site default"): unset shows the page's. */
  surface?: 'site';
}

/**
 * The palette a page or a preview is shown in, as its prefers-color-scheme reads: the author's Light or Dark on a site
 * with a dark palette, else this computer's setting.
 */
export type StudioScheme = 'light' | 'dark';

/** Surroundings taken from a page: where, in which palette, and what the preview sets. */
export interface StudioSurround {
  /** The page they were taken on, by its title, for the Surroundings select. */
  label: string;
  /** The palette the page measured them in: its colours are that palette's, so they show only while the canvas shows it. */
  scheme: StudioScheme;
  styles: PreviewSurround;
}

/**
 * The page is being asked for a placement's surroundings: the studio's first preview waits for the answer. Each request
 * is an object of its own, so an answer is taken only by the studio that asked (not one opened again since).
 */
export interface StudioCapture {
  capturing: true;
}

/** Whether the studio is still asking its page for surroundings. */
export const capturingSurround = (view: StudioView | undefined): boolean => !!view?.surround && 'capturing' in view.surround;

/** The surroundings the studio took from a page, once it has them. */
export const takenSurround = (view: StudioView | undefined): StudioSurround | null =>
  view?.surround && 'styles' in view.surround ? view.surround : null;

/**
 * The surroundings the preview is shown in: the page's while the studio has some, the author has not chosen the
 * site's own surface, and the canvas shows the palette they were taken in. Switching the palette (or choosing Site
 * default) shows the site's own surface in its place; switching back shows the page's again.
 */
export function studioSurround(view: StudioView, scheme?: StudioScheme): PreviewSurround | undefined {
  const taken = takenSurround(view);
  if (!taken || view.surface === 'site' || (scheme && scheme !== taken.scheme)) return undefined;
  return taken.styles;
}

/**
 * The surroundings a page answered with, as the studio keeps them: what the preview takes of them (previewSurround),
 * named by the page, in the palette the page says it measured them in (`asked`, the canvas's when it was asked, if it
 * says none). The page reports its own: a palette switched while it measured leaves them that palette's, shown once
 * the canvas is back in it. Null when the page measured nothing.
 */
export function surroundAnswer(raw: unknown, label: string, asked: StudioScheme): StudioSurround | null {
  const styles = previewSurround(raw);
  if (!styles) return null;
  const said = (raw as { scheme?: unknown }).scheme;
  return { label, scheme: said === 'light' || said === 'dark' ? said : asked, styles };
}

/** A value Component Studio previews a property at. */
export type StudioPropValue = string | number | boolean;

/** The kinds of property Component Studio offers a preview value for. */
export type StudioPropSchema = StringProp | NumberProp | BooleanProp | EnumProp;

/**
 * The component edited everywhere, the page that editing returns to, the placement it was entered from there (selected
 * again on the way back, when it still exists), and (in Component Studio) how it is shown.
 */
export type DefinitionMode = { definitionId: string; returnPageId: string; returnSelection?: ElementRef; studio?: StudioView } | null;

/** A placement of the component, by the tree it is in and its node there. */
export type StudioPlacementRef = PlacementRef;

export const NEW_STUDIO: StudioView = { variants: {}, sample: 'defaults' };

/** The variant look the Inspector is styling (see ContractControls' styleVariant), when it is one of `def`'s. */
type Styled = { definitionId: string; axis: string; variant: string } | null | undefined;

/**
 * What the studio shows on each axis: the look being styled on its axis (so a style is set on what is shown), the
 * author's choice on the others, and the axis default where neither names an option the component still has.
 */
export function studioVariants(def: ComponentDefinition, view: StudioView, styled?: Styled): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [axis, a] of axesOf(def)) {
    const mine = styled && styled.definitionId === def.id && styled.axis === axis ? styled.variant : view.variants[axis];
    out[axis] = typeof mine === 'string' && Object.hasOwn(a.options, mine) ? mine : a.default;
  }
  return out;
}

/**
 * What the studio shows each of the design's UI state variables at, by name: the author's choice while the state can
 * still hold it, else where the design starts it. A declaration a hand edit damaged is left out.
 */
export function studioStates(def: ComponentDefinition, view: StudioView): Record<string, boolean | string | number> {
  const out: Record<string, boolean | string | number> = {};
  if (def.kind !== 'managed' || !def.state || typeof def.state !== 'object') return out;
  for (const name of Object.keys(def.state)) {
    const declared = declaredState(def, name);
    if (!declared) continue;
    const mine = view.states && Object.hasOwn(view.states, name) ? view.states[name] : undefined;
    const fits = stateValueFits(declared, mine);
    out[name] = fits ? mine! : declared.initial;
  }
  return out;
}

/**
 * The properties of a code component the studio offers a preview value for, in their declared order: each choice,
 * switch, number and piece of text. A managed design's properties are filled in where it is placed.
 */
export function studioPropSchemas(def: ComponentDefinition): Array<[string, StudioPropSchema]> {
  if (def.kind !== 'code' || !def.properties || typeof def.properties !== 'object') return [];
  const out: Array<[string, StudioPropSchema]> = [];
  for (const [name, schema] of Object.entries(def.properties)) {
    if (!schema || typeof schema !== 'object') continue;
    if (
      schema.type === 'boolean' ||
      schema.type === 'number' ||
      schema.type === 'string' ||
      (schema.type === 'enum' && Array.isArray(schema.options) && schema.options.length > 0)
    )
      out.push([name, schema]);
  }
  return out;
}

/**
 * The kinds of choice Component Studio's preview bar offers for `def`, as its Inspector names them: a variant axis,
 * property values to try (see studioPropSchemas) while no placement's content is shown, and sample content (a sample that changes some field, or a placement).
 */
export function studioChoices(state: ProjectState, def: ComponentDefinition, view: StudioView): string[] {
  const out: string[] = [];
  if (axesOf(def).length) out.push('a variant');
  // A placement's content is shown as it is saved, so no property values are offered over it.
  if (!view.placement && studioPropSchemas(def).length) out.push('its properties');
  // As the Sample select is offered: a sample that changes some field, the one being shown, or a placement.
  if (
    view.sample !== 'defaults' ||
    STUDIO_SAMPLES.some((o) => o.value !== 'defaults' && sampleChanges(def, o.value)) ||
    instancesOf(state, def.id).length
  )
    out.push('sample content');
  return out;
}

/** Whether `v` is a value `schema` takes, as an edit to a placement would take it. */
export function studioPropFits(schema: StudioPropSchema, v: unknown): v is StudioPropValue {
  switch (schema.type) {
    case 'boolean':
      return typeof v === 'boolean';
    case 'enum':
      return typeof v === 'string' && schema.options.some((o) => o.value === v) && !(schema.required && isEmptyPropValue(schema, v));
    case 'number':
      return (
        typeof v === 'number' &&
        Number.isFinite(v) &&
        (schema.min === undefined || v >= schema.min) &&
        (schema.max === undefined || v <= schema.max)
      );
    case 'string':
      if (typeof v !== 'string' || v.length > (schema.maxLength ?? DEFAULT_TEXT_MAX) || (!schema.multiline && /\n/.test(v))) return false;
      if (schema.required && isEmptyPropValue(schema, v)) return false;
      return schema.format !== 'date' || v === '' || isCalendarDate(v);
  }
}

/** What the sample content fills a property with, else its starting value: what the preview shows with nothing tried. */
export function studioPropBase(
  def: ComponentDefinition,
  view: StudioView,
  name: string,
  sample = view.placement ? undefined : studioSampleProps(def, view.sample)
): unknown {
  return sample && Object.hasOwn(sample, name) ? sample[name] : (def.properties[name] as { default?: unknown } | undefined)?.default;
}

/**
 * The property values the author is trying in the studio that the component still takes and that differ from what
 * the preview shows without them, by name. None while a placement's content is shown.
 */
export function studioProps(def: ComponentDefinition, view: StudioView): Record<string, StudioPropValue> {
  const out: Record<string, StudioPropValue> = {};
  if (!view.props || view.placement) return out;
  const sample = studioSampleProps(def, view.sample);
  for (const [name, schema] of studioPropSchemas(def)) {
    const v = Object.hasOwn(view.props, name) ? view.props[name] : undefined;
    if (studioPropFits(schema, v) && v !== studioPropBase(def, view, name, sample)) out[name] = v;
  }
  return out;
}

/**
 * The design as the studio shows it: its UI state starting at the values previewed, which a component placed inside it
 * follows where its variant is bound to that state. The project's design itself is never changed.
 */
export function previewedState(def: ComponentDefinition, view: StudioView | undefined): Pick<ComponentDefinition, 'state'> {
  if (!view || !def.state) return def;
  const state = { ...def.state };
  for (const [name, value] of Object.entries(studioStates(def, view)))
    if (state[name].initial !== value) state[name] = { ...state[name], initial: value } as (typeof state)[string];
  return { state };
}

/** One placement Component Studio can show the content of: where it is, and its name in the Sample select. */
export interface StudioPlacement extends StudioPlacementRef {
  /** The select's value for it, unique among the component's placements. */
  key: string;
  label: string;
}

/**
 * Every placement of `def` in the project, each named by where it is (a page, the shared header, a layout); several
 * in one place are told apart by their own names or their order there.
 */
export function studioPlacements(state: ProjectState, def: ComponentDefinition): StudioPlacement[] {
  const all = instancesOf(state, def.id);
  const where = (owner: OwnerRef) => JSON.stringify([owner.kind, owner.id]);
  const perOwner = new Map<string, number>();
  for (const u of all) perOwner.set(where(u.owner), (perOwner.get(where(u.owner)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const out = all.map((u): StudioPlacement => {
    const at = where(u.owner);
    const n = (seen.get(at) ?? 0) + 1;
    seen.set(at, n);
    const count = perOwner.get(at)!;
    const name = u.node.name?.trim();
    const label = count > 1 ? `${u.label}, ${name ? `${name} (${n} of ${count})` : `${n} of ${count}`}` : u.label;
    return { key: JSON.stringify([u.owner.kind, u.owner.id, u.node.id]), owner: u.owner, nodeId: u.node.id, label };
  });
  // Two pages of one title are told apart by their addresses.
  const named = new Map<string, number>();
  for (const p of out) named.set(p.label, (named.get(p.label) ?? 0) + 1);
  for (const p of out) {
    const page = p.owner.kind === 'page' && Object.hasOwn(state.pages, p.owner.id) ? state.pages[p.owner.id] : undefined;
    if (named.get(p.label)! > 1 && page) p.label = `${p.label} (${page.route})`;
  }
  return out;
}

/** The Sample select's value for a placement. */
export const placementOption = (p: Pick<StudioPlacement, 'key'>) => `placement:${p.key}`;

/** What the Sample select shows chosen: the placement shown, else the sample (Starting content once a chosen placement is gone). */
export function studioContentValue(view: StudioView, placements: readonly StudioPlacement[]): string {
  const p = view.placement;
  if (!p) return view.sample;
  const chosen = placements.find((o) => o.owner.kind === p.owner.kind && o.owner.id === p.owner.id && o.nodeId === p.nodeId);
  return chosen ? placementOption(chosen) : 'defaults';
}

/**
 * The view change a choice in the Sample select makes: a sample lets go of any placement chosen (which would
 * otherwise still be shown), and a placement is shown over the starting content. Null for a value the select no
 * longer offers.
 */
export function studioContentChoice(
  value: string,
  placements: readonly StudioPlacement[]
): Pick<StudioView, 'sample' | 'placement' | 'props'> | null {
  if (isStudioSample(value)) return { sample: value, placement: undefined };
  const p = placements.find((o) => placementOption(o) === value);
  // A placement's content is shown as it is saved, so the property values being tried go with the choice.
  return p
    ? { sample: 'defaults', placement: { owner: { kind: p.owner.kind, id: p.owner.id }, nodeId: p.nodeId }, props: undefined }
    : null;
}

/** The chosen placement's own content, while it is still a placement of `def`; null once it is not (or with none chosen). */
function chosenContent(state: ProjectState | undefined, def: ComponentDefinition, view: StudioView): PlacementContent | null {
  return view.placement && state ? placementContent(state, def.id, view.placement) : null;
}

/**
 * The content the studio fills the component with, as far as it differs from the starting content: the chosen
 * placement's own while it exists (a placement gone since shows the starting content), else the sample's.
 */
export function studioContent(
  state: ProjectState | undefined,
  def: ComponentDefinition,
  view: StudioView
): Record<string, unknown> | undefined {
  if (!view.placement) return withTried(studioSampleProps(def, view.sample), studioProps(def, view));
  const own = chosenContent(state, def, view);
  if (!own || !state) return undefined;
  // A list connected to a collection, or one that fills itself (a list of posts), holds the rows the
  // preview shows where it is placed, not the ones saved: those are worked out as the page works them out.
  const computed = Object.entries(def.properties).filter(
    ([name, schema]) => schema.type === 'list' && (schema.feed || (own.listSources && Object.hasOwn(own.listSources, name)))
  );
  if (!computed.length) return own.props;
  // Only those lists are worked out (the rest keep their starting values here), so a hand-damaged row elsewhere
  // never reaches the resolver; one it still cannot read leaves the saved rows.
  const props = Object.fromEntries(computed.flatMap(([name]) => (Object.hasOwn(own.props, name) ? [[name, own.props[name]]] : [])));
  const node = {
    id: '',
    kind: 'instance' as const,
    definitionId: def.id,
    props,
    ...(own.listSources ? { listSources: own.listSources } : {})
  };
  try {
    const resolved = resolveInstanceProps({ ...def, properties: Object.fromEntries(computed) }, node, { state });
    return { ...own.props, ...Object.fromEntries(computed.map(([name]) => [name, resolved[name]])) };
  } catch {
    return own.props;
  }
}

/** Sample content with the property values being tried over it; undefined when neither sets anything. */
function withTried(
  sample: Record<string, unknown> | undefined,
  tried: Record<string, StudioPropValue>
): Record<string, unknown> | undefined {
  return Object.keys(tried).length ? { ...sample, ...tried } : sample;
}

/**
 * The isolated preview request for what the studio shows: the design, its variant options, its sample content, its UI
 * state, and the surroundings of the page it was opened from while the canvas shows them (studioSurround, in `scheme`).
 */
export function studioSpec(
  def: ComponentDefinition,
  view: StudioView,
  styled?: Styled,
  state?: ProjectState,
  scheme?: StudioScheme
): ComponentPreviewSpec {
  const all = studioVariants(def, view, styled);
  // Defaults are left out, so the same look is always the same request; so are states at their starting value.
  const defaults = new Map(axesOf(def).map(([axis, a]) => [axis, a.default]));
  const variants = Object.fromEntries(Object.entries(all).filter(([axis, v]) => defaults.get(axis) !== v));
  const states = Object.fromEntries(Object.entries(studioStates(def, view)).filter(([name, v]) => declaredState(def, name)?.initial !== v));
  // A placement's content is read by the preview from the project as it is saved, so the request only names it; one
  // gone since is the plain request for the starting content.
  const placed =
    view.placement && chosenContent(state, def, view)
      ? { placement: { owner: { kind: view.placement.owner.kind, id: view.placement.owner.id }, nodeId: view.placement.nodeId } }
      : null;
  const props = placed || view.placement ? undefined : withTried(studioSampleProps(def, view.sample), studioProps(def, view));
  // The right-to-left table is shown on a page that reads that way, so its columns and alignment turn too.
  const dir = !view.placement && view.sample === 'rtl' && sampleChanges(def, 'rtl') ? { dir: 'rtl' as const } : null;
  const surround = studioSurround(view, scheme);
  return {
    definitionId: def.id,
    ...(Object.keys(variants).length ? { variants } : {}),
    ...(props ? { props } : {}),
    ...(placed ?? {}),
    ...(Object.keys(states).length ? { states } : {}),
    ...dir,
    ...(surround ? { surround } : {})
  };
}

/** The most frames the board shows at once; the options past it are counted, not shown. */
export const STUDIO_BOARD_MAX = 6;

/** One frame of the board: an option of its axis, and the preview request for the component shown at it. */
export interface StudioBoardFrame {
  option: string;
  label: string;
  /** Whether this is the option the studio shows on the axis, which choosing another frame would leave. */
  current: boolean;
  spec: ComponentPreviewSpec;
}

/** The board as it shows: its axis, a frame for each of its first options, and how many options it leaves out. */
export interface StudioBoard {
  axis: string;
  label: string;
  frames: StudioBoardFrame[];
  /** Options of the axis with no frame on the board now. */
  hidden: number;
  /** The run of options shown (from 0), of how many; and its first and last option's place in the axis, from 1. */
  page: number;
  pages: number;
  from: number;
  to: number;
  total: number;
  /** The option on the canvas is from another run, shown after this one's. */
  pinned: boolean;
}

/**
 * The board for the axis the view names (null while none, or once that axis is gone): the options of the axis in the
 * axis's own order, STUDIO_BOARD_MAX at a time (the option shown always among them), each with everything else the
 * studio shows (the other axes, the sample or placement content, the property values tried, the UI states, the surroundings), so the
 * frames differ in that option alone.
 */
export function studioBoard(
  def: ComponentDefinition,
  view: StudioView,
  styled?: Styled,
  state?: ProjectState,
  scheme?: StudioScheme
): StudioBoard | null {
  if (!view.board) return null;
  const found = axesOf(def).find(([axis]) => axis === view.board);
  if (!found) return null;
  const [axis, a] = found;
  const shown = studioVariants(def, view, styled)[axis];
  const options = Object.keys(a.options);
  // A run of options at a time, in the axis's order: the run the view names, or the one holding the option on the
  // canvas. That option is always on the board, after the run when it is from another, so it is never lost.
  const pages = Math.max(1, Math.ceil(options.length / STUDIO_BOARD_MAX));
  const at = options.indexOf(shown);
  const page = Math.min(pages - 1, Math.max(0, view.boardPage ?? (at >= 0 ? Math.floor(at / STUDIO_BOARD_MAX) : 0)));
  const run = options.slice(page * STUDIO_BOARD_MAX, (page + 1) * STUDIO_BOARD_MAX);
  const pinned = at >= 0 && !run.includes(shown);
  const first = pinned ? [...run, shown] : run;
  // Each frame is the studio's own request at that option: the look styled on this axis gives way to the frame's option.
  const frames = first.map((option): StudioBoardFrame => ({
    option,
    label: a.options[option]?.label || option,
    current: option === shown,
    spec: studioSpec(
      def,
      { ...view, variants: { ...view.variants, [axis]: option } },
      styled && styled.axis === axis ? null : styled,
      state,
      scheme
    )
  }));
  return {
    axis,
    label: a.label || axis,
    frames,
    hidden: options.length - frames.length,
    page,
    pages,
    from: page * STUDIO_BOARD_MAX + 1,
    to: page * STUDIO_BOARD_MAX + run.length,
    total: options.length,
    pinned
  };
}

/** The view change choosing a board's frame makes: the studio shows that option on the board's axis, and the board closes. */
export function studioBoardChoice(view: StudioView, axis: string, option: string): Pick<StudioView, 'variants' | 'board'> {
  return { variants: { ...view.variants, [axis]: option }, board: undefined };
}

/** How long a quick run of changes in Component Studio must pause before its preview is prepared (ms). */
export const STUDIO_SETTLE_MS = 120;

/**
 * The previews the studio's frame is given, one after another. Every request is numbered and only the latest one's
 * preview goes into the frame; one prepared after a later request was made is released at once, and the frame's
 * previous preview is released as the next one replaces it (the frame starts again for each). `end` releases
 * whatever is still held. Each preview's files stay in the project's dev cache until released.
 */
/**
 * How long a preview just prepared, of the project at `revision`, waits before it replaces the frame on screen, when
 * it waited `waited` ms (StudioLoads.settle) before it was prepared. The preview server holds the next save until a
 * page has applied this one's update (src/runtime/publication-gate.ts), and the frame on screen is the page that
 * applies it: replaced before it has, the next save waits out the server's limit. So the preview waits for `applied`
 * (the latest revision a frame has applied) to reach `revision`, and at most what makes up STUDIO_SETTLE_MS with the
 * wait before it: the frame is never replaced sooner after the change than when every preview waited that long
 * before it was even prepared.
 */
export function swapHold(waited: number, revision: number | undefined, applied: number | null): number {
  if (revision === undefined || (applied !== null && applied >= revision)) return 0;
  return Math.max(0, STUDIO_SETTLE_MS - waited);
}

export class StudioLoads {
  private request = 0;
  private key: string | null = null;
  private askedAt: number | null = null;
  constructor(private readonly release: (key: string) => void) {}

  /**
   * How long a preview asked for at `now` (ms) waits before it is prepared. An edit made after a pause of
   * STUDIO_SETTLE_MS since the last ask, or the first preview of a component, is prepared at once. One in a quick run
   * of changes (a drag, edits a moment apart) waits that long, and each ask cancels the wait before it, so the run is
   * one more preview once it pauses.
   */
  settle(now: number, first: boolean): number {
    const last = this.askedAt;
    this.askedAt = now;
    return first || last === null || now - last >= STUDIO_SETTLE_MS ? 0 : STUDIO_SETTLE_MS;
  }

  /** A new request: any still being prepared is out of date from now on. */
  begin(): number {
    return ++this.request;
  }

  /** Requests still being prepared are out of date, with no new one yet (the frame keeps what it shows). */
  supersede(): void {
    this.request++;
  }

  /** Whether `request` is still the latest. */
  latest(request: number): boolean {
    return request === this.request;
  }

  /** A request's preview is ready to show: true to put it in the frame, false (and released) when a later request has been made. */
  prepared(request: number, key: string): boolean {
    if (request !== this.request) {
      this.release(key);
      return false;
    }
    if (this.key && this.key !== key) this.release(this.key);
    this.key = key;
    return true;
  }

  /** Whether the frame's report is about the preview it was last given. */
  shows(key: unknown): boolean {
    return typeof key === 'string' && key === this.key;
  }

  /** The studio closes (or its frame goes): no request is the latest any more, and the preview shown is released. */
  end(): void {
    this.request++;
    if (this.key) this.release(this.key);
    this.key = null;
  }
}
