import './ContributorsDialog.css';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Copy, FolderInput, Link2, Plus, RefreshCw, Trash2, UserX } from 'lucide-react';
import {
  DEFAULT_INVITE_WINDOW,
  INVITE_WINDOWS,
  type ContributorHost,
  type ContributorLink,
  type ContributorsResult,
  type ContributorsView,
  type ContributorTargets,
  type GrantRole,
  type InviteTarget,
  type InviteWindow,
  type TrustInput
} from '@shared/editorial/management';
import { api, confirmDialog, getState, setState, toast, useStore } from '../store';
import { Facts, Field, Modal, Segmented, Spinner, SwitchRow } from '../components/ui';

/**
 * The Contributors dialog (#4344): personal links that let a writer draft posts and pages in their browser, without an
 * account, from Share and from Content. The owner chooses who a link is for, what they may write, the site author
 * their work is credited to, how long it lasts and whether it takes photos; then copies it, sees whether a browser has
 * claimed it, gives a fresh one to a writer who moved browsers, revokes it, and (for an Author or an Editor) decides
 * whether their work is applied without review. A link's secret never reaches this page: the main process puts it on
 * the clipboard.
 */

/** How often the dialog asks the relay how the links stand while it is open. */
const REFRESH_MS = 15_000;

const ROLE_LABELS: Record<GrantRole, string> = { contributor: 'Contributor', author: 'Author', editor: 'Editor' };
const ROLE_HINTS: Record<GrantRole, string> = {
  contributor: 'Sends drafts for you to review. Nothing they write is applied until you accept it.',
  author: 'Writes what you give them. You can let their work apply without reviewing it.',
  editor: 'Writes and revises what you give them, with the same trust you can give an Author.'
};
const WINDOW_LABELS: Record<InviteWindow, string> = { 1: '1 day', 7: '7 days', 30: '30 days' };

const STATE_WORDS: Record<ContributorLink['state'], { label: string; tone: string }> = {
  pending: { label: 'Waiting for the relay', tone: 'amber' },
  unclaimed: { label: 'Not opened yet', tone: 'accent' },
  claimed: { label: 'Opened in a browser', tone: 'green' },
  expired: { label: 'Ended', tone: '' },
  revoked: { label: 'Revoked', tone: 'red' }
};

const CLOSED_COPY =
  'While Builder is closed, what writers send waits at the relay, encrypted, for up to 30 days. Nothing is accepted or published until you open this project again.';

const day = (at: number) => new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

/** What a request answered, when it was done (its value may be null), or null and a toast saying why it was refused. */
async function ask<T>(request: Promise<ContributorsResult<T>>): Promise<{ value: T } | null> {
  const r = await request.catch((e: unknown): ContributorsResult<T> => ({ ok: false, message: (e as Error).message }));
  if (r.ok) return { value: r.value };
  toast(r.message, 'error');
  return null;
}

/** Open the Contributors dialog of the project open now, with a collection's new entries chosen for a new link. */
export function openContributors(collectionId?: string): void {
  const opening = getState().snapshot?.workspaceKey;
  if (opening) setState({ modal: { kind: 'contributors', opening, ...(collectionId ? { collectionId } : {}) } });
}

/**
 * Opening a project in a folder other than the one its contributor links were kept for, as a moved project is: it says
 * so once, with the way to choose, since nothing writers send is taken in until then. A copy says nothing: the original
 * receives them.
 */
export function useMovedContributorsNotice(opening: string | undefined): void {
  useEffect(() => {
    if (!opening) return;
    let live = true;
    void Promise.resolve()
      .then(() => api.project.editorialContributors(opening, false))
      .then(
        (r) => {
          if (!live || !r?.ok || r.value?.state !== 'moved' || getState().snapshot?.workspaceKey !== opening) return;
          toast(
            'This project was moved, so what its writers send waits at the relay until you choose to receive it here.',
            'info',
            { label: 'Contributor links…', run: () => openContributors(), opening },
            true
          );
        },
        () => {}
      );
    return () => {
      live = false;
    };
  }, [opening]);
}

