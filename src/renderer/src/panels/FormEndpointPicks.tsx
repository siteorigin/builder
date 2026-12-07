/**
 * Under a form's endpoint on a Node.js server: the site's own API endpoints that answer a POST, to send the form to
 * with a click (#1879). They are offered in Developer mode, as Site settings lists them, and only the host's own,
 * never a guest's in another computer's live session, whose project they are. Typing an endpoint works either way.
 *
 * The project is asked for them each time they are opened, and again when the author comes back to the app while
 * they are open (an endpoint changed in another editor), so the list is the one on disk then. Nothing is asked of the
 * disk while the author only moves between forms.
 */
import { useEffect, useRef, useState } from 'react';
import { formEndpointRoutes } from '@shared/form-contract';
import { api, useStore } from '../store';
import { Tooltip } from '../components/Tooltip';

export function FormEndpointPicks({ value, onPick }: { value: unknown; onPick: (route: string) => void }) {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  const shown = useStore((s) => !!s.settings?.developerMode && s.remote.phase !== 'admitted');
  if (!shown || !opening) return null;
  // A fresh list for each project opened: nothing asked for one is shown for another.
  return <Picks key={opening} opening={opening} value={value} onPick={onPick} />;
}

function Picks({ opening, value, onPick }: { opening: string; value: unknown; onPick: (route: string) => void }) {
  // Null while closed; the routes once listed, or an error.
  const [list, setList] = useState<{ routes: string[] } | { error: string } | 'loading' | null>(null);
  // Only the latest listing counts: one overtaken by another opening, or asked for before the picks closed, is dropped.
  const asked = useRef(0);
  // Where keyboard focus goes when the button the author used goes away: Close once opened, Choose once closed.
  const closeButton = useRef<HTMLButtonElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef<'open' | 'closed' | null>(null);
  // While a fresh list is on its way, the routes shown may be gone: none of them can be picked until it comes.
  const [refreshing, setRefreshing] = useState(false);
  const load = () => {
    const mine = ++asked.current;
    const settle = (next: { routes: string[] } | { error: string }) => {
      if (mine !== asked.current) return;
      setList(next);
      setRefreshing(false);
    };
    api.project.listEndpoints(opening).then(
      (r) => settle(r.ok ? { routes: formEndpointRoutes(r.endpoints) } : { error: r.message }),
      (e: unknown) => settle({ error: e instanceof Error ? e.message : String(e) })
    );
  };
  const isOpen = list !== null;
  useEffect(() => {
    if (!isOpen) return;
    const back = () => {
      setRefreshing(true);
      load();
    };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      asked.current++;
    },
    []
  );
  useEffect(() => {
    if (moveFocus.current === 'open') closeButton.current?.focus();
    else if (moveFocus.current === 'closed') chooseButton.current?.focus();
    moveFocus.current = null;
  });
  const open = () => {
    moveFocus.current = 'open';
    setList('loading');
    load();
  };
  const close = () => {
    asked.current++;
    moveFocus.current = 'closed';
    setRefreshing(false);
    setList(null);
  };
  if (list === null)
    return (
      <span className="form-endpoint-picks field-hint-note">
        <button ref={chooseButton} type="button" className="link-btn" onClick={open}>
          Choose one of your site’s endpoints
        </button>
      </span>
    );
  const current = String(value ?? '').trim();
  return (
    <span className="form-endpoint-picks field-hint-note" role="group" aria-label="Your site’s endpoints">
      {list === 'loading' ? (
        'Looking for endpoints…'
      ) : 'error' in list ? (
        `Your site’s endpoints can’t be listed: ${list.error}`
      ) : !list.routes.length ? (
        'None of your site’s endpoints answers a POST yet. Add one in Site settings, under API endpoints.'
      ) : (
        <>
          Your site’s endpoints:{' '}
          {list.routes.map((route, i) => (
            <span key={route}>
              {i > 0 && ', '}
              <Tooltip state="Send this form to this endpoint">
                <button
                  type="button"
                  className="link-btn"
                  aria-pressed={route === current}
                  disabled={refreshing}
                  onClick={() => (onPick(route), close())}
                >
                  {route}
                </button>
              </Tooltip>
            </span>
          ))}
        </>
      )}{' '}
      <button ref={closeButton} type="button" className="link-btn" onClick={close}>
        Close
      </button>
    </span>
  );
}
