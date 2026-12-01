/**
 * The author's own domain on the publish target (#2645), in the bound host's card on Publish to web. The author types
 * their domain, the host adds it, and the section shows the DNS records to add at their registrar, in the words
 * registrars use, with where the domain is on its way to being live: waiting for DNS, securing HTTPS, live. It checks
 * again on its own while it is shown, and on demand. A host that serves a bare domain only once its DNS is moved there
 * gets two choices, and the app never changes nameservers itself. A live domain is offered as the Public URL, asked
 * first. A host the app can't add domains at links to its own domain settings instead.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CircleAlert, CircleCheck, Clock, ExternalLink, Info, ShieldCheck, TriangleAlert } from 'lucide-react';
import { connectedAccount, HOSTING_DOMAIN_SETTINGS, HOSTING_PROVIDER_LABELS, hostingDomainName, isCloudHostingProvider, type HostingBinding, type HostingDnsRecord, type HostingDomain, type HostingDomainResult, type HostingDomainsResult, type HostingErrorCode } from '@shared/hosting';
import { hostPublicUrl, publicUrlStanding } from '@shared/public-url';
import { CopyText } from '../components/CopyText';
import { api, useStore } from '../store';
import { contentMode } from '../lib/content-mode';
import type { HostingState } from './PublishPanel';

/** How long the section waits between its own checks: from the first, longer each time nothing changes. */
export const DOMAIN_CHECK_DELAYS_MS = [10_000, 20_000, 40_000, 60_000] as const;

/** What the section is given beyond the host's state: the dialog's opening, and how it may change the Public URL. */
export interface PublishDomainsProps {
  /** The project the dialog was opened on: nothing read for another is shown. */
  opening: string | undefined;
  /** The project is open read-only: domains are listed, never added or checked at the host. */
  readOnly: boolean;
  /** The Public URL can be changed now (an editable project the AI isn't changing); Content mode aside, said here. */
  editable: boolean;
  /** Why the website can't be published now ('' when it can): the Public URL offer, which publishes, waits for it. */
  publishBlocked: string;
  /** Ask the author, then make `url` the Public URL and publish again. */
  onUseAsPublicUrl(url: string): void;
}

/** Whether the domain is on its way: not live, and not given up on. */
const pending = (d: HostingDomain) => d.status !== 'live' && d.status !== 'failed';
/** What the section knows of a list, to tell whether a check found anything new. */
const signature = (list: readonly HostingDomain[]) => JSON.stringify(list.map((d) => [d.name, d.status, d.needsManagedDns, d.records.length]));
/** A domain waiting for a TXT record the host asks for: checking it asks the host to look again (Netlify adds it again). */
const waitsForTxt = (d: HostingDomain) => d.status === 'waiting-dns' && d.records.some((r) => r.type === 'TXT');
/** The www domain used in place of a bare one the host serves only on its own DNS: listed, and not given up on. */
export const wwwInstead = (d: HostingDomain, list: readonly HostingDomain[]): string | null => (d.needsManagedDns && list.some((w) => w.name === `www.${d.name}` && w.status !== 'failed') ? `www.${d.name}` : null);
/** Whether any domain is still on its way: a bare domain left for its www one isn't. */
const waiting = (list: readonly HostingDomain[]) => list.some((d) => pending(d) && !wwwInstead(d, list));

export interface HostingDomainsState {
  domains: HostingDomain[] | null;
  problem: string;
  checking: boolean;
  adding: string | null;
  failure: { name: string; code: HostingErrorCode; message: string } | null;
  /** What the last check of each domain came to, when the host refused it: kept until a later check of it succeeds. */
  notes: Record<string, string>;
  check(): void;
  add(name: string): Promise<boolean>;
}

/**
 * The target's domains, for the dialog opened on `opening`, while `active`. Each answer is checked against the target
 * it was asked for: one for another, or one asked before a later read or an add, changes nothing here. Checks again on
 * a timer while a domain is on its way, never while a publish is under way, and as the app comes back into focus.
 */
