/**
 * The editor's requests to the main process, held to one contract (src/shared/ipc-contract.ts, #4566): every channel
 * the main process answers is in it once, the preload's bridge calls each method's own channel, and a request whose
 * arguments aren't what its method takes is refused at the boundary with a structured error, before its handler runs
 * or it waits for the theme packs, without the main process throwing anywhere else.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { checkIpcArgs, IPC, IpcPayloadError, isIpcChannel, type IpcChannel } from '@shared/ipc-contract';
import { createBridge } from '../../src/preload/bridge';
import { createHandle, whenPrepared } from '../../src/main/ipc-handle';
import { createPacksGate } from '../../src/main/packs/gate';
import { registeredHandlers } from './helpers/main-source';

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

/** The main process's end with a fake ipcMain: the listeners it registers, what it traced, and its gate. */
function boundary({ authorized = true, verified = true } = {}) {
  const listeners = new Map<string, Listener>();
  const traced: string[] = [];
  const waited: string[] = [];
  let release: () => void = () => undefined;
  const handle = createHandle({
    ipcMain: { handle: (channel: string, listener: Listener) => void listeners.set(channel, listener) } as never,
    authorize: () => {
      if (!authorized) throw new Error('Unauthorized sender');
    },
    after: (authorize, run) => {
      waited.push('after');
      if (verified) return run();
      // As PacksGate.after: once the packs are verified, the sender is authorized again before the request runs.
      return new Promise((resolve, reject) => {
        release = () => {
          try {
            authorize();
            resolve(run());
          } catch (e) {
            reject(e);
          }
        };
      });
    },
    trace: (area, message) => void traced.push(`${area}: ${message}`),
    traced: (e) => String(e),
    quiet: new Set(['live:presence'])
  });
  const event = {} as IpcMainInvokeEvent;
  /** Send a request as Electron does: its arguments copied by the structured clone algorithm, its throw a rejection. */
  const invoke = async (channel: string, ...args: unknown[]) => {
    const listener = listeners.get(channel);
    if (!listener) throw new Error(`No handler registered for '${channel}'`);
    return listener(event, ...structuredClone(args));
  };
  return {
    handle,
    listeners,
    traced,
    waited,
    invoke,
    release: () => release(),
    revoke: () => {
      authorized = false;
    }
  };
}

/** The channel of every `handle('channel', …)` call the main process makes as it starts, in order. */
const registered = (): string[] =>
  registeredHandlers().map(({ call, source }) => {
    const [channel] = call.arguments;
    return channel && ts.isStringLiteral(channel) ? channel.text : `<not a literal: ${channel?.getText(source)}>`;
  });

