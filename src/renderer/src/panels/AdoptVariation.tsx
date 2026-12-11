/**
 * Choose changes from a design variation (#5177): what applying a branch's design would change on the canvas, listed
 * by its styles (a kind of style ticked whole, or one style at a time) and its pages (a page whole, or one section of
 * it at a time), each with its value before and after. Applying the ticked changes is one step of the open
 * conversation's History, with whatever they need; the branch they came from stays as it is.
 *
 * The list is the review main made (api.project.reviewVariation), compared again as the canvas changes while it is
 * open, keeping what is still ticked. A review that moved on before Apply is compared again and says so.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import type { TokenChange } from '@shared/design-diff';
import { otherThemeRefusal, type AdoptVariationResult, type VariationReview, type VariationSide } from '@shared/variation-adopt';
import { api, toast, undoAction, useStore } from '../store';
import { Modal, Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import {
  NO_PICKS,
  PALETTE_LABELS,
  adoptRows,
  appliedMessage,
  bringsMessage,
  comparisonNote,
  groupCount,
  groupState,
  groupTickable,
  keptPicks,
  pickOf,
  pickedCount,
  sectionHint,
  sectionKey,
  removedNote,
  sideHint,
  toggleGroup,
  togglePage,
  toggleSection,
  toggleStyle,
  wholeOnlyMessage,
  type Picks
} from '../lib/variation-adopt';

/** Why nothing can be applied now, when it can't: what the editor holds the project for. */
export function adoptHeld(s: { snapshot: { aiBusy: boolean; readOnly?: unknown; state: { manifest: { editingMode?: string } } } | null }) {
  const snap = s.snapshot;
  if (!snap) return 'That project is no longer open.';
  if (snap.readOnly) return 'This project is open read-only, so its design can’t be changed here.';
  if (snap.aiBusy) return 'Wait for the AI to finish, then try again.';
  if (snap.state.manifest.editingMode === 'content') return 'Content mode is on, so the site’s design can’t be changed.';
  return null;
}

