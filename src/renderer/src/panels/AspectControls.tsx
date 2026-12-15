import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { StyleValue } from '@shared/types';
import { MAX_RATIO_SIDE, formatRatioPair, parseRatioPair, ratioPreset, readRatioSide, stepRatioSide, type RatioPair } from '@shared/ratio';
import { DraftInput, Segmented, type DraftHandle } from '../components/ui';
import { commitDraft, useStore } from '../store';

type Side = keyof RatioPair;
const SIDE_NAME: Record<Side, string> = { w: 'Width', h: 'Height' };
const SQUARE: RatioPair = { w: 1, h: 1 };

/**
 * An aspect ratio: a preset from the menu, or Custom with a width and a height of its own, saved on Enter, on leaving
 * a field and at each Up or Down (by 1, 10 with Shift, 0.1 with Alt). Custom, once showing, stays while its numbers
 * pass through a preset's; a change from elsewhere (a reset, an undo) shows what it brought. Nothing here takes focus.
 */
export function RatioControl({
  label,
  value,
  under,
  options,
  ghost,
  stateClass,
  describedBy,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  options: Array<{ value: string; label: string }>;
  /** The menu's "not changed here" choice. */
  ghost: ReactNode;
  stateClass: string;
  describedBy?: string;
  onSet: (v: StyleValue | null, expectedRevision?: number) => unknown;
}) {
  const revision = useStore((s) => s.snapshot?.revision ?? 0);
  const saved = value === undefined ? '' : String(value).trim();
  const offPreset = (text: string) => parseRatioPair(text) !== null && ratioPreset(text, options) === undefined;

  const [custom, setCustom] = useState(() => offPreset(saved));
  // A value sent from here and not yet in the snapshot, which the controls show meanwhile.
  const [pending, setPending] = useState<{ text: string; until?: number } | null>(null);
  // What was sent from here and has not come back, oldest first: any other change is somebody else's.
  const sent = useRef<string[]>([]);
  // Numbers that can't be used, by side: kept in their field beside the reason.
  const [bad, setBad] = useState<Partial<Record<Side, string>>>({});
  const seen = useRef(saved);
  useLayoutEffect(() => {
    if (seen.current === saved) return;
    seen.current = saved;
    const at = sent.current.indexOf(saved);
    if (at >= 0) {
      sent.current = sent.current.slice(at + 1);
      return;
    }
    sent.current = [];
    setPending(null);
    setBad({});
    setCustom(offPreset(saved));
  }, [saved]);
  useEffect(() => {
    if (pending?.until !== undefined && revision >= pending.until) setPending(null);
  }, [pending, revision]);

  const shown = pending && (pending.until === undefined || revision < pending.until) ? pending.text : saved;
  // What Custom starts from and its fields show: the pair set here, else (with nothing set) the one showing through,
  // else square, as Auto has no numbers of its own.
  const pair = parseRatioPair(shown) ?? (shown === '' ? parseRatioPair(under) : null) ?? SQUARE;
  // Read by a field's commit, which may be the one made when typing started: the other side may have been sent since.
  const latest = useRef({ pair, shown });
  latest.current = { pair, shown };

  /**
   * Save a value ('' removes the rule). Sent at once, as every typed field's is, so the project takes edits, resets and
   * Undo in the order they were made. A refusal puts back what was showing, Custom or not.
   */
  const send = (text: string) => {
    const mine: { text: string; until?: number } = { text };
    latest.current = { pair: parseRatioPair(text) ?? latest.current.pair, shown: text };
    setPending(mine);
    sent.current.push(text);
    void Promise.resolve(onSet(text || null))
      .catch(() => null)
      .then((result) => {
        const r = result as { ok?: boolean; revision?: number } | null | undefined;
        const made = r && r.ok !== false ? r.revision : undefined;
        if (made === undefined) {
          const at = sent.current.indexOf(text);
          if (at >= 0) sent.current.splice(at, 1);
          // Only the newest says what shows: an earlier refusal leaves a later change as it is.
          if (!sent.current.length) setCustom(custom);
        }
        setPending((p) => (p !== mine ? p : made === undefined ? null : { text, until: made }));
      });
  };

  // The menu and both fields save one value. Typing can start while Custom's initial pair is still on its way.
  const [oneValue] = useState(() => ({}));
  const choose = (choice: string) => {
    const pick = (text: string) => commitDraft(useStore.getState().snapshot, () => send(text), null, { control: oneValue });
    setBad({});
    if (choice === 'custom') {
      setCustom(true);
      // Set here only when no pair is.
      if (!parseRatioPair(shown)) pick(formatRatioPair(pair));
      return;
    }
    setCustom(false);
    if (choice !== shown) pick(choice);
  };

  const id = useId();
  const width = useRef<DraftHandle | null>(null);
  const height = useRef<DraftHandle | null>(null);
  const handles: Record<Side, RefObject<DraftHandle | null>> = { w: width, h: height };
  // Set while Enter is committing a side, so only Enter (never a click elsewhere) brings focus back to it.
  const entered = useRef<Side | null>(null);

  const setSide = (side: Side) => (text: string) => {
    if (!text.trim()) return undefined;
    const n = readRatioSide(text);
    if (n === null) {
      setBad((b) => ({ ...b, [side]: text.trim() }));
      if (entered.current === side)
        setTimeout(() => {
          const active = document.activeElement;
          if (!active || active === document.body) document.getElementById(`${id}-${side}`)?.focus();
        });
      entered.current = null;
      return false;
    }
    setBad((b) => ({ ...b, [side]: undefined }));
    const now = latest.current;
    if (n !== now.pair[side] || !parseRatioPair(now.shown)) send(formatRatioPair({ ...now.pair, [side]: n }));
    return undefined;
  };

  const field = (side: Side) => (
    <DraftInput
      id={`${id}-${side}`}
      handle={handles[side]}
      shares={oneValue}
      className={`input sm style-input${stateClass}`}
      value={bad[side] ?? String(pair[side])}
      ariaLabel={`${label} ${SIDE_NAME[side].toLowerCase()}`}
      aria-describedby={[describedBy, bad[side] !== undefined ? `${id}-${side}-error` : ''].filter(Boolean).join(' ') || undefined}
      aria-invalid={bad[side] !== undefined ? true : undefined}
      onLive={bad[side] !== undefined ? () => setBad((b) => ({ ...b, [side]: undefined })) : undefined}
      onCommit={setSide(side)}
    />
  );

  const preset = ratioPreset(shown, options);
  return (
    <div className="ratio-control">
      <select
        className={`select sm style-select${stateClass}`}
        value={custom ? 'custom' : shown === '' ? '' : (preset ?? shown)}
        onChange={(e) => choose(e.target.value)}
        aria-label={label}
        aria-describedby={describedBy}
      >
        {ghost}
        {!custom && shown !== '' && !preset && <option value={shown}>{shown}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        <option value="custom">Custom</option>
      </select>
      {custom && (
        <div
          className="ratio-fields"
          role="group"
          aria-label={`Custom ${label.toLowerCase()}`}
          onKeyDownCapture={(e) => {
            const input = e.target;
            if (!(input instanceof HTMLInputElement)) return;
            const side: Side = input.id === `${id}-w` ? 'w' : 'h';
            // Escape puts the saved number back, so the message about what was typed goes with it.
            if (e.key === 'Escape' && bad[side] !== undefined) setBad((b) => ({ ...b, [side]: undefined }));
            entered.current = e.key === 'Enter' ? side : null;
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            if (e.metaKey || e.ctrlKey || e.nativeEvent.isComposing || input.readOnly) return;
            e.preventDefault();
            const by = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
            const from = readRatioSide(input.value) ?? pair[side];
            const next = stepRatioSide(input.value, pair[side], by);
            if (next !== from) handles[side].current?.commit(String(next), { inPlace: true });
          }}
        >
          {field('w')}
          <span className="ratio-colon" aria-hidden="true">
            :
          </span>
          {field('h')}
        </div>
      )}
      {(['w', 'h'] as const).map((side) =>
        custom && bad[side] !== undefined ? (
          <p key={side} className="field-error ratio-error" id={`${id}-${side}-error`} role="alert">
            {SIDE_NAME[side]} must be a number above 0, up to {MAX_RATIO_SIDE}.
          </p>
        ) : null
      )}
    </div>
  );
}

/** What each image fit does, as its tooltip says it. */
const FIT_TIPS: Record<string, string> = {
  cover: 'Fills the box and crops what does not fit',
  contain: 'Shows the whole picture inside the box',
  fill: 'Stretches the picture to the box, changing its shape',
  none: 'Keeps the picture at its own size, cut off by the box',
  'scale-down': 'Shows the whole picture, never larger than its own size'
};

/** Each fit drawn: the box as an outline, the picture as the solid shape inside or past it. */
function FitGlyph({ fit }: { fit: string }) {
  return (
    <svg className="fit-glyph" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <g fill="currentColor" opacity="0.45">
        {fit === 'cover' && <rect x="0.5" y="4.5" width="19" height="11" />}
        {fit === 'contain' && <rect x="6" y="4.5" width="8" height="11" />}
        {fit === 'fill' && <ellipse cx="10" cy="10" rx="7.5" ry="5.5" />}
        {fit === 'none' && <circle cx="10" cy="10" r="8.5" />}
        {fit === 'scale-down' && <rect x="7" y="7.5" width="6" height="5" />}
      </g>
      <rect x="2.5" y="4.5" width="15" height="11" fill="none" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

/** The image fits as a row of pictures. Nothing is chosen where nothing is set here; what shows through is named. */
export function FitControl({
  label,
  value,
  options,
  underText,
  describedBy,
  onSet
}: {
  label: string;
  value: string | null;
  options: Array<{ value: string; label: string }>;
  underText: string;
  describedBy?: string;
  onSet: (v: StyleValue) => unknown;
}) {
  const shows = useId();
  const inherited = value === null && !!underText;
  return (
    <div className="fit-control">
      <Segmented
        full
        label={label}
        describedBy={[describedBy, inherited ? shows : ''].filter(Boolean).join(' ') || undefined}
        value={value}
        options={options.map((o) => ({ value: o.value, name: o.label, tip: FIT_TIPS[o.value], icon: <FitGlyph fit={o.value} /> }))}
        onChange={(v) => void onSet(v)}
      />
      {inherited && (
        <span className="fit-shows" id={shows}>
          Shows {underText}
        </span>
      )}
    </div>
  );
}
