/** The composer offers downloadable documents from Assets as well as images, and shows one attached (#1924). */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const store = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock('../../src/renderer/src/store', async (original) => ({
  ...(await original<object>()),
  useStore: Object.assign((select: (s: unknown) => unknown) => select(store.state), {
    getState: () => store.state,
    subscribe: () => () => {}
  }),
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

const settings = {
  ai: {
    provider: 'openai',
    models: { openai: 'gpt-6.2-sol', anthropic: '', local: 'm' },
    local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} },
    sendOnEnter: true
  },
  developerMode: false
};
const guide = {
  id: 'a_guide2026',
  name: 'Exhibitor guide',
  file: 'static/assets/exhibitor-guide-1a2b.pdf',
  mime: 'application/pdf',
  bytes: 1000,
  hash: 'g',
  kind: 'document' as const,
  originalName: 'Guide 2026.pdf',
  createdAt: '2026-01-01T00:00:00Z'
};

function render(
  assets: Record<string, unknown>,
  attached: string[] = [],
  textFiles: Array<{ id: string; name: string; text: string }> = [],
  messages: unknown[] = []
) {
  const state = createStarterState('business', 'Site', false);
  state.assets.assets = assets as typeof state.assets.assets;
  const snapshot = { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } };
  const conversation = { id: 'c_home', title: '', messages, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  store.state = {
    snapshot,
    remote: { phase: 'idle', ended: null },
    siteHeld: [],
    conversationsOpening: [],
    pageId: state.site.homePageId,
    selection: null,
    settings,
    providers: [
      {
        id: 'openai',
        label: 'OpenAI',
        configured: true,
        source: 'stored',
        storage: 'local-file',
        models: [{ id: 'gpt-6.2-sol', label: 'GPT' }]
      }
    ],
    conversation,
    chatDrafts: {},
    chatDraftSettings: {},
    chatDraftScopes: {},
    chatScreenshots: {},
    chatCopiedComponent: {},
    chatModels: {},
    chatImages: attached.length ? { c_home: attached } : {},
    chatTextFiles: textFiles.length ? { c_home: textFiles } : {},
    chatSiteGrants: {},
    chatSetAside: {},
    chatQueue: {},
    chatWidened: {},
    chatMode: 'edit',
    runStatus: 'idle',
    activeRunId: null,
    viewport: 1280,
    chatContextEnabled: { page: true, selection: true, scope: null }
  };
  return renderToStaticMarkup(createElement(Chat));
}

describe('documents in the composer (#1924)', () => {
  it('offers the attach button whatever Assets holds, since text files come from this computer (#1925)', () => {
    expect(render({ [guide.id]: guide })).toContain('aria-label="Attach files"');
    expect(render({})).toContain('aria-label="Attach files"');
    expect(render({})).toContain('aria-description="Text files, a page or site folder, pictures or documents"');
    expect(render({})).not.toContain('title="Attach');
  });

  it('shows an attached document by name and format, with no picture, and lets it be removed', () => {
    const html = render({ [guide.id]: guide }, [guide.id]);
    expect(html).toMatch(/class="image-chip document-chip removable" data-asset-id="a_guide2026"/);
    expect(html).toContain('Exhibitor guide');
    expect(html).toMatch(/class="image-chip-id">PDF</);
    expect(html).toContain('aria-label="Remove Exhibitor guide from the message"');
    expect(html).not.toContain('Not in Assets');
  });

  it('shows an attached text file by name, kind and size, removable, and the sent request’s read-only (#1925)', () => {
    const terms = { id: 'tf_terms01', name: 'terms.md', text: '# Terms of Service\n\nBe nice.' };
    const html = render({}, [], [terms]);
    expect(html).toContain('aria-label="Text files in your next message"');
    expect(html).toMatch(/class="image-chip document-chip text-file-chip removable" data-file-id="tf_terms01"/);
    expect(html).toMatch(/class="image-chip-id">Markdown, 28 bytes</);
    expect(html).toContain('aria-label="Remove terms.md from the message"');
    const sent = render(
      {},
      [],
      [],
      [
        {
          id: 'm1',
          role: 'user',
          text: 'Add these terms',
          time: '2026-01-01T00:00:00Z',
          context: { pageId: 'p', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, textFiles: [terms] }
        }
      ]
    );
    expect(sent).toContain('aria-label="Attached text files"');
    expect(sent).toMatch(/class="image-chip document-chip text-file-chip" data-file-id="tf_terms01"/);
  });
});