export function ContributorsDialog({ opening, collectionId }: { opening: string; collectionId?: string }) {
  const [view, setView] = useState<ContributorsView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(!!collectionId);
  const [fresh, setFresh] = useState<string | null>(null);
  const asking = useRef(false);
  /** A look asked for while another is under way: taken once that one ends, so what a change did is always seen. */
  const again = useRef(false);
  const close = () => setState({ modal: null });

  const load = useCallback(
    async (refresh: boolean) => {
      if (asking.current) {
        again.current = true;
        return;
      }
      asking.current = true;
      try {
        do {
          again.current = false;
          const r = await api.project
            .editorialContributors(opening, refresh)
            .catch((e: unknown) => ({ ok: false as const, message: (e as Error).message }));
          if (r.ok) {
            setView(r.value);
            setProblem(null);
          } else setProblem(r.message);
        } while (again.current);
      } finally {
        asking.current = false;
      }
    },
    [opening]
  );

  useEffect(() => {
    void load(true);
    const timer = window.setInterval(() => void load(true), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  /** Run one change, then look again. */
  const act = async <T,>(request: () => Promise<ContributorsResult<T>>): Promise<{ value: T } | null> => {
    setBusy(true);
    try {
      return await ask(request());
    } finally {
      setBusy(false);
      await load(true);
    }
  };

  const copy = async (link: Pick<ContributorLink, 'grantId' | 'generation' | 'name'>) => {
    if (await ask(api.project.editorialCopyLink(opening, { grantId: link.grantId, generation: link.generation })))
      toast(`Link copied. Send it to ${link.name} yourself: anyone with it can open it until it is claimed.`, 'success');
  };

  const title = 'Contributor links';
  if (!view)
    return (
      <Modal title={title} icon={<Link2 />} onClose={close}>
        {problem ? (
          <div className="contributors-problem" role="alert">
            <p>{problem}</p>
            <button type="button" className="btn" onClick={() => void load(true)}>
              Try again
            </button>
          </div>
        ) : (
          <div className="contributors-loading">
            <Spinner />
          </div>
        )}
      </Modal>
    );

  if (view.state === 'bound' && creating)
    return (
      <NewLinkForm
        opening={opening}
        host={view.host}
        room={view.room}
        collectionId={collectionId}
        onCancel={() => setCreating(false)}
        onCreated={async (ref, name) => {
          setCreating(false);
          setFresh(ref.grantId);
          await load(true);
          await copy({ ...ref, name });
        }}
      />
    );

  return (
    <Modal
      title={title}
      icon={<Link2 />}
      onClose={close}
      wide={view.state === 'bound'}
      busy={busy}
      footer={
        <>
          {view.state === 'bound' && (
            <button type="button" className="btn btn-ghost" onClick={() => void load(true)} disabled={busy}>
              <RefreshCw aria-hidden="true" /> Refresh
            </button>
          )}
          <span className="grow" />
          {view.state === 'moved' ? (
            <>
              <button type="button" className="btn" onClick={close} disabled={busy}>
                Keep paused
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void act(() => api.project.editorialRebind(opening))}
              >
                <FolderInput aria-hidden="true" /> Receive contributions here
              </button>
            </>
          ) : view.state === 'unenrolled' ? (
            <>
              <button type="button" className="btn" onClick={close} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !view.relay.ok}
                onClick={() => void act(() => api.project.editorialEnable(opening))}
              >
                Turn on contributor links
              </button>
            </>
          ) : view.state === 'bound' ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || view.room === 0}
              onClick={() => setCreating(true)}
              data-autofocus
            >
              <Plus aria-hidden="true" /> New link
            </button>
          ) : (
            <button type="button" className="btn" onClick={close}>
              Close
            </button>
          )}
        </>
      }
    >
      {view.state === 'read-only' && <p>{view.reason}</p>}
      {view.state === 'unenrolled' && (
        <div className="contributors-intro">
          <p>
            Give a writer a personal link to draft posts and pages in their browser, without an account. What they send is encrypted in
            their browser and waits for you to review it here.
          </p>
          <p className="muted">{CLOSED_COPY}</p>
          {view.relay.ok ? (
            <p className="muted">
              Links go through <code>{new URL(view.relay.url).host}</code>.
            </p>
          ) : (
            <p className="contributors-error" role="alert">
              {view.relay.message}
            </p>
          )}
        </div>
      )}
      {view.state === 'moved' && (
        <div className="contributors-intro">
          <p>
            This project’s contributor links are kept for the folder it was in before, <code>{view.boundDir}</code>. Nothing writers send is
            taken in here until you choose.
          </p>
          <p className="muted">
            Receive contributions here if you moved the project. Keep paused if this is a duplicate and the original is still in use.
          </p>
        </div>
      )}
      {view.state === 'copied' && (
        <p>
          This folder is a copy of the project. Its contributor links and what writers send stay with the original at{' '}
          <code>{view.boundDir}</code>.
        </p>
      )}
      {view.state === 'bound' && (
        <LinkList opening={opening} view={view} fresh={fresh} busy={busy} act={act} copy={copy} onNew={() => setCreating(true)} />
      )}
    </Modal>
  );
}

