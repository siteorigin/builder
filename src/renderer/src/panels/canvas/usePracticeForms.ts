import { useRef, useState } from 'react';
import type { FormSend, PracticeResult, PreviewForm } from '../../lib/form-practice';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';

/** The page's forms in Preview, whose sends are practice. */
export function usePracticeForms(canvas: { site: CanvasSite; frame: FrameSession }) {
  const { mode, studioView } = canvas.site;
  const { post } = canvas.frame;

  /** Forms in Preview (issue #193): the page's forms, the reply practice sends get, the last send, the live test on its way. */
  const [forms, setForms] = useState<PreviewForm[]>([]);
  const [practice, setPractice] = useState<PracticeResult>('success');
  // The forms panel folded to its title line, kept from page to page while Preview is open.
  const [practiceFolded, setPracticeFolded] = useState(false);
  const [lastSend, setLastSend] = useState<FormSend | null>(null);
  const [liveRequest, setLiveRequestState] = useState<string | null>(null);
  /** The live test the editor is waiting on, read by message handlers that may run before React re-renders. */
  const liveRequestRef = useRef<string | null>(null);
  const setLiveRequest = (id: string | null) => {
    liveRequestRef.current = id;
    setLiveRequestState(id);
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
    liveRequest,
    liveRequestRef,
    setLiveRequest,
    formsShown,
    shownForms,
    liveTest
  };
}

export type PracticeForms = ReturnType<typeof usePracticeForms>;
