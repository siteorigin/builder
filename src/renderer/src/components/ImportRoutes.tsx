import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ChevronDown, Globe, Plug, RefreshCw } from 'lucide-react';
import { IMPORT_PLATFORMS, type ImportPlatform, type ImportPlatformId, type ImportRoute, type RouteWay } from '@shared/import-routes';
import { SourceMark } from './SourceMark';
import './ImportRoutes.css';

/** One thing a route can be done with where the list is shown. */
export interface RouteAction {
  label: string;
  icon?: ReactNode;
  run: () => void;
  disabled?: boolean;
}

/** What a route offers where the list is shown: what to do about it here, and a note when it isn't done here. */
export interface RouteHere {
  /** Said under the route, before its actions: where it is done instead, or what to do first. */
  note?: string;
  actions?: RouteAction[];
}

/**
 * Where content can come from (#5458), as a list of platforms an author may be moving from: each row opens to say
 * how what is there comes across (a one-time copy, or a collection kept in step with its source) and what to do about
 * it here, which `here` works out for where the list is shown (Welcome, or the Import dialog where it was opened). One
 * row is open at a time, so the list stays a list of names to scan.
 */
export function ImportRoutes({
  here,
  title = 'Coming from another platform?',
  open: openFirst = null,
  focus = false,
  way,
  className
}: {
  here: (route: ImportRoute, platform: ImportPlatform) => RouteHere;
  /** Its heading; none where the dialog's title says it already. */
  title?: string | null;
  /** The row open as the list first shows. */
  open?: ImportPlatformId | null;
  /** Whether that row's head takes the dialog's first focus: the platform was asked for by name. */
  focus?: boolean;
  /** The route of that row asked for too: its first action takes the focus, when it has one to take. */
  way?: RouteWay;
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState<ImportPlatformId | null>(openFirst);
  // A platform asked for by name is brought into view as the list shows, in a short window too.
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (focus && openFirst) list.current?.querySelector(`[data-route="${openFirst}"]`)?.scrollIntoView({ block: 'nearest' });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section
      className={['import-routes', className].filter(Boolean).join(' ')}
      data-testid="import-routes"
      {...(title ? { 'aria-labelledby': `${id}-title` } : { 'aria-label': 'Platforms' })}
    >
      {title && (
        <h3 className="import-routes-title" id={`${id}-title`}>
          {title}
        </h3>
      )}
      <p className="import-routes-lead">
        An import copies what you choose once: later changes there don’t follow. A connection keeps a collection in step with its source.
      </p>
      <ul className="import-routes-list" ref={list}>
        {IMPORT_PLATFORMS.map((p) => {
          const shown = open === p.id;
          const panel = `${id}-${p.id}`;
          const hs = p.routes.map((r) => (shown ? here(r, p) : {}));
          // Focus asked for here: on the route asked for's first action it can take, else on the row's head.
          const asked = focus && p.id === openFirst;
          const to = asked && way ? p.routes.findIndex((r, i) => r.way === way && hs[i].actions?.some((a) => !a.disabled)) : -1;
          return (
            <li key={p.id} className="import-route" data-route={p.id} data-open={shown || undefined}>
              <button
                type="button"
                className="import-route-head"
                aria-expanded={shown}
                aria-controls={panel}
                {...(asked && to < 0 ? { 'data-autofocus': true } : {})}
                onClick={() => setOpen(shown ? null : p.id)}
              >
                {p.mark ? (
                  <SourceMark source={p.mark} className="import-route-mark" />
                ) : p.id === 'website' ? (
                  <Globe className="import-route-mark" aria-hidden="true" />
                ) : (
                  <Plug className="import-route-mark" aria-hidden="true" />
                )}
                <span className="import-route-name">{p.name}</span>
                <span className="import-route-summary">{p.summary}</span>
                <ChevronDown className="import-route-chevron" aria-hidden="true" />
              </button>
              <div className="import-route-detail" id={panel} hidden={!shown} data-route-detail="">
                {p.routes.map((r, i) => {
                  const h = hs[i];
                  const first = i === to ? h.actions?.find((a) => !a.disabled) : undefined;
                  return (
                    <div className="import-route-way" key={i}>
                      <p className="import-route-way-head">
                        <span className="badge import-route-keeps">
                          {r.keeps === 'sync' ? <RefreshCw aria-hidden="true" /> : <ArrowDownToLine aria-hidden="true" />}
                          {r.keeps === 'sync' ? 'Stays in sync' : 'One-time copy'}
                        </span>
                        <span className="import-route-way-title">{r.title}</span>
                      </p>
                      {/* What holds here comes first, before how it is done there. */}
                      {h.note && <p className="import-route-note">{h.note}</p>}
                      {r.how.map((t, j) => (
                        <p className="import-route-how" key={j}>
                          {t}
                        </p>
                      ))}
                      {!!h.actions?.length && (
                        <div className="import-route-acts">
                          {h.actions.map((a) => (
                            <button
                              key={a.label}
                              type="button"
                              className="btn btn-sm"
                              disabled={a.disabled}
                              {...(a === first ? { 'data-autofocus': true } : {})}
                              onClick={a.run}
                            >
                              {a.icon}
                              {a.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
