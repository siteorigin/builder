import { useId, useRef, useState, type CSSProperties } from 'react';
import { SCRIM_PRESETS } from '@shared/scrim-color';
import type { BackgroundImageValue, ResponsiveScope, StyleScope, StyleValue, TokenDef } from '@shared/types';
import { BACKGROUND_SIZES, TILE_SIZE, canonicalBackgroundImage, isBackgroundImageValue } from '@shared/background-image';
import { isScrim, linkOf, scrimVars, tokenVar } from '@shared/styles';
import { ColorPick } from '../components/ColorPick';
import { ColorTextInput } from '../components/ColorTextInput';
import { normalizeColorText } from '@shared/color-names';
import { assetUrl } from '@shared/model';
import { selectedRatio, useOverlay, useStore } from '../store';
import { DraftInput } from '../components/ui';
import { FocusEditor } from './FocusEditor';
import { ImageEditor } from './PropEditors';

type Size = Exclude<ResponsiveScope, 'base'>;

/** Why an overlay typed can't be used: it is drawn over the picture, so only colours and gradients spelled out in full, or the site's own colours. */
const OVERLAY_REFUSED =
  'An overlay is a color, such as #00000080, rgba(0, 0, 0, 0.5) or oklch(0.2 0 0 / 0.5), a site color such as color-mix(in srgb, var(--so-color-background) 75%, transparent), or a linear-gradient(), radial-gradient() or conic-gradient() of such colors, repeating or not.';
const overlayProblem = (text: string) => (isScrim(normalizeColorText(text)) ? null : { message: OVERLAY_REFUSED });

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

