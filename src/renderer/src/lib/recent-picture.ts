/**
 * The site's first screen as it was last left (#1766), for the newest project's card on Welcome: the picture the app
 * keeps of each project's first page, read once the list is up and again whenever the list is read again (a project
 * closed meanwhile leaves a newer picture). Until the answer comes the card keeps the picture's place empty, so a
 * picture that comes at once never takes over from the site's icon; with none kept, the card shows the icon.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../store';

export type RecentPicture = { state: 'pending' } | { state: 'none' } | { state: 'shown'; url: string; aspect: number };

interface Held {
  dir: string;
  token: string;
  url: string;
  /** Its width over its height. */
  aspect: number;
}

/** The kept picture of the project at `dir` (null for none), read again whenever `reread` changes. */
export function useRecentPicture(dir: string | null, reread: unknown): RecentPicture {
  const [held, setHeld] = useState<Held | null>(null);
  // The folder an answer, picture or none, has come for: until then the place stays empty.
  const [answered, setAnswered] = useState<string | null>(null);
  const current = useRef<Held | null>(null);
  current.current = held;

  useEffect(() => {
    if (!dir) return;
    let gone = false;
    const swap = (next: Held | null, was: Held | null) => {
      // The answer counts once its picture can be drawn: a plain page never stands in for a moment first.
      setAnswered(dir);
      setHeld(next);
      if (was) URL.revokeObjectURL(was.url);
    };
    // Never a broken Welcome: an app without the call answers as a project with no picture does.
    void Promise.resolve()
      .then(() => api.projects.recentPicture(dir))
      .catch(() => null)
      .then((found) => {
        if (gone) return;
        const was = current.current;
        // The same picture again keeps the one drawn, so a list read again never redraws the card.
        if (found && was?.dir === dir && was.token === found.token) return;
        if (!found) return void swap(null, was);
        const url = URL.createObjectURL(new Blob([found.bytes as Uint8Array<ArrayBuffer>], { type: found.type }));
        // Decoded before it is drawn, so it comes in whole; one that cannot be decoded counts as none.
        const img = new Image();
        img.src = url;
        void img.decode().then(
          () =>
            gone ? URL.revokeObjectURL(url) : swap({ dir, token: found.token, url, aspect: img.naturalWidth / img.naturalHeight }, was),
          () => {
            URL.revokeObjectURL(url);
            if (!gone) swap(null, was);
          }
        );
      });
    return () => {
      gone = true;
    };
  }, [dir, reread]);

  // Let go of the last picture with Welcome.
  useEffect(() => () => void (current.current && URL.revokeObjectURL(current.current.url)), []);

  if (!dir) return { state: 'none' };
  if (held?.dir === dir) return { state: 'shown', url: held.url, aspect: held.aspect };
  return answered === dir ? { state: 'none' } : { state: 'pending' };
}
