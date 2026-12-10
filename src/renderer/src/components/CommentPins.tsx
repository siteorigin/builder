/**
 * Comment pin mode's controls on the canvas (#4547, lib/comment-pins): the numbered markers over the page, each on the
 * element it was dropped on (dragged onto another to move it), the editor beside the open one, and the bar at the
 * canvas's foot with the count, Send and Exit. A sent pin (#4548) shows its request's status on its marker and opens a
 * read-only card instead of the editor, with Show in chat and Reopen.
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject
} from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  CircleAlert,
  CircleDashed,
  CircleHelp,
  CircleStop,
  Crop,
  ImagePlus,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  MessageSquarePlus,
  RotateCcw,
  Send,
  StickyNote,
  Trash2,
  X,
  type LucideIcon
} from 'lucide-react';
import {
  pinBreakpoint,
  pinWidthLabel,
  MAX_PIN_IMAGES,
  MAX_PIN_TEXT,
  type CommentPin,
  type PinContent,
  type PinStatus
} from '@shared/comment-pins';
import { refExists } from '@shared/model';
import { scopeForWidth } from '@shared/styles';
import { getState, setState, toast, useOverlay, useStore } from '../store';
import {
  clearDonePins,
  closePin,
  commentModeOn,
  cropPin,
  everKept,
  exitCommentMode,
  movePin,
  openPin,
  pagePins,
  pinKey,
  pinNoteDraft,
  pinTally,
  removePinCrop,
  reopenPin,
  savePinAsNote,
  sendablePins,
  sendPins,
  shownPins,
  showPinTurn,
  withDraftsKept,
  withoutPin,
  withPinDraft,
  withPinIncluded
} from '../lib/comment-pins';
import { pointPin } from '../lib/canvas-capture';
import {
  draftOffset,
  editedDraft,
  insertMention,
  mentionMenuShows,
  mentionOptions,
  mentionQuery,
  shownDraft,
  shownOffset,
  wholeMentionAt
} from '../lib/chatMentions';
import { attachableRef } from '../lib/chatDrafts';
import { imageLabels } from '../lib/chatQuestions';
import { isImeComposing } from '../lib/ime';
import { plural } from '../lib/storage';
import { MentionMarks, MentionMenu } from '../panels/chat/Mentions';
import { ImageChips } from './ChatImages';
import { ScreenshotChips } from './ScreenshotChips';
import { Tooltip } from './Tooltip';
import { useMenu } from './ui';
import { aiUnconnected } from '../lib/ai-features';
import './CommentPins.css';

/** How far the pointer goes before a press on a marker is a drag, in pixels. */
const DRAG_PX = 4;

/** The pins the canvas shows now (lib/comment-pins, `shownPins`), the same list while nothing it reads changes. */
function useShownPins(): CommentPin[] {
  const ids = useStore((s) =>
    shownPins(s)
      .map((p) => p.id)
      .join(' ')
  );
  const pins = useStore((s) => s.commentPins);
  return useMemo(() => {
    const shown = new Set(ids.split(' '));
    return pins.pins.filter((p) => shown.has(p.id)).sort((a, b) => a.number - b.number);
  }, [ids, pins]);
}

/**
 * Whether `text` would make a comment longer than a pin keeps (and longer than `was`): refused whole, with a word on
 * why, while what was pasted can still be pasted again shorter.
 */
function tooLong(text: string, was: string): boolean {
  if (text.length <= MAX_PIN_TEXT || text.length <= was.length) return false;
  toast(`A pin’s comment can be up to ${MAX_PIN_TEXT.toLocaleString('en')} characters.`, 'info');
  return true;
}

/** A short line of what a pin says, for its marker's name and the bar's list. */
const excerpt = (c: PinContent) => {
  const words = shownDraft(c.text).text.replace(/\s+/g, ' ').trim();
  return words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words || (c.assetIds.length ? 'An image' : 'No comment yet');
};

