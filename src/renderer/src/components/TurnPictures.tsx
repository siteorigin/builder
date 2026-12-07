import { useEffect, useState } from 'react';
import type { AiTurnCapture, AiTurnCaptures } from '@shared/api';
import './TurnPictures.css';

/** How often pictures still being taken are asked for again. */
export const TURN_PICTURES_POLL_MS = 1500;
/** How many reads in a row may fail while pictures are being taken before they are no longer asked for. */
const TURN_PICTURES_RETRIES = 3;

/**
 * How each component an AI turn changed looked before and after it (#3477), as main pictured them once the turn was
 * kept (#3466): shown on the turn's chat result and in its review in History. Pictures still being taken are asked for
 * again until they are there; a pair the project's cache let go of, or one that could not be taken, says so in place
 * of the pictures. A turn that changed no component in place shows nothing. `load` is the editor's
 * api.project.aiTurnCaptures, given by the caller so the pictures depend on nothing else of the editor.
 */
export function TurnPictures({
  entryId,
  workspaceKey,
  load
}: {
  entryId: string;
  workspaceKey: string;
  load: (entryId: string, workspaceKey: string) => Promise<AiTurnCaptures>;
}) {
  const key = `${workspaceKey}\n${entryId}`;
  const [got, setGot] = useState<{ key: string; captures: AiTurnCapture[] } | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Whether the last answer shown had pictures still being taken. */
    let waiting = false;
    /** Reads that failed in a row: a few are asked again, never endlessly. */
    let failures = 0;
    const ask = () =>
      load(entryId, workspaceKey).then(
        (r) => {
          if (!live) return;
          failures = 0;
          // A turn History no longer holds, or a project no longer open, has nothing to show.
          const captures = r.state === 'found' ? r.captures : [];
          setGot({ key, captures });
          waiting = captures.some((c) => c.state === 'pending');
          if (waiting) timer = setTimeout(ask, TURN_PICTURES_POLL_MS);
        },
        () => {
          if (!live) return;
          // A read that failed while pictures were being taken keeps them as shown and asks again; a first one shows nothing.
          if (waiting && ++failures <= TURN_PICTURES_RETRIES) timer = setTimeout(ask, TURN_PICTURES_POLL_MS);
          else if (!waiting) setGot((g) => (g?.key === key ? g : { key, captures: [] }));
        }
      );
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The key says everything the pictures depend on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const captures = got?.key === key ? got.captures : [];
  if (!captures.length) return null;
  return (
    <div className="turn-pictures" role="group" aria-label="Components before and after this turn">
      {captures.map((c) => (
        <figure key={c.definitionId} className={`turn-picture ${c.state}`} aria-busy={c.state === 'pending' || undefined}>
          <figcaption>{c.name}</figcaption>
          {c.state === 'ready' ? (
            <div className="turn-picture-pair">
              <div className="turn-picture-side">
                <span className="turn-picture-label">Before</span>
                <img src={c.before} alt={`${c.name} before this turn`} />
              </div>
              <div className="turn-picture-side">
                <span className="turn-picture-label">After</span>
                <img src={c.after} alt={`${c.name} after this turn`} />
              </div>
            </div>
          ) : (
            <p className="turn-picture-note">{noteOf(c)}</p>
          )}
        </figure>
      ))}
    </div>
  );
}

/** What stands in place of a pair that is not there to show. */
function noteOf(c: AiTurnCapture): string {
  if (c.state === 'pending') return 'Picturing it before and after…';
  if (c.state === 'failed') return `It couldn’t be pictured before and after. ${c.message}`;
  return 'Its before and after pictures aren’t available. Only the most recent AI turns keep theirs.';
}