export function useHostingDomains(opening: string | undefined, binding: HostingBinding | null, active: boolean, busy: boolean, writable: boolean): HostingDomainsState {
  const key = active && opening && binding ? `${opening}\n${binding.id}` : '';
  const [domains, setDomains] = useState<HostingDomain[] | null>(null);
  const [problem, setProblem] = useState('');
  const [checking, setChecking] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [failure, setFailure] = useState<HostingDomainsState['failure']>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const scope = useRef(key);
  scope.current = key;
  const busyNow = useRef(busy);
  busyNow.current = busy;
  const writableNow = useRef(writable);
  writableNow.current = writable;
  // Each read's number: one overtaken by a later read, or by an add, is dropped.
  const reads = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const step = useRef(0);
  const seen = useRef('');
  const shown = useRef<HostingDomain[] | null>(null);
  const addingNow = useRef(false);
  // The section's life for one target: an answer, or an add, from before the target last changed or the section went
  // (and came back, for the same target) changes nothing and asks nothing more.
  const epoch = useRef(0);

  const stop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  /** `manual`: Check now, said while it runs. `fresh`: asked for anew (an add, Check now, focus), so the timer starts over. */
  const read = useCallback(
    async (manual: boolean, fresh: boolean) => {
      const at = scope.current;
      const e = epoch.current;
      stop();
      if (!at || busyNow.current) return;
      const bindingId = at.slice(at.indexOf('\n') + 1);
      const n = ++reads.current;
      const current = () => n === reads.current && e === epoch.current && scope.current === at;
      if (manual) setChecking(true);
      try {
        const r: HostingDomainsResult | null = await api.project.hostingDomains(bindingId).catch(() => null);
        if (!current()) return;
        if (!r?.ok) {
          setProblem((r && typeof r.message === 'string' && r.message) || 'The domains at the host could not be read.');
          step.current = fresh ? 0 : Math.min(step.current + 1, DOMAIN_CHECK_DELAYS_MS.length - 1);
        } else {
          let list = r.domains;
          // A domain waiting for its TXT record is looked at again by asking after it, by the editor holding the project.
          for (const d of list.filter(waitsForTxt)) {
            // Not once a publish has begun, or the project became read-only.
            if (busyNow.current || !writableNow.current) break;
            const c: HostingDomainResult | null = await api.project.hostingCheckDomain({ bindingId, name: d.name }).catch(() => null);
            if (!current()) return;
            if (c?.ok) {
              list = list.map((x) => (x.name === c.domain.name ? c.domain : x));
              setNotes(({ [d.name]: _gone, ...rest }) => rest);
            } else if (c && c.code !== 'busy') setNotes((now) => ({ ...now, [d.name]: c.message || `${d.name} could not be checked.` }));
          }
          // A domain past its TXT check, as the host lists it now, leaves what an earlier check of it said.
          const past = list.filter((d) => !waitsForTxt(d)).map((d) => d.name);
          if (past.length) setNotes((now) => (past.some((n) => n in now) ? Object.fromEntries(Object.entries(now).filter(([n]) => !past.includes(n))) : now));
          const now = signature(list);
          // Something moved on: checked again soon. Nothing did: a little later each time.
          step.current = fresh || now !== seen.current ? 0 : Math.min(step.current + 1, DOMAIN_CHECK_DELAYS_MS.length - 1);
          seen.current = now;
          shown.current = list;
          setDomains(list);
          setProblem('');
        }
      } finally {
        if (n === reads.current && e === epoch.current) {
          setChecking(false);
          // The next check, once this one is done: only while one is on its way, or the list couldn't be read.
          if (scope.current === at && !busyNow.current && (!shown.current || waiting(shown.current))) timer.current = setTimeout(() => void read(false, false), DOMAIN_CHECK_DELAYS_MS[step.current]);
        }
      }
    },
    [stop]
  );

  // A new target or project starts again: nothing said of another is kept.
  useEffect(() => {
    setDomains(null);
    setProblem('');
    setFailure(null);
    setNotes({});
    setChecking(false);
    shown.current = null;
    seen.current = '';
    step.current = 0;
    if (key) void read(false, true);
    return () => {
      reads.current++;
      epoch.current++;
      stop();
    };
  }, [key, read, stop]);

  // Not while a publish is under way: what was asked before it is dropped, and the domains are read again once it ends.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (busy) {
      reads.current++;
      stop();
      setChecking(false);
    } else if (wasBusy.current && scope.current) void read(false, true);
    wasBusy.current = busy;
  }, [busy, read, stop]);

  // Back from the registrar or the host's dashboard: read again at once.
  useEffect(() => {
    if (!key) return;
    const again = () => {
      if (!addingNow.current) void read(false, true);
    };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [key, read]);

  const check = useCallback(() => {
    if (!addingNow.current) void read(true, true);
  }, [read]);

  const add = useCallback(
    async (name: string): Promise<boolean> => {
      const at = scope.current;
      const e = epoch.current;
      if (!at || addingNow.current || busyNow.current || !writableNow.current) return false;
      const bindingId = at.slice(at.indexOf('\n') + 1);
      addingNow.current = true;
      setAdding(name);
      setFailure(null);
      // A read on its way was asked before this domain was added.
      reads.current++;
      stop();
      try {
        const r: HostingDomainResult = await api.project.hostingAddDomain({ bindingId, name }).catch(() => ({ ok: false as const, code: 'failed' as const, message: `${name} could not be added. Try again.` }));
        if (scope.current !== at || e !== epoch.current) return false;
        if (r.ok) {
          setNotes(({ [r.domain.name]: _gone, ...rest }) => rest);
          setDomains((now) => {
            const list = now ?? [];
            const next = list.some((d) => d.name === r.domain.name) ? list.map((d) => (d.name === r.domain.name ? r.domain : d)) : [...list, r.domain];
            shown.current = next;
            seen.current = signature(next);
            return next;
          });
        } else setFailure({ name, code: r.code, message: r.message || `${name} could not be added. Try again.` });
        return r.ok;
      } finally {
        addingNow.current = false;
        setAdding(null);
        // Read again whatever came of it: what the host has now, and the timer started afresh.
        if (scope.current === at && e === epoch.current) void read(false, true);
      }
    },
    [read, stop]
  );

  return { domains: key ? domains : null, problem: key ? problem : '', checking, adding, failure: key ? failure : null, notes: key ? notes : {}, check, add };
}