/** What a sent pin's status is called, what it means, and its glyph. */
const STATUS: Record<PinStatus, { word: string; says: string; icon: LucideIcon }> = {
  working: { word: 'Working', says: 'The AI is working on this pin.', icon: LoaderCircle },
  'needs-you': { word: 'Needs you', says: 'The AI asked a question. Answer it in the AI chat.', icon: CircleHelp },
  done: { word: 'Done', says: 'The AI finished this request.', icon: Check },
  unfinished: {
    word: 'Unfinished',
    says: 'The request ended before all of it was done. Continue it in the AI chat, or reopen the pin to send it again.',
    icon: CircleDashed
  },
  stopped: { word: 'Stopped', says: 'The request was stopped before it finished. Reopen the pin to send it again.', icon: CircleStop },
  failed: { word: 'Failed', says: 'The request failed. The AI chat says why. Reopen the pin to send it again.', icon: CircleAlert },
  interrupted: {
    word: 'Interrupted',
    says: 'The request ended without a result, as when the app closes while it runs. Reopen the pin to send it again.',
    icon: CircleDashed
  }
};

/** Beside its marker, inside the window: to its right, or to its left where there is no room, and moved up to fit. */
function usePlacedBeside(ref: RefObject<HTMLDivElement | null>, marker: () => HTMLElement | null) {
  useLayoutEffect(() => {
    const el = ref.current;
    const m = marker();
    if (!el || !m) return;
    const r = m.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 10;
    const left = r.right + gap + w <= innerWidth - 8 ? r.right + gap : Math.max(8, r.left - gap - w);
    const top = Math.min(Math.max(8, r.top - 12), Math.max(8, innerHeight - h - 8));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  });
}

