import { useRef, useState } from 'react';
import type { FormMarked, FormSend, PracticeResult, PreviewForm } from '../../lib/form-practice';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';

/** The page's forms in Preview, whose sends are practice. */
export function usePracticeForms(canvas: { site: CanvasSite; frame: FrameSession }) {
  const { mode, studioView } = canvas.site;
  const { post } = canvas.frame;

  /** Forms in Preview (issue #193): the page's forms, the reply practice sends get, the last send, the live test on its way. */
  const [forms, setFormsState] = useState<PreviewForm[]>([]);
  const [practice, setPractice] = useState<PracticeResult>('success');
  // The forms panel folded to its title line, kept from page to page while Preview is open.
  const [practiceFolded, setPracticeFolded] = useState(false);
  const [lastSend, setLastSendState] = useState<FormSend | null>(null);
  /**
   * A practice send made on the page while a real test is on its way (#6852): said beside the real test's status,
   * never in its place, so what went out, or is still going, stays in view, whichever of the two answers first.
   */
  const [practiceAside, setPracticeAside] = useState<FormSend | null>(null);
  /** The form of a practice send begun beside a real test and not yet answered: its reply goes beside the test's too. */
  const overlapping = useRef<string | null>(null);
  const [liveRequest, setLiveRequestState] = useState<string | null>(null);
  /** The live test the editor is waiting on, read by message handlers that may run before React re-renders. */
  const liveRequestRef = useRef<string | null>(null);
  const setLiveRequest = (id: string | null) => {
    liveRequestRef.current = id;
    setLiveRequestState(id);
  };
  /**
   * The last send, as the page reports it. A practice send while a real test is on its way goes beside it, and so does
   * its reply if the test settles first. A send of its own, or none, takes the place of both.
   */
  const setLastSend = (send: FormSend | null) => {
    if (send?.kind === 'practice' && (liveRequestRef.current || overlapping.current === send.id)) {
      overlapping.current = send.result === 'sending' ? send.id : null;
      setPracticeAside(send);
      return;
    }
    if (send?.kind !== 'live') {
      overlapping.current = null;
      setPracticeAside(null);
    }
    setLastSendState(send);
  };
  // A practice send's result is about its form: once the page no longer lists that form, it describes nothing shown,
  // and must not read as the result of a form that took its place (#6852). A real test's result names where it went,
  // and stays.
  const setForms = (next: PreviewForm[]) => {
    setFormsState(next);
    setLastSendState((last) => (last?.kind === 'practice' && !next.some((f) => f.id === last.id) ? null : last));
    setPracticeAside((aside) => (aside && !next.some((f) => f.id === aside.id) ? null : aside));
    // The tested form back on the page under the id it had (its part of the page drawn again) after the page said it
    // had gone: asked about once more, so the confirmation does not go on saying it is not there.
    const id = markedFor.current;
    if (id && markedNow.current?.gone && next.some((f) => f.id === id)) {
      setMarked(null);
      post('formMark', { id, show: false });
    }
  };
  /** What the page says about the form it rings for a real test (#6852), while one is. */
  const [marked, setMarkedState] = useState<FormMarked | null>(null);
  const markedNow = useRef<FormMarked | null>(null);
  const setMarked = (report: FormMarked | null) => {
    markedNow.current = report;
    setMarkedState(report);
  };
  const markedFor = useRef<string | null>(null);
  /**
   * Ring a form on the page: the real test's (`id`, until it is called again), or one the author asked to see, for a
   * moment (`locate`, its name). `show` brings it into view. `null` takes the real test's ring away.
   */
  const markForm = (id: string | null, how: { show?: boolean; locate?: string } = {}) => {
    if (!how.locate && id !== markedFor.current) {
      markedFor.current = id;
      setMarked(null);
    }
    post('formMark', { id: id ?? '', show: !!how.show, ...(how.locate ? { locate: how.locate } : {}) });
  };
  /**
   * The page's report on the form it rings, kept only while that is the real test's form: what it holds, or that the
   * page no longer has it. Before the first, `marked` is null: the page is still being asked.
   */
  const noteMarked = (report: FormMarked) => {
    if (report.id !== markedFor.current) return;
    setMarked(report);
  };
  // Forms in Preview: the panel stands at the top of the canvas's foot.
  const formsShown = mode === 'preview' && forms.length > 0;
  // A component previewed on its own (Component Studio) is no form of the website's: it is offered no real test.
  const shownForms = studioView ? forms.map((f) => ({ ...f, live: false })) : forms;
  const liveTest = (form: PreviewForm) => {
    const requestId = `live-${Date.now()}`;
    setLiveRequest(requestId);
    setLastSend(null);
    // The address the author was shown: the page refuses the test if the form would now send anywhere else.
    post('formLiveTest', { id: form.id, target: form.destination, requestId });
  };

  return {
    forms,
    setForms,
    practice,
    setPractice,
    practiceFolded,
    setPracticeFolded,
    lastSend,
    setLastSend,
    practiceAside,
    liveRequest,
    liveRequestRef,
    setLiveRequest,
    formsShown,
    shownForms,
    liveTest,
    marked,
    markForm,
    noteMarked
  };
}

export type PracticeForms = ReturnType<typeof usePracticeForms>;
