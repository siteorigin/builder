import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Ban,
  Bookmark,
  CircleMinus,
  Code,
  Globe,
  Info,
  KeyRound,
  LockOpen,
  LogOut,
  Mail,
  Phone,
  RotateCcw,
  ShieldCheck,
  SquarePen,
  TextCursorInput,
  Trash2,
  TriangleAlert,
  Undo2,
  FileCheck,
  Upload
} from 'lucide-react';
import type { FormRoutingPrompt } from '@shared/api';
import { getConfirm, onConfirmChange, type ConfirmDetail, type ConfirmIcon, type ConfirmRequest } from '../store';
import { ignoreHeldKey, Modal, openDialogs, openMenus } from './ui';
import './ConfirmDialog.css';

const ICONS: Record<ConfirmIcon, ReactNode> = {
  delete: <Trash2 />,
  discard: <Trash2 />,
  revert: <RotateCcw />,
  replace: <SquarePen />,
  unlock: <LockOpen />,
  leave: <LogOut />,
  key: <KeyRound />,
  web: <Globe />,
  email: <Mail />,
  phone: <Phone />,
  warning: <TriangleAlert />,
  // A post added to the next site publish (its bar's Add to next publish), and a publish of the site itself.
  publish: <FileCheck />,
  'publish-site': <Upload />,
  code: <Code />
};

const DETAIL_ICONS: Record<ConfirmDetail['kind'], ReactNode> = {
  lose: <CircleMinus />,
  risk: <TriangleAlert />,
  keep: <ShieldCheck />,
  undo: <Undo2 />,
  final: <Ban />,
  note: <Info />
};

const SUBJECT_ICONS: Record<NonNullable<ConfirmRequest['subjectKind']>, ReactNode> = {
  version: <Bookmark />,
  component: <Code />,
  field: <TextCursorInput />,
  web: <Globe />,
  email: <Mail />,
  phone: <Phone />
};

const isAddress = (kind: NonNullable<ConfirmRequest['subjectKind']>) => kind === 'web' || kind === 'email' || kind === 'phone';

/** How much is at stake: an explicit tone, else the old `danger` flag. */
const toneOf = (req: ConfirmRequest) => req.tone ?? (req.danger ? 'danger' : 'neutral');

/** A web address with its site set apart, so the place it opens is the first thing read. */
function Address({ href }: { href: string }) {
  let host = '';
  try {
    host = new URL(href).host;
  } catch {
    return <>{href}</>;
  }
  const at = host ? href.indexOf(host) : -1;
  if (at < 0) return <>{href}</>;
  return (
    <>
      <span className="confirm-subject-quiet">{href.slice(0, at)}</span>
      <strong>{host}</strong>
      <span className="confirm-subject-quiet">{href.slice(at + host.length)}</span>
    </>
  );
}

const NO_SEARCH_ADDRESS = 'No search address in use';

/**
 * A review of where forms send, as words to announce: each form, then each setting, before and after; then head code;
 * then where site search sends; then what loads without asking once the site stops asking for consent; then each
 * embedded widget's scripts.
 */
const routingText = (req: ConfirmRequest): string[] => [
  ...(req.formRouting?.forms ?? []).flatMap((f) => [
    `${f.title}.`,
    ...f.rows.map((r) => (r.before === r.after ? `${r.label}: stays ${r.after}.` : `${r.label}: before ${r.before}, after ${r.after}.`)),
    ...(f.note ? [f.note] : [])
  ]),
  // Head code is read from the dialog itself: announced whole, a long script would come before the warning about it.
  ...(req.formRouting?.headCode ? ['The head code is shown before and after.'] : []),
  ...(req.formRouting?.search
    ? [`Site search address: before ${req.formRouting.search.before ?? NO_SEARCH_ADDRESS}, after ${req.formRouting.search.after}.`]
    : []),
  ...(req.formRouting?.consent ? [`Loads without asking visitors for consent: ${req.formRouting.consent.loads.join('; ')}.`] : []),
  ...(req.formRouting?.widgets?.added ?? []).map((w) => `Embedded widget with scripts from ${w.scripts.join('; ')}.`),
  ...(req.formRouting?.comments?.added ?? []).map(
    (c) => `Comments on ${c.collection} entries from ${c.provider} at ${c.hosts.join(' and ')}.`
  )
];

