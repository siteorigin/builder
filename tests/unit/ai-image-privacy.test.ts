/** Settings and Chat say the same thing about what the assistant is given of an image (#1144). */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const WORDING =
  'Image files are not uploaded with a message. Canvas screenshots you capture are sent with the message, as pictures the model sees. Library images are referred to by ID, with text such as name, alt text and private note. Write with AI for alt text gives a small copy of that one picture, and for a placed image its page title and nearby words, to the model that describes it, which may be at a provider over the internet, on a server you set up, or on this computer. Library images the assistant describes are sent as a small copy, without location or camera details, with the page’s title and language, only where the chat itself goes: to GPT-6 Luna for a chat on OpenAI, to Claude Haiku 5.5 for a chat on Anthropic, or to a local chat’s own model, wherever its server runs. That model writes their alt text. A chat on the free SiteOrigin AI model sends none.';
/** What is sent of a text file attached as source copy (#1925): its text, with the message. */
const TEXT_FILES = 'Text files you attach are sent with their names and contents.';

const store = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock('../../src/renderer/src/store', async (original) => ({
  ...(await original<object>()),
  useStore: Object.assign((select: (s: unknown) => unknown) => select(store.state), {
    getState: () => store.state,
    subscribe: () => () => {}
  })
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
// @ts-expect-error TS6142: the Node type-check project sets no --jsx; Vitest compiles the component itself.
const { SettingsModal } = await import('../../src/renderer/src/panels/SettingsModal');

const settings = (provider: string, baseURL: string, allowRemote: boolean) => ({
  ai: {
    provider,
    models: { openai: 'gpt-6.2-sol', anthropic: '', local: 'm' },
    local: { baseURL, allowRemote, toolMode: 'native', contextWindow: null, modelsByServer: {} },
    sendOnEnter: true
  },
  developerMode: false
});

describe('AI image privacy notice', () => {
  it.each([
    ['a cloud provider', 'openai', 'http://127.0.0.1:9/v1', false],
    ['a model on this computer', 'local', 'http://127.0.0.1:9/v1', false],
    ['a model on another computer', 'local', 'https://models.example.com/v1', true]
  ])('says what is sent of an image in Settings, for %s', (_, provider, baseURL, allowRemote) => {
    // The note is part of a provider's setup, which opens in place when Settings is asked for that provider (#3393).
    const status = {
      id: provider,
      label: provider === 'local' ? 'Local model' : 'OpenAI',
      configured: false,
      source: null,
      storage: 'local-file',
      models: []
    };
    store.state = {
      ...store.state,
      settings: settings(provider, baseURL, allowRemote),
      providers: [status],
      modal: { kind: 'settings', tab: 'ai', provider }
    };
    const html = renderToStaticMarkup(createElement(SettingsModal));
    expect(html).toContain('id="settings-provider-note"');
    expect(html).toContain(WORDING);
    expect(html).toContain(`${TEXT_FILES} ${WORDING}`);
  });

  it('says the same in Chat', () => {
    const state = createStarterState('business', 'Site', false);
    const snapshot = { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } };
    store.state = {
      snapshot,
      remote: { phase: 'idle', ended: null },
      siteHeld: [],
      conversationsOpening: [],
      pageId: state.site.homePageId,
      selection: null,
      settings: settings('openai', 'http://127.0.0.1:9/v1', false),
      providers: [],
      conversation: null,
      chatDrafts: {},
      chatImages: {},
      chatMode: 'edit',
      runStatus: 'idle',
      activeRunId: null,
      viewport: 1280,
      chatContextEnabled: { page: true, selection: true, scope: null }
    };
    const html = renderToStaticMarkup(createElement(Chat));
    // Where the page goes is the line itself; what is sent of files and images is folded under it, in Settings' words,
    // one fact a line: each line's lead in bold, then what happens to it.
    expect(html).toContain('Page text and structure go to the provider you choose.');
    const listed = [...html.matchAll(/<li><strong>([^<]*)<\/strong> ([^<]*)<\/li>/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(listed.join(' ')).toBe(`${TEXT_FILES} ${WORDING}`);
  });
});
