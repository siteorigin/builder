/**
 * The author's own domain on the publish target (#2645), in the bound host's card on Publish to web. The author types
 * their domain, the host adds it, and the section shows the DNS records to add and who runs the DNS they go
 * in, with where the domain is on its way to being live. Each domain is one line: its name, one status chip
 * and an overflow menu (Check now, Remove, and for a live one, making it the website's address, asked first). A domain
 * that needs the author is also a fold over what to do; one that is only on its way says more in its menu. One line for
 * the section says when the host was last read, whether it is read again on its own, and checks on demand. A host that
 * serves a bare domain only once its DNS is moved there gets two choices, and the app never changes nameservers itself.
 * A host the app can't add domains at links to its own domain settings instead.
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FocusEvent,
  type FormEvent,
  type ReactNode
} from 'react';
import { flushSync } from 'react-dom';
import {
  CircleAlert,
  CircleCheck,
  Clock,
  CornerDownRight,
  Ellipsis,
  ExternalLink,
  Globe,
  RefreshCw,
  ShieldCheck,
  Split,
  SquarePen,
  Trash2,
  TriangleAlert
} from 'lucide-react';
import {
  connectedAccount,
  dnsRecordsInWords,
  HOSTING_DOMAIN_SETTINGS,
  HOSTING_PROVIDER_LABELS,
  hostingDomainName,
  isOwnHostAddress,
  isCloudHostingProvider,
  type HostingBinding,
  type HostingDnsRecord,
  type HostingDnsRecordInWay,
  type HostingDomain,
  type HostingDomainDns,
  type HostingDomainResult,
  type HostingDomainsResult,
  type HostingErrorCode,
  type HostingPermissionNeed,
  type HostingProviderId,
  type HostingRemoveDomainResult,
  type DnsManager
} from '@shared/hosting';
import { hostPublicUrl, publicUrlStanding } from '@shared/public-url';
import { CopyText } from '../components/CopyText';
import { HostAllowMore } from '../components/HostSignIn';
import { Disclosure, DisclosureMark } from '../components/Disclosure';
import { Tooltip } from '../components/Tooltip';
import { Facts, Segmented, useMenu, type MenuItem } from '../components/ui';
import { api, confirmDialog, useStore, withdrawConfirm, type ConfirmDetail } from '../store';
import { contentMode } from '../lib/content-mode';
import { clock } from '../lib/when';
import type { HostingState } from './PublishPanel';

/** How long the section waits between its own checks: from the first, longer each time nothing changes. */
export const DOMAIN_CHECK_DELAYS_MS = [10_000, 20_000, 40_000, 60_000] as const;

let removeAskSeq = 0;

// Track in-flight removals by scope across dialog close/reopen so a reopened Publish dialog waits and refreshes on settle.
const activeRemovals = new Map<string, Set<string>>();
const removalListeners = new Map<string, Set<(succeeded: boolean) => void>>();
/**
 * One note: each its own object, so a later one is told from an earlier one that says the same. `done`, what an add
 * did as asked (its www sent to it, #3328); `warn`, what the author still sees to.
 */
interface LeftRecord {
  text: string;
  tone: 'warn' | 'done';
  /** What an add said of records it replaced that could not be kept (#3327), within `text`: nothing else holds them,
   *  so a removal adds to it, and an add again keeps it, until the author dismisses it. */
  replaced?: string;
  /** What a browser sign-in lacked for the www redirect the note is about (#2637): allowed from beside it. */
  permission?: HostingPermissionNeed;
}
// What each removal left in DNS (#3326), and what came of sending a domain's www to it as it was added (#3328), by target
// (its binding's ID) and domain: kept here, as the domain's row may be gone, and the dialog may be closed or the project
// opened again by the time it is known. It stays until the author dismisses it, adds or removes the domain again, or
// the app closes.
const recordsLeft = new Map<string, Record<string, LeftRecord>>();
const leftListeners = new Set<() => void>();
const NONE_LEFT: Record<string, LeftRecord> = {};
const subscribeLeft = (changed: () => void) => {
  leftListeners.add(changed);
  return () => void leftListeners.delete(changed);
};
/**
 * Keep (or with '', forget) the note about `name` on the target: what removing it left in DNS, what came of its www, or
 * records adding it replaced that could not be kept (`replaced`, within `left`).
 */
function keepLeft(
  bindingId: string,
  name: string,
  left: string,
  tone: LeftRecord['tone'] = 'warn',
  replaced?: string,
  permission?: HostingPermissionNeed
) {
  const { [name]: was, ...rest } = recordsLeft.get(bindingId) ?? NONE_LEFT;
  if (!left && was === undefined) return;
  const now = left
    ? { ...rest, [name]: { text: left, tone, ...(replaced ? { replaced } : {}), ...(permission ? { permission } : {}) } }
    : rest;
  if (Object.keys(now).length) recordsLeft.set(bindingId, now);
  else recordsLeft.delete(bindingId);
  leftListeners.forEach((changed) => changed());
}
const hasActiveRemoval = (key: string) => (activeRemovals.get(key)?.size ?? 0) > 0;
function notifyRemovals(key: string, succeeded: boolean) {
  removalListeners.get(key)?.forEach((fn) => fn(succeeded));
}

/** What the section is given beyond the host's state: the dialog's opening, and how it may change the Public URL. */
export interface PublishDomainsProps {
  /** The project the dialog was opened on: nothing read for another is shown. */
  opening: string | undefined;
  /** The project is open read-only: domains are listed, never added, removed, or TXT-checked at the host. */
  readOnly: boolean;
  /** The Public URL can be changed now (an editable project the AI isn't changing); Content mode aside, said here. */
  editable: boolean;
  /** Why the website can't be published now ('' when it can): the Public URL offer, which publishes, waits for it. */
  publishBlocked: string;
  /** Ask the author, then make `url` the Public URL and publish again. */
  onUseAsPublicUrl(url: string): void;
  /** A domain was removed from the target: refresh the target's live production address. */
  onDomainRemoved?(): void;
  /** A check the author asked for has read the domains: what else is shown of the target's address is checked too. */
  onChecked?(): void;
  /** Whether a domain removal is in flight, so Publish waits until it finishes and refreshes the live address. */
  onRemovingChange?(removing: boolean): void;
  /**
   * The host's live address, when the dialog already asks whether to use it as the website's address (#2866): a domain
   * that is that address isn't offered again here, so the question is asked in one place.
   */
  askedAddress?: string;
  /**
   * Handed the way to open the section and take the author to where a domain is added, while it shows one to add or a
   * host's settings to add it in; null otherwise (#3526). A first publish's next steps lead there.
   */
  onRevealable?(reveal: (() => void) | null): void;
}

/** What a check the author asked for came to, for the section's line and the live region. */
export interface DomainCheckResult {
  /** The domain checked, or '' for every domain. */
  name: string;
  at: string;
  seq: number;
  text: string;
  failed?: boolean;
  /** It found what was known already. */
  unchanged?: boolean;
  /** The domains it found anything new about. */
  changed?: string[];
  /** The domains the host no longer lists. */
  gone?: string[];
  /** The domains the host refused to look at again. */
  failedFor?: string[];
}

/** Whether the domain is on its way: not live, and not given up on. */
const pending = (d: HostingDomain) => d.status !== 'live' && d.status !== 'failed';
/** What the section knows of a list, to tell whether a check found anything new. */
const signature = (list: readonly HostingDomain[]) =>
  JSON.stringify(
    list.map((d) => [d.name, d.status, d.needsManagedDns, d.reason ?? '', d.records, d.cloudflareDns ?? null, d.dnsAction ?? null])
  );
/** A domain waiting for a TXT record the host asks for: checking it asks the host to look again (Netlify adds it again). */
const waitsForTxt = (d: HostingDomain) => d.status === 'waiting-dns' && d.records.some((r) => r.type === 'TXT');
/** The www domain used in place of a bare one the host serves only on its own DNS: listed, and not given up on. */
export const wwwInstead = (d: HostingDomain, list: readonly HostingDomain[]): string | null =>
  d.needsManagedDns && list.some((w) => w.name === `www.${d.name}` && w.status !== 'failed') ? `www.${d.name}` : null;
/** Whether any domain is still on its way: a bare domain left for its www one isn't. */
const waiting = (list: readonly HostingDomain[]) => list.some((d) => pending(d) && !wwwInstead(d, list));

/** Whether a saved Public URL points at `name`, matching normalized hostnames even when the URL has a path. */
function sameDomainAsUrl(saved: string, name: string): boolean {
  if (!saved) return false;
  try {
    return hostingDomainName(new URL(saved).hostname) === name;
  } catch {
    return false;
  }
}

/** Plain-language summary of what a completed check found for one domain. */
function checkSummary(d: HostingDomain, provider: HostingProviderId, host: string, usingWww: string | null, writable: boolean): string {
  switch (d.status) {
    case 'waiting-dns':
      if (d.needsManagedDns && usingWww) return `Use ${usingWww} for this site.`;
      if (d.needsManagedDns) return `${host} still needs to manage this domain’s DNS.`;
      if (provider === 'netlify' && waitsForTxt(d))
        return writable ? `${host} still needs the TXT record to verify ownership.` : `${host} still lists the TXT record as needed.`;
      if (d.records.length > 0) return `${host} hasn’t seen the ${d.records.length === 1 ? 'record' : 'records'} yet.`;
      return `${host} is still setting up DNS.`;
    case 'verifying':
      return provider === 'netlify' ? 'HTTPS couldn’t be confirmed yet.' : `${host} is still checking DNS.`;
    case 'issuing-certificate':
      return `${host} is still securing HTTPS.`;
    case 'live':
      return `Your website is live at https://${d.name}.`;
    case 'failed':
      return 'Setup failed.';
  }
}

export interface HostingDomainsState {
  domains: HostingDomain[] | null;
  problem: string;
  /** The domain whose Check now is running, '' for every domain, or null when idle. */
  checking: string | null;
  adding: string | null;
  removing: string | null;
  /** What the last add came to, when the host refused it: with the records in the domain's way, when it offers to replace them (#3327). */
  failure: {
    name: string;
    code: HostingErrorCode | 'dns-conflict';
    message: string;
    conflict?: { zone: string; records: HostingDnsRecordInWay[]; confirm: string };
    permission?: HostingPermissionNeed;
  } | null;
  /** What the last check of each domain came to, when the host refused it: kept until a later check of it succeeds. */
  notes: Record<string, string>;
  /** When the host last listed the domains, and the check's number. */
  lastRead: { at: string; seq: number } | null;
  /** What the last Remove of each domain came to, when the host refused it. */
  removeErrors: Record<string, string>;
  /** What a browser sign-in lacked for the last Remove of each domain the host refused (#2637). */
  removeNeeds: Record<string, HostingPermissionNeed>;
  /** The DNS record each removed domain left at the host, or that could not be looked for, and what came of each added domain's www: kept until dismissed. */
  left: Record<string, LeftRecord>;
  /** A domain checked on demand that the host no longer lists. */
  missingCheck: DomainCheckResult | null;
  /** The most recent manual check completion, for live-region announcements even when nothing changed. */
  lastManual: DomainCheckResult | null;
  /** The most recent confirmed domain removal, for combining removal with sibling status announcements. */
  lastRemoved: { name: string; seq: number } | null;
  check(name?: string): void;
  /** Check `name` again now, in place of any check under way: what a sign-in allows changed (#4006). */
  recheck(name: string): void;
  /**
   * Add `name`: with `www`, also asking for its www to be sent to it (#3328); with `replace`, the confirmation of the
   * records in its way the author agreed to replace (#3327).
   */
  add(name: string, options?: { www?: boolean; replace?: string }): Promise<boolean>;
  /** Remove `name`; `restore` puts back the records adding it replaced, as `confirm` (the question's) stands for them (#3327). */
  remove(name: string, choice?: { restore: boolean; confirm?: string }): Promise<boolean>;
  dismissLeft(name: string): void;
  /** Let go of what the last add came to, once the address it was about is no longer the one in the field. */
  dismissFailure(): void;
}

/**
 * The target's domains, for the dialog opened on `opening`, while `active`. Each answer is checked against the target
 * it was asked for: one for another, or one asked before a later read, add, or remove, changes nothing here. Checks
 * again on a timer while a domain is on its way, never while a publish is under way, and as the app comes back into
 * focus.
 */
