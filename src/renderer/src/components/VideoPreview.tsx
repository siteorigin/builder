/**
 * A library video as Assets shows it (#4642): a still of its first frame in the row, and a player once the row is
 * open. Both load from the local preview server, and the browser decodes them off the main thread; what the file
 * says its pixel size and length are comes back through `onSize`. A recording's player is here too: it pauses as the
 * video's does.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type VideoHTMLAttributes } from 'react';
import { FileVideo } from 'lucide-react';
import { focusWritingShown } from '../lib/focus-writing';
import { usePanelHidden } from '../lib/hideable';
import type { VideoSize } from '../lib/videos';
import { useStore } from '../store';
import { useDialogOpen } from './ui';

/** The size a loaded video says it is, and how long it plays when it says, or null when it has no picture the browser can read. */
const sizeOf = (v: HTMLVideoElement): VideoSize | null =>
  v.videoWidth > 0 && v.videoHeight > 0
    ? { width: v.videoWidth, height: v.videoHeight, ...(Number.isFinite(v.duration) && v.duration > 0 ? { duration: v.duration } : {}) }
    : null;

/**
 * Lets go of a video element's file when the element goes. Only taken off the page, one still loading goes on reading
 * from the preview server, ahead of the videos now in view.
 */
function useRelease(ref: RefObject<HTMLMediaElement | null>, src: string) {
  useLayoutEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (v.getAttribute('src') !== src) v.setAttribute('src', src);
    return () => {
      v.pause();
      v.removeAttribute('src');
      v.load();
    };
  }, [ref, src]);
}

/** A video element that never plays, holding its file only while it is on the page. */
function Frame({ src, ...rest }: VideoHTMLAttributes<HTMLVideoElement> & { src: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useRelease(ref, src);
  return <video ref={ref} src={src} muted playsInline preload="metadata" disablePictureInPicture tabIndex={-1} {...rest} />;
}

/**
 * The video's first frame. The video element is there only while its row is in view, so a long list holds no more
 * players, or connections to the preview server, than it shows. Without an address (no preview, or a missing file),
 * and for a file that will not read, it is the video glyph; a file that would not read is tried again the next time its
 * row comes into view.
 */
export function VideoThumb({ src, onSize }: { src: string | null; onSize: (size: VideoSize) => void }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [load, setLoad] = useState<'wait' | 'ok' | 'error'>('wait');
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new IntersectionObserver(
      (entries) => {
        const now = entries[entries.length - 1].isIntersecting;
        setNear(now);
        // Out of view the element goes, and what it had loaded with it.
        if (!now) setLoad('wait');
      },
      { root: el.closest('.panel-body'), rootMargin: '100px' }
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const shown = !!src && near && load !== 'error';
  return (
    <span className="doc-thumb" ref={box} aria-hidden="true">
      {(!shown || load !== 'ok') && <FileVideo />}
      {shown && (
        <Frame
          className={load === 'ok' ? 'ready' : undefined}
          // A moment in, since many clips open on a black frame.
          src={`${src}#t=0.1`}
          onLoadedMetadata={(e) => {
            const size = sizeOf(e.currentTarget);
            if (size) onSize(size);
            else setLoad('error');
          }}
          onLoadedData={(e) => {
            if (sizeOf(e.currentTarget)) setLoad('ok');
          }}
          onError={() => setLoad('error')}
        />
      )}
    </span>
  );
}

/**
 * Pauses a player whenever it stays but can't be seen: scrolled out of its list or under a foot pinned over it, behind
 * another sidebar view, a dialog or focus writing, with the window hidden, and while `away` (a file chooser is over
 * it). Playing again is the author's to ask for.
 */
function usePausedUnseen(ref: RefObject<HTMLMediaElement | null>, away: boolean) {
  const hidden = usePanelHidden();
  const dialog = useDialogOpen();
  const focusing = useStore(focusWritingShown);
  const [scrolledAway, setScrolledAway] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = el.closest('.panel-body');
    // A foot pinned over the list (the Assets switch's) hides a player passing under it, so its height is left out of
    // what counts as in view, and the watch is renewed whenever that height changes.
    const foot = el.closest('.doc-switch')?.querySelector<HTMLElement>('.doc-switch-foot') ?? null;
    let seen: IntersectionObserver | null = null;
    const watch = () => {
      seen?.disconnect();
      seen = new IntersectionObserver(([entry]) => setScrolledAway(!entry.isIntersecting), {
        root,
        rootMargin: `0px 0px -${foot?.offsetHeight ?? 0}px 0px`
      });
      seen.observe(el);
    };
    watch();
    const sized = foot ? new ResizeObserver(watch) : null;
    if (foot) sized?.observe(foot);
    return () => {
      seen?.disconnect();
      sized?.disconnect();
    };
  }, [ref]);
  const unseen = hidden || dialog || focusing || away || scrolledAway;
  useEffect(() => {
    if (unseen) ref.current?.pause();
  }, [ref, unseen]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') ref.current?.pause();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [ref]);
}

/**
 * A recording's player, in its open row or in the file chosen to play instead (#6872). Taking it away stops it, and it
 * pauses whenever it can't be seen, as the video's player does. It reads its length up front, so it shows how long the
 * recording is before it plays.
 */
export function AudioPlayer({ src, name, away }: { src: string; name: string; away: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  useRelease(ref, src);
  usePausedUnseen(ref, away);
  return (
    <audio
      ref={ref}
      className="doc-audio"
      controls
      // As the video's: no download and no casting it elsewhere.
      controlsList="nodownload noremoteplayback"
      preload="metadata"
      src={src}
      aria-label={`Play ${name}`}
    />
  );
}

/**
 * The open row's player. Closing the row, or leaving the Videos tab, takes it away, which stops it. It is paused
 * whenever it stays but can't be seen (usePausedUnseen). Playing again is the author's to ask for.
 */
export function VideoPlayer({ src, name, away, onSize }: { src: string; name: string; away: boolean; onSize: (size: VideoSize) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useRelease(ref, src);
  usePausedUnseen(ref, away);
  if (failed) return <p className="asset-why">The editor can’t play this video.</p>;
  return (
    <video
      ref={ref}
      className="doc-video"
      controls
      // The editor refuses downloads and full screen, so neither is offered; a floating copy would outlive its row.
      controlsList="nodownload nofullscreen noremoteplayback"
      disablePictureInPicture
      disableRemotePlayback
      playsInline
      preload="metadata"
      src={src}
      aria-label={`Play ${name}`}
      onLoadedMetadata={(e) => {
        const size = sizeOf(e.currentTarget);
        if (size) onSize(size);
      }}
      onError={() => setFailed(true)}
    />
  );
}
