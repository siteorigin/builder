/**
 * The author's own domains as the editor is sent them (#2645): only what an adapter said in the contract's shape
 * (shared/hosting.ts), and never with a saved secret in it. A host's answer that can't be read that way is dropped, so
 * the Publish dialog never shows a record the author would copy wrong.
 */
import {
  HOSTING_CONNECTION_ID_RE,
  HOSTING_DNS_RECORD_TYPES,
  HOSTING_DOMAIN_STATUSES,
  hostingDomainName,
  type HostingDnsRecord,
  type HostingDomain
} from '@shared/hosting';
import { holdsSecretValue } from '@shared/sources';

/** Longest record name DNS allows, and the most a record's value or a reason may hold here. */
const NAME_MAX = 253;
const VALUE_MAX = 2048;
const REASON_MAX = 400;
/** The most of a Cloudflare account's name that is shown. */
const ACCOUNT_MAX = 200;

const printable = (v: string) => !/[\u0000-\u001f\u007f]/.test(v);

/** A record's owner name as a registrar's form takes it: labels of 1 to 63 letters, digits, hyphens or underscores (`_acme-challenge`). */
const RECORD_LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
export const recordName = (name: string) => name.length <= NAME_MAX && name.split('.').every((l) => RECORD_LABEL.test(l));

function shownRecord(r: unknown, nested: boolean, secrets: readonly string[]): HostingDnsRecord | null {
  if (!r || typeof r !== 'object') return null;
  const x = r as Record<string, unknown>;
  if (typeof x.type !== 'string' || !(HOSTING_DNS_RECORD_TYPES as readonly string[]).includes(x.type)) return null;
  if (typeof x.name !== 'string' || !recordName(x.name.toLowerCase())) return null;
  if (typeof x.value !== 'string' || !x.value.trim() || x.value.length > VALUE_MAX || !printable(x.value)) return null;
  // Each field as it would be copied: a saved secret in any of them keeps the record from being shown.
  if (holdsSecretValue(x.name, secrets) || holdsSecretValue(x.name.toLowerCase(), secrets) || holdsSecretValue(x.value, secrets))
    return null;
  const record: HostingDnsRecord = { type: x.type as HostingDnsRecord['type'], name: x.name.toLowerCase(), value: x.value };
  if (!nested && Array.isArray(x.or)) {
    const or = x.or.map((o) => shownRecord(o, true, secrets)).filter((o): o is HostingDnsRecord => !!o);
    if (or.length) record.or = or;
  }
  return record;
}

/** `d` as a domain the editor can show, or null when the host's answer isn't one or holds any of `secrets`. */
export function shownDomain(d: unknown, secrets: readonly string[]): HostingDomain | null {
  if (!d || typeof d !== 'object') return null;
  const x = d as Record<string, unknown>;
  const name = hostingDomainName(x.name);
  if (!name || name !== x.name || holdsSecretValue(name, secrets)) return null;
  if (typeof x.status !== 'string' || !(HOSTING_DOMAIN_STATUSES as readonly string[]).includes(x.status)) return null;
  if (!Array.isArray(x.records)) return null;
  const records: HostingDnsRecord[] = [];
  for (const r of x.records) {
    const record = shownRecord(r, false, secrets);
    // One record missing would leave the author copying an incomplete set: the domain isn't shown as it stands.
    if (!record) return null;
    records.push(record);
  }
  const domain: HostingDomain = { name, status: x.status as HostingDomain['status'], records, needsManagedDns: x.needsManagedDns === true };
  // The Cloudflare zone and account its records go in (#3352): shown only whole, and only beside the records.
  const at = x.cloudflareDns && typeof x.cloudflareDns === 'object' ? (x.cloudflareDns as Record<string, unknown>) : null;
  const account =
    typeof at?.account === 'string'
      ? at.account
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .trim()
          .slice(0, ACCOUNT_MAX)
      : '';
  if (
    records.length &&
    at &&
    typeof at.zone === 'string' &&
    hostingDomainName(at.zone) === at.zone &&
    account &&
    !holdsSecretValue(`${at.zone}\n${account}`, secrets)
  )
    domain.cloudflareDns = { zone: at.zone, account };
  // What a sign-in can do about its record (#4006): only while the domain waits for its CNAME, adding it only in the
  // Cloudflare zone it goes in, and allowing DNS Write only whole, with no saved secret in what the button says.
  const action = x.dnsAction && typeof x.dnsAction === 'object' ? (x.dnsAction as Record<string, unknown>) : null;
  const need =
    action?.kind === 'allow' && action.permission && typeof action.permission === 'object'
      ? (action.permission as Record<string, unknown>)
      : null;
  const waits = domain.status === 'waiting-dns' && records.some((r) => r.type === 'CNAME' && r.name === name);
  if (
    waits &&
    action?.kind === 'add' &&
    domain.cloudflareDns &&
    (name === domain.cloudflareDns.zone || name.endsWith(`.${domain.cloudflareDns.zone}`))
  )
    domain.dnsAction = { kind: 'add' };
  else if (
    waits &&
    need &&
    need.feature === 'pages-dns' &&
    typeof need.connectionId === 'string' &&
    HOSTING_CONNECTION_ID_RE.test(need.connectionId) &&
    Array.isArray(need.permissions) &&
    need.permissions.length > 0 &&
    need.permissions.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 80 && printable(p) && !holdsSecretValue(p, secrets))
  )
    domain.dnsAction = {
      kind: 'allow',
      permission: { feature: 'pages-dns', permissions: [...(need.permissions as string[])], connectionId: need.connectionId }
    };
  if (domain.status === 'failed') {
    // A reason holding a saved secret, looked at whole before it is cut short, is not said.
    const said =
      typeof x.reason === 'string' && printable(x.reason) && !holdsSecretValue(x.reason, secrets)
        ? x.reason.trim().slice(0, REASON_MAX)
        : '';
    domain.reason = said || 'The host gave no reason.';
  }
  return domain;
}