function LinkList({
  opening,
  view,
  fresh,
  busy,
  act,
  copy,
  onNew
}: {
  opening: string;
  view: Extract<ContributorsView, { state: 'bound' }>;
  fresh: string | null;
  busy: boolean;
  act: <T>(request: () => Promise<ContributorsResult<T>>) => Promise<{ value: T } | null>;
  copy: (link: ContributorLink) => Promise<void>;
  onNew: () => void;
}) {
  const authors = useStore((s) => s.snapshot?.state.authors?.authors);
  const live = view.links.filter((l) => l.state !== 'revoked' && l.state !== 'expired');
  const ended = view.links.filter((l) => l.state === 'revoked' || l.state === 'expired');
  return (
    <div className="contributors">
      {!view.provisioned && (
        <p className="contributors-note" role="status">
          Setting up this project’s mailbox at the relay. Links made now are registered as soon as it is ready.
        </p>
      )}
      {view.statusProblem && (
        <p className="contributors-note" role="status">
          {view.statusProblem}
        </p>
      )}
      {view.links.length === 0 ? (
        <div className="contributors-empty">
          <p>No links yet. Make one for each writer: a link is personal, and works in the first browser that opens it.</p>
          <button type="button" className="btn" onClick={onNew}>
            <Plus aria-hidden="true" /> New link
          </button>
        </div>
      ) : (
        <ul className="contributors-list">
          {[...live, ...ended].map((link) => (
            <LinkRow
              key={link.grantId}
              opening={opening}
              link={link}
              host={view.host}
              authorName={link.authorId ? (authors?.[link.authorId]?.name ?? null) : null}
              fresh={fresh === link.grantId}
              busy={busy}
              act={act}
              copy={copy}
            />
          ))}
        </ul>
      )}
      {view.room === 0 && <p className="muted">This project has as many links as it can keep.</p>}
      <p className="muted contributors-closed">{CLOSED_COPY}</p>
    </div>
  );
}

