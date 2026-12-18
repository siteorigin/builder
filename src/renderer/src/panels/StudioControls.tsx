/**
 * Component Studio's preview bar, the second row of the component band: which option the preview shows on each variant
 * axis, the value each UI state variable is previewed at (a hidden tab, an open drawer, to select and style on the
 * canvas), and the content it is filled with: a sample (offered only when it changes some field) or the content of one
 * of the component's placements, to tune the design for a real page's edge case. A code component's own settings (a
 * choice, a switch, a number, a line of text) can be tried over the sample too, as it has no design to click. Only the
 * view changes; the component's design and where visitors start do not, which the row says in words ("Preview only")
 * rather than in a tooltip.
 *
 * The row is one line, whatever the window or the component. Each choice is one control with its name inside it
 * ("Tone  Light"), as wide as what it shows; an on/off state is a switch. The choices that do not fit go, from the end,
 * behind a More button after the last one, which says how many it holds and draws itself changed when one of them is;
 * text over several lines always waits there, where it has room to grow. Compare stays in the row. Each kind is its own
 * group; a choice away from the design's own has its name in full ink and weight and ends in the editor's reset dot. An
 * open list marks the design's own option "(default)" (a UI state's "(at start)") beside the others, while the closed
 * control shows the value alone.
 * Opened from a placement on a page (#4533), it also offers the surroundings the preview is shown in: as on that page
 * (its surface, colours and type around the placement) or the site's own surface.
 * The preview's width is the editor's own (Wide desktop, Desktop, Tablet and Phone in the toolbar).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ChevronDown, Columns3, Paintbrush, RotateCcw } from 'lucide-react';
import type { ComponentDefinition } from '@shared/types';
import { axesOf } from '@shared/variants';
import { useStore } from '../store';
import { setStudioView, showStudioVariant } from '../lib/actions';
import { styledLookHere } from '../lib/component-contract';
import {
  placementOption,
  studioContent,
  studioContentChoice,
  studioContentValue,
  studioPlacements,
  studioPropBase,
  studioPropFits,
  studioProps,
  studioPropSchemas,
  studioStates,
  studioVariants,
  studioSurround,
  takenSurround,
  type StudioPropSchema,
  type StudioPropValue
} from '@shared/studio';
import { itemStatePositions } from '@shared/ui-state';
import { declaredState } from '@engine/schema';
import { STUDIO_SAMPLES, sampleChanges } from '@shared/studio-samples';
import { Tooltip } from '../components/Tooltip';
import { boardAxes, openPickerFromLabel, openStudioBoard } from './StudioBoard';
import { useCanvasScheme } from '../lib/appearance';

/** The room between two choices of one kind, and between kinds, where a hairline sits (Editor.css, .studio-row). */
const ITEM_GAP = 6;
const GROUP_GAP = 21;
/** What a choice not yet measured is taken to need: about a short select's. */
const ITEM_GUESS = 130;
/** What the More button takes beside the row, its gap included, until it has been measured. */
const MORE_GUESS = 100;

type Group = 'surround' | 'sample' | 'variants' | 'props' | 'states';
/** Each kind's name, for assistive technology in the row, and as the More panel's quiet heading. */
const GROUP_LABEL: Record<Group, string> = {
  surround: 'Surroundings',
  sample: 'Sample content',
  variants: 'Variants',
  props: 'Properties',
  states: 'UI states, as a visitor’s click would leave them'
};
const GROUP_HEADING: Record<Group, string> = {
  surround: 'Surroundings',
  sample: 'Content',
  variants: 'Variants',
  props: 'Properties',
  states: 'UI states'
};

/** A choice's own control (a select, a field, a switch): one the Tooltip wraps, which reads whether it is disabled. */
type ChoiceControl = ReactElement<{ disabled?: boolean }>;

/** One preview choice, as the row (or the More panel) lays it out. */
interface Item {
  key: string;
  group: Group;
  name: string;
  /** Away from the design's own option, or from where visitors start. */
  changed: boolean;
  /** Kept in the row whatever the room (Compare). */
  pinned?: boolean;
  /** Kept behind More, where it has room to grow (text over several lines). */
  waits?: boolean;
  node: ReactElement;
}

