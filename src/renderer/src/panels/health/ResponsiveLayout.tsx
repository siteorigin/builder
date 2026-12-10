/**
 * Project health's responsive layout check (#5307, shared/responsive-check): a page of the site measured at phone,
 * tablet and desktop widths, in windows of the app's own that are never shown, only when the author presses Check
 * responsive layout: never as the site is edited. Its findings lead to the element at the width it was measured at,
 * or to the page, and offer Fix with AI where the AI is offered. The check is called off when Project health closes,
 * or the project does; one made before the project changed says so, with the way to check again.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { CircleCheck, Info, TriangleAlert } from 'lucide-react';
import type { ElementRef, ProjectState } from '@shared/types';
import type { InspectionRef } from '@shared/inspection';
import { refExists } from '@shared/model';
import { pageName } from '@shared/chatSuggestions';
import {
  RESPONSIVE_KINDS,
  RESPONSIVE_VIEWPORTS,
  responsiveName,
  responsiveRows,
  responsiveWidth,
  type ResponsiveCheckResult,
  type ResponsiveRow,
  type ResponsiveViewport
} from '@shared/responsive-check';
import type { SeoHandoff } from '@shared/seoHandoff';
import { api, getState, setViewport, useStore } from '../../store';
import { selectPage } from '../../lib/actions';
import { isRemoteShell, aiHandoffOffered, viewRole } from '../../lib/remote-session';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { AiHandoffButton } from '../../components/AiHandoff';
import { Spinner } from '../../components/ui';
import { HealthRow, offeredFix, showElement, showPage } from './parts';

/** The element a finding names, as the editor selects it: a declared part of a placement is selected as that part. */
export function measuredElement(state: ProjectState, ref: InspectionRef): ElementRef | null {
  const owner = ref.owner;
  const base: ElementRef = { owner, instancePath: [], nodeId: ref.nodeId };
  if (ref.partId && ref.partId !== 'root') {
    const tree =
      owner.kind === 'page'
        ? state.pages[owner.id]
        : owner.kind === 'shell' && (owner.id === 'header' || owner.id === 'footer')
          ? state.site.shell[owner.id]
          : undefined;
    const node = tree && Object.hasOwn(tree.nodes, ref.nodeId) ? tree.nodes[ref.nodeId] : undefined;
    const def =
      node?.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    const part = def && Object.hasOwn(def.parts ?? {}, ref.partId) ? def.parts[ref.partId] : undefined;
    if (part) {
      const inPart: ElementRef = {
        owner,
        instancePath: [ref.nodeId],
        nodeId: part.nodeId,
        partId: ref.partId,
        ...(ref.itemId !== undefined ? { itemPath: [ref.itemId] } : {})
      };
      if (refExists(state, inPart)) return inPart;
    }
  }
  return refExists(state, base) ? base : null;
}

/** The widths a row was found at, in words: “At phone width”, “At phone and tablet widths”, “At every width”. */
export function widthsWords(viewports: readonly ResponsiveViewport[]): string {
  if (viewports.length === RESPONSIVE_VIEWPORTS.length) return 'At every width';
  const names = RESPONSIVE_VIEWPORTS.filter((v) => viewports.includes(v)).map((v) => responsiveName(v).toLowerCase());
  return names.length === 1 ? `At ${names[0]} width` : `At ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} widths`;
}

/** Fix with AI for one finding: asked of its page, at the widths it was found at. */
export function responsiveHandoff(state: ProjectState, pageId: string, row: ResponsiveRow): SeoHandoff | null {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return null;
  const what = RESPONSIVE_KINDS[row.kind].toLowerCase();
  const quote = row.text ? ` (“${row.text.length > 80 ? `${row.text.slice(0, 79).trimEnd()}…` : row.text}”)` : '';
  const at = widthsWords(row.viewports).replace(/^At/, 'at');
  return {
    mode: 'edit',
    scope: 'page',
    pageId,
    text: `On the ${pageName(state, page)} page, ${at}: ${what}${quote}. ${row.message} Fix it so the page works at ${row.viewports.length === 1 ? 'that width' : 'those widths'}`.trim()
  };
}