/** What each status is called, and what it means for the author. */
function statusOf(d: HostingDomain, host: string, usingWww: string | null): { label: string; text: string; tone: 'wait' | 'live' | 'failed' } {
  switch (d.status) {
    case 'waiting-dns':
      if (d.needsManagedDns && usingWww) return { label: 'Not used', tone: 'wait', text: `${usingWww} is used instead. Forward ${d.name} to https://${usingWww} at your registrar, so visitors who type it arrive there.` };
      if (d.needsManagedDns) return { label: 'Waiting for DNS', tone: 'wait', text: `${host} can serve ${d.name} only once ${host} manages its DNS. Choose how to go on below.` };
      return d.records.length
        ? { label: 'Waiting for DNS', tone: 'wait', text: `Add ${d.records.length === 1 ? 'this record' : 'these records'} where ${d.name}’s DNS is managed, usually the company you registered it with. DNS changes can take a few minutes, and up to 48 hours to reach everyone.` }
        : { label: 'Waiting for DNS', tone: 'wait', text: `${host} is setting up ${d.name}’s DNS itself. This can take a few minutes, and up to 48 hours.` };
    case 'verifying':
      return { label: 'Checking DNS', tone: 'wait', text: `${host} found the records and is checking them.` };
    case 'issuing-certificate':
      return { label: 'Securing HTTPS', tone: 'wait', text: `${host} is issuing the HTTPS certificate for ${d.name}. This usually takes a few minutes, sometimes up to an hour.` };
    case 'live':
      return { label: 'Live', tone: 'live', text: `Your website is live at https://${d.name}.` };
    case 'failed':
      return { label: 'Setup failed', tone: 'failed', text: `${d.reason ?? 'The host gave no reason.'} Fix it at your registrar or in ${host}’s settings, then check again.` };
  }
}

