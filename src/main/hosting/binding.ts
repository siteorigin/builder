/**
 * Where a project publishes its website directly (#2492): `.siteorigin/deploy.json`, the editor's own state, which no
 * snapshot, publication, export, duplicate or ZIP file carries. It keeps a target for each way of publishing (#2530): one
 * for the static site and one for the full site, each naming the provider, the account, the kind of target and the
 * target, what the provider last said of a publish that went live there (the receipt), the deployment live there
 * that the author agreed to replace as they chose it (#2656), and the connection it publishes with by its ID alone,
 * never a token (credentials.ts keeps those, by connection, outside every project). Choosing one never changes the
 * other, so switching between a static and a full site never publishes to the other's target (a Cloudflare Pages
 * project and a Worker stay bound apart).
 *
 * The file also names the project and the folder it was chosen in. A copy of the folder made outside the app carries
 * the file but is in another folder, so it reads as having no target: it never publishes over the original's site with
 * the user's token until its author chooses a site for it.
 */
import { promises as fs } from 'node:fs';
import { isIPv4, isIPv6 } from 'node:net';
import { dirname, isAbsolute } from 'node:path';
import { atomicWrite, safeJoin } from '../project/fsutil';
import { opaqueOk } from '../remote/binding';
import {
  HOSTING_CONNECTION_ID_RE,
  HOSTING_PREVIEW_KINDS,
  HOSTING_PUBLISH_MODES,
  HOSTING_RECEIPT_FORMS,
  HOSTING_REPLACED_DOMAINS_MAX,
  HOSTING_REPLACED_RECORDS_MAX,
  HOSTING_SMOKE_KINDS,
  hostingDomainName,
  hostingKindTakes,
  isHostingProvider,
  isHostingPublishMode,
  isHostingTargetKind,
  publishHooksProblem,
  webServerAccountId,
  webServerFolderOk,
  webServerSiteName,
  type HostingBinding,
  type HostingBindings,
  type HostingPreview,
  type HostingProviderId,
  type HostingPublishMode,
  type HostingReceipt,
  type HostingReplacedDns,
  type HostingReplacedDnsRecord,
  type HostingSmoke,
  type HostingSmokeAsks,
  type WebServerFolder
} from '@shared/hosting';
import { webServerAppAddress, webServerNodeAppOk, type WebServerNodeApp } from '@shared/web-server-app';
import {
  HOSTING_DESTINATION_ID_RE,
  HOSTING_DESTINATIONS_MAX,
  destinationAliasProblem,
  destinationNameOf,
  destinationNameProblem,
  hostingAliasable,
  type HostingDestination,
  type HostingDestinationReceipt,
  type HostingDestinationTarget
} from '@shared/hosting-destinations';

/** The file, relative to the project's folder. */
export const DEPLOY_STATE_FILE = '.siteorigin/deploy.json';
/** Larger than any the app writes. */
const MAX_BYTES = 64 * 1024;

/** A binding's ID: random, and nothing else. */
export const DEPLOY_BINDING_ID_RE = /^hb_[0-9a-f]{24}$/;

/** Which project, in which folder (canonical), a binding was chosen for. */
export interface DeployOwner {
  projectId: string;
  dir: string;
}

/**
 * The file as stored: the target of each way of publishing that has one, the named destinations (#4559), and who they
 * are for.
 */
interface Stored {
  owner: DeployOwner;
  bindings: Partial<Record<HostingPublishMode, HostingBinding>>;
  destinations: HostingDestination[];
}

const DAMAGED = 'Where this project publishes to could not be read. Choose its site again.';
/** The destinations (#4559) as the file has them, when they are not what the app writes. */
export const DESTINATIONS_DAMAGED =
  'This project’s destinations could not be read, so none of them can be published to or changed. Delete the "destinations" list in .siteorigin/deploy.json, keeping the rest of the file, then add them again.';

/** No target for either way of publishing. */
const NONE: HostingBindings = { static: null, full: null };

export class DeployBindingError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isTime = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

/**
 * A public HTTPS address with nothing signed into it: what a deployment is served at. No query or fragment either,
 * where a provider's signed preview address carries its signature.
 */
export function publicHttpsUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname && !u.search && !u.hash && u.href === v;
  } catch {
    return false;
  }
}

/** A site's own address as a check asked for it, and what the host answered: short plain text, nothing more. */
const smokePathOk = (v: unknown) =>
  v === undefined || (typeof v === 'string' && v.startsWith('/') && v.length <= 2048 && /^[\x21-\x7e]+$/.test(v));
