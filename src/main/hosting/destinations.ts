/**
 * The main process's side of named destinations (#4559): what the editor asks to change, read strictly, and what the
 * guard compares a destination with (shared/hosting-destinations.ts).
 */
import {
  HOSTING_CONNECTION_ID_RE,
  HOSTING_PUBLISH_MODES,
  isCloudHostingProvider,
  isHostingTargetKind,
  type HostingBindings
} from '@shared/hosting';
import {
  HOSTING_DESTINATION_ID_RE,
  productionClaim,
  type ClaimedTarget,
  type HostingDestinationChange
} from '@shared/hosting-destinations';
import { opaqueOk } from '../remote/binding';
import { DEPLOY_BINDING_ID_RE } from './binding';

/** Why nothing is published to a destination of a Password protected website (#4559). */
export const DESTINATION_PROTECTED =
  'A Password protected website can’t be published to a destination, so nothing was published. Publish it to Production, or turn Password protected off in Site settings › Visibility.';

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Whether `v` is a plain object, as a request's parts are read. */
export const isRecordLike = isRecord;

/** A change the editor asked for, as the app takes one, or null when it is not one. Names and aliases are checked where they are kept. */
export function parseDestinationChange(v: unknown): HostingDestinationChange | null {
  if (!isRecord(v)) return null;
  const name = (n: unknown): n is string => typeof n === 'string' && n.length <= 200;
  const id = (i: unknown): i is string => typeof i === 'string' && HOSTING_DESTINATION_ID_RE.test(i);
  if (v.kind === 'rename') return id(v.id) && name(v.name) ? { kind: 'rename', id: v.id, name: v.name } : null;
  if (v.kind === 'remove') return id(v.id) ? { kind: 'remove', id: v.id } : null;
  if (v.kind !== 'add' || !name(v.name) || !isRecord(v.target)) return null;
  const t = v.target;
  if (t.via === 'alias')
    return typeof t.bindingId === 'string' && DEPLOY_BINDING_ID_RE.test(t.bindingId) && typeof t.alias === 'string' && t.alias.length <= 64
      ? { kind: 'add', name: v.name, target: { via: 'alias', bindingId: t.bindingId, alias: t.alias } }
      : null;
  if (
    t.via === 'site' &&
    typeof t.connectionId === 'string' &&
    HOSTING_CONNECTION_ID_RE.test(t.connectionId) &&
    isCloudHostingProvider(t.provider) &&
    opaqueOk(t.accountId) &&
    isHostingTargetKind(t.kind) &&
    opaqueOk(t.siteId)
  )
    return {
      kind: 'add',
      name: v.name,
      target: { via: 'site', connectionId: t.connectionId, provider: t.provider, accountId: t.accountId, kind: t.kind, siteId: t.siteId }
    };
  return null;
}

/** Production's targets, either way of publishing, as the guard compares them: both, whichever the website goes out as now. */
export const productionClaims = (bindings: HostingBindings): ClaimedTarget[] =>
  HOSTING_PUBLISH_MODES.flatMap((m) => {
    const b = bindings[m];
    return b ? [productionClaim(b)] : [];
  });

/** A repository's address as compared: its host and path, in lower case, without `.git`; null when it can't be read. */
function repositoryOf(url: string): string | null {
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(url);
  try {
    const u = scp ? new URL(`ssh://${scp[1]}/${scp[2]}`) : new URL(url);
    const path = u.pathname
      .replace(/\/+$/, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+/, '');
    return u.hostname && path ? `${u.hostname.toLowerCase()}/${path.toLowerCase()}` : null;
  } catch {
    return null;
  }
}

/**
 * Whether `a` and `b` are known to be different repositories: when either can't be read, they may be the same, and
 * the Git branch is compared (fail closed).
 */
export function otherRepository(a: string, b: string): boolean {
  const x = repositoryOf(a);
  const y = repositoryOf(b);
  return x !== null && y !== null && x !== y;
}
