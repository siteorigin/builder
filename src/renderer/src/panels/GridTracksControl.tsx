import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ArrowLeft, ArrowRight, Copy, Plus, X } from 'lucide-react';
import type { StyleValue } from '@shared/types';
import {
  MAX_GRID_TRACKS,
  autoFitBlocker,
  readTrackList,
  stepTrackSize,
  switchTrackMode,
  trackListError,
  trackListKind,
  trackText,
  writeTrackList,
  type GridTrack,
  type TrackList
} from '@shared/grid-tracks';
import { trackBreadth } from '@shared/styles';
import { SITE_GRID_PRESET } from '@shared/site-grid';
import { DraftInput, Segmented, openMenus, type DraftHandle } from '../components/ui';
import { Tooltip } from '../components/Tooltip';

/** What a property's tracks are called, one and many. */
const NOUN: Record<string, [string, string]> = {
  gridTemplate: ['column', 'columns'],
  gridTemplateRows: ['row', 'rows'],
  gridAutoRows: ['row height', 'row heights'],
  gridAutoColumns: ['column width', 'column widths']
};
const nounOf = (propId: string) => NOUN[propId] ?? ['track', 'tracks'];
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Track text as the project stores it: on one line, with single spaces. */
const tidy = (text: string) => text.trim().replace(/\s+/g, ' ');

/**
 * A grid's track sizes (#4598): Column sizes, Row sizes, Row heights and Extra column widths, as a row of tracks with
 * Add, and a popover for each track to size it as one size (Default) or minmax(min, max), move it, duplicate it or
 * remove it. Column sizes can repeat their one track as many times as fit (Auto-fit). A preset menu and Edit as CSS
 * sit beside them; a value the tracks cannot show (auto-fill, a repeat too long to write out) stays text, edited as
 * text, and is never rewritten until it is changed. Nothing is written that the property does not take.
 */