const smokeAnswerOk = (v: unknown) => v === undefined || (typeof v === 'string' && v.length <= 120 && /^[\x20-\x7e]+$/.test(v));

/**
 * What a check still has to ask of a Node.js app once it restarts (#3340), as the check made it: the site's own
 * addresses as asked (encoded, with any query), and a redirect's answer as the site gives it, which may be another
 * site's address as the author wrote it. Kept whole or not at all, so a check asked again never skips one silently: up to
 * SMOKE_ASK_MAX characters each, with no control characters.
 */
const SMOKE_ASK_MAX = 16_384;
const smokeAskText = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= SMOKE_ASK_MAX && !/[\x00-\x1f\x7f]/.test(v);
const smokeAskPath = (v: unknown) => smokeAskText(v) && v.startsWith('/');
/** A site's base path: empty at the domain's root, else `/` and its folders. */
const smokeMountOk = (v: unknown) => v === '' || (smokeAskPath(v) && !(v as string).endsWith('/'));

/** Whether `v` is what a check still has to ask once a Node.js app restarts, as the app writes it (#3340). */
function smokeAsksOk(v: unknown): v is HostingSmokeAsks {
  if (!isRecord(v) || !smokeMountOk(v.mount)) return false;
  const { page, held, unavailable, redirect, endpoint } = v;
  const address = (a: unknown) => a === undefined || smokeAskPath(a);
  const kept = redirect === undefined || (isRecord(redirect) && smokeAskPath(redirect.path) && smokeAskText(redirect.to));
  return (
    address(page) &&
    address(endpoint) &&
    kept &&
    (held === undefined || held === true) &&
    (unavailable === undefined || unavailable === true)
  );
}

/** `asks` as the app keeps them: only what they are made of, or none when any of it can't be kept (the app is then published again). */
export function keptSmokeAsks(asks: HostingSmokeAsks): HostingSmokeAsks | null {
  if (!smokeAsksOk(asks)) return null;
  const { mount, page, held, unavailable, redirect, endpoint } = asks;
  return {
    mount,
    ...(page !== undefined ? { page } : {}),
    ...(held ? { held: true as const } : {}),
    ...(unavailable ? { unavailable: true as const } : {}),
    ...(redirect ? { redirect: { path: redirect.path, to: redirect.to } } : {}),
    ...(endpoint !== undefined ? { endpoint } : {})
  };
}

/** Whether `v` is a full site's check at the host as the app writes it (shared/hosting.ts, HostingSmoke). */
export function smokeOk(v: unknown): v is HostingSmoke {
  return (
    isRecord(v) &&
    (v.status === 'passed' || v.status === 'failed' || v.status === 'interrupted') &&
    Array.isArray(v.checks) &&
    (v.expect === undefined || v.expect === 'unavailable' || v.expect === 'locked') &&
    (v.asks === undefined || smokeAsksOk(v.asks)) &&
    v.checks.length <= HOSTING_SMOKE_KINDS.length &&
    v.checks.every(
      (c) =>
        isRecord(c) &&
        HOSTING_SMOKE_KINDS.includes(c.kind as never) &&
        (c.result === 'passed' || c.result === 'failed' || c.result === 'skipped') &&
        smokePathOk(c.path) &&
        smokeAnswerOk(c.answer)
    ) &&
    // One check of each kind, as a check writes them.
    new Set(v.checks.map((c) => (c as { kind: unknown }).kind)).size === v.checks.length
  );
}

/** A fingerprint of a form's place on the website, or of its settings, as the app writes them. */
const FORM_PRINT_RE = /^[0-9a-f]{16}$/;

/** Whether `v` is the forms of a receipt as the app writes them: each form's fingerprint, by its place. */
export function receiptFormsOk(v: unknown): v is Record<string, string> {
  if (!isRecord(v)) return false;
  const keys = Object.keys(v);
  return (
    keys.length <= HOSTING_RECEIPT_FORMS &&
    keys.every((k) => FORM_PRINT_RE.test(k) && typeof v[k] === 'string' && FORM_PRINT_RE.test(v[k] as string))
  );
}