/** A press anywhere else in the window closes it, as Done does: not one in a menu or dialog it opened. */
function useClosedOutside(ref: RefObject<HTMLDivElement | null>, marker: () => HTMLElement | null) {
  useEffect(() => {
    const down = (e: globalThis.PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t || ref.current?.contains(t) || marker()?.contains(t)) return;
      if (t.closest('.menu, .overlay-backdrop, .tip, [data-radix-popper-content-wrapper]')) return;
      closePin();
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [ref, marker]);
}

/**
 * The markers over the page, in the canvas's overlay (`z` its zoom; `width` and `height` how much of the page shows):
 * each where the page measured its element, at the place in it the pin was dropped.
 */
export function CommentPinLayer({ z, width, height }: { z: number; width: number; height: number }) {
  const pins = useShownPins();
  const boxes = useOverlay((s) => s.marks);
  const open = useStore((s) => s.openPin);
  const markers = useRef(new Map<string, HTMLButtonElement>());
  const shown = pins.flatMap((p) => {
    const key = pinKey(p);
    const b = Object.hasOwn(boxes, key) ? boxes[key] : null;
    if (!b) return [];
    const x = (b.x + p.offset.x * b.width) * z;
    const y = (b.y + p.offset.y * b.height) * z;
    return [{ pin: p, x, y, inView: x >= 0 && y >= 0 && x <= width && y <= height }];
  });
  const openShown = shown.find((m) => m.pin.id === open && m.inView);
  // The open pin's marker scrolled out of the canvas, or gone from it (its element hidden): its editor closes as a click
  // outside it would, never left open unseen. One the page hasn't measured where it now is (just dropped or moved) keeps it.
  const shownKey = openShown ? pinKey(openShown.pin) : null;
  const openPinNow = pins.find((p) => p.id === open);
  const openKey = openPinNow ? pinKey(openPinNow) : null;
  const measuredOpen = useRef<string | null>(null);
  useEffect(() => {
    if (shownKey) measuredOpen.current = shownKey;
    else if (openKey && measuredOpen.current === openKey) closePin();
  }, [shownKey, openKey]);
  if (!pins.length) return null;
  return (
    <div className="comment-pin-layer">
      {shown.map((m) =>
        m.inView ? (
          <Marker
            key={m.pin.id}
            pin={m.pin}
            x={m.x}
            y={m.y}
            open={m.pin.id === open}
            set={(el) => (el ? markers.current.set(m.pin.id, el) : markers.current.delete(m.pin.id))}
          />
        ) : null
      )}
      {openShown &&
        (openShown.pin.sent ? (
          <SentPinCard key={openShown.pin.id} pin={openShown.pin} marker={() => markers.current.get(openShown.pin.id) ?? null} />
        ) : (
          <PinEditor key={openShown.pin.id} pin={openShown.pin} marker={() => markers.current.get(openShown.pin.id) ?? null} />
        ))}
    </div>
  );
}

function Marker({
  pin,
  x,
  y,
  open,
  set
}: {
  pin: CommentPin;
  x: number;
  y: number;
  open: boolean;
  set: (el: HTMLButtonElement | null) => void;
}) {
  const [drag, setDrag] = useState<{ dx: number; dy: number } | null>(null);
  const press = useRef<{ x: number; y: number; id: number; moved: boolean } | null>(null);
  /** A drag just ended: the click it ends with opens nothing. */
  const dragged = useRef(false);
  const cropping = useStore((s) => !!s.pinCrops[pin.id]);
  const style: CSSProperties = { left: x, top: y, ...(drag ? { transform: `translate(${drag.dx}px, ${drag.dy}px)` } : {}) };
  // While it is pressed, the page's frame lets the pointer through: over the page, the frame would take the moves and
  // the release, which a marker's capture can't keep from it (Canvas.css, as a drag from Insert does).
  const holding = (on: boolean) => document.documentElement.classList.toggle('pin-dragging', on);
  useEffect(() => () => void (press.current && holding(false)), []);
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    // A sent pin stays where it was sent from: Reopen makes it a draft that moves again.
    if (e.button !== 0 || pin.sent) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
    dragged.current = false;
    holding(true);
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) < DRAG_PX) return;
    p.moved = true;
    setDrag({ dx, dy });
  };
  const up = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    holding(false);
    if (!p.moved) return;
    dragged.current = true;
    // Let go over the page: the page says what is there, and the pin moves onto it; anywhere else it stays.
    const at = { x: e.clientX, y: e.clientY };
    void pointPin(at.x, at.y).then((hit) => {
      setDrag(null);
      if (hit) movePin(pin.id, hit.chain, hit.rects, hit.at, hit.scroll, hit.nths);
    });
  };
  const content = pin.draft ?? pin.saved;
  const status = pin.sent ? STATUS[pin.sent.status] : null;
  const name = `Pin ${pin.number} on ${pin.label}: ${excerpt(content)}${
    status ? `, sent to the AI: ${status.word.toLowerCase()}` : pin.included ? '' : ' (left out of Send)'
  }`;
  const Glyph = status?.icon;
  return (
    <Tooltip label={open || drag ? undefined : name} side="top">
      <button
        ref={set}
        type="button"
        className={`comment-pin${open ? ' open' : ''}${pin.sent ? ` sent is-${pin.sent.status}` : pin.included ? '' : ' excluded'}${
          drag ? ' dragging' : ''
        }${cropping ? ' cropping' : ''}`}
        style={style}
        aria-label={name}
        aria-expanded={open}
        data-pin-id={pin.id}
        data-pin-status={pin.sent?.status}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          if (press.current) holding(false);
          press.current = null;
          setDrag(null);
        }}
        onClick={() => {
          // The click that ends a drag opens nothing.
          if (dragged.current) return void (dragged.current = false);
          openPin(open ? null : pin.id);
        }}
      >
        {pin.number}
        {Glyph && (
          <span className="comment-pin-status" aria-hidden="true">
            <Glyph />
          </span>
        )}
      </button>
    </Tooltip>
  );
}

/**
 * The card beside an open sent pin (#4548): read-only, with its request's status, what it said, its crop, Show in chat,
 * Reopen (a draft again, to change and send again) and Clear.
 */