/** Width of a run of choices laid out in the row: their own widths, and the gaps between them. */
function runWidth(items: Item[], widths: Map<string, number>): number {
  return items.reduce(
    (sum, it, i) => sum + (widths.get(it.key) ?? ITEM_GUESS) + (i ? (items[i - 1].group === it.group ? ITEM_GAP : GROUP_GAP) : 0),
    0
  );
}

/**
 * The choices the row keeps in `room`: every one when they all fit (and none waits behind More), else the pinned ones
 * and the longest run from the start that fits beside them and the More button.
 */
function rowChoices(items: Item[], widths: Map<string, number>, room: number, more: number): Set<string> {
  const rowable = items.filter((it) => !it.waits);
  if (rowable.length === items.length && runWidth(rowable, widths) <= room) return new Set(rowable.map((it) => it.key));
  const loose = rowable.filter((it) => !it.pinned);
  for (let n = loose.length; n >= 0; n--) {
    const stay = new Set(loose.slice(0, n).map((it) => it.key));
    const row = rowable.filter((it) => it.pinned || stay.has(it.key));
    if (n === 0 || runWidth(row, widths) <= room - more) return new Set(row.map((it) => it.key));
  }
  return new Set();
}

/** Where the More panel sits in the band, and how tall it may grow before it scrolls. */
interface PanelPlace {
  left: number;
  top: number;
  maxHeight: number;
}

/** An option's words in a list: the design's own is marked, unless it is the one shown, where the mark would only repeat. */
const marked = (label: string, own: boolean, shown: boolean, mark: string) => (own && !shown ? `${label} (${mark})` : label);

