/**
 * The author's own domain on the publish target (#2645), in the bound host's card on Publish to web. The author types
 * their domain, the host adds it, and the section shows the DNS records to add at their registrar, in the words
 * registrars use, with where the domain is on its way to being live: waiting for the host to see the record, securing
 * HTTPS, live. It checks again on its own while it is shown, and on demand beside each domain, saying when it checked
 * and what it found. Every domain row can be removed at the host after confirmation. A host that serves a bare domain
 * only once its DNS is moved there gets two choices, and the app never changes nameservers itself. A live domain is
 * offered as the Public URL, asked first. A host the app can't add domains at links to its own domain settings instead.
 */
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { CircleAlert, CircleCheck, Clock, ExternalLink, Info, ShieldCheck, TriangleAlert } from 'lucide-react';
import { connectedAccount, HOSTING_DOMAIN_SETTINGS, HOSTING_PROVIDER_LABELS, hostingDomainName, isCloudHostingProvider, type HostingBinding, type HostingDnsRecord, type HostingDomain, type HostingDomainDns, type HostingDomainResult, type HostingDomainsResult, type HostingErrorCode, type HostingProviderId, type HostingRemoveDomainResult } from '@shared/hosting';
import { hostPublicUrl, publicUrlStanding } from '@shared/public-url';
import { CopyText } from '../components/CopyText';
import { Disclosure } from '../components/Disclosure';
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
/** One removal's note: each its own object, so a later one is told from an earlier one that says the same. */
interface LeftRecord {
  text: string;
}
// What each removal left in DNS (#3326), by target (its binding's ID) and domain: kept here, as the domain's row is gone,
// and the dialog may be closed or the project opened again by the time it is known. It stays until the author dismisses
// it, adds the domain again, or the app closes.
const recordsLeft = new Map<string, Record<string, LeftRecord>>();
const leftListeners = new Set<() => void>();
const NONE_LEFT: Record<string, LeftRecord> = {};
const subscribeLeft = (changed: () => void) => {
  leftListeners.add(changed);
  return () => void leftListeners.delete(changed);
};
/** Keep (or with '', forget) what removing `name` from the target left in DNS. */
function keepLeft(bindingId: string, name: string, left: string) {
  const { [name]: was, ...rest } = recordsLeft.get(bindingId) ?? NONE_LEFT;
  if (!left && was === undefined) return;
  const now = left ? { ...rest, [name]: { text: left } } : rest;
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
  /** Whether a domain removal is in flight, so Publish waits until it finishes and refreshes the live address. */
  onRemovingChange?(removing: boolean): void;
  /**
   * The host's live address, when the dialog already asks whether to use it as the website's address (#2866): a domain
   * that is that address isn't offered again here, so the question is asked in one place.
   */
  askedAddress?: string;
}

/** What the most recent completed check found for a domain, with when it finished. */
export interface DomainCheckResult {
  at: string;
  seq: number;
  text: string;
  failed?: boolean;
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
      if (provider === 'netlify' && waitsForTxt(d)) return writable ? `${host} still needs the TXT record to verify ownership.` : `${host} still lists the TXT record as needed.`;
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
  /** The domain whose Check now is running, '' for a section retry, or null when idle. */
  checking: string | null;
  adding: string | null;
  removing: string | null;
  failure: { name: string; code: HostingErrorCode; message: string } | null;
  /** What the last check of each domain came to, when the host refused it: kept until a later check of it succeeds. */
  notes: Record<string, string>;
  /** What the latest completed check found for each domain, with its timestamp. */
  checks: Record<string, DomainCheckResult>;
  /** What the last Remove of each domain came to, when the host refused it. */
  removeErrors: Record<string, string>;
  /** The DNS record each removed domain left at the host, or that could not be looked for: kept until dismissed. */
  left: Record<string, LeftRecord>;
  /** A domain checked on demand that the host no longer lists. */
  missingCheck: (DomainCheckResult & { name: string }) | null;
  /** The most recent manual check completion, for live-region announcements even when nothing changed. */
  lastManual: (DomainCheckResult & { name: string }) | null;
  /** The most recent confirmed domain removal, for combining removal with sibling status announcements. */
  lastRemoved: { name: string; seq: number } | null;
  check(name?: string): void;
  add(name: string): Promise<boolean>;
  remove(name: string): Promise<boolean>;
  dismissLeft(name: string): void;
}

