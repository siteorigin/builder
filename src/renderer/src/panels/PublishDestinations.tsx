/**
 * Named destinations (#4559), in the Publish dialog under Production's target and its checks: places other than
 * Production, the live site, that the website is published to, such as Staging, QA or Client Review. With none yet, the
 * offer is a quiet fold to set up a test site, so a first publish never reads it as a step it needs, and it stays out
 * of the way while a publish is under way. Up to ten, each added with a name (the first offered
 * as Staging) and where it goes: an alias on Production's own static target, which never changes what the live site
 * serves, or a target of its own on a connected account. Each is renamed, removed (nothing is deleted at the host) and
 * published on its own, with its own address and time of its last publish.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import {
  HOSTING_PROVIDER_LABELS,
  hostingCan,
  hostingKindNoun,
  isCloudHostingProvider,
  type CloudHostingProviderId,
  type HostingBinding,
  type HostingConnection,
  type HostingPublishMode,
  type HostingSite
} from '@shared/hosting';
import {
  aliasAddress,
  DEFAULT_DESTINATION_NAME,
  destinationAliasProblem,
  destinationNameProblem,
  hostingAliasable,
  hostingAliasMax,
  HOSTING_DESTINATIONS_MAX,
  HOSTING_DESTINATION_NAME_MAX,
  suggestedAlias,
  type HostingDestination,
  type HostingDestinationChange
} from '@shared/hosting-destinations';
import type { PublishDestinationStatus } from '@shared/api';
import { api, useStore } from '../store';
import { publishToDestination, cancelDestinationRun } from '../lib/destination-run';
import { publishedDay } from '../lib/publish-state';
import { Disclosure } from '../components/Disclosure';
import { ignoreHeldKey } from '../components/ui';
import { HostProblem } from './HostPanelParts';

/** Where a destination publishes, as the list says it. */
export function destinationWhere(d: HostingDestination): string {
  const t = d.target;
  const host = HOSTING_PROVIDER_LABELS[t.provider];
  return t.via === 'alias'
    ? t.provider === 'netlify'
      ? `${aliasAddress({ provider: t.provider, siteName: t.siteName, alias: t.alias })}, an alias of ${t.siteName} on ${host}`
      : `${aliasAddress({ provider: t.provider, siteName: t.siteName, alias: t.alias })} on ${host}`
    : `${t.siteName}, a ${hostingKindNoun(t.kind)} of its own on ${host}${t.accountName ? ` (${t.accountName})` : ''}`;
}

/** What a destination's last publish says of it, as the list shows it. */
function stateText(row: PublishDestinationStatus | undefined, receipt: HostingDestination['receipt']): string {
  // No status without a Production target: its own receipt says when it was last published.
  if (!row) return receipt ? `Last published ${publishedDay(receipt.publishedAt)}` : 'Not published yet';
  if (row.state === 'never') return 'Not published yet';
  const when = row.publishedAt ? publishedDay(row.publishedAt) : '';
  if (row.state === 'live') return when ? `Up to date, published ${when}` : 'Up to date';
  return when ? `Has edits that aren’t published to it yet, last published ${when}` : 'Has edits that aren’t published to it yet';
}

type Where = 'alias' | 'site';

