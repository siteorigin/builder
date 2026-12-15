import { useEffect } from 'react';
import { getState } from '../../store';
import { setStylePreviewSink } from '../../lib/style-preview';
import { setTokenPreviewSink } from '../../lib/token-preview';
import { setStandInSink } from '../../lib/stand-ins';
import { deletionAddress, placementsShown, setDeletionSink } from '../../lib/delete-preview';
import { replayHolds, setVariantPreviewSink } from '../../lib/variant-preview';
import { inDefinition, throughPlacement } from '@shared/model';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';

/** Shows a change on the page before it is saved: a style, a token, a stand-in, a deletion, a variant. */
export function usePreviewSinks(canvas: { frame: FrameSession; measures: PageMeasures }) {
  const { ready, stylePort, viewNow, post } = canvas.frame;
  const { descFor } = canvas.measures;

  // A style chosen in the Inspector, shown on the page before its save (lib/style-preview): only on the page being edited
  // in this canvas, never in Preview or Component Studio.
  useEffect(() => {
    setStylePreviewSink({
      show: (id, seq, pick, media, pointed) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode) return false;
        const desc = descFor(pick.ref);
        if (!desc) return false;
        const { decls, base, times, important, cls, edge, rule } = pick;
        sendStyle({ id, seq, desc, decls, base, times, important, cls, edge, rule, media, ...(pointed ? { pointed: true } : {}) });
        return true;
      },
      handoff: (id, seq, revision) => sendStyle({ id, seq, handoff: revision }),
      clear: (id, seq) => sendStyle({ id, seq, clear: true })
    });
    return () => setStylePreviewSink(null);
  });
  // A site style changed in Site styles, shown on the page before its save (lib/token-preview): on the canvas in Edit,
  // never in Preview or Component Studio. Site-wide, so not tied to the page shown: it goes on the same port.
  useEffect(() => {
    setTokenPreviewSink({
      show: (id, seq, rules, pointed) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode) return false;
        sendStyle({ tokens: true, id, seq, rules, ...(pointed ? { pointed: true } : {}) }, 'tokenPreview');
        return true;
      },
      handoff: (id, seq, revision) => sendStyle({ tokens: true, id, seq, handoff: revision }, 'tokenPreview'),
      clear: (id, seq) => sendStyle({ tokens: true, id, seq, clear: true }, 'tokenPreview')
    });
    return () => setTokenPreviewSink(null);
  });
  // An element inserted or duplicated, shown on the page before its save (lib/stand-ins, #4593): on the canvas in Edit,
  // never in Preview or Component Studio, nor while the AI works on the project (the save is refused then). It goes on
  // the same port, which reaches the page while a save keeps the main process busy.
  useEffect(() => {
    setStandInSink({
      show: (id, entries) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode || s.snapshot?.aiBusy) return false;
        sendStyle({ standIn: true, id, entries }, 'standIn');
        return true;
      },
      handoff: (id, revision) => sendStyle({ standIn: true, id, handoff: revision }, 'standIn'),
      clear: (id) => sendStyle({ standIn: true, id, clear: true }, 'standIn')
    });
    return () => setStandInSink(null);
  });
  // An element deleted, taken off the page before its save (lib/delete-preview, #4506): on the canvas in Edit, never in
  // Preview or Component Studio, nor while the AI works on the project (the save is refused then). On the same port. A
  // design's element edited everywhere goes from every placement of the design on the page shown, nested ones too.
  useEffect(() => {
    setDeletionSink({
      addresses: (st, ref) => {
        const s = getState();
        const dm = s.definitionMode;
        if (!dm || !inDefinition(ref, dm.definitionId)) return deletionAddress(st, ref);
        if (dm.studio || !s.pageId) return [];
        return placementsShown(st, dm.definitionId, s.pageId).flatMap((pl) => deletionAddress(st, throughPlacement(ref, pl)));
      },
      show: (id, show) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode?.studio || s.snapshot?.aiBusy) return false;
        sendStyle({ deletion: true, id, ...show }, 'deletePreview');
        return true;
      },
      handoff: (id, revision) => sendStyle({ deletion: true, id, handoff: revision }, 'deletePreview'),
      clear: (id) => sendStyle({ deletion: true, id, clear: true }, 'deletePreview')
    });
    return () => setDeletionSink(null);
  });
  // An option of a component's design pointed at or chosen in the Inspector, shown on the page before its save
  // (lib/variant-preview, #4595): on the canvas in Edit, never in Preview or Component Studio. Every copy of each element
  // that carries the option's axis, wherever it is found on the page shown.
  useEffect(() => {
    setVariantPreviewSink({
      show: (id, seq, show, hold) => {
        const s = getState();
        if (!ready || s.mode !== 'edit' || s.definitionMode) return false;
        const descs = show.refs.flatMap((r) => descFor(r) ?? []);
        if (!descs.length) return false;
        sendStyle({ variant: true, id, seq, prefix: show.prefix, cls: show.cls, descs, hold }, 'variantPreview');
        return true;
      },
      handoff: (id, seq, revision) => sendStyle({ variant: true, id, seq, handoff: revision }, 'variantPreview'),
      clear: (id, seq) => sendStyle({ variant: true, id, seq, clear: true }, 'variantPreview')
    });
    return () => setVariantPreviewSink(null);
  });
  // A new frame is told the options chosen whose saves it has yet to show once it can take them (its page told them as
  // its port opened, before the canvas took it as ready).
  useEffect(() => {
    if (ready) replayHolds(getState().snapshot);
  }, [ready]);
  useEffect(
    () => () => {
      stylePort.current?.close();
      stylePort.current = null;
    },
    []
  );
  /** A style or token preview's message, on the frame's own port when it has one (see openFramePort). */
  function sendStyle(
    payload: Record<string, unknown>,
    type: 'stylePreview' | 'tokenPreview' | 'standIn' | 'variantPreview' | 'deletePreview' = 'stylePreview'
  ) {
    // Stamped with the page the editor knows the frame to show, so a pick reaching a page it has since left shows nothing.
    const stamped = { ...payload, navigationId: viewNow()?.navigationId ?? '' };
    if (stylePort.current) stylePort.current.postMessage(stamped);
    else post(type, stamped);
  }
}
