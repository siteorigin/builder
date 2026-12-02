/**
 * The code workspace's tools for an endpoint open in it (#3056): its side pane, beside the editor, shows the API
 * endpoints panel's request tester and environment variables as tabs over the page preview, so an endpoint is tested
 * and its variables set without leaving the code. The page preview stays in the pane as the third tab.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { endpointMethods, endpointRoute } from '@shared/endpoints';
import { api, useStore } from '../store';
import { EndpointTester, EndpointVariables } from './EndpointTools';

/** Where the tabs and their panels are named: one code workspace is open at a time. */
export const ENDPOINT_TABS_ID = 'cw-endpoint';
const idBase = ENDPOINT_TABS_ID;

/** The side pane's tabs while an endpoint is open. */
export type EndpointTab = 'request' | 'variables' | 'page';
const TABS: Array<{ value: EndpointTab; label: string }> = [
  { value: 'request', label: 'Request' },
  { value: 'variables', label: 'Variables' },
  { value: 'page', label: 'Page' }
];

/**
 * The handlers the endpoint at `file` exports, read from its file as the API endpoints panel reads them: read again when
 * it opens, after each save (`saves`) and on coming back to the app, so the tester's Method follows the code. Read from
 * the file itself rather than the project's list of endpoints, which stops at a depth the workspace's files go past.
 * Empty until read.
 */
function useEndpointMethods(opening: string, file: string, saves: number): string[] {
  const [methods, setMethods] = useState<{ file: string; methods: string[] } | null>(null);
  const asked = useRef(0);
  useEffect(() => {
    let alive = true;
    const read = () => {
      const n = ++asked.current;
      void api.project
        .readCodeFile(opening, file)
        .then((r) => {
          // Only the latest read counts, so a slow one never shows another file's handlers.
          if (!alive || n !== asked.current || r?.ok !== true || typeof r.text !== 'string') return;
          setMethods({ file, methods: endpointMethods(r.text) });
        })
        .catch(() => undefined);
    };
    read();
    window.addEventListener('focus', read);
    return () => {
      alive = false;
      window.removeEventListener('focus', read);
    };
  }, [opening, file, saves]);
  return methods?.file === file ? methods.methods : [];
}

/** The tab bar and the Request and Variables panels; the Page panel is the preview's own frame. */
export function WorkspaceEndpointTools({ opening, file, saves, tab, onTab }: { opening: string; file: string; saves: number; tab: EndpointTab; onTab: (tab: EndpointTab) => void }) {
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const previewReady = useStore((s) => s.runtime.state === 'ready');
  const methods = useEndpointMethods(opening, file, saves);
  // The variables are read again each time their tab is chosen: the assistant, or another window, may have declared one
  // while another tab was shown.
  const [varsShown, setVarsShown] = useState(0);
  const choose = (t: EndpointTab) => {
    if (t === 'variables' && tab !== 'variables') setVarsShown((n) => n + 1);
    onTab(t);
  };
  const bar = useRef<HTMLDivElement>(null);
  const move = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.value === tab);
    const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
    if (n === null) return;
    e.preventDefault();
    const next = TABS[(n + TABS.length) % TABS.length].value;
    choose(next);
    requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>(`#${CSS.escape(`${idBase}-tab-${next}`)}`)?.focus());
  };
  return (
    <>
      <div ref={bar} className="tabs cw-side-tabs" role="tablist" aria-label="Endpoint tools" onKeyDown={move}>
        {TABS.map((t) => (
          <button key={t.value} id={`${idBase}-tab-${t.value}`} type="button" role="tab" className="tab" aria-selected={tab === t.value} aria-controls={`${idBase}-panel-${t.value}`} tabIndex={tab === t.value ? 0 : -1} onClick={() => choose(t.value)}>
            {t.label}
          </button>
        ))}
      </div>
      {/* Both kept while hidden, so what is typed and the last answer are still there on coming back to them. */}
      <div role="tabpanel" id={`${idBase}-panel-request`} aria-labelledby={`${idBase}-tab-request`} className="cw-side-panel" hidden={tab !== 'request'}>
        <EndpointTester key={opening} opening={opening} route={endpointRoute(file)} methods={methods} previewReady={previewReady} />
      </div>
      <div role="tabpanel" id={`${idBase}-panel-variables`} aria-labelledby={`${idBase}-tab-variables`} className="cw-side-panel" hidden={tab !== 'variables'}>
        <EndpointVariables key={opening} opening={opening} readOnly={readOnly} publishLink={false} readAgain={varsShown} />
      </div>
    </>
  );
}
