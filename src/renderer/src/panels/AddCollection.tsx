import { useEffect, useId, useRef, useState } from 'react';
import { POSTS_COLLECTION_ID, entryNoun, entryNounLower } from '@shared/collections';
import type { EditOperation } from '@shared/ops';
import type { CollectionKind, ProjectState } from '@shared/types';
import { commitOps, getState, toast } from '../store';
import { contentChoiceCount } from '../lib/actions';
import { shellRole } from '../lib/remote-session';
import { indexMenuLabel, indexMenuOffer, indexMenuSaid } from '../lib/page-navigation';
import { Field, Segmented } from '../components/ui';
import { isImeComposing } from '../lib/ime';
import { STARTER_COLLECTIONS, customCollectionOps, starterCollectionOps } from '@shared/content';
import { Briefcase, Library, Newspaper, Plus, Quote, Users, type LucideIcon } from 'lucide-react';

/** Each starter's glyph, so the four read apart before their words do. */
const STARTER_GLYPHS: Record<string, LucideIcon> = {
  [POSTS_COLLECTION_ID]: Newspaper,
  team: Users,
  projects: Briefcase,
  testimonials: Quote
};

export interface CollectionMadeContext {
  workspaceKey: string | undefined;
  staleChoice: boolean;
}

/** Starters and a collection of the author's own, offered in the writer's wide pane: with no collection yet, and from Content's Add collection. */
export function AddCollection({
  state,
  onMade,
  onCancel
}: {
  state: ProjectState;
  onMade: (collectionId: string, ctx: CollectionMadeContext) => void;
  onCancel?: () => void;
}) {
  const uid = useId();
  const [custom, setCustom] = useState(false);
  const [name, setName] = useState('');
  const [singular, setSingular] = useState('');
  const [kind, setKind] = useState<CollectionKind>('structured');
  const [pages, setPages] = useState(false);
  const [busy, setBusy] = useState(false);
  // A blog is offered a link in the header menu, as a new page is: ticked, while the header has a menu to take it.
  const [toMenu, setToMenu] = useState(true);
  // So is a collection of the author's own that has pages, with a choice of its own (#4128).
  const [customToMenu, setCustomToMenu] = useState(true);
  const groupRef = useRef<HTMLDivElement>(null);
  const customBtn = useRef<HTMLButtonElement>(null);
  const wasCustom = useRef(false);
  const restoreFocus = useRef<{ kind: 'custom' } | { kind: 'starter'; id: string } | null>(null);
  useEffect(() => {
    if (wasCustom.current && !custom) restoreFocus.current = { kind: 'custom' };
    wasCustom.current = custom;
    if (custom || busy || !restoreFocus.current) return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    if (target.kind === 'custom') customBtn.current?.focus();
    else groupRef.current?.querySelector<HTMLElement>(`[data-starter="${CSS.escape(target.id)}"]`)?.focus();
  }, [custom, busy]);
  // The header menu and the footer's links take a new collection's link while they can (#1882).
  const menus = indexMenuOffer(state);
  const make = async (plan: { ops: EditOperation[]; collectionId: string } | null, label: string, starterId?: string) => {
    if (!plan || busy) return;
    const cur = getState();
    const snapNow = cur.snapshot;
    if (!snapNow || snapNow.readOnly || shellRole(cur) !== null) return;
    const opening = snapNow.workspaceKey;
    const choice = contentChoiceCount();
    const initialPost = cur.post;
    const initialCollection = cur.contentCollection;
    // What the author was shown: a menu offered that has since filled is still reported.
    const offered = menus;
    setBusy(true);
    const r = await commitOps(plan.ops, label);
    if (!r?.ok) {
      if (starterId) restoreFocus.current = { kind: 'starter', id: starterId };
      setBusy(false);
      return;
    }
    setBusy(false);
    const after = getState();
    if (after.snapshot?.workspaceKey !== opening) return;
    const asked = plan.ops.find((o) => o.type === 'collection.create' && o.addToNavigation);
    const made = r.results?.find((x, i) => plan.ops[i]?.type === 'collection.create');
    // Said only when a menu offered didn't take it: otherwise the link is where the offer said.
    if (asked && made && ((offered.header && made.addedToNavigation === false) || (offered.footer && made.addedToFooter === false))) {
      // The blog is spoken of as the blog; a collection of the author's own by its name.
      const own = asked.type === 'collection.create' && asked.collectionId !== POSTS_COLLECTION_ID ? asked.name : undefined;
      toast(`Added ${own ? `the ${own} collection` : 'the blog'}. ${indexMenuSaid(made, offered, own)}`, 'info');
    }
    const postChanged = after.post?.collectionId !== initialPost?.collectionId || after.post?.entryId !== initialPost?.entryId;
    const collectionChanged = after.contentCollection !== initialCollection;
    onMade(plan.collectionId, { workspaceKey: opening, staleChoice: contentChoiceCount() !== choice || postChanged || collectionChanged });
  };
  const starters = STARTER_COLLECTIONS.filter(
    (c) => c.id !== POSTS_COLLECTION_ID || !Object.hasOwn(state.collections, POSTS_COLLECTION_ID)
  );
  const offersBlog = starters.some((c) => c.id === POSTS_COLLECTION_ID) && (menus.header || menus.footer);
  /** A plan whose new collection also asks for its link in the site's menus. */
  const linked = (plan: { ops: EditOperation[]; collectionId: string }) => ({
    ...plan,
    ops: plan.ops.map((o) => (o.type === 'collection.create' ? { ...o, addToNavigation: true } : o))
  });
  /** The starter's operations, the blog's with the menu link when it is asked for. */
  const starterPlan = (id: string) => {
    const snap = getState().snapshot;
    if (!snap) return null;
    const plan = starterCollectionOps(snap.state, id);
    if (!plan || id !== POSTS_COLLECTION_ID || !offersBlog || !toMenu) return plan;
    return linked(plan);
  };
  // Articles always have their pages: the box is ticked and locked while Articles is chosen, and keeps the author's own
  // choice for when they go back to a set of fields.
  const withPages = kind === 'editorial' || pages;
  // Without pages there is no index to link to.
  const offersLink = withPages && (menus.header || menus.footer);
  if (custom)
    return (
      <form
        className="content-custom"
        aria-label="New collection"
        onSubmit={(e) => {
          e.preventDefault();
          const now = getState().snapshot?.state;
          if (!now || !name.trim()) return;
          const plan = customCollectionOps(now, { name, singularName: singular, kind, pages: withPages });
          void make(offersLink && customToMenu ? linked(plan) : plan, `Add the ${name.trim()} collection`);
        }}
        onKeyDown={(e) => {
          // Escape goes back to the starters, or, from Content's Add collection, closes it in one press (Back is the way back).
          if (e.key === 'Escape' && !isImeComposing(e)) (e.stopPropagation(), onCancel && !busy ? onCancel() : setCustom(false));
        }}
      >
        <div className="content-custom-head">
          <h3>Custom collection</h3>
          <p>Name it and say what its entries are.</p>
        </div>
        <div className="content-custom-names">
          <Field label="Name" controlId={`${uid}-name`}>
            <input
              id={`${uid}-name`}
              className="input"
              autoFocus
              maxLength={80}
              placeholder={kind === 'editorial' ? 'News' : 'Events'}
              value={name}
              readOnly={busy}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field
            label="One entry is called"
            controlId={`${uid}-one`}
            hint={`Shown as “New ${entryNounLower({ settings: { singularName: singular, kind } })}”.`}
          >
            <input
              id={`${uid}-one`}
              className="input"
              maxLength={80}
              // What an empty one is saved as, which the hint under it says too.
              placeholder={entryNoun({ settings: { kind } })}
              value={singular}
              readOnly={busy}
              onChange={(e) => setSingular(e.target.value)}
            />
          </Field>
        </div>
        <div className="field">
          <div className="field-label" id={`${uid}-kind`}>
            Each entry is
          </div>
          <Segmented<CollectionKind>
            radio
            cards
            labelledBy={`${uid}-kind`}
            value={kind}
            onChange={setKind}
            options={[
              {
                value: 'structured',
                label: 'A set of fields',
                detail: 'Fields you add once it’s made, such as a name, a date and a photo.'
              },
              { value: 'editorial', label: 'An article', detail: 'Dated text, written in the distraction-free editor.' }
            ]}
          />
        </div>
        <label className="content-check">
          <input type="checkbox" checked={withPages} disabled={kind === 'editorial' || busy} onChange={(e) => setPages(e.target.checked)} />
          <span>
            {kind === 'editorial'
              ? 'This creates a page for each article and a page listing them all.'
              : 'Give each entry a page of its own, and one listing them all'}
          </span>
        </label>
        {offersLink && (
          <label className="content-check">
            <input type="checkbox" checked={customToMenu} disabled={busy} onChange={(e) => setCustomToMenu(e.target.checked)} />
            <span>{indexMenuLabel(menus, name.trim())}</span>
          </label>
        )}
        <div className="posts-add-actions">
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || busy}>
            Create collection
          </button>
          <button type="button" className="btn" onClick={() => setCustom(false)}>
            Back
          </button>
        </div>
      </form>
    );
  return (
    <div
      ref={groupRef}
      className="content-add"
      role="group"
      aria-label="Add a collection"
      onKeyDown={(e) => {
        // Escape leaves a chooser that can be cancelled (Content's Add collection), as it leaves the custom form.
        if (onCancel && !busy && e.key === 'Escape' && !isImeComposing(e)) (e.stopPropagation(), onCancel());
      }}
    >
      <ul className="content-starters">
        {starters.map((c) => {
          const Glyph = STARTER_GLYPHS[c.id] ?? Library;
          const option = c.id === POSTS_COLLECTION_ID && offersBlog;
          return (
            <li key={c.id} className="content-starter-card">
              <button
                className="content-starter"
                disabled={busy}
                data-starter={c.id}
                aria-labelledby={`${uid}-${c.id}`}
                aria-describedby={`${uid}-${c.id}-about${option && toMenu ? ` ${uid}-${c.id}-menu` : ''}`}
                onClick={() => void make(starterPlan(c.id), `Add the ${c.name} collection`, c.id)}
              >
                <span className="content-starter-ico" aria-hidden="true">
                  <Glyph />
                </span>
                <span className="content-starter-text">
                  <strong id={`${uid}-${c.id}`}>{c.label}</strong>
                  <span id={`${uid}-${c.id}-about`} className="content-starter-about">
                    <span className="content-starter-desc">{c.description}</span>{' '}
                    <span className="content-starter-includes">{c.includes}</span>
                  </span>
                  {option && toMenu && (
                    <span id={`${uid}-${c.id}-menu`} className="sr-only">
                      {indexMenuLabel(menus).replace(/^Add/, 'Also adds')}.
                    </span>
                  )}
                </span>
              </button>
              {option && (
                <label className="content-check content-starter-option">
                  <input type="checkbox" checked={toMenu} disabled={busy} onChange={(e) => setToMenu(e.target.checked)} />{' '}
                  <span>{indexMenuLabel(menus)}</span>
                </label>
              )}
            </li>
          );
        })}
      </ul>
      <button ref={customBtn} className="content-starter-custom" disabled={busy} onClick={() => setCustom(true)}>
        <span className="content-starter-ico" aria-hidden="true">
          <Plus />
        </span>
        <span className="content-starter-text">
          <strong>Custom collection…</strong>
          <span className="content-starter-desc">Events, services or anything else, with fields of your own or written as articles.</span>
        </span>
      </button>
      {onCancel && (
        <button className="btn btn-ghost content-add-cancel" onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}
