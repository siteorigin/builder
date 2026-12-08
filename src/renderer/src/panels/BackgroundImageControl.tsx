import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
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
import { ColorPick } from '../components/ColorPick';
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
  underText,
  under,
  underFrom,
  clears,
  describedBy,
  scope,
  size,
  tokens,
  previewed,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  underText: string;
  /** What shows when nothing is set here (from All sizes, Default or the design), and where it comes from. */
  under?: StyleValue;
  underFrom?: string;
  /** Removing the last layer removes the rule: for a resting rule with nothing beneath it. */
  clears: boolean;
  describedBy?: string;
  scope: StyleScope;
  /** The size whose crop the focus shows: the one being edited, or the previewed one under All sizes. */
  size: Size;
  /** The site's styles, for the colours a layer can follow. */
  tokens: TokenDef[];
  /** Whether the canvas shows this value at that size, so the box's shape can be measured there. */
  previewed: boolean;
  /** May return the change's promise, settling to the result (with the revision it made), or null when refused. */
  onSet: (v: StyleValue | null, expectedRevision?: number) => unknown;
}) {
  const state = useStore((s) => s.snapshot?.state);
  const runtime = useStore((s) => s.runtime);
  const boxRatio = useOverlay(selectedRatio);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus());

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
    save(next, true);
    focus(`[data-layer="${key}"] [data-move="${by < 0 ? 'up' : 'down'}"]`);
  };
  const remove = (key: number) => {
    const at = keys.current.indexOf(key);
    if (at < 0) return;
    const next = latest.current.filter((_, i) => i !== at);
    keys.current.splice(at, 1);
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
    save([layer, ...latest.current], true);
    focus(`[data-layer="${keys.current[0]}"] [data-type]`);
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
      return paint ? { backgroundImage: `${overlayLayer(paint)}, linear-gradient(rgb(128 128 128), rgb(128 128 128))` } : undefined;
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
    focus(key === 'new' ? '[data-layer-add]' : `[data-layer="${key}"] [data-type]`);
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

  const boxFields = (l: BackgroundLayer, key: number, name: string) => (
    <details className="style-layer-boxes" open={l.origin !== undefined || l.clip !== undefined || undefined}>
      <summary>Placement and clipping</summary>
      <div className="style-media-options">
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
      </div>
    </details>
  );

  const pictureFields = (l: BackgroundImageLayer, key: number, name: string) => {
    const asset = Object.hasOwn(state.assets.assets, l.assetId) ? state.assets.assets[l.assetId] : undefined;
    const fill = l.size ?? 'cover';
    return (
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
        {/* Nothing is cropped while the picture shows whole or at its own size: the point is kept for when it fills the box again. */}
        {fill === 'cover' && (
          <div className="style-media-focus" role="group" aria-labelledby={`${id}-${key}-focus`}>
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
              backdrop
              image={
                asset
                  ? { src: assetUrl(devUrl, asset.file), width: asset.width, height: asset.height, below: [] }
                  : { src: null, below: [], missing: 'This picture is no longer in the library.' }
              }
              onSet={(v, rev) => change(key, 'image', { position: v === null ? undefined : String(v) }, rev)}
            />
          </div>
        )}
      </div>
    );
  };

  const paintFields = (l: Extract<BackgroundLayer, { type: 'gradient' | 'color' }>, key: number, name: string) => {
    const text = l.type === 'gradient' ? l.gradient : l.color;
    const presets = SCRIM_PRESETS.filter(
      (p) => /gradient\(/.test(p.value) === (l.type === 'gradient') && overlayPaint(p.value, tokens) !== undefined
    );
    const preset = presets.some((p) => p.value === text) ? text : '';
    const set = (next: string) => change(key, l.type, l.type === 'gradient' ? { gradient: next } : { color: next });
    return (
      <div className="style-media-options">
        <label htmlFor={`${id}-${key}-preset`}>Start from</label>
        <select
          id={`${id}-${key}-preset`}
          className={`select sm grow style-select${mark}`}
          aria-label={`${name}: start from`}
          value={preset}
          onChange={(e) => e.target.value && set(e.target.value)}
        >
          <option value="">Custom</option>
          {presets.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
        <div className="style-media-custom">
          <label htmlFor={`${id}-${key}-text`}>{l.type === 'gradient' ? 'Gradient' : 'Color'}</label>
          <div className="style-media-custom-row">
            <ColorPick
              className="md"
              value={layerPaint(l, tokens) ?? text}
              label={name}
              propId="background"
              problemOf={paintProblem(l.type)}
              text={text}
              presets={tokens.flatMap((t) => {
                const color = t.group === 'color' ? siteColor(tokens, t.id) : undefined;
                return color !== undefined && isScrim(color)
                  ? [{ id: t.id, label: t.label, value: color, ref: `var(${tokenVar(t.id)})` }]
                  : [];
              })}
              // A gradient layer is built in the picker's Gradient mode (#4520), whose stops may follow site colours.
              gradients={l.type === 'gradient'}
              paint={(css) => overlayPaint(css, tokens)}
              onLive={(css) => setLive(css === null ? null : { key, css })}
              onPreview={(next) => {
                // Only a paint the layer can hold is ever taken along by another change.
                const paintText = normalizeColorText(next);
                const held =
                  l.type === 'gradient' ? { type: 'gradient' as const, gradient: paintText } : { type: 'color' as const, color: paintText };
                if (!backgroundLayerError(held, isScrim)) picked.current.set(key, paintText);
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
              // Another kind starts its field afresh: a draft refused as a gradient is no colour's draft.
              key={l.type}
              id={`${id}-${key}-text`}
              className={`input sm style-input mono${mark}`}
              errorClassName="style-media-error"
              value={text}
              placeholder={l.type === 'gradient' ? START_GRADIENT : START_COLOR}
              ariaLabel={`${name}: ${l.type === 'gradient' ? 'gradient' : 'color'}`}
              problemOf={paintProblem(l.type)}
              onSave={(s) => set(s)}
            />
          </div>
        </div>
      </div>
    );
  };

  const full = layers.length >= MAX_BACKGROUND_LAYERS;
  return (
    <div className="style-layers" ref={root} role="group" aria-label={label} aria-describedby={describedBy}>
      {raw !== undefined && !layers.length && <p className="style-custom-hint">No background layers here, whatever shows through.</p>}
      {draft && layers.length > 0 && (
        <p className="style-custom-hint">
          Showing the layers {underFrom ? underFrom.replace(/^From /, 'from ') : 'from elsewhere'}. A change here saves layers of its own.
        </p>
      )}
      {(layers.length > 0 || choosing === 'new') && (
        <ol>
          {layers.map((l, i) => {
            const key = keys.current[i];
            const problem = backgroundLayerError(l, isScrim);
            const type = typeof l?.type === 'string' && Object.hasOwn(TYPE_NAMES, l.type) ? l.type : null;
            const kind = type ? TYPE_NAMES[type] : 'Unknown layer';
            // Two of a kind are told apart by their place.
            const name = `${label}: ${layers.filter((x) => x?.type === l?.type).length > 1 ? `${kind} ${i + 1}` : kind}`;
            const picking = choosing === key;
            return (
              <li className="style-layer" key={key} data-layer={key}>
                <div className="style-layer-head">
                  <span className="style-layer-thumb" style={problem ? undefined : thumb(l, i)} aria-hidden="true" />
                  <select
                    className={`select sm grow style-select${mark}`}
                    aria-label={`${name}: kind`}
                    data-type
                    value={picking ? 'image' : (type ?? '')}
                    disabled={!!problem}
                    onChange={(e) => retype(key, e.target.value as LayerType)}
                  >
                    {!type && <option value="">{kind}</option>}
                    {(Object.keys(TYPE_NAMES) as LayerType[]).map((t) => (
                      <option key={t} value={t}>
                        {TYPE_NAMES[t]}
                      </option>
                    ))}
                  </select>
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
                  <Tooltip label="Remove">
                    <button type="button" className="icon-btn sm" aria-label={`Remove ${name}`} data-remove onClick={() => remove(key)}>
                      <X aria-hidden="true" />
                    </button>
                  </Tooltip>
                </div>
                {problem ? (
                  <p className="style-custom-hint">{problem} Remove it to go on.</p>
                ) : picking ? (
                  <div className="style-media">{pictureCard(key, null, name)}</div>
                ) : l.type === 'image' ? (
                  <div className="style-media">
                    {pictureCard(key, l.assetId, name)}
                    {pictureFields(l, key, name)}
                    {boxFields(l, key, name)}
                  </div>
                ) : (
                  <div className="style-media">
                    {paintFields(l, key, name)}
                    {boxFields(l, key, name)}
                  </div>
                )}
              </li>
            );
          })}
          {choosing === 'new' && (
            <li className="style-layer" data-layer="new">
              <div className="style-media">{pictureCard('new', null, `${label}: new picture`)}</div>
            </li>
          )}
        </ol>
      )}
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
    </div>
  );
}