export function receiptOk(r: unknown): r is HostingReceipt {
  return (
    isRecord(r) &&
    publicHttpsUrl(r.url) &&
    // None for a deployment a rollback put back live (#3880).
    (r.revision === null || (Number.isSafeInteger(r.revision) && (r.revision as number) >= 0)) &&
    isTime(r.publishedAt) &&
    opaqueOk(r.deployId) &&
    (r.envDeployId === undefined || opaqueOk(r.envDeployId)) &&
    (r.digest === undefined || (typeof r.digest === 'string' && /^[0-9a-f]{64}$/.test(r.digest))) &&
    isHostingTargetKind(r.kind) &&
    isHostingPublishMode(r.mode) &&
    // A full site is checked at the host, and so is a password-protected static website (#2619, #2620).
    (r.smoke === undefined || smokeOk(r.smoke)) &&
    (r.hostProtected === undefined || r.hostProtected === true) &&
    receiptFormsOk(r.forms)
  );
}

/** Whether `v` is a preview (#3882) as the app writes it: the host's name for it, its own address, and what it was built from. */
export function previewOk(v: unknown): v is HostingPreview {
  return (
    isRecord(v) &&
    opaqueOk(v.deployId) &&
    publicHttpsUrl(v.url) &&
    typeof v.digest === 'string' &&
    /^[0-9a-f]{64}$/.test(v.digest) &&
    Number.isSafeInteger(v.revision) &&
    (v.revision as number) >= 0 &&
    isTime(v.createdAt) &&
    typeof v.day === 'string' &&
    /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v.day) &&
    Number.isSafeInteger(v.at) &&
    (v.at as number) >= 0
  );
}

/** Only the fields a preview has. */
const plainPreview = (p: HostingPreview): HostingPreview => ({
  deployId: p.deployId,
  url: p.url,
  digest: p.digest,
  revision: p.revision,
  createdAt: p.createdAt,
  day: p.day,
  at: p.at
});

/** Only the fields a check has: what it expected, and what is still to ask (#3340) as it can be kept. */
const plainSmoke = (s: HostingSmoke): HostingSmoke => {
  const asks = s.asks && keptSmokeAsks(s.asks);
  return {
    status: s.status,
    checks: s.checks.map((c) => ({
      kind: c.kind,
      result: c.result,
      ...(c.path !== undefined ? { path: c.path } : {}),
      ...(c.answer !== undefined ? { answer: c.answer } : {})
    })),
    ...(s.expect ? { expect: s.expect } : {}),
    ...(asks ? { asks } : {})
  };
};

/** A host name a CNAME record can point at: lower case, labels of letters, digits, hyphens or underscores. */
const CNAME_TARGET_LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
const ZONE_ID_RE = /^[A-Za-z0-9]{1,64}$/;

/**
 * Whether `v` is a DNS record SiteOrigin Builder replaced (#3327), as it keeps one: an A record's IPv4 address, an AAAA
 * record's IPv6 address, or a CNAME record's host name in lower case, whether it was proxied, and its TTL (1, the
 * host's automatic one, or 30 seconds to a day).
 */
export function replacedRecordOk(v: unknown): v is HostingReplacedDnsRecord {
  if (!isRecord(v) || typeof v.content !== 'string' || typeof v.proxied !== 'boolean') return false;
  if (typeof v.ttl !== 'number' || !Number.isInteger(v.ttl) || !(v.ttl === 1 || (v.ttl >= 30 && v.ttl <= 86400))) return false;
  const c = v.content;
  if (v.type === 'A') return isIPv4(c);
  if (v.type === 'AAAA') return c.length <= 45 && isIPv6(c);
  return v.type === 'CNAME' && c.length <= 253 && c.split('.').length > 1 && c.split('.').every((l) => CNAME_TARGET_LABEL.test(l));
}

/** Whether `v` is the records a target keeps for its domains, by domain, as the app writes them. */
function replacedDnsOk(v: unknown): v is Record<string, HostingReplacedDns> {
  if (!isRecord(v)) return false;
  const names = Object.keys(v);
  // None at all is none kept, and written as none.
  if (names.length > HOSTING_REPLACED_DOMAINS_MAX) return false;
  return names.every((name) => {
    const e = v[name];
    return (
      hostingDomainName(name) === name &&
      isRecord(e) &&
      typeof e.zoneId === 'string' &&
      ZONE_ID_RE.test(e.zoneId) &&
      Array.isArray(e.records) &&
      e.records.length >= 1 &&
      e.records.length <= HOSTING_REPLACED_RECORDS_MAX &&
      e.records.every(replacedRecordOk)
    );
  });
}

