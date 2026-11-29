/** The composer offers downloadable documents from Assets as well as images, and shows one attached (#1924). */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const store = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock('../../src/renderer/src/store', async (original) => ({
  ...(await original<object>()),
  useStore: Object.assign((select: (s: unknown) => unknown) => select(store.state), { getState: () => store.state, subscribe: () => () => {} }),
  getState: () => store.state
}));
// Static markup cannot render portals: Chat's announcer is one, and so is the dialog's frame.
vi.mock('react-dom', async (original) => ({ ...(await original<object>()), createPortal: () => null }));
vi.mock('../../src/renderer/src/components/ui', async (original) => ({
  ...(await original<object>()),
  Modal: ({ children }: { children: ReactNode }) => children
}));

vi.stubGlobal('document', { body: {}, addEventListener: () => {}, removeEventListener: () => {} });
vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });

// @ts-expect-error TS6142: the Node type-check project sets no --jsx; Vitest compiles the component itself.
const { Chat } = await import('../../src/renderer/src/panels/Chat');

const settings = { ai: { provider: 'openai', models: { openai: 'gpt-6.2-sol', anthropic: '', local: 'm' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false };
const guide = { id: 'a_guide2026', name: 'Exhibitor guide', file: 'static/assets/exhibitor-guide-1a2b.pdf', mime: 'application/pdf', bytes: 1000, hash: 'g', kind: 'document' as const, originalName: 'Guide 2026.pdf', createdAt: '2026-01-01T00:00:00Z' };

function render(assets: Record<string, unknown>, attached: string[] = []) {
  const state = createStarterState('business', 'Site', false);
  state.assets.assets = assets as typeof state.assets.assets;
  const snapshot = { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } };
  const conversation = { id: 'c_home', title: '', messages: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  store.state = { snapshot, pageId: state.site.homePageId, selection: null, settings, providers: [{ id: 'openai', label: 'OpenAI', configured: true, source: 'stored', storage: 'local-file', models: [{ id: 'gpt-6.2-sol', label: 'GPT' }] }], conversation, chatDrafts: {}, chatImages: attached.length ? { c_home: attached } : {}, chatSiteGrants: {}, chatWidened: {}, chatMode: 'edit', runStatus: 'idle', activeRunId: null, viewport: 1280, chatContextEnabled: { page: true, selection: true, scope: null } };
  return renderToStaticMarkup(createElement(Chat));
}

describe('documents in the composer (#1924)', () => {
  it('offers the picker when Assets holds only documents, and none when it holds nothing to attach', () => {
    expect(render({ [guide.id]: guide })).toContain('aria-label="Add images or documents from Assets"');
    expect(render({})).not.toContain('Add images or documents from Assets');
  });

  it('shows an attached document by name and format, with no picture, and lets it be removed', () => {
    const html = render({ [guide.id]: guide }, [guide.id]);
    expect(html).toMatch(/class="image-chip document-chip removable" data-asset-id="a_guide2026"/);
    expect(html).toContain('Exhibitor guide');
    expect(html).toMatch(/class="image-chip-id">PDF</);
    expect(html).toContain('aria-label="Remove Exhibitor guide from the message"');
    expect(html).not.toContain('Not in Assets');
  });
});