/** One record as the registrar's form asks for it: its type, its name, and what it points to, each copied on its own. */
function RecordRow({ record, alternative }: { record: HostingDnsRecord; alternative?: boolean }) {
  return (
    <tr className={alternative ? 'is-alternative' : undefined} data-testid="publish-domain-record" data-type={record.type}>
      <td data-label="Type">
        <code>{record.type}</code>
        {record.type === 'ALIAS' && <span className="faint"> (or ANAME)</span>}
      </td>
      <td data-label="Name/Host">
        <span className="publish-domain-cell">
          <code data-testid="publish-domain-record-name">{record.name}</code>
          <CopyText text={record.name} what={`the name of the ${record.type} record`} />
        </span>
      </td>
      <td data-label="Value/Points to">
        <span className="publish-domain-cell">
          <code data-testid="publish-domain-record-value">{record.value}</code>
          <CopyText text={record.value} what={`the value of the ${record.type} record`} />
        </span>
      </td>
    </tr>
  );
}

function RecordTable({ records, caption }: { records: HostingDnsRecord[]; caption: string }) {
  return (
    <>
      <table className="publish-domain-records" data-testid="publish-domain-records">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Type</th>
            <th scope="col">Name/Host</th>
            <th scope="col">Value/Points to</th>
          </tr>
        </thead>
        <tbody>
          {records.map((r, i) => (
            <RecordGroup key={i} record={r} />
          ))}
        </tbody>
      </table>
      <p className="publish-domain-hint">Some registrars want only the part before your domain under Name/Host: www for www.yourbusiness.com, or @ for yourbusiness.com itself.</p>
    </>
  );
}

function RecordGroup({ record }: { record: HostingDnsRecord }) {
  return (
    <>
      <RecordRow record={record} />
      {record.or && record.or.length > 0 && (
        <>
          <tr className="publish-domain-or">
            <td colSpan={3}>Or, if your registrar has no {record.type} records, add {record.or.length === 1 ? 'this one' : 'one of these'} instead:</td>
          </tr>
          {record.or.map((o, i) => (
            <RecordRow key={i} record={o} alternative />
          ))}
        </>
      )}
    </>
  );
}

/**
 * The two ways on for a domain the host serves only once its DNS is there: a www subdomain on a CNAME, with the bare
 * domain forwarded at the registrar, or the DNS moved in the host's own dashboard, email records checked first. `www`
 * is null where the host takes no subdomain on outside DNS either (a Cloudflare Worker).
 */
function ManagedDnsChoices({ name, host, www, attached, settings, disabled, onUseWww }: { name: string; host: string; www: string | null; /** The host has the domain already, waiting for its DNS; else it refused it. */ attached: boolean; settings: string; disabled: boolean; onUseWww: (www: string) => void }) {
  const ids = useId();
  return (
    <div className="publish-domain-managed" data-testid="publish-domain-managed" role="group" aria-labelledby={`${ids}-title`}>
      <p id={`${ids}-title`} className="publish-domain-managed-title">
        {www ? `Two ways to go on with ${name}. SiteOrigin Builder never changes your nameservers.` : `To use ${name}, ${host} needs to manage its DNS. SiteOrigin Builder never changes your nameservers.`}
      </p>
      <ol className="publish-domain-choices">
        {www && (
          <li data-testid="publish-domain-choice-www">
            <strong>Use {www} instead.</strong>
            <span>
              {host} says which record to add for {www} at your registrar. Then set up forwarding there from {name} to https://{www}, so visitors who type {name} arrive there.
            </span>
            <span className="publish-domain-choice-actions">
              <button type="button" className="btn btn-sm btn-primary" aria-disabled={disabled || undefined} onClick={() => !disabled && onUseWww(www)}>
                Use {www}
              </button>
            </span>
          </li>
        )}
        <li data-testid="publish-domain-choice-move">
          <strong>Move {name}’s DNS to {host}.</strong>
          <span>
            Add {name} in {host}’s dashboard, then change its nameservers at your registrar to the ones {host} gives you. Once {host} shows the domain as active, {attached ? 'check again here' : `add ${name} here again`}.
          </span>
          <span className="publish-domain-warn" data-testid="publish-domain-email-warning">
            <TriangleAlert size={13} aria-hidden />
            <span>Before you change nameservers, check that {host} copied your email records (MX, SPF, DKIM and DMARC). Any it missed stop email to {name} from arriving.</span>
          </span>
          <span className="publish-domain-choice-actions">
            <button type="button" className="btn btn-sm" onClick={() => void api.app.openExternal(settings)}>
              Open {host} dashboard <ExternalLink size={12} aria-hidden />
            </button>
          </span>
        </li>
      </ol>
    </div>
  );
}