export function useHostingDomains(
  opening: string | undefined,
  binding: HostingBinding | null,
  active: boolean,
  busy: boolean,
  writable: boolean,
  onRemoved?: () => void,
  onRemovingChange?: (removing: boolean) => void,
  onChecked?: () => void
): HostingDomainsState {
  const key = active && opening && binding ? `${opening}\n${binding.id}` : '';
  const provider: HostingProviderId = binding?.provider ?? 'netlify';
  const host = binding ? HOSTING_PROVIDER_LABELS[binding.provider] : '';
  const [domains, setDomains] = useState<HostingDomain[] | null>(null);
  const [problem, setProblem] = useState('');
  const [checking, setChecking] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [failure, setFailure] = useState<HostingDomainsState['failure']>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [lastRead, setLastRead] = useState<HostingDomainsState['lastRead']>(null);
  const [removeErrors, setRemoveErrors] = useState<Record<string, string>>({});
  const [removeNeeds, setRemoveNeeds] = useState<Record<string, HostingPermissionNeed>>({});
  const targetId = binding?.id ?? '';
  const left = useSyncExternalStore(subscribeLeft, () => recordsLeft.get(targetId) ?? NONE_LEFT);
  const [missingCheck, setMissingCheck] = useState<HostingDomainsState['missingCheck']>(null);
  const [lastManual, setLastManual] = useState<HostingDomainsState['lastManual']>(null);
  const [lastRemoved, setLastRemoved] = useState<HostingDomainsState['lastRemoved']>(null);
  const scope = useRef(key);
  scope.current = key;
  const providerNow = useRef(provider);
  providerNow.current = provider;
  const hostNow = useRef(host);
  hostNow.current = host;
  const busyNow = useRef(busy);
  busyNow.current = busy;
  const writableNow = useRef(writable);
  writableNow.current = writable;
  const onRemovedRef = useRef(onRemoved);
  onRemovedRef.current = onRemoved;
  const onRemovingChangeRef = useRef(onRemovingChange);
  onRemovingChangeRef.current = onRemovingChange;
  const onCheckedRef = useRef(onChecked);
  onCheckedRef.current = onChecked;
  // Each read's number: one overtaken by a later read, add, or remove is dropped.
  const reads = useRef(0);
  const checkSeq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const step = useRef(0);
  const seen = useRef('');
  const shown = useRef<HostingDomain[] | null>(null);
  const checkingNow = useRef<string | null>(null);
  // One synchronous mutation guard shared by add and remove, tagged by operation number so a stale call never clears a newer scope.
  const mutatingNow = useRef(false);
  const removingNow = useRef(false);
  const mutatingOp = useRef(0);
  // The section's life for one target: an answer, add, or remove from before the target last changed or the section
  // went (and came back, for the same target) changes nothing and asks nothing more.
  const epoch = useRef(0);

  const stop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  /** Record what became of a Check now cut short by publish, add, or remove. */
  const interruptCheck = useCallback((reason: string) => {
    const interrupted = checkingNow.current;
    checkingNow.current = null;
    setChecking(null);
    if (interrupted !== null)
      setLastManual({ name: interrupted, at: new Date().toISOString(), seq: ++checkSeq.current, text: reason, failed: true });
  }, []);

  /** `manualName`: Check now for that row ('' for every domain), or null for an automatic check. `fresh`: restart the backoff timer. */
  const read = useCallback(
    async (manualName: string | null, fresh: boolean) => {
      const at = scope.current;
      const e = epoch.current;
      if (!at || busyNow.current || mutatingNow.current) return;
      // Never let a background timer or focus event overtake an active manual check.
      if (checkingNow.current !== null) return;
      stop();
      const bindingId = at.slice(at.indexOf('\n') + 1);
      const n = ++reads.current;
      const current = () => n === reads.current && e === epoch.current && scope.current === at;
      if (manualName !== null) {
        checkingNow.current = manualName;
        setChecking(manualName);
      }
      try {
        const r: HostingDomainsResult | null = await api.project.hostingDomains(bindingId).catch(() => null);
        if (!current()) return;
        if (!r?.ok) {
          const completedAt = new Date().toISOString();
          const seq = ++checkSeq.current;
          setProblem((r && typeof r.message === 'string' && r.message) || 'The domains at the host could not be read.');
          step.current = fresh ? 0 : Math.min(step.current + 1, DOMAIN_CHECK_DELAYS_MS.length - 1);
          if (manualName !== null)
            setLastManual({
              name: manualName,
              at: completedAt,
              seq,
              text: `Couldn’t check ${manualName || hostNow.current}. ${(r && typeof r.message === 'string' && r.message) || 'The domains at the host could not be read.'}`,
              failed: true
            });
        } else {
          let list = r.domains;
          const txtFailed = new Map<string, string>();
          // A domain waiting for its TXT record is looked at again by asking after it, by the editor holding the project.
          // A manual check on one row only follows up that row's TXT check, leaving other rows to polling.
          const txtTargets = manualName ? list.filter((d) => d.name === manualName && waitsForTxt(d)) : list.filter(waitsForTxt);
          for (const d of txtTargets) {
            // Not once a publish has begun, or the project became read-only.
            if (busyNow.current || !writableNow.current) break;
            const c: HostingDomainResult | null = await api.project.hostingCheckDomain({ bindingId, name: d.name }).catch(() => null);
            if (!current()) return;
            if (c?.ok) {
              list = list.map((x) => (x.name === c.domain.name ? c.domain : x));
              setNotes(({ [d.name]: _gone, ...rest }) => rest);
            } else if (!c || c.code !== 'busy') {
              const said = (c && c.message) || `${d.name} could not be checked.`;
              txtFailed.set(d.name, said);
              setNotes((now) => ({ ...now, [d.name]: said }));
            }
          }
          const completedAt = new Date().toISOString();
          const seq = ++checkSeq.current;
          // A domain past its TXT check, as the host lists it now, leaves what an earlier check of it said.
          const past = list.filter((d) => !waitsForTxt(d)).map((d) => d.name);
          if (past.length)
            setNotes((now) =>
              past.some((name) => name in now) ? Object.fromEntries(Object.entries(now).filter(([name]) => !past.includes(name))) : now
            );
          // Any domain no longer listed at the host clears a lingering removal error.
          const names = new Set(list.map((d) => d.name));
          setRemoveErrors((now) =>
            Object.keys(now).some((name) => !names.has(name))
              ? Object.fromEntries(Object.entries(now).filter(([name]) => names.has(name)))
              : now
          );
          const now = signature(list);
          const before = shown.current;
          // Something moved on: checked again soon. Nothing did: a little later each time.
          step.current = fresh || now !== seen.current ? 0 : Math.min(step.current + 1, DOMAIN_CHECK_DELAYS_MS.length - 1);
          seen.current = now;
          shown.current = list;
          setLastRead({ at: completedAt, seq });
          // What the check found, for every row: the line and the announcement say the same.
          const changed = before
            ? list
                .filter((d) => {
                  const was = before.find((x) => x.name === d.name);
                  return !was || signature([was]) !== signature([d]);
                })
                .map((d) => d.name)
            : [];
          const gone = before ? before.filter((d) => !names.has(d.name)).map((d) => d.name) : [];
          const news = { changed, gone, unchanged: !!before && !changed.length && !gone.length };
          if (manualName) {
            const d = list.find((x) => x.name === manualName);
            if (d) {
              setMissingCheck(null);
              setLastManual(
                txtFailed.has(manualName)
                  ? {
                      name: manualName,
                      at: completedAt,
                      seq,
                      text: `Couldn’t check ${manualName}. ${txtFailed.get(manualName)}`,
                      failed: true,
                      failedFor: [manualName],
                      changed,
                      gone
                    }
                  : {
                      name: manualName,
                      at: completedAt,
                      seq,
                      text: checkSummary(d, providerNow.current, hostNow.current, wwwInstead(d, list), writableNow.current),
                      ...news
                    }
              );
            } else {
              const missing: DomainCheckResult = {
                name: manualName,
                at: completedAt,
                seq,
                text: `${hostNow.current} no longer lists ${manualName} on this site.`,
                changed,
                gone: gone.filter((name) => name !== manualName)
              };
              setMissingCheck(missing);
              setLastManual(missing);
            }
          } else {
            if (manualName === '') {
              setMissingCheck(null);
              setLastManual(
                txtFailed.size
                  ? {
                      name: '',
                      at: completedAt,
                      seq,
                      text: [...txtFailed].map(([name, said]) => `Couldn’t check ${name}. ${said}`).join(' '),
                      failed: true,
                      failedFor: [...txtFailed.keys()],
                      changed,
                      gone
                    }
                  : { name: '', at: completedAt, seq, text: '', ...news }
              );
            } else setMissingCheck((prev) => (prev && names.has(prev.name) ? null : prev));
          }
          setDomains(list);
          setProblem('');
          if (manualName !== null) onCheckedRef.current?.();
        }
      } finally {
        if (n === reads.current && e === epoch.current) {
          checkingNow.current = null;
          setChecking(null);
          // The next check, once this one is done: only while one is on its way, or the list couldn't be read.
          if (scope.current === at && !busyNow.current && !mutatingNow.current && (!shown.current || waiting(shown.current))) {
            timer.current = setTimeout(() => void read(null, false), DOMAIN_CHECK_DELAYS_MS[step.current]);
          }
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
    setLastRead(null);
    setRemoveErrors({});
    setMissingCheck(null);
    setLastManual(null);
    setLastRemoved(null);
    setChecking(null);
    setAdding(null);
    setRemoving(null);
    shown.current = null;
    seen.current = '';
    step.current = 0;
    checkingNow.current = null;
    mutatingNow.current = false;
    const pendingRemoval = key ? ([...(activeRemovals.get(key) ?? [])][0] ?? null) : null;
    removingNow.current = !!pendingRemoval;
    setRemoving(pendingRemoval);
    onRemovingChangeRef.current?.(!!pendingRemoval);
    const onSettle = (succeeded: boolean) => {
      if (scope.current !== key) return;
      const next = [...(activeRemovals.get(key) ?? [])][0] ?? null;
      removingNow.current = !!next;
      setRemoving(next);
      if (succeeded) onRemovedRef.current?.();
      onRemovingChangeRef.current?.(!!next);
      if (!next && !mutatingNow.current) void read(null, true);
    };
    if (key) {
      let set = removalListeners.get(key);
      if (!set) removalListeners.set(key, (set = new Set()));
      set.add(onSettle);
      void read(null, true);
    }
    return () => {
      if (key) {
        const set = removalListeners.get(key);
        set?.delete(onSettle);
        if (set && set.size === 0) removalListeners.delete(key);
      }
      reads.current++;
      epoch.current++;
      mutatingOp.current++;
      checkingNow.current = null;
      mutatingNow.current = false;
      if (removingNow.current) {
        removingNow.current = false;
        onRemovingChangeRef.current?.(false);
      }
      stop();
    };
  }, [key, read, stop]);

  // Not while a publish is under way: what was asked before it is dropped, and the domains are read again once it ends.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (busy) {
      reads.current++;
      stop();
      interruptCheck('Stopped while publishing.');
    } else if (wasBusy.current && scope.current && !mutatingNow.current) void read(null, true);
    wasBusy.current = busy;
  }, [busy, read, stop, interruptCheck]);

  // Back from the registrar or the host's dashboard: read again at once.
  useEffect(() => {
    if (!key) return;
    const again = () => {
      if (!mutatingNow.current && checkingNow.current === null) void read(null, true);
    };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [key, read]);

  const check = useCallback(
    (name?: string) => {
      if (!mutatingNow.current && checkingNow.current === null) void read(name ?? '', true);
    },
    [read]
  );

  const recheck = useCallback(
    (name: string) => {
      if (mutatingNow.current) return;
      // A check under way read the domains with what the sign-in allowed before: its answer is let go.
      interruptCheck('Stopped to check again with what the sign-in allows now.');
      void read(name, true);
    },
    [read, interruptCheck]
  );

  const add = useCallback(
    async (name: string, { www = false, replace }: { www?: boolean; replace?: string } = {}): Promise<boolean> => {
      const at = scope.current;
      const e = epoch.current;
      if (!at || mutatingNow.current || hasActiveRemoval(at) || busyNow.current || !writableNow.current) return false;
      const bindingId = at.slice(at.indexOf('\n') + 1);
      const op = ++mutatingOp.current;
      mutatingNow.current = true;
      setAdding(name);
      setFailure(null);
      setMissingCheck((prev) => (prev?.name === name ? null : prev));
      // A read or check on its way was asked before this domain was added.
      reads.current++;
      stop();
      interruptCheck('Stopped while adding a domain.');
      const noteBefore = recordsLeft.get(bindingId)?.[name];
      try {
        const r: HostingDomainResult = await api.project
          .hostingAddDomain({ bindingId, name, ...(www ? { www: true } : {}), ...(replace ? { replace } : {}) })
          .catch(() => ({ ok: false as const, code: 'failed' as const, message: `${name} could not be added. Try again.` }));
        // Its record is in use again, whatever the dialog shows by now; a note from a removal since this add began stays.
        // Records it replaced that could not be kept (#3327) are said the same way, after any such note: nothing else
        // would tell of them. What came of its www takes the place of the note before it, said beside the domain until
        // dismissed (#3328); a note of records replaced before is the only copy of them, and stays until dismissed.
        const noteNow = recordsLeft.get(bindingId)?.[name];
        if (r.ok) {
          // Where its record was made, when the add made one (#3352), is said first, as done.
          const added = r.added ?? '';
          const wwwMade = r.www?.status === 'made' ? `Visitors at www.${r.domain.name} are sent to ${r.domain.name}.` : '';
          const wwwSaid = r.www?.status === 'skipped' ? r.www.reason : '';
          const wwwNeed = r.www?.status === 'skipped' ? r.www.permission : undefined;
          if (r.note)
            keepLeft(
              bindingId,
              r.domain.name,
              [noteNow && noteNow !== noteBefore ? noteNow.text : '', r.note, added, wwwMade || wwwSaid].filter(Boolean).join(' '),
              'warn',
              r.note,
              wwwNeed
            );
          else if (noteNow === noteBefore) {
            const kept = noteNow?.replaced;
            if ((added || wwwMade) && !wwwSaid && !kept)
              keepLeft(bindingId, r.domain.name, [added, wwwMade].filter(Boolean).join(' '), 'done');
            else keepLeft(bindingId, r.domain.name, [kept, added, wwwMade || wwwSaid].filter(Boolean).join(' '), 'warn', kept, wwwNeed);
          }
        }
        if (scope.current !== at || e !== epoch.current) return false;
        if (r.ok) {
          setNotes(({ [r.domain.name]: _gone, ...rest }) => rest);
          setRemoveErrors(({ [r.domain.name]: _gone, ...rest }) => rest);
          setDomains((now) => {
            const list = now ?? [];
            const next = list.some((d) => d.name === r.domain.name)
              ? list.map((d) => (d.name === r.domain.name ? r.domain : d))
              : [...list, r.domain];
            shown.current = next;
            seen.current = signature(next);
            return next;
          });
        } else
          setFailure({
            name,
            code: r.code,
            message: r.message || `${name} could not be added. Try again.`,
            ...(r.code === 'dns-conflict' && r.records.length
              ? { conflict: { zone: r.zone, records: r.records, confirm: r.confirm } }
              : {}),
            ...(r.code === 'permission-required' && r.permission ? { permission: r.permission } : {})
          });
        return r.ok;
      } finally {
        if (op === mutatingOp.current && scope.current === at && e === epoch.current) {
          mutatingNow.current = false;
          setAdding(null);
          // Read again whatever came of it: what the host has now, and the timer started afresh.
          void read(null, true);
        }
      }
    },
    [read, stop, interruptCheck]
  );

  const remove = useCallback(
    async (name: string, choice?: { restore: boolean; confirm?: string }): Promise<boolean> => {
      const at = scope.current;
      const e = epoch.current;
      if (!at || mutatingNow.current || hasActiveRemoval(at) || busyNow.current || !writableNow.current) return false;
      const bindingId = at.slice(at.indexOf('\n') + 1);
      const op = ++mutatingOp.current;
      mutatingNow.current = true;
      removingNow.current = true;
      let inFlight = activeRemovals.get(at);
      if (!inFlight) activeRemovals.set(at, (inFlight = new Set()));
      inFlight.add(name);
      onRemovingChangeRef.current?.(true);
      setRemoving(name);
      setRemoveErrors(({ [name]: _gone, ...rest }) => rest);
      setMissingCheck((prev) => (prev?.name === name ? null : prev));
      // A read or check on its way was asked before this domain was removed.
      reads.current++;
      stop();
      interruptCheck('Stopped while removing a domain.');
      let removedOk = false;
      try {
        const r: HostingRemoveDomainResult = await api.project
          .hostingRemoveDomain({
            bindingId,
            name,
            ...(choice?.restore ? { restore: true } : {}),
            ...(choice?.confirm ? { confirm: choice.confirm } : {})
          })
          .catch(() => ({ ok: false as const, code: 'failed' as const, message: `${name} could not be removed. Try again.` }));
        removedOk = r.ok;
        // Kept whatever the dialog shows by now: nothing else would tell the author of it. Nor of records adding it
        // replaced that could not be kept (#3327): what the removal left is said before them.
        const was = recordsLeft.get(bindingId)?.[name];
        if (r.ok)
          keepLeft(
            bindingId,
            name,
            was?.replaced ? [r.left, was.replaced].filter(Boolean).join(' ') : (r.left ?? ''),
            'warn',
            was?.replaced
          );
        if (scope.current !== at || e !== epoch.current) return false;
        if (r.ok) {
          setNotes(({ [name]: _gone, ...rest }) => rest);
          setRemoveErrors(({ [name]: _gone, ...rest }) => rest);
          setDomains((now) => {
            const next = (now ?? []).filter((d) => d.name !== name);
            shown.current = next;
            seen.current = signature(next);
            return next;
          });
          setLastRemoved({ name, seq: ++checkSeq.current });
          // Start the live-address refresh before releasing Publish, so Publish never reads the removed domain.
          onRemovedRef.current?.();
        } else {
          setRemoveErrors((now) => ({ ...now, [name]: r.message || `${name} could not be removed. Try again.` }));
          const need = r.code === 'permission-required' ? r.permission : undefined;
          setRemoveNeeds(({ [name]: _was, ...rest }) => (need ? { ...rest, [name]: need } : rest));
        }
        return r.ok;
      } finally {
        const set = activeRemovals.get(at);
        set?.delete(name);
        if (set && set.size === 0) activeRemovals.delete(at);
        if (op === mutatingOp.current && scope.current === at && e === epoch.current) {
          mutatingNow.current = false;
          removingNow.current = false;
          onRemovingChangeRef.current?.(false);
          setRemoving(null);
          // Reconcile with what the host actually has now, and restart the timer if anything is still waiting.
          void read(null, true);
        } else {
          notifyRemovals(at, removedOk);
        }
      }
    },
    [read, stop, interruptCheck]
  );

  const dismissLeft = useCallback((name: string) => keepLeft(targetId, name, ''), [targetId]);

  return {
    domains: key ? domains : null,
    problem: key ? problem : '',
    checking: key ? checking : null,
    adding: key ? adding : null,
    removing: key ? removing : null,
    failure: key ? failure : null,
    notes: key ? notes : {},
    lastRead: key ? lastRead : null,
    removeErrors: key ? removeErrors : {},
    removeNeeds: key ? removeNeeds : {},
    left: key ? left : NONE_LEFT,
    missingCheck: key ? missingCheck : null,
    lastManual: key ? lastManual : null,
    lastRemoved: key ? lastRemoved : null,
    check,
    recheck,
    add,
    remove,
    dismissLeft,
    dismissFailure: () => setFailure(null)
  };
}

