import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { parseRedirectImport } from '@shared/redirect-import';
import type { RedirectTrace, TraceEnd } from '@shared/redirects';
import { redirectImportSteps, type RedirectImportPlan } from '@engine/redirect-import';
import { createRedirectTracer } from '@engine/redirect-trace';
import { isScheduledEntry } from '@shared/collections';
import { Field, Modal } from '../components/ui';
import { scheduledMoment } from '../lib/posts';
import { useScheduleTick } from '../lib/schedule-tick';
import { claimRefusals, commitOps, toast, undoAction } from '../store';

/** How long the paste rests before its lines are checked, so typing a line never checks every line per key. */
const CHECK_AFTER = 200;
/** How long one slice of checking runs before the dialog takes input again. */
const SLICE_MS = 12;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The lines with something to say shown at first, and how many more each Show more adds: a paste of thousands stays quick. */
const SHOWN_LINES = 500;

/**
 * Import redirects (#4551): a migration's redirects pasted at once, one per line, as `old-address destination` with
 * 301 or 302 after them if wanted, or a spreadsheet's or CSV file's rows. Every line is checked as it would be added
 * (engine/redirect-import.ts), against the project as it is now, while the author pastes or types: the lines that can't
 * be added say why, and those that will be left out of the website for now say so. Adding them is one change, which one
 * Undo takes back.
 */
export function RedirectImportDialog({
  state,
  revision,
  onClose,
  onAdded
}: {
  state: ProjectState;
  revision?: number;
  onClose: () => void;
  /** After the lines are added: the old addresses added. */
  onAdded: (froms: string[]) => void;
}) {
  const uid = useId();
  const [text, setText] = useState('');
  // The paste being checked, once it has rested, and the plan for it against the project at `revision`.
  const [settled, setSettled] = useState('');
  const [plan, setPlan] = useState<{ text: string; revision?: number; state: ProjectState; plan: RedirectImportPlan } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  // The revision a save was refused at because the project had moved on: its plan is never sent again.
  const [stale, setStale] = useState<number | undefined>(undefined);
  const [shown, setShown] = useState(SHOWN_LINES);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    []
  );
  useEffect(() => {
    if (text === settled) return;
    const t = setTimeout(() => setSettled(text), CHECK_AFTER);
    return () => clearTimeout(t);
  }, [text, settled]);
  // Checked a slice at a time, so a paste of hundreds of lines never holds the window; a newer paste or project stops it.
  useEffect(() => {
    if (!settled.trim()) return void setPlan(null);
    const steps = redirectImportSteps(state, parseRedirectImport(settled));
    let timer = 0;
    let stopped = false;
    const slice = () => {
      if (stopped) return;
      const until = performance.now() + SLICE_MS;
      for (;;) {
        const next = steps.next();
        if (next.done) return void setPlan({ text: settled, revision, state, plan: next.value });
        if (performance.now() > until) break;
      }
      timer = window.setTimeout(slice, 0);
    };
    slice();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [settled, state, revision]);
  // The plan shown is for what is typed now, against the project as it is now: anything else is still being checked.
  const current = plan && plan.text === text && plan.state === state && plan.revision === revision ? plan.plan : null;
  const sendable = !!current && (stale === undefined || plan?.revision !== stale);
  const checking = !!text.trim() && !current;
  const rows = current?.rows ?? [];
  const left = rows.filter((r) => r.problem !== undefined);
  const noted = rows.filter((r) => r.note !== undefined);
  const adding = current?.ops.length ?? 0;
  const said = [...left, ...noted].sort((a, b) => a.line - b.line);

  const add = async () => {
    if (!current || !sendable || !adding || busy) return;
    setBusy(true);
    setRefused(null);
    const froms = current.ops.map((op) => op.from);
    const sink = (e: { message: string }) => {
      if (alive.current) setRefused(e.message);
      return true;
    };
    const done = await claimRefusals(sink, () =>
      commitOps(current.ops, 'Import redirects', undefined, plan?.revision, { replanStale: true })
    );
    if (!alive.current) return;
    setBusy(false);
    if (done?.ok) {
      toast(`Added ${count(froms.length, 'redirect')}.`, 'info', undoAction(done));
      onAdded(froms);
      return;
    }
    // The project moved on meanwhile: the lines are checked again against it, and added only when asked again.
    if (done && !done.ok) {
      setStale(plan?.revision);
      setRefused(
        'The project changed while the lines were being checked. They are checked again as it is now: look them over, then add them.'
      );
    }
  };

  const summary = !text.trim()
    ? 'Paste the old site’s redirects, one per line.'
    : checking || !sendable
      ? 'Checking the lines…'
      : [
          adding ? `${count(adding, 'redirect')} to add` : 'Nothing to add',
          noted.length ? `${noted.length} left out of the website for now` : '',
          left.length ? `${count(left.length, 'line')} can’t be added` : ''
        ]
          .filter(Boolean)
          .join(', ') + '.';

  return (
    <Modal
      title="Import redirects"
      wide
      onClose={onClose}
      busy={busy}
      describedBy={`${uid}-how`}
      footer={
        <>
          <span className="so-import-status grow" role="status">
            {summary}
          </span>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!sendable || !adding || busy} onClick={() => void add()}>
            {adding ? `Add ${count(adding, 'redirect')}` : 'Add redirects'}
          </button>
        </>
      }
    >
      <div className="so-import">
        <p className="field-hint" id={`${uid}-how`}>
          One redirect per line: the old address, then where it sends visitors, then 301 (permanent, the default) or 302 (temporary).
          Spaces, tabs (cells copied from a spreadsheet) or commas (CSV) separate them. Full addresses of the old site are taken for their
          paths.
        </p>
        <Field label="Redirects" controlId={`${uid}-text`}>
          <textarea
            id={`${uid}-text`}
            className="input so-import-text"
            value={text}
            rows={8}
            spellCheck={false}
            autoFocus
            // What is being added stays as it is until the project answers.
            readOnly={busy}
            placeholder={'/old-services/ /services/\n/promo/ /sale/ 302\nhttps://old.example.com/about-us/,/about/'}
            onChange={(e) => {
              setText(e.target.value);
              setRefused(null);
              setShown(SHOWN_LINES);
            }}
          />
        </Field>
        {refused && (
          <p className="so-redirect-problem is-error" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>{refused}</span>
          </p>
        )}
        {said.length > 0 && (
          <ul className="so-import-lines" aria-label="Lines with something to know">
            {said.slice(0, shown).map((r) => (
              <li key={r.line} className={`so-import-line is-${r.problem !== undefined ? 'error' : 'warning'}`}>
                {r.problem !== undefined ? <CircleAlert aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
                <span className="so-import-where">Line {r.line}</span> <code className="so-import-text-line">{r.text}</code>{' '}
                <span className="so-import-why">
                  <span className="sr-only">{r.problem !== undefined ? 'Can’t be added: ' : 'Will be added, but: '}</span>
                  {r.problem ?? r.note}
                </span>
              </li>
            ))}
            {said.length > shown && (
              <li className="so-import-more">
                {count(said.length - shown, 'more line')} not shown yet.{' '}
                <button type="button" className="link-btn" onClick={() => setShown((n) => n + SHOWN_LINES)}>
                  Show more
                </button>
              </li>
            )}
          </ul>
        )}
        {current && adding > 0 && !said.length && (
          <p className="so-import-ok">
            <CircleCheck aria-hidden="true" />
            Every line can be added.
          </p>
        )}
      </div>
    </Modal>
  );
}