export function StudioControls({ def }: { def: ComponentDefinition }) {
  const uid = useId();
  const view = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const styled = useStore((s) => s.variantStyle);
  // The option a style change made now reaches, for the mark on its choice: none while the selection takes only the
  // base design, though the preview keeps showing the stored option (styledLookHere).
  const styledHere = useStore((s) => styledLookHere(def, s.variantStyle, s.selection));
  const project = useStore((s) => s.snapshot?.state);
  const editMode = useStore((s) => s.mode);
  const palette = useCanvasScheme();
  // Every placement of the component, whose own content can be shown in place of a sample.
  const placements = useMemo(() => (project ? studioPlacements(project, def) : []), [project, def]);
  const chosen = view?.placement
    ? placements.find(
        (p) => p.owner.kind === view.placement!.owner.kind && p.owner.id === view.placement!.owner.id && p.nodeId === view.placement!.nodeId
      )
    : undefined;
  // The placement shown was deleted (or is now another component's): the starting content shows, and the select says so.
  const gone = !!project && !!view?.placement && !chosen;
  useEffect(() => {
    if (gone) setStudioView({ placement: undefined, sample: 'defaults' });
  }, [gone]);

  const controlsRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLSpanElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** Each choice's width as last drawn, in the row or the More panel, so a choice behind More still counts its own. */
  const widths = useRef(new Map<string, number>());
  const moreWidth = useRef(MORE_GUESS);
  /**
   * Text typed in a property's field and not yet applied, by component and property: a field moving between the row
   * and More (the window narrowed) is drawn again in its new place, and takes its text with it.
   */
  const drafts = useRef(new Map<string, string>());
  /** The choice focus was on as the row last changed under it, given back once the row is drawn again (RowFit). */
  const refocus = useRef<string | null>(null);
  /** The choices offered as last drawn, so a reset can tell a choice moved behind More from one that went away. */
  const present = useRef(new Set<string>());
  /** The choices the row keeps; null until the row has been measured (all of them are drawn, then measured). */
  const [inRow, setInRow] = useState<Set<string> | null>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<PanelPlace | null>(null);
  if (!view) return null;
  const shown = studioVariants(def, view, styled);
  const states = studioStates(def, view);
  const sample = chosen
    ? { hint: `The content of the placement on ${chosen.label}, as it is saved; what it takes from elsewhere shows its starting value` }
    : STUDIO_SAMPLES.find((o) => o.value === view.sample);
  // An item state is previewed at a position among the items the content shows (Long copy has more than the design).
  const sampleProps = studioContent(project, def, view);
  const sampleItems = (list: string) => (Array.isArray(sampleProps?.[list]) ? (sampleProps[list] as unknown[]) : undefined);
  // A sample is offered only when it fills some field differently from the starting content; with none, no Sample select.
  const samples = STUDIO_SAMPLES.filter((o) => o.value === 'defaults' || o.value === view.sample || sampleChanges(def, o.value));
  const contentChoices = samples.length + placements.length;
  const contentValue = studioContentValue(view, placements);
  const chooseContent = (value: string) => {
    const patch = studioContentChoice(value, placements);
    if (patch) setStudioView(patch);
  };
  const axes = axesOf(def);
  // The board compares the options of one axis (the first with several to start with); Preview tries one at a time.
  const compared = boardAxes(def);
  // Compare opens on the axis it last showed, while that axis still has options to compare (#5924).
  const compare = compared.find(([axis]) => axis === view.boardWas) ?? compared[0];
  const severalCompared = compared.length > 1;
  const compareName = compare ? compare[1].label || compare[0] : '';
  const stateRows = Object.entries(states).map(([name, value]) => {
    const declared = declaredState(def, name)!;
    const options =
      declared.type === 'boolean'
        ? []
        : declared.type === 'item'
          ? itemStatePositions(def, declared, sampleItems(declared.list), Number(value)).map((o) => ({
              value: String(o.value),
              label: o.label,
              initial: o.value === declared.initial
            }))
          : declared.options.map((o) => ({ ...o, initial: o.value === declared.initial }));
    return { name, value, declared, options };
  });
  // A code component's own settings (a layout mode, a filter, an item ID), tried over the sample: none while a
  // placement's content is shown, which is shown as it is saved.
  const propRows = view.placement ? [] : studioPropSchemas(def);
  const tried = studioProps(def, view);
  // The surroundings taken from the page the studio was opened from: offered against the site's own surface while it
  // has some. Taken in one palette, they show only in it: in the other, the select says why the site's surface shows.
  const around = takenSurround(view);
  const aroundShown = !!studioSurround(view, palette);
  const takenIn = around?.scheme === 'dark' ? 'dark colors' : 'light colors';
  if (!axes.length && !stateRows.length && !propRows.length && contentChoices < 2 && !around) return null;

  const showOption = (axis: string, option: string) => showStudioVariant(def.id, axis, option);
  const showState = (name: string, value: boolean | string | number) => setStudioView({ states: { ...view.states, [name]: value } });
  // A value the preview already shows without it is let go, so the property reads as unchanged.
  const tryProp = (name: string, value: StudioPropValue | undefined) => {
    const props = { ...view.props };
    if (value === undefined || value === studioPropBase(def, view, name)) delete props[name];
    else props[name] = value;
    setStudioView({ props: Object.keys(props).length ? props : undefined });
  };

  /**
   * One preview choice: a control with its name inside it and, once it differs from the design's own, the reset dot
   * every changed value in the editor carries, as the control's last segment, so it plainly belongs to the choice it
   * resets. A click on the name opens a list as a click on its value does. Reset leaves focus on the control or, when
   * the reset took the control away (the last sample that differed), on the next preview choice, More, or Done editing.
   */
  const control = (
    key: string,
    group: Group,
    name: string,
    changed: string | null,
    reset: () => void,
    input: (id: string) => ChoiceControl,
    hint?: string,
    waits?: boolean,
    styledChoice?: boolean
  ): Item => {
    const id = `${uid}-${key}`;
    return {
      key,
      group,
      name,
      changed: !!changed,
      waits,
      node: (
        <div key={key} className={`studio-control${changed ? ' changed' : ''}`} data-studio-item={key}>
          <div className="studio-pick" data-styled={styledChoice || undefined}>
            {/* The choice whose option the Inspector styles: led by the paintbrush Variants marks that option with, the
                whole control edged in the definition hue. */}
            {styledChoice && <Paintbrush className="studio-styled" aria-hidden="true" />}
            <label htmlFor={id} data-label={name} onMouseDown={(e) => openPickerFromLabel(e, id)}>
              {name}
              {styledChoice && <span className="sr-only">, being styled</span>}
            </label>
            <Tooltip state={hint}>{input(id)}</Tooltip>
            {changed && (
              <span className="studio-reset">
                <Tooltip label="Reset" state={changed}>
                  <button
                    type="button"
                    className="reset-dot"
                    aria-label={changed}
                    onClick={(e) => {
                      const band = e.currentTarget.closest('.mode-band');
                      reset();
                      requestAnimationFrame(() => {
                        // The choice itself; behind More now, More; gone (the last sample that differed), the next one.
                        const to =
                          document.getElementById(id) ??
                          (present.current.has(key) ? band?.querySelector<HTMLElement>('.studio-more') : null) ??
                          band?.querySelector<HTMLElement>('.studio-row :is(select, input, textarea, [role="switch"])') ??
                          band?.querySelector<HTMLElement>('.studio-more') ??
                          band?.querySelector<HTMLElement>('.mode-band-done');
                        to?.focus();
                        // Reset in More, the choice may now fit the row and go back to it: More closes behind it.
                        if (to && !to.closest('.studio-more-panel')) setOpen(false);
                      });
                    }}
                  >
                    <RotateCcw aria-hidden="true" />
                  </button>
                </Tooltip>
              </span>
            )}
          </div>
        </div>
      )
    };
  };

  /** An on/off choice: a switch, named by the control's label. */
  const toggle = (id: string, on: boolean, data: Record<string, string>, onChange: (v: boolean) => void) => (
    <button type="button" id={id} className="switch" role="switch" aria-checked={on} onClick={() => onChange(!on)} {...data} />
  );

  const items: Item[] = [];
  if (around)
    items.push(
      control(
        'surround',
        'surround',
        'Surroundings',
        view.surface === 'site' ? `Show it as on ${around.label} again` : null,
        () => setStudioView({ surface: undefined }),
        (id) => (
          <select
            id={id}
            className="select sm"
            data-studio-surround
            value={view.surface === 'site' ? 'site' : 'page'}
            onChange={(e) => setStudioView({ surface: e.target.value === 'site' ? 'site' : undefined })}
          >
            <option value="page">As on {around.label}</option>
            <option value="site">Site default</option>
          </select>
        ),
        view.surface === 'site'
          ? 'The site’s own background, colors and type'
          : aroundShown
            ? `The background, colors and type around it on ${around.label}`
            : `Taken in ${takenIn}: the site’s own background, colors and type show until the canvas shows ${takenIn} again`
      )
    );
  if (contentChoices > 1)
    items.push(
      control(
        'sample',
        'sample',
        'Sample',
        contentValue !== 'defaults' ? 'Show the starting content again' : null,
        () => setStudioView({ sample: 'defaults', placement: undefined }),
        (id) => (
          <select id={id} className="select sm" data-studio-sample value={contentValue} onChange={(e) => chooseContent(e.target.value)}>
            {samples.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
            {placements.length > 0 && (
              <optgroup label="Content of a placement">
                {placements.map((p) => (
                  <option key={p.key} value={placementOption(p)} data-studio-placement={p.key}>
                    {p.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        ),
        sample?.hint
      )
    );
  for (const [axis, a] of axes) {
    const name = a.label || axis;
    // The option Style styles shows here; showing another takes Style back to the base design (showStudioVariant).
    const styling = styledHere?.axis === axis ? a.options[styledHere.variant]?.label : undefined;
    items.push(
      control(
        `axis-${axis}`,
        'variants',
        name,
        shown[axis] !== a.default ? `Show ${a.options[a.default]?.label || a.default}, the ${name} each placement starts on` : null,
        () => showOption(axis, a.default),
        (id) => (
          <select
            id={id}
            className="select sm"
            data-studio-axis={axis}
            value={shown[axis]}
            onChange={(e) => showOption(axis, e.target.value)}
          >
            {Object.entries(a.options).map(([oid, o]) => (
              <option key={oid} value={oid}>
                {marked(o.label || oid, oid === a.default, oid === shown[axis], 'starts here')}
              </option>
            ))}
          </select>
        ),
        styling ? `Styling ${styling}. Showing another option styles the base design again` : undefined,
        undefined,
        !!styling
      )
    );
  }
  if (compare)
    items.push({
      key: 'compare',
      group: 'variants',
      name: 'Compare',
      changed: false,
      pinned: true,
      node: (
        <div key="compare" className="studio-control" data-studio-item="compare">
          <Tooltip
            state={
              view.board
                ? 'Back to the one option on the canvas. Esc also closes the board'
                : severalCompared
                  ? 'Compare the options of a variant at this width, with this content'
                  : `Compare ${compareName} options at this width, with this content`
            }
          >
            <button
              type="button"
              className="btn btn-sm studio-board-open"
              data-studio-board-open
              aria-pressed={!!view.board}
              disabled={editMode !== 'edit'}
              onClick={() => (view.board ? setStudioView({ board: undefined }) : openStudioBoard(compare[0]))}
            >
              <Columns3 aria-hidden="true" />
              Compare
            </button>
          </Tooltip>
        </div>
      )
    });
  for (const [name, schema] of propRows) {
    const label = schema.label || name;
    const changed = Object.hasOwn(tried, name);
    const base = studioPropBase(def, view, name);
    const value = changed ? tried[name] : base;
    items.push(
      control(
        `prop-${name}`,
        'props',
        label,
        changed ? `Show ${label} ${view.sample === 'defaults' ? 'at its starting value' : 'as the sample fills it'}` : null,
        () => tryProp(name, undefined),
        // A value tried under another sample that this one already shows is still held: committing lets it go.
        // Keyed by the component, so text typed for one is never applied to the next one opened.
        (id) => (
          <PropInput
            key={def.id}
            id={id}
            name={name}
            drafts={drafts.current}
            draftKey={`${def.id}:${name}`}
            schema={schema}
            value={value}
            held={!changed && !!view.props && Object.hasOwn(view.props, name)}
            onChange={(v) => tryProp(name, v)}
            toggle={toggle}
          />
        ),
        schema.description,
        schema.type === 'string' && !!schema.multiline && schema.format !== 'date'
      )
    );
  }
  for (const { name, value, declared, options } of stateRows) {
    const label = declared.label || name;
    const start = declared.type === 'boolean' ? (declared.initial ? 'On' : 'Off') : options.find((o) => o.initial)?.label;
    const parse = (v: string) => (declared.type === 'item' ? Number(v) : v);
    items.push(
      control(
        `state-${name}`,
        'states',
        label,
        value !== declared.initial ? `Show ${label} where visitors start${start ? `, ${start}` : ''}` : null,
        () => showState(name, declared.initial),
        (id) =>
          declared.type === 'boolean' ? (
            toggle(id, value === true, { 'data-studio-state': name }, (v) => showState(name, v))
          ) : (
            <select
              id={id}
              className="select sm"
              data-studio-state={name}
              value={String(value)}
              onChange={(e) => showState(name, parse(e.target.value))}
            >
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {marked(o.label || o.value, o.initial, o.value === String(value), 'at start')}
                </option>
              ))}
            </select>
          )
      )
    );
  }

  present.current = new Set(items.map((it) => it.key));
  const row = inRow ? items.filter((it) => inRow.has(it.key)) : items;
  const behind = inRow ? items.filter((it) => !inRow.has(it.key)) : [];
  const behindChanged = behind.filter((it) => it.changed).length;
  // A panel left open as the window widened until everything fit is closed, so it does not come back by itself.
  if (open && inRow && !behind.length) setOpen(false);
  const panelOpen = open && behind.length > 0;
  const panelId = `${uid}-more`;

  return (
    <>
      <div
        className="studio-controls"
        ref={controlsRef}
        role="group"
        aria-label="Preview only. The design and where visitors start stay as they are."
      >
        <span className="studio-caption" ref={captionRef} aria-hidden="true">
          Preview only
        </span>
        <div className="studio-row">{groups(row, true)}</div>
        {behind.length > 0 && (
          <Tooltip state={behind.map((it) => it.name).join(', ')}>
            <button
              type="button"
              ref={moreRef}
              className={`btn btn-sm studio-more${behindChanged ? ' changed' : ''}`}
              aria-expanded={panelOpen}
              aria-controls={panelId}
              onClick={() => setOpen((o) => !o)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && panelOpen) {
                  e.preventDefault();
                  e.stopPropagation();
                  setOpen(false);
                }
              }}
              // Focus moving back past More (Shift+Tab) or anywhere but its panel closes the panel.
              onBlur={(e) => {
                const to = e.relatedTarget as Node | null;
                if (panelOpen && to && !panelRef.current?.contains(to)) setOpen(false);
              }}
            >
              {behindChanged > 0 && <span className="studio-more-dot" aria-hidden="true" />}
              {behind.length} more<span className="sr-only"> preview {behind.length === 1 ? 'choice' : 'choices'}</span>
              {behindChanged > 0 && <span className="studio-more-changed">({behindChanged} changed)</span>}
              <ChevronDown aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
      {panelOpen && (
        <MorePanel
          id={panelId}
          panelRef={panelRef}
          moreRef={moreRef}
          at={at}
          onClose={(focusMore) => {
            setOpen(false);
            if (focusMore) moreRef.current?.focus();
          }}
        >
          {groups(behind, false)}
        </MorePanel>
      )}
      <RowFit
        items={items}
        controls={controlsRef}
        caption={captionRef}
        more={moreRef}
        panel={panelRef}
        widths={widths.current}
        moreWidth={moreWidth}
        inRow={inRow}
        setInRow={setInRow}
        open={panelOpen}
        at={at}
        setAt={setAt}
        refocus={refocus}
        focusOf={(key) =>
          (key === 'more'
            ? null
            : key === 'compare'
              ? controlsRef.current?.querySelector<HTMLElement>('[data-studio-board-open]')
              : document.getElementById(`${uid}-${key}`)) ?? moreRef.current
        }
      />
    </>
  );
}

/** Choices laid out by kind: in the row, groups with a hairline between them; in the More panel, under quiet headings. */
function groups(items: Item[], inRow: boolean): ReactNode {
  const runs: Item[][] = [];
  for (const it of items) {
    const last = runs[runs.length - 1];
    if (last && last[0].group === it.group) last.push(it);
    else runs.push([it]);
  }
  return runs.map((run) => (
    <div key={run[0].group} className="studio-group" role="group" aria-label={GROUP_LABEL[run[0].group]}>
      {!inRow && (
        <span className="studio-more-heading" aria-hidden="true">
          {GROUP_HEADING[run[0].group]}
        </span>
      )}
      {run.map((it) => it.node)}
    </div>
  ));
}

/**
 * Measures the row after every render (a value shown changes a control's width, the band its room) and keeps in it the
 * choices that fit; the rest go behind More. Also places the More panel under its button while it is open.
 */
function RowFit({
  items,
  controls,
  caption,
  more,
  panel,
  widths,
  moreWidth,
  inRow,
  setInRow,
  open,
  at,
  setAt,
  refocus,
  focusOf
}: {
  items: Item[];
  controls: React.RefObject<HTMLDivElement | null>;
  caption: React.RefObject<HTMLSpanElement | null>;
  more: React.RefObject<HTMLButtonElement | null>;
  panel: React.RefObject<HTMLDivElement | null>;
  widths: Map<string, number>;
  moreWidth: React.RefObject<number>;
  inRow: Set<string> | null;
  setInRow: (s: Set<string>) => void;
  open: boolean;
  at: PanelPlace | null;
  setAt: (at: PanelPlace | null) => void;
  refocus: React.RefObject<string | null>;
  focusOf: (key: string) => HTMLElement | null | undefined;
}) {
  // The band's width changes with the window and the panels beside the canvas, the panel's room with the window's
  // height: measured again each time.
  const [, bump] = useState(0);
  useLayoutEffect(() => {
    const el = controls.current;
    if (!el) return;
    const again = () => bump((n) => n + 1);
    const ro = new ResizeObserver(again);
    ro.observe(el);
    // The window's height alone (the More panel's room below it) leaves the row as it is.
    window.addEventListener('resize', again);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', again);
    };
  }, [controls]);
  useLayoutEffect(() => {
    const el = controls.current;
    if (!el) return;
    for (const node of [el, panel.current]) {
      node
        ?.querySelectorAll<HTMLElement>('[data-studio-item]')
        .forEach((c) => widths.set(c.dataset.studioItem!, c.getBoundingClientRect().width));
    }
    const style = getComputedStyle(el);
    const gap = parseFloat(style.columnGap) || 0;
    if (more.current) moreWidth.current = more.current.getBoundingClientRect().width + gap;
    const room =
      el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (caption.current?.offsetWidth ?? 0) - gap;
    // The row was drawn again with the choice focus was on gone from where it was: focus follows it (into the row or
    // the open panel), or goes to More, which now holds it; More gone, to the first choice it gave back.
    if (refocus.current) {
      const key = refocus.current;
      refocus.current = null;
      if (!document.activeElement || document.activeElement === document.body) focusOf(key)?.focus();
    }
    const next = rowChoices(items, widths, room, moreWidth.current);
    if (!inRow || next.size !== inRow.size || [...next].some((k) => !inRow.has(k))) {
      const a = document.activeElement as HTMLElement | null;
      if (a && (el.contains(a) || panel.current?.contains(a))) {
        // On More, or on the panel itself (a click between its controls): More's, which may itself be going.
        const key = a === more.current || a === panel.current ? 'more' : a.closest<HTMLElement>('[data-studio-item]')?.dataset.studioItem;
        const back = items.find((it) => inRow && !inRow.has(it.key) && next.has(it.key))?.key;
        refocus.current = key === 'more' ? (items.some((it) => !next.has(it.key)) ? 'more' : (back ?? null)) : (key ?? null);
      }
      setInRow(next);
    }
    if (open && more.current && panel.current) {
      const band = el.closest<HTMLElement>('.mode-band');
      if (band) {
        const b = band.getBoundingClientRect();
        const m = more.current.getBoundingClientRect();
        const w = panel.current.offsetWidth;
        // Under More, from its left edge; from its right edge when that would run past the band.
        const left = m.left - b.left + w > b.width - 8 ? m.right - b.left - w : m.left - b.left;
        // No taller than the window below it; what does not fit scrolls inside it.
        const place = {
          left: Math.round(Math.max(8, left)),
          top: Math.round(m.bottom - b.top + 6),
          maxHeight: Math.max(120, Math.round(window.innerHeight - m.bottom - 6 - 12))
        };
        if (place.left !== at?.left || place.top !== at?.top || place.maxHeight !== at?.maxHeight) setAt(place);
      }
    } else if (at) setAt(null);
  });
  return null;
}

/**
 * The choices the row has no room for, under More: a disclosure over the canvas, closed by Escape (focus back on More),
 * a click outside it, or focus moving on past it. Escape is its own here: it never reaches the editor, where it would
 * leave the component.
 */
function MorePanel({
  id,
  panelRef,
  moreRef,
  at,
  onClose,
  children
}: {
  id: string;
  panelRef: React.RefObject<HTMLDivElement | null>;
  moreRef: React.RefObject<HTMLButtonElement | null>;
  at: PanelPlace | null;
  onClose: (focusMore: boolean) => void;
  children: ReactNode;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const inside = (n: Node | null) => !!n && (!!panelRef.current?.contains(n) || !!moreRef.current?.contains(n));
    // A click outside closes it. Focus in it then goes where the click put it, or back to More when the click landed
    // on something that takes no focus (the "Preview only" caption, the band's tint), never to the document.
    const outside = (e: PointerEvent) => {
      if (inside(e.target as Node | null)) return;
      const held = !!panelRef.current?.contains(document.activeElement);
      close.current(false);
      if (held)
        requestAnimationFrame(() => {
          if (!document.activeElement || document.activeElement === document.body) moreRef.current?.focus();
        });
    };
    // Focus going anywhere else, by any route, closes it too.
    const moved = (e: FocusEvent) => {
      if (!inside(e.target as Node | null)) close.current(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', moved);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', moved);
    };
  }, [panelRef, moreRef]);
  return (
    <div
      id={id}
      ref={panelRef}
      className="studio-more-panel"
      role="group"
      aria-label="More preview choices"
      // A click on its headings or between its controls keeps focus in it, where Escape still closes it, rather than
      // dropping it to the document, where Escape would leave the component.
      tabIndex={-1}
      style={at ? { left: at.left, top: at.top, maxHeight: at.maxHeight } : { visibility: 'hidden' }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        close.current(true);
      }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (to && !e.currentTarget.contains(to) && !moreRef.current?.contains(to)) close.current(false);
      }}
    >
      {children}
    </div>
  );
}

