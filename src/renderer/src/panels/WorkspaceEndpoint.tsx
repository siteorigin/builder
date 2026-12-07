/**
 * The code workspace's tools for an endpoint open in it (#3056): its side pane, beside the editor, shows the API
 * endpoints panel's request tester and environment variables as tabs over the page preview, so an endpoint is tested
 * and its variables set without leaving the code. The page preview stays in the pane as the third tab.
 */
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { endpointMethods, endpointRoute } from '@shared/endpoints';
import { api, useStore } from '../store';
import { EndpointTester, EndpointVariables } from './EndpointTools';

/** Where the tabs and their panels are named: one code workspace is open at a time. */
export const ENDPOINT_TABS_ID = 'cw-endpoint';
const idBase = ENDPOINT_TABS_ID;

const NO_METHODS: string[] = [];

/** The side pane's tabs while an endpoint is open. */
export type EndpointTab = 'request' | 'variables' | 'page';
const TABS: Array<{ value: EndpointTab; label: string }> = [
  { value: 'request', label: 'Request' },
  { value: 'variables', label: 'Variables' },
  { value: 'page', label: 'Page' }
];

/** The tab bar and the Request and Variables panels; the Page panel is the preview's own frame. */
/**
 * `text`: the endpoint's code as the editor last read or saved it (null until read), the tester's Method following the
 * handlers it exports.
 */
/** `aside`: said at the end of the tabs' row (which version of the file the tools run). */
export function WorkspaceEndpointTools({
  opening,
  file,
  text,
  tab,
  onTab,
  aside
}: {
  opening: string;
  file: string;
  text: string | null;
  tab: EndpointTab;
  onTab: (tab: EndpointTab) => void;
  aside?: ReactNode;
}) {
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const previewReady = useStore((s) => s.runtime.state === 'ready');
  const methods = useMemo(() => (text === null ? NO_METHODS : endpointMethods(text)), [text]);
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
    const n =
      e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
    if (n === null) return;
    e.preventDefault();
    const next = TABS[(n + TABS.length) % TABS.length].value;
    choose(next);
    requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>(`#${CSS.escape(`${idBase}-tab-${next}`)}`)?.focus());
  };
  return (
    <>
      <div className="cw-side-head">
        <div ref={bar} className="tabs cw-side-tabs" role="tablist" aria-label="Endpoint tools" onKeyDown={move}>
          {TABS.map((t) => (
            <button
              key={t.value}
              id={`${idBase}-tab-${t.value}`}
              type="button"
              role="tab"
              className="tab"
              aria-selected={tab === t.value}
              aria-controls={`${idBase}-panel-${t.value}`}
              tabIndex={tab === t.value ? 0 : -1}
              onClick={() => choose(t.value)}
            >
              {t.label}
            </button>
          ))}
        </div>
        {aside}
      </div>
      {/* Both kept while hidden, so what is typed and the last answer are still there on coming back to them. Each tab names
          its tool, so neither repeats its heading on screen. */}
      <div
        role="tabpanel"
        id={`${idBase}-panel-request`}
        aria-labelledby={`${idBase}-tab-request`}
        className="cw-side-panel"
        hidden={tab !== 'request'}
      >
        <EndpointTester
          key={opening}
          opening={opening}
          route={endpointRoute(file)}
          target={file}
          methods={methods}
          previewReady={previewReady}
          heading={false}
        />
      </div>
      <div
        role="tabpanel"
        id={`${idBase}-panel-variables`}
        aria-labelledby={`${idBase}-tab-variables`}
        className="cw-side-panel"
        hidden={tab !== 'variables'}
      >
        <EndpointVariables key={opening} opening={opening} readOnly={readOnly} publishLink={false} heading={false} readAgain={varsShown} />
      </div>
    </>
  );
}
