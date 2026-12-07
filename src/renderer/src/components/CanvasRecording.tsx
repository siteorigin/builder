/**
 * A recording of a canvas region for the AI (#4539, lib/canvas-recording), as the author sees it: while frames are
 * taken, a compact bar beside the region (clear of it, so it is never in a frame) with the time recorded and Stop and
 * Cancel; once stopped, the Pick frames sheet, where the recording plays and steps frame by frame, and the frames
 * picked from it are attached to the message. Closing the sheet discards the recording.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Pause, Play, Square } from 'lucide-react';
import { MAX_RECORDING_MS } from '@shared/chat-screenshots';
import { getState, useStore, type CanvasRecordingState } from '../store';
import { attachPicked, cancelRecording, freeSlots, recordedFrames, recordingDuration, stopRecording } from '../lib/canvas-recording';
import { frameAt, PICK_EVERY, pickEvenly, pickRange, secondsLabel, stepFrame, togglePick } from '../lib/frame-picks';
import { Modal, useMenu } from './ui';
import './CanvasRecording.css';

export function CanvasRecording() {
  const rec = useStore((s) => s.canvasRecording);
  if (!rec) return null;
  return rec.phase === 'recording' ? <RecordingBar rec={rec} /> : <FramePicker key={rec.id} rec={rec} />;
}

/** The space kept between the bar and the region it records, and the window's edges. */
const GAP = 8;

/** Where the bar stands: centred over the region, else under it, else at the window's top. */
export function barPlace(
  rect: { x: number; y: number; width: number; height: number },
  bar: { width: number; height: number },
  win: { width: number; height: number }
): { left: number; top: number } {
  const left = Math.min(Math.max(GAP, rect.x + rect.width / 2 - bar.width / 2), Math.max(GAP, win.width - bar.width - GAP));
  const above = rect.y - GAP - bar.height;
  if (above >= 4) return { left, top: above };
  const below = rect.y + rect.height + GAP;
  if (below + bar.height <= win.height - 4) return { left, top: below };
  return { left, top: 4 };
}

function RecordingBar({ rec }: { rec: CanvasRecordingState }) {
  const ref = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => performance.now());
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(timer);
  }, []);
  useLayoutEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      setPlace(
        barPlace(rec.rect, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight })
      );
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [rec.rect]);
  const elapsed = Math.min(MAX_RECORDING_MS, Math.max(0, now - rec.startedAt));
  return (
    <div
      ref={ref}
      className="recording-bar"
      role="toolbar"
      aria-label="Recording the page"
      data-testid="recording-bar"
      style={place ? { left: place.left, top: place.top } : { visibility: 'hidden' }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        cancelRecording();
      }}
    >
      <span className="recording-dot" aria-hidden="true" />
      <span className="recording-time" role="timer" aria-label={`Recorded ${secondsLabel(elapsed)} of ${secondsLabel(MAX_RECORDING_MS)}`}>
        {secondsLabel(elapsed)}
        <span className="recording-max"> of {secondsLabel(MAX_RECORDING_MS)}</span>
      </span>
      <button type="button" className="btn btn-sm btn-primary" onClick={() => stopRecording()}>
        <Square aria-hidden="true" />
        Stop
      </button>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => cancelRecording()}>
        Cancel
      </button>
    </div>
  );
}

const ORDINAL: Record<number, string> = { 2: '2nd', 3: '3rd', 5: '5th', 10: '10th' };