/** Where a way ends, in words, for the last line of a trace. */
function endText(t: RedirectTrace, language?: string): ReactNode {
  const end: TraceEnd = t.end;
  const via = t.hops.length === 1 ? 'one redirect' : `${t.hops.length} redirects, sent straight there in one`;
  const status = t.temporary ? 'temporary (302)' : 'permanent (301)';
  switch (end.kind) {
    case 'page':
    case 'entry':
      // A scheduled entry (#5504) is left out as a draft is, but it is no draft: its time and the first publish after it
      // put it on the website, with nothing more to do.
      if (end.kind === 'entry' && end.draft && isScheduledEntry(end.entry.entry)) {
        const moment = scheduledMoment(end.entry.entry.publishAt, language);
        return t.hops.length ? (
          <>
            Leads to {end.title} (<code>{end.to}</code>), which is scheduled: the website leaves this redirect out until the first publish
            after {moment}, so until then visitors see the not-found page.
          </>
        ) : (
          <>
            {end.title} is scheduled here: until the first publish after {moment}, visitors see the not-found page.
          </>
        );
      }
      if (end.draft)
        return t.hops.length ? (
          <>
            Leads to {end.title} (<code>{end.to}</code>), a draft: the website leaves this redirect out until it is published, so visitors
            see the not-found page.
          </>
        ) : (
          <>{end.title} is a draft here: until it is published, visitors see the not-found page.</>
        );
      return t.hops.length ? (
        <>
          Visitors land on {end.title} at <code>{t.landing}</code>, through {via} ({status}).
        </>
      ) : (
        <>{end.title} is here: visitors see it, with no redirect.</>
      );
    case 'archive':
    case 'feed':
      return t.hops.length ? (
        <>
          Visitors land on {end.title} at <code>{t.landing}</code>, through {via} ({status}).
        </>
      ) : (
        <>
          {end.title} is here (<code>{end.to}</code>): visitors see it, with no redirect.
        </>
      );
    case 'external':
      return (
        <>
          Visitors are sent to another site, <code>{end.to}</code>, through {via} ({status}). Their query and section stay behind.
        </>
      );
    case 'file':
      return <>The file {end.title} is here: visitors get it, with no redirect.</>;
    case 'missing':
      return (
        <>
          Ends at <code>{end.to}</code>, where the site has nothing yet: the website leaves this redirect out, so visitors see the not-found
          page.
        </>
      );
    case 'pending':
      return (
        <>
          Ends at <code>{end.to}</code>, which has nothing to show yet: the website leaves this redirect out until it does.
        </>
      );
    case 'invalid':
      return (
        <>
          Leads to <code>{end.to}</code>, which isn’t an address the site can have: the website leaves this redirect out.
        </>
      );
    case 'loop':
      return (
        <>
          Goes round a loop of old addresses (<code>{[...end.cycle, end.cycle[0]].join(' → ')}</code>) and never arrives: the website leaves
          these redirects out.
        </>
      );
    case 'none':
      return <>Nothing is at this address and no redirect starts here: visitors see the not-found page.</>;
    case 'outside':
      return (
        <>
          That address is outside the website, which is at <code>{end.base}</code>: its host answers it, not the website.
        </>
      );
  }
}