/** Only the fields kept records have. */
const plainReplaced = (v: Record<string, HostingReplacedDns>): Record<string, HostingReplacedDns> =>
  Object.fromEntries(
    Object.entries(v).map(([name, e]) => [
      name,
      { zoneId: e.zoneId, records: e.records.map((r) => ({ type: r.type, content: r.content, proxied: r.proxied, ttl: r.ttl })) }
    ])
  );

const ownerOk = (o: unknown): o is DeployOwner =>
  isRecord(o) && typeof o.projectId === 'string' && o.projectId !== '' && typeof o.dir === 'string' && isAbsolute(o.dir);

/** Whether `v` is a binding as the app writes it, without its owner. */
export function bindingOk(v: unknown): v is HostingBinding {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    DEPLOY_BINDING_ID_RE.test(v.id) &&
    typeof v.connectionId === 'string' &&
    HOSTING_CONNECTION_ID_RE.test(v.connectionId) &&
    isHostingProvider(v.provider) &&
    opaqueOk(v.accountId) &&
    (v.accountName === undefined || opaqueOk(v.accountName)) &&
    isHostingTargetKind(v.kind) &&
    opaqueOk(v.siteId) &&
    opaqueOk(v.siteName) &&
    isHostingPublishMode(v.mode) &&
    // A kind of target the provider has, which can take that way of publishing: never a full site to a Pages project.
    hostingKindTakes(v.provider, v.kind, v.mode) &&
    // The receipt of a publish to this target, the same way: one of another kind or way is no receipt of its.
    (v.receipt === null || (receiptOk(v.receipt) && v.receipt.kind === v.kind && v.receipt.mode === v.mode)) &&
    // The deployment the author agreed to replace when choosing the target (#2656), or none.
    (v.replaces === null || opaqueOk(v.replaces)) &&
    // A folder on the author's own web server (#2659) has where it is and how it is reached, which name its account,
    // site and name; no other target has one.
    (v.provider === 'web-server'
      ? webServerFolderOk(v.server) && v.accountId === webServerAccountId(v.server) && v.siteName === webServerSiteName(v.server)
      : v.server === undefined) &&
    // A full site's Node.js app (#3333) is named by its folder as cPanel has it, which stays the same however the
    // connection sees it, and mounted at an address cPanel can mount one at. A static site's target has none.
    (v.kind === 'app'
      ? webServerNodeAppOk(v.app) && v.siteId === v.app.root && webServerAppAddress((v.server as WebServerFolder).publicUrl) !== null
      : v.app === undefined && (!v.server || v.siteId === (v.server as WebServerFolder).folder)) &&
    // The records the author's own domains replaced (#3327): only a Cloudflare Pages project's domains replace any.
    (v.replacedDns === undefined || (v.provider === 'cloudflare' && v.kind === 'pages' && replacedDnsOk(v.replacedDns))) &&
    // A static site's preview (#3882), only at a host and kind of target that makes them.
    (v.preview === undefined || (v.mode === 'static' && HOSTING_PREVIEW_KINDS[v.provider].includes(v.kind) && previewOk(v.preview))) &&
    // The package.json scripts a publish here runs (#4560).
    (v.publishHooks === undefined || publishHooksProblem(v.publishHooks) === null)
  );
}

/** Only the fields a web server folder has. */
const plainServer = (f: WebServerFolder): WebServerFolder => ({
  protocol: f.protocol,
  host: f.host,
  port: f.port,
  username: f.username,
  folder: f.folder,
  publicUrl: f.publicUrl,
  auth: f.auth,
  trustedFingerprint: f.trustedFingerprint
});

/** Only the fields a web server's Node.js app has. */
const plainApp = (a: WebServerNodeApp): WebServerNodeApp => ({
  root: a.root,
  startupFile: a.startupFile,
  minNode: a.minNode,
  manualSetup: a.manualSetup && { confirmed: a.manualSetup.confirmed },
  nodeUnavailable: a.nodeUnavailable
});

