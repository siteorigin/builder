import './AuthorsManager.css';
import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { redirectedAuthorSlugs } from '@shared/archives';
import { authorWithSlug, creditKey, freeAuthorSlug, newAuthorId, projectAuthors } from '@shared/authors';
import type { EditOperation } from '@shared/ops';
import type { AuthorProfile, ProjectState } from '@shared/types';
import { checkProfileUrl } from '@shared/site-identity';
import { TEXT_LIMITS } from '@shared/text-limits';
import { validateSegment } from '@shared/routes';
import { authorLabel, authorUses, offeredAuthors, removeAuthorOps, sharedNames, writtenNameUses } from '../lib/bylines';
import { claimRefusals, commitOps, getState, inCheckedCommit, useStore } from '../store';
import { usePanelHidden } from '../lib/hideable';
import { Field, Modal, SwitchRow } from '../components/ui';
import { AuthorAvatar } from '../components/AuthorAvatar';
import { SiteImageField } from './PropEditors';
import type { ShowAuthor } from '../lib/open-destination';

/** Save `ops` as one change: why it was not saved, or null, the revision it made and the one it was applied at. */
async function commit(
  ops: EditOperation[],
  label: string,
  revision?: number
): Promise<{ why: string | null; revision?: number; from?: number }> {
  let why: string | undefined;
  const r = await claimRefusals(
    (error) => (
      (why = error.code === 'STALE_REVISION' ? 'The project changed meanwhile. Check what changes, then try again.' : error.message),
      true
    ),
    () => commitOps(ops, label, undefined, revision)
  );
  return r
    ? { why: null, revision: r.revision, from: r.from ?? revision }
    : { why: why ?? 'It was not saved. The project may have changed meanwhile: check it, then try again.' };
}

/** Save `ops` as one change, and say why it was not saved, or null once it was. */
const save = async (ops: EditOperation[], label: string, revision?: number) => (await commit(ops, label, revision)).why;

/** A portrait saved from the form: the revision it was checked at and the one it made, when both are known. */
type PortraitSave = { from: number; to: number } | null;

/** How many posts credit an author, in words. */
const creditedOn = (n: number) => (n ? `credited on ${n} ${n === 1 ? 'post' : 'posts'}` : 'credited on no posts');

/** How many posts credit an author's profile, as the directory's count column says it. */
const postCount = (n: number) => (n ? `${n} ${n === 1 ? 'post' : 'posts'}` : 'No posts');

/**
 * What the dialog shows: the list (with the author it came back from, whose row takes focus), one author's details
 * (with the details as they were left, when it comes back from Remove), or removing one.
 */
type View =
  | { kind: 'list'; from?: string }
  | { kind: 'edit'; authorId: string | null; kept?: KeptDraft }
  | { kind: 'remove'; authorId: string; kept: KeptDraft };

/**
 * The site's authors (#4331): the public directory posts credit, each with their name, address, role, bio, portrait,
 * website and profiles elsewhere. An author is added, changed, retired (kept on the posts that credit them, offered
 * for no new one) or removed, with every post crediting them credited to another author or their name written out in
 * the same change. Only the host has it: a live session's guests never change the directory.
 */
