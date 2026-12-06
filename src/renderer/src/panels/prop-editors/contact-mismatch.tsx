import { useRef, useEffect } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { LinkValue } from '@shared/types';
import { useStore } from '../../store';
import { contactMismatch } from '@shared/contact-links';
import { MOVE_PENDING_MS } from './shared';

/**
 * Visible contact text and a link that open different addresses or numbers: both are shown, with one explicit
 * repair that points the link at what visitors see. Nothing shows for a deliberate label ("Call reception").
 */
export function ContactMismatch({
  text,
  link,
  onRepair,
  field,
  id
}: {
  text: unknown;
  link: unknown;
  onRepair: (link: LinkValue, label: string, revision: number | undefined) => void;
  field?: string;
  id?: string;
}) {
  // The repair is planned on the project this render shows, and applies only to it.
  const revision = useStore((s) => s.snapshot?.revision);
  const note = useRef<HTMLDivElement>(null);
  // A repair asked for here: when it lands the note goes, and focus that went with its button moves to the link it
  // fixed (`field`), never away from somewhere the author has gone since.
  const repaired = useRef<{ host: HTMLElement | null; at: number } | null>(null);
  const m = contactMismatch(text, link);
  const showing = !!m;
  useEffect(() => {
    const r = repaired.current;
    if (showing || !r) return;
    repaired.current = null;
    const at = document.activeElement;
    if (field && Date.now() - r.at < MOVE_PENDING_MS && (!at || at === document.body))
      r.host?.querySelector<HTMLElement>(`[data-field="${CSS.escape(field)}"] select`)?.focus();
  }, [showing, field]);
  if (!m) return null;
  const action = m.kind === 'email' ? 'Use displayed email as destination' : 'Use displayed number as destination';
  // What the link opens, as people write it: the address or number, without its mailto: or tel:.
  const opens = m.opens.replace(/^(mailto|tel):/i, '');
  const verb = /^mailto:/i.test(m.opens) ? 'Link emails' : /^tel:/i.test(m.opens) ? 'Link calls' : 'Link opens';
  const repair = () => {
    repaired.current = { host: note.current?.parentElement ?? null, at: Date.now() };
    onRepair(m.repair, action, revision);
  };
  return (
    <div className="scope-note site contact-mismatch" role="note" ref={note} id={id}>
      <div className="contact-mismatch-head">
        <TriangleAlert aria-hidden="true" />
        <p className="insp-note">The link doesn’t open what visitors see.</p>
      </div>
      <div className="grow">
        <dl className="contact-mismatch-pair">
          <dt>Visitors see</dt>
          <dd>{m.shown}</dd>
          <dt>{verb}</dt>
          <dd>{opens}</dd>
        </dl>
        <button className="btn btn-sm" onClick={repair}>
          {action}
        </button>
      </div>
    </div>
  );
}