/**
 * A preview value for one property: a choice as a select (its starting value marked "(default)" in the open list), a
 * switch as a switch, a number or text as a field that applies on Enter (Cmd or Ctrl+Enter for text over several
 * lines) or on leaving it, Escape putting back what it shows. A value the property would refuse (past its limits, a
 * required one left empty, a date not written YYYY-MM-DD) is not applied and the field goes back to what the preview
 * shows.
 */
function PropInput({
  id,
  name,
  drafts,
  draftKey,
  schema,
  value,
  held,
  onChange,
  toggle
}: {
  id: string;
  name: string;
  drafts: Map<string, string>;
  draftKey: string;
  schema: StudioPropSchema;
  value: unknown;
  held: boolean;
  onChange: (v: StudioPropValue) => void;
  toggle: (id: string, on: boolean, data: Record<string, string>, onChange: (v: boolean) => void) => ChoiceControl;
}) {
  if (schema.type === 'boolean') return toggle(id, value === true || value === 'true', { 'data-studio-prop': name }, onChange);
  if (schema.type === 'enum') {
    // A required choice is never offered empty, which the preview would refuse.
    const options = schema.options.filter((o) => studioPropFits(schema, o.value) || o.value === String(value));
    return (
      <select id={id} className="select sm" data-studio-prop={name} value={String(value)} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {marked(o.label || o.value, o.value === String(schema.default), o.value === String(value), 'default')}
          </option>
        ))}
      </select>
    );
  }
  return (
    <PropField
      id={id}
      name={name}
      drafts={drafts}
      draftKey={draftKey}
      schema={schema}
      value={value == null ? '' : String(value)}
      held={held}
      onChange={onChange}
    />
  );
}

