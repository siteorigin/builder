import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { StyleValue, TokenDef } from '@shared/types';
import {
  BORDER_LINES,
  formatBorder,
  formatShadow,
  parseBorder,
  parseShadow,
  partLength,
  siteColorVar,
  type BorderParts,
  type ShadowParts
} from '@shared/css-parts';
import { tokenVar } from '@shared/styles';
import { ColorPick } from '../components/ColorPick';
import { DraftInput } from '../components/ui';

type Parts = Partial<BorderParts> & Partial<ShadowParts>;

/** Where the fields start when the value in effect is one they cannot show, or there is none. */
const BORDER_START: BorderParts = { width: '1px', line: 'solid', color: 'currentcolor' };
const SHADOW_START: ShadowParts = { inset: false, x: '0px', y: '4px', blur: '12px', spread: '0px', color: 'rgb(0 0 0 / 0.15)' };

const LINE_WORDS = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted', double: 'Double' } as const;

/**
 * The fields for a custom border's or shadow's parts (#4178), over the field that takes it as CSS. Each change saves the
 * whole value. A value the fields cannot show in full is left to the CSS field, so editing it never loses any of it.
 */
export function StyleParts({
  kind,
  label,
  value,
  seed,
  colors,
  paint,
  autoFocus,
  describedBy,
  onSet,
  onPreview,
  children
}: {
  kind: 'border' | 'shadow';
  /** The style's name, as its own control is named. */
  label: string;
  /** The custom value saved here, or '' while one is only being drafted. */
  value: string;
  /** The value in effect, written out: where a draft's fields start. */
  seed: string | undefined;
  /** The site's colours. */
  colors: TokenDef[];
  /** The colour a site colour paints now. */
  paint: (tokenId: string) => string;
  autoFocus: boolean;
  describedBy?: string;
  onSet: (v: StyleValue | null) => unknown;
  /** The whole value with a colour being picked, before its save is sent (see StyleControls). */
  onPreview?: (v: StyleValue) => void;
  /** The CSS field, which saves through the same `onSet`. */
  children: (onSet: (v: StyleValue | null) => unknown) => ReactNode;
}) {
  // What was sent and has not come back as the saved value yet, oldest first: the next change is made to the newest, so
  // two fields changed before the first save lands both hold.
  const sent = useRef<string[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    const at = sent.current.indexOf(value);
    // A value that was never sent from here (an undo, another edit) replaces everything on its way.
    sent.current = at < 0 ? [] : sent.current.slice(at + 1);
    setPending(sent.current.at(-1) ?? null);
  }, [value]);
  const current = pending ?? value;
  const latest = useRef(current);
  latest.current = current;

  /** `shown`: the canvas shows this value already (a colour dragged), so even one sent before takes a save of its own. */
  const send = (next: StyleValue | null, shown = false) => {
    if (typeof next !== 'string') return onSet(next);
    // Sent again only to take over what the canvas shows: a drag that came back to the colour still being saved.
    if (next === latest.current) return shown ? onSet(next) : undefined;
    sent.current.push(next);
    latest.current = next;
    setPending(next);
    const result = onSet(next);
    const refused = () => {
      const at = sent.current.indexOf(next);
      if (at < 0) return;
      sent.current.splice(at, 1);
      setPending(sent.current.at(-1) ?? null);
    };
    void Promise.resolve(result).then((r) => (r === null || r === false ? refused() : undefined), refused);
    return result;
  };

  const read = (text: string): Parts | null => (kind === 'border' ? parseBorder(text) : parseShadow(text));
  const start: Parts = (seed ? read(seed) : null) ?? (kind === 'border' ? BORDER_START : SHADOW_START);
  const parts = current ? read(current) : start;
  // A colour picked whose save is still waiting for the one before it (see ColorPick): a change made meanwhile takes it
  // along, so the colour's own turn never writes over that change.
  const picked = useRef<string | null>(null);
  const write = (parts: Parts) => (kind === 'border' ? formatBorder(parts as BorderParts) : formatShadow(parts as ShadowParts));
  // Read when the change is made, not when its field was drawn: a colour picked can be sent after a later change.
  const newest = () => (latest.current ? read(latest.current) : start) ?? null;
  const edit = (patch: Parts, shown = false) => {
    const base = newest();
    if (!base) return;
    const waiting = picked.current;
    picked.current = null;
    // A waiting colour taken along is on the canvas too, so what takes it needs a save to hand that to.
    return send(write({ ...base, ...(waiting === null ? {} : { color: waiting }), ...patch }), shown || (waiting !== null && !!onPreview));
  };

  const length = (part: 'width' | 'x' | 'y' | 'blur' | 'spread', name: string, words: string, negative: boolean, first = false) => (
    <PartLength
      name={name}
      ariaLabel={`${label} ${words}`}
      value={parts![part]!}
      negative={negative}
      draft={!value}
      autoFocus={first && autoFocus}
      describedBy={describedBy}
      onCommit={(next) => edit({ [part]: next })}
    />
  );

  const color = () => (
    <PartColor
      // A border's colour is named as its other parts are; a shadow's swatch stands in its name's place.
      name={kind === 'border' ? 'Color' : undefined}
      label={label}
      written={parts!.color!}
      colors={colors}
      paint={paint}
      draft={!value}
      describedBy={describedBy}
      onPreview={(next) => {
        picked.current = next;
        const base = newest();
        if (base) onPreview?.(write({ ...base, color: next }));
      }}
      // False for a pick another change has already taken along, or replaced.
      onPick={(next) => (picked.current === next ? edit({ color: next }, !!onPreview) : false)}
      onChoose={(next) => edit({ color: next })}
    />
  );

  // The value in effect is one the fields cannot show: changing one starts afresh, which is said before it happens.
  const startsAfresh = !current && !!seed && seed !== 'none' && !read(seed);

  return (
    <>
      {startsAfresh && (
        <p className="style-custom-hint">
          The fields can’t show the {kind} in use. Changing one replaces it with a {kind === 'border' ? 'new border' : 'single shadow'}.
        </p>
      )}
      {!parts ? (
        <p className="style-custom-hint">The fields can’t show this value. Edit it as CSS below.</p>
      ) : kind === 'border' ? (
        <div className="style-pieces is-border" role="group" aria-label={`${label} parts`}>
          {/* Width and Line share a line: two short values side by side (#6836). */}
          <div className="style-piece-pair">
            {length('width', 'Width', 'width', false, true)}
            <label className="style-piece">
              <span className="style-piece-name">Line</span>
              <select
                className={`select sm style-select${value ? ' is-set' : ' is-inherited'}`}
                value={parts.line}
                aria-label={`${label} line style`}
                aria-describedby={describedBy}
                onChange={(e) => edit({ line: e.target.value as BorderParts['line'] })}
              >
                {BORDER_LINES.map((l) => (
                  <option key={l} value={l}>
                    {LINE_WORDS[l]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {color()}
        </div>
      ) : (
        <div className="style-pieces" role="group" aria-label={`${label} parts`}>
          {length('x', 'X', 'x offset', true, true)}
          {length('y', 'Y', 'y offset', true)}
          {length('blur', 'Blur', 'blur', false)}
          {length('spread', 'Spread', 'spread', true)}
          {color()}
          <label className="style-piece-check">
            <input type="checkbox" checked={!!parts.inset} onChange={(e) => edit({ inset: e.target.checked })} />
            Inside the box
          </label>
        </div>
      )}
      {children((v) => send(v))}
    </>
  );
}

/** The colour of a border or shadow: picked, the text's own, or a site colour followed by its variable. */
export function PartColor({
  name,
  label,
  written,
  colors,
  paint,
  draft,
  describedBy,
  propId = 'color',
  onPreview,
  onPick,
  onChoose
}: {
  /** Whose grammar the picker checks a typed colour by. */
  propId?: string;
  /** The part's name, beside the swatch, where the other parts are named too. */
  name?: string;
  label: string;
  written: string;
  colors: TokenDef[];
  paint: (tokenId: string) => string;
  draft: boolean;
  describedBy?: string;
  onPreview: (v: string) => void;
  onPick: (v: string) => unknown;
  onChoose: (v: string) => unknown;
}) {
  const variable = siteColorVar(written);
  const site = variable ? colors.find((c) => tokenVar(c.id) === variable) : undefined;
  const own = !variable && written.toLowerCase() !== 'currentcolor';
  return (
    <div className={`style-piece style-piece-color${name ? ' is-named' : ''}`}>
      {name && (
        <span className="style-piece-name" aria-hidden="true">
          {name}
        </span>
      )}
      <span>
        <ColorPick
          className="md"
          value={site ? paint(site.id) : written}
          label={`${label} custom color`}
          propId={propId}
          onPreview={onPreview}
          onPick={onPick}
        />
      </span>
      <select
        className={`select sm grow style-select${draft ? ' is-inherited' : ' is-set'}`}
        value={own ? 'own' : site ? tokenVar(site.id) : (variable ?? 'currentcolor')}
        aria-label={`${label} color`}
        aria-describedby={describedBy}
        onChange={(e) => {
          const v = e.target.value;
          onChoose(v === 'currentcolor' ? v : `var(${v})`);
        }}
      >
        <option value="currentcolor">Text color</option>
        <optgroup label="Site styles">
          {colors.map((c) => (
            <option key={c.id} value={tokenVar(c.id)}>
              {c.label}
            </option>
          ))}
        </optgroup>
        {variable && !site && <option value={variable}>{`${variable} (not in Site styles)`}</option>}
        {own && (
          <option value="own" disabled>
            Custom color
          </option>
        )}
      </select>
    </div>
  );
}

/** One length of a border or shadow: a bare number is pixels, and text it cannot take stays, with the reason. */
export function PartLength({
  name,
  ariaLabel,
  value,
  negative,
  draft,
  autoFocus,
  describedBy,
  refusal,
  onCommit
}: {
  /** A further limit on a length that reads: why it cannot be taken, or null. */
  refusal?: (length: string) => string | null;
  name: string;
  ariaLabel: string;
  value: string;
  negative: boolean;
  draft: boolean;
  autoFocus: boolean;
  describedBy?: string;
  onCommit: (v: string) => unknown;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const read = (text: string) => {
    const s = text.trim();
    return partLength(/^-?(\d+(\.\d+)?|\.\d+)$/.test(s) ? `${s}px` : s, negative);
  };
  const refuse = (text: string) => {
    if (!text.trim()) return null;
    const length = read(text);
    const message =
      length === null ? `Use ${negative ? 'a' : 'a positive'} length such as 2px or 0.25rem for ${name}.` : (refusal?.(length) ?? null);
    return message ? { message } : null;
  };
  return (
    <>
      <label className="style-piece">
        <span className="style-piece-name">{name}</span>
        <DraftInput
          className={`input sm style-input${draft ? ' is-inherited' : ' is-set'}`}
          value={value}
          ariaLabel={ariaLabel}
          autoFocus={autoFocus}
          check={refuse}
          onProblem={(p) => setProblem(p?.message ?? null)}
          onCommit={(t) => {
            const next = read(t);
            if (next === null || refusal?.(next)) return false;
            onCommit(next);
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={[problem ? problemId : undefined, describedBy].filter(Boolean).join(' ') || undefined}
        />
      </label>
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
    </>
  );
}
