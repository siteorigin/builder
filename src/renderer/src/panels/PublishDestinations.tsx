/**
 * Named destinations (#4559), in the Publish dialog under Production's target: places other than the live site the
 * website is published to, such as Staging, QA or Client Review. Up to ten, each added with a name (the first offered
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
  disabled
}: {
  /** Production's target the way the website goes out now, if one is chosen. */
  binding: HostingBinding | null;
  mode: HostingPublishMode;
  connections: readonly HostingConnection[] | null;
  /** Nothing can be changed or published now (read-only, a publish under way, the target changing). */
  disabled: boolean;
}) {
  const ids = useId();
  const [list, setList] = useState<HostingDestination[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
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

  return (
    <section className="publish-destinations" data-testid="publish-destinations" aria-labelledby={`${ids}-title`}>
      <h3 id={`${ids}-title`} className="publish-destinations-title">
        Destinations
      </h3>
      <p className="faint">
        Publish the website somewhere other than the live site first, such as Staging or Client Review. Production isn’t changed by it.
      </p>
      {list && list.length > 0 && (
        <ul className="publish-destinations-list">
          {list.map((d) => {
            const row = byId.get(d.id);
            const mine = run && run.destinationId === d.id ? run : null;
            const url = row?.url ?? d.receipt?.url;
            return (
              <li key={d.id} className="publish-destination" data-testid="publish-destination">
                {renaming?.id === d.id ? (
                  <form
                    className="publish-destination-rename"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (off) return;
                      void change({ kind: 'rename', id: d.id, name: renaming.name }).then((ok) => ok && setRenaming(null));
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
                    <button type="button" className="btn btn-sm" onClick={() => setRenaming(null)}>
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
                      onClick={() => !off && void change({ kind: 'remove', id: d.id }).then((ok) => ok && setRemoving(null))}
                    >
                      Remove
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setRemoving(null)}>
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
                      onClick={() => !off && setRenaming({ id: d.id, name: d.name })}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-disabled={off || undefined}
                      aria-label={`Remove ${d.name}`}
                      onClick={() => !off && setRemoving(d.id)}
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
          onCancel={() => setAdding(false)}
          onAdd={(c) => void change(c).then((ok) => ok && setAdding(false))}
        />
      ) : full ? (
        <p className="faint" data-testid="publish-destinations-full">
          A project has at most {HOSTING_DESTINATIONS_MAX} destinations. Remove one to add another.
        </p>
      ) : (
        <div>
          <button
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
  }, [where, chosen?.connectionId, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const nameProblem = destinationNameProblem(name, names);
  const aliasProblem = where === 'alias' && aliasOn ? destinationAliasProblem(shownAlias, aliasOn.provider, aliasOn.siteName) : null;
  const site = sites?.find((s) => `${s.accountId}/${s.kind}/${s.id}` === siteKey) ?? null;
  const [tried, setTried] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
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
          id={`${ids}-name`}
          className="input"
          autoComplete="off"
          maxLength={HOSTING_DESTINATION_NAME_MAX}
          value={name}
          aria-invalid={(tried && !!nameProblem) || undefined}
          aria-describedby={tried && nameProblem ? `${ids}-name-problem` : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        {tried && nameProblem && (
          <span className="faint is-danger" id={`${ids}-name-problem`}>
            {nameProblem}
          </span>
        )}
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
          {tried && aliasProblem && (
            <span className="faint is-danger" id={`${ids}-alias-problem`}>
              {aliasProblem}
            </span>
          )}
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
                <option value="">
                  {sites ? (sites.length ? 'Choose a site' : 'No other site there can take this website') : 'Listing sites…'}
                </option>
                {(sites ?? []).map((s) => (
                  <option key={`${s.accountId}/${s.kind}/${s.id}`} value={`${s.accountId}/${s.kind}/${s.id}`}>
                    {s.name} ({hostingKindNoun(s.kind)})
                  </option>
                ))}
              </select>
              <span id={`${ids}-site-said`} className={listProblem || (tried && !site) ? 'faint is-danger' : 'faint'}>
                {listProblem ??
                  (site
                    ? `Publishing ${name.trim() || 'the destination'} there replaces what ${site.name} serves now.`
                    : tried
                      ? 'Choose the site it publishes to.'
                      : '')}
              </span>
            </div>
          </>
        ))}
      <div className="publish-destination-actions">
        <button type="submit" className="btn btn-primary" aria-disabled={disabled || undefined} data-testid="publish-destination-save">
          Add {name.trim() || 'destination'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