/** Only the fields a binding has, so nothing else read or given is ever written or sent. */
const plain = (b: HostingBinding): HostingBinding => ({
  id: b.id,
  connectionId: b.connectionId,
  provider: b.provider,
  accountId: b.accountId,
  ...(b.accountName ? { accountName: b.accountName } : {}),
  kind: b.kind,
  siteId: b.siteId,
  siteName: b.siteName,
  mode: b.mode,
  replaces: b.replaces,
  ...(b.server ? { server: plainServer(b.server) } : {}),
  ...(b.app ? { app: plainApp(b.app) } : {}),
  ...(b.replacedDns && Object.keys(b.replacedDns).length ? { replacedDns: plainReplaced(b.replacedDns) } : {}),
  ...(b.preview ? { preview: plainPreview(b.preview) } : {}),
  // Kept only while either list names a script.
  ...(b.publishHooks && (b.publishHooks.beforePublish.length || b.publishHooks.afterPublish.length)
    ? { publishHooks: { beforePublish: [...b.publishHooks.beforePublish], afterPublish: [...b.publishHooks.afterPublish] } }
    : {}),
  receipt: b.receipt && {
    url: b.receipt.url,
    revision: b.receipt.revision,
    publishedAt: b.receipt.publishedAt,
    deployId: b.receipt.deployId,
    ...(b.receipt.envDeployId ? { envDeployId: b.receipt.envDeployId } : {}),
    ...(b.receipt.digest ? { digest: b.receipt.digest } : {}),
    kind: b.receipt.kind,
    mode: b.receipt.mode,
    ...(b.receipt.smoke ? { smoke: plainSmoke(b.receipt.smoke) } : {}),
    ...(b.receipt.hostProtected ? { hostProtected: true as const } : {}),
    forms: { ...b.receipt.forms }
  }
});

/** Whether `v` is a destination's receipt (#4559) as the app writes it. */
function destinationReceiptOk(v: unknown): v is HostingDestinationReceipt {
  return (
    isRecord(v) &&
    publicHttpsUrl(v.url) &&
    opaqueOk(v.deployId) &&
    typeof v.digest === 'string' &&
    /^[0-9a-f]{64}$/.test(v.digest) &&
    Number.isSafeInteger(v.revision) &&
    (v.revision as number) >= 0 &&
    isTime(v.publishedAt)
  );
}

/** Whether `v` is where a destination publishes (#4559), as the app writes it, for a site published `mode`. */
function destinationTargetOk(v: unknown, mode: HostingPublishMode): v is HostingDestinationTarget {
  if (
    !isRecord(v) ||
    typeof v.connectionId !== 'string' ||
    !HOSTING_CONNECTION_ID_RE.test(v.connectionId) ||
    !isHostingProvider(v.provider) ||
    v.provider === 'web-server' ||
    !opaqueOk(v.accountId) ||
    (v.accountName !== undefined && !opaqueOk(v.accountName)) ||
    !isHostingTargetKind(v.kind) ||
    !opaqueOk(v.siteId) ||
    !opaqueOk(v.siteName) ||
    !hostingKindTakes(v.provider, v.kind, mode)
  )
    return false;
  if (v.via === 'alias')
    return (
      typeof v.bindingId === 'string' &&
      DEPLOY_BINDING_ID_RE.test(v.bindingId) &&
      typeof v.alias === 'string' &&
      hostingAliasable(v.provider, v.kind, mode) &&
      destinationAliasProblem(v.alias, v.provider, v.siteName) === null
    );
  return v.via === 'site' && (v.replaces === null || opaqueOk(v.replaces));
}

/** Whether `v` is a destination (#4559) as the app writes it. */
export function destinationOk(v: unknown): v is HostingDestination {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    HOSTING_DESTINATION_ID_RE.test(v.id) &&
    typeof v.name === 'string' &&
    destinationNameOf(v.name) === v.name &&
    destinationNameProblem(v.name, []) === null &&
    isHostingPublishMode(v.mode) &&
    destinationTargetOk(v.target, v.mode) &&
    (v.receipt === null || destinationReceiptOk(v.receipt))
  );
}

/** Whether `v` is the destinations as the app writes them: at most ten, none sharing an ID or a name. */
export function destinationsOk(v: unknown): v is HostingDestination[] {
  if (!Array.isArray(v) || v.length > HOSTING_DESTINATIONS_MAX || !v.every(destinationOk)) return false;
  const names = v.map((d) => d.name);
  return new Set(v.map((d) => d.id)).size === v.length && names.every((n, i) => destinationNameProblem(n, names.slice(0, i)) === null);
}