type Run =
  | { status: 'idle' }
  | { status: 'running'; opening: string; pageId: string; revision: number }
  | { status: 'done'; opening: string; pageId: string; revision: number; result: ResponsiveCheckResult };

export function ResponsiveLayout({ state }: { state: ProjectState }) {
  const headId = useId();
  const pickId = useId();
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  const revision = useStore((s) => s.snapshot?.revision ?? 0);
  const local = useStore((s) => !isRemoteShell(s) && !isRemoteOpening(s.snapshot?.workspaceKey));
  const shownPage = useStore((s) => s.pageId);
  const role = useStore(viewRole);
  const offersAi = useStore(aiHandoffOffered);
  const pages = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id));
  const [picked, setPicked] = useState<string | null>(null);
  const pageId =
    picked && Object.hasOwn(state.pages, picked)
      ? picked
      : shownPage && Object.hasOwn(state.pages, shownPage)
        ? shownPage
        : Object.hasOwn(state.pages, state.site.homePageId)
          ? state.site.homePageId
          : (pages[0] ?? null);
  const [run, setRun] = useState<Run>({ status: 'idle' });
  // The check under way, called off when Project health closes or the project does: its answer is then no one's.
  const live = useRef<{ opening: string; asked: number } | null>(null);
  const asked = useRef(0);
  useEffect(
    () => () => {
      const was = live.current;
      live.current = null;
      if (was) void api.project.cancelResponsiveLayout(was.opening);
    },
    []
  );
  // Another project open in the same dialog: what was measured, or is being, is the last one's.
  useEffect(() => {
    const was = live.current;
    if (was && was.opening !== opening) {
      live.current = null;
      void api.project.cancelResponsiveLayout(was.opening);
    }
    setRun((r) => (r.status !== 'idle' && r.opening !== opening ? { status: 'idle' } : r));
  }, [opening]);

  if (!local || !pageId) return null;
  const check = async () => {
    if (!pageId) return;
    const ask = ++asked.current;
    const at = { opening, pageId, revision };
    live.current = { opening, asked: ask };
    setRun({ status: 'running', ...at });
    let result: ResponsiveCheckResult;
    try {
      result = await api.project.checkResponsiveLayout(opening, pageId);
    } catch (e) {
      result = { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    // A later check, a cancel, the dialog closing or another project: this answer is no one's.
    if (live.current?.asked !== ask) return;
    live.current = null;
    if (!result.ok && result.stopped) return setRun({ status: 'idle' });
    setRun({ status: 'done', ...at, result });
  };
  const cancel = () => {
    const was = live.current;
    live.current = null;
    if (was) void api.project.cancelResponsiveLayout(was.opening);
    setRun({ status: 'idle' });
  };
  const running = run.status === 'running';
  const done = run.status === 'done' ? run : null;
  const measured = done?.result.ok ? done.result : null;
  const rows = measured ? responsiveRows(measured.widths) : [];
  const failed = measured ? measured.widths.filter((w) => w.error) : [];
  const incomplete = !!measured?.widths.some((w) => w.checks && Object.values(w.checks).some((c) => c?.incomplete));
  // Measured before the project's latest change: it says so, and Check again measures it as it is.
  const stale = !!done && done.revision !== revision;
  const doneName = done && Object.hasOwn(state.pages, done.pageId) ? pageName(state, state.pages[done.pageId]) : null;

  /** Show a finding's element at the width it was found at, on the page measured. */
  const show = (row: ResponsiveRow) => {
    if (!done) return;
    setViewport(responsiveWidth(row.viewports[0]));
    const now = getState().snapshot?.state ?? state;
    const el = row.ref ? measuredElement(now, row.ref) : null;
    if (!el) return showPage(done.pageId);
    // A shared header's or footer's element is shown on the page it was measured on.
    if (el.owner.kind === 'shell' && getState().pageId !== done.pageId) selectPage(done.pageId, null);
    showElement(el);
  };

  return (
    <section
      className="health-group responsive-layout quiet"
      aria-labelledby={headId}
      data-group="responsive"
      data-testid="health-responsive"
    >
      <div className="health-group-head">
        <h3 id={headId} tabIndex={-1}>
          Responsive layout {measured && rows.length > 0 && <span className="health-count">{rows.length}</span>}
        </h3>
      </div>
      <p className="health-note">
        <Info aria-hidden="true" />{' '}
        <span>
          Measures a page at phone, tablet and desktop widths for content past the edge of the screen, text cut off, controls too small to
          tap, text too close to its background, and pictures that don’t load. It runs only when you ask.
        </span>
      </p>
      <div className="responsive-actions" role="group" aria-labelledby={headId}>
        <label className="sr-only" htmlFor={pickId}>
          Page to check
        </label>
        <select id={pickId} className="select sm" value={pageId} disabled={running} onChange={(e) => setPicked(e.currentTarget.value)}>
          {pages.map((id) => (
            <option key={id} value={id}>
              {state.pages[id].title || state.pages[id].route}
            </option>
          ))}
        </select>
        {running ? (
          <>
            <button className="btn btn-sm running" aria-disabled="true" onClick={() => {}}>
              <Spinner decorative />
              Checking…
            </button>
            <button className="btn btn-sm btn-ghost" onClick={cancel}>
              Cancel
            </button>
          </>
        ) : (
          <button className="btn btn-sm" onClick={() => void check()}>
            {done ? 'Check again' : 'Check responsive layout'}
          </button>
        )}
      </div>
      <p className="sr-only" role="status">
        {running
          ? 'Checking the page at phone, tablet and desktop widths.'
          : done
            ? rows.length
              ? `${rows.length} layout ${rows.length === 1 ? 'problem' : 'problems'} found.`
              : done.result.ok
                ? 'No layout problems found.'
                : ''
            : ''}
      </p>
      {done && (
        <>
          {stale && (
            <p className="health-note stale">
              <Info aria-hidden="true" /> <span>The project has changed since this check. Check again to measure it as it is now.</span>
            </p>
          )}
          <ul className="health-list">
            {!done.result.ok ? (
              <HealthRow tone="warn" icon={<TriangleAlert />}>
                <strong>Couldn’t check {doneName ?? 'the page'}.</strong> {done.result.message}
              </HealthRow>
            ) : (
              <>
                {rows.map((row) => {
                  const fix = offeredFix(offersAi, role, () => responsiveHandoff(state, done.pageId, row));
                  return (
                    <HealthRow
                      key={row.key}
                      tone="warn"
                      icon={<TriangleAlert />}
                      actions={
                        <>
                          <button className="btn btn-sm" onClick={() => show(row)}>
                            {row.ref ? 'Show on page' : 'Open page'}
                          </button>
                          {fix && (
                            <AiHandoffButton
                              label="Fix with AI"
                              request={() => responsiveHandoff(getState().snapshot?.state ?? state, done.pageId, row)}
                            />
                          )}
                        </>
                      }
                    >
                      <strong>{RESPONSIVE_KINDS[row.kind]}</strong>
                      {row.text && <> “{row.text}”</>}
                      {row.count && row.count > 1 ? ` (${row.count} places)` : ''}
                      <span className="health-hint">
                        {widthsWords(row.viewports)}: {row.message}
                      </span>
                    </HealthRow>
                  );
                })}
                {failed.map((w) => (
                  <HealthRow key={`failed-${w.viewport}`} tone="warn" icon={<TriangleAlert />}>
                    <strong>Couldn’t measure at {responsiveName(w.viewport).toLowerCase()} width.</strong> {w.error}
                  </HealthRow>
                ))}
                {rows.length === 0 && failed.length === 0 && (
                  <HealthRow tone="quiet" icon={<CircleCheck />}>
                    No layout problems found on the {doneName ?? 'page'} page at phone, tablet or desktop width.
                  </HealthRow>
                )}
              </>
            )}
          </ul>
          {incomplete && (
            <p className="health-note">
              <Info aria-hidden="true" /> <span>The page has more to measure than one check covers, so some elements weren’t checked.</span>
            </p>
          )}
        </>
      )}
    </section>
  );
}
