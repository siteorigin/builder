/** Every object `frozen` has frozen through and through. */
const frozenThrough = new WeakSet<object>();

/**
 * `state` frozen through and through, so nothing can change it in place. A part this froze before is not looked at
 * again, so freezing a state that shares most of its documents with one frozen before costs what it does not share; a
 * part frozen some other way is looked through, since what it holds may not be.
 */
export function frozen<T>(state: T): T {
  if (state && typeof state === 'object' && !frozenThrough.has(state) && !ArrayBuffer.isView(state)) {
    frozenThrough.add(state);
    Object.freeze(state);
    for (const key of Object.keys(state)) frozen((state as Record<string, unknown>)[key]);
  }
  return state;
}

/** Whether `frozen` froze `value` through and through: nothing in it can ever change. */
export function isFrozenThrough(value: object): boolean {
  return frozenThrough.has(value);
}

/**
 * What `make` works out from `value` alone, kept in `memo` for as long as `value` is that object when it is frozen
 * through: nothing in it can change, so neither can the answer. Anything else is worked out every time.
 */
export function ofFrozen<K extends object, V>(memo: WeakMap<K, V>, value: K, make: (value: K) => V): V {
  if (!frozenThrough.has(value)) return make(value);
  if (memo.has(value)) return memo.get(value) as V;
  const made = make(value);
  memo.set(value, made);
  return made;
}