/** Only the fields a destination has. */
const plainDestination = (d: HostingDestination): HostingDestination => {
  const t = d.target;
  const base = {
    connectionId: t.connectionId,
    provider: t.provider,
    accountId: t.accountId,
    ...(t.accountName ? { accountName: t.accountName } : {}),
    kind: t.kind,
    siteId: t.siteId,
    siteName: t.siteName
  };
  return {
    id: d.id,
    name: d.name,
    mode: d.mode,
    target:
      t.via === 'alias'
        ? { via: 'alias', ...base, bindingId: t.bindingId, alias: t.alias }
        : { via: 'site', ...base, replaces: t.replaces },
    receipt: d.receipt && {
      url: d.receipt.url,
      deployId: d.receipt.deployId,
      digest: d.receipt.digest,
      revision: d.receipt.revision,
      publishedAt: d.receipt.publishedAt
    }
  };
};

/** Whether `v` is the targets as the app writes them: each under the way of publishing it is for, and none sharing an ID. */
function bindingsOk(v: unknown): v is Stored['bindings'] {
  if (!isRecord(v)) return false;
  const keys = Object.keys(v);
  if (!keys.every((k) => isHostingPublishMode(k))) return false;
  const all = keys.map((k) => v[k]);
  if (!all.every((b, i) => bindingOk(b) && b.mode === keys[i])) return false;
  return new Set(all.map((b) => (b as HostingBinding).id)).size === all.length;
}

/** A way of publishing's target as the file has it: none, the target, or one that is not a target the app writes. */
type Slot = HostingBinding | null | 'damaged';

/**
 * Each way of publishing's target as the file has it, with the owner it was chosen for, each read on its own: one
 * edited into something the app would not write is damaged without spoiling the other's. A file that is not the app's
 * at all (not JSON, no owner, a way of publishing that is none) stops the read.
 */
/** The destinations (#4559) as the file has them: none, the list, or a list that is not one the app writes, kept as it was read. */
type DestinationsSlot = HostingDestination[] | { damaged: unknown };

async function readStoredSlots(
  dir: string
): Promise<{ owner: DeployOwner; slots: Record<HostingPublishMode, Slot>; destinations: DestinationsSlot } | null> {
  // Never through a link out of the project: `.siteorigin` made a link elsewhere is refused.
  const path = deployPath(dir);
  const st = await fs
    .lstat(path)
    .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : Promise.reject(e)));
  if (!st) return null;
  const damaged = () => new DeployBindingError(DAMAGED);
  if (!st.isFile() || st.size > MAX_BYTES) throw damaged();
  // A file that cannot be read (its permissions, the disk) stops the read: only one that is not the app's is damaged,
  // and so replaced when a target is chosen.
  const text = await fs.readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw damaged();
  }
  if (
    !isRecord(parsed) ||
    !ownerOk(parsed.owner) ||
    !isRecord(parsed.bindings) ||
    !Object.keys(parsed.bindings).every((k) => isHostingPublishMode(k))
  )
    throw damaged();
  const stored = parsed as unknown as { owner: DeployOwner; bindings: Record<string, unknown>; destinations?: unknown };
  // Read on their own: damaged, they stop only a publish to a destination, and are written back as they were read, so
  // a change to Production never drops one that still names a target it must not publish over.
  const destinations: DestinationsSlot =
    stored.destinations === undefined
      ? []
      : destinationsOk(stored.destinations)
        ? stored.destinations.map(plainDestination)
        : { damaged: stored.destinations };
  const slot = (m: HostingPublishMode): Slot => {
    const b = stored.bindings[m];
    if (b === undefined) return null;
    return bindingOk(b) && b.mode === m ? plain(b) : 'damaged';
  };
  const out = { static: slot('static'), full: slot('full') };
  // Two targets under one ID: neither can be told apart from the other, so neither is used.
  if (out.static && out.full && out.static !== 'damaged' && out.full !== 'damaged' && out.static.id === out.full.id)
    return { owner: stored.owner, slots: { static: 'damaged', full: 'damaged' }, destinations };
  return { owner: stored.owner, slots: out, destinations };
}

/**
 * Each way of publishing's target as the file has it, for `owner`: none at all when they were chosen for another
 * project or folder (a copy, or a folder moved: readFormerDeployBindings).
 */
async function readSlots(dir: string, owner: DeployOwner): Promise<Record<HostingPublishMode, Slot>> {
  const stored = await readStoredSlots(dir);
  if (!stored || stored.owner.projectId !== owner.projectId || stored.owner.dir !== owner.dir) return { ...NONE };
  return stored.slots;
}