/**
 * The target's domains, for the dialog opened on `opening`, while `active`. Each answer is checked against the target
 * it was asked for: one for another, or one asked before a later read, add, or remove, changes nothing here. Checks
 * again on a timer while a domain is on its way, never while a publish is under way, and as the app comes back into
 * focus.
 */
export function useHostingDomains(opening: string | undefined, binding: HostingBinding | null, active: boolean, busy: boolean, writable: boolean, onRemoved?: () => void, onRemovingChange?: (removing: boolean) => void): HostingDomainsState {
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
  const [checks, setChecks] = useState<Record<string, DomainCheckResult>>({});
  const [removeErrors, setRemoveErrors] = useState<Record<string, string>>({});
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

  /** Record a timed interruption result if a row's manual Check now is cut short by publish, add, or remove. */
  const interruptCheck = useCallback((reason: string) => {
    const interrupted = checkingNow.current;
    checkingNow.current = null;
    setChecking(null);
    if (interrupted) {
      const result: DomainCheckResult = { at: new Date().toISOString(), seq: ++checkSeq.current, text: reason };
      setChecks((now) => ({ ...now, [interrupted]: result }));
      setLastManual({ name: interrupted, ...result });
    }
  }, []);

  /** `manualName`: Check now for that row ('' for a section retry), or null for an automatic check. `fresh`: restart the backoff timer. */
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
          if (manualName) {
            const result: DomainCheckResult = { at: completedAt, seq, text: `Couldn’t check ${manualName}.`, failed: true };
            setChecks((now) => ({ ...now, [manualName]: result }));
            setLastManual({ name: manualName, ...result });
          }
        } else {
          let list = r.domains;
          const txtFailed = new Set<string>();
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
              txtFailed.add(d.name);
              setNotes((now) => ({ ...now, [d.name]: (c && c.message) || `${d.name} could not be checked.` }));
            }
          }
          const completedAt = new Date().toISOString();
          const seq = ++checkSeq.current;
          // A domain past its TXT check, as the host lists it now, leaves what an earlier check of it said.
          const past = list.filter((d) => !waitsForTxt(d)).map((d) => d.name);
          if (past.length) setNotes((now) => (past.some((name) => name in now) ? Object.fromEntries(Object.entries(now).filter(([name]) => !past.includes(name))) : now));
          // Any domain no longer listed at the host clears a lingering removal error.
          const names = new Set(list.map((d) => d.name));
          setRemoveErrors((now) => (Object.keys(now).some((name) => !names.has(name)) ? Object.fromEntries(Object.entries(now).filter(([name]) => names.has(name))) : now));
          const now = signature(list);
          // Something moved on: checked again soon. Nothing did: a little later each time.
          step.current = fresh || now !== seen.current ? 0 : Math.min(step.current + 1, DOMAIN_CHECK_DELAYS_MS.length - 1);
          seen.current = now;
          shown.current = list;
          const checkedTxt = new Set(txtTargets.map((d) => d.name));
          const computed: Record<string, DomainCheckResult> = {};
          for (const d of list) {
            computed[d.name] = txtFailed.has(d.name)
              ? { at: completedAt, seq, text: `Couldn’t check ${d.name}.`, failed: true }
              : { at: completedAt, seq, text: checkSummary(d, providerNow.current, hostNow.current, wwwInstead(d, list), writableNow.current) };
          }
          // Preserve a skipped sibling TXT row's prior failed result during another row's manual check.
          setChecks((prev) => {
            const nextChecks: Record<string, DomainCheckResult> = {};
            for (const d of list) {
              const skippedTxt = !!manualName && d.name !== manualName && waitsForTxt(d) && !checkedTxt.has(d.name);
              nextChecks[d.name] = skippedTxt && prev[d.name]?.failed ? prev[d.name] : computed[d.name];
            }
            return nextChecks;
          });
          if (manualName) {
            if (names.has(manualName)) {
              setMissingCheck(null);
              setLastManual({ name: manualName, ...computed[manualName] });
            } else {
              const gone = { name: manualName, at: completedAt, seq, text: `${hostNow.current} no longer lists ${manualName} on this site.` };
              setMissingCheck(gone);
              setLastManual(gone);
            }
          } else {
            setMissingCheck((prev) => (prev && names.has(prev.name) ? null : prev));
          }
          setDomains(list);
          setProblem('');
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
    setChecks({});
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
    const pendingRemoval = key ? [...(activeRemovals.get(key) ?? [])][0] ?? null : null;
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

  const add = useCallback(
    async (name: string): Promise<boolean> => {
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
        const r: HostingDomainResult = await api.project.hostingAddDomain({ bindingId, name }).catch(() => ({ ok: false as const, code: 'failed' as const, message: `${name} could not be added. Try again.` }));
        // Its record is in use again, whatever the dialog shows by now; a note from a removal since this add began stays.
        if (r.ok && recordsLeft.get(bindingId)?.[name] === noteBefore) keepLeft(bindingId, r.domain.name, '');
        if (scope.current !== at || e !== epoch.current) return false;
        if (r.ok) {
          setNotes(({ [r.domain.name]: _gone, ...rest }) => rest);
          setRemoveErrors(({ [r.domain.name]: _gone, ...rest }) => rest);
          setChecks(({ [r.domain.name]: _gone, ...rest }) => rest);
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
    async (name: string): Promise<boolean> => {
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
        const r: HostingRemoveDomainResult = await api.project.hostingRemoveDomain({ bindingId, name }).catch(() => ({ ok: false as const, code: 'failed' as const, message: `${name} could not be removed. Try again.` }));
        removedOk = r.ok;
        // Kept whatever the dialog shows by now: nothing else would tell the author of it.
        if (r.ok) keepLeft(bindingId, name, r.left ?? '');
        if (scope.current !== at || e !== epoch.current) return false;
        if (r.ok) {
          setNotes(({ [name]: _gone, ...rest }) => rest);
          setChecks(({ [name]: _gone, ...rest }) => rest);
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
    checks: key ? checks : {},
    removeErrors: key ? removeErrors : {},
    left: key ? left : NONE_LEFT,
    missingCheck: key ? missingCheck : null,
    lastManual: key ? lastManual : null,
    lastRemoved: key ? lastRemoved : null,
    check,
    add,
    remove,
    dismissLeft
  };
}

/** What each status is called, and what it means for the author. */
function statusOf(d: HostingDomain, provider: HostingProviderId, host: string, usingWww: string | null): { label: string; text: string; tone: 'wait' | 'live' | 'failed' } {
  switch (d.status) {
    case 'waiting-dns':
      if (d.needsManagedDns && usingWww) return { label: 'Not used', tone: 'wait', text: `${usingWww} is used instead. Forward ${d.name} to https://${usingWww} at your registrar, so visitors who type it arrive there.` };
      if (d.needsManagedDns) return { label: `Waiting for ${host} to manage DNS`, tone: 'wait', text: `${host} can serve ${d.name} only once ${host} manages its DNS. Choose how to go on below.` };
      return d.records.length
        ? {
            label: (provider === 'netlify' && waitsForTxt(d)) || d.records.length === 1 ? `Waiting for ${host} to see the record` : `Waiting for ${host} to see the records`,
            tone: 'wait',
            text: `Add ${d.records.length === 1 ? 'this record' : 'these records'} where ${d.name}’s DNS is managed, usually the company you registered it with. DNS changes can take a few minutes, and up to 48 hours to reach everyone.`
          }
        : { label: `${host} is setting up DNS`, tone: 'wait', text: `${host} is setting up ${d.name}’s DNS itself. This can take a few minutes, and up to 48 hours.` };
    case 'verifying':
      return provider === 'netlify'
        ? { label: 'Confirming HTTPS', tone: 'wait', text: `Netlify issued the HTTPS certificate and is confirming ${d.name} responds over HTTPS.` }
        : { label: 'Checking DNS', tone: 'wait', text: `${host} found the records and is checking them.` };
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

function RecordTable({ records, caption, domain }: { records: HostingDnsRecord[]; caption: string; /** The domain the records are for: the hint is written for it. */ domain: string }) {
  // The domain the author registered: what is left once a leading www. is taken off (a deeper subdomain says its own part).
  const apex = domain.replace(/^www\./, '');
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
      <p className="publish-domain-hint">
        {domain === apex ? <>Some registrars want @ under Name/Host for {apex} itself.</> : <>Some registrars want only the part before {apex} under Name/Host: {domain.slice(0, -apex.length - 1)}.</>}
      </p>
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
              <button type="button" className="btn btn-primary" aria-disabled={disabled || undefined} onClick={() => !disabled && onUseWww(www)}>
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
            <button type="button" className="btn" onClick={() => void api.app.openExternal(settings)}>
              Open {host} dashboard <ExternalLink size={12} aria-hidden />
            </button>
          </span>
        </li>
      </ol>
    </div>
  );
}

/** One domain: where it is on its way, the records to add, check controls beside them, remove, and what comes next. */
function DomainRow({
  domain,
  list,
  provider,
  host,
  kind,
  settings,
  disabled,
  writable,
  mutating,
  checkingThis,
  checkDisabled,
  removingThis,
  lookingUp,
  removeDisabled,
  checked,
  note,
  removeError,
  onCheck,
  onRemove,
  onUseWww,
  offer
}: {
  domain: HostingDomain;
  list: HostingDomain[];
  provider: HostingProviderId;
  host: string;
  kind: HostingBinding['kind'];
  settings: string;
  disabled: boolean;
  writable: boolean;
  mutating: boolean;
  checkingThis: boolean;
  checkDisabled: boolean;
  removingThis: boolean;
  /** Its DNS is being looked at, before its Remove confirmation opens. */
  lookingUp: boolean;
  removeDisabled: boolean;
  checked?: DomainCheckResult;
  /** What its last TXT check came to, when the host refused it. */
  note?: string;
  /** What its last Remove came to, when the host refused it. */
  removeError?: string;
  onCheck: () => void;
  onRemove: () => void;
  onUseWww: (www: string) => void;
  offer: { url: string; editable: boolean; reason: string; current: boolean; onUse: () => void } | null;
}) {
  const ids = useId();
  const www = `www.${domain.name}`;
  const usingWww = wwwInstead(domain, list);
  const status = statusOf(domain, provider, host, usingWww);
  const Icon = status.tone === 'live' ? CircleCheck : status.tone === 'failed' ? CircleAlert : domain.status === 'issuing-certificate' ? ShieldCheck : Clock;
  return (
    <li className="publish-domain" data-testid="publish-domain" data-domain={domain.name} data-status={domain.status}>
      <div className="publish-domain-head">
        <code className="publish-domain-name">{domain.name}</code>
        <span className={`publish-domain-status is-${status.tone}`} data-testid="publish-domain-status" id={`${ids}-status`}>
          <Icon size={13} aria-hidden />
          {status.label}
        </span>
        {writable && (
          <button
            type="button"
            className="btn btn-ghost btn-danger publish-domain-remove"
            data-testid="publish-domain-remove"
            aria-label={`Remove ${domain.name}`}
            aria-disabled={removeDisabled || undefined}
            onClick={() => !removeDisabled && onRemove()}
          >
            {removingThis ? 'Removing…' : lookingUp ? 'Checking DNS…' : 'Remove'}
          </button>
        )}
      </div>
      <p className="publish-domain-text" data-testid="publish-domain-text">
        {status.text}
      </p>
      {note && (
        <p className="publish-env-failure" role="alert" data-testid="publish-domain-note">
          <CircleAlert size={13} aria-hidden /> {note}
        </p>
      )}
      {removeError && (
        <p className="publish-env-failure" role="alert" data-testid="publish-domain-remove-error">
          <CircleAlert size={13} aria-hidden /> {removeError}
        </p>
      )}
      {domain.status === 'waiting-dns' && !domain.needsManagedDns && domain.records.length > 0 && <RecordTable records={domain.records} caption={`DNS records for ${domain.name}`} domain={domain.name} />}
      <div className="publish-domain-check" data-testid="publish-domain-check-row">
        <button
          type="button"
          className="btn"
          data-testid="publish-domain-check"
          aria-label={`Check now for ${domain.name}`}
          aria-disabled={checkDisabled || undefined}
          onClick={() => !checkDisabled && onCheck()}
        >
          {checkingThis ? 'Checking…' : 'Check now'}
        </button>
        {checked && (
          <span className={`publish-domain-checked${checked.failed ? ' is-failed' : ''}`} data-testid="publish-domain-checked" data-check={checked.seq}>
            Checked at <time dateTime={checked.at}>{clock(checked.at)}</time>: {checked.text}
          </span>
        )}
      </div>
      {domain.status === 'waiting-dns' && domain.needsManagedDns && !usingWww && <ManagedDnsChoices name={domain.name} host={host} www={kind === 'worker' || domain.name.startsWith('www.') || !writable ? null : www} attached settings={settings} disabled={disabled || mutating} onUseWww={onUseWww} />}
      {offer &&
        (offer.current ? (
          <p className="publish-domain-text faint" data-testid="publish-domain-is-public-url">
            It is your website’s address.
          </p>
        ) : (
          <span className="publish-domain-offer" data-testid="publish-domain-offer">
            <span id={`${ids}-offer`}>{offer.reason || 'Make it your website’s address, so links in search results, social previews, the sitemap and RSS use it.'}</span>
            <button type="button" className="btn" aria-describedby={`${ids}-offer`} aria-disabled={disabled || !offer.editable || undefined} onClick={() => !disabled && offer.editable && offer.onUse()}>
              Use as your address and publish
            </button>
          </span>
        ))}
    </li>
  );
}

/** The Your own domain section of the bound host's card. */
export function PublishDomainsSection({ hosting, opening, readOnly, editable, publishBlocked, disabled, onUseAsPublicUrl, onDomainRemoved, onRemovingChange, askedAddress }: PublishDomainsProps & { hosting: Pick<HostingState, 'binding' | 'connections' | 'refused' | 'busy'>; disabled: boolean }) {
  const ids = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { binding } = hosting;
  const connection = binding ? hosting.connections?.find((c) => c.provider === binding.provider) : undefined;
  // The account the target was chosen with, still connected: another account at the same host is not it.
  const reachable = !!binding && !!connection?.available && !!connectedAccount(connection, binding.connectionId) && !hosting.refused.includes(binding.provider);
  const supported = reachable && !!connection?.capabilities.targets[binding!.kind]?.domains;
  const writable = !readOnly;
  const scopeKey = supported && opening && binding ? `${opening}\n${binding.id}` : '';
  const state = useHostingDomains(opening, binding, supported, hosting.busy, writable, onDomainRemoved, onRemovingChange);
  const hostLabel = binding ? HOSTING_PROVIDER_LABELS[binding.provider] : '';
  const provider: HostingProviderId = binding?.provider ?? 'netlify';

  // Live region always mounted: announces manual check results (even same-minute repeats), removals, and status changes.
  const [announce, setAnnounce] = useState({ text: '', tick: 0 });
  const lastSaid = useRef('');
  const pendingSay = useRef('');
  const announceRaf = useRef(0);
  const focusRaf = useRef(0);
  const say = useCallback((message: string) => {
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
  const lastManualSeq = useRef(0);
  const lastRemovedSeq = useRef(0);
  useEffect(() => {
    const list = state.domains;
    const manual = state.lastManual;
    const removedItem = state.lastRemoved;
    const isNewManual = !!manual && manual.seq !== lastManualSeq.current;
    if (isNewManual) lastManualSeq.current = manual.seq;
    const isNewRemoved = !!removedItem && removedItem.seq !== lastRemovedSeq.current;
    if (isNewRemoved) lastRemovedSeq.current = removedItem.seq;
    const removed = isNewRemoved ? `${removedItem.name} removed.` : null;

    if (!list) {
      said.current = null;
      pendingSay.current = '';
      cancelAnimationFrame(announceRaf.current);
      if (isNewManual) {
        say(`${manual.name}: Checked at ${clock(manual.at)}: ${manual.text}`);
      } else {
        lastSaid.current = '';
        setAnnounce((prev) => (prev.text ? { text: '', tick: prev.tick + 1 } : prev));
      }
      return;
    }

    const before = said.current;
    const next = new Map(list.map((d) => [d.name, statusOf(d, provider, hostLabel, wwwInstead(d, list)).label]));
    said.current = next;
    const moved = before ? list.filter((d) => before.get(d.name) !== next.get(d.name)) : [];

    if (isNewManual) {
      const manualText = `${manual.name}: Checked at ${clock(manual.at)}: ${manual.text}`;
      const others = moved.filter((d) => d.name !== manual.name).map((d) => `${d.name}: ${next.get(d.name)}.`);
      say([removed, manualText, ...others].filter(Boolean).join(' '));
    } else if (removed || moved.length) {
      say([removed, ...moved.map((d) => `${d.name}: ${next.get(d.name)}.`)].filter(Boolean).join(' '));
    }
  }, [state.domains, state.lastManual, state.lastRemoved, provider, hostLabel, say]);

  // Recover focus if Check now discovers that a focused domain row disappeared.
  useEffect(() => {
    if (!state.missingCheck) return;
    cancelAnimationFrame(focusRaf.current);
    focusRaf.current = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const root = sectionRef.current;
      const nextTarget = root?.querySelector<HTMLButtonElement>('[data-testid="publish-domain-check"]') ?? inputRef.current;
      nextTarget?.focus();
    });
  }, [state.missingCheck]);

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
    if (askingRef.current && askingDomainRef.current && state.domains && !state.domains.some((d) => d.name === askingDomainRef.current)) dropAsk();
  }, [state.domains, dropAsk]);

  const saved = useStore((s) => s.snapshot?.state.site.baseUrl ?? '');
  const contentOn = useStore((s) => contentMode(s.snapshot));
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState('');
  // Opened or closed by the author: until then it opens itself only for what needs them now.
  const [foldOpen, setFoldOpen] = useState<boolean | undefined>(undefined);
  // The field for another domain, asked for once a domain is already added.
  const [addingAnother, setAddingAnother] = useState(false);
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
      <section className="publish-domains is-folded" data-testid="publish-domains" data-supported="false">
        <Disclosure className="publish-domains-fold" summary="Use your own domain">
          <p className="publish-env-intro">
            Add your domain in {host}’s domain settings. Once it is live there, it is picked up as the website’s address when you publish.
          </p>
          <span>
            <button type="button" className="btn" data-testid="publish-domains-settings" onClick={() => void api.app.openExternal(settings)}>
              Open {host} domain settings <ExternalLink size={12} aria-hidden />
            </button>
          </span>
        </Disclosure>
      </section>
    );
  const mutating = !!state.adding || !!state.removing;
  const off = disabled || !writable || mutating || hosting.busy || !!lookingUp;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (off || !typed.trim()) return;
    const name = hostingDomainName(typed);
    if (!name) return setProblem('Enter a domain you own, like yourbusiness.com or www.yourbusiness.com, without https:// or a path.');
    setProblem('');
    if (await state.add(name)) (setTyped(''), setAddingAnother(false));
  };
  const useWww = (www: string) => void state.add(www);
  const dismissLeft = (name: string) => {
    state.dismissLeft(name);
    // Its button goes with it: the section's own heading takes the focus, or the target's Publish button when the section
    // itself was only there for the note.
    cancelAnimationFrame(focusRaf.current);
    focusRaf.current = requestAnimationFrame(() => (sectionRef.current?.querySelector<HTMLElement>('.publish-domains-fold > summary') ?? document.querySelector<HTMLElement>('[data-testid="publish-target"] .publish-go'))?.focus());
  };
  const list = state.domains ?? [];

  const confirmRemove = async (asked: HostingDomain) => {
    const at = scopeRef.current;
    if (!at || off || askingRef.current) return;
    const ask = `publish-domain-remove-${++removeAskSeq}`;
    askingRef.current = ask;
    askingDomainRef.current = asked.name;
    let d = asked;
    let dns: HostingDomainDns = 'kept';
    if (binding.provider === 'cloudflare' && binding.kind === 'pages') {
      // Whose DNS it is, and whether the record is the app's, is asked first, so the question says what will happen.
      setLookingUp(d.name);
      const r = await api.project.hostingDomainDns({ bindingId: binding.id, name: d.name }).catch(() => null);
      // Withdrawn meanwhile: the target or the project changed, a publish began, or the domain is gone.
      if (askingRef.current !== ask) return;
      setLookingUp(null);
      // As it is now, after the wait: the question is never asked of another target or a row that went, nor over another
      // tab of the dialog, and it speaks of the domain as it was last listed.
      const now = domainsRef.current?.find((x) => x.name === asked.name);
      if (!now || scopeRef.current !== at || !writableRef.current || busyRef.current || disabledRef.current || !sectionRef.current?.getClientRects().length) return dropAsk();
      d = now;
      dns = r?.ok ? r.dns : 'unknown';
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
    if (binding.provider === 'cloudflare' && binding.kind === 'pages') {
      details.push({
        kind: 'note',
        text:
          dns === 'made'
            ? `The DNS record SiteOrigin Builder added for ${d.name} is removed as well.`
            : dns === 'kept'
              ? `Manage its DNS records separately in your DNS settings. A CNAME record for ${d.name} that points at this project stops working.`
              : 'Its DNS records could not be checked. If SiteOrigin Builder added one in Cloudflare, it tries to remove that too, and says so if it can’t. Manage any others separately in your DNS settings.'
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
      details.push({ kind: 'risk', text: 'This address is set as the website’s Public URL. After removing it, update the Public URL and publish again.' });
    }
    details.push({ kind: 'keep', text: 'Your website files and local project aren’t changed.' });

    const answer = await confirmDialog({
      title: `Remove ${d.name}?`,
      body,
      subject: d.name,
      details,
      confirmLabel: 'Remove domain',
      cancelLabel: 'Cancel',
      tone: 'danger',
      icon: 'delete',
      key: ask
    });
    if (askingRef.current === ask) {
      askingRef.current = null;
      askingDomainRef.current = null;
    }
    if (answer !== true) return;
    // Recheck scope, permissions, busy state, and row presence after confirmation.
    const currentList = domainsRef.current ?? [];
    if (scopeRef.current !== at || !writableRef.current || busyRef.current || disabledRef.current || !currentList.some((x) => x.name === d.name)) return;
    const removedIndex = currentList.findIndex((x) => x.name === d.name);
    const ok = await state.remove(d.name);
    if (!ok || scopeRef.current !== at) return;
    // Only recover focus if unmounting the row dropped focus to document.body (never steal focus if the author tabbed away).
    cancelAnimationFrame(focusRaf.current);
    focusRaf.current = requestAnimationFrame(() => {
      const root = sectionRef.current;
      if (!root) return;
      if (document.activeElement && document.activeElement !== document.body) return;
      const buttons = root.querySelectorAll<HTMLButtonElement>('[data-testid="publish-domain-remove"]');
      const nextTarget = buttons[Math.min(removedIndex, buttons.length - 1)] ?? inputRef.current;
      nextTarget?.focus();
    });
  };

  const refusal = state.failure;
  // A host that won't take the domain at all until it manages its DNS (a Cloudflare Worker, or a Pages project in some cases).
  const managedRefusal = refusal?.code === 'managed-dns-required' ? refusal : null;
  const offerFor = (d: HostingDomain) => {
    if (d.status !== 'live') return null;
    const url = hostPublicUrl(`https://${d.name}`);
    if (!url) return null;
    const current = publicUrlStanding(saved, url) === 'live';
    if (!current && askedAddress && publicUrlStanding(askedAddress, url) === 'live') return null;
    return { url, current, editable: editable && !contentOn && !publishBlocked, reason: contentOn ? 'Content mode is on, so your website’s address can’t be changed here.' : !editable ? 'Your website’s address can’t be changed while this website is read-only or the AI is changing it.' : publishBlocked, onUse: () => onUseAsPublicUrl(url) };
  };
  const checkDisabled = hosting.busy || state.checking !== null || mutating;
  const polling = waiting(list);
  // A domain that needs the author now (records to add, a setup that failed, a refusal) opens the section; otherwise it
  // is one line naming each domain and where it is (#2866). The field for another domain stays closed until asked for.
  const needsAuthor = list.some((d) => d.status === 'waiting-dns' || d.status === 'failed') || !!refusal || !!problem || !!state.problem || Object.keys(state.notes).length > 0;
  const summary = list.length ? list.map((d) => `${d.name}: ${statusOf(d, binding.provider, host, wwwInstead(d, list)).label}`).join(' · ') : '';
  const fieldShown = list.length === 0 || addingAnother || !!problem || !!state.adding;
  return (
    <section ref={sectionRef} className="publish-domains is-folded" aria-labelledby={`${ids}-title`} data-testid="publish-domains" data-supported="true">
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
            {summary && !(foldOpen ?? needsAuthor) && <span className="publish-domains-state">{summary}</span>}
          </span>
        }
      >
        {!state.domains && !state.problem ? (
          <p className="publish-env-intro">Checking {host}…</p>
        ) : (
          list.length > 0 && (
            <>
              <ul className="publish-domain-list">
                {list.map((d) => (
                  <DomainRow
                    key={d.name}
                    domain={d}
                    list={list}
                    provider={binding.provider}
                    host={host}
                    kind={binding.kind}
                    settings={settings}
                    disabled={off}
                    writable={writable}
                    mutating={mutating}
                    checkingThis={state.checking === d.name}
                    checkDisabled={checkDisabled}
                    removingThis={state.removing === d.name}
                    lookingUp={lookingUp === d.name}
                    removeDisabled={off}
                    checked={state.checks[d.name]}
                    note={state.notes[d.name]}
                    removeError={state.removeErrors[d.name]}
                    onCheck={() => state.check(d.name)}
                    onRemove={() => void confirmRemove(d)}
                    onUseWww={useWww}
                    offer={offerFor(d)}
                  />
                ))}
              </ul>
              {polling && (
                <p className="publish-domain-hint" data-testid="publish-domains-auto">
                  SiteOrigin Builder checks again automatically while setup is in progress.
                </p>
              )}
            </>
          )
        )}
        {writable && list.length > 0 && !fieldShown && (
          <span>
            <button type="button" className="link-btn" data-testid="publish-domain-add-another" disabled={disabled} onClick={() => (setAddingAnother(true), requestAnimationFrame(() => document.getElementById(`${ids}-name`)?.focus()))}>
              Add another domain
            </button>
          </span>
        )}
        {fieldShown && <p className="publish-env-intro">Use an address you own, such as www.yourbusiness.com. {host} adds it to this site, then SiteOrigin Builder shows what to change at your registrar and checks until the website is live there.</p>}
        {writable && fieldShown && (
          <form className="publish-env-form" data-testid="publish-domain-form" noValidate onSubmit={(e) => void submit(e)}>
            <label className="sr-only" htmlFor={`${ids}-name`}>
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
              placeholder="yourbusiness.com"
              value={typed}
              readOnly={mutating}
              aria-invalid={!!problem || undefined}
              aria-describedby={problem ? `${ids}-problem` : undefined}
              onChange={(e) => (setTyped(e.target.value), setProblem(''))}
            />
            <button type="submit" className="btn" aria-disabled={off || !typed.trim() || undefined}>
              {state.adding ? 'Adding…' : 'Add domain'}
            </button>
            {addingAnother && !state.adding && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setAddingAnother(false);
                  setTyped('');
                  setProblem('');
                  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="publish-domain-add-another"]')?.focus());
                }}
              >
                Cancel
              </button>
            )}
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
            <button type="button" className="link-btn" aria-disabled={checkDisabled || undefined} onClick={() => !checkDisabled && state.check()}>
              Try again
            </button>
          </p>
        )}
        {state.missingCheck && (
          <p className="publish-domain-checked" data-testid="publish-domains-missing-check" data-check={state.missingCheck.seq}>
            Checked at <time dateTime={state.missingCheck.at}>{clock(state.missingCheck.at)}</time>: {state.missingCheck.text}
          </p>
        )}
        {Object.entries(state.notes)
          .filter(([name]) => !list.some((d) => d.name === name))
          .map(([name, note]) => (
            <p key={name} className="publish-env-failure" role="alert" data-testid="publish-domain-note" data-domain={name}>
              <CircleAlert size={13} aria-hidden /> {note}
            </p>
          ))}
      </Disclosure>
      {/* Outside the fold: the domain's row is gone, and nothing else says its record is still there (#3326). */}
      {left.map(([name, { text }]) => (
        <div key={name} className="publish-domain-left" role="alert" data-testid="publish-domain-left" data-domain={name}>
          <span className="publish-domain-warn">
            <TriangleAlert size={13} aria-hidden />
            <span>{text}</span>
          </span>
          <button type="button" className="link-btn" aria-label={`Dismiss the note about ${name}`} onClick={() => dismissLeft(name)}>
            Dismiss
          </button>
        </div>
      ))}
    </section>
  );
}
