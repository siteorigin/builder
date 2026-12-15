import { registerCanvasSurface } from '../../lib/canvas-capture';
import { computedValues, provideComputedStyle } from '../../lib/computed-style';
import { useEffect, useRef } from 'react';
import { api, getState } from '../../store';
import { pinChainOf } from '../../lib/payload';
import { isRemoteShell } from '../../lib/remote-session';
import { setPlainPaste } from '../../lib/plain-paste';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { OpenEdits } from './useOpenEdits';

/**
 * What the rest of the editor reads of the page through the canvas: pasted text, a screenshot, the styles it works
 * out.
 */
export function useFrameReaders(canvas: { frame: FrameSession; measures: PageMeasures; edits: OpenEdits }) {
  const { frameRef, postNow, scrollRef, measureWaiters, shownRevision } = canvas.frame;
  const { descFor } = canvas.measures;
  const { pendingEdits } = canvas.edits;

  // Edit → Paste and Match Style while text on the canvas is being edited (#4519): the page reads plain text pasted
  // into rich text as Markdown when it is written in Markdown, and cannot tell the browser's Paste and Match Style from
  // a paste, so the menu item hands the edit the clipboard's words to put in as written (pastePlain in the bridge): the
  // page notes where the caret is as it is chosen, and takes the words only where the caret still is.
  useEffect(
    () =>
      setPlainPaste(() => {
        const frame = frameRef.current;
        const editId = [...pendingEdits.current.keys()].at(-1);
        if (!frame || document.activeElement !== frame || editId === undefined) return false;
        const ask = Math.random().toString(36).slice(2);
        postNow.current('pastePlain', { editId, ask });
        void api.edit.plainText().then(
          (text) => {
            if (text && pendingEdits.current.has(editId) && document.activeElement === frameRef.current)
              postNow.current('pastePlain', { editId, ask, text });
          },
          () => undefined
        );
        return true;
      }),
    []
  );
  /**
   * What a canvas screenshot for the AI reads of the canvas (#4538): the page's frame, the part of the window the page
   * shows in, and how far the page is scrolled, as the page says when asked (nothing, if it hasn't said within half a
   * second). The latest render's `post` asks it, so it asks the page the frame shows now.
   */
  useEffect(
    () =>
      registerCanvasSurface({
        frame: () => frameRef.current,
        // Its client area: never the scroll view's own scrollbars.
        view: () => {
          const el = scrollRef.current;
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return new DOMRect(r.x + el.clientLeft, r.y + el.clientTop, el.clientWidth, el.clientHeight);
        },
        scroll: () =>
          new Promise((resolve) => {
            const requestId = Math.random().toString(36).slice(2);
            const timer = setTimeout(() => {
              measureWaiters.current.delete(requestId);
              resolve(null);
            }, 500);
            measureWaiters.current.set(requestId, (raw) => {
              measureWaiters.current.delete(requestId);
              clearTimeout(timer);
              const at = (raw as { scroll?: unknown } | null)?.scroll;
              resolve(Array.isArray(at) && typeof at[0] === 'number' && typeof at[1] === 'number' ? { x: at[0], y: at[1] } : null);
            });
            postNow.current('pointAt', { requestId, x: 0, y: 0 });
          }),
        // What a comment pin let go at a point lands on (#4547): the page's elements there, with their boxes.
        pointPin: (x, y) =>
          new Promise((resolve) => {
            const requestId = Math.random().toString(36).slice(2);
            const timer = setTimeout(() => {
              measureWaiters.current.delete(requestId);
              resolve(null);
            }, 1000);
            measureWaiters.current.set(requestId, (raw) => {
              measureWaiters.current.delete(requestId);
              clearTimeout(timer);
              const r = raw as { pin?: unknown; scroll?: unknown } | null;
              const pin = r ? pinChainOf(r.pin) : null;
              const at = r?.scroll;
              resolve(
                pin && Array.isArray(at) && typeof at[0] === 'number' && typeof at[1] === 'number'
                  ? { ...pin, scroll: { x: at[0], y: at[1] } }
                  : null
              );
            });
            postNow.current('pointAt', { requestId, x, y, pin: true });
          })
      }),
    []
  );
  // What the browser computes for the selected element, for the Style provenance popover (#4605): asked of the page
  // the frame shows now, and null when it has no answer within a second. Each answer carries the revision the page
  // shows as it lands, so a reading of a change not yet drawn is known as one (a guest's page follows the host's).
  const descForNow = useRef(descFor);
  descForNow.current = descFor;
  useEffect(
    () =>
      provideComputedStyle(
        (names) =>
          new Promise((resolve) => {
            const desc = descForNow.current(getState().selection);
            if (!desc || !frameRef.current) return resolve(null);
            const requestId = Math.random().toString(36).slice(2);
            const timer = setTimeout(() => {
              measureWaiters.current.delete(requestId);
              resolve(null);
            }, 1000);
            measureWaiters.current.set(requestId, (raw) => {
              measureWaiters.current.delete(requestId);
              clearTimeout(timer);
              const answer = raw as { values?: unknown; hovered?: unknown } | null;
              const values = computedValues(answer?.values);
              resolve(
                values && {
                  values,
                  revision: isRemoteShell(getState()) ? null : shownRevision.current,
                  hovered: answer?.hovered === true
                }
              );
            });
            postNow.current('measureComputed', { requestId, desc, names });
          })
      ),
    []
  );
}