/** One domain: where it is on its way, the records to add, and what comes next. */
function DomainRow({ domain, list, host, kind, settings, disabled, writable, adding, note, onUseWww, offer }: { domain: HostingDomain; list: HostingDomain[]; host: string; kind: HostingBinding['kind']; settings: string; disabled: boolean; writable: boolean; adding: boolean; /** What its last check came to, when the host refused it. */ note?: string; onUseWww: (www: string) => void; offer: { url: string; editable: boolean; reason: string; current: boolean; onUse: () => void } | null }) {
  const ids = useId();
  const www = `www.${domain.name}`;
  const usingWww = wwwInstead(domain, list);
  const status = statusOf(domain, host, usingWww);
  const Icon = status.tone === 'live' ? CircleCheck : status.tone === 'failed' ? CircleAlert : domain.status === 'issuing-certificate' ? ShieldCheck : Clock;
  return (
    <li className="publish-domain" data-testid="publish-domain" data-domain={domain.name} data-status={domain.status}>
      <div className="publish-domain-head">
        <code className="publish-domain-name">{domain.name}</code>
        <span className={`publish-domain-status is-${status.tone}`} data-testid="publish-domain-status" id={`${ids}-status`}>
          <Icon size={13} aria-hidden />
          {status.label}
        </span>
      </div>
      <p className="publish-domain-text" data-testid="publish-domain-text">
        {status.text}
      </p>
      {note && (
        <p className="publish-env-failure" role="alert" data-testid="publish-domain-note">
          <CircleAlert size={13} aria-hidden /> {note}
        </p>
      )}
      {domain.status === 'waiting-dns' && !domain.needsManagedDns && domain.records.length > 0 && <RecordTable records={domain.records} caption={`DNS records for ${domain.name}`} />}
      {domain.status === 'waiting-dns' && domain.needsManagedDns && !usingWww && <ManagedDnsChoices name={domain.name} host={host} www={kind === 'worker' || domain.name.startsWith('www.') || !writable ? null : www} attached settings={settings} disabled={disabled || adding} onUseWww={onUseWww} />}
      {offer &&
        (offer.current ? (
          <p className="publish-domain-text faint" data-testid="publish-domain-is-public-url">
            It is the website’s Public URL.
          </p>
        ) : (
          <span className="publish-domain-offer" data-testid="publish-domain-offer">
            <span id={`${ids}-offer`}>{offer.reason || 'Make it the website’s Public URL, so canonical links, social previews, the sitemap and RSS use it.'}</span>
            <button type="button" className="btn btn-sm btn-primary" aria-describedby={`${ids}-offer`} aria-disabled={disabled || !offer.editable || undefined} onClick={() => !disabled && offer.editable && offer.onUse()}>
              Use as Public URL and publish
            </button>
          </span>
        ))}
    </li>
  );
}