export function PublishDestinations({
  binding,
  mode,
  connections,
  disabled,
  uploading
}: {
  /** Production's target the way the website goes out now, if one is chosen. */
  binding: HostingBinding | null;
  mode: HostingPublishMode;
  connections: readonly HostingConnection[] | null;
  /** Nothing can be changed or published now (read-only, a publish under way, the target changing). */
  disabled: boolean;
  /** Production is being published: the offer to add a first destination waits until it is done. */
  uploading?: boolean;
}) {
  const ids = useId();
  const [list, setList] = useState<HostingDestination[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  // Add destination, which the form takes the place of: focus goes back to it once the form closes.
  const addRef = useRef<HTMLButtonElement>(null);
  const [refocusAdd, setRefocusAdd] = useState(false);
  useEffect(() => {
    if (!refocusAdd || adding) return;
    setRefocusAdd(false);
    addRef.current?.focus();
  }, [refocusAdd, adding]);
  const closeForm = () => (setAdding(false), setRefocusAdd(true));
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  // Rename and Remove each put an inline control in place of what was pressed: focus goes into it as it opens (the name
  // field selected, or Keep, the safe answer), and back to what opened it once it closes, or to the nearest row left
  // when the destination is gone, or to Add destination when none is. Never onto the page.
  const listRef = useRef<HTMLUListElement>(null);
  const [focusAsk, setFocusAsk] = useState<{ id: string; act: 'name' | 'keep' | 'rename' | 'remove'; at: number } | null>(null);
  useEffect(() => {
    if (!focusAsk) return;
    setFocusAsk(null);
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-destination]') ?? [])];
    const item = items.find((el) => el.dataset.destination === focusAsk.id);
    if (focusAsk.act === 'name') {
      const input = item?.querySelector<HTMLInputElement>('.publish-destination-rename input');
      input?.focus();
      input?.select();
      return;
    }
    const near = item ?? items[Math.min(focusAsk.at, items.length - 1)];
    const target =
      (item && item.querySelector<HTMLElement>(`[data-act="${focusAsk.act}"]`)) ??
      near?.querySelector<HTMLElement>('.publish-destination-actions button') ??
      addRef.current;
    target?.focus();
    // The last one removed folds the list away into Set up a test site: its summary takes focus then.
    if (target && document.activeElement !== target) target.closest('details')?.querySelector<HTMLElement>('summary')?.focus();
  }, [focusAsk]);
  const rows = useStore((s) => s.snapshot?.publishStatus?.destinations);
  const run = useStore((s) => s.destinationRun);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  // Read again when a destination's own status changes (published, added or removed elsewhere), not at every edit.
  const rowsKey = (rows ?? []).map((r) => `${r.id}:${r.name}:${r.publishedAt ?? ''}`).join(',');

  // Each read and change is numbered: an answer for an earlier one than the last asked never replaces what a later one said.
  const asked = useRef(0);
  useEffect(() => {
    const n = ++asked.current;
    void api.project
      .hostingDestinations()
      .then((r) => {
        if (n !== asked.current) return;
        if (r.ok) {
          setList(r.destinations);
          setProblem(null);
        } else setProblem(r.message);
      })
      .catch(() => n === asked.current && setProblem('The destinations couldn’t be read.'));
  }, [opening, rowsKey, run?.busy]);

  const change = async (c: HostingDestinationChange): Promise<boolean> => {
    setSaving(true);
    setProblem(null);
    try {
      const r = await api.project.hostingChangeDestination(c);
      if (!r.ok) {
        setProblem(r.message);
        return false;
      }
      // What the change wrote is the list as it is now: any read still under way was started before it.
      asked.current++;
      setList(r.destinations);
      setProblem(null);
      return true;
    } catch {
      setProblem('The destinations couldn’t be changed.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const off = disabled || saving || !!run?.busy;
  const full = !!list && list.length >= HOSTING_DESTINATIONS_MAX;
  const byId = new Map((rows ?? []).map((r) => [r.id, r]));
  // None yet: the offer folds away, and isn't made until the list is read or while Production is being published.
  const none = !list || list.length === 0;
  if (none && !adding && !problem && (!list || uploading)) return null;

  // With none yet, the fold is named for what it sets up, so it says what Production and Staging are.
  const about = none ? (
    <p className="faint">
      A test site is the website published somewhere other than Production, your live site, so it can be checked first. Name it Staging,
      say, or Client Review. Publishing to it never changes Production.
    </p>
  ) : (
    <p className="faint">
      Publish the website somewhere other than Production first, such as Staging or Client Review. Production, the live site, isn’t changed
      by it.
    </p>
  );
  const body = (
    <>
      {list && list.length > 0 && (
        <ul className="publish-destinations-list" ref={listRef}>
          {list.map((d, at) => {
            const row = byId.get(d.id);
            const mine = run && run.destinationId === d.id ? run : null;
            // The address this publish just made comes first, as the toolbar's Publish menu has it: a publish whose
            // record couldn't be saved still leaves the new site reachable beside its warning.
            const url = (mine?.outcome?.kind === 'published' && mine.outcome.url) || row?.url || d.receipt?.url;
            return (
              <li key={d.id} className="publish-destination" data-testid="publish-destination" data-destination={d.id}>
                {renaming?.id === d.id ? (
                  <form
                    className="publish-destination-rename"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (off) return;
                      void change({ kind: 'rename', id: d.id, name: renaming.name }).then(
                        (ok) => ok && (setRenaming(null), setFocusAsk({ id: d.id, act: 'rename', at }))
                      );
                    }}
                  >
                    <label className="sr-only" htmlFor={`${ids}-rename-${d.id}`}>
                      New name for {d.name}
                    </label>
                    <input
                      id={`${ids}-rename-${d.id}`}
                      className="input"
                      autoComplete="off"
                      maxLength={HOSTING_DESTINATION_NAME_MAX}
                      value={renaming.name}
                      onChange={(e) => setRenaming({ id: d.id, name: e.target.value })}
                    />
                    <button type="submit" className="btn btn-sm" aria-disabled={off || undefined}>
                      Save
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => (setRenaming(null), setFocusAsk({ id: d.id, act: 'rename', at }))}
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <strong className="publish-destination-name">{d.name}</strong>
                )}
                <span className="publish-destination-where faint">{destinationWhere(d)}</span>
                <span
                  className="publish-destination-state"
                  data-testid="publish-destination-state"
                  role={mine?.outcome?.kind === 'failed' ? 'alert' : 'status'}
                >
                  {mine?.busy
                    ? mine.stopping
                      ? 'Canceling the publish…'
                      : 'Publishing…'
                    : mine?.outcome?.kind === 'failed' || mine?.outcome?.kind === 'cancelled'
                      ? mine.outcome.message
                      : mine?.outcome?.kind === 'published' && !mine.outcome.receiptSaved
                        ? `${d.name} has the website, but the project couldn’t record it, so it may show changes as not published there.`
                        : stateText(row, d.receipt)}
                </span>
                {url && (
                  <span className="publish-receipt-url">
                    <bdi dir="ltr">{url}</bdi>
                  </span>
                )}
                {removing === d.id ? (
                  <span className="publish-destination-actions" role="group" aria-label={`Remove ${d.name}`}>
                    <span className="faint">
                      Remove {d.name}? Nothing is deleted at {HOSTING_PROVIDER_LABELS[d.target.provider]}.
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      aria-disabled={off || undefined}
                      onClick={() =>
                        !off &&
                        void change({ kind: 'remove', id: d.id }).then(
                          (ok) => ok && (setRemoving(null), setFocusAsk({ id: d.id, act: 'remove', at }))
                        )
                      }
                      {...ignoreHeldKey}
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-act="keep"
                      onClick={() => (setRemoving(null), setFocusAsk({ id: d.id, act: 'remove', at }))}
                    >
                      Keep
                    </button>
                  </span>
                ) : (
                  <span className="publish-destination-actions">
                    {mine?.busy ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={mine.finalizing || mine.stopping}
                        aria-label={`Cancel publishing to ${d.name}`}
                        onClick={cancelDestinationRun}
                        {...ignoreHeldKey}
                      >
                        Cancel publish
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid="publish-destination-go"
                        aria-disabled={off || undefined}
                        onClick={() => !off && void publishToDestination(d.id, d.name)}
                        {...ignoreHeldKey}
                      >
                        Publish to {d.name}
                      </button>
                    )}
                    {url && (
                      <button type="button" className="btn btn-sm" onClick={() => void api.app.openExternal(url)}>
                        <ExternalLink size={13} aria-hidden /> Open {d.name}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-disabled={off || undefined}
                      aria-label={`Rename ${d.name}`}
                      data-act="rename"
                      onClick={() => !off && (setRenaming({ id: d.id, name: d.name }), setFocusAsk({ id: d.id, act: 'name', at }))}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-disabled={off || undefined}
                      aria-label={`Remove ${d.name}`}
                      data-act="remove"
                      onClick={() => !off && (setRemoving(d.id), setFocusAsk({ id: d.id, act: 'keep', at }))}
                    >
                      Remove
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {adding && list ? (
        <AddDestination
          binding={binding}
          mode={mode}
          connections={connections}
          names={list.map((d) => d.name)}
          first={list.length === 0}
          disabled={off}
          onCancel={closeForm}
          onAdd={(c) => void change(c).then((ok) => ok && closeForm())}
        />
      ) : full ? (
        <p className="faint" data-testid="publish-destinations-full">
          A project has at most {HOSTING_DESTINATIONS_MAX} destinations. Remove one to add another.
        </p>
      ) : (
        <div>
          <button
            ref={addRef}
            type="button"
            className="btn"
            data-testid="publish-destination-add"
            aria-disabled={off || !list || undefined}
            onClick={() => !off && list && setAdding(true)}
          >
            Add destination
          </button>
        </div>
      )}
      {problem && (
        <p className="scope-note danger" role="alert" data-testid="publish-destinations-problem">
          {problem}
        </p>
      )}
    </>
  );

  if (none)
    return (
      <Disclosure className="publish-destinations is-none" summary="Set up a test site" testId="publish-destinations">
        <div className="publish-destinations-body">
          {about}
          {body}
        </div>
      </Disclosure>
    );
  return (
    <section className="publish-destinations" data-testid="publish-destinations" aria-labelledby={`${ids}-title`}>
      <h3 id={`${ids}-title`} className="publish-destinations-title">
        Destinations
      </h3>
      {about}
      {body}
    </section>
  );
}

/** The form a destination is added with: its name, and where it goes. */
function AddDestination({
  binding,
  mode,
  connections,
  names,
  first,
  disabled,
  onCancel,
  onAdd
}: {
  binding: HostingBinding | null;
  mode: HostingPublishMode;
  connections: readonly HostingConnection[] | null;
  names: string[];
  first: boolean;
  disabled: boolean;
  onCancel(): void;
  onAdd(c: HostingDestinationChange): void;
}) {
  const ids = useId();
  const aliasOn =
    binding && isCloudHostingProvider(binding.provider) && hostingAliasable(binding.provider, binding.kind, mode)
      ? (binding as HostingBinding & { provider: CloudHostingProviderId })
      : null;
  const [name, setName] = useState(first ? DEFAULT_DESTINATION_NAME : '');
  const [where, setWhere] = useState<Where>(aliasOn ? 'alias' : 'site');
  // An alias chosen while Production could take one stops being a choice once it can't (Site with server chosen, or a
  // Production that has none): the form moves to a site of its own rather than keep an Add that does nothing.
  useEffect(() => {
    if (where === 'alias' && !aliasOn) setWhere('site');
  }, [where, aliasOn]);
  const [alias, setAlias] = useState<string | null>(null);
  const shownAlias = aliasOn ? (alias ?? suggestedAlias(name, aliasOn.provider)) : '';
  // Every connected cloud account, by connection: a target of its own is listed from one of them.
  const accounts = useMemo(
    () =>
      (connections ?? []).flatMap((c) =>
        c.available && isCloudHostingProvider(c.provider)
          ? c.accounts.map((a) => ({
              provider: c.provider as CloudHostingProviderId,
              connectionId: a.id,
              name: a.name,
              caps: c.capabilities
            }))
          : []
      ),
    [connections]
  );
  const [account, setAccount] = useState(accounts[0]?.connectionId ?? '');
  const chosen = accounts.find((a) => a.connectionId === account) ?? null;
  const [sites, setSites] = useState<HostingSite[] | null>(null);
  const [siteKey, setSiteKey] = useState('');
  const [listProblem, setListProblem] = useState<string | null>(null);
  // Check again, after the account's sites couldn't be listed or none could take the website.
  const [listTry, setListTry] = useState(0);
  const rechecked = useRef(false);
  const checkAgain = () => ((rechecked.current = true), setListTry((n) => n + 1));
  // The form takes the place of Add destination: focus comes to its first field.
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
  }, []);
  useEffect(() => {
    if (where !== 'site' || !chosen) return;
    let live = true;
    setSites(null);
    setSiteKey('');
    setListProblem(null);
    void api.project
      .hostingListSites(chosen.provider, chosen.connectionId)
      .then((r) => {
        if (!live) return;
        if (!r.ok) return setListProblem(r.message);
        const usable = r.sites.filter(
          (s) =>
            hostingCan(chosen.caps, s.kind, mode) &&
            // Production's own, whichever account listed it.
            // A Cloudflare project or Worker is named within its account; a Netlify site or Vercel project by its own ID.
            !(
              binding &&
              binding.provider === chosen.provider &&
              s.id === binding.siteId &&
              s.kind === binding.kind &&
              (chosen.provider !== 'cloudflare' || s.accountId === binding.accountId)
            )
        );
        setSites(usable);
      })
      .catch(() => live && setListProblem('The sites couldn’t be listed.'));
    return () => void (live = false);
  }, [where, chosen?.connectionId, mode, listTry]); // eslint-disable-line react-hooks/exhaustive-deps
  // Check again goes as the sites are listed: once they are, focus goes to the site to choose, or to Check again if
  // there is still none, never onto the page.
  useEffect(() => {
    if (!rechecked.current || (!sites && !listProblem)) return;
    rechecked.current = false;
    const at = document.activeElement;
    if (at && at !== document.body && (at as HTMLElement).isConnected) return;
    (document.getElementById(`${ids}-site`) ?? document.getElementById(`${ids}-recheck`))?.focus();
  }, [sites, listProblem]); // eslint-disable-line react-hooks/exhaustive-deps
  const nameProblem = destinationNameProblem(name, names);
  const aliasProblem = where === 'alias' && aliasOn ? destinationAliasProblem(shownAlias, aliasOn.provider, aliasOn.siteName) : null;
  const site = sites?.find((s) => `${s.accountId}/${s.kind}/${s.id}` === siteKey) ?? null;
  // A site of its own is offered only once there is one to choose: with no account, none that can take the website, or
  // the list unread, the form says what to do instead and offers no Add.
  const listing = where === 'site' && !!chosen && !sites && !listProblem;
  const nowhere = where === 'site' && (!chosen || !!listProblem || (!!sites && sites.length === 0));
  const [tried, setTried] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (listing || nowhere) return;
    setTried(true);
    const first = nameProblem ? 'name' : where === 'alias' ? (aliasProblem ? 'alias' : null) : !site ? 'site' : null;
    if (first) requestAnimationFrame(() => document.getElementById(`${ids}-${first}`)?.focus());
    if (disabled || nameProblem) return;
    if (where === 'alias') {
      if (!aliasOn || aliasProblem) return;
      onAdd({ kind: 'add', name, target: { via: 'alias', bindingId: aliasOn.id, alias: shownAlias } });
    } else {
      if (!chosen || !site) return;
      onAdd({
        kind: 'add',
        name,
        target: {
          via: 'site',
          connectionId: chosen.connectionId,
          provider: chosen.provider,
          accountId: site.accountId,
          kind: site.kind,
          siteId: site.id
        }
      });
    }
  };
  return (
    <form className="publish-destination-add" data-testid="publish-destination-form" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor={`${ids}-name`}>Name</label>
        <input
          ref={nameRef}
          id={`${ids}-name`}
          className="input"
          autoComplete="off"
          maxLength={HOSTING_DESTINATION_NAME_MAX}
          value={name}
          aria-invalid={(tried && !!nameProblem) || undefined}
          aria-describedby={tried && nameProblem ? `${ids}-name-problem` : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        {tried && nameProblem && <HostProblem id={`${ids}-name-problem`}>{nameProblem}</HostProblem>}
      </div>
      <fieldset className="field publish-destination-where-choice">
        <legend>Where it publishes</legend>
        {aliasOn && (
          <label>
            <input type="radio" name={`${ids}-where`} checked={where === 'alias'} onChange={() => setWhere('alias')} /> An alias of{' '}
            {aliasOn.siteName} on {HOSTING_PROVIDER_LABELS[aliasOn.provider]}, at an address of its own
          </label>
        )}
        <label>
          <input type="radio" name={`${ids}-where`} checked={where === 'site'} onChange={() => setWhere('site')} /> Another{' '}
          {mode === 'full' ? 'target' : 'site'} on a connected account
        </label>
      </fieldset>
      {where === 'alias' && aliasOn && (
        <div className="field">
          <label htmlFor={`${ids}-alias`}>Alias</label>
          <input
            id={`${ids}-alias`}
            className="input"
            autoComplete="off"
            spellCheck={false}
            maxLength={hostingAliasMax(aliasOn.provider)}
            value={shownAlias}
            aria-invalid={(tried && !!aliasProblem) || undefined}
            aria-describedby={`${ids}-alias-at${tried && aliasProblem ? ` ${ids}-alias-problem` : ''}`}
            onChange={(e) => setAlias(e.target.value.toLowerCase())}
          />
          <span className="faint" id={`${ids}-alias-at`}>
            {shownAlias
              ? aliasOn.provider === 'netlify'
                ? `Published at ${aliasAddress({ provider: aliasOn.provider, siteName: aliasOn.siteName, alias: shownAlias })}`
                : `Published at ${aliasAddress({ provider: aliasOn.provider, siteName: aliasOn.siteName, alias: shownAlias })}. Cloudflare gives its address once it is published.`
              : ''}
          </span>
          {tried && aliasProblem && <HostProblem id={`${ids}-alias-problem`}>{aliasProblem}</HostProblem>}
        </div>
      )}
      {where === 'site' &&
        (accounts.length === 0 ? (
          <p className="faint">Connect an account at Cloudflare, Netlify or Vercel above to publish to a site of its own.</p>
        ) : (
          <>
            <div className="field">
              <label htmlFor={`${ids}-account`}>Account</label>
              <select id={`${ids}-account`} className="select" value={account} onChange={(e) => setAccount(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.connectionId} value={a.connectionId}>
                    {HOSTING_PROVIDER_LABELS[a.provider]} ({a.name})
                  </option>
                ))}
              </select>
            </div>
            {listProblem ? (
              <div className="field" data-testid="publish-destination-list-failed">
                <HostProblem>{listProblem}</HostProblem>
                <span>
                  <button type="button" id={`${ids}-recheck`} className="btn btn-sm" onClick={checkAgain}>
                    Check again
                  </button>
                </span>
              </div>
            ) : sites && sites.length === 0 ? (
              // Made at the host itself, never with Create site above: that one becomes Production, which a test site
              // can't share.
              <div className="field" data-testid="publish-destination-no-sites">
                <p className="faint">
                  No other {mode === 'full' ? 'target' : 'site'} on this account can take this website yet. Create a separate one at{' '}
                  {chosen ? HOSTING_PROVIDER_LABELS[chosen.provider] : 'the host'}, then check again
                  {accounts.length > 1 ? ', or choose another account' : ', or connect another account'}.
                </p>
                <span>
                  <button type="button" id={`${ids}-recheck`} className="btn btn-sm" onClick={checkAgain}>
                    Check again
                  </button>
                </span>
              </div>
            ) : (
              <div className="field">
                <label htmlFor={`${ids}-site`}>Site</label>
                <select
                  id={`${ids}-site`}
                  className="select"
                  value={siteKey}
                  disabled={!sites}
                  aria-invalid={(tried && !site) || undefined}
                  aria-describedby={`${ids}-site-said`}
                  onChange={(e) => setSiteKey(e.target.value)}
                >
                  <option value="">{sites ? 'Choose a site' : 'Listing sites…'}</option>
                  {(sites ?? []).map((s) => (
                    <option key={`${s.accountId}/${s.kind}/${s.id}`} value={`${s.accountId}/${s.kind}/${s.id}`}>
                      {s.name} ({hostingKindNoun(s.kind)})
                    </option>
                  ))}
                </select>
                {tried && !site ? (
                  <HostProblem id={`${ids}-site-said`}>Choose the site it publishes to.</HostProblem>
                ) : (
                  <span id={`${ids}-site-said`} className="faint">
                    {site ? `Publishing ${name.trim() || 'the destination'} there replaces what ${site.name} serves now.` : ''}
                  </span>
                )}
              </div>
            )}
          </>
        ))}
      <div className="publish-destination-actions">
        {!nowhere && (
          <button
            type="submit"
            className="btn btn-primary"
            aria-disabled={disabled || listing || undefined}
            data-testid="publish-destination-save"
          >
            Add {name.trim() || 'destination'}
          </button>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
