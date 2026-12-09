/**
 * The main process's end of the editor's requests: `handle()` registers a channel's handler against the IPC contract
 * (src/shared/ipc-contract.ts, #4566). A handler that takes more than the channel's checks prove, or answers with
 * another type than its method's, fails the type check; and a request whose arguments aren't what its method takes is
 * refused before its handler runs, before it even waits for the theme packs.
 *
 * No electron import beyond types: the main process passes ipcMain and its checks, so the boundary is tested on its own.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { checkIpcArgs, type IpcChannel, type IpcHandler } from '@shared/ipc-contract';

export interface IpcBoundary {
  ipcMain: Pick<IpcMain, 'handle'>;
  /** Throws unless the request came from the editor's own page, in its main frame. */
  authorize(event: IpcMainInvokeEvent): void;
  /** `run` once the theme packs are verified (PacksGate.after): `authorize` passes again first when it waited. */
  after<T>(authorize: () => void, run: () => T): T | Promise<T>;
  trace(area: string, message: string): void;
  traced(error: unknown): string;
  /** The requests made so often that tracing each would crowd out the steps around them. */
  quiet: ReadonlySet<string>;
  /**
   * What a request is answered within, taken as it is admitted, before it waits for anything: the conversation the
   * editor has open then, for the saves it makes (src/main/project/asked-branch.ts, #5168).
   */
  admit?: () => <T>(run: () => T) => T;
}

export interface HandleOptions {
  /** Answer at once, also while the theme packs are being verified and when that failed: for requests that never reach a pack. */
  anytime?: boolean;
}

/**
 * `handle(channel, fn)`: answer the editor's requests on `channel`. A request is authorized, then its arguments are
 * checked; one made while the theme packs are still being verified waits for them and is authorized again, unless the
 * channel is `anytime`.
 */
export function createHandle({ ipcMain, authorize, after, trace, traced, quiet, admit }: IpcBoundary) {
  let asked = 0;
  // The channel is taken from its name alone (NoInfer), so the handler is typed by it: its answers keep their literals.
  return function handle<C extends IpcChannel>(channel: C, fn: NoInfer<IpcHandler<C>>, { anytime = false }: HandleOptions = {}): void {
    ipcMain.handle(channel, (event, ...sent: unknown[]) => {
      const again = () => authorize(event);
      again();
      // Each request and its answer are traced (trace.ts), so one that never answers shows as asked and nothing more.
      const id = ++asked;
      const at = Date.now();
      const silent = quiet.has(channel);
      if (!silent) trace('ipc', `#${id} ${channel} asked`);
      let answer: unknown;
      try {
        // Checked before anything of it runs, and before it waits for the packs: a refusal answers at once.
        const args = checkIpcArgs(channel, sent);
        const within = admit?.();
        const run = within ? () => within(() => fn(...args)) : () => fn(...args);
        answer = anytime ? run() : after(again, run);
      } catch (e) {
        if (!silent) trace('ipc', `#${id} ${channel} threw after ${Date.now() - at}ms: ${traced(e)}`);
        throw e;
      }
      if (!silent)
        void Promise.resolve(answer).then(
          () => trace('ipc', `#${id} ${channel} answered in ${Date.now() - at}ms`),
          (e: unknown) => trace('ipc', `#${id} ${channel} failed after ${Date.now() - at}ms: ${traced(e)}`)
        );
      return answer;
    });
  };
}
