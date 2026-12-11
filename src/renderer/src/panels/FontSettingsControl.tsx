import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { TriangleAlert, X } from 'lucide-react';
import {
  AXES_SET_ELSEWHERE,
  FEATURE_GROUPS,
  FEATURES,
  axisLabel,
  familyTypography,
  featureDef,
  formatSettings,
  parseSettings,
  unsupportedTags,
  type FamilyTypography,
  type FontAxis,
  type FontTypography,
  type Settings
} from '@shared/font-features';
import { projectFontFamilies } from '@shared/fonts';
import { fontFamilies } from '@catalogue/fonts';
import { followedText, inheritsFont, textMetrics } from '@shared/styles';
import type { TokenDef } from '@shared/types';
import { familyName } from './FontSelect';
import { api, useStore } from '../store';
import './FontSettingsControl.css';

/**
 * What the families' files offer, by project, theme, family and the project's files of it (each by its content and its
 * face): asked of the main process once, and again when the family's files change.
 */
const asked = new Map<string, Promise<FamilyTypography | null>>();
const ASKED_MAX = 64;

/**
 * The OpenType features and variable axes a family's files offer text in `style` at `weight` (#4527): undefined while
 * they are read, null when the family has no files the site loads (a system font) or none could be read.
 */
function useFontTypography(family: string | null, style: 'normal' | 'italic', weight: number): FontTypography | null | undefined {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  // The project's own files of the family, by content and face: a file added, replaced, removed or relabelled asks again.
  const files = useStore((s) => {
    if (!family || !s.snapshot) return '';
    const key = family.trim().toLowerCase();
    const f = projectFontFamilies(s.snapshot.state).find((x) => x.family.toLowerCase() === key);
    const faces = f ? f.faces.map((a) => `${a.hash}:${a.font?.style}:${a.font?.weight}`).join(',') : '';
    // The theme's release too (#5353): a newer one may ship other files under the same family.
    return `${s.snapshot.state.site.themeId}|${s.snapshot.state.themeLock?.theme?.digest ?? ''}|${faces}`;
  });
  const [answer, setAnswer] = useState<{ key: string; value: FamilyTypography | null } | null>(null);
  const key = family && opening ? `${opening}\n${family}\n${files}` : '';
  useEffect(() => {
    if (!key || !family || !opening) return;
    let live = true;
    let ask = asked.get(key);
    if (!ask) {
      const asking = api.project.fontTypography(family, opening).catch(() => null);
      ask = asking;
      asked.set(key, asking);
      if (asked.size > ASKED_MAX) asked.delete(asked.keys().next().value!);
      // An answer that came back empty (the project busy closing), or with a file that could not be read (one missing
      // for a moment), is asked for again next time rather than kept.
      void asking.then((r) => (!r || r.faces.some((f) => !f.typography)) && asked.get(key) === asking && asked.delete(key));
    }
    void ask.then((value) => live && setAnswer({ key, value }));
    return () => {
      live = false;
    };
  }, [key, family, opening]);
  if (!key) return null;
  if (answer?.key !== key) return undefined;
  return familyTypography(answer.value, style, weight);
}

/**
 * Settings as the control edits them: the saved ones, with the changes sent and not yet saved over them, so a second
 * change made before the first save lands is made to the first. A save that comes back, or anything else changing the
 * saved value (an undo, another editor), lets go of those sent before it.
 */
function useSettings(
  value: string | undefined,
  kind: 'features' | 'variations',
  onSet: (v: string | null) => unknown,
  clearTo: 'normal' | null
) {
  const saved = value ?? '';
  // Each change sent, as its own entry: two changes may send the same value, and a refusal lets go of its own alone.
  const sent = useRef<Array<{ css: string }>>([]);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    const at = sent.current.findIndex((e) => e.css === saved);
    sent.current = at < 0 ? [] : sent.current.slice(at + 1);
    setPending(sent.current.at(-1)?.css ?? null);
  }, [saved]);
  const shown = pending ?? saved;
  const settings = useMemo(() => (shown ? (parseSettings(shown, kind) ?? {}) : {}), [shown, kind]);
  const save = (next: Settings) => {
    if (sameSettings(next, settings)) return;
    // What the saved value will read once this lands: an empty list is saved as nothing, or as "normal" where that is
    // what keeps settings from elsewhere out.
    const css = Object.keys(next).length ? formatSettings(next) : (clearTo ?? '');
    const entry = { css };
    sent.current = [...sent.current, entry];
    setPending(css);
    // A change refused (the AI working, say) is let go, so it neither shows nor rides along with the next.
    void Promise.resolve(onSet(css || null)).then((r) => {
      if ((r !== null && r !== false) || !sent.current.includes(entry)) return;
      sent.current = sent.current.filter((e) => e !== entry);
      setPending(sent.current.at(-1)?.css ?? null);
    });
  };
  return { settings, save };
}

