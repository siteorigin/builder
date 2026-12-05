/** New projects default to ~/SiteOrigin, not Documents (#3432); the remembered folder still wins. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '', home: '', documents: '' }));
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => (name === 'home' ? env.home : name === 'documents' ? env.documents : env.userData),
    getVersion: () => '0.0.0',
    getAppPath: () => process.cwd()
  },
  BrowserWindow: class {},
  shell: {},
  dialog: {}
}));

const dirs: string[] = [];
const scratch = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = scratch('so-dpf-userdata-');
  env.home = scratch('so-dpf-home-');
  env.documents = scratch('so-dpf-docs-');
  vi.resetModules();
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('default projects folder', () => {
  it('is SiteOrigin in the home folder, never Documents, and is not created by asking', async () => {
    const c = await import('../../src/main/controller');
    expect(c.defaultProjectsFolder()).toBe(join(env.home, 'SiteOrigin'));
    expect(await c.suggestedProjectsFolder()).toBe(join(env.home, 'SiteOrigin'));
    expect(c.defaultProjectsFolder().startsWith(env.documents)).toBe(false);
  });

  it('is overridden by the folder the last project was created in', async () => {
    const parent = join(env.home, 'Websites');
    mkdirSync(parent);
    const s = await import('../../src/main/settings');
    await s.rememberProjectParent(parent);
    const c = await import('../../src/main/controller');
    expect(await c.suggestedProjectsFolder()).toBe(parent);
  });
});