/** An item of a list shown on its own line, which a sentence would start lowercase: “the head code’s scripts”. */
const listItem = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const NO_HEAD_CODE = 'No head code';
/** Characters that reorder the text around them (bidirectional controls): shown by name, so markup reads as it runs. */
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const markup = (text: string) => text.replace(BIDI, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`);

/**
 * Each form an AI change reaches (#1130), with the settings that decide where it sends, before and after. An address
 * is shown whole, never cut short, so what the user allows is what they read.
 */
function FormRoutingList({ prompt }: { prompt: FormRoutingPrompt }) {
  const head = prompt.headCode;
  const search = prompt.search;
  const consent = prompt.consent;
  const widgets = prompt.widgets?.added ?? [];
  const comments = prompt.comments?.added ?? [];
  return (
    <div className="confirm-routing">
      {/* Head code is shown whole, as text, on each side (#2048): what the author allows is what they read. */}
      {head && (
        <section className="confirm-routing-form confirm-head-code" aria-label="Head code">
          <h3 className="confirm-routing-title">Head code on every page of the published website</h3>
          <div className="confirm-head-side" data-side="before">
            <span className="confirm-routing-side">Before</span>
            {head.before ? (
              <pre className="confirm-head-markup">{markup(head.before)}</pre>
            ) : (
              <p className="confirm-head-empty">{NO_HEAD_CODE}</p>
            )}
          </div>
          <div className="confirm-head-side" data-side="after">
            <span className="confirm-routing-side">After</span>
            <pre className="confirm-head-markup">{markup(head.after)}</pre>
          </div>
        </section>
      )}
      {/* The address site search sends visitors' searches to, whole on each side (#2269). */}
      {search && (
        <section className="confirm-routing-form confirm-search" aria-label="Site search">
          <h3 className="confirm-routing-title">Site search on the published website</h3>
          <dl className="confirm-routing-rows">
            <div className="confirm-routing-row">
              <dt>Sends visitors’ searches to</dt>
              <dd data-side="before">
                <span className="confirm-routing-side">Before</span>
                <span className="confirm-routing-value">{search.before ?? NO_SEARCH_ADDRESS}</span>
              </dd>
              <dd data-side="after">
                <span className="confirm-routing-side">After</span>
                <span className="confirm-routing-value">{search.after}</span>
              </dd>
            </div>
          </dl>
        </section>
      )}
      {/* Everything that waited for a visitor's consent and loads without asking once the site stops asking (#3615). */}
      {consent && (
        <section className="confirm-routing-form confirm-consent" aria-label="Visitor consent">
          <h3 className="confirm-routing-title">Loads without asking visitors for consent</h3>
          <ul className="confirm-consent-loads">
            {consent.loads.map((l, i) => (
              <li key={i}>{listItem(l)}</li>
            ))}
          </ul>
          <p className="confirm-routing-note">The published website stops asking visitors before these load.</p>
        </section>
      )}
      {/* Each embedded widget the change adds, with every address its scripts load from, whole (#5511). */}
      {widgets.map((w, i) => (
        <section
          key={`widget-${i}`}
          className="confirm-routing-form confirm-widget"
          aria-label={`Embedded widget from ${w.hosts.join(', ')}`}
        >
          <h3 className="confirm-routing-title">Embedded widget from {w.hosts.join(', ')}</h3>
          <ul className="confirm-consent-loads confirm-widget-scripts">
            {w.scripts.map((src, j) => (
              <li key={j} className="confirm-routing-value">
                {markup(src)}
              </li>
            ))}
          </ul>
          <p className="confirm-routing-note">These scripts run in every visitor’s browser on the published website.</p>
        </section>
      ))}
      {/* Each collection whose comments come to load from an address of the author's own, every address whole (#5768). */}
      {comments.map((c, i) => (
        <section key={`comments-${i}`} className="confirm-routing-form confirm-comments" aria-label={`Comments on ${c.collection} entries`}>
          <h3 className="confirm-routing-title">
            Comments on {c.collection} entries, from {c.provider}
          </h3>
          <ul className="confirm-consent-loads confirm-comment-hosts">
            {c.hosts.map((h, j) => (
              <li key={j} className="confirm-routing-value">
                {markup(h)}
              </li>
            ))}
          </ul>
          <p className="confirm-routing-note">
            Code from {c.hosts.length > 1 ? 'these addresses' : 'this address'} can run in the browser of any visitor who opens an entry.
          </p>
        </section>
      ))}
      {prompt.forms.map((f, i) => (
        <section key={i} className="confirm-routing-form" aria-label={f.title}>
          <h3 className="confirm-routing-title">{f.title}</h3>
          {f.rows.length > 0 && (
            <dl className="confirm-routing-rows">
              {f.rows.map((r, j) => (
                <div key={j} className="confirm-routing-row">
                  <dt>{r.label}</dt>
                  {r.before === r.after ? (
                    <dd data-side="same">
                      <span className="confirm-routing-side">Stays</span>
                      <span className="confirm-routing-value">{r.after}</span>
                    </dd>
                  ) : (
                    <>
                      <dd data-side="before">
                        <span className="confirm-routing-side">Before</span>
                        <span className="confirm-routing-value">{r.before}</span>
                      </dd>
                      <dd data-side="after">
                        <span className="confirm-routing-side">After</span>
                        <span className="confirm-routing-value">{r.after}</span>
                      </dd>
                    </>
                  )}
                </div>
              ))}
            </dl>
          )}
          {f.note && <p className="confirm-routing-note">{f.note}</p>}
        </section>
      ))}
    </div>
  );
}

/**
 * The one question in front of the app (confirmDialog in store.ts), in the shared Modal. It answers four things
 * in order: what happens (the title and the lead), the item it happens to (set apart), what is lost and what stays
 * safe, and whether it can be taken back. The icon and the confirm button carry the stakes: a red fill for
 * permanent or saved loss, an outlined red action for unsaved or recoverable loss, the accent for the rest.
 */
function ConfirmDialog({ req }: { req: ConfirmRequest }) {
  const tone = toneOf(req);
  const safe = useRef<HTMLButtonElement>(null);
  // Every question starts on its safe choice, including one that replaces another in the same dialog (where focus
  // could still be on the confirm button of the question before). Asked from a menu item, the question opens while
  // the menu is still closing; the menu then hands focus to its trigger in the (now inert) app and it falls to the
  // page, so the safe choice takes it back until it holds.
  const first = useRef(req.id);
  const [announce, setAnnounce] = useState('');
  // The box that keeps the answer (#4623), unticked for each question, one replacing another included.
  const [remember, setRemember] = useState<{ id: number; on: boolean } | null>(null);
  const remembered = remember?.id === req.id ? remember.on : req.rememberTicked === true;
  useLayoutEffect(() => {
    safe.current?.focus();
    // A question replacing another keeps the same dialog and often the same focused button, so nothing would be
    // announced: say the new question once.
    // Everything the visible question says, cleared first so an identical question is still announced afresh.
    let said = 0;
    if (req.id !== first.current) {
      setAnnounce('');
      said = requestAnimationFrame(() =>
        setAnnounce(
          [
            req.title,
            req.body,
            req.subject,
            req.subjectNote,
            ...routingText(req),
            ...(req.compare ?? []).map((c) => `${c.label}: ${c.items.join(', ')}.`),
            ...(req.details ?? []).map((d) => d.text)
          ]
            .filter(Boolean)
            .join(' ')
        )
      );
    }
    const outside = () => !!safe.current && !safe.current.closest('.modal')?.contains(document.activeElement);
    // Held while any menu is still closing, and for a few frames after the last one has gone.
    let settled = 0;
    let raf = 0;
    const hold = () => {
      if (!safe.current) return;
      if (outside()) safe.current.focus();
      settled = openMenus.count ? 0 : settled + 1;
      if (settled < 6) raf = requestAnimationFrame(hold);
    };
    raf = requestAnimationFrame(hold);
    // A key pressed while focus is still outside goes to the safe choice first, so Enter or Space can never act
    // on anything else and Tab starts from it. Escape keeps its meaning (stay) through the dialog's own handler, and
    // a notice's dismiss button keeps its keys: it acts on nothing but the notice.
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' ||
        (e.target as Element | null)?.closest?.('.toast-dismiss') ||
        !outside() ||
        openDialogs[openDialogs.length - 1] !== safe.current?.closest('.modal')
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      safe.current?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(said);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [req.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const confirmClass = tone === 'danger' ? 'btn btn-danger-fill' : tone === 'caution' ? 'btn btn-danger' : 'btn btn-primary';
  return (
    <Modal
      title={req.title}
      wide={!!req.formRouting}
      opener={req.opener}
      icon={
        <span
          className="confirm-icon"
          data-tone={tone}
          data-icon={req.icon ?? (tone === 'neutral' ? 'note' : 'warning')}
          aria-hidden="true"
        >
          {req.icon ? ICONS[req.icon] : tone === 'neutral' ? <Info /> : <TriangleAlert />}
        </span>
      }
      onClose={() => req.resolve(null)}
      closeLabel={req.closeLabel}
      describedBy="confirm-body"
      footer={
        <>
          {req.stayLabel && (
            <button ref={safe} className="btn" data-autofocus onClick={() => req.resolve(null)} style={{ marginRight: 'auto' }}>
              {req.stayLabel}
            </button>
          )}
          {/* With a stay choice beside it, cancel is the choice that throws the work away, so it reads as one. */}
          <button
            ref={req.stayLabel || req.confirmFirst ? undefined : safe}
            className={req.stayLabel ? 'btn btn-danger' : 'btn'}
            data-autofocus={req.stayLabel || req.confirmFirst ? undefined : true}
            // Beside a stay choice it throws the work away, so a held Enter never presses it either.
            {...(req.stayLabel ? ignoreHeldKey : {})}
            onClick={() => req.resolve(false)}
          >
            {req.cancelLabel ?? 'Cancel'}
          </button>
          <button
            ref={req.confirmFirst && !req.stayLabel ? safe : undefined}
            className={confirmClass}
            data-external-link={req.confirmExternal || undefined}
            data-autofocus={req.confirmFirst && !req.stayLabel ? true : undefined}
            // An Enter still held from the question before never answers this one: only a fresh press does.
            {...ignoreHeldKey}
            onClick={() => req.resolve(true, remembered)}
          >
            {req.confirmLabel}
          </button>
        </>
      }
    >
      <div id="confirm-body" className="confirm" data-tone={tone}>
        <p className="confirm-lead">{req.body}</p>
        {req.subject && (
          <div className="confirm-subject" data-kind={req.subjectKind}>
            {/* An address already has its kind in the title's badge; it takes the whole width instead. */}
            {req.subjectKind && !isAddress(req.subjectKind) && SUBJECT_ICONS[req.subjectKind]}
            <span className="confirm-subject-text">
              <span className={req.subjectKind && isAddress(req.subjectKind) ? 'confirm-subject-address' : 'confirm-subject-name'}>
                {req.subjectKind === 'web' ? <Address href={req.subject} /> : req.subject}
              </span>
              {req.subjectNote && <span className="confirm-subject-note">{req.subjectNote}</span>}
            </span>
          </div>
        )}
        {req.formRouting && <FormRoutingList prompt={req.formRouting} />}
        {req.compare && req.compare.length > 0 && (
          <div className="confirm-compare">
            {req.compare.map((c, i) => (
              <div key={c.label}>
                <div className="confirm-compare-label" id={`confirm-compare-${req.id}-${i}`}>
                  {c.label}
                </div>
                <ol aria-labelledby={`confirm-compare-${req.id}-${i}`}>
                  {c.items.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
        )}
        {req.details && req.details.length > 0 && (
          <ul className="confirm-details">
            {req.details.map((d, i) => (
              <li key={i} data-kind={d.kind}>
                {DETAIL_ICONS[d.kind]}
                <span>{d.text}</span>
              </li>
            ))}
          </ul>
        )}
        {req.remember && (
          <label className="confirm-remember">
            <input type="checkbox" checked={remembered} onChange={(e) => setRemember({ id: req.id, on: e.target.checked })} />
            <span>{req.remember}</span>
          </label>
        )}
      </div>
      <span className="sr-only" role="status" aria-live="assertive">
        {announce}
      </span>
    </Modal>
  );
}

/** Hosts confirmDialog(): one question at a time. A question that replaces another keeps the same dialog, so focus
 *  still returns to whatever opened the first one; the new question takes its own safe focus (above). */
export function ConfirmHost() {
  const [req, setReq] = useState(getConfirm());
  useEffect(() => {
    const off = onConfirmChange(() => setReq(getConfirm()));
    return () => void off();
  }, []);
  if (!req) return null;
  return <ConfirmDialog req={req} />;
}