const sameSettings = (a: Settings, b: Settings) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);

/** One saved tag the font does not have, or that the picker does not list: named, marked when unsupported, removable. */
function SavedTag({ name, warn, unknown, onRemove }: { name: string; warn: boolean; unknown: boolean; onRemove: () => void }) {
  return (
    <li className="font-settings-saved">
      <span className="font-settings-saved-name">{name}</span>
      {warn && (
        <span className="badge amber">
          <TriangleAlert aria-hidden="true" />
          Not in this font
        </span>
      )}
      {unknown && !warn && <span className="badge">Can’t be checked</span>}
      <button type="button" className="icon-btn sm" aria-label={`Remove ${name}`} onClick={onRemove}>
        <X aria-hidden="true" />
      </button>
    </li>
  );
}

/**
 * OpenType features (#4527): the features the font offers, in the picker's four groups, each a checkbox. A feature the
 * font turns on itself (common ligatures) is checked until turned off, which saves it as 0; any other is saved as 1
 * when checked. Saved features the font lacks stay listed, marked, until removed.
 */
function FontFeaturesControl({
  id,
  label,
  value,
  font,
  fontName,
  clearTo,
  onSet
}: {
  id?: string;
  /** What no features at all is saved as: nothing, or "normal" where settings from elsewhere would otherwise show. */
  clearTo: 'normal' | null;
  label: string;
  /** The saved font-feature-settings value, or undefined for none. */
  value: string | undefined;
  /** What the font offers: undefined while it is read, null when it can't be. */
  font: FontTypography | null | undefined;
  /** The font, as the author knows it, for what the control says. */
  fontName: string;
  /** The new value, or null for none. */
  onSet: (v: string | null) => unknown;
}) {
  const { settings: saved, save } = useSettings(value, 'features', onSet, clearTo);
  const toggle = (tag: string, on: boolean) => {
    const next = { ...saved };
    const def = featureDef(tag);
    // Back to the font's own choice when that is what was picked: on for a default-on feature, off for any other.
    if (on === !!def?.defaultOn) delete next[tag];
    else next[tag] = on ? 1 : 0;
    save(next);
  };
  const remove = (tag: string) => {
    const next = { ...saved };
    delete next[tag];
    save(next);
  };
  const missing = new Set(unsupportedTags(saved, 'features', font));
  const offered = font ? FEATURES.filter((f) => font.features.includes(f.tag)) : [];
  // Saved tags no checkbox shows: ones the font lacks, ones the picker doesn't list, or any while the font is unknown.
  const listedTags = new Set(offered.map((f) => f.tag));
  const others = Object.keys(saved).filter((tag) => !listedTags.has(tag));
  return (
    <div id={id} className="font-settings" role="group" aria-label={label}>
      {font === undefined && <p className="field-hint">Reading the font’s features…</p>}
      {font === null && <p className="field-hint">{fontName}’s features can’t be read: it has no font files in this site.</p>}
      {font && !offered.length && <p className="field-hint">{fontName} has none of these features.</p>}
      {FEATURE_GROUPS.map((group) => {
        const inGroup = offered.filter((f) => f.group === group);
        if (!inGroup.length) return null;
        return (
          <fieldset key={group} className="font-settings-group">
            <legend>{group}</legend>
            {inGroup.map((f) => {
              const on = Object.hasOwn(saved, f.tag) ? saved[f.tag] > 0 : !!f.defaultOn;
              return (
                <label key={f.tag} className="font-settings-feature">
                  <input type="checkbox" checked={on} onChange={(e) => toggle(f.tag, e.target.checked)} />
                  <span>{f.label}</span>
                </label>
              );
            })}
          </fieldset>
        );
      })}
      {others.length > 0 && (
        <ul className="font-settings-saved-list" aria-label="Saved features not shown above">
          {others.map((tag) => (
            <SavedTag
              key={tag}
              name={`${featureDef(tag)?.label ?? `“${tag}”`} ${saved[tag] > 0 ? (saved[tag] > 1 ? `(${saved[tag]})` : 'on') : 'off'}`}
              warn={missing.has(tag)}
              unknown={!font}
              onRemove={() => remove(tag)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** A step for an axis's slider: whole numbers across a wide range, finer across a narrow one. */
const stepOf = (a: FontAxis) => (a.max - a.min > 20 ? 1 : a.max - a.min > 2 ? 0.1 : 0.01);
const shownNumber = (n: number) => String(Math.round(n * 100) / 100);

/** One axis: its slider over the font's range, a number beside it, and a way back to the font's default. */
function AxisSlider({
  axis,
  value,
  onLive,
  onCommit
}: {
  axis: FontAxis;
  value: number | undefined;
  onLive?: (n: number | null) => void;
  onCommit: (n: number | null) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<number | null>(null);
  // The drag's value, read when it ends: pointer up, a key let go and leaving the slider can each end one, and only the
  // first commits it.
  const dragging = useRef<number | null>(null);
  const live = useRef(onLive);
  live.current = onLive;
  // A save (or an undo, or another editor's change) arriving ends the drag and its draft: it is not committed over it,
  // and a drag it cut short takes its preview off the canvas.
  useEffect(() => {
    if (dragging.current !== null) live.current?.(null);
    dragging.current = null;
    setDraft(null);
  }, [value]);
  const shown = draft ?? value ?? axis.default;
  const commit = () => {
    const n = dragging.current;
    dragging.current = null;
    if (n === null) return;
    // Let go where it started (the font's default, for an axis not set) is no change; but optical size left unset
    // follows the type size, so its default set by hand is a change.
    if (n !== (value ?? (axis.tag === 'opsz' ? undefined : axis.default))) onCommit(n);
    else {
      setDraft(null);
      onLive?.(null);
    }
  };
  return (
    <div className="font-settings-axis">
      <div className="font-settings-axis-head">
        <label htmlFor={id}>{axisLabel(axis)}</label>
        <span className="font-settings-axis-value">
          {value === undefined && draft === null ? `${shownNumber(axis.default)}, the font’s` : shownNumber(shown)}
        </span>
        {value !== undefined && (
          <button
            type="button"
            className="icon-btn sm"
            aria-label={`Put ${axisLabel(axis)} back to the font’s default`}
            onClick={() => onCommit(null)}
          >
            <X aria-hidden="true" />
          </button>
        )}
      </div>
      <input
        id={id}
        type="range"
        className="font-settings-range"
        min={axis.min}
        max={axis.max}
        step={stepOf(axis)}
        value={shown}
        aria-valuetext={`${shownNumber(shown)}, from ${shownNumber(axis.min)} to ${shownNumber(axis.max)}`}
        onChange={(e) => {
          const n = Number(e.target.value);
          dragging.current = n;
          setDraft(n);
          onLive?.(n);
        }}
        onPointerUp={commit}
        onPointerCancel={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
    </div>
  );
}

/**
 * Variable font axes (#4527): a slider for each axis the font has beside weight, which Weight already sets, over the
 * range the font allows. Saved axes the font lacks stay listed, marked, until removed.
 */
function FontVariationsControl({
  id,
  label,
  value,
  font,
  fontName,
  clearTo,
  onSet,
  onLive
}: {
  id?: string;
  clearTo: 'normal' | null;
  label: string;
  value: string | undefined;
  font: FontTypography | null | undefined;
  fontName: string;
  onSet: (v: string | null) => unknown;
  /** The value while an axis is dragged, before its save; null when the drag ends where it began. */
  onLive?: (v: string | null) => void;
}) {
  const { settings: saved, save } = useSettings(value, 'variations', onSet, clearTo);
  const withAxis = (tag: string, n: number | null) => {
    const next = { ...saved };
    if (n === null) delete next[tag];
    else next[tag] = n;
    return next;
  };
  const axes = font ? font.axes.filter((a) => !a.hidden && !AXES_SET_ELSEWHERE.has(a.tag)) : [];
  const missing = new Set(unsupportedTags(saved, 'variations', font));
  const others = Object.keys(saved).filter((tag) => !axes.some((a) => a.tag === tag));
  return (
    <div id={id} className="font-settings" role="group" aria-label={label}>
      {font === undefined && <p className="field-hint">Reading the font’s axes…</p>}
      {font === null && <p className="field-hint">{fontName}’s axes can’t be read: it has no font files in this site.</p>}
      {font && !axes.length && (
        <p className="field-hint">
          {font.axes.length ? `${fontName} varies only in weight, which Weight sets.` : `${fontName} is not a variable font.`}
        </p>
      )}
      {axes.map((a) => (
        <AxisSlider
          key={a.tag}
          axis={a}
          value={saved[a.tag]}
          onLive={onLive && ((n) => onLive(n === null ? null : formatSettings(withAxis(a.tag, n))))}
          onCommit={(n) => save(withAxis(a.tag, n))}
        />
      ))}
      {others.length > 0 && (
        <ul className="font-settings-saved-list" aria-label="Saved axes not shown above">
          {others.map((tag) => (
            <SavedTag
              key={tag}
              name={`${axisLabel({ tag })} at ${shownNumber(saved[tag])}`}
              warn={missing.has(tag)}
              unknown={!font}
              onRemove={() => save(withAxis(tag, null))}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** A text style's ID, from a `textStyle` value: a `{ token }` link or a bare ID. */
const textStyleId = (v: unknown): string | null =>
  v && typeof v === 'object' && typeof (v as { token?: unknown }).token === 'string'
    ? (v as { token: string }).token
    : typeof v === 'string' && /^text\.[a-z0-9-]+$/.test(v.trim())
      ? v.trim()
      : null;

/** The metrics of the text style a `textStyle` value names, or null. */
export const textStyleMetrics = (tokens: TokenDef[], textStyle: unknown) => {
  const id = textStyleId(textStyle);
  return id ? textMetrics(tokens, id) : null;
};

/**
 * The font stack text is set in: its own font (a font style's or a stack), else its text style's, else Body's, as a
 * theme sets the page's text. Null when none names one.
 */
export function textFontStack(tokens: TokenDef[], family: unknown, textStyle?: unknown, seen = new Set<string>()): string | null {
  if (family && typeof family === 'object' && typeof (family as { token?: unknown }).token === 'string')
    return followedText(tokens, (family as { token: string }).token) || null;
  if (typeof family === 'string' && family.trim() && !inheritsFont(family)) return family;
  const id = textStyleId(textStyle) ?? 'text.body';
  if (seen.has(id)) return null;
  seen.add(id);
  const m = textMetrics(tokens, id);
  if (m && !inheritsFont(m.family)) return textFontStack(tokens, m.family, undefined, seen);
  return id === 'text.body' ? null : textFontStack(tokens, undefined, 'text.body', seen);
}

/**
 * The features picker or the axis sliders for text set in `stack` (#4527), reading what its lead family's files offer.
 */
export function FontSettingsField({
  id,
  kind,
  label,
  value,
  stack,
  style = 'normal',
  weight = 400,
  clearTo = null,
  onSet,
  onLive
}: {
  /** The group's ID, for a label outside it. */
  id?: string;
  kind: 'features' | 'variations';
  label: string;
  value: string | undefined;
  /** The font stack the text is set in, or null when nothing names one. */
  stack: string | null;
  style?: 'normal' | 'italic';
  /** The weight the text is drawn at, which picks the font's file among its weights. */
  weight?: number;
  /** What no settings at all is saved as: nothing (null), or "normal" where settings from elsewhere would otherwise show. */
  clearTo?: 'normal' | null;
  onSet: (v: string | null) => unknown;
  onLive?: (v: string | null) => void;
}) {
  const family = stack ? (fontFamilies(stack)[0] ?? null) : null;
  const font = useFontTypography(family, style, Number.isFinite(weight) ? weight : 400);
  const fontName = stack ? familyName(stack) : 'The font';
  return kind === 'features' ? (
    <FontFeaturesControl id={id} label={label} value={value} font={font} fontName={fontName} clearTo={clearTo} onSet={onSet} />
  ) : (
    <FontVariationsControl
      id={id}
      label={label}
      value={value}
      font={font}
      fontName={fontName}
      clearTo={clearTo}
      onSet={onSet}
      onLive={onLive}
    />
  );
}