describe('the IPC contract', () => {
  it('binds downloads, pauses and removals to an exact size and precision', () => {
    for (const precision of ['q4', 'q5', 'q6', 'q8']) {
      for (const action of ['download', 'pause', 'remove', 'unload', 'reload']) {
        const args = ['local-4b', action, precision];
        expect(checkIpcArgs('app:changeEditorModel', args)).toEqual(args);
      }
    }
    for (const args of [
      ['local-2b', 'remove'],
      ['local-2b', 'remove', null],
      ['local-2b', 'remove', 'q7'],
      ['local-3b', 'download', 'q6']
    ]) {
      expect(() => checkIpcArgs('app:changeEditorModel', args)).toThrow(IpcPayloadError);
    }
  });

  it('names every channel the main process registers, each registered once, and no other', () => {
    const channels = registered();
    expect(channels.length).toBeGreaterThan(250);
    expect(channels.filter((c, i) => channels.indexOf(c) !== i)).toEqual([]);
    expect([...channels].sort()).toEqual(Object.keys(IPC).sort());
  });

  it('is the only way the main process answers a request: nothing calls ipcMain.handle on its own', () => {
    const files = readdirSync('src/main', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    const direct = files.filter((f) => f !== 'ipc-handle.ts' && /ipcMain\.handle(Once)?\(/.test(readFileSync(join('src/main', f), 'utf8')));
    expect(direct).toEqual([]);
  });

  it('gives each bridge method one channel, named for it', () => {
    const paths = Object.values(IPC).map((c) => c.api);
    expect(paths.filter((p, i) => paths.indexOf(p) !== i)).toEqual([]);
    // A channel is `namespace:method` for the method `namespace.method`, but for these, named before the contract. So two
    // methods of one type whose channels were swapped (Undo's and Redo's) fail here, not in the editor.
    const named: Record<string, string> = {
      'packs:preview': 'app.packPreview',
      'packs:installFile': 'app.installTheme',
      'packs:remove': 'app.removeTheme',
      'packs:reloadDev': 'app.reloadDevThemes',
      'ai:test': 'ai.testProvider',
      'preview:setReducedMotion': 'setPreviewReducedMotion',
      'menu:popup': 'popupMenu'
    };
    for (const [channel, { api }] of Object.entries(IPC)) expect(api, channel).toBe(named[channel] ?? channel.replace(':', '.'));
  });

  it('checks the explicit Thinking flag on editor requests and variations', () => {
    const ctx = { pageId: 'home', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 800 };
    const device = { provider: 'local', model: 'siteorigin-qwen3.5-2b', onDevice: 'local-2b', deviceThinking: true };
    for (const mode of ['ask', 'edit']) {
      const args = ['request', { ...ctx, mode }, 'c', device];
      expect(checkIpcArgs('ai:send', args)).toEqual(args);
      for (const deviceThinking of ['true', false, null, 1])
        expect(() => checkIpcArgs('ai:send', ['request', { ...ctx, mode }, 'c', { ...device, deviceThinking }])).toThrow(IpcPayloadError);
    }
    const variants = ['request', ctx, 2, 'c', device];
    expect(checkIpcArgs('ai:tryVariations', variants)).toEqual(variants);
  });

  it('passes well-formed arguments through as they were sent', () => {
    expect(checkIpcArgs('ai:choosePageFolder', [])).toEqual([]);
    expect(checkIpcArgs('ai:choosePageFolder', ['/chosen/brief'])).toEqual(['/chosen/brief']);
    expect(() => checkIpcArgs('ai:choosePageFolder', [{ path: '/other' }])).toThrow(IpcPayloadError);
    const batch = { operations: [{ type: 'site.update', name: 'Harbour' }], label: 'Rename' };
    const opts = { opening: 'w1', steps: ['a'] };
    const checked = checkIpcArgs('project:apply', [batch, opts]);
    expect(checked[0]).toBe(batch);
    expect(checked[1]).toBe(opts);
    // Optional arguments may be left out, or sent as undefined, as a left-out argument is.
    expect(checkIpcArgs('packs:preview', ['foundation', 'hero.webp'])).toEqual(['foundation', 'hero.webp']);
    expect(checkIpcArgs('packs:preview', ['foundation', 'hero.webp', undefined, undefined])).toHaveLength(4);
    expect(checkIpcArgs('ai:setKey', ['anthropic', null])).toEqual(['anthropic', null]);
    expect(checkIpcArgs('ai:answer', ['r', 'q', { assetId: 'a1' }])).toEqual(['r', 'q', { assetId: 'a1' }]);
    expect(checkIpcArgs('project:stagePastedImages', [[{ type: 'image/png', bytes: new Uint8Array([1, 2]) }]])).toHaveLength(1);
    expect(checkIpcArgs('project:stagePastedImages', [[{ type: 'image/png', bytes: new Uint8Array([1, 2]) }], 'assets'])).toHaveLength(2);
    expect(checkIpcArgs('app:info', [])).toEqual([]);
    // The old front page in place of Home's sections (#5311), or below them, or a page of its own.
    for (const intoHome of ['replace', true, false])
      expect(checkIpcArgs('project:refreshPostImport', ['r1', 'w1', [], undefined, intoHome])[4]).toBe(intoHome);
    expect(() => checkIpcArgs('project:refreshPostImport', ['r1', 'w1', [], undefined, 'append'])).toThrow(IpcPayloadError);
    // Whether the starter's sample content goes with the import (#6130): a yes or a no, and nothing else.
    for (const removeStarterContent of [true, false])
      expect(checkIpcArgs('project:commitPostImport', ['r1', 'w1', false, 'skip', { removeStarterContent }])[4]).toEqual({
        removeStarterContent
      });
    expect(() => checkIpcArgs('project:commitPostImport', ['r1', 'w1', false, 'skip', { removeStarterContent: 'yes' }])).toThrow(
      IpcPayloadError
    );
    // The old site's redirects confirmed (#6157): a list of their rules' IDs, and nothing else.
    expect(checkIpcArgs('project:commitPostImport', ['r1', 'w1', false, 'skip', { redirections: ['4'] }])[4]).toEqual({
      redirections: ['4']
    });
    expect(() => checkIpcArgs('project:commitPostImport', ['r1', 'w1', false, 'skip', { redirections: [4] }])).toThrow(IpcPayloadError);
    // A menu for one language's own header or footer (#6312) names the language.
    const french = { menus: { header: '1', languages: [{ language: 'fr-FR', header: '2' }] } };
    expect(checkIpcArgs('project:commitPostImport', ['r1', 'w1', false, 'skip', french])[4]).toEqual(french);
    expect(() =>
      checkIpcArgs('project:commitPostImport', ['r1', 'w1', false, 'skip', { menus: { languages: [{ header: '2' }] } }])
    ).toThrow(IpcPayloadError);
    expect(checkIpcArgs('app:setSettings', [{ ai: { models: { local: undefined }, local: { contextWindow: null } } }])).toHaveLength(1);
    expect(checkIpcArgs('app:setSettings', [{ ai: { local: { contextWindow: 32_768 } } }])).toHaveLength(1);
    for (const editorThinking of [false, true]) expect(checkIpcArgs('app:setSettings', [{ ai: { editorThinking } }])).toHaveLength(1);
    for (const editorThinking of [0, 'false', null])
      expect(() => checkIpcArgs('app:setSettings', [{ ai: { editorThinking } }])).toThrow(IpcPayloadError);
    expect(
      checkIpcArgs('app:setSettings', [{ dictation: { vocabulary: [{ word: 'SiteOrigin', heardAs: [] }], snippets: [] } }])
    ).toHaveLength(1);
    expect(checkIpcArgs('project:reviewPackageChange', [{ add: 'marked' }, 'w1', 'p1'])).toHaveLength(3);
    expect(checkIpcArgs('project:reviewPackageChange', [{ remove: 'marked', add: undefined }, 'w1', 'p1'])).toHaveLength(3);
    expect(checkIpcArgs('project:reviewPackageChange', [{ update: ['zod@4.2.0', 'marked@16.0.0'] }, 'w1', 'p1'])).toHaveLength(3);
    expect(checkIpcArgs('project:setPackageAdvisoryConsent', ['w1', true])).toEqual(['w1', true]);
    // A catalogue picture's priority (#5144): left out, or the open design's or a gallery card's.
    for (const item of [{ kind: 'tools' }, { kind: 'font', id: 'test-sans' }, { kind: 'previews', digest: 'd'.repeat(64) }]) {
      expect(checkIpcArgs('app:download', [item])).toEqual([item]);
      expect(checkIpcArgs('app:cancelDownload', [item])).toEqual([item]);
      if (item.kind !== 'tools') expect(checkIpcArgs('app:removeDownload', [item])).toEqual([item]);
    }
    const search = ['cafe', ['Business'], 'all', 'foundation'];
    expect(checkIpcArgs('app:searchDesigns', search)).toEqual(search);
    expect(checkIpcArgs('app:catalogueImage', ['a'.repeat(64)])).toEqual(['a'.repeat(64)]);
    expect(checkIpcArgs('app:catalogueImage', ['a'.repeat(64), 'open'])).toEqual(['a'.repeat(64), 'open']);
    expect(checkIpcArgs('app:catalogueImage', ['a'.repeat(64), 'gallery'])).toEqual(['a'.repeat(64), 'gallery']);
    expect(checkIpcArgs('project:cancelPackageChange', ['w1'])).toEqual(['w1']);
    // A fork (#5166): through the latest reply, or one named, with or without a name.
    // The list with each fork's design at a glance, or without (#5171).
    expect(checkIpcArgs('ai:conversations', [])).toEqual([]);
    expect(checkIpcArgs('ai:conversations', [{ design: true }])).toEqual([{ design: true }]);
    expect(checkIpcArgs('ai:conversations', [{}])).toEqual([{}]);
    expect(checkIpcArgs('ai:forkConversation', ['c_1', 'w1'])).toEqual(['c_1', 'w1']);
    expect(checkIpcArgs('ai:forkConversation', ['c_1', 'w1', {}])).toEqual(['c_1', 'w1', {}]);
    const fork = { throughMessageId: 'm_2', title: 'Cooler' };
    expect(checkIpcArgs('ai:forkConversation', ['c_1', 'w1', fork])).toEqual(['c_1', 'w1', fork]);
    expect(checkIpcArgs('ai:forkConversation', ['c_1', 'w1', { title: 'Cooler' }])).toEqual(['c_1', 'w1', { title: 'Cooler' }]);
    // Only with the design of the reply it is taken through (#5173), and where that can be had.
    const strict = { throughMessageId: 'm_2', requireDesign: true };
    expect(checkIpcArgs('ai:forkConversation', ['c_1', 'w1', strict])).toEqual(['c_1', 'w1', strict]);
    expect(() => checkIpcArgs('ai:forkConversation', ['c_1', 'w1', { requireDesign: 'yes' }])).toThrow();
    expect(checkIpcArgs('ai:forkConversation', ['c_1', 'w1', { requireDesign: false }])).toEqual(['c_1', 'w1', { requireDesign: false }]);
    expect(checkIpcArgs('ai:forkPoints', ['c_1', 'w1'])).toEqual(['c_1', 'w1']);
    expect(() => checkIpcArgs('ai:forkPoints', ['c_1'])).toThrow();
    // What a delete (an ID) or Clear history (null) would lose of the designs, in the opening it is asked in (#5429).
    expect(checkIpcArgs('ai:designsLost', ['c_1', 'w1'])).toEqual(['c_1', 'w1']);
    expect(checkIpcArgs('ai:designsLost', [null, 'w1'])).toEqual([null, 'w1']);
    expect(() => checkIpcArgs('ai:designsLost', [null])).toThrow();
    expect(() => checkIpcArgs('ai:designsLost', [3, 'w1'])).toThrow();
    expect(() => checkIpcArgs('ai:designsLost', [null, 3])).toThrow();
    // A delete or a clear says what its question promised of the designs, for main to check again as it goes.
    expect(checkIpcArgs('ai:deleteConversation', ['c_1', 'w1', true])).toEqual(['c_1', 'w1', true]);
    expect(checkIpcArgs('ai:deleteConversation', ['c_1', 'w1', false])).toEqual(['c_1', 'w1', false]);
    expect(checkIpcArgs('ai:deleteConversation', ['c_1', 'w1'])).toEqual(['c_1', 'w1']);
    expect(() => checkIpcArgs('ai:deleteConversation', ['c_1', 'w1', 'yes'])).toThrow();
    expect(checkIpcArgs('ai:clearHistory', ['w1', ['c_1']])).toEqual(['w1', ['c_1']]);
    expect(() => checkIpcArgs('ai:clearHistory', ['w1', [3]])).toThrow();
    expect(checkIpcArgs('ai:forkConversation', ['c_1', 'w1', { throughMessageId: 'm_2' }])).toEqual([
      'c_1',
      'w1',
      { throughMessageId: 'm_2' }
    ]);
    const headers = [['Accept', 'application/json']];
    expect(checkIpcArgs('project:sendEndpointRequest', [{ method: 'GET', path: '/api/x', headers }, 'w1'])).toHaveLength(2);
    // A live preview of a conversation branch's design (#5172): a branch at its head or base, or a state ref, and a page
    // by ID, by address or its Home, with the handle of one to prepare again.
    for (const request of [
      { source: { conversationId: 'c_a', at: 'head' }, page: null },
      { source: { conversationId: 'c_a', at: 'base' }, page: { pageId: 'about' } },
      { source: { stateRef: 'a'.repeat(64) }, page: { route: '/about/' }, handle: `b_${'0'.repeat(24)}` }
    ])
      expect(checkIpcArgs('project:prepareBranchPagePreview', [request, 'w1'])).toEqual([request, 'w1']);
    expect(checkIpcArgs('project:releaseBranchPagePreview', [`b_${'0'.repeat(24)}`, 'w1'])).toHaveLength(2);
    // A page before and after the newer release of the site's theme (#6335): the update itself, and a page or none.
    const update = { type: 'theme.refresh', release: { from: { version: '1.0.0', digest: 'a' }, to: { version: '1.1.0', digest: 'b' } } };
    for (const pageId of ['home', null]) {
      const args = [{ operation: update, revision: 4, pageId }, 'w1'];
      expect(checkIpcArgs('project:prepareThemeReleasePages', args)).toEqual(args);
    }
    // The editor's workspace state, as it saves it, with every field the editor reads back.
    const ref = { owner: { kind: 'page', id: 'home' }, instancePath: [], nodeId: 'n1' };
    const state = {
      pageId: 'home',
      viewport: 1280,
      zoom: 'fit',
      chatTextFiles: { c1: [{ id: 'f1', name: 'notes.md', text: '# Notes' }] },
      chatSiteGrants: { c1: true },
      keptPublicUrl: null,
      pagePlaces: { home: ref },
      firstSteps: {
        start: {
          themeId: 'foundation',
          colorIds: ['c'],
          colors: 'x',
          madeDark: {},
          pages: ['home'],
          heading: undefined,
          headings: [],
          sampleContacts: true
        },
        previewed: true,
        online: false,
        folded: false,
        hidden: false,
        skipPage: true,
        skipContact: true
      },
      altReviews: [
        {
          entryId: 'e1',
          assetId: 'a1',
          withId: 'w',
          review: [
            { owner: ref.owner, nodeId: 'n1', path: ['image', 0], reason: 'missing', alt: '' },
            { definitionId: 'card', path: ['image'], reason: 'custom', alt: 'A boat' },
            { collectionId: 'posts', entryId: 'p1', path: ['cover'], reason: 'custom', alt: 'A dock' }
          ]
        }
      ]
    };
    expect(checkIpcArgs('project:saveLocalState', [state, 'w1'])[0]).toBe(state);
    // Add a page skipped (#6819), or not: either is the owner's word.
    const kept = { ...state, firstSteps: { ...state.firstSteps, skipPage: false } };
    expect(checkIpcArgs('project:saveLocalState', [kept, 'w1'])[0]).toBe(kept);
    // Personalize's answers, with what Site details held for each contact detail given (#6974): its longest whole.
    const answered = {
      ...state,
      personalize: {
        doing: 'a',
        next: 'b',
        email: 'a@b.co',
        contactBase: { email: null, phone: '0113 496 0000', address: 'a'.repeat(300) },
        contactSeen: { email: 'orders@kestrel.coffee', phone: '', address: 'a'.repeat(300) }
      }
    };
    expect(checkIpcArgs('project:saveLocalState', [answered, 'w1'])[0]).toBe(answered);
  });

  it('refuses arguments of the wrong kind, missing ones and extra ones, saying which and never repeating a value', () => {
    const refusal = (channel: IpcChannel, args: unknown[]) => {
      try {
        checkIpcArgs(channel, args);
      } catch (e) {
        return e;
      }
      throw new Error(`${channel} took ${JSON.stringify(args)}`);
    };
    const e = refusal('ai:connect', ['openai', 42, 'secret-model']) as IpcPayloadError;
    expect(e).toBeInstanceOf(IpcPayloadError);
    expect(e).toMatchObject({
      name: 'IpcPayloadError',
      code: 'invalid-payload',
      channel: 'ai:connect',
      issues: [{ index: 1, expects: 'a string', got: 'a number' }]
    });
    expect(e.message).toBe('The request ai:connect was refused: argument 2 must be a string (it was a number).');
    // A value is never repeated: a key or password sent where it doesn't belong stays out of the message.
    const leaked = refusal('ai:setKey', ['sk-live-secret', null]) as IpcPayloadError;
    expect(leaked).toMatchObject({ issues: [{ index: 0, got: 'a string' }] });
    expect(`${leaked.message} ${JSON.stringify(leaked.issues)}`).not.toContain('sk-live-secret');
    expect(String(refusal('ai:connect', ['openai', { key: 'sk-live-secret' }]))).not.toContain('sk-live-secret');
    expect(refusal('projects:removeRecent', [])).toMatchObject({ issues: [{ index: 0, got: 'left out' }] });
    expect(refusal('app:download', [{ kind: 'font', url: 'https://example.com' }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('app:download', [{ kind: 'previews' }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('app:removeDownload', [{ kind: 'tools' }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('app:searchDesigns', ['cafe', ['Business', null], 'saved'])).toMatchObject({ issues: [{ index: 1 }] });
    expect(refusal('app:searchDesigns', ['cafe', [], 'unknown'])).toMatchObject({ issues: [{ index: 2 }] });
    expect(refusal('app:catalogueImage', ['a'.repeat(64), 'first'])).toMatchObject({ issues: [{ index: 1 }] });
    // A fork names the opening it was asked in, and its options are text.
    expect(refusal('ai:conversations', [{ design: 'yes' }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('ai:conversations', [true])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('ai:forkConversation', ['c_1'])).toMatchObject({ issues: [{ index: 1, got: 'left out' }] });
    expect(refusal('ai:forkConversation', ['c_1', 'w1', { throughMessageId: 2 }])).toMatchObject({ issues: [{ index: 2 }] });
    expect(refusal('ai:forkConversation', ['c_1', 'w1', 'm_2'])).toMatchObject({ issues: [{ index: 2 }] });
    expect(refusal('ai:forkConversation', ['c_1', 'w1', { title: 7 }])).toMatchObject({ issues: [{ index: 2 }] });
    expect(refusal('ai:forkConversation', ['c_1', 7])).toMatchObject({ issues: [{ index: 1, got: 'a number' }] });
    expect(refusal('projects:removeRecent', ['/a', '/b'])).toMatchObject({ issues: [{ index: 1, expects: 'left out', got: 'a string' }] });
    expect(refusal('app:info', [{}])).toMatchObject({ issues: [{ index: 0, expects: 'left out', got: 'an object' }] });
    for (const batch of [null, 'x', [], { operations: 'x' }, new Date(0)])
      expect(refusal('project:apply', [batch])).toMatchObject({ channel: 'project:apply', issues: [{ index: 0 }] });
    expect(refusal('live:stop', [{ workspaceKey: 'w' }])).toMatchObject({ issues: [{ index: 0 }] });
    // A branch preview names a branch's head or base, or a state ref, and a page or null; and the opening it was asked in.
    for (const bad of [
      { source: { conversationId: 'c_a', at: 'tip' }, page: null },
      { source: { conversationId: 'c_a' }, page: null },
      { source: 'c_a', page: null },
      { source: { stateRef: 7 }, page: null },
      { source: { conversationId: 'c_a', at: 'head' } },
      { source: { conversationId: 'c_a', at: 'head' }, page: 'about' },
      { source: { conversationId: 'c_a', at: 'head' }, page: { pageId: 7 } },
      { source: { conversationId: 'c_a', at: 'head' }, page: null, handle: 7 },
      { source: { conversationId: 'c_a', at: 'head' }, page: { route: 7 } },
      // Never both ways of naming a design, or a page.
      { source: { conversationId: 'c_a', at: 'head', stateRef: 'a' }, page: null },
      { source: { stateRef: 'a', at: 'head' }, page: null },
      { source: { stateRef: 'a', conversationId: 'c_a' }, page: null },
      { source: { stateRef: 'a' }, page: { pageId: 'about', route: '/' } }
    ])
      expect(refusal('project:prepareBranchPagePreview', [bad, 'w1'])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:prepareBranchPagePreview', [{ source: { stateRef: 'a' }, page: null }, 7])).toMatchObject({
      issues: [{ index: 1 }]
    });
    expect(refusal('project:releaseBranchPagePreview', [7, 'w1'])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:prepareBranchPagePreview', [{ source: { stateRef: 'a' }, page: null }])).toMatchObject({
      issues: [{ index: 1, got: 'left out' }]
    });
    expect(refusal('project:releaseBranchPagePreview', ['b_1'])).toMatchObject({ issues: [{ index: 1, got: 'left out' }] });
    // A page before and after a theme release (#6335) is asked for with that update alone, a revision and a page or null.
    const compare = { operation: { type: 'theme.refresh' }, revision: 4, pageId: null };
    for (const bad of [
      { ...compare, operation: { type: 'site.update' } },
      { ...compare, operation: 'theme.refresh' },
      { ...compare, revision: '4' },
      { operation: compare.operation, revision: 4 },
      null
    ])
      expect(refusal('project:prepareThemeReleasePages', [bad, 'w1'])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:prepareThemeReleasePages', [compare])).toMatchObject({ issues: [{ index: 1, got: 'left out' }] });
    expect(refusal('project:prepareThemeReleasePages', [compare, 7])).toMatchObject({ issues: [{ index: 1 }] });
    // An install from the theme catalogue names its request, theme, version and digest, each as a string (#4987).
    const install = { requestId: 'r1', theme: 'studio', version: '1.0.0', digest: 'a'.repeat(64) };
    expect(checkIpcArgs('app:installCatalogueTheme', [install])).toEqual([install]);
    for (const bad of [{ ...install, digest: undefined }, { ...install, version: 1 }, 'studio', null])
      expect(refusal('app:installCatalogueTheme', [bad])).toMatchObject({ channel: 'app:installCatalogueTheme', issues: [{ index: 0 }] });
    expect(refusal('app:cancelCatalogueThemeInstall', [])).toMatchObject({ issues: [{ index: 0, got: 'left out' }] });
    // Downloading a project's missing theme names the opening, then the request and the release it was offered (#4993).
    const missing = { requestId: 'r1', version: '1.0.0', digest: 'a'.repeat(64) };
    expect(checkIpcArgs('project:installMissingTheme', ['w1', missing])).toEqual(['w1', missing]);
    expect(refusal('project:installMissingTheme', [missing])).toMatchObject({ issues: [{ index: 0 }, { index: 1, got: 'left out' }] });
    expect(refusal('project:installMissingTheme', ['w1', { ...missing, digest: 1 }])).toMatchObject({ issues: [{ index: 1 }] });
    // Or the newer release installed, taken as an update of the project (#5350).
    expect(checkIpcArgs('project:installMissingTheme', ['w1', { ...missing, update: true }])).toEqual(['w1', { ...missing, update: true }]);
    expect(refusal('project:installMissingTheme', ['w1', { ...missing, update: 'yes' }])).toMatchObject({ issues: [{ index: 1 }] });
    expect(refusal('project:missingTheme', [])).toMatchObject({ issues: [{ index: 0, got: 'left out' }] });
    expect(checkIpcArgs('project:missingTheme', ['w1', true])).toEqual(['w1', true]);
    expect(refusal('project:missingTheme', ['w1', 'yes'])).toMatchObject({ issues: [{ index: 1 }] });
    // A project made from the catalogue installs its theme only when it is missing (#4991), and names the creation its
    // Cancel means; a redesign names the opening it was asked for in.
    for (const ifMissing of [true, false])
      expect(checkIpcArgs('app:installCatalogueTheme', [{ ...install, ifMissing }])).toEqual([{ ...install, ifMissing }]);
    expect(refusal('app:installCatalogueTheme', [{ ...install, ifMissing: 'yes' }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(checkIpcArgs('app:checkThemeCatalogue', [])).toEqual([]);
    expect(refusal('app:checkThemeCatalogue', ['now'])).toMatchObject({ issues: [{ index: 0, expects: 'left out' }] });
    // Welcome on show (#5138) says only that.
    expect(checkIpcArgs('app:welcomeShown', [])).toEqual([]);
    expect(refusal('app:welcomeShown', [true])).toMatchObject({ issues: [{ index: 0, expects: 'left out' }] });
    expect(checkIpcArgs('projects:cancelCreate', [])).toEqual([]);
    expect(checkIpcArgs('projects:cancelCreate', ['attempt-1'])).toEqual(['attempt-1']);
    expect(refusal('projects:cancelCreate', [1])).toMatchObject({ issues: [{ index: 0 }] });
    const redesign = { name: 'Copy', parentDir: '/p', starter: 'blank', sampleImages: false, redesign: true, redesignOpening: 'w1' };
    expect(checkIpcArgs('projects:create', [redesign])).toEqual([redesign]);
    expect(refusal('projects:create', [{ ...redesign, redesignOpening: 7 }])).toMatchObject({ issues: [{ index: 0 }] });
    // Its own folder, apart from the name it keeps (#5929).
    expect(checkIpcArgs('projects:create', [{ ...redesign, folder: 'copy-aurora' }])).toEqual([{ ...redesign, folder: 'copy-aurora' }]);
    expect(refusal('projects:create', [{ ...redesign, folder: 7 }])).toMatchObject({ issues: [{ index: 0 }] });
    for (const args of [
      ['Copy', '/p', undefined, 'copy-aurora'],
      ['Copy', '/p', '/p/copy', 'copy-aurora']
    ])
      expect(checkIpcArgs('projects:checkCreateDestination', args)).toEqual(args);
    expect(refusal('projects:checkCreateDestination', ['Copy', '/p', '/p/copy', 7])).toMatchObject({ issues: [{ index: 3 }] });
    expect(checkIpcArgs('projects:suggestRedesignFolder', ['Copy', 'Aurora', '/p'])).toEqual(['Copy', 'Aurora', '/p']);
    expect(refusal('projects:suggestRedesignFolder', ['Copy', 'Aurora'])).toMatchObject({ issues: [{ index: 2 }] });
    // A live session's guest's install says so, as true or false, or leaves it out (#4995).
    expect(checkIpcArgs('app:installCatalogueTheme', [{ ...install, guest: true }])).toEqual([{ ...install, guest: true }]);
    expect(refusal('app:installCatalogueTheme', [{ ...install, guest: 'yes' }])).toMatchObject({ issues: [{ index: 0 }] });
    // Whether the catalogue can install a release the host names: its theme, version and digest, each a string.
    const { requestId: _id, ...release } = install;
    expect(checkIpcArgs('app:catalogueThemeRelease', [release])).toEqual([release]);
    for (const bad of [{ ...release, digest: undefined }, { ...release, theme: 7 }, { ...release, version: 1 }, 'studio', null, undefined])
      expect(refusal('app:catalogueThemeRelease', [bad])).toMatchObject({ channel: 'app:catalogueThemeRelease', issues: [{ index: 0 }] });
    expect(refusal('project:hostingConnect', ['geocities', 'token'])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:stagePastedImages', [[{ type: 'image/png', bytes: [1, 2] }]])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:stagePastedImages', [[{ type: 'image/png', bytes: new Uint8Array([1]) }], 'library'])).toMatchObject({
      issues: [{ index: 1 }]
    });
    expect(refusal('project:saveLocalState', [{ pageId: 42 }, 'w1'])).toMatchObject({ issues: [{ index: 0 }] });
    // What is kept on disk is checked in full: Get started's record without its start, a text file that isn't one, a
    // place that isn't an element, a viewport that isn't a number JSON keeps, a value JSON can't write at all.
    for (const state of [
      { firstSteps: { hidden: true } },
      // A one-page site (#6819) is the owner's word, true or false, never anything else.
      {
        firstSteps: {
          start: { themeId: 'foundation', colorIds: [], colors: 'x', madeDark: {}, pages: ['home'], headings: [] },
          skipPage: 'yes'
        }
      },
      // And so is skipping the contact details (#6855).
      {
        firstSteps: {
          start: { themeId: 'foundation', colorIds: [], colors: 'x', madeDark: {}, pages: ['home'], headings: [] },
          skipContact: 'yes'
        }
      },
      {
        firstSteps: {
          start: { themeId: 'foundation', colorIds: [], colors: 'x', madeDark: {}, pages: ['home'], headings: [], sampleContacts: 'yes' }
        }
      },
      { chatTextFiles: { c1: [{ id: 'f1', name: 'n', text: 1n }] } },
      { pagePlaces: { home: { nodeId: 'n1' } } },
      { viewport: Number.NaN },
      { altReviews: [{ entryId: 'e1', assetId: 'a1', withId: 'w', review: [{ path: [], reason: 'missing', alt: '' }] }] },
      { chatDrafts: { c1: 'Hi' }, extra: 1n },
      // The startup brief is main's alone (#5341): the editor never saves it back, nor clears it by a save.
      { startupBrief: { purpose: 'A bakery' } },
      { startupBrief: null },
      { personalize: { contactBase: { email: 3 } } },
      { personalize: { contactBase: { phone: 3 } } },
      { personalize: { contactSeen: { email: 3 } } },
      { personalize: { contactSeen: { phone: null } } },
      { personalize: { contactSeen: { address: 'a'.repeat(301) } } },
      { personalize: { contactBase: { address: 'a'.repeat(301) } } }
    ])
      expect(refusal('project:saveLocalState', [state, 'w1'])).toMatchObject({ issues: [{ index: 0 }] });
    // A new project's startup brief is an object, which the controller reads in full (readStartupBrief).
    const made = { name: 'A', parentDir: '/p', starter: 'business', sampleImages: false };
    expect(checkIpcArgs('projects:create', [{ ...made, startupBrief: { purpose: 'A bakery' } }])).toHaveLength(1);
    for (const startupBrief of ['A bakery', ['A bakery'], null])
      expect(refusal('projects:create', [{ ...made, startupBrief }])).toMatchObject({ issues: [{ index: 0 }] });
    // An argument its method needs is sent, even one whose check lets anything through.
    expect(refusal('project:fontLibraryPreview', [])).toMatchObject({ issues: [{ index: 0, got: 'left out' }] });
    // Numbers are finite, revisions whole, and a list has no holes.
    expect(refusal('menu:popup', [{ x: Number.NaN, y: 0 }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:redo', [{ workspaceKey: 'w1', entryId: 'e', revision: 1.5 }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:downloadImages', ['w1', Array(1)])).toMatchObject({ issues: [{ index: 1 }] });
    // An object read before anything else checks it is of its method's type: one form or the other, not both or neither.
    for (const change of [
      { add: 'marked', remove: 42 },
      { add: 'a', remove: 'b' },
      {},
      { updateAll: true },
      { update: 'zod@4.2.0' },
      { update: [42] },
      { update: ['zod@4.2.0'], add: 'a' },
      { update: ['zod@4.2.0'], remove: 'a' }
    ])
      expect(refusal('project:reviewPackageChange', [change, 'w1', 'p1'])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:setPackageAdvisoryConsent', ['w1', 'yes'])).toMatchObject({ issues: [{ index: 1 }] });
    for (const channel of ['project:checkPackageUpdates', 'project:checkPackageAdvisories', 'project:cancelPackageChecks'] as const)
      expect(refusal(channel, [42])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:sendEndpointRequest', [{ method: 'GET', path: '/api/x', headers: [['X-Test']] }, 'w1'])).toMatchObject({
      issues: [{ index: 0 }]
    });
    expect(refusal('projects:create', [{ name: 'Harbour', parentDir: '/sites', starter: 'blank' }])).toMatchObject({
      issues: [{ index: 0 }]
    });
    expect(refusal('project:shopifyTest', [{ draft: {} }, 'w1'])).toMatchObject({ issues: [{ index: 0 }] });
    const from = { kind: 'product', connectionId: 'c1', id: 'gid://shopify/Product/1', handle: 'mug' };
    for (const path of [[], ['a', 1.5], ['a', -1]])
      expect(
        refusal('project:shopifyRemap', [{ connectionId: 'c1', place: { definitionId: 'card', path }, from, id: from.id }, 'w1'])
      ).toMatchObject({ issues: [{ index: 0 }] });
    expect(
      checkIpcArgs('project:shopifyRemap', [
        { connectionId: 'c1', place: { definitionId: 'card', path: ['product'] }, from, id: from.id },
        'w1'
      ])
    ).toHaveLength(2);
    expect(refusal('project:hostingSetWebServer', [{}])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('project:apply', [{ operations: [], scope: { kind: 42 } }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('app:setSettings', [{ ai: { enabled: false, provider: 42 } }])).toMatchObject({ issues: [{ index: 0 }] });
    for (const contextWindow of [1.5, 512, 2e7])
      expect(refusal('app:setSettings', [{ ai: { enabled: false, local: { contextWindow } } }])).toMatchObject({
        issues: [{ index: 0 }]
      });
    expect(refusal('project:keepDraftCopies', ['w1', 't', 1, [{}]])).toMatchObject({ issues: [{ index: 3 }] });
    expect(refusal('app:setSettings', [{ ai: { enabled: false }, shortcuts: { askAi: 42 } }])).toMatchObject({ issues: [{ index: 0 }] });
    // Dictation's lists are lists: their entries are checked as they are saved (settingsPatch).
    expect(refusal('app:setSettings', [{ dictation: { vocabulary: 'SiteOrigin' } }])).toMatchObject({ issues: [{ index: 0 }] });
    expect(refusal('app:setSettings', [{ dictation: { snippets: 'my email' } }])).toMatchObject({ issues: [{ index: 0 }] });
    // Every issue is named, not only the first.
    expect(refusal('project:readCodeFile', [1, 2])).toMatchObject({ issues: [{ index: 0 }, { index: 1 }] });
    // A channel that isn't one: refused as such.
    expect(isIpcChannel('app:nope')).toBe(false);
    expect(isIpcChannel('toString')).toBe(false);
    expect(refusal('app:nope' as IpcChannel, [])).toMatchObject({ channel: 'app:nope', issues: [] });
  });
});

describe('the main process’s end of a request (src/main/ipc-handle.ts)', () => {
  it('answers a well-formed request with its handler, once the packs are verified', async () => {
    const b = boundary();
    const fn = vi.fn((dir: string, pinned: boolean) => ({ ok: true as const, dir, pinned }));
    b.handle('projects:pinRecent', fn as never);
    await expect(b.invoke('projects:pinRecent', '/sites/harbour', true)).resolves.toEqual({
      ok: true,
      dir: '/sites/harbour',
      pinned: true
    });
    expect(fn).toHaveBeenCalledWith('/sites/harbour', true);
    expect(b.waited).toEqual(['after']);
    expect(b.traced).toEqual([expect.stringMatching(/^ipc: #1 projects:pinRecent asked$/), expect.stringMatching(/answered in/)]);
  });

  it('refuses a malformed request with an IpcPayloadError before its handler runs or it waits for the packs', async () => {
    const b = boundary({ verified: false });
    const fn = vi.fn(() => undefined);
    b.handle('projects:removeRecent', fn);
    const refused = b.invoke('projects:removeRecent', { dir: '/sites' });
    await expect(refused).rejects.toBeInstanceOf(IpcPayloadError);
    await expect(refused).rejects.toMatchObject({ code: 'invalid-payload', channel: 'projects:removeRecent' });
    expect(fn).not.toHaveBeenCalled();
    expect(b.waited).toEqual([]);
    expect(b.traced).toEqual(['ipc: #1 projects:removeRecent asked', expect.stringContaining('#1 projects:removeRecent threw after')]);
    // The boundary is still there for the next request: a refusal throws nothing more.
    const ok = b.invoke('projects:removeRecent', '/sites/harbour');
    b.release();
    await expect(ok).resolves.toBeUndefined();
    expect(fn).toHaveBeenCalledWith('/sites/harbour');
  });

  it('prepares a feature only after its checks, then checks the sender again before dispatch', async () => {
    const b = boundary({ verified: false });
    const fn = vi.fn(() => undefined);
    const initialize = vi.fn();
    let finish!: () => void;
    const ready = new Promise<() => void>((resolve) => (finish = () => resolve(initialize)));
    const prepare = vi.fn(() => ready);
    const register = whenPrepared(b.handle, prepare);
    register('projects:removeRecent', fn);
    await expect(b.invoke('projects:removeRecent', { bad: true })).rejects.toBeInstanceOf(IpcPayloadError);
    const waiting = b.invoke('projects:removeRecent', '/sites/harbour');
    expect(prepare).not.toHaveBeenCalled();
    b.release();
    expect(prepare).toHaveBeenCalledOnce();
    expect(fn).not.toHaveBeenCalled();
    b.revoke();
    finish();
    await expect(waiting).rejects.toThrow('Unauthorized sender');
    expect(initialize).not.toHaveBeenCalled();
    expect(fn).not.toHaveBeenCalled();
  });

  it('initializes a loaded feature at dispatch, then runs later requests immediately', async () => {
    const b = boundary();
    const calls: string[] = [];
    const prepare = () => (calls.length ? undefined : Promise.resolve(() => void calls.push('ready')));
    whenPrepared(b.handle, prepare)('projects:removeRecent', (dir) => void calls.push(dir));
    await b.invoke('projects:removeRecent', '/sites/harbour');
    expect(calls).toEqual(['ready', '/sites/harbour']);
    const next = b.invoke('projects:removeRecent', '/sites/beach');
    expect(calls).toEqual(['ready', '/sites/harbour', '/sites/beach']);
    await next;
  });

  it('authorizes a request again once it has waited for the packs, refusing one whose sender changed meanwhile', async () => {
    // The main process's own gate (src/main/packs/gate.ts), its verification held until the sender has changed.
    let verified: () => void = () => undefined;
    const gate = createPacksGate(() => new Promise<void>((resolve) => (verified = resolve)));
    const listeners = new Map<string, Listener>();
    const sender = { editor: true };
    const handle = createHandle({
      ipcMain: { handle: (channel: string, listener: Listener) => void listeners.set(channel, listener) } as never,
      authorize: () => {
        if (!sender.editor) throw new Error('Unauthorized frame');
      },
      after: (authorize, run) => gate.after(authorize, run),
      trace: () => undefined,
      traced: String,
      quiet: new Set()
    });
    const fn = vi.fn(() => undefined);
    handle('projects:removeRecent', fn);
    const send = (dir: string) => listeners.get('projects:removeRecent')!({} as IpcMainInvokeEvent, dir);
    const waiting = send('/sites/harbour');
    sender.editor = false;
    verified();
    await expect(waiting).rejects.toThrow('Unauthorized frame');
    expect(fn).not.toHaveBeenCalled();
    // The editor's page again: answered at once, the packs being verified.
    sender.editor = true;
    expect(send('/sites/harbour')).toBeUndefined();
    expect(fn).toHaveBeenCalledWith('/sites/harbour');
  });

  it('takes what a request is answered within as it is admitted, before it waits for the packs (#5168)', async () => {
    let verified: () => void = () => undefined;
    const gate = createPacksGate(() => new Promise<void>((resolve) => (verified = resolve)));
    const listeners = new Map<string, Listener>();
    let open = 'c_a';
    const seen: string[] = [];
    const handle = createHandle({
      ipcMain: { handle: (channel: string, listener: Listener) => void listeners.set(channel, listener) } as never,
      authorize: () => undefined,
      after: (authorize, run) => gate.after(authorize, run),
      trace: () => undefined,
      traced: String,
      quiet: new Set(),
      admit: () => {
        const at = open;
        return (run) => {
          seen.push(at);
          return run();
        };
      }
    });
    const fn = vi.fn(() => undefined);
    handle('projects:removeRecent', fn);
    const waiting = listeners.get('projects:removeRecent')!({} as IpcMainInvokeEvent, '/sites/harbour');
    open = 'c_b';
    verified();
    await waiting;
    expect(fn).toHaveBeenCalledWith('/sites/harbour');
    expect(seen).toEqual(['c_a']);
  });

  it('traces a refusal without the value refused', async () => {
    const b = boundary();
    b.handle('ai:setKey', vi.fn() as never);
    await expect(b.invoke('ai:setKey', 'sk-live-secret', null)).rejects.toBeInstanceOf(IpcPayloadError);
    expect(b.traced.join('\n')).toContain('ai:setKey threw');
    expect(b.traced.join('\n')).not.toContain('sk-live-secret');
  });

  it('authorizes the sender before reading anything it sent', async () => {
    const b = boundary({ authorized: false });
    const fn = vi.fn(() => undefined);
    b.handle('projects:removeRecent', fn);
    await expect(b.invoke('projects:removeRecent', 42)).rejects.toThrow('Unauthorized sender');
    expect(fn).not.toHaveBeenCalled();
    expect(b.traced).toEqual([]);
  });

  it('answers an anytime request at once, and keeps quiet ones out of the trace', async () => {
    const b = boundary({ verified: false });
    b.handle('app:info', () => ({ version: '1', platform: 'darwin', dev: true }), { anytime: true });
    await expect(b.invoke('app:info')).resolves.toEqual({ version: '1', platform: 'darwin', dev: true });
    expect(b.waited).toEqual([]);
    b.handle('live:presence', () => ({ ok: true }), { anytime: true });
    await expect(b.invoke('live:presence', { workspaceKey: 'w', runId: 'r' }, {})).resolves.toEqual({ ok: true });
    await expect(b.invoke('live:presence', 'w', {})).rejects.toBeInstanceOf(IpcPayloadError);
    expect(b.traced.filter((t) => t.includes('live:presence'))).toEqual([]);
  });
});

describe('the preload’s bridge, through to the main process (src/preload/bridge.ts)', () => {
  it('calls the channel the contract names for each method, with what it was given', async () => {
    const sent: unknown[][] = [];
    const bridge = createBridge(async (channel, ...args) => void sent.push([channel, ...args]));
    for (const [channel, { api }] of Object.entries(IPC)) {
      const [namespace, method] = api.includes('.') ? api.split('.') : ['', api];
      const methods = (namespace ? bridge.namespace(namespace as 'app') : bridge.top()) as Record<string, (...a: unknown[]) => unknown>;
      expect(typeof methods[method], api).toBe('function');
      await methods[method]('first', 2);
      expect(sent.at(-1), api).toEqual([channel, 'first', 2]);
    }
    expect(sent).toHaveLength(Object.keys(IPC).length);
  });

  it('round-trips requests to their handlers, bytes and null included, and rejects a malformed one unanswered', async () => {
    const b = boundary();
    const chooser = vi.fn(async (title: string, defaultPath?: string) => (defaultPath ? `${defaultPath}/${title}` : null));
    b.handle('dialogs:chooseFolder', chooser);
    const staged = vi.fn((files: Array<{ type: string; bytes: Uint8Array }>) => ({
      ok: true as const,
      batch: files.map((f) => `${f.type}:${[...f.bytes].join(',')}`).join(';'),
      count: files.length
    }));
    b.handle('project:stagePastedImages', staged as never);
    const setKey = vi.fn(async (_p: string, key: string | null) => [{ id: 'anthropic' as const, hasKey: key !== null }]);
    b.handle('ai:setKey', setKey as never);
    const stop = vi.fn(async (runId: string, _how?: 'undo' | 'keep') => ({ stopped: runId === 'run-1' }));
    b.handle('ai:stop', stop);

    const bridge = createBridge(b.invoke);
    const dialogs = bridge.namespace('dialogs');
    await expect(dialogs.chooseFolder('Sites', '/home')).resolves.toBe('/home/Sites');
    await expect(dialogs.chooseFolder('Sites')).resolves.toBeNull();
    await expect(
      bridge.namespace('project').stagePastedImages([{ type: 'image/png', bytes: new Uint8Array([7, 9]) }])
    ).resolves.toMatchObject({
      batch: 'image/png:7,9'
    });
    await expect(bridge.namespace('ai').setKey('anthropic', null)).resolves.toEqual([{ id: 'anthropic', hasKey: false }]);
    await expect(bridge.namespace('ai').stop('run-1')).resolves.toEqual({ stopped: true });
    expect(chooser).toHaveBeenCalledTimes(2);

    // What the type check can't see — a renderer bug, or a page that isn't the editor's — is refused unanswered.
    const call = dialogs.chooseFolder as (...args: unknown[]) => Promise<unknown>;
    await expect(call(42)).rejects.toMatchObject({ code: 'invalid-payload', issues: [{ index: 0, got: 'a number' }] });
    await expect(call('Sites', '/home', 'extra')).rejects.toMatchObject({ issues: [{ index: 2, expects: 'left out' }] });
    await expect((bridge.namespace('ai').stop as (...a: unknown[]) => Promise<unknown>)()).rejects.toBeInstanceOf(IpcPayloadError);
    expect(chooser).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
