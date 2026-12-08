import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ProjectState, TokenDef, TokenGroup } from '@shared/types';
import { effectiveTokens } from '@engine/effective-tokens';
import { fluidZoomIssuesFor } from '@shared/fluid-zoom';
import { FluidZoomNotes } from './FluidZoomNotes';
import { followedText, isSafeCssValue, isTokenLength, linkOf, textMetrics, tokenVar } from '@shared/styles';
import { applyOps, commitOps, getState, toast, undoAction, useStore } from '../store';
import { previewTokens, sendTokens, showTyped, tokenPreviewId } from '../lib/token-preview';
import type { Op } from '@shared/ops';
import { ColorPick, opacityWords, type ColorPreset } from '../components/ColorPick';
import { ColorTextInput } from '../components/ColorTextInput';
import { colorFieldProblem } from '@shared/color';
import { normalizeColorText } from '@shared/color-names';
import { DisclosureMark, DraftInput, Facts, Field } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { FontSelect, familyName } from './FontSelect';
import { FontFallbacks } from './FontFallbacks';
import { usePreviewStack } from '../lib/editor-fonts';
import { perfTimed } from '../lib/perf';
import type { ProjectAnswer } from '../lib/project-worker/use-project-answer';
import { tokenUsage, type TokenUsage } from '../lib/project-worker/queries/token-uses';

/**
 * The project's own site styles, Site styles' Yours tab: create, rename, change and remove them, with how many places use
 * each. The list comes first: each style is a summary row (its sample, name, kind, value and whether it is used) that
 * opens to edit, as the Text styles list does. A new style is added from Add style, which opens a short form above the
 * list; once added, the form closes and the new style's row is brought into view and focused. Removing a used style
 * asks for a replacement, or keeps its value where it is used; any removal is answered with a notice carrying Undo.
 */
const GROUPS: Array<{ group: TokenGroup; label: string; placeholder: string }> = [
  { group: 'color', label: 'Color', placeholder: '#2e8b57' },
  { group: 'space', label: 'Spacing', placeholder: '24px' },
  { group: 'container', label: 'Page width', placeholder: '960px' },
  { group: 'radius', label: 'Corners', placeholder: '12px' },
  { group: 'shadow', label: 'Shadow', placeholder: '0 4px 12px rgb(0 0 0 / 0.12)' },
  { group: 'border', label: 'Border', placeholder: '1px solid #d0d5dd' },
  { group: 'font', label: 'Font', placeholder: "'Inter', system-ui, sans-serif" },
  { group: 'text', label: 'Text style', placeholder: '' }
];
const groupLabel = (g: TokenGroup) => GROUPS.find((x) => x.group === g)?.label ?? g;
/** A kind of style as a phrase in a sentence: "another text style", "another corner style". */
const STYLE_NOUNS: Record<TokenGroup, string> = {
  color: 'color',
  space: 'spacing style',
  container: 'page width',
  radius: 'corner style',
  shadow: 'shadow',
  border: 'border',
  font: 'font',
  text: 'text style'
};
/**
 * Why a typed value can't be a new style of its kind, said beside the field with a value that would do (the checks the
 * project makes as it saves one); null when it can, or before anything is typed. Fonts and text styles are chosen, not
 * typed.
 */