/**
 * The deployment targets chosen for this project in another folder (#2654), each way of publishing's that is sound: the
 * folder moved or was renamed, or this is a copy of it made outside the app. Null when the file names this folder,
 * another project, or no sound target. They are never published to as they are: only once their author confirms them,
 * and they are written again for this folder.
 */
export async function readFormerDeployBindings(
  dir: string,
  owner: DeployOwner
): Promise<{ bindings: HostingBindings; dir: string } | null> {
  const stored = await readStoredSlots(dir);
  if (!stored || stored.owner.projectId !== owner.projectId || stored.owner.dir === owner.dir) return null;
  const sound = (x: Slot) => (x === 'damaged' ? null : x);
  const bindings = { static: sound(stored.slots.static), full: sound(stored.slots.full) };
  return bindings.static || bindings.full ? { bindings, dir: stored.owner.dir } : null;
}

/**
 * The project's deployment targets, one for each way of publishing (null where it has none), or none at all when they
 * were chosen for another project or folder (a copy). A file, or a target in it, that is not one the app writes stops
 * the read.
 */
export async function readDeployBindings(dir: string, owner: DeployOwner): Promise<HostingBindings> {
  const slots = await readSlots(dir, owner);
  if (slots.static === 'damaged' || slots.full === 'damaged') throw new DeployBindingError(DAMAGED);
  return { static: slots.static, full: slots.full };
}

/** The project's deployment target for the way of publishing `mode`, or null when it has none for it; the other way's is not looked at. */
export async function readDeployBinding(dir: string, owner: DeployOwner, mode: HostingPublishMode): Promise<HostingBinding | null> {
  const slot = (await readSlots(dir, owner))[mode];
  if (slot === 'damaged') throw new DeployBindingError(DAMAGED);
  return slot;
}

/**
 * Keep `binding` as the project's target for its own way of publishing, for `owner`, leaving the other way's as it is;
 * or remove every target (null). A file that is not one the app writes, or was kept for another project or folder, keeps
 * nothing: the target written is then the only one.
 */
export async function writeDeployBinding(dir: string, owner: DeployOwner, binding: HostingBinding | null): Promise<void> {
  if (binding === null) return writeDeployBindings(dir, owner, NONE);
  if (!bindingOk(binding)) throw new DeployBindingError('That is not a deployment target the app writes.');
  await writeDeployBindings(dir, owner, { ...(await readDeployBindingsToReplace(dir, owner)), [binding.mode]: binding });
}

/**
 * The project's targets as a change to them starts from: none for a target, or a whole file, that is not one the app
 * writes (choosing a target replaces it), and any other failure (a link out of the project, the disk) stops the change.
 */
export async function readDeployBindingsToReplace(dir: string, owner: DeployOwner): Promise<HostingBindings> {
  try {
    const slots = await readSlots(dir, owner);
    // A damaged target is none; the other way's, if it is sound, is kept.
    return { static: slots.static === 'damaged' ? null : slots.static, full: slots.full === 'damaged' ? null : slots.full };
  } catch (e) {
    if (e instanceof DeployBindingError && e.message === DAMAGED) return { ...NONE };
    throw e;
  }
}

/**
 * Keep `bindings` as the project's targets, for `owner`, with its destinations (#4559) as they are kept: the file is
 * removed when there are none of either.
 */
export async function writeDeployBindings(dir: string, owner: DeployOwner, bindings: HostingBindings): Promise<void> {
  await writeDeployFile(dir, owner, bindings, await keptDestinations(dir, owner));
}

/**
 * The destinations kept for `owner`, as a change to Production starts from: as they were read, a damaged list
 * included, so it is written back untouched; none when the file is not the app's or was kept for another project or folder.
 */
async function keptDestinations(dir: string, owner: DeployOwner): Promise<DestinationsSlot> {
  const stored = await readStoredSlots(dir).catch((e: unknown) => {
    if (e instanceof DeployBindingError && e.message === DAMAGED) return null;
    throw e;
  });
  if (!stored || stored.owner.projectId !== owner.projectId || stored.owner.dir !== owner.dir) return [];
  return stored.destinations;
}

async function writeDeployFile(dir: string, owner: DeployOwner, bindings: HostingBindings, destinations: DestinationsSlot): Promise<void> {
  const text = deployBindingsText(owner, bindings, destinations);
  if (text === null) return fs.rm(deployPath(dir), { force: true });
  const path = deployPath(dir);
  await fs.mkdir(dirname(path), { recursive: true });
  await atomicWrite(path, text);
}

