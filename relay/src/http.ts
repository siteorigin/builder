/**
 * The headers the Worker uses to tell a SessionRoom what it has already checked about a request. The Worker builds
 * every request it sends a room from scratch, so nothing a client sends ever arrives under these names.
 */
export const INTERNAL_HEADERS = {
  room: 'x-relay-room',
  method: 'x-relay-method',
  target: 'x-relay-target',
  secure: 'x-relay-secure',
  /** On a room's answer to a preview request: the room itself turned the guest away (never set on the host's own). */
  refused: 'x-relay-refused',
  /** On a room's own answer to a preview request: the page a browser opening it is shown (pages.ts, RefusalKind). */
  page: 'x-relay-page'
} as const;

/** A request from the Worker to a room's object, at one of the object's own paths. */
export function roomRequest(
  path: '/create' | '/connect' | '/admission' | '/preview',
  roomId: string | null,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal | null } = {}
): Request {
  return new Request(`https://session-room${path}`, {
    method: init.method ?? 'GET',
    // The room's own routes carry the room ID; preview requests come by the preview host alone, which named the object.
    headers: { ...init.headers, ...(roomId ? { [INTERNAL_HEADERS.room]: roomId } : {}) },
    body: init.body,
    signal: init.signal ?? undefined,
    // A preview redirect is the guest's browser's to follow, never the Worker's.
    redirect: 'manual'
  });
}

/** The answers textResponse made, so the Worker can tell its own refusals from a host's pages passing through. */
const refusals = new WeakSet<Response>();

/** A short plain-text answer that no cache keeps. A browser opening it in a tab is shown a page instead (pages.ts). */
export function textResponse(status: number, message: string, headers: Record<string, string> = {}): Response {
  const response = new Response(`${message}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers }
  });
  refusals.add(response);
  return response;
}

/** Whether a response is a refusal textResponse made in this isolate. */
export function isRefusal(response: Response): boolean {
  return refusals.has(response);
}

/** The request body as text, or null when it is longer than `max` bytes; reading stops as soon as it is. */
export async function readBoundedText(request: Request, max: number): Promise<string | null> {
  const declared = request.headers.get('content-length');
  if (declared !== null && !(Number(declared) <= max)) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * The headers the Worker uses to tell an EditorialMailbox what it has already checked: the mailbox origin the request
 * came to (what its proofs are bound to) and the mailbox ID from its path. Every request to a mailbox is built from
 * scratch, so nothing a client sends arrives under these names.
 */
export const MAILBOX_HEADERS = {
  origin: 'x-relay-mailbox-origin',
  mailbox: 'x-relay-mailbox'
} as const;

/**
 * A mailbox's JSON answer, or a refusal's `{ error }`: never cached, never sniffed, never framed, readable by its own
 * origin's pages only, and with no CORS grant of any kind. A 204 has no body.
 */
export function mailboxJson(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const base = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    ...headers
  };
  if (status === 204) return new Response(null, { status, headers: base });
  return new Response(JSON.stringify(body), { status, headers: { ...base, 'content-type': 'application/json; charset=utf-8' } });
}