function SentPinCard({ pin, marker }: { pin: CommentPin; marker: () => HTMLElement | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  usePlacedBeside(ref, marker);
  useClosedOutside(ref, marker);
  // A press on the page goes to its frame, never to this window: the keyboard following it there closes the card too.
  useEffect(() => {
    const left = () => {
      if (document.activeElement instanceof HTMLIFrameElement) closePin();
    };
    window.addEventListener('blur', left);
    return () => window.removeEventListener('blur', left);
  }, []);
  // The keyboard comes to it when it opens.
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  const run = pin.sent!;
  const status = STATUS[run.status];
  const Glyph = status.icon;
  const words = shownDraft(pin.saved.text).text.trim();
  const clear = () => setState({ commentPins: withoutPin(getState().commentPins, pin.id), openPin: null });
  return createPortal(
    <div
      ref={ref}
      className="comment-pin-editor comment-pin-sent"
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-pin-id={pin.id}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !isImeComposing(e)) {
          e.preventDefault();
          e.stopPropagation();
          closePin();
          marker()?.focus();
        }
      }}
    >
      <div className="comment-pin-head">
        <span className="comment-pin-number" aria-hidden="true">
          {pin.number}
        </span>
        <span className="comment-pin-title" id={titleId}>
          Pin {pin.number} on {pin.label}
        </span>
        <span className="comment-pin-where">{pinWidthLabel(pin.viewport)}</span>
      </div>
      <div className={`comment-pin-state is-${run.status}`} role="status">
        <Glyph aria-hidden="true" />
        <span>
          <strong>{status.word}</strong> {status.says}
        </span>
      </div>
      {words ? <p className="comment-pin-said">{words}</p> : <p className="comment-pin-note comment-pin-said">An image, no words</p>}
      {pin.saved.crop && (
        <div className="comment-pin-crop">
          <ScreenshotChips shots={[pin.saved.crop]} label={`Crop for pin ${pin.number}`} />
        </div>
      )}
      <div className="comment-pin-foot">
        <Tooltip label="Show in chat" state="The message these pins went in, and the AI’s turn">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => showPinTurn(pin)}>
            <MessageSquare aria-hidden="true" /> Show in chat
          </button>
        </Tooltip>
        <span className="grow" />
        <Tooltip label={run.status === 'done' ? 'Clear pin' : 'Delete pin'}>
          <button
            type="button"
            className="icon-btn"
            aria-label={`${run.status === 'done' ? 'Clear' : 'Delete'} pin ${pin.number}`}
            onClick={clear}
          >
            {run.status === 'done' ? <Check /> : <Trash2 />}
          </button>
        </Tooltip>
        <Tooltip label="Reopen" state="As a draft, to change it and send it again">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => reopenPin(pin.id)}>
            <RotateCcw aria-hidden="true" /> Reopen
          </button>
        </Tooltip>
      </div>
    </div>,
    document.body
  );
}

/** What Save as note says it does (#5313), beside the reason it can't when it can't. */
const NOTE_SAYS = 'In Notes & tasks, on this element at this width. Guests in a live session can read notes.';

/**
 * The editor beside the open pin: its comment (with `@` mentions), its images, its crop, Send's choice, Delete, and Save
 * as note.
 */