type Tone = 'wait' | 'todo' | 'idle' | 'live' | 'failed';

/** A refusal about the address itself, rather than about reaching the host. */
const ADDRESS_REFUSED: ReadonlySet<HostingErrorCode | 'dns-conflict'> = new Set<HostingErrorCode | 'dns-conflict'>([
  'domain-in-use',
  'managed-dns-required',
  'invalid',
  'dns-conflict'
]);

/** Where a domain stands, in the words of its chip and of its longer explanation. */
interface DomainStanding {
  label: string;
  tone: Tone;
  text: string;
  /** Something at the registrar or here waits for the author: the row is a fold over it. */
  acts: boolean;
}

/**
 * Who runs the DNS of the records named `names` (#3330), or null until that is known. Asked again with each `check`, as
 * the author may move the DNS meanwhile; an answer for other names is dropped.
 */
function useDnsManager(names: string[], check: number): DnsManager | null {
  const key = [...new Set(names)].sort().join('\n');
  const [found, setFound] = useState<{ key: string; manager: DnsManager | null }>({ key: '', manager: null });
  useEffect(() => {
    // No longer shown: what was found may be out of date by the time it is.
    if (!key) return setFound((was) => (was.key ? { key: '', manager: null } : was));
    let dropped = false;
    void api.project
      .hostingDnsManager(key.split('\n'))
      .catch(() => null)
      .then((manager) => !dropped && setFound({ key, manager: manager ?? null }));
    return () => void (dropped = true);
  }, [key, check]);
  return key && found.key === key ? found.manager : null;
}

/** "Google Cloud DNS or Squarespace": the companies `dns` may be, '' when they aren't known. */
const companiesOf = (dns: DnsManager | null) => dns?.companies.map((c) => c.name).join(' or ') ?? '';
/** "a.example, b.example and c.example": the domains `dns`’s nameservers are under. */
const nameserversOf = (dns: DnsManager) => new Intl.ListFormat('en-GB').format(dns.nameservers);

/** Where `records` go, by who runs the DNS of `name`. */
function whereToAdd(name: string, records: string, dns: DnsManager | null): string {
  if (dns?.companies.length) return `Add ${records} at ${companiesOf(dns)}, where ${dns.zone}’s DNS is managed.`;
  if (dns) return `Add ${records} in ${dns.zone}’s DNS settings: its DNS is managed by ${nameserversOf(dns)}.`;
  return `Add ${records} where ${name}’s DNS is managed, usually the company you registered it with.`;
}

/**
 * What a domain waiting for its records says, and who runs their DNS once that is known: the Cloudflare account that
 * keeps it, when the host found it there but could not add them itself (#3352).
 */
function recordsText(d: HostingDomain, host: string, dns: DnsManager | null): string {
  const one = d.records.length === 1;
  const records = one ? 'this record' : 'these records';
  const where = !d.cloudflareDns
    ? d.dnsAction?.kind === 'allow'
      ? `${whereToAdd(d.name, records, dns)} Or allow DNS Write: if its zone is on this Cloudflare account, SiteOrigin Studio can then add the CNAME record itself.`
      : whereToAdd(d.name, records, dns)
    : d.dnsAction?.kind === 'add'
      ? `SiteOrigin Studio can add ${records} in the Cloudflare DNS of ${d.cloudflareDns.zone} (${d.cloudflareDns.account}), or you can add ${one ? 'it' : 'them'} there yourself.`
      : `Add ${records} in the Cloudflare DNS of ${d.cloudflareDns.zone} (${d.cloudflareDns.account}): SiteOrigin Studio can’t change the DNS there.`;
  return `${where} If ${one ? 'it’s' : 'they’re'} already there, ${host} can take up to 48 hours to see ${one ? 'it' : 'them'}.`;
}

/**
 * Each company's own help on changing DNS records. A later answer can take a focused link away: focus then goes to the
 * domain's row, or to the choice picked where the host refused it and there is no row.
 */
function DnsHelp({ dns }: { dns: DnsManager | null }) {
  const place = useRef<HTMLSpanElement>(null);
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (!focused.current || place.current?.contains(document.activeElement)) return;
    focused.current = false;
    const now = document.activeElement;
    if (now && now !== document.body) return;
    const row = place.current?.closest('[data-testid="publish-domain"]');
    const back =
      row?.querySelector<HTMLElement>('[data-testid="publish-domain-toggle"]') ??
      place.current?.closest('[data-testid="publish-domain-managed"]')?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    back?.focus();
  });
  // A button taken away is no longer in the page as it blurs; one the author left is.
  return (
    <span
      ref={place}
      className="publish-domain-dns-help"
      data-testid="publish-domain-dns-help"
      hidden={!dns?.companies.length}
      onFocus={() => (focused.current = true)}
      onBlur={(e) => e.target.isConnected && (focused.current = false)}
    >
      {dns?.companies.map((c) => (
        <button data-external-link key={c.name} type="button" className="link-btn" onClick={() => void api.app.openExternal(c.help)}>
          {c.name} DNS help <ExternalLink size={12} aria-hidden />
        </button>
      ))}
    </span>
  );
}

/** What each status is called, and what it means for the author. */
function standingOf(d: HostingDomain, provider: HostingProviderId, host: string, usingWww: string | null): DomainStanding {
  switch (d.status) {
    case 'waiting-dns':
      if (d.needsManagedDns && usingWww)
        return {
          label: 'Not used',
          tone: 'idle',
          acts: true,
          text: `${usingWww} is used instead. Forward ${d.name} to https://${usingWww} once ${usingWww} is live, so visitors who type ${d.name} arrive there.`
        };
      if (d.needsManagedDns) return { label: 'Choose setup', tone: 'todo', acts: true, text: '' };
      return d.records.length
        ? {
            label: d.records.length === 1 ? 'Record needed' : 'Records needed',
            tone: 'todo',
            acts: true,
            text: recordsText(d, host, null)
          }
        : {
            label: 'Setting up DNS',
            tone: 'wait',
            acts: false,
            text: `${host} is setting up ${d.name}’s DNS itself. This can take a few minutes, and up to 48 hours.`
          };
    case 'verifying':
      return provider === 'netlify'
        ? {
            label: 'Confirming HTTPS',
            tone: 'wait',
            acts: false,
            text: `Netlify issued the HTTPS certificate and is confirming ${d.name} responds over HTTPS.`
          }
        : { label: 'Checking DNS', tone: 'wait', acts: false, text: `${host} found the records and is checking them.` };
    case 'issuing-certificate':
      return {
        label: 'Securing HTTPS',
        tone: 'wait',
        acts: false,
        text: `${host} is issuing the HTTPS certificate for ${d.name}. This usually takes a few minutes, sometimes up to an hour.`
      };
    case 'live':
      return { label: 'Live', tone: 'live', acts: false, text: `Your website is live at https://${d.name}.` };
    case 'failed':
      return {
        label: 'Setup failed',
        tone: 'failed',
        acts: true,
        text: d.reason
          ? `${d.reason} ${host}’s domain settings show what ${d.name} needs. Fix it there or in its DNS records, then check again.`
          : `${host} gave no reason. Look at ${d.name} in ${host}’s domain settings, then check again.`
      };
  }
}