const valueProblem = (group: TokenGroup, value: string): string | null => {
  const s = value.trim();
  if (!s) return null;
  if (group === 'color') return colorFieldProblem(value)?.message ?? null;
  const shown = s.length > 40 ? `${s.slice(0, 40)}…` : s;
  if (group === 'space' || group === 'container' || group === 'radius') {
    const negative = group === 'space';
    return isTokenLength(s, { negative }) && s.length <= 200 && isSafeCssValue(s)
      ? null
      : `"${shown}" is not a size. Use a ${negative ? '' : 'positive '}value such as 24px, 1.5rem, 50% or clamp(1rem, 2vw, 2rem).`;
  }
  if (group === 'shadow' || group === 'border') {
    const example = GROUPS.find((x) => x.group === group)!.placeholder;
    const property = group === 'shadow' ? 'box-shadow' : 'border';
    // A border with no line style draws nothing (the shorthand sets it to none): one is asked for, or a style it follows.
    const drawn = group === 'shadow' || /\b(solid|dashed|dotted|double|groove|ridge|inset|outset|none|hidden)\b|var\(/i.test(s);
    return /^[0-9a-z.,%+\-*/ ()#]+$/i.test(s) && s.length <= 200 && isSafeCssValue(s) && CSS.supports(property, s) && drawn
      ? null
      : `"${shown}" isn't a ${group}. Write it as CSS, such as ${example}.`;
  }
  return null;
};
/** The kinds of style whose value is a length a reader's zoom can scale. */
const zoomGroup = (g: TokenGroup) => g === 'space' || g === 'container' || g === 'radius';
const groupOrder = (g: TokenGroup) => {
  const i = GROUPS.findIndex((x) => x.group === g);
  return i < 0 ? GROUPS.length : i;
};
const uses = (n: number) => (n === 1 ? '1 use' : `${n} uses`);
const isRef = (v: unknown): v is { token: string } => !!v && typeof v === 'object' && 'token' in (v as object);
const WEIGHT_NAMES: Record<number, string> = {
  100: 'Thin',
  200: 'Extra light',
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'Semibold',
  700: 'Bold',
  800: 'Extra bold',
  900: 'Black'
};
const px = (v: string) => {
  const m = /^(-?\d*\.?\d+)(rem|em|px)$/.exec(v.trim());
  return m ? Math.round(parseFloat(m[1]) * (m[2] === 'px' ? 1 : 16) * 10) / 10 : null;
};
/** A size as an owner reads it: "20px", or "42–78px" for one that grows with the window; anything else as written. */
const sizeName = (v: string) => {
  const one = px(v);
  if (one !== null) return `${one}px`;
  const m = /^clamp\(\s*([^,]+),[^,]+,\s*([^)]+)\)$/.exec(v.trim());
  const [a, b] = m ? [px(m[1]), px(m[2])] : [null, null];
  return a !== null && b !== null ? `${Math.round(a)}–${Math.round(b)}px` : v;
};

/** What Add style still needs, said beside it while it can't add: a name first, then a value of the chosen kind. */
const needs = (group: TokenGroup, label: string, value: string, canStart: boolean): string | null => {
  if (!label.trim()) return 'Give it a name to add it';
  if (group === 'text') return canStart ? null : 'There is no text style to start from';
  if (value.trim()) return null;
  return group === 'color' ? 'Pick or type a color to add it' : group === 'font' ? 'Choose a font to add it' : 'Type a value to add it';
};

/** The form Add style opens: a name first (the style's CSS variable is named from it), its kind, then its value. */
function NewStyle({
  tokens,
  state,
  say,
  onAdded,
  onCancel
}: {
  tokens: TokenDef[];
  state: ProjectState;
  say: (text: string) => void;
  onAdded: (id: string) => void;
  onCancel: () => void;
}) {
  const uid = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const [group, setGroup] = useState<TokenGroup>('color');
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  // Why the colour typed can't be added: said beside the field, which keeps it, and checked again as it is corrected.
  const [refused, setRefused] = useState<string | null>(null);
  // Only text styles whose metrics can be read can be started from; their metrics are what is copied.
  const textStyles = tokens.filter((t) => t.group === 'text' && textMetrics(tokens, t.id));
  const [chosenBase, setBasedOn] = useState('');
  // The one chosen, while it is still there to start from; otherwise the first that is.
  const basedOn = textStyles.some((t) => t.id === chosenBase) ? chosenBase : (textStyles[0]?.id ?? '');
  const spec = GROUPS.find((g) => g.group === group)!;
  const missing = needs(group, label, value, textStyles.length > 0);
  // Unavailable while something is missing or a refused colour is still in the field: its reason is said beside it.
  const blocked = !!missing || !!refused;
  const focusValue = () => (valueRef.current ?? document.getElementById(`${uid}-value`))?.focus();
  // One add at a time: a second press or Enter while the first is being saved would add the style twice.
  const pending = useRef(false);
  // Opened to be filled in: the name is the first thing it asks.
  useEffect(() => nameRef.current?.focus(), []);
  const create = async () => {
    if (pending.current) return;
    // Unavailable but still focusable, so its reason can be read: a press goes to what needs fixing instead.
    if (blocked) {
      if (!label.trim()) nameRef.current?.focus();
      else focusValue();
      return;
    }
    const base = textStyles.find((t) => t.id === basedOn);
    const problem = valueProblem(group, value);
    setRefused(problem);
    if (problem) {
      // Said once, as it is refused; while it is corrected the field's own description keeps up quietly.
      say(problem);
      focusValue();
      return;
    }
    const v =
      group === 'text' ? (base ? textMetrics(tokens, base.id) : null) : group === 'color' ? normalizeColorText(value) : value.trim();
    if (!v) return;
    pending.current = true;
    const added = await applyOps([{ type: 'token.create', group, label: label.trim(), value: v }], `Add ${label.trim()}`).finally(
      () => (pending.current = false)
    );
    if (added) {
      say(`${label.trim()} added to your styles.`);
      const id = added[0]?.tokenId;
      // The form closes, and the new style's row takes focus.
      if (typeof id === 'string') onAdded(id);
      else onCancel();
    }
  };
  return (
    <form
      className="ss-new-style"
      aria-labelledby={`${uid}-title`}
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
      // Escape puts the form away, from any field in it; a menu or picker open over it closes first, on its own Escape.
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && e.currentTarget.contains(e.target as Node)) {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="ss-new-title" id={`${uid}-title`}>
        New style
      </div>
      {/* One field to a line: a name has the panel's whole width, so two or three words show whole as they are typed. */}
      <Field label="Name" controlId={`${uid}-label`}>
        <input
          ref={nameRef}
          id={`${uid}-label`}
          className="input sm"
          value={label}
          placeholder="e.g. Highlight"
          maxLength={60}
          onChange={(e) => setLabel(e.target.value)}
        />
      </Field>
      <Field label="Kind" controlId={`${uid}-group`}>
        <select
          id={`${uid}-group`}
          className="select sm"
          value={group}
          onChange={(e) => {
            // A value of one kind is rarely a value of another: the name stays, the value starts again.
            setGroup(e.target.value as TokenGroup);
            setValue('');
            setRefused(null);
          }}
        >
          {GROUPS.map((g) => (
            <option key={g.group} value={g.group}>
              {g.label}
            </option>
          ))}
        </select>
      </Field>
      {group === 'text' ? (
        <Field
          label="Start from"
          controlId={`${uid}-based`}
          hint="Its font, size and spacing are copied; change them in Text once it is added."
        >
          <select id={`${uid}-based`} className="select sm" value={basedOn} onChange={(e) => setBasedOn(e.target.value)}>
            {textStyles.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </Field>
      ) : group === 'font' ? (
        <Field label="Font" controlId={`${uid}-value`}>
          <FontSelect
            id={`${uid}-value`}
            state={state}
            stack={value}
            importable={label.trim() || 'the new style'}
            onChoose={(next) => setValue(next)}
          />
        </Field>
      ) : (
        <Field label="Value" controlId={`${uid}-value`} error={refused}>
          <span className="ss-custom-value">
            {group === 'color' && (
              <ColorPick
                className="md"
                value={value}
                onPick={(next) => {
                  setValue(next);
                  setRefused(null);
                }}
                presets={sitePresets(tokens)}
                label="New color"
              />
            )}
            <input
              ref={valueRef}
              id={`${uid}-value`}
              className="input sm mono"
              value={value}
              placeholder={`e.g. ${spec.placeholder}`}
              aria-invalid={refused ? true : undefined}
              aria-describedby={refused ? `${uid}-value-note` : undefined}
              onChange={(e) => {
                setValue(e.target.value);
                if (refused) setRefused(valueProblem(group, e.target.value));
              }}
            />
          </span>
          {zoomGroup(group) && <FluidZoomNotes issues={fluidZoomIssuesFor(tokens, value)} />}
        </Field>
      )}
      <div className="ss-new-actions">
        <button
          type="submit"
          className="btn btn-sm btn-primary"
          aria-disabled={blocked ? true : undefined}
          aria-describedby={missing ? `${uid}-needs` : refused ? `${uid}-value-note` : undefined}
        >
          <Plus /> Add style
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {missing && (
        <p className="ss-new-needs" id={`${uid}-needs`}>
          {missing}
        </p>
      )}
    </form>
  );
}

/** What a style's own value is called in its "Same as" menu. */
const OWN: Partial<Record<TokenGroup, string>> = { color: 'Its own color', font: 'Its own font' };

/** A colour that follows the text around it (`currentColor`, as a theme's secondary button has until it is coloured). */
const followsText = (v: string) => /\bcurrentcolor\b/i.test(v);

/** The site's colours, as a picker offers them to copy: their value now, leaving out `except`. */
const sitePresets = (tokens: TokenDef[], except?: string): ColorPreset[] =>
  tokens
    .filter((x) => x.group === 'color' && x.id !== except && followedText(tokens, x.id) && !followsText(followedText(tokens, x.id)))
    .map((x) => ({ id: x.id, label: x.label, value: followedText(tokens, x.id) }));

/** A small sample of the style, the same size for every kind, so every row starts on one edge. */
function Mark({ t, value, tokens }: { t: TokenDef; value: string; tokens: TokenDef[] }) {
  const shownStack = usePreviewStack();
  if (t.group === 'text') {
    const v = textMetrics(tokens, t.id);
    const famRef = linkOf(v?.family);
    const stack = famRef ? followedText(tokens, famRef) : String(v?.family ?? '');
    return (
      <span
        className="ss-custom-mark"
        style={{ fontFamily: stack ? shownStack(stack) : undefined, fontWeight: v?.weight }}
        aria-hidden="true"
      >
        Aa
      </span>
    );
  }
  if (t.group === 'font')
    return (
      <span className="ss-custom-mark" style={{ fontFamily: value ? shownStack(value) : undefined }} aria-hidden="true">
        Aa
      </span>
    );
  const style: React.CSSProperties =
    t.group === 'color'
      ? { background: value }
      : t.group === 'radius'
        ? { borderTopLeftRadius: value }
        : t.group === 'shadow'
          ? { boxShadow: value }
          : t.group === 'border'
            ? { border: value.replace(/var\((--so-[a-z0-9-]+)\)/gi, 'currentColor') }
            : {};
  return (
    <span className={`ss-custom-mark ${t.group}`} aria-hidden="true">
      <i style={style} />
    </span>
  );
}

export interface RowProps {
  t: TokenDef;
  fresh: boolean;
  uses: number;
  propUses: number;
  where: string[];
  /** A colour set directly where the dark palette gives it another value: its value cannot be kept where it is used. */
  darkBlocked?: boolean;
  /** The uses shown are an earlier state's while the current ones are worked out: nothing is removed on them meanwhile. */
  counting?: boolean;
  /** Places CSS text names the style's variable (`var(--so-…)`): those have to change before it can go. */
  written: string[];
  tokens: TokenDef[];
  state: ProjectState;
  open: boolean;
  onOpen: (open: boolean) => void;
  onEditText: (id: string) => void;
}

export function StyleRow({
  t,
  fresh,
  uses: used,
  propUses,
  where,
  darkBlocked,
  counting,
  written,
  tokens,
  state,
  open,
  onOpen,
  onEditText
}: RowProps) {
  // Written into CSS, it is in use too, though no link counts it, and Remove cannot rewrite it.
  const inUse = used > 0 || written.length > 0;
  // The step closes once nothing uses it any more (its CSS changed elsewhere), so an undo later never reopens it unasked.
  useEffect(() => {
    if (!inUse) setRemoving(false);
  }, [inUse]);
  const uid = useId();
  const bodyId = `${uid}-body`;
  const [removing, setRemoving] = useState(false);
  // A typed value the field refused, said beside it until it is corrected. Closing the row puts the saved value back
  // in the field, so the reason goes with it.
  const [valueRefused, setValueRefused] = useState<string | null>(null);
  // The value as typed, for the zoom check, until it is saved or put back.
  const [typedValue, setTypedValue] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      setValueRefused(null);
      setTypedValue(null);
    }
  }, [open]);
  // Whether the row was opened by Remove: Cancel then closes it again, and gives focus back to Remove.
  const openedToRemove = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const [choice, setChoice] = useState('');
  const [editingStack, setEditingStack] = useState(false);
  // Styles that follow this one (directly or through others) would end up following themselves.
  const followers = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const x of tokens) {
      const ref = isRef(x.value) ? x.value.token : null;
      if (ref && (ref === t.id || followers.has(ref)) && !followers.has(x.id)) (followers.add(x.id), (grew = true));
    }
  }
  // A colour that follows the text around it (a theme's secondary button) has no colour of its own to follow or take.
  const others = tokens.filter(
    (x) => x.group === t.group && x.id !== t.id && !followers.has(x.id) && !(x.group === 'color' && followsText(followedText(tokens, x.id)))
  );
  // What the menu shows is what Remove sends: text styles cannot keep a plain value.
  // A text style, or one a component property chooses, can only move to another style: neither keeps a plain value.
  const keepable = t.group !== 'text' && !propUses && !(used && darkBlocked);
  const options = [...(keepable ? ['__keep'] : []), ...others.map((o) => o.id)];
  // Keeping the value is the safe default. Where it can't be kept, another style takes its place everywhere it is used,
  // so that is the owner's choice to make: nothing is chosen for them.
  const replacement = options.includes(choice) ? choice : keepable ? '__keep' : '';
  const ref = linkOf(t.value, t.group);
  const follows = ref ? (tokens.find((x) => x.id === ref)?.label ?? 'a style that is no longer available') : null;
  // The value in effect, a style it follows already followed: what a link shows, and what unlinking keeps.
  const literal = followedText(tokens, t.id);
  useEffect(() => setTypedValue(null), [literal]);
  // A link to a style that is gone shows nothing to keep, so a value can be typed over it instead.
  const broken = !!ref && !literal;
  /** A picker's changes merge with each other, never with a typed value: undo returns to what was typed. */
  // Each change shows on the canvas at once and is handed to its save (lib/token-preview); a picker shows its own picks.
  const opOf = (value: unknown): Op<'token.set'> => ({ type: 'token.set', tokenId: t.id, value });
  const send = (value: unknown, key?: string, by?: 'picker') =>
    sendTokens(getState().snapshot?.state, [opOf(value)], () => commitOps([opOf(value)], `Change ${t.label}`, key), by !== 'picker');
  const set = (value: unknown, by?: 'picker') => send(value, by ? `token:${t.id}:${by}` : `token:${t.id}`, by);
  /** Linking and unlinking are steps of their own, so undo always returns to the link before. */
  const relink = (value: unknown) => send(value);
  /** A value being typed, shown on the canvas as it is typed (null: nothing to show). */
  const live = (value: string | null) => showTyped(getState().snapshot?.state, opOf(value), value);
  const remove = async () => {
    if (counting || written.length || (used && !replacement)) return;
    // Where focus goes once this row is gone: the next style, the one before, or the Add a style form.
    const row = toggle.current?.closest('.ss-custom-row');
    const list = row?.closest('.ss-custom');
    // Found before the change: once it lands this row is detached and has no neighbours left to ask.
    const neighbour = (row?.nextElementSibling ?? row?.previousElementSibling)?.getAttribute('data-token-id') ?? null;
    const after = () =>
      (neighbour ? list?.querySelector<HTMLElement>(`[data-token-id="${CSS.escape(neighbour)}"] .ss-custom-toggle`) : null) ??
      // The last one gone: Add style, or the form's Name when the form is open in its place.
      list?.querySelector<HTMLElement>('.ss-custom-add, .ss-new-style input') ??
      null;
    const r = await commitOps(
      [
        {
          type: 'token.remove',
          tokenId: t.id,
          ...(!used ? {} : replacement === '__keep' ? { detach: true } : { replacementTokenId: replacement })
        }
      ],
      `Remove ${t.label}`
    );
    if (!r?.ok) return;
    // Seen and heard (the notices are a live region), with the way back beside it.
    toast(`Removed “${t.label}”`, 'info', undoAction(r));
    requestAnimationFrame(() => after()?.focus());
  };
  const closeRemove = () => {
    setRemoving(false);
    // Back as it was before Remove was pressed, with focus on Remove again.
    if (openedToRemove.current) onOpen(false);
    openedToRemove.current = false;
    (removeButton.current ?? toggle.current)?.focus();
  };
  /** Escape steps back out of the remove step, as Cancel does. */
  const escapeRemove = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    closeRemove();
  };

  // The closed row's one line: kind, then what it is now (and what it follows, when it follows another style).
  let shown: React.ReactNode[];
  if (t.group === 'text') {
    const v = textMetrics(tokens, t.id);
    const famRef = linkOf(v?.family);
    const stack = famRef ? followedText(tokens, famRef) : String(v?.family ?? '');
    shown = v
      ? [
          sizeName(v.size),
          WEIGHT_NAMES[v.weight] ?? String(v.weight),
          famRef ? (tokens.find((x) => x.id === famRef)?.label ?? 'a font that is no longer available') : familyName(stack)
        ]
      : ['Its settings are missing'];
  } else shown = [broken ? 'No value' : t.group === 'font' ? familyName(literal) : <span className="mono">{literal}</span>];

  let fields: React.ReactNode;
  if (t.group === 'text') {
    const v = textMetrics(tokens, t.id);
    // A text style whose metrics cannot be read (hand-edited, or linked to a style that is gone) starts again from one that can.
    const restart = v ? null : tokens.find((x) => x.group === 'text' && x.id !== t.id && textMetrics(tokens, x.id));
    fields = v ? (
      <div className="ss-custom-text">
        <button type="button" className="btn btn-sm" onClick={() => onEditText(t.id)}>
          Edit text style<span className="sr-only"> {t.label}</span>
        </button>
        <span className="field-hint">Its size, weight and font are set in Text styles.</span>
      </div>
    ) : (
      <div className="ss-custom-text">
        <span className="field-hint">Its settings are missing.</span>
        {restart && (
          <button type="button" className="btn btn-sm" onClick={() => void relink(textMetrics(tokens, restart.id))}>
            Start from {restart.label}
          </button>
        )}
      </div>
    );
  } else {
    const spec = GROUPS.find((g) => g.group === t.group);
    const own =
      t.group === 'font' ? (
        <FontSelect
          id={`${uid}-value`}
          state={state}
          stack={literal}
          importable={t.label}
          fallbackChoice={false}
          onChoose={(next) => set(next)}
        />
      ) : t.group === 'color' ? (
        <span className="ss-custom-value">
          <ColorPick
            className="md"
            value={literal}
            onPick={(next) => set(next, 'picker')}
            onPreview={(next) => previewTokens(tokenPreviewId(opOf(next)), getState().snapshot?.state, [opOf(next)])}
            presets={sitePresets(tokens, t.id)}
            label={`Pick a color for ${t.label}`}
          />
          <ColorTextInput
            id={`${uid}-value`}
            className="input sm mono"
            value={literal}
            placeholder={spec?.placeholder}
            onSave={(v) => set(v)}
            onLive={live}
          />
        </span>
      ) : (
        <DraftInput
          id={`${uid}-value`}
          className="input sm mono"
          value={literal}
          placeholder={spec?.placeholder}
          aria-invalid={valueRefused ? true : undefined}
          aria-describedby={valueRefused ? `${uid}-value-note` : undefined}
          // Refused as the new-style form refuses it: the text kept, the reason and an example beside it.
          check={(v) => {
            const message = valueProblem(t.group, v);
            return message ? { message } : null;
          }}
          onProblem={(p) => setValueRefused(p?.message ?? null)}
          onCommit={(v) => (!v.trim() || valueProblem(t.group, v) ? false : set(v.trim()))}
          // Shown as typed only once it is a value the save would take.
          onLive={(v) => {
            setTypedValue(v);
            live(v.trim() && !valueProblem(t.group, v) ? v.trim() : null);
          }}
          onRevert={() => {
            setTypedValue(null);
            live(null);
          }}
        />
      );
    fields = (
      <>
        <Field label="Same as" controlId={`${uid}-link`}>
          <select
            id={`${uid}-link`}
            className="select sm"
            value={ref ?? ''}
            onChange={(e) => {
              // Linking stores the style followed; unlinking keeps the value it showed as this style's own.
              if (e.target.value) void relink({ token: e.target.value });
              else if (literal) void relink(literal);
            }}
          >
            <option value="" disabled={broken}>
              {OWN[t.group] ?? 'Its own value'}
            </option>
            {ref && !others.some((o) => o.id === ref) && <option value={ref}>{follows}</option>}
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        {ref && !broken ? (
          // Following another style, it has no value of its own to edit: what it shows now, once, under the menu that
          // can give it one ("Its own color").
          <p className="ss-custom-linked">
            {t.group === 'color' && <span className="ss-chip" style={{ background: literal }} aria-hidden="true" />}
            <span>
              Now <span className={t.group === 'font' ? undefined : 'mono'}>{t.group === 'font' ? familyName(literal) : literal}</span>
            </span>
          </p>
        ) : (
          <Field
            label="Value"
            controlId={`${uid}-value`}
            error={valueRefused}
            hint={t.group === 'color' ? (opacityWords(literal) ?? undefined) : undefined}
          >
            {own}
          </Field>
        )}
        {t.group === 'font' && !ref && <FontFallbacks state={state} stack={literal} label={t.label} onChange={(next) => set(next)} />}
        {t.group === 'font' && !ref && (
          <div className="ss-custom-stack">
            <button type="button" className="link-btn" aria-expanded={editingStack} onClick={() => setEditingStack(!editingStack)}>
              {editingStack ? 'Hide font stack' : 'Edit font stack'}
              <span className="sr-only"> for {t.label}</span>
            </button>
            {editingStack && (
              <DraftInput
                className="input sm mono"
                value={literal}
                ariaLabel={`${t.label} font stack`}
                onCommit={(v) => (v.trim() ? set(v.trim()) : false)}
              />
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <li className={`ss-custom-row${open ? ' open' : ''}${fresh ? ' fresh' : ''}`} data-ss-row data-token-id={t.id}>
      <div className="ss-custom-head">
        {/* A name cut short at two lines is said whole by the row's tooltip, on hover and on keyboard focus alike. */}
        <Tooltip clipped=".ss-custom-name">
          <button
            ref={toggle}
            type="button"
            className="ss-custom-toggle"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => {
              onOpen(!open);
              setRemoving(false);
              openedToRemove.current = false;
            }}
          >
            <DisclosureMark />
            <Mark t={t} value={literal} tokens={tokens} />
            <span className="ss-custom-spec">
              <span className="ss-custom-top">
                <span className="ss-custom-name">{t.label}</span>
                {/* Only a style in use carries a count; an unused one leaves its name the whole row (its details say so). */}
                {(used > 0 || written.length > 0) && (
                  <span className="badge ss-custom-uses">{used ? `${uses(used)}${written.length ? ' + CSS' : ''}` : 'Used in CSS'}</span>
                )}
              </span>
              {/* Each part breaks whole, so a followed style's name and a size never split across lines. */}
              <Facts className="ss-custom-meta">{[groupLabel(t.group), ...(follows ? [`Same as ${follows}`] : []), ...shown]}</Facts>
            </span>
          </button>
        </Tooltip>
        <Tooltip label="Remove" state={inUse ? 'Shows where it is used first' : undefined}>
          <button
            ref={removeButton}
            type="button"
            className="icon-btn sm ss-custom-remove-toggle"
            aria-label={`Remove ${t.label}`}
            // Only a style in use asks first; one that is not used is removed at once, and the notice's Undo brings it back.
            aria-expanded={inUse ? removing && open : undefined}
            aria-controls={inUse ? bodyId : undefined}
            onClick={() => {
              // Whether it asks first depends on the uses, which a moment from now are the project's as it stands.
              if (counting) return;
              if (!inUse) return void remove();
              if (removing && open) return closeRemove();
              // A fresh decision each time: a replacement picked and then cancelled is not kept.
              setChoice('');
              openedToRemove.current = !open;
              onOpen(true);
              setRemoving(true);
            }}
          >
            <Trash2 />
          </button>
        </Tooltip>
      </div>
      <div className="ss-custom-body" id={bodyId} hidden={!open}>
        {open &&
          (removing && written.length ? (
            // The engine refuses to remove a style CSS still names, whatever takes its place: say where, and what to do.
            <div className="ss-custom-remove" role="group" aria-label={`Remove ${t.label}`} onKeyDown={escapeRemove}>
              <p className="ss-custom-where" id={`${uid}-blocked`}>
                Written into <strong>{written.join(', ')}</strong> as <span className="mono">{tokenVar(t.id)}</span>. Change{' '}
                {written.length === 1 ? 'that' : 'those'} first, then remove it.
              </p>
              <div className="ss-custom-remove-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  aria-disabled
                  aria-describedby={`${uid}-blocked`}
                  autoFocus
                  onClick={() => {}}
                >
                  <Trash2 />
                  Remove<span className="sr-only"> {t.label}</span>
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={closeRemove}>
                  Cancel
                </button>
              </div>
            </div>
          ) : removing && used > 0 ? (
            <div className="ss-custom-remove" role="group" aria-label={`Remove ${t.label}`} onKeyDown={escapeRemove}>
              <p className="ss-custom-where" id={`${uid}-where`}>
                {where.length ? (
                  <>
                    Used in <strong>{where.join(', ')}</strong>.
                  </>
                ) : (
                  `Used in ${used === 1 ? 'one place' : `${used} places`}.`
                )}{' '}
                {/* Where the value can't be kept, the menu below asks for the style to use instead, and nothing more is said here. */}
                {keepable &&
                  (others.length
                    ? used === 1
                      ? 'That place can keep the value it shows now, or follow another style.'
                      : 'Those places can keep the value they show now, or follow another style.'
                    : used === 1
                      ? 'That place will keep the value it shows now.'
                      : 'Those places will keep the value they show now.')}
              </p>
              {others.length ? (
                <Field label="In its place" controlId={`${uid}-repl`}>
                  {/* Opening the step puts focus on its one decision. */}
                  <select
                    id={`${uid}-repl`}
                    className="select sm"
                    value={replacement}
                    aria-describedby={`${uid}-where`}
                    autoFocus
                    onChange={(e) => setChoice(e.target.value)}
                  >
                    {!keepable && (
                      <option value="" disabled>
                        Choose a style
                      </option>
                    )}
                    {keepable && (
                      <option value="__keep">{used === 1 ? 'Keep the value it shows now' : 'Keep the value they show now'}</option>
                    )}
                    {others.map((o) => (
                      <option key={o.id} value={o.id}>
                        Use {o.label}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : keepable ? null : (
                // Nothing can take its place yet: say what would let it go, instead of an empty menu.
                <p className="ss-custom-where" id={`${uid}-blocked`}>
                  There is no other {STYLE_NOUNS[t.group]} to use instead. Add one first, then remove this.
                </p>
              )}
              <div className="ss-custom-remove-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  aria-disabled={replacement ? undefined : true}
                  aria-describedby={replacement ? undefined : `${uid}-blocked`}
                  autoFocus={!others.length}
                  // Pressed before a replacement is chosen: to the choice it is waiting on.
                  onClick={() => (replacement ? void remove() : document.getElementById(`${uid}-repl`)?.focus())}
                >
                  <Trash2 />
                  Remove<span className="sr-only"> {t.label}</span>
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={closeRemove}>
                  Cancel
                </button>
              </div>
              {/* Under the actions, as the new-style form says what it needs: choosing removes it, and nothing moves. */}
              {options.length > 0 && !replacement && (
                <p className="field-hint" id={`${uid}-blocked`}>
                  Choose the style to use in its place, then remove it.
                </p>
              )}
            </div>
          ) : (
            <>
              {written.length > 0 && (
                <p className="field-hint ss-custom-used-in">
                  Written into <strong>{written.slice(0, 3).join(', ')}</strong>
                  {written.length > 3 ? ` and ${written.length - 3} more` : ''} as <span className="mono">{tokenVar(t.id)}</span>.
                </p>
              )}
              {used > 0 && (
                <p className="field-hint ss-custom-used-in">
                  {/* Context while editing, so a long list is cut short; the remove step names every place. */}
                  {where.length ? (
                    <>
                      Used in <strong>{where.slice(0, 3).join(', ')}</strong>
                      {where.length > 3 ? ` and ${where.length - 3} more` : ''}.
                    </>
                  ) : (
                    `Used in ${used === 1 ? 'one place' : `${used} places`}.`
                  )}
                </p>
              )}
              <Field label="Name" controlId={`${uid}-name`}>
                <DraftInput
                  id={`${uid}-name`}
                  className="input sm"
                  value={t.label}
                  onCommit={(v) =>
                    v.trim() ? void applyOps([{ type: 'token.rename', tokenId: t.id, label: v.trim() }], `Rename ${t.label}`) : false
                  }
                />
              </Field>
              {fields}
              {zoomGroup(t.group) && !isRef(t.value) && <FluidZoomNotes issues={fluidZoomIssuesFor(tokens, typedValue ?? literal)} />}
            </>
          ))}
      </div>
    </li>
  );
}

/** No use known yet. */
const NONE: TokenUsage = { places: new Map(), counts: {}, props: {}, written: {}, darkBlocked: [] };

/** `onEditText` opens a text style in the Text styles list, where all of its metrics are edited. */
/** `whereUsed` names the pages, shared parts, components and styles that use a style, for the remove step. */
export function CustomTokens({
  state,
  usage,
  whereUsed,
  say = () => {},
  onEditText
}: {
  state: ProjectState;
  /** The project's use of its styles as Site styles has it from the project worker; worked out here when not given. */
  usage?: ProjectAnswer<TokenUsage>;
  whereUsed?: (id: string) => string[];
  say?: (text: string) => void;
  onEditText: (id: string) => void;
}) {
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  const tokens = useMemo(() => effectiveTokens(state), [state, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  // Walks of the whole site: Site styles' answer from the project worker (#4301), or worked out here for a list shown on
  // its own. Until the answer is the project's as it stands, nothing is removed on what it says.
  const own = useMemo(() => (usage ? null : perfTimed('tokenUses', () => tokenUsage(state))), [usage ? null : state, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  const known = usage ? usage.value : own!;
  const counting = !!usage && !usage.current;
  const { counts, props: propUses, written, darkBlocked } = known ?? NONE;
  // One style open at a time, as in Text styles.
  const [open, setOpen] = useState<string | null>(null);
  // The new-style form, opened from Add style; closed, the list is all the tab shows.
  const [adding, setAdding] = useState(false);
  // A style just added: brought into view, focused and marked for a moment, since it lands among its kind.
  const [fresh, setFresh] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const behavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
  useEffect(() => {
    if (!fresh) return;
    // Its row may draw a frame after the save is answered: look for it for a few frames.
    let frame = 0;
    let tries = 0;
    const find = () => {
      const row = root.current?.querySelector<HTMLElement>(`[data-token-id="${CSS.escape(fresh)}"]`);
      if (!row) return void (tries++ < 10 && (frame = requestAnimationFrame(find)));
      row.scrollIntoView({ block: 'nearest', behavior: behavior() });
      row.querySelector<HTMLElement>('.ss-custom-toggle')?.focus({ preventScroll: true });
    };
    find();
    const timer = setTimeout(() => setFresh(null), 1800);
    return () => (cancelAnimationFrame(frame), clearTimeout(timer));
  }, [fresh]);
  const added = (id: string) => {
    setAdding(false);
    setFresh(id);
    // A text style is edited in Text: opened, its row shows the way there.
    setOpen(id.startsWith('text.') ? id : null);
  };
  /** Put the form away, focus back on Add style. */
  const cancel = () => {
    setAdding(false);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.ss-custom-add')?.focus());
  };
  // Kept together by kind, in the order the Kind menu lists them, and in the order they were added within a kind.
  const custom = tokens
    .filter((t) => state.tokens.custom.some((c) => c.id === t.id))
    .map((t, i) => ({ t, i }))
    .sort((a, b) => groupOrder(a.t.group) - groupOrder(b.t.group) || a.i - b.i)
    .map(({ t }) => t);
  const add = (
    <button
      type="button"
      className="btn btn-sm ss-custom-add"
      onClick={() => {
        // One thing open at a time: a row left open (or its remove step) closes as the form opens.
        setOpen(null);
        setAdding(true);
      }}
    >
      <Plus /> Add style
    </button>
  );
  return (
    <div className="ss-custom" ref={root}>
      {/* The tab names the list, so it carries no heading of its own: how many there are and Add style, or with none yet,
          what they are for and Add style. The form opens in Add style's place. */}
      {custom.length ? (
        // The form opens in the count's place, right above the list.
        !adding && (
          <div className="ss-custom-bar">
            <span className="ss-custom-count">{custom.length === 1 ? '1 style' : `${custom.length} styles`}</span>
            {add}
          </div>
        )
      ) : (
        <div className="ss-custom-empty">
          <p className="ss-custom-intro">
            Colors, sizes, fonts and text styles of your own, for what the theme doesn’t have. Pick them in the Inspector like any site
            style.
          </p>
          {!adding && add}
        </div>
      )}
      {adding && <NewStyle tokens={tokens} state={state} say={say} onAdded={added} onCancel={cancel} />}
      {custom.length > 0 && (
        <ul className="ss-custom-list" aria-label="Your styles">
          {custom.map((t) => (
            <StyleRow
              key={t.id}
              t={t}
              fresh={fresh === t.id}
              uses={counts[t.id] ?? 0}
              propUses={propUses[t.id] ?? 0}
              where={whereUsed?.(t.id) ?? []}
              darkBlocked={darkBlocked.includes(t.id)}
              counting={counting}
              written={written[t.id] ?? []}
              tokens={tokens}
              state={state}
              open={open === t.id}
              onOpen={(o) => setOpen(o ? t.id : null)}
              onEditText={onEditText}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