function PinEditor({ pin, marker }: { pin: CommentPin; marker: () => HTMLElement | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const st = useStore((s) => s.snapshot?.state);
  const cropping = useStore((s) => !!s.pinCrops[pin.id]);
  const noProvider = useStore((s) => aiUnconnected(s.providers, s.settings?.ai.provider));
  const [saving, setSaving] = useState(false);
  const content = pin.draft ?? pin.saved;
  const asNote = pinNoteDraft(pin);
  const shown = shownDraft(content.text);
  const [caret, setCaret] = useState<number | null>(null);
  const [shut, setShut] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const menu = useMenu();
  /** Where the caret goes once the box shows a mention just chosen. */
  const place = useRef<number | null>(null);

  const edit = (next: PinContent) => setState({ commentPins: withPinDraft(getState().commentPins, pin.id, next) });
  const query = caret === null ? null : mentionQuery(content.text, draftOffset(shown, caret));
  const typed = query && shut !== query.start ? query : null;
  const rows = typed && st ? mentionOptions(st, typed.query, { pageId: pin.pageId, text: shown.text }) : [];
  const mentionOpen = !!typed && mentionMenuShows(typed.query, rows.length);
  const at = Math.min(active, Math.max(0, rows.length - 1));

  usePlacedBeside(ref, marker);
  // The keyboard comes to its comment when it opens.
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  useLayoutEffect(() => {
    if (place.current === null || !box.current) return;
    box.current.setSelectionRange(place.current, place.current);
    setCaret(place.current);
    place.current = null;
  });
  // A press anywhere else in the editor's window keeps what it holds, as Done does.
  useClosedOutside(ref, marker);

  const pick = (i: number) => {
    const row = rows[i];
    if (!row || !typed) return;
    const next = insertMention(content.text, typed, row.mention);
    if (tooLong(next.text, content.text)) return;
    edit({ ...content, text: next.text });
    place.current = shownOffset(shownDraft(next.text), next.caret);
  };
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // A key that composes text through an input method is that method's: Enter commits the words, Escape cancels them.
    if (isImeComposing(e)) return;
    if (mentionOpen && rows.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setActive((at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
      return;
    }
    if (mentionOpen && rows.length && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
      e.preventDefault();
      pick(at);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      // The menu of mentions goes first; then the editor, putting back what was kept.
      if (mentionOpen && typed) setShut(typed.start);
      else closePin(true);
      return;
    }
    // Enter with Cmd or Ctrl keeps it, as Done does.
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      closePin();
      return;
    }
    // Backspace or Delete into a mention takes it out whole.
    const t = e.currentTarget;
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.metaKey && t.selectionStart === t.selectionEnd && t.value === shown.text) {
      const whole = wholeMentionAt(shown, t.selectionStart, e.key === 'Backspace');
      if (whole) t.setSelectionRange(whole.start, whole.end);
    }
  };
  const library = st
    ? imageLabels(
        Object.values(st.assets.assets).flatMap((a) => {
          const r = a?.kind === 'image' ? attachableRef(a) : null;
          return r ? [r] : [];
        })
      ).sort((a, b) => a.label.localeCompare(b.label))
    : [];
  const images = content.assetIds.flatMap((id) => library.filter((i) => i.assetId === id));
  const toggleImage = (id: string) => {
    const has = content.assetIds.includes(id);
    if (!has && content.assetIds.length >= MAX_PIN_IMAGES) return;
    edit({ ...content, assetIds: has ? content.assetIds.filter((x) => x !== id) : [...content.assetIds, id] });
  };
  const addImages = (el: HTMLElement) =>
    menu.openAt(
      el,
      library.length
        ? [
            { heading: 'Images from Assets' },
            ...library.map((i) => ({
              label: i.label,
              toggle: true,
              checked: content.assetIds.includes(i.assetId),
              disabled: !content.assetIds.includes(i.assetId) && content.assetIds.length >= MAX_PIN_IMAGES,
              onSelect: () => toggleImage(i.assetId)
            }))
          ]
        : [{ label: 'Assets has no images yet', info: true }],
      'Attach images'
    );
  const titleId = `${listId}-title`;
  return createPortal(
    <div
      ref={ref}
      className="comment-pin-editor"
      role="dialog"
      aria-labelledby={titleId}
      data-pin-id={pin.id}
      onKeyDown={(e) => {
        // Escape anywhere in it puts back what was kept, once a menu of its own (or an input method) has had the key.
        if (e.key === 'Escape' && !e.defaultPrevented && !isImeComposing(e) && !menu.isOpen) {
          e.preventDefault();
          e.stopPropagation();
          closePin(true);
        }
      }}
    >
      <div className="comment-pin-head">
        <span className="comment-pin-number" aria-hidden="true">
          {pin.number}
        </span>
        <span className="comment-pin-title" id={titleId}>
          Pin {pin.number} on {pin.label}
        </span>
        <span className="comment-pin-where">{pinWidthLabel(pin.viewport)}</span>
      </div>
      <div className="comment-pin-field">
        <MentionMarks shown={shown} box={box} />
        <textarea
          ref={box}
          value={shown.text}
          rows={3}
          placeholder="What should change here? Type @ to name a page, section or image"
          aria-label={`Comment for pin ${pin.number}`}
          aria-autocomplete="list"
          aria-controls={mentionOpen ? listId : undefined}
          aria-activedescendant={mentionOpen && rows.length ? `${listId}-o${at}` : undefined}
          onChange={(e) => {
            const t = e.currentTarget;
            const next = editedDraft(content.text, t.value, { caret: t.selectionStart });
            if (tooLong(next.draft, content.text)) return;
            edit({ ...content, text: next.draft });
            setCaret(t.selectionStart);
            setActive(0);
          }}
          onSelect={(e) =>
            setCaret(e.currentTarget.selectionStart === e.currentTarget.selectionEnd ? e.currentTarget.selectionStart : null)
          }
          onBlur={() => setCaret(null)}
          onKeyDown={keyDown}
        />
        {mentionOpen && typed && (
          <MentionMenu
            id={listId}
            query={typed.query}
            rows={rows}
            active={at}
            optionId={(i) => `${listId}-o${i}`}
            onHover={setActive}
            onPick={(row) => pick(rows.indexOf(row))}
          />
        )}
      </div>
      {images.length > 0 && <ImageChips images={images} label={`Images for pin ${pin.number}`} onRemove={(id) => toggleImage(id)} />}
      <div className="comment-pin-crop">
        {cropping ? (
          <span className="comment-pin-note" role="status">
            Taking a crop of the page…
          </span>
        ) : content.crop ? (
          <ScreenshotChips
            shots={[content.crop]}
            label={`Crop for pin ${pin.number}`}
            removeLabel="Remove crop"
            onRemove={() => removePinCrop(pin.id)}
          />
        ) : (
          <span className="comment-pin-note">No crop of the page</span>
        )}
        <Tooltip label={content.crop ? 'Take the crop again' : 'Take a crop'} state="Of the element, as the canvas shows it now">
          <button type="button" className="btn btn-sm btn-ghost" disabled={cropping} onClick={() => void cropPin(pin.id)}>
            <Crop aria-hidden="true" /> {content.crop ? 'Retake' : 'Take crop'}
          </button>
        </Tooltip>
      </div>
      <div className="comment-pin-foot">
        <label className="comment-pin-include">
          <input
            type="checkbox"
            checked={pin.included}
            onChange={(e) => setState({ commentPins: withPinIncluded(getState().commentPins, pin.id, e.currentTarget.checked) })}
          />
          Include in Send to AI
        </label>
        <span className="grow" />
        <Tooltip label="Attach images" state={`Up to ${MAX_PIN_IMAGES}, from Assets`}>
          <button
            type="button"
            className="icon-btn"
            aria-label="Attach images"
            {...menu.triggerProps()}
            onClick={(e) => addImages(e.currentTarget)}
          >
            <ImagePlus />
          </button>
        </Tooltip>
        <Tooltip label="Delete pin">
          <button
            type="button"
            className="icon-btn"
            aria-label={`Delete pin ${pin.number}`}
            onClick={() => setState({ commentPins: withoutPin(getState().commentPins, pin.id), openPin: null })}
          >
            <Trash2 />
          </button>
        </Tooltip>
      </div>
      <div className="comment-pin-foot comment-pin-actions">
        <span className="grow" />
        {/* Saved to Notes & tasks as a note on its element (#5313): the way to keep it with no AI to send it to, where it
            is the primary. */}
        <Tooltip label="Save as a note" state={'error' in asNote ? asNote.error : NOTE_SAYS}>
          <button
            type="button"
            className={`btn btn-sm${noProvider ? ' btn-primary' : ''}`}
            aria-disabled={'error' in asNote || saving || undefined}
            onClick={() => {
              if (saving) return;
              setSaving(true);
              void savePinAsNote(pin.id).finally(() => setSaving(false));
            }}
          >
            <StickyNote aria-hidden="true" /> Save as note
          </button>
        </Tooltip>
        {/* Done keeps what the pin says, so it is the primary (but for Save as note with no AI to send to); Cancel on a pin
            with nothing to keep only closes it (#5245). */}
        {everKept(pin) || content.text.trim() || content.assetIds.length ? (
          <button type="button" className={`btn btn-sm${noProvider ? '' : ' btn-primary'}`} onClick={() => closePin()}>
            Done
          </button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => closePin()}>
            Cancel
          </button>
        )}
      </div>
      {menu.node}
    </div>,
    document.body
  );
}