export function AdoptVariation({
  conversationId,
  title,
  into,
  intoTitle,
  canvas,
  opening,
  opener,
  onClose
}: {
  conversationId: string;
  /** The branch's conversation, as the stage names it. */
  title: string;
  /** The conversation open in the chat as the list opened, whose branch the changes are applied to. */
  into: string;
  /** That branch's name (#5407), which says where the changes go. */
  intoTitle: string;
  /** The conversation open in the chat now: once it is another, the list closes rather than apply anywhere else. */
  canvas: string | null;
  opening: string;
  opener?: HTMLElement | null;
  onClose: () => void;
}) {
  const uid = useId();
  const revision = useStore((s) => s.snapshot?.revision);
  const held = useStore(adoptHeld);
  const [review, setReview] = useState<VariationReview | null>(null);
  const [picks, setPicks] = useState<Picks>(NO_PICKS);
  // The kinds of style whose individual changes are shown: each starts collapsed, so whole kinds can be picked at a glance.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  // The comparison the list shows answers this one: while a newer one is being made, Apply waits for it.
  const wanted = JSON.stringify([conversationId, into, revision ?? null, asked]);
  const [reviewedFor, setReviewedFor] = useState<string | null>(null);
  // What applying the ticked changes would bring, or why it can't, as main answers for exactly these ticks (null when
  // it couldn't say: applying checks again).
  const [checked, setChecked] = useState<{ for: string; result: AdoptVariationResult | null } | null>(null);
  // Asked again for the same ticks, when the author has put right outside the app what a refusal named.
  const [recheck, setRecheck] = useState(0);

  // The rows of the review the list showed last, so a tick on a change made here since is let go (#5437).
  const shownRows = useRef<ReturnType<typeof adoptRows> | undefined>(undefined);
  // Compared as it opens, and again as the canvas changes or a review turns out to have moved on.
  useEffect(() => {
    let live = true;
    void api.project.reviewVariation(conversationId, into, opening).then(
      (r) => {
        if (!live) return;
        setReview(r);
        setReviewedFor(wanted);
        if (r.ok) {
          const next = adoptRows(r.diff, r.sides);
          const was = shownRows.current;
          shownRows.current = next;
          setPicks((picked) => keptPicks(picked, next, !!r.otherTheme, was));
        }
      },
      (e: Error) => {
        if (!live) return;
        setReview({ ok: false, message: e.message || 'The designs could not be compared.' });
        setReviewedFor(wanted);
      }
    );
    return () => {
      live = false;
    };
  }, [conversationId, into, opening, wanted]);

  const rows = useMemo(() => (review?.ok ? adoptRows(review.diff, review.sides) : null), [review]);
  const count = pickedCount(picks);
  const stylesHeld = review?.ok && review.otherTheme ? otherThemeRefusal(title) : null;
  const current = reviewedFor === wanted;
  const pickKey = review?.ok && count ? JSON.stringify([review.stamp, pickOf(picks)]) : null;

  // Checked a moment after the ticks settle, so the list says what they bring before they are applied.
  useEffect(() => {
    // An answer counts only for the request made now: ticks changed and changed back are asked about again.
    setChecked(null);
    if (!pickKey || !review?.ok || !current || held) return;
    let live = true;
    const timer = setTimeout(() => {
      void api.project.checkVariation(review.stamp, pickOf(picks), title, opening).then(
        (result) => {
          if (!live) return;
          if (result.stale) setAsked((n) => n + 1);
          else {
            setChecked({ for: pickKey, result });
            // Asked afresh and answered: what applying said before is behind it.
            if (result.ok) setProblem(null);
          }
        },
        () => live && setChecked({ for: pickKey, result: null })
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // pickKey stands for the stamp and the ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickKey, current, held, title, opening, recheck]);
  // Apply waits for the answer for exactly these ticks, so what they bring is said before they are applied.
  const answered = !!checked && checked.for === pickKey;
  const check = answered ? checked.result : null;
  const refused = check && !check.ok ? (check.message ?? null) : null;
  // What applying said is about the ticks it was asked with: changed, they are checked afresh.
  const ticked = JSON.stringify(pickOf(picks));
  useEffect(() => setProblem(null), [ticked]);

  const apply = async () => {
    if (!review?.ok || !count || held || busy || !current || !answered || refused) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.project.adoptVariation(review.stamp, pickOf(picks), title, opening);
      if (r.ok) {
        if (r.unchanged) toast(`“${intoTitle}” already has those changes.`);
        else
          toast(
            appliedMessage(title, false, r.carried),
            'info',
            undoAction({ entryId: r.entryId, revision: r.revision ?? 0, workspaceKey: opening })
          );
        onClose();
        return;
      }
      setProblem(r.message ?? 'Those changes could not be applied.');
      if (r.stale) setAsked((n) => n + 1);
    } catch (e) {
      setProblem((e as Error).message || 'Those changes could not be applied.');
    } finally {
      setBusy(false);
    }
  };

  // The chat opened another conversation: closed, saying nothing was applied, unless Apply is under way, whose answer says
  // what happened (main refuses one the chat has moved on from).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const elsewhere = canvas !== into;
  useEffect(() => {
    if (!elsewhere || busy) return;
    toast('Another conversation is open in the chat now, so nothing was applied.', 'error');
    closeRef.current();
  }, [elsewhere, busy]);

  const nothing = !!rows && !rows.styles.length && !rows.pages.length;
  // What only the whole design changes (#5407): said beside what can be picked, or in place of it. A theme the styles'
  // own note already names isn't named twice.
  const wholeOnly =
    review?.ok && rows
      ? wholeOnlyMessage(
          title,
          intoTitle,
          review.wholeOnly.filter((c) => !(stylesHeld && rows.styles.length && c.kind === 'theme')),
          nothing
        )
      : null;
  const compared = review?.ok && rows ? comparisonNote(title, intoTitle, rows, review.sides) : null;
  const brings = check?.ok ? (check.unchanged ? `“${intoTitle}” already has those changes.` : bringsMessage(check.carried)) : null;
  const footer = (
    <>
      {held && review?.ok && !nothing && <span className="adopt-held">{held}</span>}
      <button type="button" className="btn" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button
        type="button"
        className="btn btn-primary"
        disabled={!review?.ok || !count || !!held || busy || !current || !answered || !!refused}
        onClick={() => void apply()}
        data-adopt-apply
      >
        {busy ? 'Applying…' : count ? `Apply ${count} ${count === 1 ? 'change' : 'changes'}` : 'Apply changes'}
      </button>
    </>
  );
  return (
    <Modal
      title={`Choose changes from “${title}”`}
      subtitle={`Tick what to apply to “${intoTitle}”, the branch open in the chat. “${title}” stays as it is.`}
      onClose={onClose}
      busy={busy}
      opener={opener}
      footer={footer}
    >
      <div className="adopt" data-testid="adopt-variation">
        {!review ? (
          <p className="adopt-state" role="status">
            <Spinner decorative /> Comparing the designs…
          </p>
        ) : !review.ok ? (
          <p className="adopt-state" role="alert">
            <CircleAlert aria-hidden="true" /> {review.message}
          </p>
        ) : nothing ? (
          <p className="adopt-state" role="status" data-adopt-whole-only={wholeOnly ? '' : undefined}>
            {wholeOnly ?? `Nothing to apply: “${intoTitle}” already has the design of “${title}”.`}
          </p>
        ) : (
          rows && (
            // Held still while the ticked changes are applied, so what is ticked is what goes.
            <fieldset className="adopt-fields" disabled={busy}>
              {compared && (
                <p className="adopt-note" data-adopt-compared={review?.ok && review.sides ? 'base' : 'direct'}>
                  {compared}
                </p>
              )}
              {wholeOnly && (
                <p className="adopt-note adopt-whole-only" data-adopt-whole-only>
                  {wholeOnly}
                </p>
              )}
              {rows.styles.length > 0 && (
                <section className="adopt-section" aria-labelledby={`${uid}-styles`}>
                  <h3 id={`${uid}-styles`}>Styles</h3>
                  {stylesHeld && <p className="adopt-note">{stylesHeld}</p>}
                  {rows.styles.map((group) => {
                    const state = groupState(group, picks);
                    const { on, total } = groupCount(group, picks);
                    const open = expanded.has(group.domain);
                    const listId = `${uid}-${group.domain}`;
                    return (
                      <fieldset key={group.domain} className="adopt-group" disabled={!!stylesHeld} data-adopt-group={group.domain}>
                        <legend>
                          <label className="adopt-row adopt-row-head">
                            <MixedCheckbox
                              checked={state === 'all'}
                              mixed={state === 'some'}
                              // A legend's own controls are left out of its fieldset's disabling, so it says so itself.
                              // Ticked whole it takes only the variation's own changes (#5437): with none, nothing.
                              disabled={!!stylesHeld || busy || !groupTickable(group)}
                              onChange={() => setPicks((p) => toggleGroup(group, p))}
                            />
                            <span className="adopt-name">All {group.label.toLowerCase()}</span>
                          </label>
                          <span className="adopt-count">
                            {on} of {total} {total === 1 ? 'change' : 'changes'} ticked
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm adopt-toggle"
                            aria-expanded={open}
                            aria-controls={listId}
                            aria-label={`${open ? 'Hide' : 'Show'} ${group.label.toLowerCase()} changes`}
                            onClick={() =>
                              setExpanded((was) => {
                                const next = new Set(was);
                                if (!next.delete(group.domain)) next.add(group.domain);
                                return next;
                              })
                            }
                          >
                            {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                            {open ? 'Hide' : 'Show'}
                          </button>
                        </legend>
                        {/* Kept mounted when collapsed, so what is ticked stays ticked. */}
                        <ul id={listId} hidden={!open}>
                          {group.styles.map((s, at) => (
                            <li key={s.id}>
                              <label className="adopt-row" data-adopt-style={s.id} data-adopt-side={s.side}>
                                <input
                                  type="checkbox"
                                  checked={picks.tokens.has(s.id)}
                                  aria-describedby={sideHint(s.side, intoTitle) ? `${listId}-${at}-side` : undefined}
                                  onChange={() => setPicks((p) => toggleStyle(p, s.id))}
                                />
                                <SideBadge side={s.side} />
                                <span className="adopt-name">{s.label}</span>
                                <span className="adopt-values">
                                  {s.changes.map((c) => (
                                    <Values key={c.scheme ?? 'light'} change={c} />
                                  ))}
                                </span>
                              </label>
                              <SideHint side={s.side} into={intoTitle} id={`${listId}-${at}-side`} of={s.id} />
                            </li>
                          ))}
                          {group.colorScheme && (
                            <li>
                              <label className="adopt-row" data-adopt-palettes data-adopt-side={group.colorScheme.side}>
                                <input
                                  type="checkbox"
                                  checked={picks.colorScheme}
                                  aria-describedby={sideHint(group.colorScheme.side, intoTitle) ? `${listId}-palettes-side` : undefined}
                                  onChange={() => setPicks((p) => ({ ...p, colorScheme: !p.colorScheme }))}
                                />
                                <SideBadge side={group.colorScheme.side} />
                                <span className="adopt-name">Palettes</span>
                                <span className="adopt-values">
                                  <span className="adopt-value">
                                    {PALETTE_LABELS[group.colorScheme.before] ?? group.colorScheme.before} →{' '}
                                    {PALETTE_LABELS[group.colorScheme.after] ?? group.colorScheme.after}
                                  </span>
                                </span>
                              </label>
                              <SideHint side={group.colorScheme.side} into={intoTitle} id={`${listId}-palettes-side`} of="palettes" />
                            </li>
                          )}
                        </ul>
                      </fieldset>
                    );
                  })}
                </section>
              )}
              {rows.pages.length > 0 && (
                <section className="adopt-section" aria-labelledby={`${uid}-pages`}>
                  <h3 id={`${uid}-pages`}>Pages</h3>
                  <ul className="adopt-pages">
                    {rows.pages.map(({ page, sections, removed, side, sides }, pageAt) => {
                      const whole = picks.pages.has(page.id);
                      return (
                        <li key={page.id}>
                          <label className="adopt-row" data-adopt-page={page.id} data-adopt-side={side}>
                            <input
                              type="checkbox"
                              checked={whole}
                              aria-describedby={sideHint(side, intoTitle) ? `${uid}-p${pageAt}-side` : undefined}
                              onChange={() => setPicks((p) => togglePage(p, page.id))}
                            />
                            <SideBadge side={side} />
                            {page.change === 'added' && side !== 'destination' && <span className="badge">New page</span>}
                            <span className="adopt-name">{page.title}</span>
                            <span className="adopt-values">
                              {page.renamed && (
                                <span className="adopt-value">
                                  {page.renamed.from}
                                  <span aria-label="becomes"> → </span>
                                  {page.renamed.to}
                                </span>
                              )}
                              {page.rerouted ? (
                                <span className="adopt-value mono">
                                  {page.rerouted.from}
                                  <span aria-label="becomes"> → </span>
                                  {page.rerouted.to}
                                </span>
                              ) : (
                                <span className="adopt-route mono">{page.route}</span>
                              )}
                            </span>
                          </label>
                          <SideHint side={side} into={intoTitle} what="page" id={`${uid}-p${pageAt}-side`} of={page.id} />
                          {(sections.length > 0 || removed.length > 0) && (
                            <ul className="adopt-sections" aria-label={`Sections of “${page.title}”`}>
                              {sections.map((sec, at) => {
                                // Named by its badge and name, with what changed in it said after (#5407).
                                const id = `${uid}-p${pageAt}-s${at}`;
                                const hint = sec.change === 'added' ? null : sectionHint(sec);
                                const secSide = sides?.[sec.id];
                                return (
                                  <li key={sec.id}>
                                    <label className="adopt-row" data-adopt-section={sec.id} data-adopt-side={secSide}>
                                      <input
                                        type="checkbox"
                                        checked={whole || picks.sections.has(sectionKey(page.id, sec.id))}
                                        disabled={whole}
                                        aria-labelledby={
                                          sec.change === 'added' && secSide !== 'destination' ? `${id}-new ${id}-name` : `${id}-name`
                                        }
                                        aria-describedby={
                                          [hint && `${id}-hint`, sideHint(secSide, intoTitle) && `${id}-side`, whole && `${id}-note`]
                                            .filter(Boolean)
                                            .join(' ') || undefined
                                        }
                                        onChange={() => setPicks((p) => toggleSection(p, page.id, sec.id))}
                                      />
                                      <SideBadge side={secSide} />
                                      {sec.change === 'added' && secSide !== 'destination' && (
                                        <span className="badge" id={`${id}-new`}>
                                          New
                                        </span>
                                      )}
                                      <span className="adopt-name" id={`${id}-name`}>
                                        {sec.label}
                                      </span>
                                      {hint && (
                                        <span className="adopt-hint" id={`${id}-hint`} data-adopt-hint>
                                          {hint}
                                        </span>
                                      )}
                                      <SideHint side={secSide} into={intoTitle} id={`${id}-side`} of={sec.id} />
                                      {whole && (
                                        <span className="adopt-note-inline" id={`${id}-note`}>
                                          Comes with the page
                                        </span>
                                      )}
                                    </label>
                                  </li>
                                );
                              })}
                              {removed.map((sec) => (
                                <li key={sec.id} className="adopt-row adopt-removed" data-adopt-removed={sec.id}>
                                  <span className="badge">Removed</span>
                                  <span className="adopt-name">{sec.label}</span>
                                  <span className="adopt-note-inline">{removedNote(sides?.[sec.id], intoTitle)}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </fieldset>
          )
        )}
        {review?.ok && (refused || brings) && (
          <p className={refused ? 'adopt-problem' : 'adopt-brings'} role="status" data-adopt-check>
            {refused && <CircleAlert aria-hidden="true" />} {refused ?? brings}
            {refused && (
              <button type="button" className="btn btn-sm adopt-recheck" onClick={() => setRecheck((n) => n + 1)}>
                Check again
              </button>
            )}
          </p>
        )}
        {problem && problem !== refused && (
          <p className="adopt-problem" role="alert">
            <CircleAlert aria-hidden="true" /> {problem}
          </p>
        )}
      </div>
    </Modal>
  );
}

/** Marks a change made on both branches (#5437): ticked, it replaces the open branch's own change. */
function SideBadge({ side }: { side?: VariationSide }) {
  return side === 'both' ? <span className="badge amber">Changed in both</span> : null;
}

/** What ticking a change made on the branch open in the chat, `into`, would do (#5437). */
function SideHint({ side, into, what, id, of }: { side?: VariationSide; into: string; what?: 'page'; id: string; of: string }) {
  const hint = sideHint(side, into, what);
  return hint ? (
    <span className="adopt-hint adopt-side" id={id} data-adopt-side-hint={of}>
      {hint}
    </span>
  ) : null;
}

/** A checkbox that also shows part of its group ticked. */
function MixedCheckbox({
  checked,
  mixed,
  disabled,
  onChange
}: {
  checked: boolean;
  mixed: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <input ref={ref} type="checkbox" checked={checked} aria-checked={mixed ? 'mixed' : checked} disabled={disabled} onChange={onChange} />
  );
}

/** A style's value on the canvas and in the variation, a colour shown as a swatch beside its value. */
function Values({ change }: { change: TokenChange }) {
  // A font is named by its family when that is what changed, the rest (and a font whose family stayed) by their value.
  const families = change.family && change.family.before !== change.family.after ? change.family : undefined;
  const side = (v: string | null, family: string | null | undefined) =>
    v === null ? (
      <span className="adopt-none">none</span>
    ) : (
      <>
        {change.group === 'color' && <span className="adopt-swatch" style={{ '--chip': v } as CSSProperties} aria-hidden="true" />}
        <Tooltip label={family ?? v} clipped>
          <span className={family ? 'adopt-clip' : 'adopt-clip mono'} tabIndex={0}>
            {family ?? v}
          </span>
        </Tooltip>
      </>
    );
  return (
    <span className="adopt-value">
      {change.scheme === 'dark' && <span className="adopt-scheme">Dark:</span>}
      {side(change.before, families?.before)}
      <span aria-label="becomes"> → </span>
      {side(change.after, families?.after)}
    </span>
  );
}