function LinkRow({
  opening,
  link,
  host,
  authorName,
  fresh,
  busy,
  act,
  copy
}: {
  opening: string;
  link: ContributorLink;
  host: ContributorHost | null;
  authorName: string | null;
  fresh: boolean;
  busy: boolean;
  act: <T>(request: () => Promise<ContributorsResult<T>>) => Promise<{ value: T } | null>;
  copy: (link: ContributorLink) => Promise<void>;
}) {
  const ref = { grantId: link.grantId, generation: link.generation };
  const state = STATE_WORDS[link.state];
  const ended = link.state === 'revoked' || link.state === 'expired';
  const trusted = link.role !== 'contributor' && !ended;
  const setTrust = (trust: TrustInput) => void act(() => api.project.editorialSetTrust(opening, ref, trust));
  const reissue = async () => {
    const ok = await confirmDialog({
      title: `Give ${link.name} a fresh link?`,
      body: `The link they have now stops working, and anything they have not sent from it stays in that browser. The new link gives them the same things to write, read from the project as it is now, for ${link.days === 1 ? '1 day' : `${link.days} days`}.${link.role !== 'contributor' ? ' Their work is reviewed before it is applied again until you turn Auto-accept back on.' : ''}`,
      confirmLabel: 'Make a fresh link'
    });
    if (!ok) return;
    const next = await act(() => api.project.editorialReissue(opening, ref));
    if (next) await copy({ ...link, ...next.value });
  };
  const revoke = async () => {
    const ok = await confirmDialog({
      title: `Revoke ${link.name}’s link?`,
      body: 'It stops working at once: nothing more is taken from it, and what it sent and you have not reviewed yet is never applied on its own.',
      confirmLabel: 'Revoke link',
      danger: true
    });
    if (ok) await act(() => api.project.editorialRevoke(opening, ref));
  };
  return (
    <li className={`contributors-row${fresh ? ' fresh' : ''}${ended ? ' ended' : ''}`}>
      <div className="contributors-head">
        <strong className="contributors-name">{link.name}</strong>
        <span className="badge">{ROLE_LABELS[link.role]}</span>
        <span className={`badge ${state.tone}`}>{link.revokePending ? 'Revoked, telling the relay' : state.label}</span>
        <span className="grow" />
        {link.copyable && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void copy(link)}>
            <Copy aria-hidden="true" /> Copy link
          </button>
        )}
        {link.state !== 'pending' && !link.revokePending && (
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void reissue()}>
            <RefreshCw aria-hidden="true" /> Fresh link
          </button>
        )}
        {!ended && (
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void revoke()}>
            <UserX aria-hidden="true" /> Revoke
          </button>
        )}
      </div>
      <ul className="contributors-assignments">
        {link.assignments.map((a, i) => (
          <li key={i}>{a.title}</li>
        ))}
      </ul>
      <Facts className="muted">
        {ended ? (link.state === 'expired' ? `Ended ${day(link.expiresAt)}` : '') : `Works until ${day(link.expiresAt)}`}
        {link.allowAttachments ? 'Takes photos' : 'No photos'}
        {authorName ? `Credited to ${authorName}` : ''}
      </Facts>
      {link.state === 'unclaimed' && !link.copyable && (
        <p className="muted small">Its link was shown when it was made. To send it again, make a fresh link.</p>
      )}
      {trusted && (
        <div className="contributors-trust">
          <Segmented
            radio
            value={link.policy.autoAccept ? 'auto' : 'review'}
            options={[
              { value: 'review', label: 'Review before applying' },
              { value: 'auto', label: 'Auto-accept' }
            ]}
            onChange={(v) => setTrust({ autoAccept: v === 'auto', autoDeploy: v === 'auto' ? link.policy.autoDeploy : null })}
          />
          {host && link.policy.autoAccept && (
            <SwitchRow
              checked={!!link.policy.autoDeploy}
              disabled={busy}
              label={`Auto-deploy to ${host.label} when the site has no other changes`}
              hint="Only when what is live is exactly what Builder last published. Otherwise it waits for your next publish."
              onChange={(on) => setTrust({ autoAccept: true, autoDeploy: on ? host.bindingId : null })}
            />
          )}
        </div>
      )}
    </li>
  );
}

/** What a target is called in the form's list. */
function targetLabel(t: InviteTarget, targets: ContributorTargets): string {
  switch (t.kind) {
    case 'collection':
      return `New entries in ${targets.collections.find((c) => c.id === t.collectionId)?.name ?? t.collectionId}`;
    case 'entry': {
      const c = targets.collections.find((x) => x.id === t.collectionId);
      return `Revise “${c?.entries.find((e) => e.id === t.entryId)?.title ?? t.entryId}” in ${c?.name ?? t.collectionId}`;
    }
    case 'new-page':
      return `A new page: ${t.title}`;
    case 'prose-page':
      return `The text of ${targets.prosePages.find((p) => p.id === t.pageId)?.title ?? t.pageId}`;
    case 'page-copy':
      return `The copy of ${targets.copyPages.find((p) => p.id === t.pageId)?.title ?? t.pageId}`;
  }
}

const NEW_PAGE = 'new-page';

