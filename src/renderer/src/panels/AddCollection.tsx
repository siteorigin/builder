import { useEffect, useId, useRef, useState } from 'react';
import { POSTS_COLLECTION_ID } from '@shared/collections';
import type { EditOperation } from '@shared/ops';
import type { CollectionKind, ProjectState } from '@shared/types';
import { commitOps, getState, toast } from '../store';
import { blogMenuLabel, blogMenuOffer, blogMenuSaid } from '../lib/page-navigation';
import { Field, Segmented } from '../components/ui';
import { isImeComposing } from '../lib/ime';
import { STARTER_COLLECTIONS, customCollectionOps, starterCollectionOps } from '../lib/content';

/** Starters and a collection of the author's own, offered with no collection yet (centre) and from Add a collection (sidebar). */
export function AddCollection({ state, onMade, onCancel }: { state: ProjectState; onMade: (collectionId: string) => void; onCancel?: () => void }) {
  const uid = useId();
  const [custom, setCustom] = useState(false);
  const [name, setName] = useState('');
  const [singular, setSingular] = useState('');
  const [kind, setKind] = useState<CollectionKind>('structured');
  const [pages, setPages] = useState(false);
  const [busy, setBusy] = useState(false);
  // A blog is offered a link in the header menu, as a new page is: ticked, while the header has a menu to take it.
  const [toMenu, setToMenu] = useState(true);
  const customBtn = useRef<HTMLButtonElement>(null);
  const wasCustom = useRef(false);
  useEffect(() => {
    if (wasCustom.current && !custom) customBtn.current?.focus();
    wasCustom.current = custom;
  }, [custom]);
  const make = async (plan: { ops: EditOperation[]; collectionId: string } | null, label: string) => {
    if (!plan || busy) return;
    const opening = getState().snapshot?.workspaceKey;
    const offered = blogMenuOffer(getState().snapshot?.state ?? state);
    setBusy(true);
    const r = await commitOps(plan.ops, label);
    setBusy(false);
    if (!r?.ok) return;
    if (getState().snapshot?.workspaceKey !== opening) return;
    const asked = plan.ops.some((o) => o.type === 'collection.create' && o.addToNavigation);
    const made = r.results?.find((x, i) => plan.ops[i]?.type === 'collection.create');
    // Said only when a menu offered didn't take it: otherwise the link is where the offer said.
    if (asked && made && ((offered.header && made.addedToNavigation === false) || (offered.footer && made.addedToFooter === false))) toast(`Added the blog. ${blogMenuSaid(made, offered)}`, 'info');
    onMade(plan.collectionId);
  };
  const starters = STARTER_COLLECTIONS.filter((c) => c.id !== POSTS_COLLECTION_ID || !Object.hasOwn(state.collections, POSTS_COLLECTION_ID));
  // The header menu and the footer's links take the blog's link while they can (#1882).
  const menus = blogMenuOffer(state);
  const offersBlog = starters.some((c) => c.id === POSTS_COLLECTION_ID) && (menus.header || menus.footer);
  /** The starter's operations, the blog's with the header link when it is asked for. */
  const starterPlan = (id: string) => {
    const snap = getState().snapshot;
    if (!snap) return null;
    const plan = starterCollectionOps(snap.state, id);
    if (!plan || id !== POSTS_COLLECTION_ID || !offersBlog || !toMenu) return plan;
    return { ...plan, ops: plan.ops.map((o) => (o.type === 'collection.create' ? { ...o, addToNavigation: true } : o)) };
  };
  if (custom)
    return (
      <form
        className="content-custom"
        aria-label="New collection"
        onSubmit={(e) => {
          e.preventDefault();
          const now = getState().snapshot?.state;
          if (now && name.trim()) void make(customCollectionOps(now, { name, singularName: singular, kind, pages }), `Add the ${name.trim()} collection`);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !isImeComposing(e)) (e.stopPropagation(), setCustom(false));
        }}
      >
        <Field label="Name" controlId={`${uid}-name`}>
          <input id={`${uid}-name`} className="input" autoFocus maxLength={80} placeholder="Events" value={name} readOnly={busy} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="One entry is called" controlId={`${uid}-one`}>
          <input id={`${uid}-one`} className="input" maxLength={80} placeholder="Event" value={singular} readOnly={busy} onChange={(e) => setSingular(e.target.value)} />
        </Field>
        <Segmented<CollectionKind>
          radio
          full
          label="Kind"
          value={kind}
          onChange={(k) => (setKind(k), k === 'editorial' && setPages(true))}
          options={[
            { value: 'structured', label: 'Records', title: 'Entries made of fields, such as people, products or events' },
            { value: 'editorial', label: 'Articles', title: 'Dated pieces written in a distraction-free editor' }
          ]}
        />
        <label className="content-check">
          <input type="checkbox" checked={pages} disabled={kind === 'editorial'} onChange={(e) => setPages(e.target.checked)} /> A page for each entry, and one listing them all
        </label>
        <div className="posts-add-actions">
          <button type="submit" className="btn btn-sm btn-primary" disabled={!name.trim() || busy}>
            Create collection
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setCustom(false)}>
            Back
          </button>
        </div>
      </form>
    );
  return (
    <div className="content-add" role="group" aria-label="Add a collection">
      <ul className="content-starters">
        {starters.map((c) => (
          <li key={c.id}>
            <button className="content-starter" disabled={busy} data-starter={c.id} onClick={() => void make(starterPlan(c.id), `Add the ${c.name} collection`)}>
              <strong>{c.label}</strong>
              <span>{c.description}</span>
            </button>
            {c.id === POSTS_COLLECTION_ID && offersBlog && (
              <label className="content-check content-starter-option">
                <input type="checkbox" checked={toMenu} disabled={busy} onChange={(e) => setToMenu(e.target.checked)} /> {blogMenuLabel(menus)}
              </label>
            )}
          </li>
        ))}
        <li>
          <button ref={customBtn} className="content-starter" disabled={busy} onClick={() => setCustom(true)}>
            <strong>Custom collection…</strong>
            <span>Name it, then add the fields each entry fills in.</span>
          </button>
        </li>
      </ul>
      {onCancel && (
        <button className="btn btn-sm btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}
