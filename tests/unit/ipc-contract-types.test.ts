/**
 * What the IPC contract makes the type check refuse (#4566). `npm run typecheck` checks this file (tests/tsconfig.json):
 * each `@ts-expect-error` below must still be an error, or the check fails, so a contract that stopped refusing one of
 * these mistakes fails it too. The calls themselves never run.
 */
import { describe, expect, it } from 'vitest';
import {
  ALIGNED,
  anything,
  bool,
  num,
  oneOf,
  opt,
  str,
  type IpcArgs,
  type IpcResult,
  type Misaligned,
  type Misfit
} from '@shared/ipc-contract';
import type { createHandle } from '../../src/main/ipc-handle';
import type { createBridge } from '../../src/preload/bridge';

declare const handle: ReturnType<typeof createHandle>;
declare const bridge: ReturnType<typeof createBridge>;

/** Never run: only type-checked. */
async function mistakes() {
  // A handler registered against the contract: its arguments as their checks prove them, its answer its method's.
  handle('projects:pinRecent', (dir: string, pinned: boolean) => dir.length > 0 && pinned);
  handle('app:info', () => ({ version: '1', platform: 'darwin', dev: false }));
  handle('ai:stop', async (runId) => ({ stopped: runId.length > 0 }));

  // @ts-expect-error A channel the contract doesn't have.
  handle('app:infos', () => ({ version: '1', platform: 'darwin', dev: false }));
  // @ts-expect-error A handler that takes an argument of another type than its check proves.
  handle('projects:pinRecent', (dir: number) => dir > 0);
  // @ts-expect-error A handler that takes more than its checks prove: an EditBatch, where the check proves a list of operations.
  handle('project:apply', (batch: { operations: Array<{ type: 'site.update'; name: string }> }) => batch as never);
  // @ts-expect-error A handler that answers with another type than its method's.
  handle('app:info', () => ({ version: 1, platform: 'darwin', dev: false }));
  // @ts-expect-error A handler that answers a promise of another type.
  handle('ai:stop', async () => 'stopped');

  const app = bridge.namespace('app');
  await app.packPreview('foundation', 'hero.webp');
  // Its answer is exactly its method's, so the `.version` mistake below is that one, not a missing method.
  type Info = { version: string; platform: string; dev: boolean };
  type Answer = Awaited<ReturnType<typeof app.info>>;
  const info: Info = await app.info();
  const exact: [Answer] extends [Info] ? ([Info] extends [Answer] ? true : false) : false = true;
  void bridge.namespace('projects').open;
  // @ts-expect-error A bridge method called with an argument of another type than its method's.
  await app.packPreview('foundation', 42);
  // @ts-expect-error A bridge method called with more arguments than its method takes.
  await app.packPreview('foundation', 'hero.webp', 'release', 'more');
  // @ts-expect-error A bridge method's answer read as another type than its method's.
  const version: number = (await app.info()).version;
  // @ts-expect-error A method the contract has no channel for is not on the bridge.
  void app.releaseMemory;
  // @ts-expect-error A package change that both adds and removes.
  await bridge.namespace('project').reviewPackageChange({ add: 'marked', remove: 'dompurify' }, 'w1', 'p1');
  // @ts-expect-error A channel's name is not a bridge method.
  void bridge.namespace('projects')['projects:open'];
  return [version, info, exact];
}

const optional = opt(str);
const words = oneOf('undo', 'redo');
/** Entries the contract could be given by mistake: each one Misfit, so Misaligned names its channel. */
const misfits = {
  // As the contract has it.
  fits: false,
  // A check that lets a required argument be left out, or lets anything through where the method takes a string.
  optionalForRequired: true,
  anythingForString: true,
  // A check of another kind, or of any string where the method takes one of some words.
  otherKind: true,
  anyWordForWords: true,
  // More or fewer checks than the method has arguments.
  extraArgument: true,
  extraOptionalArgument: true,
  missingArgument: true,
  // A method that doesn't answer with a promise, as a request does.
  notARequest: true
} satisfies {
  fits: Misfit<'projects.removeRecent', [typeof str]>;
  optionalForRequired: Misfit<'projects.removeRecent', [typeof optional]>;
  anythingForString: Misfit<'projects.removeRecent', [typeof anything]>;
  otherKind: Misfit<'projects.pinRecent', [typeof str, typeof num]>;
  anyWordForWords: Misfit<'project.stepHistory', [typeof str, typeof str, typeof anything, typeof str]>;
  extraArgument: Misfit<'projects.removeRecent', [typeof str, typeof str]>;
  extraOptionalArgument: Misfit<'projects.removeRecent', [typeof str, typeof optional]>;
  missingArgument: Misfit<'projects.pinRecent', [typeof str]>;
  notARequest: Misfit<'on', [typeof str, typeof anything]>;
};
const fitting: Misfit<'project.stepHistory', [typeof str, typeof words, typeof anything, typeof str]> = false;
const pinned: Misfit<'projects.pinRecent', [typeof str, typeof bool]> = false;

describe('the IPC contract’s types', () => {
  it('fit every channel’s checks to its method (Misaligned is never)', () => {
    const none: [Misaligned] extends [never] ? true : false = true;
    const args: IpcArgs<'packs:preview'> = ['foundation', 'hero.webp'];
    const answer: IpcResult<'app:heldCopy'> = null;
    expect([none, ALIGNED, args.length, answer, typeof mistakes]).toEqual([true, true, 2, null, 'function']);
    expect([fitting, pinned, Object.values(misfits).filter(Boolean).length]).toEqual([false, false, 8]);
  });
});
