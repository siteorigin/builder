/**
 * The author's own domains as the editor is sent them (#2645): only what an adapter said in the contract's shape
 * (shared/hosting.ts), and never with a saved secret in it. A host's answer that can't be read that way is dropped, so
 * the Publish dialog never shows a record the author would copy wrong.
 */
import { HOSTING_DNS_RECORD_TYPES, HOSTING_DOMAIN_STATUSES, hostingDomainName, type HostingDnsRecord, type HostingDomain } from '@shared/hosting';
import { holdsSecretValue } from '@shared/sources';

/** Longest record name DNS allows, and the most a record's value or a reason may hold here. */
const NAME_MAX = 253;
const VALUE_MAX = 2048;
const REASON_MAX = 400;

const printable = (v: string) => !/[\u0000-\u001f\u007f]/.test(v);

function shownRecord(r: unknown, nested: boolean): HostingDnsRecord | null {
  if (!r || typeof r !== 'object') return null;
  const x = r as Record<string, unknown>;
  if (typeof x.type !== 'string' || !(HOSTING_DNS_RECORD_TYPES as readonly string[]).includes(x.type)) return null;
  if (typeof x.name !== 'string' || !x.name || x.name.length > NAME_MAX || !/^[a-z0-9_.-]+$/i.test(x.name)) return null;
  if (typeof x.value !== 'string' || !x.value.trim() || x.value.length > VALUE_MAX || !printable(x.value)) return null;
  const record: HostingDnsRecord = { type: x.type as HostingDnsRecord['type'], name: x.name.toLowerCase(), value: x.value };
  if (!nested && Array.isArray(x.or)) {
    const or = x.or.map((o) => shownRecord(o, true)).filter((o): o is HostingDnsRecord => !!o);
    if (or.length) record.or = or;
  }
  return record;
}

/** `d` as a domain the editor can show, or null when the host's answer isn't one or holds any of `secrets`. */
export function shownDomain(d: unknown, secrets: readonly string[]): HostingDomain | null {
  if (!d || typeof d !== 'object') return null;
  const x = d as Record<string, unknown>;
  const name = hostingDomainName(x.name);
  if (!name || name !== x.name) return null;
  if (typeof x.status !== 'string' || !(HOSTING_DOMAIN_STATUSES as readonly string[]).includes(x.status)) return null;
  if (!Array.isArray(x.records)) return null;
  const records: HostingDnsRecord[] = [];
  for (const r of x.records) {
    const record = shownRecord(r, false);
    // One record missing would leave the author copying an incomplete set: the domain isn't shown as it stands.
    if (!record) return null;
    records.push(record);
  }
  const domain: HostingDomain = { name, status: x.status as HostingDomain['status'], records, needsManagedDns: x.needsManagedDns === true };
  if (domain.status === 'failed') {
    const reason = typeof x.reason === 'string' && printable(x.reason) ? x.reason.trim().slice(0, REASON_MAX) : '';
    domain.reason = reason || 'The host gave no reason.';
  }
  if (holdsSecretValue(JSON.stringify(domain), secrets)) return null;
  return domain;
}
