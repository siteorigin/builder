import { createContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import type { DescribeImageResult } from '@shared/api';
import { newId } from '@shared/ids';
import { useStore, api } from '../store';
import { aiHandoffOffered, isRemoteShell } from '../lib/remote-session';
import { announcementText } from '../lib/announce';
import type { PlacementRequest } from '../lib/image-placement';

/**
 * Where the image fields inside sit (#4268): the request a placement's description names besides the picture (the
 * page or collection it is placed in, and the words around it), worked out when Write with AI is pressed. Given by the
 * Inspector and the post writer; an image field outside one (a site image, Assets) offers no placement's description.
 */
export const ImagePlaceContext = createContext<ImagePlace | null>(null);

/** A row of a list an image field belongs to (a Gallery's): its ID, and the words it shows beside the picture. */
export interface PlaceItem {
  id: string;
  text: string;
}
export interface ImagePlace {
  request: (item?: PlaceItem) => PlacementRequest | null;
  /**
   * An empty description here publishes the library's suggested alt text in its place (an entry's image fields): that
   * text counts as a description already there, never silently replaced.
   */
  inheritsLibraryAlt?: boolean;
}
/** The row of a list an image field inside belongs to, so its own words come first. */
export const ImagePlaceItem = createContext<PlaceItem | undefined>(undefined);

/** What the field holds now, as the writer reads it when a description comes back and when it is used. */
export interface AltNow {
  assetId: string | null;
  /** The picture's file as the library has it now: cropping or locating another file keeps the ID but changes this. */
  hash?: string;
  /** The text shown as the picture's description: its own, or what it publishes in its place (the library's). */
  alt: string;
  decorative: boolean;
  /** Text typed in the field and not saved yet. */
  typing: boolean;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; requestId: string }
  /** A description for a field that has text already: the author chooses. */
  | { kind: 'offer'; text: string; assetId: string; hash?: string }
  | { kind: 'decorative'; assetId: string; hash?: string }
  | { kind: 'problem'; message: string; settings: boolean };

/**
 * Write with AI for one image's alt text, shared by every field that holds one: the button beside the field's label,
 * and what it has to say under the field (progress and Cancel, a description to choose against the text already
 * there, a decorative verdict, or why nothing could be written and how to fix it). An empty field is written at once,
 * as one edit; one with text keeps it until the author chooses. A result for a picture the field no longer shows is
 * dropped. Only offered while AI features are on, the project can be changed, and on this computer (a live session's
 * guest has no describer).
 */
export function useAltWriter({
  now,
  write,
  decorate,
  request,
  field,
  name,
  hidden
}: {
  now: () => AltNow;
  /**
   * Write the text as the field's description, as one edit of its own; with `revision`, refused if the project has
   * moved on from it (a change of picture still on its way would otherwise be overwritten with the old one).
   */
  write: (alt: string, revision: number | undefined) => void;
  /** Mark the picture decorative, when the field can, on the same terms. */
  decorate?: (revision: number | undefined) => void;
  request: () => PlacementRequest | null;
  /** The field's identity: a new one (another field, another picture) drops anything under way. */
  field: string;
  /** What the button acts on, for its accessible name. */
  name: string;
  /** Not offered here: the field can't be changed, or the picture is decorative. */
  hidden: boolean;
}): { action: ReactNode; panel: ReactNode } {
  const offered = useStore((s) => aiHandoffOffered(s) && !isRemoteShell(s));
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const aiBusy = useStore((s) => !!s.snapshot?.aiBusy);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [said, setSaid] = useState({ text: '', count: 0 });
  const say = (msg: string) => setSaid((s) => announcementText(msg, s.count) ?? s);
  const running = useRef<string | null>(null);
  const alive = useRef(true);
  const latest = useRef({ now, write, decorate });
  latest.current = { now, write, decorate };

  const revision = () => useStore.getState().snapshot?.revision;
  const stop = () => {
    const id = running.current;
    running.current = null;
    if (id) void api.ai.cancelDescribeImage(id);
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stop();
    };
  }, []);
  // Another field or picture, or the project changing: whatever was under way or offered was about something else.
  const identity = `${opening ?? ''}\u0000${field}`;
  useEffect(() => {
    setPhase({ kind: 'idle' });
    return stop;
  }, [identity]);
  const off = !offered || hidden;
  useEffect(() => {
    if (!off) return;
    stop();
    setPhase({ kind: 'idle' });
  }, [off]);

  const start = async () => {
    const at = latest.current.now();
    if (!opening || !at.assetId || at.decorative || running.current) return;
    const place = request();
    if (!place) return;
    const requestId = newId('alt');
    running.current = requestId;
    setPhase({ kind: 'working', requestId });
    say('Writing a description…');
    let r: DescribeImageResult;
    try {
      r = await api.ai.describeImage({ requestId, opening, assetId: at.assetId, ...place });
    } catch (e) {
      r = { ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e) };
    }
    if (!alive.current || running.current !== requestId) return;
    running.current = null;
    const cur = latest.current.now();
    // The picture changed (another one, its file cropped or replaced, marked decorative) meanwhile: the description is
    // of something else, or not wanted.
    if (cur.assetId !== at.assetId || cur.hash !== at.hash || cur.decorative) return setPhase({ kind: 'idle' });
    if (!r.ok) {
      if (r.reason === 'cancelled') return setPhase({ kind: 'idle' });
      say(r.message);
      return setPhase({ kind: 'problem', message: r.message, settings: r.reason === 'unavailable' });
    }
    if (r.description.kind === 'decorative') {
      say('This picture looks decorative.');
      return setPhase({ kind: 'decorative', assetId: at.assetId, hash: at.hash });
    }
    const text = r.description.text;
    // Text there already, typed and not saved, or an edit the project would refuse now: the author chooses.
    if (cur.alt.trim() || cur.typing || useStore.getState().snapshot?.aiBusy) {
      say('A description was written. Choose whether to use it.');
      return setPhase({ kind: 'offer', text, assetId: at.assetId, hash: at.hash });
    }
    latest.current.write(text, revision());
    say('Description written.');
    setPhase({ kind: 'idle' });
  };
  const cancel = () => {
    stop();
    setPhase({ kind: 'idle' });
    say('Canceled.');
  };

  const announce = (
    <span className="sr-only" role="status">
      {said.text}
    </span>
  );
  if (off) return { action: null, panel: null };
  const working = phase.kind === 'working';
  const action = (
    <button
      type="button"
      className="link-btn alt-ai-btn"
      aria-label={`Write with AI: ${name}`}
      disabled={working || aiBusy}
      onClick={() => void start()}
    >
      <Sparkles aria-hidden="true" /> {working ? 'Writing…' : 'Write with AI'}
    </button>
  );
  const sameAsset = (p: { assetId: string; hash?: string }) => {
    const cur = latest.current.now();
    return cur.assetId === p.assetId && cur.hash === p.hash && !cur.decorative;
  };
  const panel = (
    <>
      {announce}
      {phase.kind === 'working' && (
        <div className="alt-ai-note" data-alt-ai="working">
          <span className="alt-ai-progress" role="progressbar" aria-label="Writing a description" />
          <span>Describing the picture…</span>
          <button type="button" className="btn btn-sm" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}
      {phase.kind === 'offer' && (
        <div className="alt-ai-note alt-ai-offer" data-alt-ai="offer" role="group" aria-label="Written with AI">
          <span className="alt-ai-label">Written with AI</span>
          <p className="alt-ai-text">{phase.text}</p>
          <span className="alt-ai-acts">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={aiBusy}
              onClick={() => {
                if (!sameAsset(phase)) {
                  setPhase({ kind: 'idle' });
                  return say('The picture changed meanwhile, so the description wasn’t used.');
                }
                // Chosen now, on the picture shown now: pressing it saves what was typed first, which this follows.
                latest.current.write(phase.text, undefined);
                setPhase({ kind: 'idle' });
                say('Description replaced.');
              }}
            >
              {latest.current.now().alt.trim() ? 'Replace' : 'Use it'}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPhase({ kind: 'idle' })}>
              Keep current
            </button>
          </span>
        </div>
      )}
      {phase.kind === 'decorative' && (
        <div className="alt-ai-note" data-alt-ai="decorative">
          <span>
            This picture looks decorative. If it says nothing a visitor needs, mark it decorative; otherwise describe it yourself.
          </span>
          <span className="alt-ai-acts">
            {decorate && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={aiBusy}
                onClick={() => {
                  if (sameAsset(phase)) latest.current.decorate?.(revision());
                  setPhase({ kind: 'idle' });
                }}
              >
                Mark decorative
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPhase({ kind: 'idle' })}>
              Dismiss
            </button>
          </span>
        </div>
      )}
      {phase.kind === 'problem' && (
        <div className="alt-ai-note alt-ai-problem" data-alt-ai="problem">
          <span>{phase.message}</span>
          <span className="alt-ai-acts">
            {phase.settings && (
              <button type="button" className="btn btn-sm" onClick={() => useStore.setState({ modal: { kind: 'settings', tab: 'ai' } })}>
                Open AI settings
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPhase({ kind: 'idle' })}>
              Dismiss
            </button>
          </span>
        </div>
      )}
    </>
  );
  return { action, panel };
}
