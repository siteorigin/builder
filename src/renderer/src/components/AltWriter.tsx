import { createContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import type { DescribeImageResult, DescriberChoice } from '@shared/api';
import type { OwnerRef } from '@shared/types';
import { newId } from '@shared/ids';
import { useStore, api } from '../store';
import { aiHandoffOffered, isRemoteShell } from '../lib/remote-session';
import { announcementText } from '../lib/announce';
import type { PlacementRequest } from '../lib/image-placement';
import { describerPrivacy } from '../lib/ai-privacy';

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
  /** The placement in its owner's tree the fields belong to: what its design shows without a picture is read there. */
  at?: { owner: OwnerRef; nodeId: string };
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

/** The lookup's answer when it is one: anything else (no answer, a bridge that doesn't know it) says nothing. */
const wellFormed = (v: unknown): DescriberChoice | null => {
  if (!v || typeof v !== 'object') return null;
  const d = v as Partial<Record<string, unknown>>;
  if (d.ok === true)
    return typeof d.provider === 'string' &&
      typeof d.model === 'string' &&
      typeof d.label === 'string' &&
      typeof d.providerName === 'string'
      ? (v as DescriberChoice)
      : null;
  return d.ok === false && typeof d.message === 'string' ? (v as DescriberChoice) : null;
};

/**
 * Where a description would send the picture as the saved Settings stand (#4265), asked of main again whenever they
 * change. `current` is false until the answer for the Settings now saved has come, while a change is being saved, and
 * when no answer came: what the author was told may be out of date, or missing, then.
 */
export function useDescriberChoice(active: boolean): { choice: DescriberChoice | null; current: boolean } {
  const settings = useStore((s) => s.settings);
  const saving = useStore((s) => s.settingsSaving > 0);
  // A key added or removed changes the model that would describe a picture too, though Settings themselves don't change.
  const providers = useStore((s) => s.providers);
  const [got, setGot] = useState<{ for: unknown; keys: unknown; value: DescriberChoice | null } | null>(null);
  useEffect(() => {
    if (!active || saving) return;
    let live = true;
    // Through a promise of its own, so a bridge that answers at once, or throws, is read the same way.
    Promise.resolve()
      .then(() => api.ai.describerChoice())
      .then(
        (value) => live && setGot({ for: settings, keys: providers, value: wellFormed(value) }),
        () => live && setGot({ for: settings, keys: providers, value: null })
      );
    return () => {
      live = false;
    };
  }, [active, saving, settings, providers]);
  // No answer (the lookup failed) leaves it not current: nothing is sent without the author having been told where.
  return { choice: got?.value ?? null, current: !saving && !!got?.value && got.for === settings && got.keys === providers };
}

/**
 * What the note said when a description was last asked for on this computer: it had been read by then. A note that says
 * something else (another model, another provider) shows again before the next description; a press that could send
 * nothing (no model can describe images) records nothing.
 */
const TOLD_KEY = 'builder:alt-ai-told';
const toldBefore = () => {
  try {
    return localStorage.getItem(TOLD_KEY) ?? '';
  } catch {
    return '';
  }
};

type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; requestId: string }
  /** A description being saved where the field is not open (#4270). */
  | { kind: 'saving' }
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
  hidden,
  decorativeNote
}: {
  now: () => AltNow;
  /**
   * Write the text as the field's description, as one edit of its own, onto the value the field last sent (a change
   * of picture still on its way included: `now` reads the same). A write that saves elsewhere (a Project health row,
   * #4270) answers once it is saved: with why it wasn't, when it wasn't.
   */
  write: (alt: string) => void | Promise<string | void>;
  /** Mark the picture decorative, when the field can. */
  decorate?: () => void;
  request: () => PlacementRequest | null;
  /** The field's identity: a new one (another field, another picture) drops anything under way. */
  field: string;
  /** What the button acts on, for its accessible name. */
  name: string;
  /** Not offered here: the field can't be changed, or the picture is decorative. */
  hidden: boolean;
  /** What a decorative verdict says where the field can't mark the picture decorative itself (Assets). */
  decorativeNote?: string;
}): { action: ReactNode; panel: ReactNode; drop: () => void } {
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
  const { choice, current } = useDescriberChoice(!off);
  const [told, setTold] = useState(toldBefore);
  // What a description would send now, and to which model; null when none can describe images.
  const sends = choice ? describerPrivacy(choice) : null;
  useEffect(() => {
    if (!off) return;
    stop();
    setPhase({ kind: 'idle' });
  }, [off]);

  const start = async () => {
    const at = latest.current.now();
    if (!opening || !at.assetId || at.decorative || running.current || !current) return;
    const place = request();
    if (!place) return;
    if (sends && sends !== told) {
      setTold(sends);
      try {
        localStorage.setItem(TOLD_KEY, sends);
      } catch {
        // Not kept: the note shows again next time, which is no harm.
      }
    }
    const requestId = newId('alt');
    running.current = requestId;
    setPhase({ kind: 'working', requestId });
    say('Writing a description…');
    let r: DescribeImageResult;
    try {
      r = await api.ai.describeImage({
        requestId,
        opening,
        assetId: at.assetId,
        ...place,
        // Only the model the author was told of (the bulk run's rule too): never a fallback they weren't shown.
        ...(choice?.ok
          ? { route: { provider: choice.provider, model: choice.model, ...(choice.server ? { server: choice.server } : {}) } }
          : {})
      });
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
    finish(text, 'Description written.');
  };
  /** Write `text`, then say `done`; a write that answers late keeps the progress showing until it is saved, or says why not. */
  const finish = (text: string, done: string) => {
    const saving = latest.current.write(text);
    if (!saving) {
      say(done);
      return setPhase({ kind: 'idle' });
    }
    const field = identity;
    setPhase({ kind: 'saving' });
    void saving.then(
      (problem) => settle(field, problem || null, done),
      (e: unknown) => settle(field, e instanceof Error ? e.message : String(e), done)
    );
  };
  const shownField = useRef(identity);
  shownField.current = identity;
  const settle = (field: string, problem: string | null, done: string) => {
    // Another field or picture since, or the editor gone: the outcome was about something no longer shown.
    if (!alive.current || shownField.current !== field) return;
    say(problem ?? done);
    setPhase((p) => (p.kind !== 'saving' ? p : problem ? { kind: 'problem', message: problem, settings: false } : { kind: 'idle' }));
  };
  const cancel = () => {
    stop();
    setPhase({ kind: 'idle' });
    say('Canceled.');
  };
  /** The picture is being changed from the field: whatever is under way or offered was of the one it replaces. */
  const drop = () => {
    stop();
    setPhase((p) => (p.kind === 'idle' ? p : { kind: 'idle' }));
  };

  const announce = (
    <span className="sr-only" role="status">
      {said.text}
    </span>
  );
  if (off) return { action: null, panel: null, drop };
  const working = phase.kind === 'working' || phase.kind === 'saving';
  const action = (
    <button
      type="button"
      className="link-btn alt-ai-btn"
      aria-label={`Write with AI: ${name}`}
      disabled={working || aiBusy || !current}
      onClick={() => void start()}
    >
      <Sparkles aria-hidden="true" /> {working ? 'Writing…' : 'Write with AI'}
    </button>
  );
  const sameAsset = (p: { assetId: string; hash?: string }) => {
    const cur = latest.current.now();
    return cur.assetId === p.assetId && cur.hash === p.hash && !cur.decorative;
  };
  // Before the first description to these models, what it would send and to which model, whatever else is said under
  // the field. When no model can describe images, pressing the button says why and how to fix it: said under every
  // image field up front, it would crowd out the fields.
  const privacy = sends && sends !== told ? sends : null;
  const before = privacy && (
    <div className="alt-ai-note alt-ai-privacy" data-alt-ai="privacy">
      <span>{privacy}</span>
    </div>
  );
  const panel = (
    <>
      {announce}
      {before}
      {phase.kind === 'working' && (
        <div className="alt-ai-note" data-alt-ai="working">
          <span className="alt-ai-progress" role="progressbar" aria-label="Writing a description" />
          <span>Describing the picture…</span>
          <button type="button" className="btn btn-sm" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}
      {phase.kind === 'saving' && (
        <div className="alt-ai-note" data-alt-ai="saving">
          <span className="alt-ai-progress" role="progressbar" aria-label="Saving the description" />
          <span>Saving the description…</span>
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
                finish(phase.text, 'Description replaced.');
              }}
            >
              {latest.current.now().alt.trim() || latest.current.now().typing ? 'Replace' : 'Use it'}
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
            {decorativeNote ??
              'This picture looks decorative. If it says nothing a visitor needs, mark it decorative; otherwise describe it yourself.'}
          </span>
          <span className="alt-ai-acts">
            {decorate && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={aiBusy}
                onClick={() => {
                  if (sameAsset(phase)) latest.current.decorate?.();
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
  return { action, panel, drop };
}