export function GridTracksControl({
  propId,
  label,
  value,
  under,
  fallback,
  options,
  clears,
  describedBy,
  onSet
}: {
  propId: string;
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  /** The tracks in effect where nothing is set here or shows through: Columns' equal columns, for Column sizes. */
  fallback?: { text: string; from: string };
  options?: Array<{ value: string; label: string }>;
  /**
   * Taking every track away (or Row heights and Extra column widths back to auto) removes the rule, since nothing
   * else shows through; otherwise those write auto, so a size from elsewhere does not come back.
   */
  clears: boolean;
  describedBy?: string;
  onSet: (v: StyleValue | null) => unknown;
}) {
  const kind = trackListKind(propId);
  const [one, many] = nounOf(propId);
  // What was sent and has not come back as the saved value yet, oldest first ('' for the rule removed): the tracks
  // show the newest, and the next change is made to it, so two made before the first save lands both hold.
  const saved = value === undefined ? '' : tidy(String(value));
  const sent = useRef<Array<{ text: string; opens: number; reshapes: boolean }>>([]);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    const at = sent.current.findIndex((e) => e.text === saved);
    sent.current = at < 0 ? [] : sent.current.slice(at + 1);
    setPending(sent.current.at(-1)?.text ?? null);
  }, [saved]);
  const here = pending === null ? value : pending === '' ? undefined : pending;
  const showing = here ?? under;
  const shownText = typeof showing === 'string' ? showing.trim() : showing === undefined ? '' : String(showing);
  const fromFallback = showing === undefined && !!fallback;
  const text = fromFallback ? fallback!.text : shownText;
  const read = text ? readTrackList(text, kind) : null;
  // Row heights and Extra column widths are auto where nothing sets them.
  const list: TrackList | null =
    read ?? (text ? null : { tracks: kind === 'auto' ? [{ kind: 'size', size: 'auto' }] : [], autoFit: false });
  const custom = list === null;
  // Match site grid (#4902) has no tracks of its own to show or edit: the site's grid sets them.
  const site = kind === 'columns' && text === SITE_GRID_PRESET;
  const latest = useRef(list);
  latest.current = list;

  const [asText, setAsText] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  // Counts the popovers opened, so a refused save can tell one opened after it from one it was made in.
  const opens = useRef(0);
  useEffect(() => {
    if (open !== null) opens.current++;
  }, [open]);
  const recheck = useRef<{ at: number; track: string | null; count: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus());
  // Another size, state or saved value moving under an open track that is no longer there closes it.
  useEffect(() => {
    const was = recheck.current;
    recheck.current = null;
    if (open === null) return;
    if (!list || open >= list.tracks.length) return setOpen(null);
    if (was && was.at === open && (was.count !== list.tracks.length || was.track !== trackText(list.tracks[open]))) setOpen(null);
  }, [open, list]);

  // The fields here all write this one property: they count as one control, so a save from one is no change another's
  // author did not see.
  const owner = useRef({}).current;
  /**
   * Send a value (null removes the rule), shown at once and kept until it lands or is refused. Row heights or Extra
   * column widths set to auto, however they are set, take the rule away where nothing else shows through.
   */
  const send = (raw: string | null, reshapes = true) => {
    const text = raw === null ? null : tidy(raw);
    const written = kind === 'auto' && text?.toLowerCase() === 'auto' && clears ? null : text;
    // The same as what shows is no change, once nothing is in flight: while a save is, this one may be what is left
    // if that one is refused.
    if (!sent.current.length && written === (here === undefined ? null : tidy(String(here)))) return;
    const mark = { text: written ?? '', opens: opens.current, reshapes };
    sent.current.push(mark);
    setPending(mark.text);
    const refused = () => {
      const at = sent.current.indexOf(mark);
      if (at < 0) return;
      sent.current.splice(at, 1);
      setPending(sent.current.at(-1)?.text ?? null);
      // The tracks go back to what was saved. A popover opened since a save that added, removed or moved tracks (on
      // where one went) is checked once they have: on another track there now, it closes. One size changing back
      // leaves every popover on the track it was opened on.
      const at2 = openRef.current;
      const now = latest.current;
      if (at2 !== null && mark.reshapes && opens.current !== mark.opens)
        recheck.current = { at: at2, track: now?.tracks[at2] ? trackText(now.tracks[at2]) : null, count: now?.tracks.length ?? 0 };
    };
    // A save that lands makes every older one moot: only it stays, until the saved value moves on.
    const landed = () => {
      const at = sent.current.indexOf(mark);
      if (at > 0) sent.current = sent.current.slice(at);
    };
    void Promise.resolve(onSet(written)).then((r) => (r === null || r === false ? refused() : landed()), refused);
  };

  /** Save a list of tracks. Returns why it cannot be written, or null once it is sent. */
  const save = (next: TrackList): string | null => {
    const auto = next.tracks.length === 1 && next.tracks[0].kind === 'size' && next.tracks[0].size.trim().toLowerCase() === 'auto';
    let written: string | null;
    // Row heights or Extra column widths back at auto take the rule away, where nothing else would show through;
    // otherwise auto is written over what would. Column or Row sizes with no tracks left go back to what is under them.
    if (kind === 'auto' && (!next.tracks.length || auto)) written = 'auto';
    // Sizes from elsewhere would show again: none keeps them off, as Named areas does.
    else if (!next.tracks.length) written = clears ? null : 'none';
    else {
      written = writeTrackList(next);
      const error = trackListError(written, kind);
      if (error) return error;
      // The same tracks in the same order (two equal ones swapped, a repeat read out) are no change.
      const now = latest.current;
      if (!sent.current.length && now && now.autoFit === next.autoFit && writeTrackList(now) === written) return null;
    }
    const now = latest.current;
    // Tracks added, removed or moved, rather than one size changed in its place.
    const reshapes =
      !now ||
      now.tracks.length !== next.tracks.length ||
      now.tracks.filter((t, i) => trackText(t) !== trackText(next.tracks[i])).length > 1;
    send(written, reshapes);
    return null;
  };
  const change = (next: TrackList) => setProblem(save(next));
  const blank = (): GridTrack => ({ kind: 'size', size: kind === 'auto' || kind === 'rows' ? 'auto' : '1fr' });
  const full = (l: TrackList) => l.tracks.length >= MAX_GRID_TRACKS;
  const addBlocked = (l: TrackList | null) =>
    !l
      ? 'This value is custom text: edit it as CSS.'
      : l.autoFit
        ? `Auto-fit repeats one ${one}. Turn it off to add another.`
        : full(l)
          ? `A grid takes up to ${MAX_GRID_TRACKS} ${many}.`
          : null;

  const add = () => {
    const l = latest.current;
    if (!l || addBlocked(l)) return;
    // A new track copies the last one, so equal columns stay equal.
    const next = { ...l, tracks: [...l.tracks, l.tracks.at(-1) ?? blank()] };
    const error = save(next);
    setProblem(error);
    if (!error) setOpen(next.tracks.length - 1);
  };
  const duplicate = (i: number) => {
    const l = latest.current;
    if (!l || addBlocked(l)) return;
    const tracks = [...l.tracks.slice(0, i + 1), l.tracks[i], ...l.tracks.slice(i + 1)];
    const error = save({ ...l, tracks });
    setProblem(error);
    if (!error) setOpen(i + 1);
  };
  const move = (i: number, by: -1 | 1) => {
    const l = latest.current;
    const to = i + by;
    if (!l || to < 0 || to >= l.tracks.length) return;
    const tracks = [...l.tracks];
    [tracks[i], tracks[to]] = [tracks[to], tracks[i]];
    const error = save({ ...l, tracks });
    setProblem(error);
    if (!error) setOpen(to);
  };
  const remove = (i: number) => {
    const l = latest.current;
    if (!l) return;
    const tracks = l.tracks.filter((_, at) => at !== i);
    setOpen(null);
    setProblem(save({ tracks, autoFit: l.autoFit && tracks.length === 1 }));
    focus(tracks.length ? `[data-track="${Math.min(i, tracks.length - 1)}"]` : '[data-track-add]');
  };
  const setTrack = (i: number, track: GridTrack): string | null => {
    const l = latest.current;
    if (!l) return null;
    return save({ ...l, tracks: l.tracks.map((t, at) => (at === i ? track : t)) });
  };
  const fitBlocked = kind === 'columns' ? autoFitBlocker(list) : null;
  const toggleFit = () => {
    const l = latest.current;
    if (!l || (!l.autoFit && autoFitBlocker(l))) return;
    change({ ...l, autoFit: !l.autoFit });
  };

  const presetValue = options?.find((o) => o.value === shownText && here !== undefined)?.value ?? '';
  const textMode = custom || asText;
  const count =
    site && !asText
      ? 'Site grid'
      : !list
        ? 'Custom'
        : list.autoFit
          ? `As many ${many} as fit`
          : list.tracks.length
            ? `${list.tracks.length} ${list.tracks.length === 1 ? one : many}`
            : `No ${many}`;
  const inherited = here === undefined && (under !== undefined || fromFallback);
  const blockedAdd = addBlocked(list);
  return (
    <div className="style-tracks" ref={root} role="group" aria-label={label} aria-describedby={describedBy}>
      <div className="style-tracks-head">
        <span className="style-tracks-count">{count}</span>
        {!!options?.length && (
          <select
            className="select sm style-tracks-presets"
            value={presetValue}
            aria-label={`${label} preset`}
            onChange={(e) => {
              if (!e.target.value) return;
              setOpen(null);
              setProblem(null);
              send(e.target.value);
            }}
          >
            <option value="">Presets</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
        {(!custom || site) && (
          <Tooltip label={asText ? (site ? 'Show the site grid' : 'Edit as tracks') : 'Edit as CSS'}>
            <button
              type="button"
              className="btn sm ghost style-tracks-mode"
              aria-pressed={asText}
              onClick={() => {
                setOpen(null);
                setAsText(!asText);
              }}
            >
              CSS
            </button>
          </Tooltip>
        )}
        {!textMode && (
          <Tooltip label={`Add ${one}`} state={blockedAdd ?? undefined}>
            <button
              type="button"
              className="icon-btn sm"
              aria-label={`Add ${one}`}
              data-track-add
              aria-disabled={!!blockedAdd || undefined}
              onClick={add}
            >
              <Plus aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
      {inherited && (
        <p className="style-custom-hint">
          {fromFallback ? `Showing ${fallback!.from}.` : `Showing the ${many} from elsewhere.`} A change here saves {many} of its own.
        </p>
      )}
      {site && !asText ? (
        <p className="style-custom-hint" data-site-grid>
          The site's columns and the gutter between them, from Site styles, Layout: up to 8 on a tablet. Choose another preset, or Edit as
          CSS, to set columns of its own.
        </p>
      ) : textMode ? (
        <TracksText
          key={shownText}
          kind={kind}
          label={label}
          value={here === undefined ? '' : shownText}
          placeholder={shownText || (kind === 'auto' ? 'auto' : undefined)}
          custom={custom}
          owner={owner}
          onSet={(t) => {
            setProblem(null);
            send(t);
          }}
        />
      ) : (
        list.tracks.length > 0 && (
          <ol className={`style-tracks-list${inherited ? ' is-inherited' : ''}`} aria-label={capital(many)}>
            {list.autoFit && (
              <li className="style-tracks-fit-mark" aria-hidden="true">
                auto-fit
              </li>
            )}
            {list.tracks.map((t, i) => (
              <li key={i}>
                <button
                  type="button"
                  className="style-track"
                  data-track={i}
                  aria-haspopup="dialog"
                  aria-expanded={open === i}
                  aria-label={`${capital(one)} ${i + 1}: ${trackText(t)}`}
                  onClick={() => {
                    setProblem(null);
                    setOpen(open === i ? null : i);
                  }}
                >
                  {trackText(t)}
                </button>
              </li>
            ))}
          </ol>
        )
      )}
      {kind === 'columns' && (!textMode || custom) && (
        <div className="style-tracks-fit">
          <Tooltip label="Auto-fit" state={fitBlocked ?? 'Repeats the column as many times as fit, wrapping the rest'}>
            <button
              type="button"
              role="switch"
              className="switch"
              aria-checked={!!list?.autoFit}
              aria-disabled={!!fitBlocked || undefined}
              aria-labelledby={`${id}-fit`}
              aria-describedby={fitBlocked ? `${id}-fit-why` : undefined}
              onClick={toggleFit}
            />
          </Tooltip>
          <span id={`${id}-fit`}>Auto-fit</span>
          {fitBlocked && (
            <span id={`${id}-fit-why`} className="sr-only">
              {fitBlocked}
            </span>
          )}
        </div>
      )}
      {problem && (
        <div className="field-error style-custom-error" role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
      {open !== null && list && list.tracks[open] && (
        <TrackPopover
          key={open}
          anchor={() => root.current?.querySelector<HTMLElement>(`[data-track="${open}"]`) ?? root.current}
          title={`${capital(one)} ${open + 1}`}
          track={list.tracks[open]}
          index={open}
          total={list.tracks.length}
          autoFit={list.autoFit}
          addBlocked={blockedAdd}
          removeLabel={list.tracks.length > 1 || !clears ? 'Remove' : kind === 'auto' ? 'Back to auto' : `Reset ${label}`}
          // The only track of the equal columns Columns makes has nothing here to reset.
          removeBlocked={
            list.tracks.length === 1 && kind !== 'auto' && here === undefined && clears
              ? `These ${many} come from Columns: change Columns instead.`
              : null
          }
          owner={owner}
          check={(track) => {
            const l = latest.current;
            if (!l) return null;
            const next = { ...l, tracks: l.tracks.map((t, at) => (at === open ? track : t)) };
            return trackListError(writeTrackList(next), kind);
          }}
          onChange={(track) => setTrack(open, track)}
          onMove={(by) => move(open, by)}
          onDuplicate={() => duplicate(open)}
          onRemove={() => remove(open)}
          onClose={(refocus) => {
            const at = open;
            setOpen(null);
            if (refocus) focus(`[data-track="${at}"]`);
          }}
        />
      )}
    </div>
  );
}

/** The value as CSS text, checked as the property checks it: refused text stays with its reason, never sent. */
function TracksText({
  kind,
  label,
  value,
  placeholder,
  custom,
  owner,
  onSet
}: {
  kind: ReturnType<typeof trackListKind>;
  owner: object;
  label: string;
  value: string;
  placeholder?: string;
  custom: boolean;
  onSet: (v: string | null) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const hintId = useId();
  const check = (t: string) => {
    const err = t.trim() ? trackListError(t.trim(), kind) : null;
    return err ? { message: err } : null;
  };
  return (
    <>
      <DraftInput
        shares={owner}
        className="input sm grow style-input mono"
        value={value}
        placeholder={placeholder}
        check={check}
        onProblem={(p) => setProblem(p?.message ?? null)}
        onCommit={(t) => (t.trim() ? (check(t) ? false : onSet(t.trim())) : onSet(null))}
        ariaLabel={`${label} CSS value`}
        aria-invalid={problem ? true : undefined}
        aria-describedby={[problem ? problemId : undefined, custom ? hintId : undefined].filter(Boolean).join(' ') || undefined}
      />
      {custom && !problem && (
        <p className="style-custom-hint" id={hintId}>
          These sizes are written as CSS the track editor cannot show. Edit them here.
        </p>
      )}
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem} <span className="field-saved">Not saved.</span>
        </div>
      )}
    </>
  );
}

/**
 * One track's sizes, over its button: non-modal, it closes on Escape (focus back to the track), a press outside, or
 * Tab past either end. Default is one size; Min/Max a minmax() pair. The arrow keys step a size in its own unit.
 */
function TrackPopover({
  anchor,
  title,
  track,
  index,
  total,
  autoFit,
  addBlocked,
  removeLabel,
  removeBlocked,
  owner,
  check,
  onChange,
  onMove,
  onDuplicate,
  onRemove,
  onClose
}: {
  /** The track's button, looked up as it is needed: a track just added is drawn after the popover first is. */
  anchor: () => HTMLElement | null;
  title: string;
  track: GridTrack;
  index: number;
  total: number;
  autoFit: boolean;
  addBlocked: string | null;
  /** What Remove says: removing the only track resets the property, or for an auto track sets it back to auto. */
  removeLabel: string;
  /** Why Remove does nothing here, or null. */
  removeBlocked: string | null;
  /** What every field writing this property shares (DraftInput's `shares`). */
  owner: object;
  check: (track: GridTrack) => string | null;
  onChange: (track: GridTrack) => string | null;
  onMove: (by: -1 | 1) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onClose: (refocus: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [modeProblem, setModeProblem] = useState<string | null>(null);

  // Global shortcuts stand aside while it is open, as for a menu.
  useEffect(() => {
    openMenus.count++;
    return () => {
      openMenus.count--;
    };
  }, []);

  // Under the track, flipped above when the window has no room below, kept 8px inside it.
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      if (!el) return;
      const from = anchor();
      if (!from?.isConnected) return close.current(false);
      const a = from.getBoundingClientRect();
      const h = el.offsetHeight;
      const w = el.offsetWidth;
      const below = a.bottom + 6;
      const top = below + h <= innerHeight - 8 ? below : Math.max(8, a.top - 6 - h);
      const left = Math.max(8, Math.min(a.left, innerWidth - 8 - w));
      setAt((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  });

  /**
   * Leaving it (a press outside, or in the page preview): a field being typed in commits first, as
   * leaving any field does, and text it refuses keeps the popover open, with focus back on that field and its reason
   * beside it. Otherwise it closes.
   */
  const leave = useRef(() => {});
  leave.current = () => {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement && box.current?.contains(el)) flushSync(() => el.blur());
    const refused = box.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (refused) return void requestAnimationFrame(() => refused.focus({ preventScroll: true }));
    close.current(false);
  };
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor()?.contains(t)) return;
      leave.current();
    };
    // Focus let go to the page (a field that committed on Enter, or put its saved size back): Escape still closes it.
    const escape = (e: globalThis.KeyboardEvent) => {
      // A key pressed inside is the popover's own (a refused field's Escape puts its size back, and lets go of focus).
      if (box.current?.contains(e.target as Node)) return;
      if (e.key !== 'Escape' || (document.activeElement && document.activeElement !== document.body)) return;
      e.preventDefault();
      close.current(true);
    };
    // A press in the page preview never reaches this window: it shows as focus moving into the preview's frame.
    // Switching to another app leaves focus where it was, and the popover open.
    const frame = () =>
      setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement) leave.current();
      }, 0);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', frame);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Focus moves in once it is placed.
  const placed = !!at;
  useEffect(() => {
    if (placed) box.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
  }, [placed]);

  const setMode = (to: GridTrack['kind']) => {
    if (to === track.kind) return;
    setModeProblem(onChange(switchTrackMode(track, to, autoFit)));
  };
  const field = (which: 'size' | 'min' | 'max', name: string) => {
    const shown = track.kind === 'size' ? track.size : which === 'min' ? track.min : track.max;
    const make = (text: string): GridTrack =>
      track.kind === 'size' ? { kind: 'size', size: text } : which === 'min' ? { ...track, min: text } : { ...track, max: text };
    // One size per field: a list or a repeat belongs in Edit as CSS.
    const one = (t: string) => {
      const size = trackBreadth(t);
      if (!size) return `"${t.slice(0, 40)}" is not one size. Use one of: 1fr, a length such as 16rem, auto, min-content or max-content.`;
      if (which === 'min' && size.kind === 'fr') return 'Min cannot be an fr share: use a length, auto, min-content or max-content.';
      return check(make(t));
    };
    return (
      <TrackSizeField key={`${track.kind}:${which}`} name={name} value={shown} owner={owner} check={one} onSet={(t) => onChange(make(t))} />
    );
  };

  return createPortal(
    <div
      ref={box}
      className="style-track-pop"
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      style={at ? { left: at.left, top: at.top } : { visibility: 'hidden', left: 0, top: 0 }}
      onKeyDown={(e) => {
        if (e.key === 'Tab') {
          // Tabbing past either end leaves the popover for its track, so the place in the panel is kept.
          const stops = [...(box.current?.querySelectorAll<HTMLElement>('input, button, [tabindex]') ?? [])].filter(
            (n) => n.tabIndex >= 0 && !(n as HTMLButtonElement).disabled && n.offsetParent
          );
          const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
          if (edge && document.activeElement !== edge) return;
          e.preventDefault();
          close.current(true);
          return;
        }
        if (e.key !== 'Escape') return;
        // A field holding refused text takes the first Escape itself, to put the saved size back.
        if ((e.target as HTMLElement).getAttribute('aria-invalid') === 'true') return;
        e.preventDefault();
        e.stopPropagation();
        close.current(true);
      }}
    >
      <div className="style-track-pop-head">
        <span id={titleId} className="style-track-pop-title">
          {title}
        </span>
        <Tooltip label="Close">
          <button type="button" className="icon-btn sm" aria-label="Close" onClick={() => close.current(true)}>
            <X aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <div className="style-track-pop-mode">
        <Segmented<GridTrack['kind']>
          full
          label="Size as"
          value={track.kind}
          onChange={setMode}
          options={[
            { value: 'size', label: 'Default', tip: 'One size' },
            { value: 'minmax', label: 'Min/Max', tip: 'Never narrower than Min, never wider than Max' }
          ]}
        />
      </div>
      {track.kind === 'size' ? (
        field('size', 'Size')
      ) : (
        <div className="style-track-pop-pair">
          {field('min', 'Min')}
          {field('max', 'Max')}
        </div>
      )}
      {modeProblem && (
        <div className="field-error style-custom-error" role="alert">
          {modeProblem} <span className="field-saved">Not saved.</span>
        </div>
      )}
      <div className="style-track-pop-actions">
        <Tooltip label="Move earlier">
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Move earlier"
            aria-disabled={index === 0 || undefined}
            onClick={() => index > 0 && onMove(-1)}
          >
            <ArrowLeft aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip label="Move later">
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Move later"
            aria-disabled={index === total - 1 || undefined}
            onClick={() => index < total - 1 && onMove(1)}
          >
            <ArrowRight aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip label="Duplicate" state={addBlocked ?? undefined}>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Duplicate"
            aria-disabled={!!addBlocked || undefined}
            onClick={() => !addBlocked && onDuplicate()}
          >
            <Copy aria-hidden="true" />
          </button>
        </Tooltip>
        <span className="style-track-pop-gap" />
        <Tooltip label={removeLabel} state={removeBlocked ?? undefined}>
          <button
            type="button"
            className="btn sm ghost"
            aria-disabled={!!removeBlocked || undefined}
            onClick={() => !removeBlocked && onRemove()}
          >
            {removeLabel}
          </button>
        </Tooltip>
      </div>
    </div>,
    document.body
  );
}