/** The bar at the canvas's foot while the mode is on: how many pins the page has, the list of them, Send and Exit. */
export function CommentPinBar() {
  const on = useStore((s) => commentModeOn(s));
  const pins = useStore((s) => s.commentPins);
  const pageId = useStore((s) => s.pageId);
  const here = useStore((s) => scopeForWidth(s.viewport));
  const handed = useStore((s) => !!s.chatRequest?.pins);
  const noProvider = useStore((s) => aiUnconnected(s.providers, s.settings?.ai.provider));
  const st = useStore((s) => s.snapshot?.state);
  const menu = useMenu();
  if (!on) return null;
  const all = pagePins(pins, pageId);
  // What Send would take: the open editors' words kept, as it keeps them.
  const sendable = sendablePins(withDraftsKept(pins, pageId), pageId);
  const elsewhere = all.filter((p) => pinBreakpoint(p) !== here).length;
  // Where the page's sent pins stand (#4548).
  const tally = pinTally(all);
  const standing = [
    tally.working ? `${tally.working} working` : '',
    tally.needsYou ? `${tally.needsYou} ${tally.needsYou === 1 ? 'needs' : 'need'} you` : '',
    tally.done ? `${tally.done} done` : ''
  ].filter(Boolean);
  const list = (el: HTMLElement) =>
    menu.openAt(
      el,
      all.flatMap((p) => [
        // A sent pin whose element has gone (its request may have taken it) still leads to its turn in the chat.
        ...(p.sent && st && !refExists(st, p.target)
          ? [
              {
                id: `${p.id}:show`,
                label: `Pin ${p.number}: ${excerpt(p.saved)}`,
                description: `Sent: ${STATUS[p.sent.status].word.toLowerCase()}. Show it in the AI chat`,
                icon: <MessageSquare aria-hidden="true" />,
                onSelect: () => showPinTurn(p)
              }
            ]
          : []),
        // A pin whose element has gone has no marker to open or move: what is left is to delete it.
        st && !refExists(st, p.target)
          ? {
              id: p.id,
              label: `Delete pin ${p.number}: ${excerpt(p.saved)}`,
              description: `Its element, ${p.label}, is no longer on the page`,
              icon: <Trash2 aria-hidden="true" />,
              danger: true,
              onSelect: () =>
                setState({
                  commentPins: withoutPin(getState().commentPins, p.id),
                  ...(getState().openPin === p.id ? { openPin: null } : {})
                })
            }
          : p.sent
            ? {
                id: p.id,
                label: `Pin ${p.number}: ${excerpt(p.saved)}`,
                description: `${p.label}, sent: ${STATUS[p.sent.status].word.toLowerCase()}. Show it in the AI chat`,
                icon: <MessageSquare aria-hidden="true" />,
                onSelect: () => showPinTurn(p)
              }
            : {
                id: p.id,
                label: `Pin ${p.number}: ${excerpt(p.saved)}`,
                description: `${p.label}, ${pinWidthLabel(p.viewport)}${everKept(p) ? '' : ', no comment yet'}`,
                toggle: true,
                checked: p.included,
                onSelect: () => setState({ commentPins: withPinIncluded(getState().commentPins, p.id, !p.included) })
              }
      ]),
      'Pins on this page',
      { above: true }
    );
  return (
    <div className="preview-pill comment-pin-bar" role="toolbar" aria-label="Comment pins">
      <span className="pill-note">
        <MessageSquarePlus aria-hidden="true" />{' '}
        <span className="comment-pin-count" role="status">
          {all.length
            ? `${plural(all.length, 'pin', 'pins')}${elsewhere ? `, ${elsewhere} at another width` : ''}`
            : 'Click the page to pin a comment'}
        </span>
        {standing.length > 0 && (
          <span className="comment-pin-standing" role="status">
            {standing.join(', ')}
          </span>
        )}
      </span>
      {tally.done > 0 && (
        <Tooltip label="Clear the done pins" state="Their requests finished" side="top">
          <button type="button" onClick={clearDonePins}>
            <Check aria-hidden="true" /> Clear done
          </button>
        </Tooltip>
      )}
      {all.length > 0 && (
        <Tooltip label="Choose the pins to send" side="top">
          <button
            type="button"
            className="pill-icon"
            aria-label="Choose the pins to send"
            {...menu.triggerProps()}
            onClick={(e) => list(e.currentTarget)}
          >
            <ListChecks aria-hidden="true" />
          </button>
        </Tooltip>
      )}
      <Tooltip
        label={sendable.length ? `Send ${plural(sendable.length, 'pin', 'pins')} to the AI` : 'Send pins to the AI'}
        state={
          handed
            ? 'Waiting in the AI chat'
            : noProvider
              ? 'No AI provider is connected yet. A pin can be saved as a note instead, from its editor.'
              : sendable.length
                ? 'As one message, with their crops'
                : 'Add a comment to a pin first'
        }
        side="top"
      >
        <button type="button" aria-disabled={!sendable.length || undefined} onClick={() => sendable.length && sendPins()}>
          <Send aria-hidden="true" /> Send {sendable.length} to AI
        </button>
      </Tooltip>
      <Tooltip label="Leave Comment pin mode" side="top" state="Your pins stay on the page">
        <button type="button" onClick={exitCommentMode}>
          <X aria-hidden="true" /> Exit
        </button>
      </Tooltip>
      {menu.node}
    </div>
  );
}
