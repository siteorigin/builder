import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, X } from 'lucide-react';
import { SCRIM_PRESETS } from '@shared/scrim-color';
import type {
  BackgroundImageLayer,
  BackgroundImageValue,
  BackgroundLayer,
  ResponsiveScope,
  StyleScope,
  StyleValue,
  TokenDef
} from '@shared/types';
import {
  BACKGROUND_SIZES,
  DEFAULT_CLIP,
  DEFAULT_ORIGIN,
  MAX_BACKGROUND_LAYERS,
  TILE_SIZE,
  backgroundImageError,
  backgroundLayerError,
  canonicalBackgroundImage,
  defaultRepeat,
  isBackgroundImageValue,
  switchLayerType,
  type LayerType
} from '@shared/background-image';
import { isScrim, linkOf, scrimVars, tokenVar } from '@shared/styles';
import { ColorPick, type ColorPreset } from '../components/ColorPick';
import { GradientEditor, type GradientHandle } from '../components/GradientEditor';
import { GRADIENT_KINDS, parseGradient } from '@shared/gradient';
import { ColorTextInput } from '../components/ColorTextInput';
import { normalizeColorText } from '@shared/color-names';
import { assetUrl } from '@shared/model';
import { selectedRatio, useOverlay, useStore } from '../store';
import { DraftInput } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { FocusEditor } from './FocusEditor';
import { ImageEditor } from './PropEditors';

type Size = Exclude<ResponsiveScope, 'base'>;