/** How a background image reads in the panel: what it fills and whether it has an overlay. */
export function describeBackgroundImage(v: StyleValue | undefined): string {
  if (!isBackgroundImageValue(v)) return '';
  const preset = SCRIM_PRESETS.find((p) => p.value === v.scrim);
  const fill =
    v.size === 'contain' ? 'whole' : v.size === 'tile' ? (v.tileSize === undefined ? 'tiled' : `tiled at ${v.tileSize}px`) : 'filling';
  return ['Picture', fill, v.scrim ? (preset ? preset.label.toLowerCase() : 'with an overlay') : 'no overlay'].join(', ');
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
 * An overlay as the panel paints it: each site colour it names written out as the light palette has it, since the
 * site's variables are not defined in the editor. Undefined for one naming a colour the site doesn't have.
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

/**
 * The Background image control, across the whole row: the picture, chosen from the library as a site image is (no
 * description: it is decoration), with its overlay drawn over the thumbnail; then how it fills the box (a tile's width while it repeats), the overlay,
 * and, while it fills the box, the point kept in view, chosen on the picture as an image's focus is. A picture showing
 * through from elsewhere shows here with its settings, and changing any of them makes this value its own copy. Each
 * change is one edit of the whole value; None removes it here, so what the design or All sizes sets shows through.
 */
export function BackgroundImageControl({
  label,
  value: raw,
  underText,
  under,
  underFrom,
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
  describedBy?: string;
  scope: StyleScope;
  /** The size whose crop the focus shows: the one being edited, or the previewed one under All sizes. */
  size: Size;
  /** The site's styles, for the colours an overlay can follow. */
  tokens: TokenDef[];
  /** Whether the canvas shows this value at that size, so the box's shape can be measured there. */
  previewed: boolean;
  /** May return the change's promise, settling to the result (with the revision it made), or null when refused. */
  onSet: (v: StyleValue | null, expectedRevision?: number) => unknown;
}) {
  const state = useStore((s) => s.snapshot?.state);
  const runtime = useStore((s) => s.runtime);
  const boxRatio = useOverlay(selectedRatio);
  const ids = { fit: useId(), tile: useId(), scrim: useId(), scrimText: useId(), focus: useId() };
  // Custom chosen, or a colour picked from its swatch: the overlay there was then. The field and its swatch stay open,
  // as Custom, until another overlay is chosen in the picker or it is emptied, so a drag through a colour a preset
  // also has never closes them under the pointer (the inspector starts again for each selection). Nothing saved
  // since is a draft: the overlay there still applies.
  const [draftFrom, setDraftFrom] = useState<string | null>(null);
  // An overlay picked or dragged in its picker, shown on the thumbnail before its save: only while the overlay it
  // began from is still the one saved, so a save landing (or any other change) puts the saved one back. Each has its
  // own id, so a refusal coming back late drops only the preview it was for.
  const [live, setLive] = useState<{ from: string; css: string; id: number } | null>(null);
  const liveId = useRef(0);
  const value = isBackgroundImageValue(raw) ? raw : undefined;
  const drafting = draftFrom !== null && draftFrom === ((value ?? (isBackgroundImageValue(under) ? under : undefined))?.scrim ?? '');
  if (!state) return null;
  const write = (next: BackgroundImageValue, expectedRevision?: number) => onSet(canonicalBackgroundImage(next), expectedRevision);
  // A picture showing through (from All sizes, Default or the design) is shown with its settings, quietly, as any style
  // row shows what comes through; the first change here starts from it, so only the setting changed differs.
  const inherited = !value && isBackgroundImageValue(under) ? under : undefined;
  const shown = value ?? inherited;
  const scrim = shown?.scrim ?? '';
  // The saved overlay moved on (its save landed, an Undo, another window): a preview begun from the one before is over,
  // and an Undo back to that one never shows it again.
  if (live && live.from !== scrim) setLive(null);
  // Custom chosen over a preset keeps the field open, seeded with that preset, until something is saved.
  // A preset following a site colour is offered only on a site that has it (one chosen already stays named).
  const presets = SCRIM_PRESETS.filter((p) => p.value === scrim || overlayPaint(p.value, tokens) !== undefined);
  const preset = draftFrom !== null ? 'custom' : presets.some((p) => p.value === scrim) ? scrim : scrim ? 'custom' : '';
  const asset = shown && Object.hasOwn(state.assets.assets, shown.assetId) ? state.assets.assets[shown.assetId] : undefined;
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  // Only a picture filling the box is cropped, so only it has a point to keep in view.
  const cropped = !shown?.size || shown.size === 'cover';
  // The box the picture fills, measured on the canvas where it shows this size.
  const ratio = previewed ? boxRatio : null;
  // What the overlay paints, its site colours written out: the swatch, the thumbnail's overlay and the picker show it.
  const paint = scrim && isScrim(scrim) ? overlayPaint(scrim, tokens) : undefined;
  const showing = live && live.from === scrim ? live.css : scrim;
  const shownPaint = showing === scrim ? paint : isScrim(showing) ? overlayPaint(showing, tokens) : undefined;
  const swatch = shownPaint ? ({ '--overlay': overlayLayer(shownPaint) } as CSSProperties) : undefined;
  // Removing this picture brings back the one under it, when there is one: the action says which.
  // In a container width it may be the previewed size's own ("From Desktop").
  const backLabel = !isBackgroundImageValue(under)
    ? 'Remove'
    : underFrom === 'From the design' || !underFrom?.startsWith('From ')
      ? 'Use the design'
      : `Use ${underFrom.slice(5)}`;
  // What a setting changed here reads as: tinted when this value holds it, quiet when it shows through.
  const mark = (set: boolean) => (set ? ' is-set' : ' is-inherited');
  return (
    <div className="style-media" aria-describedby={describedBy} style={swatch}>
      {/* A picture showing through from All sizes or the design shows in the card, with where it comes from. */}
      <ImageEditor
        title={value ? label : underText ? `${label}: ${underText}` : label}
        plain="featured"
        picture={{ inherited: inherited?.assetId ?? null, from: underFrom ?? '', none: 'None', back: backLabel }}
        state={state}
        value={{ assetId: value?.assetId ?? null, alt: '' }}
        onChange={(v) => (v.assetId ? write({ ...(shown ?? {}), assetId: v.assetId }) : onSet(null))}
      />
      {shown && (
        <div className="style-media-options">
          <label htmlFor={ids.fit}>Fill</label>
          <select
            id={ids.fit}
            className={`select sm grow style-select${mark(!!value?.size)}`}
            value={shown.size ?? 'cover'}
            onChange={(e) => write({ ...shown, size: BACKGROUND_SIZES.find((s) => s === e.target.value) })}
          >
            <option value="cover">Fill the box (crop)</option>
            <option value="contain">Show the whole picture</option>
            <option value="tile">Tile (repeat)</option>
          </select>
          {shown.size === 'tile' && (
            <>
              <label htmlFor={ids.tile}>Tile width (px)</label>
              <TileWidthInput
                id={ids.tile}
                className={`input sm style-input${mark(value?.tileSize !== undefined)}`}
                value={shown.tileSize}
                ariaLabel={`${label}: tile width in pixels`}
                onSave={(tileSize) => write({ ...shown, tileSize })}
              />
            </>
          )}
          <label htmlFor={ids.scrim}>Overlay</label>
          <span className={`style-field${swatch && !drafting ? ' has-lead' : ''}`}>
            {swatch && !drafting && <span className="color-chip style-lead style-overlay-swatch" aria-hidden="true" />}
            <select
              id={ids.scrim}
              className={`select sm grow style-select${drafting ? ' is-drafting' : mark(!!value?.scrim)}`}
              value={preset}
              onChange={(e) => {
                const next = e.target.value;
                setDraftFrom(next === 'custom' ? scrim : null);
                if (next === 'custom') return;
                write({ ...shown, scrim: next || undefined });
              }}
            >
              <option value="">None</option>
              {presets.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
              {/* An action while nothing custom is set; the name of what is set once there is. */}
              <option value="custom">{scrim && !drafting && preset === 'custom' ? 'Custom' : 'Custom…'}</option>
            </select>
          </span>
          {preset === 'custom' && (
            <div className="style-media-custom">
              <label htmlFor={ids.scrimText}>Color or gradient</label>
              <div className="style-media-custom-row">
                {/* The picker starts from the overlay as it paints; a gradient it can't read is replaced by the colour picked. */}
                <ColorPick
                  className="md"
                  value={paint ?? scrim}
                  label={`${label} overlay`}
                  propId="background"
                  problemOf={overlayProblem}
                  text={scrim}
                  presets={tokens.flatMap((t) => {
                    const color = t.group === 'color' ? siteColor(tokens, t.id) : undefined;
                    return color !== undefined && isScrim(color)
                      ? [{ id: t.id, label: t.label, value: color, ref: `var(${tokenVar(t.id)})` }]
                      : [];
                  })}
                  // An overlay can be a gradient, built in the picker's Gradient mode (#4520), whose stops may follow site colours.
                  gradients
                  paint={(css) => overlayPaint(css, tokens)}
                  onLive={(css) => setLive(css === null ? null : { from: scrim, css, id: ++liveId.current })}
                  onPreview={(css) => {
                    const id = ++liveId.current;
                    setLive({ from: scrim, css, id });
                    // Refused, or never sent: the thumbnail shows the saved overlay again.
                    const drop = () => setLive((l) => (l?.id === id ? null : l));
                    return {
                      handOver: (saved: unknown) => void Promise.resolve(saved).then((r) => (r === null || r === false) && drop(), drop),
                      cancel: drop
                    };
                  }}
                  onPick={(next) => {
                    setDraftFrom((from) => from ?? scrim);
                    return write({ ...shown, scrim: normalizeColorText(next) });
                  }}
                />
                <ColorTextInput
                  id={ids.scrimText}
                  className={`input sm style-input mono${mark(!!value?.scrim)}`}
                  errorClassName="style-media-error"
                  value={scrim}
                  autoFocus={drafting}
                  placeholder="rgba(0, 0, 0, 0.5)"
                  ariaLabel={`${label}: overlay color or gradient`}
                  problemOf={overlayProblem}
                  onSave={(s) => write({ ...shown, scrim: s })}
                  onClear={() => {
                    setDraftFrom(null);
                    return write({ ...shown, scrim: undefined });
                  }}
                />
              </div>
            </div>
          )}
          {/* Nothing is cropped while the picture shows whole or tiled: the point is kept for when it fills the box again. */}
          {cropped && (
            <div className="style-media-focus" role="group" aria-labelledby={ids.focus}>
              <span className="style-media-label" id={ids.focus}>
                Focus
              </span>
              <FocusEditor
                label={`${label} focus`}
                value={value?.position}
                under={inherited?.position}
                scope={scope}
                size={size}
                previewed={previewed}
                ratio={ratio}
                fit={shown.size ?? 'cover'}
                backdrop
                image={
                  asset
                    ? { src: assetUrl(devUrl, asset.file), width: asset.width, height: asset.height, below: [] }
                    : { src: null, below: [], missing: 'This picture is no longer in the library.' }
                }
                onSet={(v, rev) => write({ ...shown, position: v === null ? undefined : String(v) }, rev)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
