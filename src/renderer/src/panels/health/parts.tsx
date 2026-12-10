import { useEffect, useId, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import type { EditorDestination } from '@shared/api';
import { getState, setState } from '../../store';
import type { ElementRef, ProjectState } from '@shared/types';
import type { GuestRole } from '@shared/live/limits';
import { focusInspector } from '../../lib/inspector-focus';
import { guestReaches, guestReachesOwner } from '../../lib/remote-session';
import { goToShellPart, pageOutOfSight, selectPage } from '../../lib/actions';
import { openEditorDestination } from '../../lib/open-destination';
import { guestCanSend, type SeoHandoff } from '@shared/seoHandoff';
import { Disclosure as Fold, claimDialogFocus } from '../../components/ui';
import type { RuledFinding } from '@shared/health-rules';
import { HealthRuleMenu } from './HealthRules';

export const capitalise = (s: string) => s.replace(/^\p{Ll}/u, (ch) => ch.toUpperCase());

export function reachable<D extends EditorDestination>(dest: D | null | undefined, role: GuestRole | null, state: ProjectState): D | null {
  return dest && (!role || guestReaches(dest, role, state)) ? dest : null;
}

/** The element to show on the page, unless a guest cannot be taken there (a part only a post's page shows). */
export function reachableTarget(target: ElementRef | null, role: GuestRole | null, state: ProjectState): ElementRef | null {
  return target && (!role || guestReachesOwner(state, target.owner)) ? target : null;
}

export function showPage(pageId: string) {
  selectPage(pageId, null);
  // With the Inspector, which holds the page's own settings.
  setState({ modal: null, mode: 'edit', rightTab: 'inspect', dockOpen: true });
}

export function showElement(ref: ElementRef) {
  const s = getState();
  if (ref.owner.kind === 'page') {
    if (pageOutOfSight(s, ref.owner.id)) selectPage(ref.owner.id);
  } else if (ref.owner.kind !== 'shell' || !goToShellPart(ref.owner.id, ref.instancePath[0] ?? ref.nodeId)) {
    // A collection's layout or a component's design, or a shared part shown only on a post's page or a collection's
    // index: opened there, as the export's notes open it.
    openEditorDestination({ kind: 'element', owner: ref.owner, nodeId: ref.nodeId });
    return;
  }
  // Focus goes on to the element's Inspector, not back to the status bar the dialog was opened from.
  const fromDialog = claimDialogFocus();
  setState({ modal: null, mode: 'edit', selection: ref, rightTab: 'inspect', dockOpen: true });
  if (fromDialog) focusInspector(1000, () => getState().selection === ref);
}

type Tone = 'danger' | 'warn' | 'quiet';

export function HealthGroup({
  title,
  count,
  tone,
  anchor,
  note,
  focusOnOpen,
  after,
  children
}: {
  title: string;
  count?: number;
  tone?: Tone;
  anchor?: string;
  note?: ReactNode;
  /** Its heading takes focus when the dialog opens at it. */ focusOnOpen?: boolean;
  /** After the list, not in it (a live region, say). */ after?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={`health-group${tone ? ` ${tone}` : ''}`} aria-labelledby={id} data-group={anchor}>
      <h3 id={id} tabIndex={-1} data-autofocus={focusOnOpen || undefined}>
        {title} {count !== undefined && <span className="health-count">{count}</span>}
      </h3>
      {note && <p className="health-note">{note}</p>}
      <ul className="health-list">{children}</ul>
      {after}
    </section>
  );
}

/** One item: what happened, its actions (named by that text, since rows repeat them), and anything below across the text's width. */
export function HealthRow({
  tone,
  icon,
  actions,
  details,
  children,
  sample,
  item,
  rule
}: {
  tone: Tone;
  icon: ReactNode;
  actions?: ReactNode;
  details?: ReactNode;
  children: ReactNode;
  /** A sample item's key (keptSampleKey), to find its row again. */ sample?: string;
  /** What the row is about (`conflict:{path}`, `contact:{kind}`), for finding it again after the list changes. */ item?: string;
  /** The finding whose check the row's menu turns off or shows at another severity (#4553), when it can be. */ rule?: RuledFinding;
}) {
  const textId = useId();
  const menu = rule ? <HealthRuleMenu finding={rule} /> : null;
  return (
    <li className={`health-row ${tone}`} data-sample={sample} data-item={item}>
      <span className="health-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="health-text" id={textId}>
        {children}
      </div>
      {(actions || menu) && (
        <div className="health-actions" role="group" aria-labelledby={textId}>
          {actions}
          {menu}
        </div>
      )}
      {details && <div className="health-below">{details}</div>}
    </li>
  );
}

/**
 * A disclosure in a row: a chevron that turns, then whatever it holds. `summaryLabel` names a repeated one by its row.
 * What it holds is drawn once it is first opened (#5315): a closed one costs a large list nothing.
 */
export function Disclosure({ label, summaryLabel, children }: { label: ReactNode; summaryLabel?: string; children: ReactNode }) {
  return (
    <LazyFold className="health-details" summary={label} summaryLabel={summaryLabel}>
      <div className="health-details-body">{children}</div>
    </LazyFold>
  );
}

/** A fold whose contents are drawn once it is first opened, and kept from then on (#5315). */
export function LazyFold({ children, ...fold }: { summary: ReactNode; summaryLabel?: string; className?: string; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <Fold {...fold} onToggle={(e) => e.currentTarget.open && setOpened(true)}>
      {opened && children}
    </Fold>
  );
}

/** Rows a long list of findings shows at first, and adds with each Show more (#5315). */
export const ROWS_AT_ONCE = 20;

/**
 * How many rows each of a section's long lists shows (#5315), by the list's key, and Show more for one of them, which
 * hands focus to the first row it added (found by `first` once it is drawn), since the button may go with the last.
 */
export function useRowBatches() {
  const [shown, setShown] = useState<Record<string, number>>({});
  const [focus, setFocus] = useState<{ find: () => HTMLElement | null | undefined } | null>(null);
  useEffect(() => {
    if (!focus) return;
    setFocus(null);
    const row = focus.find();
    if (!row) return;
    // A row is made focusable for this; a button already is, and keeps its place in the Tab order.
    if (!row.matches('button, a[href], input, select, textarea, [tabindex]')) row.tabIndex = -1;
    row.focus();
  }, [focus]);
  return {
    limit: (key: string) => shown[key] ?? ROWS_AT_ONCE,
    more: (key: string, first: () => HTMLElement | null | undefined) => {
      setShown((was) => ({ ...was, [key]: (was[key] ?? ROWS_AT_ONCE) + ROWS_AT_ONCE }));
      setFocus({ find: first });
    }
  };
}

/** A long list's way to its next rows: a button naming what it shows more of, and how many of them show. */
export function ShowMore({ label, shown, total, onMore }: { label: string; shown: number; total: number; onMore: () => void }) {
  return (
    <li className="health-more">
      <button type="button" className="btn btn-sm" onClick={onMore}>
        {label}
      </button>
      <span className="health-more-count">
        {shown} of {total} shown
      </span>
    </li>
  );
}

/** Copy some text, saying so where it was asked for (and to screen readers), or that it couldn't. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('copied');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <div className="health-copy">
      <button className="btn btn-sm" onClick={() => void copy()}>
        {copied === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied === 'copied' ? 'Copied' : label}
      </button>
      <span className="health-copy-state" role="status">
        {copied === 'failed' ? (
          'Couldn’t copy. Select the text instead.'
        ) : copied === 'copied' ? (
          <span className="sr-only">Copied.</span>
        ) : (
          ''
        )}
      </span>
    </div>
  );
}

/** Technical output, closed until asked for: it helps whoever is fixing the problem, and few others. */
export function ErrorDetails({ text }: { text: string }) {
  return (
    <Disclosure label="Error details">
      <pre>
        {text.split('\n').map((line, i) => (
          <span key={i} className="health-log-line">
            {line || ' '}
          </span>
        ))}
      </pre>
      <CopyButton text={text} label="Copy details" />
    </Disclosure>
  );
}

/** The Fix with AI a row offers: none where AI is not offered, nor one a live session's guest cannot send (#1854). */
export const offeredFix = (offersAi: boolean, role: GuestRole | null, h: () => SeoHandoff | null): SeoHandoff | null => {
  const fix = offersAi ? h() : null;
  return fix && (!role || guestCanSend(fix)) ? fix : null;
};
