/**
 * Where a static website's build stopped at an endpoint leads (#2141): Deployment and API endpoints in Site styles,
 * which show only with Developer mode (Deployment also for a Node.js server). With it off, the way there turns it on
 * first; a setting that cannot be saved is said and nothing moves; a guest in someone else's project is told the
 * sections are the host's, and its Developer mode is never changed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorDestination, ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';

const saved: unknown[] = [];
let refuse = false;
vi.stubGlobal('window', {
  builder: {
    app: { setSettings: async (patch: { developerMode?: boolean }) => (refuse ? Promise.reject(new Error('the disk is full')) : (saved.push(patch), { developerMode: !!patch.developerMode, ai: { models: {}, local: {} } })), getSettings: async () => null },
    project: { saveLocalState: async () => undefined }
  },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

interface EditorState {
  snapshot: ProjectSnapshot | null;
  settings: { developerMode: boolean } | null;
  rightTab: string;
  modal: unknown;
  remote: { phase: string };
  toasts: Array<{ text: string }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as { getState: () => EditorState; setState: (p: Record<string, unknown>) => void };
const dest = (await load('../../src/renderer/src/lib/open-destination')) as { openEditorDestination: (d: EditorDestination) => void; siteSectionShown: (section: 'site-deployment' | 'site-endpoints', s?: unknown) => boolean };
const { destinationLabel } = (await load('../../src/renderer/src/lib/destinations')) as { destinationLabel: (d: EditorDestination) => string };
const { guestReaches } = (await load('../../src/renderer/src/lib/remote-session')) as { guestReaches: (d: EditorDestination, role: string, state: unknown) => boolean };

const DEPLOYMENT: EditorDestination = { kind: 'siteSection', section: 'site-deployment' };
const ENDPOINTS: EditorDestination = { kind: 'siteSection', section: 'site-endpoints' };
const settle = () => new Promise((r) => setTimeout(r, 5));
const starter = () => createStarterState('blank', 'Test Studio', false);

describe('the way to Deployment and API endpoints (#2141)', () => {
  beforeEach(() => {
    saved.length = 0;
    refuse = false;
    const local = store.getState().remote;
    store.setState({ snapshot: { state: starter(), revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot, settings: { ...(store.getState().settings ?? {}), developerMode: false }, rightTab: 'inspect', modal: { kind: 'export' }, toasts: [], remote: { ...local, phase: 'idle' } });
  });

  it('is said as the section it opens, and shown only where Site styles shows it', () => {
    expect(destinationLabel(DEPLOYMENT)).toBe('Go to Deployment');
    expect(destinationLabel(ENDPOINTS)).toBe('Go to API endpoints');
    expect(dest.siteSectionShown('site-deployment')).toBe(false);
    expect(dest.siteSectionShown('site-endpoints')).toBe(false);
    // A Node.js server's Deployment shows without Developer mode; its endpoints still need it.
    store.setState({ snapshot: { state: applyOperations(starter(), [{ type: 'site.update', deployTarget: 'node' }]).state, revision: 2, workspaceKey: 'opening#1' } });
    expect(dest.siteSectionShown('site-deployment')).toBe(true);
    expect(dest.siteSectionShown('site-endpoints')).toBe(false);
    store.setState({ settings: { ...store.getState().settings!, developerMode: true } });
    expect(dest.siteSectionShown('site-endpoints')).toBe(true);
  });

  it('turns Developer mode on first when the section needs it, then opens Site styles', async () => {
    dest.openEditorDestination(ENDPOINTS);
    await settle();
    expect(saved).toEqual([{ developerMode: true }]);
    expect(store.getState().modal).toBeNull();
    expect(store.getState().rightTab).toBe('styles');
    // Shown already: nothing is changed on the way.
    store.setState({ modal: { kind: 'export' }, rightTab: 'inspect' });
    dest.openEditorDestination(DEPLOYMENT);
    await settle();
    expect(saved).toHaveLength(1);
    expect(store.getState().rightTab).toBe('styles');
  });

  it('says a setting that could not be saved, and moves nothing', async () => {
    refuse = true;
    dest.openEditorDestination(DEPLOYMENT);
    await settle();
    expect(store.getState().toasts.at(-1)?.text).toContain('Developer mode could not be turned on');
    expect(store.getState().modal).toEqual({ kind: 'export' });
    expect(store.getState().rightTab).toBe('inspect');
  });

  it('changes nothing in Content mode, where Site styles is held', async () => {
    const held = starter();
    store.setState({ snapshot: { state: { ...held, manifest: { ...held.manifest, editingMode: 'content' } }, revision: 2, workspaceKey: 'opening#1' } });
    dest.openEditorDestination(DEPLOYMENT);
    await settle();
    expect(saved).toEqual([]);
    expect(store.getState().toasts.at(-1)?.text).toContain('Site styles are the site’s design.');
    expect(store.getState().modal).toEqual({ kind: 'export' });
    expect(store.getState().rightTab).toBe('inspect');
  });

  it('leaves a dialog opened while the setting saved, as it is', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    const setSettings = (globalThis as unknown as { window: { builder: { app: { setSettings: (p: object) => Promise<unknown> } } } }).window.builder.app;
    const real = setSettings.setSettings;
    setSettings.setSettings = async (p) => (await held, real(p));
    try {
      dest.openEditorDestination(ENDPOINTS);
      // Closed and opened again before Developer mode was saved.
      const again = { kind: 'export' };
      store.setState({ modal: again });
      release();
      await settle();
      expect(saved).toEqual([{ developerMode: true }]);
      expect(store.getState().modal).toBe(again);
      expect(store.getState().rightTab).toBe('inspect');
    } finally {
      setSettings.setSettings = real;
    }
  });

  it('is the host’s: a guest is told so, and its Developer mode stays as it is', async () => {
    expect(guestReaches(DEPLOYMENT, 'collaborator', starter())).toBe(false);
    expect(guestReaches(ENDPOINTS, 'collaborator', starter())).toBe(false);
    store.setState({ remote: { ...store.getState().remote, phase: 'admitted' } });
    dest.openEditorDestination(DEPLOYMENT);
    await settle();
    expect(saved).toEqual([]);
    expect(store.getState().toasts.at(-1)?.text).toBe('Deployment is set on the project’s own computer.');
    expect(store.getState().rightTab).toBe('inspect');
  });
});