/**
 * The project's destinations (#4559), for `owner`: none when the file was kept for another project or folder (a copy,
 * whose destinations are added again). A file, or a list, that is not one the app writes stops the read.
 */
export async function readDeployDestinations(dir: string, owner: DeployOwner): Promise<HostingDestination[]> {
  const stored = await readStoredSlots(dir);
  if (!stored || stored.owner.projectId !== owner.projectId || stored.owner.dir !== owner.dir) return [];
  if (!Array.isArray(stored.destinations)) throw new DeployBindingError(DESTINATIONS_DAMAGED);
  return stored.destinations;
}

/**
 * Keep `destinations` as the project's, for `owner`, with Production's targets as they are. Production's must be read
 * whole: a damaged target is never dropped by a change to the destinations, which the guard compares with it.
 */
export async function writeDeployDestinations(dir: string, owner: DeployOwner, destinations: HostingDestination[]): Promise<void> {
  if (!destinationsOk(destinations)) throw new DeployBindingError('Those are not destinations the app writes.');
  const bindings = await readDeployBindings(dir, owner);
  await writeDeployFile(dir, owner, bindings, destinations.map(plainDestination));
}

/**
 * Whether `bindings` could be written for `owner` as they are, and read back (#3327): asked before a change at a host
 * that the app then has to keep, so it is never made when it could not be.
 */
export async function deployBindingsFit(dir: string, owner: DeployOwner, bindings: HostingBindings): Promise<boolean> {
  try {
    // With the destinations the write would keep beside them (#4559): the same answer as the write.
    deployBindingsText(owner, bindings, await keptDestinations(dir, owner));
    return true;
  } catch {
    return false;
  }
}

/** The file `writeDeployBindings` writes, or null for none (no target, no destination); throws when it is not one the app writes. */
function deployBindingsText(owner: DeployOwner, bindings: HostingBindings, destinations: DestinationsSlot): string | null {
  const kept: Stored['bindings'] = {};
  for (const m of HOSTING_PUBLISH_MODES) {
    const b = bindings[m];
    if (!b) continue;
    if (!bindingOk(b)) throw new DeployBindingError('That is not a deployment target the app writes.');
    kept[m] = plain(b);
  }
  const listed = Array.isArray(destinations) ? destinations : destinations.damaged;
  const none = Array.isArray(destinations) && destinations.length === 0;
  if (!Object.keys(kept).length && none) return null;
  if (!bindingsOk(kept) || !ownerOk(owner)) throw new DeployBindingError('That is not a deployment target the app writes.');
  const stored: Omit<Stored, 'destinations'> & { destinations?: unknown } = {
    owner: { projectId: owner.projectId, dir: owner.dir },
    bindings: kept,
    ...(none ? {} : { destinations: listed })
  };
  const text = `${JSON.stringify(stored, null, 2)}\n`;
  // Never one larger than is read back: the targets would be lost with it.
  if (Buffer.byteLength(text) > MAX_BYTES) throw new DeployBindingError('Where this project publishes to holds too much to keep.');
  return text;
}

/** The file's path in the project at `dir`, or throws when a link on the way leads out of it. */
function deployPath(dir: string): string {
  try {
    return safeJoin(dir, DEPLOY_STATE_FILE);
  } catch {
    throw new DeployBindingError('Where this project publishes to is kept in a folder outside the project, so it was not used.');
  }
}

/**
 * Whether the project in `dir` (canonical) publishes, either way or to a destination, with the connection `connectionId` at `provider`
 * (#3080): read as the project itself reads its targets, so a copy made in another folder, or a file chosen for another
 * project (when `projectId` is known), says no. A file that can't be read says no rather than stopping the caller.
 */
export async function publishesWith(dir: string, provider: HostingProviderId, connectionId: string, projectId?: string): Promise<boolean> {
  const stored = await readStoredSlots(dir).catch(() => null);
  if (!stored || stored.owner.dir !== dir || (projectId !== undefined && stored.owner.projectId !== projectId)) return false;
  return (
    HOSTING_PUBLISH_MODES.some((m) => {
      const slot = stored.slots[m];
      return !!slot && slot !== 'damaged' && slot.provider === provider && slot.connectionId === connectionId;
    }) ||
    // A destination (#4559) publishes with its connection too.
    (Array.isArray(stored.destinations) &&
      stored.destinations.some((d) => d.target.provider === provider && d.target.connectionId === connectionId))
  );
}
