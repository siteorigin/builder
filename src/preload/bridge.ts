/**
 * The bridge's methods, built from the IPC contract (src/shared/ipc-contract.ts, #4566): each method calls the channel
 * the contract names for it, so none can call another's. No electron import: the preload passes `ipcRenderer.invoke`,
 * so the bridge is tested on its own.
 */
import type { BuilderApi, BuilderTestApi } from '@shared/api';
import { IPC } from '@shared/ipc-contract';

/** Send a request on a channel, as `ipcRenderer.invoke` does. */
export type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>;

type Api = BuilderApi & { test: BuilderTestApi };
type Path = (typeof IPC)[keyof typeof IPC]['api'];
/** The methods of BuilderApi's namespace `N` that the contract has a channel for. */
type InNamespace<N extends string> = Path extends infer P ? (P extends `${N}.${infer M}` ? M : never) : never;
/** The methods of a namespace that are bridged to a channel. */
export type Bridged<N extends keyof Api & string> = Pick<Api[N], InNamespace<N> & keyof Api[N]>;
/** The methods at the top of BuilderApi that are bridged to a channel. */
export type BridgedTop = Pick<BuilderApi, Exclude<Path, `${string}.${string}`> & keyof BuilderApi>;

type Methods = Record<string, (...args: unknown[]) => Promise<unknown>>;

/**
 * The contract's methods, by namespace. Each sends what it is given, as it was given: the main process refuses
 * arguments its method doesn't take (ipc-contract.ts), so a call the type check can't see is refused, not cut short.
 */
export function createBridge(invoke: Invoke) {
  const namespaces = new Map<string, Methods>();
  for (const [channel, { api }] of Object.entries(IPC)) {
    const dot = api.indexOf('.');
    const namespace = dot < 0 ? '' : api.slice(0, dot);
    const methods = namespaces.get(namespace) ?? {};
    methods[dot < 0 ? api : api.slice(dot + 1)] = (...sent: unknown[]) => invoke(channel, ...sent);
    namespaces.set(namespace, methods);
  }
  return {
    // The one place the bridge's types are claimed: each method calls the channel the contract gives its path, and the
    // main process's handler for that channel answers with the method's type (src/main/ipc-handle.ts).
    namespace: <N extends keyof Api & string>(namespace: N) => ({ ...namespaces.get(namespace) }) as Bridged<N>,
    top: () => ({ ...namespaces.get('') }) as BridgedTop
  };
}