function NewLinkForm({
  opening,
  host,
  room,
  collectionId,
  onCancel,
  onCreated
}: {
  opening: string;
  host: ContributorHost | null;
  room: number;
  collectionId?: string;
  onCancel: () => void;
  onCreated: (ref: { grantId: string; generation: number }, name: string) => Promise<void>;
}) {
  const uid = useId();
  const [targets, setTargets] = useState<ContributorTargets | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [role, setRole] = useState<GrantRole>('contributor');
  const [chosen, setChosen] = useState<InviteTarget[]>([]);
  const [adding, setAdding] = useState('');
  const [pageTitle, setPageTitle] = useState('');
  const [authorId, setAuthorId] = useState('');
  const [days, setDays] = useState<InviteWindow>(DEFAULT_INVITE_WINDOW);
  const [photos, setPhotos] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [autoAccept, setAutoAccept] = useState(false);
  const [autoDeploy, setAutoDeploy] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void api.project
      .editorialTargets(opening)
      .catch((e: unknown) => ({ ok: false as const, message: (e as Error).message }))
      .then((r) => {
        if (!live) return;
        if (!r.ok) return setProblem(r.message);
        setTargets(r.value);
        if (collectionId && r.value.collections.some((c) => c.id === collectionId)) setChosen([{ kind: 'collection', collectionId }]);
      });
    return () => {
      live = false;
    };
  }, [opening, collectionId]);

  const key = (t: InviteTarget) => JSON.stringify(t);
  const add = (value: string) => {
    setAdding('');
    if (!value || value === NEW_PAGE) return setAdding(value);
    const t = JSON.parse(value) as InviteTarget;
    if (!chosen.some((c) => key(c) === key(t))) setChosen([...chosen, t]);
  };
  const addPage = () => {
    const title = pageTitle.trim();
    if (!title) return;
    const t: InviteTarget = { kind: 'new-page', title };
    if (!chosen.some((c) => key(c) === key(t))) setChosen([...chosen, t]);
    setPageTitle('');
    setAdding('');
  };

  const trusted = role !== 'contributor';
  const ready = !!name.trim() && chosen.length > 0 && room > 0 && !busy;
  const create = async () => {
    if (!ready) return;
    setBusy(true);
    const ref = await ask(
      api.project.editorialIssue(opening, {
        name: name.trim(),
        role,
        authorId: authorId || null,
        days,
        allowAttachments: photos,
        targets: chosen,
        instructions,
        trust: { autoAccept: trusted && autoAccept, autoDeploy: trusted && autoAccept && autoDeploy && host ? host.bindingId : null }
      })
    );
    setBusy(false);
    if (ref) await onCreated(ref.value, name.trim());
  };

  const offered = (t: InviteTarget) => !chosen.some((c) => key(c) === key(t));
  return (
    <Modal
      title="New contributor link"
      icon={<Link2 />}
      onClose={onCancel}
      closeLabel="Back"
      wide
      busy={busy}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void create()} disabled={!ready}>
            {busy ? <Spinner decorative /> : <Link2 aria-hidden="true" />} Make link and copy it
          </button>
        </>
      }
    >
      {problem ? (
        <p className="contributors-error" role="alert">
          {problem}
        </p>
      ) : !targets ? (
        <div className="contributors-loading">
          <Spinner />
        </div>
      ) : (
        <div className="contributors-form">
          <Field label="Who it is for" controlId={`${uid}-name`} hint="Only you see this name.">
            <input
              id={`${uid}-name`}
              className="input"
              value={name}
              maxLength={200}
              placeholder="Sam Rivers"
              onChange={(e) => setName(e.target.value)}
              data-autofocus
            />
          </Field>
          <Field label="Role" hint={ROLE_HINTS[role]}>
            <Segmented
              radio
              full
              value={role}
              options={(['contributor', 'author', 'editor'] as const).map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
              onChange={(r) => {
                setRole(r);
                if (r === 'contributor') setAutoAccept(false);
              }}
            />
          </Field>
          <Field label="What they can write" controlId={`${uid}-add`}>
            {chosen.length > 0 && (
              <ul className="contributors-chosen">
                {chosen.map((t) => (
                  <li key={key(t)}>
                    <span>{targetLabel(t, targets)}</span>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      aria-label={`Remove ${targetLabel(t, targets)}`}
                      onClick={() => setChosen(chosen.filter((c) => key(c) !== key(t)))}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <select id={`${uid}-add`} className="select" value={adding} onChange={(e) => add(e.target.value)}>
              <option value="">{chosen.length ? 'Add something else…' : 'Choose what they can write…'}</option>
              {targets.collections.length > 0 && (
                <optgroup label="New entries">
                  {targets.collections.map((c) => {
                    const t: InviteTarget = { kind: 'collection', collectionId: c.id };
                    return offered(t) ? (
                      <option key={c.id} value={key(t)}>
                        New entries in {c.name}
                      </option>
                    ) : null;
                  })}
                </optgroup>
              )}
              {targets.collections
                .filter((c) => c.entries.length)
                .map((c) => (
                  <optgroup key={c.id} label={`Revise an entry in ${c.name}`}>
                    {c.entries.map((e) => {
                      const t: InviteTarget = { kind: 'entry', collectionId: c.id, entryId: e.id };
                      return offered(t) ? (
                        <option key={e.id} value={key(t)}>
                          {e.title}
                        </option>
                      ) : null;
                    })}
                  </optgroup>
                ))}
              <optgroup label="Pages">
                <option value={NEW_PAGE}>A new page, such as a privacy policy…</option>
                {targets.prosePages.map((p) => {
                  const t: InviteTarget = { kind: 'prose-page', pageId: p.id };
                  return offered(t) ? (
                    <option key={`prose-${p.id}`} value={key(t)}>
                      The text of {p.title}
                    </option>
                  ) : null;
                })}
                {targets.copyPages.map((p) => {
                  const t: InviteTarget = { kind: 'page-copy', pageId: p.id };
                  return offered(t) ? (
                    <option key={`copy-${p.id}`} value={key(t)}>
                      The copy of {p.title}, field by field
                    </option>
                  ) : null;
                })}
              </optgroup>
            </select>
            {adding === NEW_PAGE && (
              <div className="contributors-new-page">
                <input
                  className="input"
                  aria-label="The new page’s title"
                  placeholder="Privacy policy"
                  value={pageTitle}
                  maxLength={200}
                  autoFocus
                  onChange={(e) => setPageTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addPage();
                    }
                  }}
                />
                <button type="button" className="btn" disabled={!pageTitle.trim()} onClick={addPage}>
                  Add page
                </button>
              </div>
            )}
          </Field>
          <Field label="Note for the writer" controlId={`${uid}-note`} hint="Shown with each thing they write. Optional.">
            <textarea
              id={`${uid}-note`}
              className="textarea"
              rows={2}
              value={instructions}
              maxLength={20_000}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </Field>
          <Field
            label="Credit their posts to"
            controlId={`${uid}-author`}
            hint={
              targets.authors.length
                ? 'A site author from Content’s author directory.'
                : 'The site has no authors yet. Add them in Content.'
            }
          >
            <select id={`${uid}-author`} className="select" value={authorId} onChange={(e) => setAuthorId(e.target.value)}>
              <option value="">No author</option>
              {targets.authors.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Link works for"
            hint="A link not opened within a day stops working. Once opened, it lasts until then, and 30 days at most."
          >
            <Segmented
              radio
              full
              value={String(days)}
              options={INVITE_WINDOWS.map((d) => ({ value: String(d), label: WINDOW_LABELS[d] }))}
              onChange={(v) => setDays(Number(v) as InviteWindow)}
            />
          </Field>
          <SwitchRow
            checked={photos}
            onChange={setPhotos}
            label="Let them attach photos"
            hint="Up to 8 JPEG, PNG or WebP photos each time they send something. Photos are checked and cleaned before you see them."
          />
          {trusted && (
            <Field
              label="Their work"
              hint={
                autoAccept
                  ? 'Applied as soon as Builder receives it, when nothing else changed the same place. Anything else waits for your review.'
                  : 'Waits for you to review it.'
              }
            >
              <Segmented
                radio
                full
                value={autoAccept ? 'auto' : 'review'}
                options={[
                  { value: 'review', label: 'Review before applying' },
                  { value: 'auto', label: 'Auto-accept' }
                ]}
                onChange={(v) => {
                  setAutoAccept(v === 'auto');
                  if (v !== 'auto') setAutoDeploy(false);
                }}
              />
            </Field>
          )}
          {trusted && autoAccept && host && (
            <SwitchRow
              checked={autoDeploy}
              onChange={setAutoDeploy}
              label={`Auto-deploy to ${host.label} when the site has no other changes`}
              hint="Only when what is live is exactly what Builder last published. Otherwise it waits for your next publish."
            />
          )}
          {trusted && <p className="muted small">{CLOSED_COPY}</p>}
        </div>
      )}
    </Modal>
  );
}