/** Whether a way ends where visitors see something. */
const arrives = (t: RedirectTrace) =>
  t.end.kind === 'page' || t.end.kind === 'entry' ? !t.end.draft : ['archive', 'feed', 'external', 'file'].includes(t.end.kind);

/**
 * Test an address (#4551): any address, or a full address of the old site or this one, followed as the website follows
 * it, redirect by redirect, each with whether it is permanent (301) or temporary (302) and where it sends visitors, then
 * where they land with the query and section they carry, or why they land nowhere.
 */
export function RedirectAddressTest({ state, onClose }: { state: ProjectState; onClose: () => void }) {
  const uid = useId();
  const [address, setAddress] = useState('');
  // As the exported website answers it: the published state is worked out once per project state, when first needed,
  // and again once a scheduled entry's time comes (#5504), so an address tested before it is answered as it is now.
  const clock = useScheduleTick();
  const tracer = useMemo(() => createRedirectTracer(state), [state, clock]);
  const trace = useMemo(() => tracer(address), [tracer, address]);
  return (
    <section className="so-trace" aria-labelledby={`${uid}-title`}>
      <div className="so-trace-head">
        <h3 className="so-redirect-form-title" id={`${uid}-title`}>
          Test an address
        </h3>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <Field label="Address" hint="A path of this site, such as /old-services/?ref=mail, or a full address of the old site.">
        <input
          className="input so-redirect-path-input"
          value={address}
          spellCheck={false}
          autoFocus
          placeholder="/old-services/ or https://old.example.com/about-us/"
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }}
        />
      </Field>
      {/* Always in the page, so the first result is read too, not only those after it: the outcome alone, the redirects
          on the way being there to read in order. */}
      <span className="sr-only" role="status">
        {trace ? endText(trace, state.site.language) : ''}
      </span>
      {trace && (
        <div className="so-trace-result">
          {trace.hops.length > 0 && (
            <ol className="so-trace-hops" aria-label="Redirects on the way">
              {trace.hops.map((h, i) => (
                <li key={i} className="so-trace-hop">
                  <span className="badge">{h.temporary ? '302' : '301'}</span> <code>{h.from}</code>
                  <ArrowRight className="so-redirect-arrow" aria-hidden="true" />
                  <span className="sr-only">sends visitors to</span>
                  <span>
                    {h.title !== undefined ? `${h.title} ` : ''}
                    <code>{h.to}</code>
                  </span>
                </li>
              ))}
            </ol>
          )}
          <p className={`so-trace-end is-${arrives(trace) ? 'ok' : trace.end.kind === 'none' ? 'none' : 'error'}`}>
            {arrives(trace) ? <CircleCheck aria-hidden="true" /> : trace.end.kind === 'none' ? null : <CircleAlert aria-hidden="true" />}
            <span>{endText(trace, state.site.language)}</span>
          </p>
          {(trace.query || trace.hash) && trace.hops.length > 0 && arrives(trace) && trace.end.kind !== 'external' && (
            <p className="field-hint so-trace-note">
              The visitor’s own {trace.query && trace.hash ? 'query and section go' : trace.query ? 'query goes' : 'section goes'} along
              unless a redirect on the way names its own.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