export function AuthorsManager({ start, onClose }: { start?: ShowAuthor; onClose: () => void }) {
  const snap = useStore((s) => s.snapshot);
  const opening = useRef(snap?.workspaceKey);
  // Opened at an author (Find's match in their name, role or bio, #4332): their details, at that one.
  const [view, setView] = useState<View>(start ? { kind: 'edit', authorId: start.authorId } : { kind: 'list' });
  // Content put away (another panel, Fix in Assets), whose view of the project then stands still, or another project
  // opened: the dialog goes with it rather than show a project that may have moved on.
  const hidden = usePanelHidden();
  useEffect(() => {
    if (hidden || snap?.workspaceKey !== opening.current) onClose();
  }, [hidden, snap?.workspaceKey, onClose]);
  if (!snap) return null;
  const state = snap.state;
  const readOnly = !!snap.readOnly;
  const authors = projectAuthors(state);
  // Back at the list, focus is on the author it came back from, wherever their row now sorts.
  const back = (from?: string) => setView({ kind: 'list', from });
  if (view.kind === 'edit' && (view.authorId === null || Object.hasOwn(authors, view.authorId)))
    return (
      <AuthorForm
        key={view.authorId ?? 'new'}
        state={state}
        revision={snap.revision}
        author={view.authorId ? authors[view.authorId] : null}
        kept={view.kept}
        focus={start && view.authorId === start.authorId ? start.field : undefined}
        readOnly={readOnly}
        onBack={(id) => back(id ?? view.authorId ?? undefined)}
        onClose={onClose}
        onRemove={(id, kept) => setView({ kind: 'remove', authorId: id, kept })}
      />
    );
  if (view.kind === 'remove' && Object.hasOwn(authors, view.authorId))
    return (
      <RemoveAuthor
        key={view.authorId}
        state={state}
        revision={snap.revision}
        readOnly={readOnly}
        author={authors[view.authorId]}
        // Back from Remove: their details as they were left, unsaved changes and all.
        onBack={() => setView({ kind: 'edit', authorId: view.authorId, kept: view.kept })}
        onDone={() => back()}
        onClose={onClose}
      />
    );
  const list = Object.values(authors).sort(
    (a, b) => Number(a.retired) - Number(b.retired) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
  // With no one to list, adding the first author is what the dialog is for.
  const first = !list.length && !readOnly;
  const shared = sharedNames(authors);
  const from = view.kind === 'list' ? view.from : undefined;
  return (
    <Modal
      title="Authors"
      subtitle={
        list.length
          ? 'Each author has a page listing their published posts. Counts include drafts.'
          : 'The people the site’s posts can credit.'
      }
      onClose={onClose}
      footer={
        <>
          {!readOnly && (
            <button className={`btn${first ? ' btn-primary' : ''}`} onClick={() => setView({ kind: 'edit', authorId: null })}>
              <Plus aria-hidden="true" /> New author
            </button>
          )}
          <button className={`btn${first ? '' : ' btn-primary'}`} onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {list.length ? (
        <ul className="list authors-list" aria-label="Authors">
          {list.map((a) => {
            const uses = authorUses(state, a.id);
            const n = uses.entries.length + uses.synced.length;
            // Posts that write their name out instead of crediting this profile: why the count may be lower than expected.
            const unlinked = writtenNameUses(state, a, shared);
            return (
              <li key={a.id}>
                <button
                  className="list-item author-row"
                  data-autofocus={a.id === from || undefined}
                  onClick={() => setView({ kind: 'edit', authorId: a.id })}
                >
                  <AuthorAvatar state={state} author={a} name={a.name} size="md" />
                  <span className="post-text">
                    <span className="post-title">
                      <span className="author-name">{a.name}</span>
                      {a.retired && <span className="badge">Retired</span>}
                    </span>
                    {(a.role || shared.has(creditKey(a.name))) && (
                      <span className="post-meta">
                        {a.role}
                        {/* Another author shares the name: their address says which this is. */}
                        {shared.has(creditKey(a.name)) && (
                          <>
                            {a.role && <span className="sr-only">, </span>}
                            <code className="author-address">{a.slug}</code>
                          </>
                        )}
                      </span>
                    )}
                    {unlinked > 0 && (
                      <span className="post-meta author-unlinked">
                        {`Written out on ${unlinked} ${unlinked === 1 ? 'post' : 'posts'}, not linked`}
                      </span>
                    )}
                  </span>
                  {/* Read with the row as “…, credited on 2 posts”: the column alone says only the count. */}
                  <span className="author-count">
                    <span aria-hidden="true">{postCount(n)}</span>
                    <span className="sr-only">, {creditedOn(n)}</span>
                  </span>
                  <ChevronRight className="content-collection-go" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="authors-empty">
          <p className="authors-empty-title">No authors yet</p>
          <p>Add the people who write for the site, so posts can credit them and each has a page of their own.</p>
        </div>
      )}
    </Modal>
  );
}

/** An author's details as the form holds them while they are changed. */
interface AuthorDraft {
  name: string;
  slug: string;
  role: string;
  bio: string;
  url: string;
  sameAs: string;
  retired: boolean;
}

/** The details as the form opened with them and as they were left, kept while Remove is reviewed. */
interface KeptDraft {
  opened: AuthorDraft;
  draft: AuthorDraft;
}

const draftOf = (a: AuthorProfile | null): AuthorDraft => ({
  name: a?.name ?? '',
  slug: a?.slug ?? '',
  role: a?.role ?? '',
  bio: a?.bio ?? '',
  url: a?.url ?? '',
  sameAs: (a?.sameAs ?? []).join('\n'),
  retired: a?.retired ?? false
});

/** The profile addresses one per line, as the form takes them. */
const linesOf = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** The profile addresses as they are stored: each as checkProfileUrl writes it, once. */
const profilesOf = (text: string) => [
  ...new Set(
    linesOf(text).map((l) => {
      const url = checkProfileUrl(l, 'A profile address');
      return url.ok && url.value ? url.value : l;
    })
  )
];

/** A field's value as the form compares it: trimmed text, the profile list as stored, or the retired state. */
const compared = (d: AuthorDraft, k: keyof AuthorDraft): string =>
  k === 'retired' ? String(d.retired) : k === 'sameAs' ? profilesOf(d.sameAs).join('\n') : d[k].trim();

/** What each field is called, for a note naming it. */
const FIELD_NAMES: Record<keyof AuthorDraft, string> = {
  name: 'Name',
  slug: 'Address',
  role: 'Role',
  bio: 'Bio',
  url: 'Website',
  sameAs: 'Profiles elsewhere',
  retired: 'Retired'
};

/** Why the draft cannot be saved as it is, by field, or null. */
function draftProblem(state: ProjectState, d: AuthorDraft, id: string | null): { field: keyof AuthorDraft; message: string } | null {
  const name = d.name.trim();
  if (!name) return { field: 'name', message: 'An author needs a name.' };
  const slug = d.slug.trim();
  if (slug) {
    const bad = validateSegment(slug);
    if (bad) return { field: 'slug', message: bad };
    const taken = authorWithSlug(projectAuthors(state), slug, id ?? undefined);
    if (taken) return { field: 'slug', message: `The address “${slug}” is already ${taken.name}’s. Choose another.` };
  } else if (id) return { field: 'slug', message: 'An author needs an address.' };
  if (d.url.trim()) {
    const url = checkProfileUrl(d.url.trim(), 'The website');
    if (!url.ok) return { field: 'url', message: url.message };
  }
  for (const line of linesOf(d.sameAs)) {
    const url = checkProfileUrl(line, `“${line.slice(0, 60)}”`);
    if (!url.ok) return { field: 'sameAs', message: url.message };
  }
  return null;
}

function AuthorForm({
  state,
  revision,
  author,
  kept,
  focus,
  readOnly,
  onBack,
  onClose,
  onRemove
}: {
  state: ProjectState;
  /** The detail to focus as the form opens: the name, unless another is asked for. */
  focus?: ShowAuthor['field'];
  /** The revision `state` is: the form's check against the author's details holds only for it. */
  revision: number;
  author: AuthorProfile | null;
  /** The details as they were left on the way to Remove, taken up again on the way back. */
  kept?: KeptDraft;
  readOnly: boolean;
  /** Back to the list: `authorId`, the author just added, whose row then takes focus. */
  onBack: (authorId?: string) => void;
  onClose: () => void;
  onRemove: (authorId: string, kept: KeptDraft) => void;
}) {
  const uid = useId();
  /** The author's details as the form opened with them: what is changed is what differs from these. */
  const [opened] = useState<AuthorDraft>(() => kept?.opened ?? draftOf(author));
  const [draft, setDraft] = useState<AuthorDraft>(() => kept?.draft ?? opened);
  const [problem, setProblem] = useState<{ field: keyof AuthorDraft | 'save'; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // The portrait is saved as it is chosen (below), before the rest of the form (#6447): each of those saves, so the
  // form's own change of portrait is never taken for a change made elsewhere when the rest is saved.
  const portraitSaves = useRef<Array<Promise<PortraitSave>>>([]);
  const set = <K extends keyof AuthorDraft>(key: K, value: AuthorDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setProblem((p) => (p?.field === key || p?.field === 'save' ? null : p));
  };
  const errorFor = (field: keyof AuthorDraft) => (problem?.field === field ? problem.message : undefined);
  const suggestedSlug = freeAuthorSlug(projectAuthors(state), draft.name.trim() || 'author', redirectedAuthorSlugs(state));

  const submit = async () => {
    if (readOnly || busy) return;
    // A portrait chosen a moment ago may still be on its way: the rest waits for it, then goes at the revision that
    // portrait made when it was made from the revision this form was checked at. Nothing else can have come between,
    // since the portrait was itself sent at that revision; a change made elsewhere at any point is still refused.
    let at = revision;
    if (portraitSaves.current.length) {
      setBusy(true);
      const made = await Promise.all(portraitSaves.current);
      setBusy(false);
      for (const p of made) if (p && p.from === at) at = p.to;
    }
    const bad = draftProblem(state, draft, author?.id ?? null);
    if (bad) {
      setProblem(bad);
      // The field that needs fixing, wherever the form is scrolled to: focused once its message is drawn.
      requestAnimationFrame(() => {
        const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
        field?.scrollIntoView({ block: 'nearest' });
        field?.focus();
      });
      return;
    }
    const was = opened;
    const changed = (Object.keys(FIELD_NAMES) as Array<keyof AuthorDraft>).filter((k) => compared(draft, k) !== compared(was, k));
    // A field changed elsewhere since the form opened (another window, a sync of the project's folder) is never
    // written over with what the form opened with: only the fields changed here are sent, and each of those must
    // still hold what it held.
    if (author) {
      const now = draftOf(author);
      const moved = changed.filter((k) => compared(now, k) !== compared(was, k) && compared(now, k) !== compared(draft, k));
      if (moved.length)
        return setProblem({
          field: 'save',
          message: `${moved.map((k) => FIELD_NAMES[k]).join(', ')} changed elsewhere while this was open. Go back and open ${author.name} again to see it.`
        });
    }
    const fields: Record<string, unknown> = {};
    for (const k of changed) {
      if (k === 'retired') fields.retired = draft.retired;
      else if (k === 'sameAs') {
        const profiles = profilesOf(draft.sameAs);
        if (profiles.length || author) fields.sameAs = profiles.length ? profiles : null;
      } else {
        const v = draft[k].trim();
        if (v) fields[k] = v;
        else if (author && k !== 'name' && k !== 'slug') fields[k] = null;
      }
    }
    if (author && !Object.keys(fields).length) return onBack();
    // A new author's ID is chosen here, so their row takes focus once the list is back.
    const id = author?.id ?? newAuthorId();
    const ops: EditOperation[] = [
      (author ? { type: 'author.update', authorId: id, ...fields } : { type: 'author.create', authorId: id, ...fields }) as EditOperation
    ];
    // A retired author is offered for no new post: no collection keeps crediting new posts to them.
    if (author && draft.retired && !was.retired)
      for (const d of authorUses(state, author.id).defaults)
        ops.push({ type: 'collection.update', collectionId: d.collectionId, defaultAuthorId: null } as EditOperation);
    setBusy(true);
    // Sent at the revision the check above was made at: a change saved meanwhile that this window has not heard of yet
    // is refused, never written over.
    const why = await save(ops, author ? `Change author ${draft.name.trim()}` : `Add author ${draft.name.trim()}`, at);
    setBusy(false);
    if (why) setProblem({ field: 'save', message: why });
    else onBack(id);
  };

  const defaults = author ? authorUses(state, author.id).defaults : [];
  return (
    <Modal
      title={
        author ? (
          <span className="author-title">
            <span className="author-name">{author.name}</span>
            {/* As the switch below has it, saved or not. */}
            {draft.retired && <span className="badge">Retired</span>}
          </span>
        ) : (
          'New author'
        )
      }
      subtitle={author ? 'Their details as the website shows them.' : 'Someone the site’s posts can credit.'}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          {author && !readOnly && (
            <button className="btn btn-danger authors-remove" onClick={() => onRemove(author.id, { opened, draft })} disabled={busy}>
              Remove author…
            </button>
          )}
          <button className="btn" onClick={() => onBack()} disabled={busy}>
            Back
          </button>
          {!readOnly && (
            <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
              {author ? 'Save' : 'Add author'}
            </button>
          )}
        </>
      }
    >
      <form
        ref={formRef}
        className="author-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={readOnly || busy} className="author-fields">
          {/* Who they are, first: their portrait beside their name and role, as the directory and a byline show them. */}
          <div className="author-field-wide author-identity">
            <div className="author-portrait">
              {author ? (
                <>
                  {/* Saved as it is chosen, as a post's featured image is: an image imported here is placed as it arrives. */}
                  <SiteImageField
                    title="Portrait"
                    plain="portrait"
                    state={state}
                    value={author.avatar}
                    describedBy={`${uid}-portrait`}
                    blank={<AuthorAvatar state={state} name={draft.name || author.name} size="lg" />}
                    onChange={(id) => {
                      // Chosen here, it is sent at the revision this window has, so a portrait saved meanwhile that this
                      // window has not heard of is never replaced unseen. An import placed as it lands is checked for the
                      // portrait field itself, in its turn, at the revision it reports.
                      const sent = commit(
                        [{ type: 'author.update', authorId: author.id, avatar: id } as EditOperation],
                        `Change ${author.name}’s portrait`,
                        inCheckedCommit() ? undefined : getState().snapshot?.revision
                      ).then(
                        ({ why, revision: to, from }): PortraitSave => {
                          // The same picture again is checked, not written: nothing to say.
                          if (why && id !== author.avatar) setProblem({ field: 'save', message: why });
                          return !why && from !== undefined && to !== undefined ? { from, to } : null;
                        },
                        () => null
                      );
                      portraitSaves.current.push(sent);
                    }}
                  />
                  <p className="field-hint" id={`${uid}-portrait`}>
                    Saved as soon as you choose it.
                  </p>
                </>
              ) : (
                // A new author's portrait is added once they are: their initials stand in, as everywhere they are named.
                <div className="author-portrait-new" role="group" aria-labelledby={`${uid}-portrait-new`}>
                  <span className="field-label" id={`${uid}-portrait-new`}>
                    Portrait
                  </span>
                  <AuthorAvatar state={state} name={draft.name} size="lg" />
                  <p className="field-hint">Choose a photo once they’re in the directory.</p>
                </div>
              )}
            </div>
            <div className="author-identity-fields">
              <Field label="Name" error={errorFor('name')}>
                <input
                  className="input"
                  value={draft.name}
                  autoFocus={!focus || focus === 'name'}
                  maxLength={TEXT_LIMITS.authorName}
                  onChange={(e) => set('name', e.target.value)}
                />
              </Field>
              <Field label="Role" hint="A short title, such as Editor or Staff photographer." error={errorFor('role')}>
                <input
                  className="input"
                  value={draft.role}
                  autoFocus={focus === 'role'}
                  maxLength={TEXT_LIMITS.authorRole}
                  onChange={(e) => set('role', e.target.value)}
                />
              </Field>
            </div>
          </div>
          <div className="author-field-wide">
            <Field label="Bio" hint="A few words about them, as plain text." error={errorFor('bio')}>
              <textarea
                className="textarea"
                rows={3}
                value={draft.bio}
                autoFocus={focus === 'bio'}
                maxLength={TEXT_LIMITS.authorBio}
                onChange={(e) => set('bio', e.target.value)}
              />
            </Field>
          </div>
          <Field label="Address" hint="The last part of their author page’s address." error={errorFor('slug')}>
            <input
              className="input"
              value={draft.slug}
              placeholder={suggestedSlug}
              spellCheck={false}
              onChange={(e) => set('slug', e.target.value)}
            />
          </Field>
          <Field label="Website" hint="Their own site, if they have one." error={errorFor('url')}>
            <input
              className="input"
              type="url"
              value={draft.url}
              placeholder="https://"
              spellCheck={false}
              onChange={(e) => set('url', e.target.value)}
            />
          </Field>
          <div className="author-field-wide">
            <Field
              label="Profiles elsewhere"
              hint="One address per line: social networks, Wikidata and the like."
              error={errorFor('sameAs')}
            >
              <textarea
                className="textarea"
                rows={3}
                value={draft.sameAs}
                spellCheck={false}
                onChange={(e) => set('sameAs', e.target.value)}
              />
            </Field>
          </div>
          <div className="author-field-wide">
            <SwitchRow
              id={`${uid}-retired`}
              checked={draft.retired}
              onChange={(v) => set('retired', v)}
              label="Retired"
              hint={
                draft.retired && defaults.length && !author?.retired
                  ? `A retired author keeps their credits and can’t be chosen for new posts. New posts in ${defaults.map((d) => d.name).join(', ')} will be credited to no one.`
                  : 'A retired author keeps their credits and can’t be chosen for new posts.'
              }
            />
          </div>
        </fieldset>
        {problem?.field === 'save' && (
          <p className="field-error" role="alert">
            {problem.message}
          </p>
        )}
        {/* Enter in a field saves, as the footer's button does. */}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

/**
 * Removing an author: each post crediting them is credited to another author or their name written out instead, and
 * each collection whose new posts were theirs follows, in one change with the removal. A synced collection's posts
 * are its source's to change, so an author they credit is retired instead.
 */
function RemoveAuthor({
  state,
  revision,
  readOnly,
  author,
  onBack,
  onDone,
  onClose
}: {
  state: ProjectState;
  revision: number;
  /** The project takes no change now (another window has it, a read-only copy). */
  readOnly: boolean;
  author: AuthorProfile;
  onBack: () => void;
  onDone: () => void;
  onClose: () => void;
}) {
  const uid = useId();
  // What was reviewed: a change to the project meanwhile asks for the review again rather than removing on old facts.
  const [reviewed] = useState(revision);
  const others = offeredAuthors(state).filter((a) => a.id !== author.id);
  const [instead, setInstead] = useState<'author' | 'written'>(others.length ? 'author' : 'written');
  const [to, setTo] = useState(others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const uses = authorUses(state, author.id);
  const named = uses.entries.length + uses.defaults.length > 0;
  const stale = revision !== reviewed;
  const ops = uses.synced.length
    ? null
    : removeAuthorOps(state, author.id, instead === 'author' && named ? { authorId: to } : { written: true });
  const remove = async () => {
    if (!ops || busy || stale || readOnly) return;
    setBusy(true);
    const refused = await save(ops, `Remove author ${author.name}`, reviewed);
    setBusy(false);
    if (refused) setWhy(refused);
    else onDone();
  };
  const posts = uses.entries.length;
  const where = [
    posts ? creditedOn(posts) : '',
    uses.defaults.length ? `the author for new posts in ${uses.defaults.map((d) => d.name).join(', ')}` : ''
  ].filter(Boolean);
  return (
    <Modal
      // Which of two people with one name is going: named by their address too.
      title={`Remove ${authorLabel(author, sharedNames(projectAuthors(state)))}?`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button className="btn" onClick={onBack} disabled={busy}>
            Back
          </button>
          <button className="btn btn-danger-fill" onClick={() => void remove()} disabled={busy || !ops || stale || readOnly}>
            Remove author
          </button>
        </>
      }
    >
      <div className="author-remove">
        {uses.synced.length > 0 ? (
          <p>
            {uses.synced.length === 1 ? 'A post' : `${uses.synced.length} posts`} synced from an external source{' '}
            {uses.synced.length === 1 ? 'credits' : 'credit'} {author.name}, and only the source can change{' '}
            {uses.synced.length === 1 ? 'it' : 'them'}. Retire {author.name} instead, so they are offered for no new post.
          </p>
        ) : !named ? (
          <p>No post credits {author.name}. They leave the site’s authors, and their author page goes.</p>
        ) : (
          <>
            <p>
              {author.name} is {where.join(' and ')}. Choose who takes their place there.
            </p>
            <fieldset className="author-instead" disabled={busy}>
              <legend className="sr-only">Who takes their place</legend>
              {others.length > 0 && (
                <label className="author-instead-choice">
                  <input type="radio" name={`${uid}-instead`} checked={instead === 'author'} onChange={() => setInstead('author')} />
                  <span>Credit another author</span>
                  <select
                    className="select"
                    aria-label="Author who takes their place"
                    value={to}
                    disabled={instead !== 'author'}
                    onChange={(e) => setTo(e.target.value)}
                  >
                    {others.map((a) => (
                      <option key={a.id} value={a.id}>
                        {authorLabel(a, sharedNames(projectAuthors(state)))}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="author-instead-choice">
                <input type="radio" name={`${uid}-instead`} checked={instead === 'written'} onChange={() => setInstead('written')} />
                <span>
                  Write “{author.name}” out on those posts
                  {uses.defaults.length ? ', and credit new posts to no one' : ''}
                </span>
              </label>
            </fieldset>
          </>
        )}
        {stale && !busy && (
          <p className="field-error" role="alert">
            The project changed while this was open. Go back and remove them again, to see what changes now.
          </p>
        )}
        {why && (
          <p className="field-error" role="alert">
            {why}
          </p>
        )}
      </div>
    </Modal>
  );
}