const TYPE_NAMES: Record<LayerType, string> = { image: 'Picture', gradient: 'Gradient', color: 'Color' };
const REPEATS: Array<{ value: NonNullable<BackgroundImageLayer['repeat']>; label: string }> = [
  { value: 'repeat', label: 'Both ways' },
  { value: 'repeat-x', label: 'Across' },
  { value: 'repeat-y', label: 'Down' },
  { value: 'no-repeat', label: 'Once' }
];
const BOXES: Array<{ value: NonNullable<BackgroundLayer['origin']>; label: string }> = [
  { value: 'border-box', label: 'Whole box' },
  { value: 'padding-box', label: 'Inside the border' },
  { value: 'content-box', label: 'Content only' }
];
/** What a new colour or gradient layer starts as: a darkening a picture under it is read through. */
const START_COLOR = SCRIM_PRESETS[0].value;
const START_GRADIENT = SCRIM_PRESETS.find((p) => /gradient\(/.test(p.value))!.value;

/** Why typed text can't be a layer's colour or gradient, or null when it can. */
const COLOR_REFUSED =
  'A color layer is one color, such as #00000080, rgba(0, 0, 0, 0.5) or oklch(0.2 0 0 / 0.5), or a site color such as color-mix(in srgb, var(--so-color-background) 75%, transparent).';
const GRADIENT_REFUSED =
  'A gradient layer is one linear-, radial- or conic-gradient() of colors (repeating or not), such as linear-gradient(to bottom, transparent, rgba(0, 0, 0, 0.6)); a color may be a site color such as var(--so-color-primary).';
const paintProblem = (type: 'gradient' | 'color') => (text: string) =>
  backgroundLayerError(
    type === 'gradient' ? { type, gradient: normalizeColorText(text) } : { type, color: normalizeColorText(text) },
    isScrim
  )
    ? { message: type === 'gradient' ? GRADIENT_REFUSED : COLOR_REFUSED }
    : null;

/**
 * Which layer of a stack was open, and which stop of each gradient was chosen, by element and control (#5952): a stack
 * shown again (another screen size chosen, the element selected again) opens where it was left. By place in the stack.
 */
const remembered = new Map<string, { layer?: number | null; stops: Record<number, number> }>();
const REMEMBER_AT_MOST = 40;
function remember(key: string, change: (was: { layer?: number | null; stops: Record<number, number> }) => void) {
  const was = remembered.get(key) ?? { stops: {} };
  change(was);
  remembered.delete(key);
  remembered.set(key, was);
  if (remembered.size > REMEMBER_AT_MOST) remembered.delete(remembered.keys().next().value!);
}

/**
 * Keep what is remembered with its layer when the stack's order changes (#5952): `to` gives each place's new place, or
 * null for a layer that is gone.
 */
function remap(key: string, to: (at: number) => number | null) {
  const was = remembered.get(key);
  if (!was) return;
  const layer = typeof was.layer === 'number' ? to(was.layer) : was.layer;
  const stops: Record<number, number> = {};
  for (const [at, stop] of Object.entries(was.stops)) {
    const next = to(Number(at));
    if (next !== null) stops[next] = stop;
  }
  remembered.set(key, { layer, stops });
}

/** How a picture fills its box, said after its name in a closed layer, when it doesn't simply fill it. */
const FILL_WORDS: Record<string, string> = { contain: 'shown whole', tile: 'at its own size' };

/** A typed tile width, with or without "px": undefined for an empty field, NaN for anything but a whole number. */
const readTileWidth = (text: string) => {
  const t = text.trim();
  return t === '' ? undefined : /^\d+(\s*px)?$/i.test(t) ? parseInt(t, 10) : NaN;
};

/** Why a typed tile width can't be saved, or null when it can. */
function tileWidthProblem(text: string): { message: string } | null {
  const n = readTileWidth(text);
  return n === undefined || (n >= TILE_SIZE.min && n <= TILE_SIZE.max)
    ? null
    : { message: `A tile width is a whole number of pixels from ${TILE_SIZE.min} to ${TILE_SIZE.max}, or empty for Automatic.` };
}

/** One tile's width, typed: emptied, the tile takes its own size again. Refused text stays, with the reason under it. */
function TileWidthInput({
  id,
  className,
  value,
  ariaLabel,
  onSave
}: {
  id: string;
  className: string;
  value: number | undefined;
  ariaLabel: string;
  onSave: (width: number | undefined) => unknown;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  return (
    <div className="style-media-field">
      <DraftInput
        id={id}
        className={className}
        value={value === undefined ? '' : String(value)}
        placeholder="Automatic"
        ariaLabel={ariaLabel}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? problemId : undefined}
        check={tileWidthProblem}
        onProblem={(p) => setProblem(p?.message ?? null)}
        onCommit={(t) => (tileWidthProblem(t) ? false : onSave(readTileWidth(t)))}
      />
      {problem && (
        <div className="field-error style-media-error" id={problemId} role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
    </div>
  );
}

/** How background layers read in the panel: each layer's kind, top first. */
export function describeBackgroundImage(v: StyleValue | undefined): string {
  if (!isBackgroundImageValue(v)) return '';
  if (!v.layers.length) return 'None';
  return v.layers.map((l, i) => (i === 0 ? TYPE_NAMES[l.type] : TYPE_NAMES[l.type].toLowerCase())).join(', ');
}

/** An overlay as a background layer: a gradient as it is, a colour as a flat gradient, so it can sit over another layer. */
const overlayLayer = (scrim: string) => (/gradient\(/i.test(scrim) ? scrim : `linear-gradient(${scrim}, ${scrim})`);

/** The colour a site colour paints, its links followed; undefined for one the site doesn't have (or a loop of links). */
function siteColor(tokens: TokenDef[], id: string): string | undefined {
  const seen = new Set<string>();
  for (let cur: string | null = id; cur && !seen.has(cur);) {
    seen.add(cur);
    const t = tokens.find((x) => x.id === cur);
    if (!t || t.group !== 'color') return undefined;
    if (typeof t.value === 'string') return t.value;
    cur = linkOf(t.value, 'color');
  }
  return undefined;
}

/**
 * A colour or gradient as the panel paints it: each site colour it names written out as the light palette has it,
 * since the site's variables are not defined in the editor. Undefined for one naming a colour the site doesn't have.
 */
export function overlayPaint(scrim: string, tokens: TokenDef[]): string | undefined {
  const colors = new Map(tokens.flatMap((t) => (t.group === 'color' ? [[tokenVar(t.id), t.id] as const] : [])));
  let out = scrim;
  for (const name of scrimVars(scrim)) {
    const id = colors.get(name);
    const color = id === undefined ? undefined : siteColor(tokens, id);
    if (color === undefined) return undefined;
    out = out.replace(new RegExp(`var\\(\\s*${name}\\s*\\)`, 'g'), color);
  }
  return out;
}

/** A colour or gradient layer as the panel paints it (see overlayPaint), or undefined when it can't be painted here. */
const layerPaint = (l: BackgroundLayer, tokens: TokenDef[]) => {
  if (l.type === 'image') return undefined;
  const text = l.type === 'gradient' ? l.gradient : l.color;
  return typeof text === 'string' && isScrim(text.trim()) ? overlayPaint(text.trim(), tokens) : undefined;
};

/**
 * The Background layers control, across the whole row (#4602): the stack, top layer first, each with a thumbnail (a
 * picture from the library, or a colour or gradient as it paints, its site colours written out), its kind, and actions
 * to move it up or down or remove it; then its own fields. A picture fills the box (and keeps a point in view), shows
 * whole, or keeps its own size, repeating as set, and can stay put as the page scrolls; a colour or gradient is typed
 * or picked. Each layer can be placed in and cut to another box. Changing a layer's kind keeps only where it is placed
 * and cut. Layers showing through from elsewhere show here, quietly, and the first change saves layers of their own.
 * Each change is one edit of the whole stack; removing the last layer removes it here, or, where something beneath
 * would show again, keeps an empty stack.
 */
export function BackgroundImageControl({
  label,
  value: raw,
  under,
  underFrom,
  resets,
  clears,
  describedBy,
  scope,
  size,
  tokens,
  previewed,
  revealKey = '',
  onPreview,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  underText: string;
  /** What shows when nothing is set here (from All sizes, Default or the design), and where it comes from. */
  under?: StyleValue;
  underFrom?: string;
  /** Whether the row's Reset takes this size's own layers away, so the ones beneath show again. */
  resets?: boolean;
  /** Removing the last layer removes the rule: for a resting rule with nothing beneath it. */
  clears: boolean;
  describedBy?: string;
  /**
   * Each step of a drag (a gradient's stops, angle or opacity, a picture's focus), as the whole stack with that one layer
   * changed, so the canvas can show it before anything is saved; null when the drag ends unsaved (let go where it
   * began, Escape). A drag that saves calls onSet first, then null, which leaves the step to its save.
   */
  onPreview?: (value: unknown | null) => void;
  scope: StyleScope;
  /** The size whose crop the focus shows: the one being edited, or the previewed one under All sizes. */
  size: Size;
  /** The site's styles, for the colours a layer can follow. */
  tokens: TokenDef[];
  /** Whether the canvas shows this value at that size, so the box's shape can be measured there. */
  previewed: boolean;
  /**
   * The element's own styles, or anything else only the author changes: a picture's crop that starts just after it
   * changes brings its focus into view, where one that starts as the canvas measures the box does not (#6468).
   */
  revealKey?: string;
  /** May return the change's promise, settling to the result (with the revision it made), or null when refused. */
  onSet: (v: StyleValue | null, expectedRevision?: number) => unknown;
}) {
  const state = useStore((s) => s.snapshot?.state);
  const runtime = useStore((s) => s.runtime);
  const boxRatio = useOverlay(selectedRatio);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus());
  /** The first control of a layer's settings that Tab would reach: a group of choices by its chosen one. */
  const focusSettings = (key: number) =>
    requestAnimationFrame(() => {
      const body = root.current?.querySelector(`[data-layer-body="${key}"]`);
      const all = body?.querySelectorAll<HTMLElement>('input, select, textarea, button, [tabindex]') ?? [];
      [...all]
        .find((el) => el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.matches(':disabled, [aria-disabled="true"]'))
        ?.focus();
    });

  // What was sent and has not come back as the saved value yet, oldest first ('' for the rule removed): the next
  // change is made to the newest, so two made before the first save lands both hold (as FilterControl does).
  const saved = raw === undefined ? '' : JSON.stringify(raw);
  const sent = useRef<string[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  // A key per layer, moved with it, so what is being typed or picked in one stays with it through a reorder or removal.
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  const source = saved || JSON.stringify(under ?? null);
  const seen = useRef(source);
  if (seen.current !== source) {
    seen.current = source;
    if (!sent.current.includes(saved)) keys.current = [];
  }
  useEffect(() => {
    const at = sent.current.indexOf(saved);
    sent.current = at < 0 ? [] : sent.current.slice(at + 1);
    setPending(sent.current.at(-1) ?? null);
  }, [saved]);

  const shown: unknown = pending === null ? (raw ?? under) : pending === '' ? under : JSON.parse(pending);
  const layers: BackgroundLayer[] = isBackgroundImageValue(shown) ? shown.layers : [];
  const latest = useRef(layers);
  latest.current = layers;
  // Nothing of its own here: the layers shown come from elsewhere.
  const draft = pending === null ? raw === undefined : pending === '';
  while (keys.current.length < layers.length) keys.current.push(nextKey.current++);
  keys.current.length = layers.length;

  // A picture being chosen for a layer (by its key) or for a new one ('new'): nothing is saved until one is chosen.
  const [choosing, setChoosingState] = useState<number | 'new' | null>(null);
  // Each layer's pictures asked for, counted: a picker that answers after what it was opened for was given up (its
  // choice cancelled or started again, the layer turned another kind) is told apart by the count it was opened at.
  // Per layer, so starting a choice on one never drops a picture on its way to another.
  const asked = useRef(new Map<number | 'new', number>());
  const askedOf = (key: number | 'new') => asked.current.get(key) ?? 0;
  const bump = (key: number | 'new') => asked.current.set(key, askedOf(key) + 1);
  const setChoosing = (next: number | 'new' | null) => {
    if (choosing !== null) bump(choosing);
    if (next !== null) bump(next);
    setChoosingState(next);
  };
  // A gradient being dragged in its picker, by layer key: shown on the thumbnails before it is saved.
  const [live, setLive] = useState<{ key: number; css: string } | null>(null);
  // The layer open for editing, by key; the others show as one line each. Undefined until one is opened or closed here:
  // the one open when this stack was last shown, by place, else the top one.
  const selection = useStore((s) => s.selection);
  const memory = `${JSON.stringify(selection)}|${label}`;
  const [opened, setOpened] = useState<number | null | undefined>(undefined);
  const gradient = useRef<GradientHandle>(null);
  // A drag's steps shown on the canvas (#5952), as the whole stack with that one layer changed. The gradient editor lets
  // go of its step just before it saves, so taking the step off waits a moment: a save that follows hands the canvas
  // over to itself, and only a drag called off goes back to what is saved.
  const ending = useRef(0);
  const step = (key: number, change: (l: BackgroundLayer) => BackgroundLayer) => {
    const at = keys.current.indexOf(key);
    if (at < 0 || !onPreview) return;
    ending.current++;
    onPreview({ layers: latest.current.map((l, i) => (i === at ? change(l) : l)) });
  };
  const endStep = (saved: boolean) => {
    if (!onPreview) return;
    const mine = ++ending.current;
    if (saved) return onPreview(null);
    queueMicrotask(() => mine === ending.current && onPreview(null));
  };

  if (!state) return null;
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  const ratio = previewed ? boxRatio : null;
  // What a setting changed here reads as: tinted when this value holds it, quiet when it shows through.
  const mark = draft ? ' is-inherited' : ' is-set';

  // Colours picked whose saves are still waiting for the one before them (see ColorPick), by layer: any change made
  // meanwhile takes them along, so none is written over or lost (as FilterControl does).
  const picked = useRef(new Map<number, string>());

  // `restructured`: layers were added, moved or removed, so a refusal leaves no layer's key known to be its own.
  const save = (changed: BackgroundLayer[], restructured = false, expectedRevision?: number) => {
    const next = changed.map((l, i) => {
      const color = picked.current.get(keys.current[i]);
      if (color === undefined) return l;
      return l.type === 'color' ? { ...l, color } : l.type === 'gradient' ? { ...l, gradient: color } : l;
    });
    picked.current.clear();
    latest.current = next;
    const stack: BackgroundImageValue | null =
      !next.length && clears
        ? null
        : // A layer a hand-edited document holds wrong is left for the project to refuse, not tidied.
          backgroundImageError({ layers: next }, isScrim)
          ? { layers: next }
          : canonicalBackgroundImage({ layers: next });
    const text = stack ? JSON.stringify(stack) : '';
    sent.current.push(text);
    setPending(text);
    const refused = () => {
      const at = sent.current.indexOf(text);
      if (at < 0) return;
      sent.current.splice(at, 1);
      if (restructured) keys.current = [];
      setPending(sent.current.at(-1) ?? null);
    };
    const result = onSet(stack, expectedRevision);
    void Promise.resolve(result).then((r) => (r === null || r === false ? refused() : undefined), refused);
    return result;
  };
  // By key, read when the change is made: a field can commit after its layer has moved, changed kind or gone. A late
  // change made for one kind of layer never lands on another kind.
  const change = (key: number, type: LayerType, patch: Partial<Record<string, unknown>>, expectedRevision?: number) => {
    const at = keys.current.indexOf(key);
    const layer = latest.current[at];
    if (!layer || layer.type !== type) return false;
    // A colour set here supersedes one still waiting to be saved for the same layer.
    if ('color' in patch) picked.current.delete(key);
    const next = { ...layer, ...patch } as BackgroundLayer;
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete (next as Record<string, unknown>)[k];
    if (backgroundLayerError(next, isScrim)) return false;
    if (JSON.stringify(next) === JSON.stringify(layer)) return;
    return save(
      latest.current.map((l, i) => (i === at ? next : l)),
      false,
      expectedRevision
    );
  };
  const replace = (key: number, next: BackgroundLayer) => {
    const at = keys.current.indexOf(key);
    if (at < 0) return false;
    return save(latest.current.map((l, i) => (i === at ? next : l)));
  };
  const move = (key: number, by: -1 | 1) => {
    const at = keys.current.indexOf(key);
    const to = at + by;
    if (at < 0 || to < 0 || to >= latest.current.length) return;
    const next = [...latest.current];
    [next[at], next[to]] = [next[to], next[at]];
    [keys.current[at], keys.current[to]] = [keys.current[to], keys.current[at]];
    remap(memory, (i) => (i === at ? to : i === to ? at : i));
    save(next, true);
    focus(`[data-layer="${key}"] [data-move="${by < 0 ? 'up' : 'down'}"]`);
  };
  const remove = (key: number) => {
    const at = keys.current.indexOf(key);
    if (at < 0) return;
    const next = latest.current.filter((_, i) => i !== at);
    keys.current.splice(at, 1);
    remap(memory, (i) => (i === at ? null : i > at ? i - 1 : i));
    const after = keys.current[Math.min(at, keys.current.length - 1)];
    if (choosing === key) setChoosing(null);
    save(next, true);
    focus(after === undefined ? '[data-layer-add]' : `[data-layer="${after}"] [data-remove]`);
  };
  // A new colour or gradient goes on top, over what is there; a new picture at the bottom, under the overlays.
  const add = (type: LayerType) => {
    if (type === 'image') {
      setChoosing('new');
      focus('[data-layer="new"] .insp-image button');
      return;
    }
    const layer: BackgroundLayer = type === 'gradient' ? { type, gradient: START_GRADIENT } : { type, color: START_COLOR };
    keys.current.unshift(nextKey.current++);
    remap(memory, (i) => i + 1);
    open(keys.current[0]);
    save([layer, ...latest.current], true);
    // Into what the new layer is for: a gradient's first stop, a colour's swatch.
    focus(`[data-layer-body="${keys.current[0]}"] ${type === 'gradient' ? '.gradient-stop.chosen' : '[data-color-pick]'}`);
  };
  // Another kind keeps where the layer is placed and cut, and nothing else; a picture is saved once it is chosen.
  const retype = (key: number, type: LayerType) => {
    const at = keys.current.indexOf(key);
    const layer = latest.current[at];
    // Any picture asked for before (a replacement on its way too) is for what the layer was.
    bump(key);
    // Its own kind chosen again while a picture is being picked for it: the pick is given up.
    if (layer?.type === type && choosing === key) setChoosing(null);
    if (!layer || layer.type === type) return;
    if (type === 'image') {
      setChoosing(key);
      return;
    }
    if (choosing === key) setChoosing(null);
    // A colour turned gradient fades from it; a gradient turned colour takes its first colour where it can.
    const from = layer.type === 'color' ? (picked.current.get(key) ?? layer.color) : layer.type === 'gradient' ? layer.gradient : '';
    picked.current.delete(key);
    const faded = `linear-gradient(to bottom, ${from}, transparent)`;
    const payload =
      type === 'gradient'
        ? {
            gradient:
              layer.type === 'color' && isScrim(from) && !backgroundLayerError({ type: 'gradient', gradient: faded }, isScrim)
                ? faded
                : START_GRADIENT
          }
        : { color: START_COLOR };
    replace(key, switchLayerType(layer, type, payload));
  };
  // `opened`: the choice the picker was opened for; `picking`: a picture not chosen yet, rather than one replaced.
  const chosen = (key: number | 'new', assetId: string | null, opened: number, picking: boolean) => {
    // A picture that comes back after its choice was given up (Cancel, the layer's kind changed, another choice) is
    // not taken, and leaves the choice under way alone.
    if (opened !== askedOf(key)) return;
    if (picking) setChoosing(null);
    if (!assetId) return;
    if (key === 'new') {
      keys.current.push(nextKey.current++);
      open(keys.current[keys.current.length - 1]);
      return save([...latest.current, { type: 'image', assetId }], true);
    }
    const at = keys.current.indexOf(key);
    const layer = latest.current[at];
    if (!layer || (layer.type !== 'image' && !picking)) return;
    replace(key, layer.type === 'image' ? { ...layer, assetId } : switchLayerType(layer, 'image', { assetId }));
  };

  const paintOf = (l: BackgroundLayer, i: number) => {
    const css = live && live.key === keys.current[i] ? live.css : undefined;
    return css && isScrim(css) ? overlayPaint(css, tokens) : layerPaint(l, tokens);
  };

  const thumb = (l: BackgroundLayer, i: number): CSSProperties | undefined => {
    if (l.type !== 'image') {
      const paint = paintOf(l, i);
      // Painted once across the thumbnail, over the checker at its own 8px tiling, so a fade to clear reads as one (#5952).
      return paint
        ? {
            backgroundImage: `${overlayLayer(paint)}, var(--checker)`,
            backgroundSize: '100% 100%, 8px 8px'
          }
        : undefined;
    }
    const asset = Object.hasOwn(state.assets.assets, l.assetId) ? state.assets.assets[l.assetId] : undefined;
    // Until the preview serves the library, the thumbnail stays the checkerboard.
    const url = asset?.file ? assetUrl(devUrl, asset.file) : null;
    if (!url) return undefined;
    // The layers over it, as they paint, so the picture shows as the page draws it.
    const over = layers
      .slice(0, i)
      .flatMap((x, n) => (x.type === 'image' ? [] : [paintOf(x, n)].filter((p): p is string => !!p).map(overlayLayer)));
    return {
      backgroundImage: [...over, `url("${url}")`].join(', '),
      backgroundSize: 'cover',
      backgroundPosition: 'center'
    };
  };

  // A picture not chosen yet is given up with Cancel, which goes back to where the choice was started.
  const cancelChoice = (key: number | 'new') => {
    setChoosing(null);
    focus(key === 'new' ? '[data-layer-add]' : `[data-layer-body="${key}"] [data-type]`);
  };
  const pictureCard = (key: number | 'new', assetId: string | null, name: string) => {
    const opened = askedOf(key);
    const picking = assetId === null;
    return (
      <>
        <ImageEditor
          title={name}
          plain="featured"
          picture={{ inherited: null, from: '', none: 'None', back: key === 'new' || assetId === null ? 'Cancel' : 'Remove' }}
          state={state}
          value={{ assetId, alt: '' }}
          onChange={(v) => {
            if (v.assetId) return chosen(key, v.assetId, opened, picking);
            if (picking) return opened === askedOf(key) ? cancelChoice(key) : undefined;
            if (key !== 'new') remove(key);
          }}
        />
        {assetId === null && (
          <button type="button" className="btn btn-sm btn-ghost" data-cancel onClick={() => cancelChoice(key)}>
            Cancel
          </button>
        )}
      </>
    );
  };

  // The layer open for editing: the one opened here, else the one open when this stack was last shown. A stack seen
  // for the first time shows as its lines, to be read before one is opened; a single layer opens, being the whole stack.
  // A layer opened here that is no longer in the stack (an Undo, or the stack replaced from elsewhere, gives every layer
  // a new key) falls back to what is remembered by place.
  const at = remembered.get(memory)?.layer;
  const openKey =
    opened === null
      ? null
      : opened !== undefined && keys.current.includes(opened)
        ? opened
        : at === null
          ? null
          : layers.length === 1
            ? keys.current[0]
            : at === undefined
              ? null
              : (keys.current[at] ?? null);
  /** Open a layer (closing the one open), or close it: a change held from the keys in the open gradient is saved first. */
  function open(key: number | null) {
    gradient.current?.flush();
    setOpened(key);
    const index = key === null ? null : keys.current.indexOf(key);
    remember(memory, (m) => void (m.layer = index === -1 ? null : index));
  }

  /**
   * After a layer opens, what it is worked with (a gradient's chosen stop's Position and Opacity, a picture's focus
   * numbers) is scrolled into view, by as little as it takes: nothing moves when they already show (#5952).
   */
  function reveal(key: number) {
    requestAnimationFrame(() => {
      const body = document.querySelector(`[data-layer-body="${key}"]`);
      const target = body?.querySelector('.gradient-stop-fields') ?? [...(body?.querySelectorAll('.focus-field') ?? [])].pop() ?? body;
      target?.scrollIntoView({ block: 'nearest' });
    });
  }

  // The site's colours a colour or a gradient's stop can follow.
  const sitePresets: ColorPreset[] = tokens.flatMap((t) => {
    const color = t.group === 'color' ? siteColor(tokens, t.id) : undefined;
    return color !== undefined && isScrim(color) ? [{ id: t.id, label: t.label, value: color, ref: `var(${tokenVar(t.id)})` }] : [];
  });

  /** The picture's URL in the preview, or null until the preview serves the library (or the picture is gone). */
  const pictureUrl = (l: BackgroundImageLayer) => {
    const asset = Object.hasOwn(state.assets.assets, l.assetId) ? state.assets.assets[l.assetId] : undefined;
    return asset?.file ? assetUrl(devUrl, asset.file) : null;
  };
  /** The layers under one, as the page paints them, for its gradient to be judged over (#5952). */
  const beneath = (i: number) =>
    layers
      .slice(i + 1)
      .flatMap((x, n) => {
        if (x.type !== 'image') {
          const paint = paintOf(x, i + 1 + n);
          return paint ? [overlayLayer(paint)] : [];
        }
        const url = pictureUrl(x);
        if (!url) return [];
        const size = x.size === 'contain' ? 'contain' : x.size === 'tile' ? (x.tileSize ? `${x.tileSize}px auto` : 'auto') : 'cover';
        return [`url("${url}") ${typeof x.position === 'string' ? x.position : '50% 50%'} / ${size} ${x.repeat ?? defaultRepeat(x)}`];
      })
      .join(', ');
  /** The layers over one, as they paint, for its picture's crop to show them (#5952). */
  const above = (i: number) =>
    layers
      .slice(0, i)
      .flatMap((x, n) => (x.type === 'image' ? [] : [paintOf(x, n)].filter((p): p is string => !!p).map(overlayLayer)))
      .join(', ');

  /** A closed layer, in a few words: what it paints. */
  const summary = (l: BackgroundLayer): string => {
    if (l.type === 'gradient') {
      const g = typeof l.gradient === 'string' ? parseGradient(l.gradient) : null;
      if (!g) return 'Written in CSS';
      const kind = GRADIENT_KINDS.find((k) => k.value === g.kind)?.label ?? 'Gradient';
      return `${kind}, ${g.stops.length} stops${g.repeating ? ', repeating' : ''}`;
    }
    if (l.type === 'color') {
      const follows = sitePresets.find((p) => p.ref === l.color?.trim());
      return follows ? `Same as ${follows.label}` : l.color;
    }
    const asset = Object.hasOwn(state.assets.assets, l.assetId) ? state.assets.assets[l.assetId] : undefined;
    const fill = FILL_WORDS[l.size ?? 'cover'];
    return asset ? (fill ? `${asset.name}, ${fill}` : asset.name) : 'Not in the library';
  };

  const boxSelects = (l: BackgroundLayer, key: number, name: string) => (
    <>
      <label htmlFor={`${id}-${key}-origin`}>Placed in</label>
      <select
        id={`${id}-${key}-origin`}
        className={`select sm grow style-select${mark}`}
        aria-label={`${name}: placed in`}
        value={l.origin ?? DEFAULT_ORIGIN}
        onChange={(e) => change(key, l.type, { origin: e.target.value === DEFAULT_ORIGIN ? undefined : e.target.value })}
      >
        {BOXES.map((b) => (
          <option key={b.value} value={b.value}>
            {b.label}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-${key}-clip`}>Cut to</label>
      <select
        id={`${id}-${key}-clip`}
        className={`select sm grow style-select${mark}`}
        aria-label={`${name}: cut to`}
        value={l.clip ?? DEFAULT_CLIP}
        onChange={(e) => change(key, l.type, { clip: e.target.value === DEFAULT_CLIP ? undefined : e.target.value })}
      >
        {BOXES.map((b) => (
          <option key={b.value} value={b.value}>
            {b.label}
          </option>
        ))}
      </select>
    </>
  );
  const boxFields = (l: BackgroundLayer, key: number, name: string) => (
    <details className="style-layer-boxes" open={l.origin !== undefined || l.clip !== undefined || undefined}>
      <summary>Placement and clipping</summary>
      <div className="style-media-options">{boxSelects(l, key, name)}</div>
    </details>
  );

  const kindField = (l: BackgroundLayer, key: number, name: string, type: LayerType | null, picking: boolean, problem: unknown) => (
    <>
      <label htmlFor={`${id}-${key}-kind`}>Kind</label>
      <select
        id={`${id}-${key}-kind`}
        className={`select sm grow style-select${mark}`}
        aria-label={`${name}: kind`}
        data-type
        value={picking ? 'image' : (type ?? '')}
        disabled={!!problem}
        onChange={(e) => retype(key, e.target.value as LayerType)}
      >
        {!type && <option value="">Unknown layer</option>}
        {(Object.keys(TYPE_NAMES) as LayerType[]).map((t) => (
          <option key={t} value={t}>
            {TYPE_NAMES[t]}
          </option>
        ))}
      </select>
    </>
  );

  // The point a picture keeps in view leads: it is what is adjusted against the words over it. Repeating, scrolling and
  // the boxes it is placed in and cut to are set once, so they wait in one disclosure under it (#5952).
  const pictureFields = (l: BackgroundImageLayer, i: number, key: number, name: string) => {
    const asset = Object.hasOwn(state.assets.assets, l.assetId) ? state.assets.assets[l.assetId] : undefined;
    const fill = l.size ?? 'cover';
    const over = above(i);
    return (
      <>
        <div className="style-media-options">
          <label htmlFor={`${id}-${key}-fit`}>Fill</label>
          <select
            id={`${id}-${key}-fit`}
            className={`select sm grow style-select${mark}`}
            aria-label={`${name}: fill`}
            value={fill}
            onChange={(e) => change(key, 'image', { size: BACKGROUND_SIZES.find((s) => s === e.target.value) })}
          >
            <option value="cover">Fill the box (crop)</option>
            <option value="contain">Show the whole picture</option>
            <option value="tile">Its own size</option>
          </select>
          {fill === 'tile' && (
            <>
              <label htmlFor={`${id}-${key}-tile`}>Width (px)</label>
              <TileWidthInput
                id={`${id}-${key}-tile`}
                className={`input sm style-input${mark}`}
                value={l.tileSize}
                ariaLabel={`${name}: width in pixels`}
                onSave={(tileSize) => change(key, 'image', { tileSize })}
              />
            </>
          )}
          {/* Nothing is cropped while the picture shows whole or at its own size: the point is kept for when it fills the box again. */}
          {fill === 'cover' && (
            // The layers above paint over what stays in view (the overlay the crop already draws), so the point is
            // chosen against the gradient or colour the words will sit on (#5952).
            <div
              className="style-media-focus"
              role="group"
              aria-labelledby={`${id}-${key}-focus`}
              style={over ? ({ '--overlay': over } as CSSProperties) : undefined}
            >
              <span className="style-media-label" id={`${id}-${key}-focus`}>
                Focus
              </span>
              <FocusEditor
                label={`${name} focus`}
                identity={`layer-${key}`}
                value={draft ? undefined : l.position}
                under={draft ? l.position : undefined}
                scope={scope}
                size={size}
                previewed={previewed}
                ratio={ratio}
                fit="cover"
                revealKey={revealKey}
                backdrop
                image={
                  asset
                    ? { src: assetUrl(devUrl, asset.file), width: asset.width, height: asset.height, below: [] }
                    : { src: null, below: [], missing: 'This picture is no longer in the library.' }
                }
                onPreview={
                  onPreview && ((v) => (v === null ? onPreview(null) : step(key, (x) => (x.type === 'image' ? { ...x, position: v } : x))))
                }
                onSet={(v, rev) => change(key, 'image', { position: v === null ? undefined : String(v) }, rev)}
              />
            </div>
          )}
        </div>
        <details
          className="style-layer-boxes"
          open={l.repeat !== undefined || l.attachment !== undefined || l.origin !== undefined || l.clip !== undefined || undefined}
        >
          <summary>Kind, repeat, scrolling and placement</summary>
          <div className="style-media-options">
            {kindField(l, key, name, 'image', false, null)}
            <label htmlFor={`${id}-${key}-repeat`}>Repeat</label>
            <select
              id={`${id}-${key}-repeat`}
              className={`select sm grow style-select${mark}`}
              aria-label={`${name}: repeat`}
              value={l.repeat ?? defaultRepeat(l)}
              onChange={(e) => change(key, 'image', { repeat: REPEATS.find((r) => r.value === e.target.value)?.value })}
            >
              {REPEATS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <label htmlFor={`${id}-${key}-attach`}>Scrolling</label>
            <select
              id={`${id}-${key}-attach`}
              className={`select sm grow style-select${mark}`}
              aria-label={`${name}: scrolling`}
              value={l.attachment ?? 'scroll'}
              onChange={(e) => change(key, 'image', { attachment: e.target.value === 'fixed' ? 'fixed' : undefined })}
            >
              <option value="scroll">Moves with the page</option>
              <option value="fixed">Stays put</option>
            </select>
            {boxSelects(l, key, name)}
          </div>
        </details>
      </>
    );
  };

  /** A preset or custom value, for a colour or gradient layer. */
  const presetField = (l: Extract<BackgroundLayer, { type: 'gradient' | 'color' }>, key: number, name: string) => {
    const text = l.type === 'gradient' ? l.gradient : l.color;
    const presets = SCRIM_PRESETS.filter(
      (p) => /gradient\(/.test(p.value) === (l.type === 'gradient') && overlayPaint(p.value, tokens) !== undefined
    );
    const preset = presets.some((p) => p.value === text) ? text : '';
    return (
      <>
        <label htmlFor={`${id}-${key}-preset`}>Start from</label>
        <select
          id={`${id}-${key}-preset`}
          className={`select sm grow style-select${mark}`}
          aria-label={`${name}: start from`}
          value={preset}
          onChange={(e) =>
            e.target.value && change(key, l.type, l.type === 'gradient' ? { gradient: e.target.value } : { color: e.target.value })
          }
        >
          <option value="">Custom</option>
          {presets.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </>
    );
  };

  // A gradient is built where it is listed (#5952): nothing floats over the page being judged, and the stack, the
  // layer and the stop stay in one column. Its sample paints it over the layers beneath, in the box's shape.
  const gradientFields = (l: Extract<BackgroundLayer, { type: 'gradient' }>, i: number, key: number, name: string) => {
    const set = (next: string) => change(key, 'gradient', { gradient: next });
    return (
      <>
        <GradientEditor
          key={key}
          handle={gradient}
          value={l.gradient}
          label={name}
          inline
          paint={(css) => overlayPaint(css, tokens)}
          presets={sitePresets}
          problemOf={paintProblem('gradient')}
          commit={(css) => {
            set(normalizeColorText(css));
            endStep(true);
          }}
          live={(css) => {
            setLive(css === null ? null : { key, css });
            if (css === null) endStep(false);
            else step(key, (x) => (x.type === 'gradient' ? { ...x, gradient: css } : x));
          }}
          onStart={() => set(START_GRADIENT)}
          backdrop={{ image: beneath(i), ratio }}
          initialStop={remembered.get(memory)?.stops[i] ?? 0}
          onStop={(stop) => remember(memory, (m) => void (m.stops[i] = stop))}
        />
        {/* Set once a gradient is under way: a ready-made one to start again from, or the layer made another kind. */}
        <div className="style-media-options">
          {presetField(l, key, name)}
          {kindField(l, key, name, 'gradient', false, null)}
        </div>
        <div className="style-layer-css">
          <label htmlFor={`${id}-${key}-text`}>CSS</label>
          <ColorTextInput
            id={`${id}-${key}-text`}
            className={`input sm style-input mono${mark}`}
            errorClassName="style-media-error"
            value={l.gradient}
            placeholder={START_GRADIENT}
            ariaLabel={`${name}: gradient CSS`}
            problemOf={paintProblem('gradient')}
            onSave={(v) => set(v)}
          />
        </div>
        {boxFields(l, key, name)}
      </>
    );
  };

  const colorFields = (l: Extract<BackgroundLayer, { type: 'color' }>, key: number, name: string) => {
    const set = (next: string) => change(key, 'color', { color: next });
    return (
      <>
        <div className="style-media-options">
          {kindField(l, key, name, 'color', false, null)}
          {presetField(l, key, name)}
          <div className="style-media-custom">
            <label htmlFor={`${id}-${key}-text`}>Color</label>
            <div className="style-media-custom-row">
              <ColorPick
                className="md"
                value={layerPaint(l, tokens) ?? l.color}
                label={name}
                propId="background"
                problemOf={paintProblem('color')}
                text={l.color}
                presets={sitePresets}
                paint={(css) => overlayPaint(css, tokens)}
                onLive={(css) => setLive(css === null ? null : { key, css })}
                onPreview={(next) => {
                  // Only a paint the layer can hold is ever taken along by another change.
                  const paintText = normalizeColorText(next);
                  if (!backgroundLayerError({ type: 'color', color: paintText }, isScrim)) picked.current.set(key, paintText);
                  else picked.current.delete(key);
                }}
                // False for a pick another change has already taken along, or replaced.
                onPick={(next) => {
                  const paintText = normalizeColorText(next);
                  if (picked.current.get(key) !== paintText) return false;
                  picked.current.delete(key);
                  return set(paintText);
                }}
              />
              <ColorTextInput
                id={`${id}-${key}-text`}
                className={`input sm style-input mono${mark}`}
                errorClassName="style-media-error"
                value={l.color}
                placeholder={START_COLOR}
                ariaLabel={`${name}: color`}
                problemOf={paintProblem('color')}
                onSave={(v) => set(v)}
              />
            </div>
          </div>
        </div>
        {boxFields(l, key, name)}
      </>
    );
  };

  const full = layers.length >= MAX_BACKGROUND_LAYERS;
  /** A layer's kind, and its name for assistive technology: two of a kind are told apart by their place. */
  const named = (l: BackgroundLayer, i: number) => {
    const type = typeof l?.type === 'string' && Object.hasOwn(TYPE_NAMES, l.type) ? l.type : null;
    const kind = type ? TYPE_NAMES[type] : 'Unknown layer';
    const which = layers.filter((x) => x?.type === l?.type).length > 1 ? `${kind} ${i + 1}` : kind;
    return { type, kind, which, name: `${label}: ${which}` };
  };
  // The layer whose settings show: one a picture is being chosen for, else the one open.
  const detailKey = typeof choosing === 'number' ? choosing : openKey;
  const detailAt = detailKey === null ? -1 : keys.current.indexOf(detailKey);
  const detail =
    detailAt < 0
      ? null
      : {
          key: detailKey!,
          i: detailAt,
          l: layers[detailAt],
          problem: backgroundLayerError(layers[detailAt], isScrim),
          ...named(layers[detailAt], detailAt)
        };
  return (
    <div className="style-layers" ref={root} role="group" aria-label={label} aria-describedby={describedBy}>
      {raw !== undefined && !layers.length && <p className="style-custom-hint">No background layers here, whatever shows through.</p>}
      {draft && layers.length > 0 && (
        <p className="style-custom-hint">
          Uses the layers {underFrom ? underFrom.replace(/^From /, 'from ') : 'from elsewhere'}. A change here makes a copy for{' '}
          {scope === 'base' ? 'this one' : 'this size'}.
        </p>
      )}
      {!draft && layers.length > 0 && isBackgroundImageValue(under) && under.layers.length > 0 && (
        // Where the note above was: a first change here (hiding one to compare) leaves every line where it was (#6844).
        // Reset is named only where it brings back what shows through (not layers it started with).
        <p className="style-custom-hint">
          Set here, in place of the layers {underFrom ? underFrom.replace(/^From /, 'from ') : 'from elsewhere'}.
          {resets && ' Reset to use those again.'}
        </p>
      )}
      {(layers.length > 0 || choosing === 'new') && (
        <ol>
          {layers.map((l, i) => {
            const key = keys.current[i];
            const problem = backgroundLayerError(l, isScrim);
            const { kind, which, name } = named(l, i);
            const isOpen = key === detailKey;
            const lineKind = choosing === key ? 'Picture' : kind;
            const lineSummary = problem ? 'Can’t be shown' : choosing === key ? 'Choose one' : summary(l);
            return (
              <li className={`style-layer${isOpen ? ' is-open' : ''}`} key={key} data-layer={key}>
                <div className="style-layer-head">
                  <button
                    type="button"
                    className="style-layer-toggle"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? `${id}-body` : undefined}
                    // Named in so many words: its kind and summary are two lines, and a name read from them would
                    // take a space between them before the comma ("Gradient , Linear"). Two of a kind are told apart by
                    // their place, as their Move and Remove buttons are.
                    aria-label={`${choosing === key ? 'Picture' : which}, ${lineSummary}`}
                    data-layer-open
                    onClick={() => {
                      open(isOpen ? null : key);
                      if (!isOpen) reveal(key);
                    }}
                  >
                    <ChevronRight className="style-layer-chevron" aria-hidden="true" />
                    <span className="style-layer-thumb" style={problem ? undefined : thumb(l, i)} aria-hidden="true" />
                    <span className="style-layer-text" aria-hidden="true">
                      <span className="style-layer-kind">{lineKind}</span>
                      <span className="style-layer-summary">{lineSummary}</span>
                    </span>
                  </button>
                  {isOpen && !problem && (
                    // The way from an open line to its settings by keyboard, past the lines and the menu between them:
                    // seen only while it has focus (#6844).
                    <button type="button" className="style-layer-skip" data-layer-skip onClick={() => focusSettings(key)}>
                      Edit {choosing === key ? 'Picture' : which}
                    </button>
                  )}
                  {layers.length > 1 && (
                    <>
                      <Tooltip label={i === 0 ? 'Already on top' : 'Move up'}>
                        <button
                          type="button"
                          className="icon-btn sm"
                          aria-label={`Move ${name} up`}
                          aria-disabled={i === 0 || undefined}
                          data-move="up"
                          onClick={() => move(key, -1)}
                        >
                          <ArrowUp aria-hidden="true" />
                        </button>
                      </Tooltip>
                      <Tooltip label={i === layers.length - 1 ? 'Already at the bottom' : 'Move down'}>
                        <button
                          type="button"
                          className="icon-btn sm"
                          aria-label={`Move ${name} down`}
                          aria-disabled={i === layers.length - 1 || undefined}
                          data-move="down"
                          onClick={() => move(key, 1)}
                        >
                          <ArrowDown aria-hidden="true" />
                        </button>
                      </Tooltip>
                    </>
                  )}
                  <Tooltip label="Remove">
                    <button type="button" className="icon-btn sm" aria-label={`Remove ${name}`} data-remove onClick={() => remove(key)}>
                      <X aria-hidden="true" />
                    </button>
                  </Tooltip>
                </div>
              </li>
            );
          })}
          {choosing === 'new' && (
            <li className="style-layer is-open" data-layer="new">
              <div className="style-media">{pictureCard('new', null, `${label}: new picture`)}</div>
            </li>
          )}
        </ol>
      )}
      {/* Under the stack's lines, above any layer's settings: a scrim to add over a picture is always in reach. */}
      <select
        className={`select sm style-select${mark}`}
        aria-label={`Add to ${label.toLowerCase()}`}
        data-layer-add
        value=""
        disabled={full || choosing === 'new'}
        onChange={(e) => e.target.value && add(e.target.value as LayerType)}
      >
        <option value="">{full ? `At most ${MAX_BACKGROUND_LAYERS} layers` : 'Add a layer…'}</option>
        <option value="image">Picture</option>
        <option value="gradient">Gradient</option>
        <option value="color">Color</option>
      </select>
      {detail && (
        // The open layer's settings, under the whole stack rather than inside it, so every layer stays one click away
        // while one is adjusted (#5952).
        <div
          className="style-media style-layer-detail"
          id={`${id}-body`}
          data-layer-body={detail.key}
          role="group"
          aria-label={detail.name}
        >
          {/* Says whose settings these are when there is more than one line above them. */}
          {layers.length > 1 && (
            <p className="style-layer-detail-title" aria-hidden="true">
              {detail.kind} layer
            </p>
          )}
          {detail.problem ? (
            <p className="style-custom-hint">{detail.problem} Remove it to go on.</p>
          ) : choosing === detail.key ? (
            <>
              <div className="style-media-options">{kindField(detail.l, detail.key, detail.name, detail.type, true, null)}</div>
              {pictureCard(detail.key, null, detail.name)}
            </>
          ) : detail.l.type === 'image' ? (
            <>
              {pictureCard(detail.key, detail.l.assetId, detail.name)}
              {pictureFields(detail.l, detail.i, detail.key, detail.name)}
            </>
          ) : detail.l.type === 'gradient' ? (
            gradientFields(detail.l, detail.i, detail.key, detail.name)
          ) : (
            colorFields(detail.l, detail.key, detail.name)
          )}
        </div>
      )}
    </div>
  );
}
