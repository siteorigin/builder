/**
 * Publishing to a Git repository over HTTPS (#2289) reaches the main process on channels of its own: each method the
 * preload offers invokes the channel the IPC contract names for it, which the main process hands to the controller
 * method of the same name. Connecting, disconnecting and publishing change the project, so a project open read-only
 * refuses them before the controller is asked; checking only reads, and is asked whatever the project.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IPC } from '@shared/ipc-contract';
import { canCall } from '@shared/live/capabilities';
import { GUEST_ROLES } from '@shared/live/limits';

const main = readFileSync('src/main/index.ts', 'utf8');
const METHODS = [
  'gitRemoteStatus',
  'gitRemoteConnect',
  'gitRemoteDisconnect',
  'gitRemoteCheck',
  'gitRemotePublish',
  'gitRemotePull',
  'gitRemoteCancel',
  'gitPublicationAuthor',
  'gitSetPublicationAuthor'
];
const body = (method: string) => {
  const at = main.indexOf(`handle('project:${method}'`);
  return main.slice(at, main.indexOf('handle(', at + 1));
};

describe('the Git repository IPC', () => {
  it.each(METHODS)('project.%s invokes its own channel, which the main process hands to the controller', (method) => {
    expect(IPC[`project:${method}` as keyof typeof IPC]?.api).toBe(`project.${method}`);
    const at = main.indexOf(`handle('project:${method}'`);
    expect(at).toBeGreaterThan(-1);
    expect(main.indexOf(`handle('project:${method}'`, at + 1)).toBe(-1);
    expect(body(method)).toContain(`controller.${method}(`);
  });

  it('refuses connecting, disconnecting and publishing in a project open read-only, before the controller is asked', () => {
    for (const method of ['gitRemoteConnect', 'gitRemoteDisconnect', 'gitRemotePublish', 'gitRemotePull'])
      expect(body(method).replace(/\s+/g, ' '), method).toMatch(
        new RegExp(`=> unlessReadOnly\\(READ_ONLY, \\(\\) => controller\\.${method}\\(`)
      );
    for (const method of ['gitRemoteStatus', 'gitRemoteCheck', 'gitRemoteCancel']) {
      expect(body(method), method).not.toContain('readOnlyReason()');
      expect(body(method), method).not.toContain('unlessReadOnly(');
    }
  });

  it('is never offered to a live session’s guests, whose project is not theirs to publish', () => {
    for (const role of GUEST_ROLES)
      for (const method of METHODS) expect(canCall(role, `project.${method}`), `${role} ${method}`).toBe(false);
  });
});