/** One size of a track, checked in its place before it is saved; ArrowUp and ArrowDown step it in its own unit. */
function TrackSizeField({
  name,
  value,
  owner,
  check,
  onSet
}: {
  name: string;
  value: string;
  owner: object;
  check: (text: string) => string | null;
  onSet: (text: string) => string | null;
}) {
  const handle = useRef<DraftHandle | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const inputId = useId();
  const refuse = (t: string) => {
    const err = t.trim() ? check(t.trim()) : 'Give a size, such as 1fr, 16rem or auto.';
    return err ? { message: err } : null;
  };
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement)) return;
    // Enter commits by letting go of the field; text it refuses keeps focus there, so Escape puts the size back
    // rather than closing the popover over it.
    if (e.key === 'Enter' && !e.nativeEvent.isComposing)
      return void requestAnimationFrame(() => {
        if (input.isConnected && input.getAttribute('aria-invalid') === 'true') input.focus({ preventScroll: true });
      });
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing || input.readOnly) return;
    const next = stepTrackSize(input.value, e.key === 'ArrowUp' ? 1 : -1, e.shiftKey);
    if (next === null) return;
    e.preventDefault();
    if (next !== input.value.trim()) handle.current?.commit(next, { inPlace: true });
  };
  return (
    <div className="style-track-pop-field" onKeyDownCapture={keys}>
      <label htmlFor={inputId}>{name}</label>
      <DraftInput
        id={inputId}
        shares={owner}
        className="input sm style-input mono"
        value={value}
        handle={handle}
        check={refuse}
        onProblem={(p) => setProblem(p?.message ?? null)}
        onCommit={(t) => (refuse(t) ? false : onSet(t.trim()) ? false : undefined)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? problemId : undefined}
      />
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem}
        </div>
      )}
    </div>
  );
}