function FramePicker({ rec }: { rec: CanvasRecordingState }) {
  const frames = recordedFrames();
  const duration = recordingDuration();
  const count = frames.length;
  const cap = useStore((s) => freeSlots(s, rec.conversationId));
  const keeping = rec.phase === 'keeping';
  const [current, setCurrent] = useState(0);
  const [picks, setPicks] = useState<number[]>([]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [full, setFull] = useState(false);
  const timeline = useRef<HTMLDivElement>(null);
  const evenly = useMenu();
  const id = useId();
  const ats = frames.map((f) => f.at);

  useEffect(() => timeline.current?.focus({ preventScroll: true }), []);

  // Playback at the recording's own pace, from the frame showing (from the first, at the end).
  useEffect(() => {
    if (!playing || count < 2) return;
    const from = current >= count - 1 ? 0 : current;
    const start = performance.now() - ats[from];
    let raf = requestAnimationFrame(function step() {
      const t = performance.now() - start;
      const i = frameAt(ats, t);
      setCurrent(i);
      if (i >= count - 1) return setPlaying(false);
      raf = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(raf);
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps

  const seek = (i: number) => {
    setPlaying(false);
    setCurrent(stepFrame(i, 0, count));
  };
  // While the picked frames are kept, the picks are what is being kept: they hold until it is done.
  const apply = (r: { picks: number[]; full: boolean }) => {
    if (keeping) return;
    setPicks(r.picks);
    setFull(r.full);
  };
  const toggle = (i: number) => {
    if (keeping) return;
    apply(togglePick(picks, i, cap));
    setAnchor(i);
  };
  const play = () => count > 1 && setPlaying((p) => !p);

  const onKey = (e: React.KeyboardEvent) => {
    // The sheet's buttons and its menu take their own keys.
    if (e.target instanceof HTMLButtonElement || e.altKey || e.metaKey || e.ctrlKey) return;
    const by = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') seek(stepFrame(current, e.key === 'ArrowLeft' ? -by : by, count));
    else if (e.key === 'Home') seek(0);
    else if (e.key === 'End') seek(count - 1);
    else if (e.key === ' ') play();
    else if (e.key === 'Enter') toggle(current);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // A press on the timeline: dragged along it, it scrubs; let go where it was pressed, it picks (a range with Shift).
  const press = useRef<{ x: number; moved: boolean } | null>(null);
  /** The frame whose slice of the timeline is under the pointer, or the nearest one: read from where each is drawn, whichever way the timeline runs. */
  const indexAt = (clientX: number) => {
    const thumbs = [...(timeline.current?.children ?? [])];
    let best = current;
    let gap = Infinity;
    thumbs.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const d = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      if (d < gap) ((gap = d), (best = i));
    });
    return best;
  };

  const at = frames[current]?.at ?? 0;
  const shown = frames[current];
  const picked = picks.includes(current);
  const room =
    cap === 0 ? 'The message has no room for frames. Remove a screenshot from it first.' : full ? `The message has room for ${cap}.` : null;

  return (
    <Modal
      title="Pick frames"
      subtitle={`${count} ${count === 1 ? 'frame' : 'frames'} over ${secondsLabel(duration)}. Pick the ones to show the AI.`}
      wide
      dismissOnBackdrop={false}
      closeLabel="Discard recording"
      onClose={cancelRecording}
      footer={
        <>
          <span className="frame-picker-count" role="status" aria-live="polite">
            {picks.length} of {cap} selected
            {room && <span className="frame-picker-room">{room}</span>}
          </span>
          <button type="button" className="btn" onClick={cancelRecording}>
            Discard
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={keeping || !picks.length || picks.length > cap}
            onClick={() => void attachPicked(picks)}
          >
            {keeping
              ? 'Adding…'
              : picks.length === 0
                ? 'Attach frames'
                : picks.length === 1
                  ? 'Attach 1 frame'
                  : `Attach ${picks.length} frames`}
          </button>
        </>
      }
    >
      <div className="frame-picker" onKeyDown={onKey} data-testid="frame-picker">
        <div className="frame-stage">
          {shown && (
            <img
              src={shown.url}
              alt={`Frame ${current + 1} of ${count}, at ${secondsLabel(at)}`}
              style={{ aspectRatio: `${shown.width} / ${shown.height}` }}
              draggable={false}
            />
          )}
          {picked && (
            <span className="frame-stage-picked">
              <Check aria-hidden="true" />
              Picked
            </span>
          )}
        </div>
        <div className="frame-controls">
          <button
            type="button"
            className="icon-btn"
            aria-label={playing ? 'Pause' : 'Play'}
            aria-keyshortcuts="Space"
            onClick={play}
            disabled={count < 2}
          >
            {playing ? <Pause /> : <Play />}
          </button>
          <span className="frame-position">
            Frame {current + 1} of {count} <span className="frame-time">at {secondsLabel(at)}</span>
          </span>
          <span className="grow" />
          <button
            type="button"
            className="btn btn-sm"
            aria-pressed={picked}
            aria-keyshortcuts="Enter"
            disabled={keeping}
            onClick={() => toggle(current)}
          >
            <Check aria-hidden="true" />
            Pick frame
          </button>
          <button
            type="button"
            className="btn btn-sm"
            {...evenly.triggerProps()}
            disabled={!cap || keeping}
            onClick={(e) =>
              evenly.openAt(
                e.currentTarget,
                PICK_EVERY.map((n) => ({
                  label: `Every ${ORDINAL[n]} frame`,
                  onSelect: () => {
                    if (getState().canvasRecording?.phase !== 'picking') return;
                    setPicks(pickEvenly(count, n, cap));
                    setFull(false);
                    setAnchor(null);
                  }
                })),
                'Pick evenly'
              )
            }
          >
            Pick evenly
            <ChevronDown aria-hidden="true" />
          </button>
          {evenly.node}
        </div>
        <div
          ref={timeline}
          className="frame-timeline"
          role="listbox"
          aria-label="Frames"
          aria-multiselectable="true"
          aria-activedescendant={`${id}-${current}`}
          aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End Space Enter"
          tabIndex={0}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            press.current = { x: e.clientX, moved: false };
          }}
          onPointerMove={(e) => {
            const p = press.current;
            if (!p) return;
            if (!p.moved && Math.abs(e.clientX - p.x) < 4) return;
            p.moved = true;
            seek(indexAt(e.clientX));
          }}
          onPointerUp={(e) => {
            const p = press.current;
            press.current = null;
            if (!p || p.moved) return;
            const i = indexAt(e.clientX);
            seek(i);
            if (e.shiftKey && anchor !== null) apply(pickRange(picks, anchor, i, cap));
            else toggle(i);
          }}
          onPointerCancel={() => (press.current = null)}
        >
          {frames.map((f, i) => (
            <div
              key={i}
              id={`${id}-${i}`}
              role="option"
              aria-selected={picks.includes(i)}
              aria-label={`Frame ${i + 1}, at ${secondsLabel(f.at)}`}
              className={`frame-thumb${i === current ? ' current' : ''}${picks.includes(i) ? ' picked' : ''}`}
            >
              <img src={f.thumb} alt="" draggable={false} />
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