const CHIP_TONE: Record<Tone, string> = { wait: '', todo: ' amber', idle: '', live: ' green', failed: ' red' };

function StatusChip({
  domain,
  standing,
  address,
  doing
}: {
  domain: HostingDomain;
  standing: DomainStanding;
  /** A live domain that is the website's address. */ address: boolean;
  /** What is being done to it now, said in place of where it stands. */ doing: string;
}) {
  const Icon = doing
    ? Clock
    : standing.tone === 'live'
      ? CircleCheck
      : standing.tone === 'failed'
        ? CircleAlert
        : standing.tone === 'idle'
          ? CornerDownRight
          : standing.tone === 'todo'
            ? domain.needsManagedDns
              ? Split
              : SquarePen
            : domain.status === 'issuing-certificate'
              ? ShieldCheck
              : Clock;
  return (
    <span
      className={`badge publish-domain-status${doing ? '' : CHIP_TONE[standing.tone]}`}
      data-testid="publish-domain-status"
      data-tone={standing.tone}
    >
      <Icon aria-hidden />
      {doing || (address ? `${standing.label}, website address` : standing.label)}
    </span>
  );
}

/** A domain name, shortened in its middle when its column has no room, so both its start and the domain it ends in show. */
function DomainName({ name }: { name: string }) {
  const end = name.length > 30 ? 16 : 0;
  return (
    <code className="publish-domain-name">
      <span className="publish-domain-name-start">{end ? name.slice(0, -end) : name}</span>
      {end > 0 && <span className="publish-domain-name-end">{name.slice(-end)}</span>}
    </code>
  );
}

/** A host name or value, which may wrap after a dot, comma, equals sign or hyphen rather than inside a label. */
const Breakable = ({ text }: { text: string }) => (
  <>
    {text.split(/(?<=[.,=-])/).map((part, i) => (
      <Fragment key={i}>
        {i > 0 && <wbr />}
        {part}
      </Fragment>
    ))}
  </>
);

/** One record as the DNS provider's form asks for it: its type, its name, and what it points to, each copied on its own. */
function RecordRow({ record, alternative }: { record: HostingDnsRecord; alternative?: boolean }) {
  return (
    <tr className={alternative ? 'is-alternative' : undefined} data-testid="publish-domain-record" data-type={record.type}>
      <td data-label="Type">
        <code>{record.type}</code>
      </td>
      <td data-label="Name/Host">
        <span className="publish-domain-cell">
          <code data-testid="publish-domain-record-name">
            <Breakable text={record.name} />
          </code>
          <CopyText compact text={record.name} what={`the name of the ${record.type} record`} />
        </span>
      </td>
      <td data-label="Value/Points to">
        <span className="publish-domain-cell">
          <code data-testid="publish-domain-record-value">
            <Breakable text={record.value} />
          </code>
          <CopyText compact text={record.value} what={`the value of the ${record.type} record`} />
        </span>
      </td>
    </tr>
  );
}

/** A name that reads as one a person registers: one label and an ending, or one under a country's own (example.co.uk). */
const REGISTERED = /^[^.]+\.(?:[a-z]{2,}|(?:co|com|org|net|ac|gov)\.[a-z]{2})$/;

/**
 * How DNS providers differ over Name/Host: most add the domain themselves, so it is said as a condition on what theirs shows.
 * The zone is the one the nameservers gave (`dns`), else certain only for a name like example.com, or www on one: only then is an entry given.
 */
function recordHint(domain: string, records: HostingDnsRecord[], dns: DnsManager | null): string {
  const zone = dns
    ? dns.zone
    : REGISTERED.test(domain)
      ? domain
      : domain.startsWith('www.') && REGISTERED.test(domain.slice(4))
        ? domain.slice(4)
        : null;
  if (!zone)
    return 'If your DNS provider shows the end of a name beside Name/Host, enter only the part before it, or @ if nothing is left.';
  const names = [...new Set(records.flatMap((r) => [r, ...(r.or ?? [])]).map((r) => r.name))];
  const under = names.filter((n) => n.endsWith(`.${zone}`)).map((n) => n.slice(0, -zone.length - 1));
  return [
    under.length
      ? `If your DNS provider shows .${zone} beside Name/Host, enter only ${under.length === 1 ? under[0] : 'the part before it'}.`
      : '',
    // A CNAME can't go at a zone's own name, so @ is never suggested for one.
    records.some((r) => r.name === zone && r.type !== 'CNAME') ||
    records.some((r) => r.or?.some((o) => o.name === zone && o.type !== 'CNAME'))
      ? `For ${zone} itself, some DNS providers want @.`
      : ''
  ]
    .filter(Boolean)
    .join(' ');
}

/** The longest value shown, in characters, between the column's heading and a 32-character ownership code: the rest of the width is the names'. */
const valueWidth = (records: HostingDnsRecord[]) =>
  Math.min(32, Math.max(14, ...records.flatMap((r) => [r, ...(r.or ?? [])]).map((r) => r.value.length)));

function RecordTable({
  records,
  caption,
  domain,
  dns
}: {
  records: HostingDnsRecord[];
  caption: string;
  dns: DnsManager | null;
  /** The domain the records are for: the hint is written for it. */ domain: string;
}) {
  const hint = recordHint(domain, records, dns);
  return (
    <>
      <table
        className="publish-domain-records"
        style={{ '--value-ch': valueWidth(records) } as CSSProperties}
        data-testid="publish-domain-records"
      >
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
            <RecordGroup key={i} record={r} dns={dns} />
          ))}
        </tbody>
      </table>
      {hint && (
        <p className="publish-domain-hint" data-testid="publish-domain-hint">
          {hint}
        </p>
      )}
    </>
  );
}

