import { useEffect, useRef, useState, type ComponentType, type ReactNode, useContext } from 'react';
import { DialogHandoff, dialogOpener, openDialogs, watchDialogs } from '../components/ui';

/** What a skeleton is told: whether the load failed, and how to try it again. */
export type DeferredLoad = { failed: false } | { failed: true; retry: () => void };

export type Deferred<P> = ((props: P) => ReactNode) & {
  /** Load the code now, if it has not been: what a first show would do. A load that failed is tried again. */
  load(): Promise<ComponentType<P>>;
};

/**
 * A component whose code is a chunk of its own, loaded the first time it shows rather than with the editor's code, so a
 * project opens without evaluating it (the code editor, the publish dialog). Until it has loaded, `skeleton` stands in
 * its place; once it has, it renders at once, every time. A load that fails (a damaged install) leaves the skeleton
 * saying so with a way to try again, never a broken editor. With `dialog`, the dialog takes its skeleton's place as it
 * stands, without an entrance of its own, and returns focus to what opened the skeleton (`DialogHandoff`); it waits
 * for any dialog opened over the skeleton (a confirmation) to close first, so it never shows above one. `skeleton`
 * returns an element and calls no hook itself (it is called in this component's render, and only until the code loads):
 * a skeleton that reads the store is a component of its own.
 */
export function deferred<P extends object>(
  load: () => Promise<ComponentType<P>>,
  skeleton: (props: P, load: DeferredLoad) => ReactNode,
  opts: { dialog?: boolean } = {}
): Deferred<P> {
  let loaded: ComponentType<P> | null = null;
  let loading: Promise<ComponentType<P>> | null = null;
  const get = () => {
    if (!loading) {
      const attempt = load().then((c) => (loaded = c));
      attempt.catch(() => {
        if (loading === attempt) loading = null;
      });
      loading = attempt;
    }
    return loading;
  };
  function Deferred(props: P) {
    const [shown, setShown] = useState<ComponentType<P> | null>(() => loaded);
    // What opened a dialog that begins as its skeleton, taken before the skeleton moves the focus: the dialog takes the
    // skeleton's place without an entrance, and gives the focus back there.
    const handed = useContext(DialogHandoff);
    const [opener] = useState(() => (opts.dialog && !loaded ? (handed ?? dialogOpener()) : null));
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    // The skeleton's own dialog: the newest open as this mounts, its Modal's effect having run before this one's.
    const skeletonDialog = useRef<HTMLElement | null>(null);
    useEffect(() => {
      if (opener) skeletonDialog.current = openDialogs[openDialogs.length - 1] ?? null;
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
      if (shown) return;
      let live = true;
      let unwatch = () => {};
      get().then(
        (c) => {
          if (!live) return;
          // Only while the skeleton is the top dialog (or gone): a dialog opened over it keeps its place on top.
          const onTop = () => {
            const own = skeletonDialog.current;
            return !own || !openDialogs.includes(own) || openDialogs[openDialogs.length - 1] === own;
          };
          if (onTop()) return setShown(() => c);
          unwatch = watchDialogs(() => {
            if (!live || !onTop()) return;
            unwatch();
            setShown(() => c);
          });
        },
        () => live && setFailed(true)
      );
      return () => {
        live = false;
        unwatch();
      };
    }, [shown, attempt]);
    if (shown) {
      const Shown = shown;
      return opener ? (
        <DialogHandoff.Provider value={opener}>
          <Shown {...props} />
        </DialogHandoff.Provider>
      ) : (
        <Shown {...props} />
      );
    }
    return skeleton(props, failed ? { failed: true, retry: () => (setFailed(false), setAttempt((n) => n + 1)) } : { failed: false });
  }
  return Object.assign(Deferred, { load: get });
}
