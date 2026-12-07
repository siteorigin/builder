import type { z } from 'zod';
import { signDeviceChallenge } from '../../src/shared/editorial/bootstrap';
import {
  CHALLENGE_RESPONSE_SCHEMA,
  ERROR_RESPONSE_SCHEMA,
  mailboxPath,
  requestDigest,
  signChallengeRequest,
  type MailboxError,
  type MailboxLimit,
  type MailboxOperation,
  type Principal
} from '../../src/shared/editorial/mailbox';
import type { SigningKeyPair } from '../../src/shared/editorial/signatures';

/**
 * The writer's side of the mailbox API (src/shared/editorial/mailbox.ts): JSON POSTs to its own origin, each answer
 * checked against the protocol's schema before anything reads it. A bound device proves itself for each request by
 * asking for a challenge naming exactly that request, signed with its own key, and signing the challenge it is given.
 */

/** A refusal the page can explain: the mailbox's own code, or that it could not be reached or answered nonsense. */
export type Failure = {
  ok: false;
  status: number;
  error: MailboxError | 'offline' | 'malformed';
  limit?: MailboxLimit;
  retryAfter?: number;
};
export type Answer<T> = { ok: true; status: number; body: T } | Failure;

/** Who is asking: a grant's bound device, with the key the link bound to it. */
export interface DeviceIdentity {
  grantId: string;
  generation: number;
  deviceKeyId: string;
  device: SigningKeyPair;
}

export class MailboxClient {
  constructor(
    /** The mailbox origin, `w.<relay host>`: this page's own. */
    readonly origin: string,
    readonly mailboxId: string,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init)
  ) {}

  /** An operation anyone holding the link may call: opening its invitation and claiming it. */
  call<T extends z.ZodType>(operation: MailboxOperation, data: unknown, schema: T): Promise<Answer<z.infer<T>>> {
    return this.post(operation, data, schema);
  }

  /**
   * An operation the grant's bound device calls, with a proof made for exactly this request. `proceed`, when given, is
   * asked last, just before the request goes: false stops it there (as if offline), for work that may have been
   * called off while its challenge was on the way.
   */
  async asDevice<T extends z.ZodType>(
    identity: DeviceIdentity,
    operation: MailboxOperation,
    data: unknown,
    schema: T,
    proceed?: () => Promise<boolean>
  ): Promise<Answer<z.infer<T>>> {
    const answer = await this.proven(identity, operation, data, schema, proceed);
    // A challenge used after it lapsed (a tab asleep in between) is refused: asked for once more, fresh.
    return !answer.ok && answer.error === 'unauthenticated' ? this.proven(identity, operation, data, schema, proceed) : answer;
  }

  private async proven<T extends z.ZodType>(
    identity: DeviceIdentity,
    operation: MailboxOperation,
    data: unknown,
    schema: T,
    proceed?: () => Promise<boolean>
  ): Promise<Answer<z.infer<T>>> {
    const principal: Principal = {
      kind: 'device',
      grantId: identity.grantId,
      generation: identity.generation,
      deviceKeyId: identity.deviceKeyId
    };
    const digest = await requestDigest(this.origin, mailboxPath(this.mailboxId, operation), data);
    const request = await signChallengeRequest(this.origin, this.mailboxId, identity.device, principal, digest);
    const issued = await this.post('challenges', request, CHALLENGE_RESPONSE_SCHEMA);
    if (!issued.ok) return issued;
    if (issued.body.kind !== 'device') return { ok: false, status: issued.status, error: 'malformed' };
    const challenge = issued.body.challenge;
    if (
      challenge.mailboxId !== this.mailboxId ||
      challenge.grantId !== identity.grantId ||
      challenge.generation !== identity.generation ||
      challenge.requestDigest !== digest
    )
      return { ok: false, status: issued.status, error: 'malformed' };
    const signature = await signDeviceChallenge(identity.device, challenge);
    if (proceed && !(await proceed())) return { ok: false, status: 0, error: 'offline' };
    return this.post(operation, { proof: { kind: 'device', challenge, signature }, data }, schema);
  }

  private async post<T extends z.ZodType>(operation: MailboxOperation, body: unknown, schema: T): Promise<Answer<z.infer<T>>> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.origin}${mailboxPath(this.mailboxId, operation)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer'
      });
    } catch {
      return { ok: false, status: 0, error: 'offline' };
    }
    let json: unknown = null;
    try {
      json = response.status === 204 ? null : await response.json();
    } catch {
      // A gateway's page in place of the mailbox's answer, or a success whose answer was lost on the way (the request
      // may have done its work, and asking again gets the same answer): treated as the mailbox being out of reach.
      return { ok: false, status: response.status, error: response.ok || response.status >= 500 ? 'offline' : 'malformed' };
    }
    if (!response.ok) {
      const refusal = ERROR_RESPONSE_SCHEMA.safeParse(json);
      if (!refusal.success) return { ok: false, status: response.status, error: response.status >= 500 ? 'offline' : 'malformed' };
      const retry = Number(response.headers.get('retry-after'));
      return {
        ok: false,
        status: response.status,
        error: refusal.data.error,
        ...(refusal.data.limit ? { limit: refusal.data.limit } : {}),
        ...(Number.isFinite(retry) && retry > 0 ? { retryAfter: retry } : {})
      };
    }
    const parsed = schema.safeParse(json);
    return parsed.success
      ? { ok: true, status: response.status, body: parsed.data }
      : { ok: false, status: response.status, error: 'malformed' };
  }
}

/** Whether a failure may pass if the same request is tried again later, as against a refusal that stands. */
export function transient(failure: Failure): boolean {
  return (
    failure.error === 'offline' ||
    failure.error === 'upload_busy' ||
    failure.error === 'rate_limited' ||
    failure.error === 'challenges_full' ||
    failure.error === 'storage_unavailable' ||
    failure.error === 'mailbox_unavailable' ||
    failure.status >= 500
  );
}
