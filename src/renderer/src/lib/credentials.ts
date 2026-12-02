/**
 * Word that a credential shared by an external source and the endpoints changed in this window (#3045): a source
 * secret linked to an endpoint variable or kept apart from it, or a variable given a value. Connect external source and
 * the Endpoints panel each show what the other keeps, so each reads it again when the other changes it. `origin` is
 * whoever changed it, which has read it again itself.
 */
type Listener = (origin: unknown) => void;

const listeners = new Set<Listener>();

/** Call `f` after each change, until the function returned is called. */
export function onCredentialsChanged(f: Listener): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** Say that `origin` changed a credential. */
export function credentialsChanged(origin: unknown): void {
  for (const f of [...listeners]) f(origin);
}