function PropField({
  id,
  name,
  drafts,
  draftKey,
  schema,
  value,
  held,
  onChange
}: {
  id: string;
  name: string;
  drafts: Map<string, string>;
  draftKey: string;
  schema: StudioPropSchema & { type: 'string' | 'number' };
  value: string;
  held: boolean;
  onChange: (v: StudioPropValue) => void;
}) {
  // Text typed before the field moved (between the row and More) is taken up again where it is now drawn.
  const [draft, setDraft] = useState(() => drafts.get(draftKey) ?? value);
  // Whether the author has typed in the field since it last showed what the preview shows.
  const typed = useRef(drafts.has(draftKey));
  // What the preview shows changed from elsewhere (a reset, another sample): the field shows it, unless the author has
  // typed in it, whose text is kept to apply over the new value.
  useEffect(() => {
    if (!typed.current) setDraft(value);
  }, [value]);
  const revert = (field: HTMLInputElement | HTMLTextAreaElement) => {
    typed.current = false;
    drafts.delete(draftKey);
    // A half-typed date reads as empty, so the draft may not change: the field itself is cleared of it too.
    field.value = value;
    setDraft(value);
  };
  /** Apply what was typed; with Enter (`asked`), also let go of a value held from another sample that this one shows. */
  const commit = (field: HTMLInputElement | HTMLTextAreaElement, asked: boolean) => {
    // A date half typed reads as empty: it is put back, never taken as clearing the date.
    if ('validity' in field && field.validity.badInput) return revert(field);
    if (!typed.current && !(asked && held)) return;
    typed.current = false;
    drafts.delete(draftKey);
    const next = schema.type === 'number' ? (draft.trim() === '' ? NaN : Number(draft)) : draft;
    if (!studioPropFits(schema, next)) return revert(field);
    if (String(next) !== value || held) onChange(next);
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      commit(e.currentTarget, true);
    } else if (e.key === 'Escape' && typed.current) {
      // Escape puts back what was typed; with nothing typed it goes on to close what the field sits in (More).
      e.stopPropagation();
      revert(e.currentTarget);
    }
  };
  const number = schema.type === 'number';
  // A date is one date, whatever else its schema says.
  const multiline = schema.type === 'string' && !!schema.multiline && schema.format !== 'date';
  const common = {
    id,
    'data-studio-prop': name,
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      typed.current = true;
      drafts.set(draftKey, e.target.value);
      setDraft(e.target.value);
    },
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => commit(e.currentTarget, false),
    onKeyDown: keys
  };
  if (multiline) return <textarea {...common} className="textarea sm studio-prop-input" rows={2} maxLength={schema.maxLength} />;
  return (
    <input
      {...common}
      className="input sm studio-prop-input"
      type={number ? 'number' : schema.type === 'string' && schema.format === 'date' ? 'date' : 'text'}
      {...(schema.type === 'number' ? { min: schema.min, max: schema.max, step: schema.step ?? 'any' } : { maxLength: schema.maxLength })}
    />
  );
}
