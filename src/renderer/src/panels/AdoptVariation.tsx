/**
 * Choose changes from a design variation (#5177): what applying a branch's design would change on the canvas, listed
 * by its styles (a kind of style ticked whole, or one style at a time) and its pages (a page whole, or one section of
 * it at a time), each with its value before and after. Applying the ticked changes is one step of the open
 * conversation's History, with whatever they need; the branch they came from stays as it is.
 *
 * The list is the review main made (api.project.reviewVariation), compared again as the canvas changes while it is
 * open, keeping what is still ticked. A review that moved on before Apply is compared again and says so.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import type { TokenChange } from '@shared/design-diff';
import { otherThemeRefusal, type VariationReview } from '@shared/variation-adopt';
import { api, toast, undoAction, useStore } from '../store';
import { Modal, Spinner } from '../components/ui';
import {
  NO_PICKS,
  PALETTE_LABELS,
  adoptRows,
  appliedMessage,
  groupState,
  keptPicks,
  pickOf,
  pickedCount,
  sectionKey,
  toggleGroup,
  togglePage,
  toggleSection,
  toggleStyle,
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
  opening,
  opener,
  onClose
}: {
  conversationId: string;
  /** The branch's conversation, as the stage names it. */
  title: string;
  /** The conversation open in the chat, whose branch the changes are applied to. */
  into: string;
  opening: string;
  opener?: HTMLElement | null;
  onClose: () => void;
}) {
  const uid = useId();
  const revision = useStore((s) => s.snapshot?.revision);
  const held = useStore(adoptHeld);
  const [review, setReview] = useState<VariationReview | null>(null);
  const [picks, setPicks] = useState<Picks>(NO_PICKS);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);

  // Compared as it opens, and again as the canvas changes or a review turns out to have moved on.
  useEffect(() => {
    let live = true;
    void api.project.reviewVariation(conversationId, into, opening).then(
      (r) => {
        if (!live) return;
        setReview(r);
        if (r.ok) setPicks((was) => keptPicks(was, adoptRows(r.diff)));
      },
      (e: Error) => live && setReview({ ok: false, message: e.message || 'The designs could not be compared.' })
    );
    return () => {
      live = false;
    };
  }, [conversationId, into, opening, revision, asked]);

  const rows = useMemo(() => (review?.ok ? adoptRows(review.diff) : null), [review]);
  const count = pickedCount(picks);
  const stylesHeld = review?.ok && review.otherTheme ? otherThemeRefusal(title) : null;

  const apply = async () => {
    if (!review?.ok || !count || held || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.project.adoptVariation(review.stamp, pickOf(picks), title, opening);
      if (r.ok) {
        if (r.unchanged) toast('The design on the canvas already has those changes.');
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

  const nothing = !!rows && !rows.styles.length && !rows.pages.length;
  const footer = (
    <>
      {held && review?.ok && !nothing && <span className="adopt-held">{held}</span>}
      <button type="button" className="btn" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button
        type="button"
        className="btn btn-primary"
        disabled={!review?.ok || !count || !!held || busy}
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
      subtitle="Tick what to apply to the design on the canvas. The branch stays as it is."
      onClose={onClose}
      busy={busy}
      wide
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
          <p className="adopt-state" role="status">
            Nothing to apply: the design on the canvas already has this branch’s styles and pages.
          </p>
        ) : (
          rows && (
            <>
              {rows.styles.length > 0 && (
                <section className="adopt-section" aria-labelledby={`${uid}-styles`}>
                  <h3 id={`${uid}-styles`}>Styles</h3>
                  {stylesHeld && <p className="adopt-note">{stylesHeld}</p>}
                  {rows.styles.map((group) => {
                    const state = groupState(group, picks);
                    return (
                      <fieldset key={group.domain} className="adopt-group" disabled={!!stylesHeld} data-adopt-group={group.domain}>
                        <legend>
                          <label className="adopt-row adopt-row-head">
                            <MixedCheckbox
                              checked={state === 'all'}
                              mixed={state === 'some'}
                              onChange={() => setPicks((p) => toggleGroup(group, p))}
                            />
                            <span className="adopt-name">All {group.label.toLowerCase()}</span>
                          </label>
                        </legend>
                        <ul>
                          {group.styles.map((s) => (
                            <li key={s.id}>
                              <label className="adopt-row" data-adopt-style={s.id}>
                                <input
                                  type="checkbox"
                                  checked={picks.tokens.has(s.id)}
                                  onChange={() => setPicks((p) => toggleStyle(p, s.id))}
                                />
                                <span className="adopt-name">{s.label}</span>
                                <span className="adopt-values">
                                  {s.changes.map((c) => (
                                    <Values key={c.scheme ?? 'light'} change={c} />
                                  ))}
                                </span>
                              </label>
                            </li>
                          ))}
                          {group.colorScheme && (
                            <li>
                              <label className="adopt-row" data-adopt-palettes>
                                <input
                                  type="checkbox"
                                  checked={picks.colorScheme}
                                  onChange={() => setPicks((p) => ({ ...p, colorScheme: !p.colorScheme }))}
                                />
                                <span className="adopt-name">Palettes</span>
                                <span className="adopt-values">
                                  <span className="adopt-value">
                                    {PALETTE_LABELS[group.colorScheme.before] ?? group.colorScheme.before} →{' '}
                                    {PALETTE_LABELS[group.colorScheme.after] ?? group.colorScheme.after}
                                  </span>
                                </span>
                              </label>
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
                    {rows.pages.map(({ page, sections }) => {
                      const whole = picks.pages.has(page.id);
                      return (
                        <li key={page.id}>
                          <label className="adopt-row" data-adopt-page={page.id}>
                            <input type="checkbox" checked={whole} onChange={() => setPicks((p) => togglePage(p, page.id))} />
                            {page.change === 'added' && <span className="badge">New page</span>}
                            <span className="adopt-name">{page.title}</span>
                            <span className="adopt-route mono">{page.route}</span>
                          </label>
                          {sections.length > 0 && (
                            <ul className="adopt-sections" aria-label={`Sections of “${page.title}”`}>
                              {sections.map((sec) => (
                                <li key={sec.id}>
                                  <label className="adopt-row" data-adopt-section={sec.id}>
                                    <input
                                      type="checkbox"
                                      checked={whole || picks.sections.has(sectionKey(page.id, sec.id))}
                                      disabled={whole}
                                      onChange={() => setPicks((p) => toggleSection(p, page.id, sec.id))}
                                    />
                                    {sec.change === 'added' && <span className="badge">New</span>}
                                    <span className="adopt-name">{sec.label}</span>
                                    {whole && <span className="adopt-note-inline">Comes with the page</span>}
                                  </label>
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
            </>
          )
        )}
        {problem && (
          <p className="adopt-problem" role="alert">
            <CircleAlert aria-hidden="true" /> {problem}
          </p>
        )}
      </div>
    </Modal>
  );
}

/** A checkbox that also shows part of its group ticked. */
function MixedCheckbox({ checked, mixed, onChange }: { checked: boolean; mixed: boolean; onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mixed;
  }, [mixed]);
  return <input ref={ref} type="checkbox" checked={checked} aria-checked={mixed ? 'mixed' : checked} onChange={onChange} />;
}

/** A style's value on the canvas and in the variation, a colour shown as a swatch beside its value. */
function Values({ change }: { change: TokenChange }) {
  // A font is named by its family, the rest by their value as CSS has it.
  const side = (v: string | null, family: string | null | undefined) =>
    v === null ? (
      <span className="adopt-none">none</span>
    ) : (
      <>
        {change.group === 'color' && <span className="adopt-swatch" style={{ background: v }} aria-hidden="true" />}
        <span className={family ? undefined : 'mono'}>{family ?? v}</span>
      </>
    );
  return (
    <span className="adopt-value">
      {change.scheme === 'dark' && <span className="adopt-scheme">Dark:</span>}
      {side(change.before, change.family?.before)}
      <span aria-label="becomes"> → </span>
      {side(change.after, change.family?.after)}
    </span>
  );
}
