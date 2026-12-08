/**
 * Connections and targets being changed, by a dialog open now or one closed since: no publish starts meanwhile, and a
 * dialog that reads them reads again once each has settled. On its own, as App settings changes connections too and loads
 * without the editor.
 */
export const targetChanges = new Set<Promise<void>>();

/** Hold a change among them until the function returned is called. */
export function holdTargetChange(): () => void {
  let done!: () => void;
  const change = new Promise<void>((resolve) => (done = resolve));
  targetChanges.add(change);
  return () => {
    targetChanges.delete(change);
    done();
  };
}