function RecordGroup({ record, dns }: { record: HostingDnsRecord; dns: DnsManager | null }) {
  return (
    <>
      <RecordRow record={record} />
      {record.or && record.or.length > 0 && (
        <>
          <tr className="publish-domain-or">
            <td colSpan={3}>
              Or, if {companiesOf(dns) || 'your DNS provider'} has no {record.type}
              {record.type === 'ALIAS' ? ' or ANAME' : ''} records, add {record.or.length === 1 ? 'this one' : 'one of these'} instead:
            </td>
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
 * domain forwarded to it, or the DNS moved in the host's own dashboard, email records checked first. Each is
 * a short choice that shows its steps once picked. `www` is null where the host takes no subdomain on outside DNS
 * either (a Cloudflare Worker): the one way on then shows its steps at once.
 */
function ManagedDnsChoices({
  name,
  host,
  www,
  attached,
  settings,
  disabled,
  shown,
  check,
  onUseWww
}: {
  /** On screen: who runs the DNS is asked only then. */ shown: boolean;
  /** The latest check's number: who runs the DNS is asked again with each. */ check: number;
  name: string;
  host: string;
  www: string | null;
  /** The host has the domain already, waiting for its DNS; else it refused it. */ attached: boolean;
  settings: string;
  disabled: boolean;
  onUseWww: (www: string) => void;
}) {
  const [picked, setPicked] = useState<'www' | 'move' | null>(null);
  const way = www ? picked : 'move';
  const dns = useDnsManager(shown && www && way === 'www' ? [www] : [], check);
  return (
    <div className="publish-domain-managed" data-testid="publish-domain-managed" role="group" aria-label={`Ways to connect ${name}`}>
      <p className="publish-domain-text">
        {/* A refusal has just said the first part. */}
        {attached && `To use ${name} itself, ${host} needs to manage its DNS. `}SiteOrigin Studio never changes your nameservers.
      </p>
      {www && (
        <Segmented
          cards
          full
          label={`How to connect ${name}`}
          value={picked}
          onChange={setPicked}
          options={[
            { value: 'www', name: 'Use www instead', label: 'Use www instead', detail: 'Keep your current nameservers.' },
            { value: 'move', name: `Move DNS to ${host}`, label: `Move DNS to ${host}`, detail: 'Use the address without www.' }
          ]}
        />
      )}
      {way === 'www' && www && (
        <div className="publish-domain-steps" data-testid="publish-domain-choice-www">
          <ol>
            <li>
              Add {www} here. {host} says which record it needs.
            </li>
            <li>
              {whereToAdd(name, 'that record', dns)} <DnsHelp dns={dns} />
            </li>
            <li>
              Once {www} is live, set up forwarding from {name} to https://{www}, so visitors who type {name} arrive there.
            </li>
          </ol>
          <button type="button" className="btn" aria-disabled={disabled || undefined} onClick={() => !disabled && onUseWww(www)}>
            Add {www}
          </button>
        </div>
      )}
      {way === 'move' && (
        <div className="publish-domain-steps" data-testid="publish-domain-choice-move">
          <ol>
            <li>
              Add {name} in {host}’s dashboard.
            </li>
            <li data-testid="publish-domain-email-warning">
              <TriangleAlert size={13} aria-hidden /> Check that {host} copied your email records (MX, SPF, DKIM and DMARC). Without them,
              email to {name} stops arriving.
            </li>
            <li>
              At your registrar, change {name}’s nameservers to the ones {host} gives you.
            </li>
            <li>
              {attached
                ? `Once ${host} shows the domain as active, choose Check now here.`
                : `Once ${host} shows the domain as active, add ${name} here again.`}
            </li>
          </ol>
          <button data-external-link type="button" className="btn" onClick={() => void api.app.openExternal(settings)}>
            Open {host} dashboard <ExternalLink size={12} aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * One domain on one line: its name, its chip and an overflow menu. One the author has something to do for is a fold
 * over it; one only on its way says more at the top of its menu, and on the menu's button.
 */
function DomainRow({
  domain,
  standing,
  host,
  kind,
  settings,
  usingWww,
  open,
  disabled,
  writable,
  mutating,
  sectionOpen,
  check,
  checkDisabled,
  removingThis,
  lookingUp,
  removeDisabled,
  note,
  removeError,
  allow,
  allowDns,
  onAddRecord,
  menu,
  menuReturn,
  onOpen,
  onCheck,
  onRemove,
  onUseWww,
  offer
}: {
  domain: HostingDomain;
  standing: DomainStanding;
  host: string;
  kind: HostingBinding['kind'];
  settings: string;
  /** The www domain used in place of this one, when it is. */
  usingWww: string | null;
  open: boolean;
  disabled: boolean;
  writable: boolean;
  mutating: boolean;
  /** The section's own fold is open: who runs the domain's DNS is asked only while its row shows. */
  sectionOpen: boolean;
  /** The latest check's number: who runs the domain's DNS is asked again with each. */
  check: number;
  checkDisabled: boolean;
  removingThis: boolean;
  /** Its DNS is being looked at, before its Remove confirmation opens. */
  lookingUp: boolean;
  removeDisabled: boolean;
  /** What its last TXT check came to, when the host refused it. */
  note?: string;
  /** What its last Remove came to, when the host refused it. */
  removeError?: string;
  /** Allowing what a browser sign-in lacked for that Remove (#2637). */
  allow?: ReactNode;
  /** Allowing DNS Write, for a sign-in that sees no zone for a name Cloudflare serves the DNS of (#4006). */
  allowDns?: ReactNode;
  /** Adding its record in the Cloudflare zone found for it, which the sign-in allows now (#4006). */
  onAddRecord?: () => void;
  menu: ReturnType<typeof useMenu>;
  /** Where focus goes when this row's menu closes: its button, or the row that took its place. */
  menuReturn: (name: string) => HTMLElement | null;
  onOpen: (open: boolean) => void;
  onCheck: () => void;
  onRemove: () => void;
  onUseWww: (www: string) => void;
  offer: { url: string; editable: boolean; reason: string; current: boolean; onUse: () => void } | null;
}) {
  const ids = useId();
  const folds = standing.acts || !!note || !!removeError;
  const about = standing.acts ? '' : standing.text;
  const shown = open && sectionOpen;
  const showsRecords = domain.status === 'waiting-dns' && !domain.needsManagedDns && domain.records.length > 0;
  // A Cloudflare zone the host found the records' place in (#3352) is where they go: no other company is asked about.
  const looked = useDnsManager(shown && showsRecords && !domain.cloudflareDns ? domain.records.map((r) => r.name) : [], check);
  const dns: DnsManager | null = domain.cloudflareDns ? { zone: domain.cloudflareDns.zone, companies: [], nameservers: [] } : looked;
  const items = (): MenuItem[] => [
    { heading: domain.name, wrap: true },
    ...(about ? [{ id: 'about', label: about, info: true }] : []),
    { id: 'check', label: 'Check now', icon: <RefreshCw />, disabled: checkDisabled, onSelect: onCheck },
    ...(offer && !offer.current
      ? [
          {
            id: 'address',
            label: 'Use as website address and publish',
            icon: <Globe />,
            description: offer.reason || 'Links in search results, social previews, the sitemap and RSS use it.',
            disabled: disabled || !offer.editable,
            onSelect: offer.onUse
          }
        ]
      : []),
    ...(writable
      ? [
          { separator: true },
          { id: 'remove', label: 'Remove…', icon: <Trash2 />, danger: true, disabled: removeDisabled, onSelect: onRemove }
        ]
      : [])
  ];
  // Read again while the menu is open: a check can move the domain on under it.
  const itemsNow = useRef(items);
  itemsNow.current = items;
  const line = (
    <>
      <DomainName name={domain.name} />
      <StatusChip
        domain={domain}
        standing={standing}
        address={!!offer?.current}
        doing={removingThis ? 'Removing…' : lookingUp ? 'Checking DNS…' : ''}
      />
    </>
  );
  return (
    <li className="publish-domain" data-testid="publish-domain" data-domain={domain.name} data-status={domain.status}>
      {folds ? (
        <button
          type="button"
          className="publish-domain-line"
          data-testid="publish-domain-toggle"
          aria-expanded={open}
          aria-controls={`${ids}-body`}
          onClick={() => onOpen(!open)}
        >
          <DisclosureMark />
          {line}
        </button>
      ) : (
        <div className="publish-domain-line">
          <span aria-hidden />
          {line}
          {/* What a waiting status means, read with it: the menu and its button say it on screen. */}
          {standing.tone === 'wait' && <span className="sr-only">{about}</span>}
        </div>
      )}
      <Tooltip label="Actions" state={about || undefined}>
        <button
          type="button"
          className="icon-btn sm publish-domain-menu"
          data-testid="publish-domain-menu"
          aria-label={`Actions for ${domain.name}`}
          {...menu.triggerProps(`domain:${domain.name}`)}
          onClick={(e) =>
            menu.openAt(e.currentTarget, () => itemsNow.current(), `Actions for ${domain.name}`, {
              returnTo: () => menuReturn(domain.name)
            })
          }
        >
          <Ellipsis />
        </button>
      </Tooltip>
      {folds && (
        <div className="publish-domain-body" id={`${ids}-body`} hidden={!open}>
          {note && (
            <p className="publish-env-failure" data-testid="publish-domain-note">
              <CircleAlert size={13} aria-hidden /> {note}
            </p>
          )}
          {removeError && (
            <p className="publish-env-failure" role="alert" data-testid="publish-domain-remove-error">
              <CircleAlert size={13} aria-hidden /> Couldn’t remove {domain.name}. {removeError}
            </p>
          )}
          {removeError && allow}
          {standing.acts && standing.text && (
            <p className="publish-domain-text" data-testid="publish-domain-text">
              {showsRecords ? recordsText(domain, host, dns) : standing.text}
            </p>
          )}
          <DnsHelp dns={dns} />
          {domain.status === 'failed' && (
            <span>
              <button
                data-external-link
                type="button"
                className="btn"
                data-testid="publish-domain-settings"
                onClick={() => void api.app.openExternal(settings)}
              >
                Open {host} domain settings <ExternalLink size={12} aria-hidden />
              </button>
            </span>
          )}
          {showsRecords && (
            <RecordTable records={domain.records} caption={`DNS records for ${domain.name}`} domain={domain.name} dns={dns} />
          )}
          {allowDns}
          {onAddRecord && (
            <span>
              <button
                type="button"
                className="btn primary"
                data-testid="publish-domain-add-record"
                disabled={disabled || mutating}
                onClick={onAddRecord}
              >
                Add DNS record
              </button>
            </span>
          )}
          {domain.status === 'waiting-dns' && domain.needsManagedDns && !usingWww && (
            <ManagedDnsChoices
              name={domain.name}
              host={host}
              www={kind === 'worker' || domain.name.startsWith('www.') || !writable ? null : `www.${domain.name}`}
              attached
              settings={settings}
              disabled={disabled || mutating}
              shown={shown}
              check={check}
              onUseWww={onUseWww}
            />
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Every domain's state in the fold's own line, one fact each: each by name while they are few, else how many stand
 * where. The facts can hold commas, so they are laid out apart (Facts), never joined into one string.
 */
function foldSummary(
  list: readonly HostingDomain[],
  standingFor: (d: HostingDomain) => DomainStanding,
  acting: (d: HostingDomain) => boolean,
  address: string | null,
  /** A live domain that can be the website's address. */ offered: string | null
): string[] {
  if (list.length <= 2)
    return list.map(
      (d) =>
        `${d.name}: ${standingFor(d).label}${d.name === address ? ', website address' : d.name === offered ? ', can be your website’s address' : ''}`
    );
  const count = { need: 0, going: 0, live: 0, idle: 0 };
  for (const d of list) {
    const s = standingFor(d);
    if (s.tone === 'idle') count.idle++;
    else if (acting(d)) count.need++;
    else if (s.tone === 'live') count.live++;
    else count.going++;
  }
  return [
    address && `website address ${address}`,
    count.need && `${count.need} ${count.need === 1 ? 'needs' : 'need'} you`,
    count.going && `${count.going} in progress`,
    count.live && `${count.live} live`,
    count.idle && `${count.idle} not used`,
    offered && `${offered} can be your website’s address`
  ].filter((fact): fact is string => !!fact);
}

/**
 * What a check the author asked for found, in the same words on screen and in the announcement. `told`: domains whose own
 * change is said beside it (a status that moved on, one no longer listed). A failed check says why in its row; the line
 * says which domain, the announcement says it in full.
 */
const checkNews = (m: DomainCheckResult, told: ReadonlySet<string> = new Set(), spoken = false) => {
  const changed = (m.changed ?? []).filter((name) => !told.has(name));
  const gone = (m.gone ?? []).filter((name) => !told.has(name));
  return [
    m.failed && !spoken && m.failedFor?.length ? `Couldn’t check ${m.failedFor.join(', ')}.` : '',
    m.unchanged && !m.failed ? 'Nothing new.' : '',
    changed.length ? `New details for ${changed.join(', ')}.` : '',
    gone.length ? `${gone.join(', ')} ${gone.length === 1 ? 'is' : 'are'} no longer listed.` : ''
  ]
    .filter(Boolean)
    .join(' ');
};

/**
 * The section's one line about freshness: whether it reads the host on its own, when it last did, what a check the
 * author asked for found, and Check now. A host that couldn't be read says so here, over what was read before. What a
 * check found comes after Check now, so the button stays under the pointer that pressed it.
 */
function CheckLine({
  state,
  host,
  polling,
  retrying,
  disabled
}: {
  state: HostingDomainsState;
  host: string;
  polling: boolean;
  /** The host could not be read, and is asked again on its own. */ retrying: boolean;
  disabled: boolean;
}) {
  const { lastRead, lastManual, missingCheck, problem, checking } = state;
  const time = lastRead && <time dateTime={lastRead.at}>{clock(lastRead.at)}</time>;
  const found =
    !problem && checking === null && lastManual && lastRead && lastManual.seq === lastRead.seq
      ? [missingCheck?.text, checkNews(lastManual)].filter(Boolean).join(' ')
      : '';
  return (
    <div className={`publish-domains-line${problem ? ' is-problem' : ''}`} data-testid="publish-domains-line" data-check={lastRead?.seq}>
      {problem && <CircleAlert size={13} aria-hidden />}
      <div className="publish-domains-line-text">
        <p data-testid={problem ? 'publish-domains-problem' : polling ? 'publish-domains-auto' : undefined}>
          {problem ? (
            <>
              <span className="publish-domains-failed">{problem}</span> {time && <>Last successful check at {time}.</>}{' '}
              {retrying && 'Trying again automatically.'}
            </>
          ) : time ? (
            <>
              {polling ? 'Checks automatically, last checked ' : 'Last checked '}
              {time}
            </>
          ) : (
            `Checking ${host}…`
          )}
        </p>
        {(lastRead || problem) && (
          <button
            type="button"
            className="link-btn"
            data-testid="publish-domains-check"
            aria-disabled={disabled || undefined}
            onClick={() => !disabled && state.check()}
          >
            {checking !== null ? 'Checking…' : 'Check now'}
          </button>
        )}
        {found && (
          <span className="publish-domains-found" data-testid={missingCheck ? 'publish-domains-missing-check' : 'publish-domains-found'}>
            {found}
          </span>
        )}
      </div>
    </div>
  );
}

/** A domain row to put focus on, by name, else by where it was; `first`: a control in it to prefer over its menu. */
interface FocusPlace {
  name: string;
  index: number;
  first?: string;
}

/** The Your own domain section of the bound host's card. */
export function PublishDomainsSection({
  hosting,
  opening,
  readOnly,
  editable,
  publishBlocked,
  disabled,
  onUseAsPublicUrl,
  onDomainRemoved,
  onRemovingChange,
  onChecked,
  askedAddress,
  onRevealable,
  publishedAddress
}: PublishDomainsProps & {
  hosting: Pick<HostingState, 'binding' | 'connections' | 'refused' | 'busy'>;
  disabled: boolean;
  /** Where the publish whose result is shown went live: said above even when the project couldn't record it. */
  publishedAddress?: string;
}) {
  const ids = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { binding } = hosting;
  const connection = binding ? hosting.connections?.find((c) => c.provider === binding.provider) : undefined;
  // The account the target was chosen with, still connected: another account at the same host is not it.
  const reachable =
    !!binding &&
    !!connection?.available &&
    !!connectedAccount(connection, binding.connectionId) &&
    !hosting.refused.includes(binding.provider);
  const supported = reachable && !!connection?.capabilities.targets[binding!.kind]?.domains;
  const writable = !readOnly;
  const scopeKey = supported && opening && binding ? `${opening}\n${binding.id}` : '';
  const state = useHostingDomains(opening, binding, supported, hosting.busy, writable, onDomainRemoved, onRemovingChange, onChecked);
  const hostLabel = binding ? HOSTING_PROVIDER_LABELS[binding.provider] : '';
  const provider: HostingProviderId = binding?.provider ?? 'netlify';

  // Live region always mounted: announces manual check results (even same-minute repeats), removals, and status changes.
  const [announce, setAnnounce] = useState({ text: '', tick: 0 });
  const lastSaid = useRef('');
  const pendingSay = useRef('');
  const announceRaf = useRef(0);
  const focusRaf = useRef(0);
  // An open menu hides the dialog, the live region with it, from assistive technology: what is said meanwhile waits.
  const menuUp = useRef(false);
  const held = useRef('');
  const say = useCallback((message: string) => {
    if (menuUp.current) {
      held.current = [held.current, message].filter(Boolean).join(' ');
      return;
    }
    cancelAnimationFrame(announceRaf.current);
    pendingSay.current = '';
    if (message && message === lastSaid.current) {
      pendingSay.current = message;
      setAnnounce((prev) => ({ text: '', tick: prev.tick + 1 }));
    } else {
      lastSaid.current = message;
      setAnnounce((prev) => ({ text: message, tick: prev.tick + 1 }));
    }
  }, []);
  // Only schedule the repeat announcement frame after the empty live-region commit has landed in the DOM.
  useEffect(() => {
    if (announce.text !== '' || !pendingSay.current) return;
    const msg = pendingSay.current;
    announceRaf.current = requestAnimationFrame(() => {
      if (pendingSay.current !== msg) return;
      pendingSay.current = '';
      if (menuUp.current) {
        held.current = [held.current, msg].filter(Boolean).join(' ');
        return;
      }
      setAnnounce((prev) => ({ text: msg, tick: prev.tick + 1 }));
    });
  }, [announce]);
  useEffect(
    () => () => {
      cancelAnimationFrame(announceRaf.current);
      cancelAnimationFrame(focusRaf.current);
      pendingSay.current = '';
    },
    []
  );

  const said = useRef<Map<string, string> | null>(null);
  /** The result of a check the author asked for; one of every domain has no name, and names what it found new details for. */
  const manualSaid = (manual: DomainCheckResult, moved: { name: string }[]) => {
    const news = checkNews(manual, new Set(moved.map((m) => m.name)), true);
    if (manual.failed) return [manual.text, news].filter(Boolean).join(' ');
    return [manual.name ? `${manual.name}: Checked at ${clock(manual.at)}: ${manual.text}` : `Checked at ${clock(manual.at)}.`, news]
      .filter(Boolean)
      .join(' ');
  };
  const lastProblem = useRef('');
  const lastNotes = useRef<Record<string, string>>({});
  const lastManualSeq = useRef(0);
  const lastRemovedSeq = useRef(0);
  const lastDone = useRef(state.left);
  useEffect(() => {
    const list = state.domains;
    // What an add did as asked (its www sent to it, #3328): said with the row it changed, in the one message, so only
    // once that row is listed.
    const fresh = Object.entries(state.left).filter(
      ([name, note]) => note.tone === 'done' && lastDone.current[name] !== note && list?.some((d) => d.name === name)
    );
    lastDone.current = { ...lastDone.current, ...Object.fromEntries(fresh) };
    const done = fresh.map(([, note]) => note.text);
    const manual = state.lastManual;
    const removedItem = state.lastRemoved;
    const isNewManual = !!manual && manual.seq !== lastManualSeq.current;
    if (isNewManual) lastManualSeq.current = manual.seq;
    const isNewRemoved = !!removedItem && removedItem.seq !== lastRemovedSeq.current;
    if (isNewRemoved) lastRemovedSeq.current = removedItem.seq;
    const removed = isNewRemoved ? `${removedItem.name} removed.` : null;
    // A failed read is said once: by the check that asked for it, or on its own when the host starts failing.
    const newProblem = state.problem && state.problem !== lastProblem.current && !isNewManual ? state.problem : null;
    lastProblem.current = state.problem;
    // A host's refusal to look at a TXT record: said by the check the author asked for, or once when a quiet check meets it.
    const newNotes =
      state.checking === null && !isNewManual
        ? Object.entries(state.notes)
            .filter(([name, note]) => lastNotes.current[name] !== note)
            .map(([, note]) => note)
        : [];
    lastNotes.current = state.notes;

    if (!list) {
      said.current = null;
      pendingSay.current = '';
      cancelAnimationFrame(announceRaf.current);
      if (isNewManual) {
        say(manualSaid(manual, []));
      } else if (newProblem || newNotes.length) {
        say([newProblem, ...newNotes].filter(Boolean).join(' '));
      } else {
        lastSaid.current = '';
        setAnnounce((prev) => (prev.text ? { text: '', tick: prev.tick + 1 } : prev));
      }
      return;
    }

    const before = said.current;
    const next = new Map(list.map((d) => [d.name, standingOf(d, provider, hostLabel, wwwInstead(d, list)).label]));
    said.current = next;
    const moved = before
      ? list.filter((d) => before.get(d.name) !== next.get(d.name)).map((d) => ({ name: d.name, text: `${d.name}: ${next.get(d.name)}.` }))
      : [];
    // One the host stopped listing without being removed here.
    for (const name of before?.keys() ?? [])
      if (!next.has(name) && name !== removedItem?.name) moved.push({ name, text: `${name} is no longer listed.` });

    if (isNewManual) {
      const others = moved.filter((d) => d.name !== manual.name).map((d) => d.text);
      say([removed, manualSaid(manual, moved), ...others, ...done].filter(Boolean).join(' '));
    } else if (removed || moved.length || newProblem || newNotes.length || done.length) {
      say([removed, ...moved.map((d) => d.text), newProblem, ...newNotes, ...done].filter(Boolean).join(' '));
    }
  }, [
    state.domains,
    state.problem,
    state.notes,
    state.checking,
    state.lastManual,
    state.lastRemoved,
    state.left,
    provider,
    hostLabel,
    say
  ]);

  // A check can take away what had focus (a row the host no longer lists, a fold with nothing left to do, Check now once
  // nothing is listed): focus goes to that domain's menu, else to the row that took its place, else to the add field.
  // Never when the author has moved it elsewhere.
  const focusAt = useRef<FocusPlace | null>(null);
  /** The row index of the menu that is open, for when its row is gone as it closes. */
  const indexOfMenu = useRef(0);
  const rowsIn = () => [...(sectionRef.current?.querySelectorAll<HTMLElement>('[data-testid="publish-domain"]') ?? [])];
  const placeFor = (at: FocusPlace): HTMLElement | null => {
    const rows = rowsIn();
    const row = rows.find((r) => r.dataset.domain === at.name) ?? rows[Math.min(at.index, rows.length - 1)];
    return (
      (at.first && row?.querySelector<HTMLElement>(at.first)) ||
      row?.querySelector<HTMLElement>('[data-testid="publish-domain-menu"]') ||
      inputRef.current ||
      sectionRef.current?.querySelector<HTMLElement>('summary') ||
      null
    );
  };
  const refocus = useCallback((at: FocusPlace) => {
    focusAt.current = at;
    cancelAnimationFrame(focusRaf.current);
    focusRaf.current = requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now && now !== document.body) {
        // The author is elsewhere, so nothing here is theirs to get back.
        if (!sectionRef.current?.contains(now) && !now.closest('[role="menu"]')) focusAt.current = null;
        return;
      }
      placeFor(at)?.focus();
    });
  }, []);
  // After every render, for what a publish or a lost permission takes away too: refocus only acts when focus has fallen to the page.
  useEffect(() => {
    if (focusAt.current) refocus(focusAt.current);
  });
  const trackFocus = (e: FocusEvent<HTMLElement>) => {
    // React sends on the focus of the row's own menu, which is drawn outside the section: the row keeps its place.
    if ((e.target as HTMLElement).closest('[role="menu"]')) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-testid="publish-domain"]');
    const check = (e.target as HTMLElement).closest('[data-testid="publish-domains-check"]');
    if (row) indexOfMenu.current = rowsIn().indexOf(row);
    const cue = (e.target as HTMLElement).closest('[data-testid="publish-domain-cue"]');
    focusAt.current = row
      ? { name: row.dataset.domain!, index: rowsIn().indexOf(row) }
      : cue
        ? {
            name: offeredName.current ?? '',
            index: Math.max(
              0,
              rowsIn().findIndex((r) => r.dataset.domain === offeredName.current)
            )
          }
        : check
          ? { name: '', index: 0 }
          : null;
  };
  // Left by the author, not taken away: a removed control is no longer in the page as it blurs.
  const trackBlur = (e: FocusEvent<HTMLElement>) => {
    if (!e.relatedTarget && !e.target.isConnected) return;
    // Into the row's own menu, which is drawn outside the section.
    if (e.relatedTarget instanceof Element && e.relatedTarget.closest('[role="menu"]')) return;
    if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) focusAt.current = null;
  };

  // Keep latest values in refs so an open Remove confirmation checks live state before sending IPC.
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const writableRef = useRef(writable);
  writableRef.current = writable;
  const busyRef = useRef(hosting.busy);
  busyRef.current = hosting.busy;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const domainsRef = useRef(state.domains);
  domainsRef.current = state.domains;
  // The last add's refusal as it is now: a Replace confirmed acts only on the offer still shown (#3327).
  const failureRef = useRef(state.failure);
  /** Domains whose record was last asked for from their row (#4006), not the field: a retry of one never asks for its www. */
  const rowAdds = useRef(new Set<string>());
  failureRef.current = state.failure;
  const askingRef = useRef<string | null>(null);
  const askingDomainRef = useRef<string | null>(null);
  // The domain whose DNS is being looked at, before its confirmation opens.
  const [lookingUp, setLookingUp] = useState<string | null>(null);
  /** Withdraw the Remove question, open or about to be. */
  const dropAsk = useCallback(() => {
    if (askingRef.current) withdrawConfirm(askingRef.current);
    askingRef.current = null;
    askingDomainRef.current = null;
    setLookingUp(null);
  }, []);

  // Withdraw an open Remove confirmation and cancel pending frames if the target changes or the section unmounts.
  useEffect(
    () => () => {
      pendingSay.current = '';
      cancelAnimationFrame(announceRaf.current);
      cancelAnimationFrame(focusRaf.current);
      dropAsk();
    },
    [scopeKey, dropAsk]
  );
  useEffect(() => {
    if ((!writable || hosting.busy) && askingRef.current) dropAsk();
  }, [writable, hosting.busy, dropAsk]);
  useEffect(() => {
    if (askingRef.current && askingDomainRef.current && state.domains && !state.domains.some((d) => d.name === askingDomainRef.current))
      dropAsk();
  }, [state.domains, dropAsk]);

  const saved = useStore((s) => s.snapshot?.state.site.baseUrl ?? '');
  const contentOn = useStore((s) => contentMode(s.snapshot));
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState('');
  // Opened or closed by the author: until then it opens itself only for what needs them now.
  const [foldOpen, setFoldOpen] = useState<boolean | undefined>(undefined);
  // The field for another domain, asked for once a domain is already added.
  const [addingAnother, setAddingAnother] = useState(false);
  /**
   * Whether a bare domain being added on a Cloudflare Pages project also gets its www sent to it (#3328): on until
   * unticked, but off for a browser sign-in (#2637), which allows it only once the author asks for it.
   */
  const wwwFirst = !(binding && connectedAccount(connection, binding.connectionId)?.method === 'oauth');
  const [sendWww, setSendWww] = useState(wwwFirst);
  // Rows the author opened or closed: until then, what needs them most is open.
  const [rowOpen, setRowOpen] = useState<Record<string, boolean>>({});
  const offeredName = useRef<string | null>(null);
  // A refusal that has just come opens the row it is in, even one the author closed; after that it is theirs to close.
  const shownRefusals = useRef<Record<string, string>>({});
  useEffect(() => {
    const now: Record<string, string> = { ...state.notes, ...state.removeErrors };
    const fresh = Object.keys(now).filter((name) => shownRefusals.current[name] !== now[name]);
    shownRefusals.current = now;
    if (fresh.length) setRowOpen((open) => ({ ...open, ...Object.fromEntries(fresh.map((name) => [name, true])) }));
  }, [state.notes, state.removeErrors]);
  const menu = useMenu();
  menuUp.current = menu.isOpen;
  useEffect(() => {
    if (menu.isOpen || !held.current) return;
    // Once the dialog is back in the accessibility tree; a menu opened before then holds it again.
    const t = setTimeout(() => {
      const message = held.current;
      held.current = '';
      say(message);
    }, 150);
    return () => clearTimeout(t);
  }, [menu.isOpen, say]);
  // A record left behind is an alert of its own, which is not heard from behind an open menu: said once that closes. What
  // an add did as asked is said with its row, above.
  const lastLeft = useRef(state.left);
  useEffect(() => {
    const fresh = Object.entries(state.left).filter(([name, note]) => lastLeft.current[name] !== note && note.tone !== 'done');
    lastLeft.current = state.left;
    if (menuUp.current && fresh.length) say(fresh.map(([, note]) => note.text).join(' '));
  }, [state.left, say]);
  useEffect(() => {
    setRowOpen({});
    setSendWww(wwwFirst);
  }, [scopeKey]);
  // Opened from a first publish's next steps (#3526): unfolded, scrolled to, and its summary focused, a place that stays
  // whatever the field becomes (a domain added meanwhile turns it into Add another domain).
  const [revealAsked, setRevealAsked] = useState(0);
  const reveal = useCallback(() => (setFoldOpen(true), setRevealAsked((n) => n + 1)), []);
  useEffect(() => {
    if (!revealAsked) return;
    sectionRef.current?.scrollIntoView({ block: 'nearest' });
    sectionRef.current?.querySelector<HTMLElement>('.publish-domains-fold > summary')?.focus();
  }, [revealAsked]);
  const shown =
    !!binding &&
    reachable &&
    isCloudHostingProvider(binding.provider) &&
    (!!binding.receipt || !!state.domains?.length || Object.keys(state.left).length > 0);
  // Somewhere to add one: the field, or the host's own settings where it can't be added from here. Never read-only.
  const revealable = shown && (!supported || writable);
  useEffect(() => {
    if (!onRevealable) return;
    onRevealable(revealable ? reveal : null);
    return () => onRevealable(null);
  }, [onRevealable, revealable, reveal]);
  // A folder on the author's own web server (#2659) has no host to attach a domain at: its DNS points at the server.
  if (!binding || !reachable || !isCloudHostingProvider(binding.provider)) return null;
  const host = HOSTING_PROVIDER_LABELS[binding.provider];
  const settings = HOSTING_DOMAIN_SETTINGS[binding.provider];
  // Before the first publish there is nothing to point a domain at yet: the section comes once the website is live
  // (#2866), unless a domain is already on its way.
  const left = Object.entries(state.left);
  if (!binding.receipt && !state.domains?.length && !left.length) return null;
  if (!supported)
    return (
      // Nothing to do here, only where to do it: folded, so it never sits beside Publish as a limitation to read.
      <section ref={sectionRef} className="publish-domains is-folded" data-testid="publish-domains" data-supported="false">
        <Disclosure
          className="publish-domains-fold"
          summary="Use your own domain"
          open={foldOpen ?? false}
          onToggle={(e) => setFoldOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <p className="publish-env-intro">
            Add your domain in {host}’s domain settings. Once it is live there, it is picked up as the website’s address when you publish.
          </p>
          <span>
            <button
              data-external-link
              type="button"
              className="btn"
              data-testid="publish-domains-settings"
              onClick={() => void api.app.openExternal(settings)}
            >
              Open {host} domain settings <ExternalLink size={12} aria-hidden />
            </button>
          </span>
        </Disclosure>
      </section>
    );
  const mutating = !!state.adding || !!state.removing;
  const off = disabled || !writable || mutating || hosting.busy || !!lookingUp;
  /**
   * The www a domain being added could have sent to it (#3328): only on a Cloudflare Pages project, which can when the
   * domain turns out to be the bare domain of a zone on its account. The name alone cannot say that (`example.co.uk`),
   * so it is offered for any name not at www already, and the host says what came of it.
   */
  const wwwOf = (name: string | null): string | null => {
    if (!name || binding.provider !== 'cloudflare' || binding.kind !== 'pages' || name.startsWith('www.')) return null;
    return hostingDomainName(`www.${name}`) === `www.${name}` ? `www.${name}` : null;
  };
  // The free address shown above, typed or pasted back (#6869): the website has it, so there is nothing to add.
  const ownAddress = isOwnHostAddress(typed, publishedAddress) || isOwnHostAddress(typed, binding.receipt?.url);
  const wwwOffered = ownAddress ? null : wwwOf(hostingDomainName(typed));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (off || !typed.trim() || ownAddress) return;
    const name = hostingDomainName(typed);
    if (!name) return setProblem('Enter a domain you own, like yourbusiness.com or www.yourbusiness.com, without https:// or a path.');
    setProblem('');
    rowAdds.current.delete(name);
    if (await state.add(name, { www: wwwOf(name) !== null && sendWww })) showAdded(name);
  };
  /** The domain just added: open on what it needs, with focus on it once its form or choice has gone. */
  const showAdded = (name: string) => {
    setTyped('');
    setSendWww(wwwFirst);
    setAddingAnother(false);
    setRowOpen((now) => ({ ...now, [name]: true }));
    refocus({ name, index: list.length, first: '[data-testid="publish-domain-toggle"]' });
  };
  const useWww = (www: string) => void state.add(www).then((ok) => ok && showAdded(www));
  const dismissLeft = (name: string) => {
    state.dismissLeft(name);
    // Its button goes with it: the section's own heading takes the focus, or the target's Publish button when the section
    // itself was only there for the note.
    cancelAnimationFrame(focusRaf.current);
    focusRaf.current = requestAnimationFrame(() =>
      (
        sectionRef.current?.querySelector<HTMLElement>('.publish-domains-fold > summary') ??
        document.querySelector<HTMLElement>('[data-testid="publish-target"] .publish-go')
      )?.focus()
    );
  };
  const list = state.domains ?? [];

  const confirmRemove = async (asked: HostingDomain) => {
    const at = scopeRef.current;
    if (!at || off || askingRef.current) return;
    const ask = `publish-domain-remove-${++removeAskSeq}`;
    askingRef.current = ask;
    askingDomainRef.current = asked.name;
    let d = asked;
    let dns: HostingDomainDns = { record: 'kept', www: 'kept' };
    // The records adding it replaced (#3327), which removing it can put back, and what the answer stands for.
    let restore: HostingDnsRecordInWay[] = [];
    let confirm: string | undefined;
    if (binding.provider === 'cloudflare' && binding.kind === 'pages') {
      // Whose DNS it is, and whether the record is the app's, is asked first, so the question says what will happen.
      setLookingUp(d.name);
      say(`Checking the DNS of ${d.name}.`);
      const r = await api.project.hostingDomainDns({ bindingId: binding.id, name: d.name }).catch(() => null);
      // Withdrawn meanwhile: the target or the project changed, a publish began, or the domain is gone.
      if (askingRef.current !== ask) return;
      setLookingUp(null);
      // As it is now, after the wait: the question is never asked of another target or a row that went, nor over another
      // tab of the dialog, and it speaks of the domain as it was last listed.
      const now = domainsRef.current?.find((x) => x.name === asked.name);
      if (
        !now ||
        scopeRef.current !== at ||
        !writableRef.current ||
        busyRef.current ||
        disabledRef.current ||
        !sectionRef.current?.getClientRects().length
      )
        return dropAsk();
      d = now;
      dns = r?.ok ? r.dns : { record: 'unknown', www: 'unknown' };
      restore = r?.ok ? (r.restore ?? []) : [];
      confirm = r?.ok ? r.confirm : undefined;
      // Another row's menu may have been opened meanwhile: the question is never asked under it, and goes back to its own row.
      if (menuUp.current) {
        flushSync(menu.close);
        placeFor({ name: d.name, index: 0 })?.focus();
      }
    }
    const txtOnly = binding.provider === 'netlify' && waitsForTxt(d);
    const body =
      binding.provider === 'netlify'
        ? txtOnly
          ? `This stops setup for ${d.name} on ${binding.siteName} at Netlify. If Netlify has already attached it, this removes it from the site.`
          : `This removes ${d.name} from ${binding.siteName} on Netlify.`
        : binding.provider === 'cloudflare' && binding.kind === 'pages'
          ? `This detaches ${d.name} from the ${binding.siteName} Pages project on Cloudflare.`
          : binding.provider === 'cloudflare' && binding.kind === 'worker'
            ? `This removes the custom domain ${d.name} from the ${binding.siteName} Worker on Cloudflare.`
            : `This removes ${d.name} from ${binding.siteName} on ${host}.`;
    const details: ConfirmDetail[] = [];
    if (binding.provider === 'netlify') {
      details.push({
        kind: 'note',
        text: txtOnly
          ? 'If Netlify has already attached it and this is the primary domain with other custom domains, Netlify makes one of them primary.'
          : 'If this is the primary domain and the site has other custom domains, Netlify makes one of them primary.'
      });
    }
    if (restore.length) {
      const words = dnsRecordsInWords(restore);
      details.push({
        kind: 'undo',
        text: `Adding ${d.name} replaced ${words}. Remove and restore puts ${restore.length === 1 ? 'it' : 'them'} back in Cloudflare’s DNS; Remove only leaves ${restore.length === 1 ? 'it' : 'them'} out.`
      });
    }
    if (binding.provider === 'cloudflare' && binding.kind === 'pages') {
      details.push({
        kind: 'note',
        text:
          dns.record === 'made'
            ? `The DNS record SiteOrigin Studio added for ${d.name} is removed as well.`
            : dns.record === 'kept'
              ? `Manage its DNS records separately in your DNS settings. A CNAME record for ${d.name} that points at this project stops working.`
              : `Its DNS records could not be checked. If SiteOrigin Studio added one in Cloudflare${dns.www === 'unknown' && !d.name.startsWith('www.') ? `, or a redirect from www.${d.name}` : ''}, it tries to remove that too, and says so if it can’t. Manage any others separately in your DNS settings.`
      });
      // The redirect from its www (#3328): said apart from its own record, unless neither could be checked, which that says.
      // Only what SiteOrigin Studio added goes: a record of the author's that the redirect used stays.
      if (dns.www === 'made')
        details.push({
          kind: 'note',
          text: `The redirect from www.${d.name} that SiteOrigin Studio added with it is removed as well, with any DNS record it added for that.`
        });
      else if (dns.www === 'unknown' && dns.record !== 'unknown' && !d.name.startsWith('www.'))
        details.push({
          kind: 'note',
          text: `Whether SiteOrigin Studio sent www.${d.name} here could not be checked. If it did, it tries to remove that redirect too, and says so if it can’t.`
        });
    }
    details.push({
      kind: 'lose',
      text: txtOnly
        ? `If Netlify has already attached it, visitors may lose access at ${d.name}.`
        : d.status === 'live'
          ? `Visitors at https://${d.name} will stop reaching this site.`
          : `Visitors may lose access at ${d.name} if it is already in use.`
    });
    // As saved now: the address may have been changed while the DNS was looked at.
    if (sameDomainAsUrl(useStore.getState().snapshot?.state.site.baseUrl ?? '', d.name)) {
      details.push({
        kind: 'risk',
        text: 'This address is set as the website’s Public URL. After removing it, update the Public URL and publish again.'
      });
    }
    details.push({ kind: 'keep', text: 'Your website files and local project aren’t changed.' });

    // With records to put back, a third choice: Cancel stays the safe one, and takes the focus.
    const offered = restore.length > 0;
    const answer = await confirmDialog({
      title: `Remove ${d.name}?`,
      body,
      subject: d.name,
      details,
      ...(offered
        ? { confirmLabel: 'Remove and restore', cancelLabel: 'Remove only', stayLabel: 'Cancel' }
        : { confirmLabel: 'Remove domain', cancelLabel: 'Cancel' }),
      tone: 'danger',
      icon: 'delete',
      key: ask
    });
    if (askingRef.current === ask) {
      askingRef.current = null;
      askingDomainRef.current = null;
    }
    if (answer !== true && !(offered && answer === false)) return;
    // Recheck scope, permissions, busy state, and row presence after confirmation.
    const currentList = domainsRef.current ?? [];
    if (
      scopeRef.current !== at ||
      !writableRef.current ||
      busyRef.current ||
      disabledRef.current ||
      !currentList.some((x) => x.name === d.name)
    )
      return;
    const removedIndex = currentList.findIndex((x) => x.name === d.name);
    const ok = await state.remove(d.name, offered ? { restore: answer === true, confirm } : undefined);
    if (!ok || scopeRef.current !== at) return;
    refocus({ name: d.name, index: removedIndex });
  };

  const refusal = state.failure;
  // A host that won't take the domain at all until it manages its DNS (a Cloudflare Worker, or a Pages project in some cases).
  const managedRefusal = refusal?.code === 'managed-dns-required' ? refusal : null;
  // Records already at the name that send it elsewhere (#3327): shown, every one, with the offer to replace them.
  const conflictRefusal =
    refusal?.code === 'dns-conflict' && refusal.conflict
      ? (refusal as typeof refusal & { conflict: NonNullable<typeof refusal.conflict> })
      : null;

  const confirmReplace = async (asked: NonNullable<typeof conflictRefusal>) => {
    const at = scopeRef.current;
    if (!at || off || askingRef.current) return;
    const ask = `publish-domain-replace-${++removeAskSeq}`;
    askingRef.current = ask;
    const { zone, records, confirm } = asked.conflict;
    const one = records.length === 1;
    const answer = await confirmDialog({
      title: `Replace the DNS ${one ? 'record' : 'records'} of ${asked.name}?`,
      body: `Visitors at ${asked.name} will reach this site instead of what ${one ? 'the record points' : 'the records point'} to now.`,
      subject: asked.name,
      details: [
        { kind: 'lose', text: `${one ? 'It is' : 'They are'} deleted from the Cloudflare DNS of ${zone}: ${dnsRecordsInWords(records)}.` },
        {
          kind: 'note',
          text: `SiteOrigin Studio adds the CNAME record that points ${asked.name} at the ${binding.siteName} Pages project in ${one ? 'its' : 'their'} place.`
        },
        { kind: 'undo', text: `Removing ${asked.name} from the project later offers to put ${one ? 'it' : 'them'} back.` }
      ],
      confirmLabel: one ? 'Replace record' : 'Replace records',
      cancelLabel: 'Cancel',
      tone: 'caution',
      icon: 'replace',
      key: ask
    });
    if (askingRef.current === ask) askingRef.current = null;
    if (answer !== true) return;
    // As it is now, after the question: the same target, still writable and free, and still this offer (the author may
    // have typed another address meanwhile).
    if (
      scopeRef.current !== at ||
      !writableRef.current ||
      busyRef.current ||
      disabledRef.current ||
      failureRef.current?.conflict?.confirm !== confirm
    )
      return;
    // Its record asked for from its row (#4006): never its www, and the field is left as it is.
    const fromRow = rowAdds.current.has(asked.name);
    if (await state.add(asked.name, { www: !fromRow && wwwOf(asked.name) !== null && sendWww, replace: confirm })) {
      if (!fromRow) showAdded(asked.name);
    }
    // Refused: the Replace button went as the add began, so the field it was offered under takes the focus.
    else if (scopeRef.current === at && (!document.activeElement || document.activeElement === document.body)) inputRef.current?.focus();
  };
  const offerFor = (d: HostingDomain) => {
    if (d.status !== 'live') return null;
    const url = hostPublicUrl(`https://${d.name}`);
    if (!url) return null;
    const current = publicUrlStanding(saved, url) === 'live';
    if (!current && askedAddress && publicUrlStanding(askedAddress, url) === 'live') return null;
    return {
      url,
      current,
      editable: editable && !contentOn && !publishBlocked,
      reason: contentOn
        ? 'Content mode is on, so your website’s address can’t be changed here.'
        : !editable
          ? 'Your website’s address can’t be changed while this website is read-only or the AI is changing it.'
          : publishBlocked,
      onUse: () => onUseAsPublicUrl(url)
    };
  };
  const checkDisabled = hosting.busy || state.checking !== null || mutating;
  const polling = waiting(list);
  const standingFor = (d: HostingDomain) => standingOf(d, binding.provider, host, wwwInstead(d, list));
  /** The host refused what was asked of it just now: said where it was asked. */
  const refused = (d: HostingDomain) => d.name in state.notes || d.name in state.removeErrors;
  const acting = (d: HostingDomain) => standingFor(d).acts || refused(d);
  // One thing to do at a time: the first row with something to do is open, a forwarding step only when nothing else is.
  const first = list.find((d) => standingFor(d).acts && !wwwInstead(d, list)) ?? list.find((d) => standingFor(d).acts);
  const opened = (d: HostingDomain) => rowOpen[d.name] ?? (refused(d) || d === first);
  // A domain that needs the author now (records to add, a setup that failed, a refusal) opens the section; otherwise it
  // is one line naming each domain and where it is (#2866). The field for another domain stays closed until asked for.
  const needsAuthor = list.some(acting) || !!refusal || !!problem || !!state.problem || Object.keys(state.notes).length > 0;
  const address = list.find((d) => offerFor(d)?.current)?.name ?? null;
  // Live, and not the website's address yet: offered once, under the list, while none of them is the address.
  const offers = address || hosting.busy ? [] : list.map((d) => ({ name: d.name, offer: offerFor(d) })).filter((o) => o.offer?.editable);
  // The same domain while it can still be offered: a check that finds another live never changes what the button does.
  const offered = offers.find((o) => o.name === offeredName.current) ?? offers[0];
  offeredName.current = offered?.name ?? null;
  const summary = list.length ? foldSummary(list, standingFor, acting, address, offered?.name ?? null) : [];
  const fieldShown = !!state.domains && (list.length === 0 || addingAnother || !!problem || !!state.adding);
  return (
    <section
      ref={sectionRef}
      className="publish-domains is-folded"
      aria-labelledby={`${ids}-title`}
      data-testid="publish-domains"
      data-supported="true"
      onFocus={trackFocus}
      onBlur={trackBlur}
    >
      <p className="sr-only" role="status" data-testid="publish-domains-announce">
        {announce.text}
      </p>
      <Disclosure
        className="publish-domains-fold"
        open={foldOpen ?? needsAuthor}
        onToggle={(e) => setFoldOpen((e.currentTarget as HTMLDetailsElement).open)}
        summary={
          <span className="publish-domains-summary">
            <span id={`${ids}-title`}>{list.length ? 'Your own domain' : 'Use your own domain'}</span>
            {/* Each domain's state, while folded: opened, its own row says it. */}
            {summary.length > 0 && !(foldOpen ?? needsAuthor) && <Facts className="publish-domains-state">{summary}</Facts>}
          </span>
        }
      >
        {(!state.domains ||
          list.length > 0 ||
          !!state.problem ||
          !!state.missingCheck ||
          (state.lastManual?.seq === state.lastRead?.seq && !!state.lastManual?.gone?.length)) && (
          <CheckLine
            state={state}
            host={host}
            polling={polling && !hosting.busy}
            retrying={!hosting.busy && (polling || !state.domains)}
            disabled={checkDisabled}
          />
        )}
        {list.length > 0 && (
          <ul className="publish-domain-list">
            {list.map((d) => (
              <DomainRow
                key={d.name}
                domain={d}
                standing={standingFor(d)}
                host={host}
                kind={binding.kind}
                settings={settings}
                usingWww={wwwInstead(d, list)}
                open={opened(d)}
                disabled={off}
                writable={writable}
                mutating={mutating}
                checkDisabled={checkDisabled}
                removingThis={state.removing === d.name}
                lookingUp={lookingUp === d.name}
                removeDisabled={off}
                note={state.notes[d.name]}
                removeError={state.removeErrors[d.name]}
                allow={
                  state.removeNeeds[d.name] && (
                    <HostAllowMore
                      key={state.removeErrors[d.name]}
                      provider={provider}
                      need={state.removeNeeds[d.name]}
                      disabled={off}
                      done={`Allowed. Remove ${d.name} again.`}
                    />
                  )
                }
                allowDns={
                  d.dnsAction?.kind === 'allow' &&
                  writable && (
                    <HostAllowMore
                      provider={provider}
                      need={d.dnsAction.permission}
                      disabled={off}
                      onAllowed={() => state.recheck(d.name)}
                    />
                  )
                }
                onAddRecord={
                  d.dnsAction?.kind === 'add' && writable
                    ? () => {
                        rowAdds.current.add(d.name);
                        void state.add(d.name);
                      }
                    : undefined
                }
                menu={menu}
                menuReturn={(name) => placeFor({ name, index: indexOfMenu.current })}
                onOpen={(open) => setRowOpen((now) => ({ ...now, [d.name]: open }))}
                sectionOpen={foldOpen ?? needsAuthor}
                check={state.lastRead?.seq ?? 0}
                onCheck={() => state.check(d.name)}
                onRemove={() => void confirmRemove(d)}
                onUseWww={useWww}
                offer={offerFor(d)}
              />
            ))}
          </ul>
        )}
        {menu.node}
        {offered && (
          <p key={offered.name} className="publish-domain-cue" data-testid="publish-domain-cue">
            <span id={`${ids}-live`}>{offered.name} is live.</span>
            <button
              type="button"
              className="link-btn"
              aria-describedby={`${ids}-live`}
              disabled={disabled || !!lookingUp}
              onClick={offered.offer!.onUse}
            >
              Use as website address and publish
            </button>
          </p>
        )}
        {writable && list.length > 0 && !fieldShown && (
          <span>
            <button
              type="button"
              className="link-btn"
              data-testid="publish-domain-add-another"
              disabled={disabled}
              onClick={() => (setAddingAnother(true), requestAnimationFrame(() => document.getElementById(`${ids}-name`)?.focus()))}
            >
              Add another domain
            </button>
          </span>
        )}
        {fieldShown && list.length === 0 && (
          <p className="publish-env-intro">
            Use an address you own. SiteOrigin Studio shows the DNS records to add to connect it to {host}.
          </p>
        )}
        {writable && fieldShown && (
          <form className="publish-env-form" data-testid="publish-domain-form" noValidate onSubmit={(e) => void submit(e)}>
            <label className="publish-domain-label" htmlFor={`${ids}-name`}>
              Your domain
            </label>
            <input
              ref={inputRef}
              id={`${ids}-name`}
              className="input"
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="www.yourbusiness.com"
              value={typed}
              readOnly={mutating}
              aria-invalid={!!problem || (!!refusal && ADDRESS_REFUSED.has(refusal.code)) || undefined}
              aria-describedby={ownAddress ? `${ids}-own` : problem ? `${ids}-problem` : refusal ? `${ids}-refusal` : undefined}
              onChange={(e) => (setTyped(e.target.value), setProblem(''), state.dismissFailure())}
            />
            <button type="submit" className="btn" aria-disabled={off || !typed.trim() || ownAddress || undefined}>
              {state.adding ? 'Adding…' : 'Add domain'}
            </button>
            {addingAnother && !state.adding && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setAddingAnother(false);
                  setTyped('');
                  setSendWww(wwwFirst);
                  setProblem('');
                  state.dismissFailure();
                  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="publish-domain-add-another"]')?.focus());
                }}
              >
                Cancel
              </button>
            )}
            {wwwOffered && (
              <label className="publish-domain-www" data-testid="publish-domain-www">
                <input type="checkbox" checked={sendWww} disabled={mutating} onChange={(e) => setSendWww(e.target.checked)} />
                <span>Also send {wwwOffered} here</span>
              </label>
            )}
            {/* Always there while the field is, so it is heard as it fills. */}
            <p className="publish-domain-hint publish-domain-own" id={`${ids}-own`} role="status" data-testid="publish-domain-own">
              {ownAddress &&
                'This is already your website’s address. You can share it now. Only add a domain here if you own a different one.'}
            </p>
          </form>
        )}
        {problem && (
          <p className="publish-env-failure" id={`${ids}-problem`} role="alert">
            <CircleAlert size={13} aria-hidden /> {problem}
          </p>
        )}
        {refusal && !managedRefusal && !conflictRefusal && (
          <p
            className="publish-env-failure"
            role="alert"
            id={`${ids}-refusal`}
            data-testid="publish-domain-failure"
            data-code={refusal.code}
          >
            <CircleAlert size={13} aria-hidden /> {refusal.message}
          </p>
        )}
        {refusal?.permission && (
          <HostAllowMore
            key={refusal.message}
            provider={provider}
            need={refusal.permission}
            disabled={off}
            done={`Allowed. Add ${refusal.name} again.`}
          />
        )}
        {conflictRefusal && (
          <div className="publish-domain-conflict" data-testid="publish-domain-failure" data-code={conflictRefusal.code}>
            <p className="publish-env-failure" role="alert" id={`${ids}-refusal`}>
              <CircleAlert size={13} aria-hidden /> {conflictRefusal.message}
            </p>
            <ul
              className="publish-domain-conflict-records"
              data-testid="publish-domain-conflict-records"
              aria-label={`DNS records of ${conflictRefusal.name}`}
            >
              {conflictRefusal.conflict.records.map((r, i) => (
                <li key={i}>
                  <code className="publish-domain-conflict-type">{r.type}</code> <code>{r.value}</code>
                  {r.proxied && <span className="publish-domain-conflict-proxied"> (proxied)</span>}
                </li>
              ))}
            </ul>
            <p className="publish-domain-hint">
              Replace {conflictRefusal.conflict.records.length === 1 ? 'it' : 'them'} to send visitors at {conflictRefusal.name} to this
              site, or keep {conflictRefusal.conflict.records.length === 1 ? 'it' : 'them'} and add another domain.
            </p>
            <span>
              <button
                type="button"
                className="btn"
                data-testid="publish-domain-replace"
                disabled={off}
                onClick={() => void confirmReplace(conflictRefusal)}
              >
                {conflictRefusal.conflict.records.length === 1 ? 'Replace it' : 'Replace them'}
              </button>
            </span>
          </div>
        )}
        {managedRefusal && (
          <>
            <p
              className="publish-env-failure"
              role="alert"
              id={`${ids}-refusal`}
              data-testid="publish-domain-failure"
              data-code={managedRefusal.code}
            >
              <CircleAlert size={13} aria-hidden /> {managedRefusal.message}
            </p>
            <ManagedDnsChoices
              name={managedRefusal.name}
              host={host}
              www={binding.kind === 'worker' || managedRefusal.name.startsWith('www.') ? null : `www.${managedRefusal.name}`}
              attached={false}
              settings={settings}
              disabled={off}
              shown={foldOpen ?? needsAuthor}
              check={state.lastRead?.seq ?? 0}
              onUseWww={useWww}
            />
          </>
        )}
        {Object.entries(state.notes)
          .filter(([name]) => !list.some((d) => d.name === name))
          .map(([name, note]) => (
            <p key={name} className="publish-env-failure" data-testid="publish-domain-note" data-domain={name}>
              <CircleAlert size={13} aria-hidden /> {note}
            </p>
          ))}
      </Disclosure>
      {/* Outside the fold: the domain's row is gone, and nothing else says its record is still there (#3326). */}
      {left.map(([name, { text, tone, permission }]) => (
        <div
          key={name}
          className="publish-domain-left"
          role={tone === 'done' ? undefined : 'alert'}
          data-testid="publish-domain-left"
          data-domain={name}
          data-tone={tone}
        >
          <span className={tone === 'done' ? 'publish-domain-warn is-done' : 'publish-domain-warn'}>
            {tone === 'done' ? <CircleCheck size={13} aria-hidden /> : <TriangleAlert size={13} aria-hidden />}
            <span>{text}</span>
          </span>
          {permission && (
            <HostAllowMore
              key={text}
              provider={provider}
              need={permission}
              disabled={off}
              done={`Allowed. Add ${name} again to send www.${name} here.`}
            />
          )}
          <button type="button" className="link-btn" aria-label={`Dismiss the note about ${name}`} onClick={() => dismissLeft(name)}>
            Dismiss
          </button>
        </div>
      ))}
    </section>
  );
}
