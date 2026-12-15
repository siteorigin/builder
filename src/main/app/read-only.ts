/**
 * What a request that would change a project answers while the project is open read-only.
 */
import { controller } from './services';

/** A read-only project (newer format, or another app is editing it) refuses anything that writes to it. */
export const readOnlyReason = () => controller.session?.readOnly?.reason ?? null;
/** The `code` of a hosting or Git answer refused because the project is read-only. */
export const READ_ONLY = { code: 'read-only' } as const;
/**
 * `change()`, unless the open project is read-only: then its refusal, the reason as its message, with `extra` beside it
 * (the code or warnings its answer's type carries), before anything is asked of the controller.
 */
export function unlessReadOnly<R, E extends object>(extra: E, change: () => R): R | ({ ok: false; message: string } & E) {
  const message = readOnlyReason();
  return message ? { ok: false, message, ...extra } : change();
}
