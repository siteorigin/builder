/**
 * A host refusal during paid teaching. Only these fixed messages cross from the adapter into batch
 * diagnostics. The response body can contain credentials or a copy of the prompt.
 */
const STOPS = {
  batch: { code: 'invalid_request', message: 'Teaching stopped because the batch status could not be checked.' },
  credit: { code: 'quota_exhausted', message: 'Teaching stopped because the host credit limit was reached (402).' },
  rate: { code: 'rate_limit', message: 'Teaching stopped because the host rate limit was reached (429).' },
  key: { code: 'auth', message: 'Teaching stopped because the host refused its key (401 or 403).' },
  model: { code: 'invalid_request', message: 'Teaching stopped because the host could not find its model (404).' }
} as const;

type TeachingStop = (typeof STOPS)[keyof typeof STOPS];

export function isTeachingStop(message: unknown): boolean {
  return Object.values(STOPS).some((stop) => stop.message === message);
}

/** Only call for a failed response, including an error event inside a stream. */
export function teachingStop(status: number, body = ''): TeachingStop | undefined {
  if (status === 402 || /credit limit exceeded|insufficient[_ ](?:quota|credits)/i.test(body)) return STOPS.credit;
  if (status === 429 || /rate_limit_exceeded/i.test(body)) return STOPS.rate;
  if (status === 401 || status === 403) return STOPS.key;
  if (status === 404) return STOPS.model;
  return undefined;
}

/**
 * A permanent host refusal stops the teacher and the consultant. Parallel headless sessions
 * also check for a peer's refusal before each send, including retries.
 */
export class TeacherLimits {
  private reason?: TeachingStop;
  constructor(private readonly shared?: { read(): string[]; publish(code: TeachingStop['code']): void }) {}

  get stopped(): TeachingStop | undefined {
    if (!this.reason && this.shared) {
      try {
        const codes = this.shared.read();
        if (codes.length) this.reason = Object.values(STOPS).find((s) => codes.includes(s.code)) ?? STOPS.batch;
      } catch {
        this.reason = STOPS.batch;
      }
    }
    return this.reason;
  }

  refusal(status: number, body: string): TeachingStop | undefined {
    if (this.stopped) return this.reason;
    const stop = teachingStop(status, body);
    if (stop) {
      this.reason = stop;
      // The local refusal must still reach the runner if the work directory was lost.
      try {
        this.shared?.publish(stop.code);
      } catch {
        /* Peers also refuse unreadable status. */
      }
    }
    return stop;
  }
}

/** Judge and task writer responses, including a host that reports an error inside a 200 response. */
export async function refusedTeachingRequest(response: Response): Promise<string | undefined> {
  const stop = teachingStop(response.status);
  if (stop) {
    await response.body?.cancel().catch(() => undefined);
    return stop.message;
  }
  return teachingStop(response.status, await response.text().catch(() => ''))?.message;
}