/** The Your own domain section of the bound host's card. */
export function PublishDomainsSection({ hosting, opening, readOnly, editable, publishBlocked, disabled, onUseAsPublicUrl }: PublishDomainsProps & { hosting: Pick<HostingState, 'binding' | 'connections' | 'refused' | 'busy'>; disabled: boolean }) {
  const ids = useId();
  const { binding } = hosting;
  const connection = binding ? hosting.connections?.find((c) => c.provider === binding.provider) : undefined;
  // The account the target was chosen with, still connected: another account at the same host is not it.
  const reachable = !!binding && !!connection?.available && !!connectedAccount(connection, binding.connectionId) && !hosting.refused.includes(binding.provider);
  const supported = reachable && !!connection?.capabilities.targets[binding!.kind]?.domains;
  const writable = !readOnly;
  const state = useHostingDomains(opening, binding, supported, hosting.busy, writable);
  const hostLabel = binding ? HOSTING_PROVIDER_LABELS[binding.provider] : '';
  // Each domain that moves on is said by name, in a region that is always there, so it is heard as it happens.
  const [announce, setAnnounce] = useState('');
  const said = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const list = state.domains;
    if (!list) {
      said.current = null;
      return setAnnounce('');
    }
    const before = said.current;
    said.current = new Map(list.map((d) => [d.name, `${d.status}\n${!!wwwInstead(d, list)}`]));
    if (!before) return;
    const moved = list.filter((d) => before.get(d.name) !== said.current!.get(d.name)).map((d) => `${d.name}: ${statusOf(d, hostLabel, wwwInstead(d, list)).label}.`);
    if (moved.length) setAnnounce(moved.join(' '));
  }, [state.domains, hostLabel]);
  const saved = useStore((s) => s.snapshot?.state.site.baseUrl ?? '');
  const contentOn = useStore((s) => contentMode(s.snapshot));
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState('');
  // A folder on the author's own web server (#2659) has no host to attach a domain at: its DNS points at the server.
  if (!binding || !reachable || !isCloudHostingProvider(binding.provider)) return null;
  const host = HOSTING_PROVIDER_LABELS[binding.provider];
  const settings = HOSTING_DOMAIN_SETTINGS[binding.provider];
  if (!supported)
    return (
      <section className="publish-domains" aria-labelledby={`${ids}-title`} data-testid="publish-domains" data-supported="false">
        <h4 id={`${ids}-title`}>Your own domain</h4>
        <p className="publish-env-intro">
          SiteOrigin Builder can’t add domains at {host} yet. Add yours in {host}’s domain settings: once it is live there, it is picked up as the website’s address when you publish.
        </p>
        <span>
          <button type="button" className="btn btn-sm" data-testid="publish-domains-settings" onClick={() => void api.app.openExternal(settings)}>
            Open {host} domain settings <ExternalLink size={12} aria-hidden />
          </button>
        </span>
      </section>
    );
  const off = disabled || !writable || !!state.adding || hosting.busy;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (off || !typed.trim()) return;
    const name = hostingDomainName(typed);
    if (!name) return setProblem('Enter a domain you own, like yourbusiness.com or www.yourbusiness.com, without https:// or a path.');
    setProblem('');
    if (await state.add(name)) setTyped('');
  };
  const useWww = (www: string) => void state.add(www);
  const list = state.domains ?? [];
  const refusal = state.failure;
  // A host that won't take the domain at all until it manages its DNS (a Cloudflare Worker, or a Pages project in some cases).
  const managedRefusal = refusal?.code === 'managed-dns-required' ? refusal : null;
  const offerFor = (d: HostingDomain) => {
    if (d.status !== 'live') return null;
    const url = hostPublicUrl(`https://${d.name}`);
    if (!url) return null;
    const current = publicUrlStanding(saved, url) === 'live';
    return { url, current, editable: editable && !contentOn && !publishBlocked, reason: contentOn ? 'Content mode is on, so the Public URL can’t be changed here.' : !editable ? 'The Public URL can’t be changed while the project is read-only or the AI is changing it.' : publishBlocked, onUse: () => onUseAsPublicUrl(url) };
  };
  return (
    <section className="publish-domains" aria-labelledby={`${ids}-title`} data-testid="publish-domains" data-supported="true">
      <div className="publish-domains-head">
        <h4 id={`${ids}-title`}>Your own domain</h4>
        {list.length > 0 && (
          <button type="button" className="btn btn-sm btn-ghost" data-testid="publish-domains-check" aria-disabled={hosting.busy || state.checking || !!state.adding || undefined} onClick={() => !hosting.busy && !state.checking && !state.adding && state.check()}>
            {state.checking ? 'Checking…' : 'Check now'}
          </button>
        )}
      </div>
      <p className="sr-only" role="status" data-testid="publish-domains-announce">
        {announce}
      </p>
      <p className="publish-env-intro">Use an address you own, such as www.yourbusiness.com. {host} adds it to this site, then SiteOrigin Builder shows what to change at your registrar and checks until the website is live there.</p>
      {writable && (
        <form className="publish-env-form" data-testid="publish-domain-form" noValidate onSubmit={(e) => void submit(e)}>
          <label className="sr-only" htmlFor={`${ids}-name`}>
            Your domain
          </label>
          <input
            id={`${ids}-name`}
            className="input"
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="yourbusiness.com"
            value={typed}
            readOnly={!!state.adding}
            aria-invalid={!!problem || undefined}
            aria-describedby={problem ? `${ids}-problem` : undefined}
            onChange={(e) => (setTyped(e.target.value), setProblem(''))}
          />
          <button type="submit" className="btn btn-sm btn-primary" aria-disabled={off || !typed.trim() || undefined}>
            {state.adding ? 'Adding…' : 'Add domain'}
          </button>
        </form>
      )}
      {problem && (
        <p className="publish-env-failure" id={`${ids}-problem`} role="alert">
          <CircleAlert size={13} aria-hidden /> {problem}
        </p>
      )}
      {refusal && !managedRefusal && (
        <p className="publish-env-failure" role="alert" data-testid="publish-domain-failure" data-code={refusal.code}>
          <CircleAlert size={13} aria-hidden /> {refusal.message}
        </p>
      )}
      {managedRefusal && (
        <>
          <p className="publish-env-failure" role="alert" data-testid="publish-domain-failure" data-code={managedRefusal.code}>
            <Info size={13} aria-hidden /> {managedRefusal.message}
          </p>
          <ManagedDnsChoices name={managedRefusal.name} host={host} www={binding.kind === 'worker' || managedRefusal.name.startsWith('www.') ? null : `www.${managedRefusal.name}`} attached={false} settings={settings} disabled={off} onUseWww={useWww} />
        </>
      )}
      {state.problem && (
        <p className="publish-env-problem" role="alert" data-testid="publish-domains-problem">
          <CircleAlert size={13} aria-hidden /> <span>{state.problem}</span>{' '}
          <button type="button" className="link-btn" aria-disabled={hosting.busy || undefined} onClick={() => !hosting.busy && state.check()}>
            Try again
          </button>
        </p>
      )}
      {Object.entries(state.notes)
        .filter(([name]) => !list.some((d) => d.name === name))
        .map(([name, note]) => (
          <p key={name} className="publish-env-failure" role="alert" data-testid="publish-domain-note" data-domain={name}>
            <CircleAlert size={13} aria-hidden /> {note}
          </p>
        ))}
      {!state.domains && !state.problem ? (
        <p className="publish-env-intro">Checking {host}…</p>
      ) : (
        list.length > 0 && (
          <ul className="publish-domain-list">
            {list.map((d) => (
              <DomainRow key={d.name} domain={d} list={list} host={host} kind={binding.kind} settings={settings} disabled={off} writable={writable} adding={!!state.adding} note={state.notes[d.name]} onUseWww={useWww} offer={offerFor(d)} />
            ))}
          </ul>
        )
      )}
    </section>
  );
}
