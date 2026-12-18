/**
 * A message that did not change is not rendered again (#974): while a reply streams, only the message it streams into
 * renders at each piece, and typing in the composer renders none of them, however long the conversation is. The real
 * Chat panel and store run in a real browser, counting message renders with the editor's own counter
 * (`chat.messageRenders`, which counts only while marks are on: the page offers the perf bridge, as the preload does).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-renders.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
/** Earlier turns in the conversation: the request and reply of each. */
const TURNS = 20;
/** The local server, set up: what the editor shows and what main answers when it is asked again after a run. */
const PROVIDERS = JSON.stringify([
  {
    id: 'local',
    label: 'Local model',
    configured: true,
    source: 'stored',
    storage: 'local-file',
    models: [{ id: 'test-model', label: 'Test model' }]
  }
]);

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { useCanvasBranch } from ${src('renderer/src/panels/CanvasBranchStatus')};`,
  `import { FormRoutingHost } from ${src('renderer/src/components/FormRoutingHost')};`,
  "import { Profiler } from 'react';",
  `window.mountHosts = () => {
    window.draws = { branch: 0, routing: 0 };
    const host = (id, child) => h(Profiler, {id,onRender:()=>window.draws[id]++}, h(child));
    function Branch(){return h('strong',{id:'selected-branch'},useCanvasBranch()?.title)}
    const root=createRoot(document.body.appendChild(document.createElement('aside')));
    flushSync(()=>root.render(h('div',{},host('branch',Branch),host('routing',FormRoutingHost))));
  };`,
  `import { Chat } from ${src('renderer/src/panels/Chat')};`,
  `import { applyAiEvent, getConfirm, pendingConfirms, stopAiRun, useStore } from ${src('renderer/src/store')};`,
  `import { trackApply } from ${src('renderer/src/lib/pending')};`,
  "const time = '2026-11-24T00:00:00.000Z';",
  'window.mount = (state) => {',
  'window.state = state;',
  "const context = { pageId: state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, mode: 'ask' };",
  'const messages = [];',
  `for (let i = 0; i < ${TURNS}; i++) {`,
  "  messages.push({ id: 'm_u' + i, role: 'user', text: 'Question ' + i, time, context, runId: 'run_' + i });",
  "  const summary = 'The **answer** to question ' + i + '.\\n\\n- One point\\n- Another point';",
  "  messages.push({ id: 'm_a' + i, role: 'assistant', text: summary, time, runId: 'run_' + i, result: { status: 'no-changes', summary, changes: [], validation: [], checks: [], canUndo: false, ask: true } });",
  '}',
  "messages.push({ id: 'm_q', role: 'user', text: 'And the last one?', time, context, runId: 'run_live' });",
  "messages.push({ id: 'm_live', role: 'assistant', text: '', time, runId: 'run_live' });",
  "const settings = { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false };",
  `const providers = ${PROVIDERS};`,
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } }, pageId: state.site.homePageId,",
  "  settings, providers, conversation: { id: 'c_r', title: 'Renders', createdAt: time, messages },",
  "  runStatus: 'running', activeRunId: 'run_live', runMode: 'ask', runConversationId: 'c_r', chatMode: 'ask', aiOpen: true",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Chat)));",
  '};',
  'window.so = {',
  // The editor's counters as they stand, read from a mark (they travel on every one).
  "  renders: () => { window.__siteoriginPerf.mark('probe'); return window.perfRecords.at(-1).c['chat.messageRenders'] ?? 0; },",
  "  counted: (name) => { window.__siteoriginPerf.mark('probe'); return window.perfRecords.at(-1).c[name] ?? 0; },",
  '  owner: (id) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, designOwner: id } }))),',
  "  draft: (id = 'c_r') => useStore.getState().chatDrafts[id] ?? '',",
  // A change made on the site, still on its way into the project until `land` (#5403).
  '  saving: () => trackApply(new Promise((r) => (window.landSave = () => r({ ok: true })))),',
  '  land: () => window.landSave(),',
  '  setDraft: (id, text) => flushSync(() => useStore.setState({ chatDrafts: { ...useStore.getState().chatDrafts, [id]: text } })),',
  "  stream: (text, at) => flushSync(() => applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'text', text, ...(at === undefined ? {} : { at }) })),",
  "  done: () => flushSync(() => applyAiEvent({ runId: 'run_live', conversationId: '', kind: 'status', status: 'no-changes', mode: 'ask' })),",
  // Another thread on screen, while an edit in a third holds the app and the question here waits for its answer
  // beside it (#5169).
  '  besideEdit: () => flushSync(() => {',
  "    useStore.setState({ conversation: { id: 'c_other', title: 'Other', createdAt: time, messages: [] } });",
  "    applyAiEvent({ runId: 'run_edit', conversationId: 'c_third', kind: 'status', status: 'running', mode: 'edit' });",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'status', status: 'awaiting-input', mode: 'ask' });",
  '  }),',
  // A second thread whose question waits too (#5169), shown in place of this one; and this one shown again.
  '  secondQuestion: () => flushSync(() => {',
  '    window.firstConv = useStore.getState().conversation;',
  "    const ask = { id: 'm_two', role: 'assistant', text: '', time, runId: 'run_two', questions: [{ id: 'q2', text: 'Which colour?', choices: [] }] };",
  "    useStore.setState({ conversation: { id: 'c_two', title: 'Two', createdAt: time, messages: [{ id: 'm_two_u', role: 'user', text: 'Pick a colour', time, runId: 'run_two' }, ask] } });",
  "    applyAiEvent({ runId: 'run_two', conversationId: 'c_two', kind: 'status', status: 'awaiting-input', mode: 'ask' });",
  '  }),',
  '  firstAgain: () => flushSync(() => useStore.setState({ conversation: window.firstConv })),',
  // A question in a fourth thread waits too, while the first still waits; then neither does.
  "  anotherAsks: () => flushSync(() => applyAiEvent({ runId: 'run_two', conversationId: 'c_two', kind: 'status', status: 'awaiting-input', mode: 'ask' })),",
  '  noneAsks: () => flushSync(() => {',
  "    for (const [runId, conversationId] of [['run_live', 'c_r'], ['run_two', 'c_two']]) applyAiEvent({ runId, conversationId, kind: 'status', status: 'cancelled', mode: 'ask' });",
  '  }),',
  // The request here waits its turn behind others (#5169), `position` in line.
  "  waitsTurn: (position) => flushSync(() => applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'status', status: 'queued', mode: 'ask', position })),",
  // The run asks the author a question and waits for the answer.
  "  ask: (text = 'Which page should it go on?', guest) => flushSync(() => {",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), questions: [{ id: 'q1', text, choices: [] }], ...(guest ? { guest: { name: guest, id: 'grant-1' } } : {}) } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'status', status: 'awaiting-input', mode: 'ask' });",
  '  }),',
  // The run asks a question of its own making: choices, with or without a line on what each entails (#2537).
  '  askWith: (question) => flushSync(() => {',
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), questions: [{ id: 'q1', ...question }] } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'status', status: 'awaiting-input', mode: 'ask' });",
  '  }),',
  // Another thread on screen while the running request, filed in this one, asks its question here.
  '  elsewhere: () => flushSync(() => {',
  // Main's copy of the run's thread, as opening it answers: its turn asks its question.
  '    const live = useStore.getState().conversation;',
  "    if (live.id === 'c_r') window.liveConv = { ...live, messages: [...live.messages.slice(0, -1), { ...live.messages.at(-1), questions: [{ id: 'q1', text: 'Which page should it go on?', choices: [] }] }] };",
  "    useStore.setState({ conversation: { id: 'c_other', title: 'Other', createdAt: time, messages: [] } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'status', status: 'awaiting-input', mode: 'ask' });",
  '  }),',
  // The live turn ends with an answer that says the request needs Developer mode (#1329).
  '  blocked: () => flushSync(() => {',
  "    const text = 'A working calculator needs Developer mode, which is off. You can turn it on in Settings > General.';",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), text, result: { status: 'no-changes', summary: text, changes: [], validation: [], checks: [], canUndo: false, ask: true, needs: 'developer-mode' } } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: '', kind: 'status', status: 'no-changes', mode: 'ask' });",
  '  }),',
  // A photo in the project's library, which the answer box can answer a question with (#1968).
  '  library: () => flushSync(() => {',
  '    const snap = useStore.getState().snapshot;',
  "    const photo = { id: 'a_photo1', name: 'Mateo portrait', file: 'static/assets/mateo-1a2b3c4d.jpg', mime: 'image/jpeg', bytes: 1000, width: 64, height: 48, hash: 'h', kind: 'image', createdAt: time };",
  "    const added = { ...photo, id: 'a_new1', name: 'Pasted image', hash: 'h2' };",
  '    useStore.setState({ snapshot: { ...snap, state: { ...snap.state, assets: { ...snap.state.assets, assets: { ...snap.state.assets.assets, a_photo1: photo, a_new1: added } } } } });',
  '  }),',
  '  chatImages: () => useStore.getState().chatImages,',
  // The live turn as an edit at work, in its own thread or seen from another (#6943): stopped and kept so far with `keeping`.
  '  editing: (status, more) => flushSync(() => {',
  '    const conversation = useStore.getState().conversation;',
  "    const messages = conversation.messages.map((m) => (m.id === 'm_q' ? { ...m, context: { ...m.context, mode: 'edit', scope: 'site' } } : m));",
  "    useStore.setState({ chatMode: 'edit', conversation: { ...conversation, messages } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'status', status, mode: 'edit', ...more });",
  '  }),',
  "  otherThread: () => flushSync(() => useStore.setState({ conversation: { id: 'c_other', title: 'Other', createdAt: time, messages: [] } })),",
  // The live turn, an edit, captures the client review edition it queued (#1984), then ends with it captured.
  '  capturing: () => flushSync(() => {',
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), activities: [{ id: 'a1', label: 'Capturing the client review edition', status: 'running', tool: 'review_capture' }] } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'status', status: 'validating', mode: 'edit', capturing: true });",
  '  }),',
  '  captured: () => flushSync(() => {',
  "    const text = 'The client review edition is captured.';",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), text, activities: [{ id: 'a1', label: 'Capturing the client review edition', status: 'done', tool: 'review_capture' }], result: { status: 'no-changes', summary: text, changes: [], validation: [], checks: [{ status: 'pass', text: 'Captured a client review edition of Home at Desktop and Phone. Captured 2 pictures.' }], canUndo: false, reviewEdition: { editionId: '2026-11-29T10-00-00Z-0a1b2c3d', createdAt: '2026-11-29T10:00:00.000Z', captured: 2, total: 2 } } } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: '', kind: 'status', status: 'no-changes', mode: 'edit' });",
  '  }),',
  // The live turn ends Partly done: it kept a change and says the rest needs Developer mode (#2049).
  '  partlyDone: () => flushSync(() => {',
  "    const text = 'Turned on Fathom Analytics. The head code and custom CSS need Developer mode, which is off.';",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), text, result: { status: 'partial', summary: text, changes: [{ label: 'Turned on Fathom Analytics' }], validation: [], checks: [], canUndo: false, needs: 'developer-mode' } } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: '', kind: 'status', status: 'partial', mode: 'edit' });",
  '  }),',
  // The live turn's end as main sends it (#1998): its status first, then the turn with its result.
  "  ended: (status, mode = 'ask') => flushSync(() => applyAiEvent({ runId: 'run_live', conversationId: '', kind: 'status', status, mode })),",
  "  result: (result, model) => flushSync(() => applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), text: 'Done.', model: model ?? { provider: 'local', id: 'test-model', label: 'Test model', localServer: 'http://127.0.0.1:9/v1' }, result: { status: 'no-changes', summary: 'Done.', changes: [], validation: [], checks: [], canUndo: false, ask: true, ...result } } })),",
  // The live turn names the model it went to, as main sends it once the model is set up.
  "  reached: () => flushSync(() => applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), model: { provider: 'local', id: 'test-model', label: 'Test model', localServer: 'http://127.0.0.1:9/v1' } } })),",
  "  stopping: () => flushSync(() => applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'status', status: 'stopping', mode: 'ask' })),",
  '  queued: () => useStore.getState().chatQueue.c_r ?? null,',
  // Stop pressed outside the chat, as the canvas's Stop does (#4540).
  "  stopElsewhere: () => flushSync(() => void stopAiRun('run_live')),",
  // Another request in this conversation (#4540): the one a queued message started, as main sends it, then its end.
  '  begun: (runId) => flushSync(() => {',
  "    const context = { pageId: window.state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, mode: 'ask' };",
  "    applyAiEvent({ runId, conversationId: 'c_r', kind: 'message', message: { id: 'm_u_' + runId, role: 'user', text: 'Next', time, context, runId } });",
  "    applyAiEvent({ runId, conversationId: 'c_r', kind: 'message', message: { id: 'm_a_' + runId, role: 'assistant', text: '', time, runId, model: { provider: 'local', id: 'test-model', label: 'Test model', localServer: 'http://127.0.0.1:9/v1' } } });",
  "    applyAiEvent({ runId, conversationId: 'c_r', kind: 'status', status: 'running', mode: 'ask' });",
  '  }),',
  '  finished: (runId, result) => flushSync(() => {',
  "    applyAiEvent({ runId, conversationId: '', kind: 'status', status: result?.status ?? 'no-changes', mode: 'ask' });",
  "    applyAiEvent({ runId, conversationId: 'c_r', kind: 'message', message: { id: 'm_a_' + runId, role: 'assistant', text: 'Done.', time, runId, model: { provider: 'local', id: 'test-model', label: 'Test model', localServer: 'http://127.0.0.1:9/v1' }, result: { status: 'no-changes', summary: 'Done.', changes: [], validation: [], checks: [], canUndo: false, ask: true, ...result } } });",
  '  }),',
  '  setChatMode: (mode) => flushSync(() => useStore.setState({ chatMode: mode })),',
  '  queueAll: () => useStore.getState().chatQueue,',
  // The next message's model, as Settings choose it.
  '  model: (id) => flushSync(() => useStore.setState({ settings: { ...useStore.getState().settings, ai: { ...useStore.getState().settings.ai, models: { local: id } } } })),',
  // A request handed over from elsewhere in the editor (Build with AI).
  "  hand: (held) => flushSync(() => useStore.setState({ chatRequest: { id: 'req1', text: 'Build a card', context: { pageId: window.state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 }, workspaceKey: 'w', ...(held ? { held: true } : {}) } })),",
  // No AI provider set up, as Settings show it before one is connected (#5245).
  '  unconfigure: () => flushSync(() => useStore.setState({ providers: useStore.getState().providers.map((p) => ({ ...p, configured: false })) })),',
  // The run made a file to save (#1926): as a question's answer, or with a change on an edit's card.
  '  madeFile: (edit) => flushSync(() => {',
  "    const text = edit ? 'Renamed the site, and made a launch checklist.' : 'Here is a CSV of every page.';",
  "    const files = edit ? [{ id: 'gf_check1', name: 'checklist.md', format: 'md', bytes: 620 }] : [{ id: 'gf_seo1', name: 'seo.csv', format: 'csv', bytes: 2048 }];",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), text, result: { status: edit ? 'completed' : 'no-changes', summary: text, changes: edit ? [{ label: 'Renamed the site' }] : [], validation: [], checks: [], canUndo: !!edit, ...(edit ? {} : { ask: true }), files } } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: '', kind: 'status', status: edit ? 'completed' : 'no-changes', mode: edit ? 'edit' : 'ask' });",
  '  }),',
  // The live turn ends having changed a component in place: History holds its step, which main pictures (#3477).
  '  pictured: (pic) => flushSync(() => {',
  "    const text = 'Restyled the card.';",
  "    window.answers['project.aiTurnCaptures'] = { state: 'found', entryId: 'h_live', runId: 'run_live', captures: [{ definitionId: 'c_card', name: 'Card', state: 'ready', before: pic, after: pic }] };",
  '    const snap = useStore.getState().snapshot;',
  "    useStore.setState({ snapshot: { ...snap, revision: 2, history: { canUndo: true, canRedo: false, undoLabel: 'AI: Restyle the card', entries: [{ id: 'h_live', label: 'AI: Restyle the card', source: 'ai', time, revision: 2, applied: true, runId: 'run_live', components: 1 }] } } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), text, result: { status: 'completed', summary: text, changes: [{ label: 'Restyled the card' }], validation: [], checks: [], canUndo: true } } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: '', kind: 'status', status: 'completed', mode: 'edit' });",
  '  }),',
  // The live turn ends having retitled Home and changed a code component's code: History holds its step, and main lists
  // each change as a row of its own (#4549). `described` adds a second change to Home's.
  '  changed: (described) => flushSync(() => {',
  "    const text = 'Retitled Home and changed the banner.';",
  '    const home = window.state.site.homePageId;',
  "    window.homeKey = 'siteorigin/pages/' + home + '.json';",
  "    window.answers['project.aiTurnChanges'] = { state: 'found', entryId: 'h_live', runId: 'run_live', rows: [",
  "      { key: window.homeKey, kind: 'page', name: 'Home', change: 'changed', changes: [{ owner: 'Home', property: 'Title', change: 'changed', before: 'Home', after: 'Welcome home' }, ...(described ? [{ owner: 'Home', property: 'Description', change: 'changed', before: 'Old words', after: 'New words' }] : [])], target: { label: 'Home', pageId: home } },",
  "      { key: 'siteorigin/components/cmp_banner.json', kind: 'code', name: 'Banner', change: 'changed', changes: [{ owner: 'Banner', property: 'Code', change: 'changed' }], text: { before: 'one\\ntwo\\nthree\\n', after: 'one\\nTWO\\nthree\\nfour\\n' } }",
  '    ] };',
  '    const snap = useStore.getState().snapshot;',
  "    useStore.setState({ snapshot: { ...snap, revision: 2, history: { canUndo: true, canRedo: false, undoLabel: 'AI: Retitle Home', entries: [{ id: 'h_live', label: 'AI: Retitle Home', source: 'ai', time, revision: 2, applied: true, runId: 'run_live' }] } } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: 'c_r', kind: 'message', message: { ...useStore.getState().conversation.messages.at(-1), text, result: { status: 'completed', summary: text, changes: [{ label: 'Retitled Home', pageId: home }], validation: [], checks: [], canUndo: true } } });",
  "    applyAiEvent({ runId: 'run_live', conversationId: '', kind: 'status', status: 'completed', mode: 'edit' });",
  '  }),',
  // History moves on: a later edit (the turn is no longer its newest step), or one of the turn's changes undone on its
  // own, or kept.
  '  history: (entry, kept) => flushSync(() => {',
  '    const snap = useStore.getState().snapshot;',
  "    const entries = snap.history.entries.map((e) => (e.id === 'h_live' && kept ? { ...e, kept } : e));",
  '    useStore.setState({ snapshot: { ...snap, revision: snap.revision + 1, history: { ...snap.history, entries: entry ? [...entries, { time, revision: snap.revision + 1, applied: true, ...entry }] : entries } } });',
  '  }),',
  '  askToKeep: (on) => flushSync(() => useStore.setState({ settings: { ...useStore.getState().settings, ai: { ...useStore.getState().settings.ai, askToKeepChanges: on } } })),',
  '  modal: () => useStore.getState().modal,',
  '  chatMode: () => useStore.getState().chatMode,',
  '  scope: () => useStore.getState().chatContextEnabled.scope,',
  '  developerMode: () => flushSync(() => useStore.setState({ settings: { ...useStore.getState().settings, developerMode: true } })),',
  '  calls: (path) => window.calls.filter((c) => c[0] === path).map((c) => c[1]),',
  // The app's own question, as the dialog host shows it, and the answer given to it.
  '  confirming: () => getConfirm()?.title ?? null,',
  // What the question on screen gives focus back to once answered, by its name.
  "  confirmOpener: () => getConfirm()?.opener?.getAttribute('aria-label') ?? null,",
  '  confirmDetails: () => getConfirm()?.details?.map((d) => d.text) ?? null,',
  '  confirm: (ok) => getConfirm()?.resolve(ok),',
  '  confirms: () => pendingConfirms().length,',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  '  shown: () => useStore.getState().conversation?.id,',
  '  conv: () => useStore.getState().conversation,',
  // The conversations changed in the editor (a rename, a delete, a fork): the head reads the list again.
  '  edited: () => flushSync(() => useStore.setState({ conversationsEdited: useStore.getState().conversationsEdited + 1 })),',
  // History's fields as they change (#5173): its steps, and which turns' designs it keeps.
  '  historyAs: (h) => flushSync(() => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, history: { ...s.history, ...h } } }); }),',
  // A request waits its turn in another conversation (#5169).
  "  waitsElsewhere: () => flushSync(() => applyAiEvent({ runId: 'run_solo', conversationId: 'c_solo', kind: 'status', status: 'queued', mode: 'ask', position: 1 })),",
  '  title: () => useStore.getState().conversation?.title,',
  // Another conversation on screen, as opening it would show it (#5173).
  '  show: (conv) => flushSync(() => useStore.setState({ conversation: conv })),',
  // The request holding the app, as the run fields name it.
  '  appRun: () => useStore.getState().activeRunId,',
  // A request started from elsewhere (a live session guest) while the chat is idle.
  "  busy: () => flushSync(() => useStore.setState({ runStatus: 'running', activeRunId: 'run_guest', runConversationId: 'c_r' })),",
  '  idle: () => flushSync(() => useStore.setState({ runStatus: null, activeRunId: null, runConversationId: null })),',
  // Design Variations as asked for (#5175): the family and the branches it shows first.
  '  designVariations: () => useStore.getState().designVariations,',
  // Any of the store's fields, set and read as they are (#5430: drafts and what is attached to them).
  '  patch: (p) => flushSync(() => useStore.setState(p)),',
  '  state: (k) => useStore.getState()[k],',
  '};'
].join('\n');

/**
 * The preload bridge: every call answers a promise of nothing, but for what Chat asks the local server (and a pasted
 * picture's file path, which a screenshot has none of), and the perf bridge keeps what the editor sends it.
 */
const BRIDGE = `
  window.perfRecords = [];
  window.calls = [];
  window.builderPerf = { send: (record) => window.perfRecords.push(record) };
  const answers = { 'ai.undoTurn': { ok: true }, 'project.revertAiTurn': { ok: true, revision: 4 }, 'project.keepAiTurnChanges': { ok: true }, 'ai.localContext': { server: 'http://127.0.0.1:9/v1', reportedWindow: null }, 'ai.localModels': { ok: true, models: ['test-model'] }, 'ai.providers': ${PROVIDERS}, 'ai.newConversation': { id: 'c_new', title: 'New conversation', createdAt: '2026-11-24T00:00:00.000Z', messages: [] }, 'project.stagePastedImages': { ok: true, batch: 'b1', paths: ['/tmp/paste/Pasted image.png'] }, 'project.exportReviewSheet': { ok: true, path: '/tmp/review.html', message: 'Saved the review pages as one file.' }, 'ai.send': { ok: true, runId: 'run_next' }, 'ai.clearHistory': { id: 'c_clear', title: 'New conversation', createdAt: '2026-11-24T00:00:00.000Z', messages: [] }, 'ai.conversations': { active: { id: 'c_r', title: 'Renders', createdAt: '2026-11-24T00:00:00.000Z', messages: [] }, list: [{ id: 'c_r', title: 'Renders', createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z', prompts: ['Question 0'], replies: [] }], organization: { sections: [], inbox: [], pinned: [], archived: [] }, revision: 0 }, 'ai.saveGeneratedFile': { ok: true, path: '/tmp/seo.csv', message: 'Saved “seo.csv”.' }, 'ai.forkPoints': { latestMessageId: 'm_a19', replies: { m_a0: { available: false, reason: 'history-pruned' }, m_a1: { available: true } } }, 'ai.forkConversation': { id: 'c_fork', title: 'Coastal palette', named: true, createdAt: '2026-11-25T00:00:00.000Z', messages: [], lineage: { rootId: 'c_r', parentId: 'c_r', parentTitle: 'Renders', throughMessageId: 'm_a19', turnNumber: 20, ancestorIds: [] } }, 'ai.renameConversation': { id: 'c_r', title: 'Launch plan' } };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push([path, args]), path === 'on' ? () => {} : path === 'pathForFile' ? '' : Promise.resolve(path === 'ai.openConversation' ? structuredClone(window.liveConv) : answers[path]))
  });
  window.builder = any('');
  window.answers = answers;
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'chat-renders',
        enforce: 'pre',
        // Count the real composer separately from the log, without adding a counter to every edit in the app.
        transform(code, id) {
          if (!id.replaceAll('\\', '/').endsWith('/panels/chat/Composer.tsx')) return null;
          return code.replace(
            /(export function Composer\([\s\S]*?\) \{)/,
            '$1\nglobalThis.composerRenders = (globalThis.composerRenders ?? 0) + 1;'
          );
        },
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The chat panel did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('chat messages render only when they change (#974)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            // The `@` and `/` menus lie over the page, as in the app: in its flow, one closing as a press leaves the message
            // would move the button from under the pointer.
            body: `<!doctype html><meta charset="utf-8"><style>.mention-menu { position: fixed; top: 0; }</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    // A project as the editor has it open; made here, where the theme packs are loaded.
    await page.evaluate(
      (state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state),
      createStarterState('blank', 'Renders', false) as unknown
    );
    await page.locator('[data-message-id="m_live"]').waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const renders = () => page.evaluate<number>('so.renders()');
  const live = () => page.locator('[data-message-id="m_live"]').innerText();

  it('renders only the streaming message at each piece of a reply', async () => {
    expect(await page.locator('.chat-log [data-message-id]').count()).toBe(2 * TURNS + 2);
    // Each message rendered as the panel opened, so the counter counts.
    const before = await renders();
    expect(before).toBeGreaterThanOrEqual(2 * TURNS + 2);
    // One render per piece, of the message that changed: none of the 41 others.
    let at = 0;
    for (const [i, piece] of ['Here is', ' what I', ' found.'].entries()) {
      await page.evaluate(
        ([p, a]) =>
          (globalThis as unknown as { so: { stream(t: string, at?: number): void } }).so.stream(
            p as string,
            a === 0 ? undefined : (a as number)
          ),
        [piece, at]
      );
      at += piece.length;
      expect(await live()).toContain('Here is what I found.'.slice(0, at));
      expect((await renders()) - before).toBe(i + 1);
    }
  });

  it('updates the branch name and routing prompt on changes to them, without redrawing them for every word', async () => {
    await page.evaluate(`so.patch({snapshot:{...so.state('snapshot'),designOwner:'c_r'}});
      so.show({...so.conv(),title:'First',lineage:{parentId:'first',rootId:'first',parentTitle:'Parent'}});
      window.mountHosts()`);
    const title = page.locator('#selected-branch');
    expect(await title.textContent()).toBe('First');
    const draws = () => page.evaluate<{ branch: number; routing: number }>('window.draws');
    const before = await draws();
    expect(before.branch).toBeGreaterThan(0);
    expect(before.routing).toBeGreaterThan(0);
    await page.evaluate("so.stream('One'); so.stream(' two',3)");
    expect(await live()).toContain('One two');
    expect(await draws()).toEqual(before);
    await page.evaluate("so.show({...so.conv(),title:'Second'})");
    expect(await title.textContent()).toBe('Second');
    await page.evaluate("so.patch({runStatus:'awaiting-input'})");
    expect((await draws()).routing).toBeGreaterThan(before.routing);
  });

  it('updates each piece immediately without drawing the empty composer again', async () => {
    await page.evaluate("so.stream('One')");
    expect(await live()).toContain('One');
    const controls = () => page.evaluate<number>('window.composerRenders');
    const before = await controls();
    expect(before).toBeGreaterThan(0);
    const previous = await renders();
    await page.evaluate("so.stream(' two',3)");
    expect(await live()).toContain('One two');
    expect(await renders()).toBe(previous + 1);
    await page.evaluate("so.stream(' three',7)");
    expect(await live()).toContain('One two three');
    expect(await renders()).toBe(previous + 2);
    expect(await controls()).toBe(before);
    await page.evaluate('so.done()');
    expect(await controls()).toBeGreaterThan(before);
    expect(await live()).toContain('One two three');
  });

  it('uses the latest words with a draft and takes a replacement even when it starts over at the same length', async () => {
    await page.evaluate("so.stream('One')");
    await page.evaluate("so.stream(' two',3)");
    const controls = () => page.evaluate<number>('window.composerRenders');
    const before = await controls();
    await page.evaluate("so.stream('A reply')");
    expect(await live()).toContain('A reply');
    expect(await controls()).toBeGreaterThan(before);
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.fill('Can you explain?');
    const typing = await controls();
    await page.evaluate("so.stream(' follows',7)");
    expect(await live()).toContain('A reply follows');
    expect(await controls()).toBeGreaterThan(typing);
    expect(await box.inputValue()).toBe('Can you explain?');
    await box.fill('');
    const empty = await controls();
    await page.evaluate("so.stream(' here',15)");
    expect(await live()).toContain('A reply follows here');
    expect(await controls()).toBe(empty);
    expect(await page.evaluate("so.conv().messages.find(m=>m.id==='m_live').text")).toBe('A reply follows here');
  });

  it('renders and reads only the blocks of a streaming reply still coming in (#4306)', async () => {
    const counted = (name: string) =>
      page.evaluate<number, string>((n) => (globalThis as unknown as { so: { counted(n: string): number } }).so.counted(n), name);
    const stream = (piece: string, at: number) =>
      page.evaluate(
        ([p, a]) =>
          (globalThis as unknown as { so: { stream(t: string, at?: number): void } }).so.stream(
            p as string,
            a === 0 ? undefined : (a as number)
          ),
        [piece, at]
      );
    const finished = Array.from(
      { length: 12 },
      (_, i) => `Paragraph ${i} with **bold** words and a [link](https://example.com/${i}).\n\n`
    ).join('');
    await stream(finished, 0);
    let at = finished.length;
    const [blocks, parses, chars] = [
      await counted('chat.textBlockRenders'),
      await counted('chat.textParses'),
      await counted('chat.textParsedChars')
    ];
    const last = 'The last paragraph, still coming in.\n\nAnd one more after it';
    for (let i = 0; i < last.length; i += 6) {
      await stream(last.slice(i, i + 6), at);
      at += Math.min(6, last.length - i);
    }
    const pieces = Math.ceil(last.length / 6);
    expect(await live()).toContain('Paragraph 11 with bold words');
    expect(await live()).toContain(last);
    // Each piece draws the paragraph coming in and the one before it, which settles once the line after it is whole (one
    // more as a paragraph settles): never the eleven before them, which would be twelve or more a piece.
    const drawn = (await counted('chat.textBlockRenders')) - blocks;
    expect(drawn).toBeGreaterThanOrEqual(2 * pieces);
    expect(drawn).toBeLessThanOrEqual(2 * pieces + 2);
    // Each piece is read once, and only those two paragraphs of it.
    expect((await counted('chat.textParses')) - parses).toBe(pieces);
    expect((await counted('chat.textParsedChars')) - chars).toBeLessThan(pieces * 120);
    // Settling moved past the paragraph before once the line after it was whole: one more piece reads only the last two.
    const charsBefore = await counted('chat.textParsedChars');
    await stream('.', at);
    expect((await counted('chat.textParsedChars')) - charsBefore).toBe(
      'The last paragraph, still coming in.\n\nAnd one more after it.'.length
    );
    // The finished reply shows every paragraph, as the whole text reads.
    expect(await page.locator('[data-message-id="m_live"] .md > p').count()).toBe(14);
  });

  it('renders <br> tags in Markdown tables as line breaks without enabling raw HTML (#2849)', async () => {
    // Load the real Chat stylesheet so table white-space and pre-wrap rules match production.
    await page.addStyleTag({ content: readFileSync(resolve('src/renderer/src/panels/Chat.css'), 'utf8') });
    const reply = [
      '| Page<br>Name | Details |',
      '| --- | --- |',
      '| Visits | Le samedi, uniquement sur rendez-vous.<br>Les visites scolaires nécessitent un rendez-vous. |',
      '| Banner | en-hero.png<br/>“Studio banner.”<br />Ready |',
      '| Aligned | First <br> Second |',
      '| Unspaced | First<br>Second |',
      "| Code | `grep -F 'A  B' roster.txt` |",
      '| Literal | `<br>` and \\<br> and <b>plain</b> and <br title="A<br>B"> |',
      '',
      'First line<br>',
      'Second line'
    ].join('\n');
    await page.evaluate(
      ([summary]) => (globalThis as unknown as { so: { result(r: Record<string, unknown>): void } }).so.result({ summary }),
      [reply]
    );
    const turn = page.locator('[data-message-id="m_live"]');
    await turn.locator('table').waitFor();
    expect(await turn.locator('thead th').first().locator('br').count()).toBe(1);
    expect(await turn.locator('thead th').first().innerText()).toBe('Page\nName');
    const cells = turn.locator('tbody td');
    expect(await cells.nth(1).locator('br').count()).toBe(1);
    expect(await cells.nth(1).innerText()).toBe(
      'Le samedi, uniquement sur rendez-vous.\nLes visites scolaires nécessitent un rendez-vous.'
    );
    expect(await cells.nth(3).locator('br').count()).toBe(2);
    expect(await cells.nth(3).innerText()).toBe('en-hero.png\n“Studio banner.”\nReady');
    // Spaces around `<br>` in a table cell do not indent the second line under the shipped stylesheet.
    const aligned = await page.evaluate<{ leftDiff: number; lineDrop: number }>(`(() => {
      const td = document.querySelectorAll('[data-message-id="m_live"] tbody td')[5];
      const [first, , second] = Array.from(td.childNodes);
      const rect = (node) => {
        const range = document.createRange();
        const text = node.textContent ?? '';
        const start = text.search(/\\S/);
        range.setStart(node, start);
        range.setEnd(node, start + 1);
        return range.getBoundingClientRect();
      };
      const a = rect(first);
      const b = rect(second);
      return { leftDiff: Math.abs(a.left - b.left), lineDrop: b.top - a.top };
    })()`);
    expect(aligned.leftDiff).toBeLessThan(0.5);
    expect(aligned.lineDrop).toBeGreaterThan(0);
    expect(await cells.nth(5).innerText()).toBe('First\nSecond');
    expect(await cells.nth(7).innerText()).toBe('First\nSecond');
    // Inline code inside a table cell keeps significant spaces even with table white-space: normal. Short code is kept
    // whole on one line (`.whole`), and that must still preserve its spaces: `pre`, never `nowrap`.
    expect(await cells.nth(9).locator('code').innerText()).toBe("grep -F 'A  B' roster.txt");
    expect(await cells.nth(9).locator('code').getAttribute('class')).toBe('whole');
    expect(
      await page.evaluate<string>(
        `getComputedStyle(document.querySelectorAll('[data-message-id="m_live"] tbody td')[9].querySelector('code')).whiteSpace`
      )
    ).toBe('pre');
    expect(await cells.nth(11).locator('br').count()).toBe(0);
    expect(await cells.nth(11).locator('code').innerText()).toBe('<br>');
    expect(await cells.nth(11).locator('b').count()).toBe(0);
    expect(await cells.nth(11).innerText()).toBe('<br> and <br> and <b>plain</b> and <br title="A<br>B">');
    // Under white-space: pre-wrap, <br>\n breaks once, not twice.
    expect(await turn.locator('.reply-text p').locator('br').count()).toBe(1);
    expect(await turn.locator('.reply-text p').innerText()).toBe('First line\nSecond line');
  });

  it('keeps streamed backtick-wrapped <br> as literal code once its closing backtick arrives (#2849)', async () => {
    const stream = (piece: string, at: number) =>
      page.evaluate(
        ([p, a]) =>
          (globalThis as unknown as { so: { stream(t: string, at?: number): void } }).so.stream(
            p as string,
            a === 0 ? undefined : (a as number)
          ),
        [piece, at]
      );
    const cell = page.locator('[data-message-id="m_live"] tbody td').first();
    // Chunk 1: unclosed tag inside an open backtick stays literal with no break.
    const c1 = '| Tag |\n| --- |\n| `<br';
    await stream(c1, 0);
    await cell.waitFor();
    expect(await cell.locator('br').count()).toBe(0);
    expect(await cell.textContent()).toBe('`<br');
    // Chunk 2: closing `>` before the closing backtick briefly parses as a break while keeping the open backtick.
    const c2 = '>';
    await stream(c2, c1.length);
    expect(await cell.locator('br').count()).toBe(1);
    expect(await cell.textContent()).toBe('`');
    // Chunk 3: closing backtick reparses the whole cell into exact inline code with zero breaks and no stray backticks.
    await stream('` |', c1.length + c2.length);
    expect(await cell.locator('br').count()).toBe(0);
    // Short inline code is drawn kept whole (`class="whole"`, #3077).
    expect(await cell.innerHTML()).toBe('<code class="whole">&lt;br&gt;</code>');
  });

  it('says Stop stops only the capture while one is captured, and offers the captured edition’s review sheet on the card (#1984)', async () => {
    await page.evaluate('so.capturing()');
    // The run's changes are kept by now: Stop stops the capture, and undoes nothing.
    await page.getByRole('button', { name: 'Stop capture' }).waitFor();
    expect(await page.getByRole('button', { name: 'Stop and undo' }).count()).toBe(0);
    // Stop goes to this request, and undoes nothing.
    await page.getByRole('button', { name: 'Stop capture' }).click();
    expect(await page.evaluate('so.calls("ai.stop")')).toEqual([['run_live']]);
    await page.evaluate('so.captured()');
    const live = page.locator('[data-message-id="m_live"]');
    const save = live.getByRole('button', { name: 'Save HTML review sheet…' });
    await save.click();
    await expect.poll(() => page.evaluate('so.toasts()')).toContain('Saved the review pages as one file.');
    expect(await page.evaluate('so.calls("project.exportReviewSheet")')).toEqual([['2026-11-29T10-00-00Z-0a1b2c3d']]);
  });

  it('stops an edit and keeps its changes, or undoes them, each button saying which, and can still undo while it keeps (#6943)', async () => {
    await page.evaluate("so.editing('running')");
    const strip = page.locator('.run-strip[data-run-id="run_live"]');
    const keep = strip.getByRole('button', { name: 'Stop and keep' });
    const undo = strip.getByRole('button', { name: 'Stop and undo' });
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('And the footer');
    const steer = page.getByRole('button', { name: 'Steer', exact: true });
    expect(await steer.isDisabled()).toBe(false);
    for (const [button, says] of [
      [keep, 'Stops this request and keeps its changes so far. If they have errors or break the preview, they are undone.'],
      [undo, 'Stops this request and undoes its changes']
    ] as const) {
      await button.hover();
      await expect.poll(() => page.locator('[role="tooltip"]').last().textContent()).toBe(says);
    }
    await keep.click();
    expect(await page.evaluate("so.calls('ai.stop')")).toEqual([['run_live', 'keep']]);
    // Checking what it keeps: Stop and keep leaves, Stop and undo stays, and nothing more is added to the request.
    await page.evaluate("so.editing('validating', { keeping: true })");
    await keep.waitFor({ state: 'detached' });
    expect(await strip.locator('.run-phase').innerText()).toBe('Stopping and keeping changes');
    expect(await steer.isDisabled()).toBe(true);
    await undo.click();
    expect(await page.evaluate("so.calls('ai.stop')")).toEqual([['run_live', 'keep'], ['run_live']]);
    await page.evaluate("so.editing('stopping')");
    expect(await strip.locator('.run-phase').innerText()).toBe('Stopping and undoing changes');
    expect(await strip.getByRole('button').count()).toBe(0);
  });

  it('stops an edit in another conversation and keeps its changes, going back to it (#6943)', async () => {
    await page.evaluate("so.editing('running')");
    await page.evaluate('so.otherThread()');
    const strip = page.locator('.run-strip.elsewhere');
    const names = async () => (await strip.getByRole('button').allInnerTexts()).map((t) => t.trim());
    expect(await names()).toEqual(['Go to conversation', 'Stop and keep', 'Stop and undo']);
    await page.evaluate("so.editing('running', { keeping: true })");
    expect(await strip.locator('.run-phase').innerText()).toBe('Stopping in another conversation');
    expect(await names()).toEqual(['Go to conversation', 'Stop and undo']);
    await page.evaluate("so.editing('running')");
    await strip.getByRole('button', { name: 'Stop and keep' }).click();
    expect(await page.evaluate("so.calls('ai.stop')")).toEqual([['run_live', 'keep']]);
    await expect.poll(() => page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_r']]);
  });

  it('offers each file a turn made with its name, format, size and Save…, as an answer and on a card (#1926)', async () => {
    await page.evaluate('so.madeFile(false)');
    const live = page.locator('[data-message-id="m_live"]');
    const files = live.getByRole('list', { name: 'Files to save' });
    await files.waitFor();
    // A question that made a file reads as its answer, with the file offered under it.
    expect(await live.locator('.reply').count()).toBe(1);
    expect(await files.getByRole('listitem').innerText()).toMatch(/seo\.csv\s+CSV, 2 KB/);
    await live.getByRole('button', { name: 'Save seo.csv…' }).click();
    await expect.poll(() => page.evaluate('so.toasts()')).toContain('Saved “seo.csv”.');
    expect(await page.evaluate('so.calls("ai.saveGeneratedFile")')).toEqual([['c_r', 'gf_seo1', 'w']]);
    // An edit's card offers its file beside its change.
    await page.evaluate('so.madeFile(true)');
    await live.locator('.result-body').getByRole('button', { name: 'Save checklist.md…' }).waitFor();
    expect(await live.getByRole('list', { name: 'Files to save' }).getByRole('listitem').innerText()).toMatch(
      /checklist\.md\s+Markdown, 620 bytes/
    );
  });

  it('shows the components a turn changed before and after it on its card, beside Undo all (#3477)', async () => {
    const pic = await page.evaluate<string>(
      `(() => { const c = document.createElement('canvas'); c.width = 40; c.height = 20; return c.toDataURL('image/png'); })()`
    );
    await page.evaluate(`so.pictured(${JSON.stringify(pic)})`);
    const live = page.locator('[data-message-id="m_live"]');
    const pictures = live.getByRole('group', { name: 'Components before and after this turn' });
    await pictures.waitFor();
    expect(await pictures.getByRole('img', { name: 'Card before this turn' }).getAttribute('src')).toBe(pic);
    expect(await pictures.getByRole('img', { name: 'Card after this turn' }).getAttribute('src')).toBe(pic);
    expect(await live.getByRole('button', { name: /Undo all/ }).count()).toBe(1);
    expect(await page.evaluate('so.calls("project.aiTurnCaptures")')).toEqual([['h_live', 'w']]);
  });

  it('keeps copied changes readable without offering Undo or Keep on another design', async () => {
    await page.evaluate(`so.changed(); so.askToKeep(true); {
      const s = so.state('snapshot');
      so.patch({ snapshot: { ...s, designOwner: 'c_r', history: { ...s.history, entries: s.history.entries.map(e => ({ ...e, branch: 'c_parent' })) } } });
    }`);
    const live = page.locator('[data-message-id="m_live"]');
    const list = live.getByRole('group', { name: '2 changes' });
    await list.waitFor();
    expect(await live.getByRole('button', { name: /^(Undo|Keep)/ }).count()).toBe(0);
    expect(await list.getByText('Applied', { exact: true }).count()).toBe(0);
    expect(await list.getByRole('button', { name: 'Open Home' }).count()).toBe(1);
    // Home changed one thing, so its row says it ("Title: “Home” → “Welcome home”") with nothing more to open (#6772).
    expect(await list.getByRole('button', { name: /^Home / }).count()).toBe(0);
    expect(await list.getByRole('listitem').filter({ hasText: 'Welcome home' }).innerText()).toContain('Title: “Home” → “Welcome home”');
    // The original is no longer listed. No dead link.
    expect(await live.locator('[data-turn-original]').textContent()).toContain('another conversation');
    expect(await live.getByRole('button', { name: 'Open original chat' }).count()).toBe(0);
  });

  it('opens a change that changed several things to a line for each (#4549)', async () => {
    await page.evaluate('so.changed(true)');
    const list = page.locator('[data-message-id="m_live"]').getByRole('group', { name: '2 changes' });
    const home = list.getByRole('button', { name: /^Home Page changed/ });
    await home.waitFor();
    expect(await home.getAttribute('aria-expanded')).toBe('false');
    await home.click();
    expect(await home.getAttribute('aria-expanded')).toBe('true');
    expect(await list.getByRole('list', { name: 'What changed in Home' }).getByRole('listitem').allTextContents()).toEqual([
      'Title: “Home” → “Welcome home”',
      'Description: “Old words” → “New words”'
    ]);
    expect(errors).toEqual([]);
  });

  it('lists each change of a turn with its diff and counts, undoes one on its own, and asks to keep them when asked to (#4549)', async () => {
    await page.evaluate('so.changed()');
    const live = page.locator('[data-message-id="m_live"]');
    const list = live.getByRole('group', { name: '2 changes' });
    await list.waitFor();
    // The header counts the lines: one title changed, and one line of code changed and one added.
    const counts = list.locator('.turn-changes-head .turn-counts');
    expect(await counts.locator('[aria-hidden="true"]').textContent()).toBe('+3−2');
    expect(await counts.locator('.sr-only').textContent()).toBe('3 lines added, 2 lines taken out');
    // Home changed one thing only: its row says what, with nothing more to open (#6772). Banner's code opens to its lines.
    const homeRow = list.getByRole('listitem').filter({ hasText: 'Welcome home' });
    expect(await homeRow.innerText()).toContain('Title: “Home” → “Welcome home”');
    expect(await list.getByRole('button', { name: /^Home / }).count()).toBe(0);
    const banner = list.getByRole('button', { name: /^Banner Code component changed/ });
    expect(await banner.getAttribute('aria-expanded')).toBe('false');
    expect(await list.getByText('Applied', { exact: true }).count()).toBe(2);
    // Opened, a change shows what changed in it: its code line by line.
    await banner.click();
    expect(await banner.getAttribute('aria-expanded')).toBe('true');
    const code = list.getByRole('list', { name: 'Code changes in Banner' });
    expect(await code.getByRole('listitem').allTextContents()).toEqual([
      '−Taken out, line 2: 2two',
      '+Added, line 2: 2TWO',
      '+Added, line 4: 4four'
    ]);
    // Open goes to the page in the editor.
    expect(await list.getByRole('button', { name: 'Open Home' }).count()).toBe(1);
    expect(await list.getByRole('button', { name: 'Open Home' }).innerText()).toBe('Open');

    // The newest step's Undo all is History's own Undo; it sits once, in the card's row of actions (#6772).
    const foot = live.locator('.result-foot');
    expect(await live.getByRole('button', { name: 'Undo all' }).count()).toBe(1);
    await foot.getByRole('button', { name: 'Undo all' }).click();
    await expect.poll(() => page.evaluate('so.calls("ai.undoTurn")')).toEqual([['run_live']]);

    // Undo on one change takes back that change only, checked against History as it stands.
    await page.evaluate(`so.history({ id: 'h_later', label: 'Edit heading', source: 'manual' })`);
    await list.getByRole('button', { name: 'Undo Home' }).click();
    await expect
      .poll(() => page.evaluate('so.calls("project.revertAiTurn")'))
      .toEqual([['h_live', { revision: 3, history: '2:h_live,h_later' }, 'w', [await page.evaluate<string>('window.homeKey')]]]);
    // History reports it undone on its own: the row says so and offers nothing more, and the turn's other change stays.
    await page.evaluate(
      `so.history({ id: 'h_undo', label: 'Undo AI change: Home', source: 'manual', revertsItems: { runId: 'run_live', keys: [window.homeKey] } })`
    );
    await homeRow.getByText('Undone', { exact: true }).waitFor();
    expect(await homeRow.getByRole('button', { name: 'Undo Home' }).count()).toBe(0);
    expect(await list.getByRole('button', { name: 'Undo Banner' }).count()).toBe(1);

    // A change that can't go back on its own opens its review in History, of that change only.
    await page.evaluate(
      `window.answers['project.revertAiTurn'] = { ok: false, revision: 4, error: { code: 'CONFLICT', message: 'Undoing it on its own would also change Home.', recoverable: false } }`
    );
    await list.getByRole('button', { name: 'Undo Banner' }).click();
    await expect
      .poll(() => page.evaluate('so.modal()'))
      .toMatchObject({ kind: 'history', entryId: 'h_live', review: true, items: ['siteorigin/components/cmp_banner.json'] });

    // Asked to keep AI changes, the change not undone waits to be kept or undone, on every card at once.
    await page.evaluate('so.askToKeep(true)');
    expect(await list.getByRole('button', { name: 'Keep Banner' }).count()).toBe(1);
    expect(await foot.getByRole('button', { name: 'Keep all' }).count()).toBe(1);
    expect(await list.getByText('Applied', { exact: true }).count()).toBe(0);
    // One change keeps its own key; Keep all keeps whatever is not undone, in one write, as History stands on the card.
    await list.getByRole('button', { name: 'Keep Banner' }).click();
    await expect
      .poll(() => page.evaluate('so.calls("project.keepAiTurnChanges")'))
      .toEqual([['h_live', ['siteorigin/components/cmp_banner.json'], 'w', '3:h_live,h_later,h_undo']]);
    await foot.getByRole('button', { name: 'Keep all' }).click();
    await expect
      .poll(() => page.evaluate('so.calls("project.keepAiTurnChanges")'))
      .toEqual([
        ['h_live', ['siteorigin/components/cmp_banner.json'], 'w', '3:h_live,h_later,h_undo'],
        ['h_live', null, 'w', '3:h_live,h_later,h_undo']
      ]);
    await page.evaluate(`so.history(null, ['siteorigin/components/cmp_banner.json'])`);
    await list.getByText('Kept', { exact: true }).waitFor();
    expect(await live.getByRole('button', { name: /^Keep/ }).count()).toBe(0);
    // Off again, nothing waits: a change not kept reads as applied.
    await page.evaluate('so.askToKeep(false)');
    expect(await list.getByText('Kept', { exact: true }).count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it('offers to connect AI, not a bare Send, for a handed request waiting on no AI provider (#5245)', async () => {
    await page.evaluate('so.idle()');
    await page.evaluate('so.unconfigure()');
    await page.evaluate('so.hand()');
    const strip = page.locator('.held-request');
    await strip.getByText('Waiting to send: Build a card').waitFor();
    expect(await strip.getByRole('button', { name: 'Send', exact: true }).count()).toBe(0);
    await strip.getByRole('button', { name: 'Connect AI to send' }).click();
    expect(await page.evaluate('so.modal()')).toEqual({ kind: 'settings', tab: 'ai' });
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
  });

  it('keeps Send on a handed request held while the AI is set up (#5245)', async () => {
    await page.evaluate('so.idle()');
    await page.evaluate('so.hand(true)');
    const strip = page.locator('.held-request');
    await strip.getByText('Waiting to send: Build a card').waitFor();
    expect(await strip.getByRole('button', { name: 'Connect AI to send' }).count()).toBe(0);
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    await strip.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => page.evaluate("so.calls('ai.send')")).toHaveLength(1);
    expect(await page.evaluate('so.modal()')).toBeNull();
  });

  it('keeps a question read-only if edit access returns while it is being written', async () => {
    await page.evaluate(
      `so.done(); so.patch({chatMode:'edit', snapshot: { ...so.state('snapshot'), readOnly: {reason: 'Open in another window.', canUnlock: true} } })`
    );
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await page.getByText('Ask only', { exact: true }).waitFor();
    expect(await page.locator('.composer-mode').count()).toBe(0);
    expect(await page.locator('.chat').innerText()).toContain('New messages aren’t saved');
    await box.fill('Why is the footer shared?');
    await page.evaluate("so.patch({snapshot: {...so.state('snapshot'), readOnly: null}})");
    await page.locator('.composer-mode.ask').waitFor();
    await box.press('Enter');
    await expect.poll(() => page.evaluate("so.calls('ai.send')[0]?.[1].mode")).toBe('ask');
  });

  it('keeps the transcript visible but explains why the composer is unavailable without the theme', async () => {
    await page.evaluate(`so.done(); so.patch({snapshot: { ...so.state('snapshot'), readOnly: {reason: 'Missing theme.'} } })`);
    await page.getByText('AI requests unavailable. Missing theme.').waitFor();
    expect(await page.locator('.composer').count()).toBe(0);
    expect(await page.locator('.chat').innerText()).toContain('And the last one?');
  });

  it('renders no message while the composer is typed in', async () => {
    await page.evaluate('so.done()');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.click();
    const before = await renders();
    await box.pressSequentially('Which pages need images?');
    expect(await box.inputValue()).toBe('Which pages need images?');
    expect(await page.evaluate<string>('so.draft()')).toBe('Which pages need images?');
    expect((await renders()) - before).toBe(0);
  });

  it('hands Undo to the project from a composer the editor emptied, and keeps it with the text the author emptied (#2758)', async () => {
    await page.evaluate('so.done()');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    const mark = () => box.getAttribute('data-empty-history');
    // Nothing typed yet: no draft to undo.
    expect(await mark()).toBe('project');
    await box.click();
    await box.pressSequentially('ab');
    expect(await mark()).toBeNull();
    // Emptied by the author: Undo and Redo stay with the text (Redo brings the draft back).
    await box.press('Backspace');
    await box.press('Backspace');
    expect(await box.inputValue()).toBe('');
    expect(await mark()).toBeNull();
    // Sent with Enter: the composer clears, keeps focus, and Undo is the project's again.
    await box.pressSequentially('Make the hero blue');
    await box.press('Enter');
    await expect.poll(() => page.evaluate<number>("so.calls('ai.send').length")).toBe(1);
    await expect.poll(() => box.inputValue()).toBe('');
    expect(await page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? null")).toBe('Message');
    expect(await mark()).toBe('project');
  });

  it('grows the composer as text is added and shrinks it as text goes, measuring it afresh only once it has grown', async () => {
    await page.evaluate('so.done()');
    // The composer's own sizing rules (the bundle leaves the stylesheets out).
    await page.addStyleTag({
      content:
        '.composer textarea { display: block; box-sizing: border-box; width: 320px; min-height: 56px; max-height: 240px; overflow-y: auto; padding: 10px 12px 4px; border: 0; font: 14px/1.45 sans-serif; resize: none; }'
    });
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.click();
    await box.pressSequentially('A');
    type Box = { getBoundingClientRect(): { height: number }; scrollHeight: number; clientHeight: number };
    const size = () =>
      box.evaluate((el) => {
        const ta = el as unknown as Box;
        return { height: ta.getBoundingClientRect().height, fits: ta.scrollHeight <= ta.clientHeight };
      });
    const one = await size();
    expect(one.fits).toBe(true);
    // Each time the box's size is set (a reset to measure it is one more), while it is at its least height: text added
    // or taken away there leaves it as it is.
    await page.evaluate(
      "window.styleSets = 0; new MutationObserver((r) => (window.styleSets += r.length)).observe(document.querySelector('.composer textarea'), { attributes: true, attributeFilter: ['style'] })"
    );
    await box.pressSequentially(' short line');
    for (let i = 0; i < 5; i++) await box.press('Backspace');
    expect(await page.evaluate<number>('styleSets')).toBe(0);
    expect(await size()).toEqual(one);
    // Lines added grow it to fit, up to its cap, and then it scrolls.
    // Typed key by key, so the box is measured as each line wraps: slow on a busy machine.
    await box.pressSequentially(' and then a good deal more, which wraps onto the lines below it in a box this narrow.', {
      timeout: 20_000
    });
    const grownText = await box.inputValue();
    const grown = await size();
    expect(grown.height).toBeGreaterThan(one.height);
    expect(grown.fits).toBe(true);
    await box.fill(`${grownText}${' And more again, line after line.'.repeat(40)}`);
    expect(await size()).toEqual({ height: 240, fits: false });
    // Text taken away gives the room back, and text replaced by less (typed over a selection) does too.
    await box.fill(grownText);
    expect(await size()).toEqual(grown);
    await box.selectText();
    await box.pressSequentially('A');
    expect(await size()).toEqual(one);
    expect(await page.evaluate<string>('so.draft()')).toBe('A');
  });

  it('shows another thread’s request as running elsewhere, stopped and answered by going back to its thread (#1124, #1125)', async () => {
    expect(await page.locator('.run-strip').getAttribute('data-run-id')).toBe('run_live');
    // In its own thread it is stopped by its ID: a request that ended meanwhile is not followed by another being stopped.
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    expect(await page.evaluate("so.calls('ai.stop')")).toEqual([['run_live']]);
    await page.evaluate('so.elsewhere()');
    // The note says where the request is and that it waits for an answer; this thread has no answer box of its own.
    const strip = page.locator('.run-strip.elsewhere');
    expect(await strip.innerText()).toContain('The AI needs your answer in another conversation');
    expect(await page.locator('.run-strip[data-run-id]').count()).toBe(0);
    expect(await page.getByRole('textbox', { name: 'Your answer', exact: true }).count()).toBe(0);
    expect(await page.locator('.chat-log').getAttribute('aria-busy')).not.toBe('true');
    // It holds the app, yet a message here can go: main starts it beside the request, or queues it in turn (#5169).
    // Only a genuinely empty conversation has nothing to leave behind.
    expect(await page.getByRole('button', { name: 'New conversation' }).isDisabled()).toBe(true);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Next, the footer');
    expect(await page.getByRole('button', { name: /^Send/ }).isDisabled()).toBe(false);
    // Other conversations can be read meanwhile, or started with this draft kept in the switcher.
    expect(await page.getByRole('button', { name: /Conversations and branches/ }).isDisabled()).toBe(false);
    expect(await page.getByRole('button', { name: 'New conversation' }).isEnabled()).toBe(true);
    // Answer goes back to the thread that asked, to its question and the answer box; the message written in the other
    // thread stays there.
    await strip.getByRole('button', { name: 'Answer' }).click();
    await expect.poll(() => page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_r']]);
    const answer = page.getByRole('textbox', { name: 'Your answer', exact: true });
    await answer.waitFor();
    expect(await page.locator('.question-card').innerText()).toContain('Which page should it go on?');
    await page.waitForFunction("document.activeElement?.getAttribute('aria-label') === 'Your answer'");
    expect(await page.locator('.run-strip.elsewhere').count()).toBe(0);
    expect(await page.evaluate("so.draft('c_other')")).toBe('Next, the footer');
    // Stop, from another thread again, stops that request by its ID and goes back to it too.
    await page.evaluate('so.elsewhere()');
    await page.locator('.run-strip.elsewhere').getByRole('button', { name: /Stop/ }).click();
    expect(await page.evaluate("so.calls('ai.stop')")).toEqual([['run_live'], ['run_live']]);
    await expect.poll(() => page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_r'], ['c_r']]);
    await page.locator('.run-strip[data-run-id="run_live"]').waitFor();
  });

  it('keeps what was typed to each waiting question while another thread’s question is answered (#5169)', async () => {
    await page.evaluate('so.ask()');
    const answer = page.getByRole('textbox', { name: 'Your answer', exact: true });
    await answer.fill('The home page');
    await page.evaluate('so.secondQuestion()');
    await expect.poll(() => answer.inputValue()).toBe('');
    await answer.fill('Blue');
    await page.evaluate('so.firstAgain()');
    await expect.poll(() => answer.inputValue()).toBe('The home page');
    await page.evaluate('so.secondQuestion()');
    await expect.poll(() => answer.inputValue()).toBe('Blue');
    // Text erased stays erased: emptied in both, nothing comes back to either.
    await answer.fill('');
    await page.evaluate('so.firstAgain()');
    await expect.poll(() => answer.inputValue()).toBe('The home page');
    await answer.fill('');
    await page.evaluate('so.secondQuestion()');
    await answer.fill('Green');
    await page.evaluate('so.firstAgain()');
    await expect.poll(() => answer.inputValue()).toBe('');
  });

  it('shows a question waiting in another thread before the edit holding the app, and answers it there (#5169)', async () => {
    await page.evaluate('so.besideEdit()');
    const strip = page.locator('.run-strip.elsewhere');
    // The edit holds the app, but the question waits on the author: that is what the strip says and goes back to.
    expect(await page.evaluate('so.appRun()')).toBe('run_edit');
    expect(await strip.getAttribute('data-elsewhere-run-id')).toBe('run_live');
    expect(await strip.innerText()).toContain('The AI needs your answer in another conversation');
    // Said in a live region of its own, which nothing else the chat says replaces.
    const note = page.getByTestId('elsewhere-question-note');
    expect(await note.textContent()).toBe('The AI needs your answer in another conversation.');
    expect([await note.getAttribute('role'), await note.getAttribute('aria-live')]).toEqual(['status', 'polite']);
    await strip.getByRole('button', { name: 'Answer' }).click();
    await expect.poll(() => page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_r']]);
    // A second question while the first still waits is said too, in other words, though the strip keeps the first.
    await page.evaluate('so.anotherAsks()');
    expect(await note.textContent()).toBe('Another conversation needs your answer.');
    expect(await strip.getAttribute('data-elsewhere-run-id')).toBe('run_live');
    // Once none waits, nothing stays said.
    await page.evaluate('so.noneAsks()');
    expect(await note.textContent()).toBe('');
  });

  it('shows a request waiting its turn here with its place in line, cancelled before it starts and never steered (#5169)', async () => {
    await page.evaluate('so.waitsTurn(2)');
    const strip = page.locator('.run-strip[data-run-id="run_live"]');
    expect(await strip.locator('.run-phase').innerText()).toBe('Queued, 2nd in line');
    // Nothing goes into it yet: a message written now is queued to go after it.
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('And the footer');
    expect(await page.getByRole('button', { name: 'Steer', exact: true }).isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Queue', exact: true }).isDisabled()).toBe(false);
    // Moved up, it says so.
    await page.evaluate('so.waitsTurn(1)');
    expect(await strip.locator('.run-phase').innerText()).toBe('Queued, next');
    // Cancel ends it by its ID, before it starts.
    await strip.getByRole('button', { name: /^Cancel/ }).click();
    expect(await page.evaluate("so.calls('ai.stop')")).toEqual([['run_live']]);
  });

  it('starts a new chat with /new and keeps the previous thread free of command text', async () => {
    await page.evaluate('so.done()');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.fill('/new');
    expect(await page.getByRole('button', { name: 'Send', exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: 'Run /new' }).click();
    await page.waitForFunction("so.shown() === 'c_new'");
    expect(await page.evaluate("so.draft('c_r')")).toBe('');
    expect(await page.evaluate("so.calls('ai.newConversation')")).toEqual([[]]);
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    expect(await page.evaluate('so.confirming()')).toBeNull();
    expect(await box.inputValue()).toBe('');
  });

  it('never sends `/clear` to the AI: it starts a new conversation once confirmed, and says why while a request runs (#1356)', async () => {
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    // While the request runs, nothing is cleared or asked, and the chat says why; the text stays in the box.
    await box.fill('/clear');
    await box.press('Enter');
    expect(await page.evaluate('so.confirming()')).toBeNull();
    expect(await page.evaluate<string[]>('so.toasts()')).toContainEqual(expect.stringContaining('once the AI finishes'));
    expect(await page.evaluate("so.draft('c_r')")).toBe('/clear');
    await page.evaluate('so.done()');
    // Cancelled: the chat and the box are as they were. A second Enter while it is asked asks nothing more.
    await box.press('Enter');
    await page.waitForFunction('so.confirming() !== null');
    await box.press('Enter');
    expect(await page.evaluate('so.confirms()')).toBe(1);
    await page.evaluate('so.confirm(false)');
    await page.waitForFunction('so.confirming() === null');
    expect(await page.evaluate('so.shown()')).toBe('c_r');
    expect(await page.evaluate("so.draft('c_r')")).toBe('/clear');
    // Confirmed after a request started while it was asked: nothing is cleared, and the chat says why.
    await box.press('Enter');
    await page.waitForFunction('so.confirming() !== null');
    const toasts = (await page.evaluate<string[]>('so.toasts()')).length;
    await page.evaluate('so.busy()');
    await page.evaluate('so.confirm(true)');
    await page.waitForFunction(`so.toasts().length > ${toasts}`);
    expect((await page.evaluate<string[]>('so.toasts()')).at(-1)).toContain('once the AI finishes');
    expect(await page.evaluate('so.shown()')).toBe('c_r');
    expect(await page.evaluate("so.calls('ai.newConversation')")).toEqual([]);
    expect(await page.evaluate("so.draft('c_r')")).toBe('/clear');
    await page.evaluate('so.idle()');
    // Confirmed, from the Run button: a new conversation, with the earlier one left without the command as its draft.
    await page.getByRole('button', { name: 'Run /clear', exact: true }).click();
    await page.waitForFunction('so.confirming() !== null');
    await page.evaluate('so.confirm(true)');
    await page.waitForFunction("so.shown() === 'c_new'");
    expect(await page.evaluate("so.draft('c_r')")).toBe('');
    expect(await page.evaluate("so.calls('ai.newConversation')")).toEqual([[]]);
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    expect(await page.locator('[data-message-id]').count()).toBe(0);
    // Nothing sent yet in the new one: the chat says there is nothing to clear.
    await box.fill(' /clear ');
    await box.press('Enter');
    expect(await page.evaluate<string[]>('so.toasts()')).toContainEqual(expect.stringContaining('already empty'));
    expect(await page.evaluate('so.confirming()')).toBeNull();
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
  });

  it('offers mentions and commands without saving a stray prefix, sending or losing typed text', async () => {
    const shortcuts = page.locator('.composer-shortcuts');
    expect(await shortcuts.count()).toBe(0);
    await page.evaluate('so.done()');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    const mention = shortcuts.getByRole('button', { name: '@ Mention' });
    const commands = shortcuts.getByRole('button', { name: '/ Commands' });
    await mention.click();
    await page.getByRole('listbox', { name: /^Mention a page/ }).waitFor();
    expect(await box.inputValue()).toBe('@');
    expect(await page.evaluate('so.draft()')).toBe('');
    await page.keyboard.press('Escape');
    expect(await box.inputValue()).toBe('');
    expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('Message');
    await commands.click();
    await page.getByRole('listbox', { name: 'Chat commands' }).waitFor();
    expect(await box.inputValue()).toBe('/');
    expect(await page.evaluate('so.draft()')).toBe('');
    await box.blur();
    expect(await box.inputValue()).toBe('');
    await commands.press('Enter');
    await page.keyboard.type('fi');
    await page.keyboard.press('Tab');
    expect(await page.evaluate('so.draft()')).toBe('/find');
    expect(await shortcuts.count()).toBe(0);
    await box.fill('');
    await mention.click();
    await page.keyboard.press('Enter');
    expect(await page.evaluate('so.draft()')).toContain('Home');
    expect(await page.locator('.composer-marks mark').count()).toBe(1);
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
  });

  it('offers the guide and the chat switcher from the first message without creating a draft or calling the model', async () => {
    await page.evaluate(
      "so.done(); so.show({ id: 'c_new', title: 'New conversation', createdAt: '2026-11-24T00:00:00.000Z', messages: [] })"
    );
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    const menu = page.getByRole('listbox', { name: 'Chat commands' });
    await page.getByRole('button', { name: '/ Commands' }).click();
    expect(await menu.locator('.slash-name').allTextContents()).toEqual(['/guide', '/chats']);
    await box.press('Enter');
    const guide = page.getByRole('dialog', { name: 'Chat guide' });
    await guide.waitFor();
    await page.keyboard.press('Escape');
    await guide.waitFor({ state: 'detached' });
    await page.waitForFunction("document.activeElement?.getAttribute('aria-label') === 'Message'");
    expect(await box.inputValue()).toBe('');
    await box.fill('/chats');
    await box.press('Enter');
    await page.getByRole('tree', { name: 'Conversations and branches' }).waitFor();
    await page.keyboard.press('Escape');
    expect(await box.inputValue()).toBe('');
    expect(await page.evaluate("so.draft('c_new')")).toBe('');
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    expect(await page.evaluate("so.calls('ai.newConversation')")).toEqual([]);
  });

  it('opens a menu of commands on `/`, worked from the keys while the cursor stays in the message (#4542)', async () => {
    await page.evaluate('so.done()');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    const menu = page.getByRole('listbox', { name: 'Chat commands' });
    const selected = () => menu.getByRole('option', { selected: true }).locator('.slash-name').textContent();
    await box.pressSequentially('/');
    expect(await menu.getByRole('option').allTextContents()).toEqual([
      '/newStart a new conversation and keep this one',
      '/findSearch this conversation',
      '/guideSee what chat can change',
      '/chatsOpen conversations, branches and drafts',
      '/exportCopy the chat as Markdown',
      '/branchBranch from the last finished reply, with an optional name'
    ]);
    expect(await selected()).toBe('/new');
    expect(await box.getAttribute('aria-activedescendant')).toBe(await menu.getByRole('option').first().getAttribute('id'));
    // The arrows wrap both ways.
    await box.press('ArrowUp');
    expect(await selected()).toBe('/branch');
    await box.press('ArrowDown');
    await box.press('ArrowDown');
    expect(await selected()).toBe('/find');
    expect(await box.getAttribute('aria-activedescendant')).toBe(await menu.getByRole('option').nth(1).getAttribute('id'));
    await box.press('ArrowUp');
    expect(await selected()).toBe('/new');
    // A menu typed afresh starts at its first row, whatever the last one was on.
    await box.press('ArrowUp');
    await box.press('Backspace');
    await box.pressSequentially('/');
    expect(await selected()).toBe('/new');
    await box.press('ArrowDown');
    // Tab writes the name in and puts the menu away, running nothing.
    await box.press('Tab');
    expect(await box.inputValue()).toBe('/find');
    expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('Message');
    expect(await menu.count()).toBe(0);
    expect(await page.locator('.chat-find').count()).toBe(0);
    // Escape puts it away for as long as the command is being typed; a fresh `/` brings it back.
    await box.fill('/');
    await box.fill('');
    await box.pressSequentially('/e');
    expect(await menu.getByRole('option').count()).toBe(1);
    await box.press('Escape');
    expect(await menu.count()).toBe(0);
    await box.pressSequentially('x');
    expect(await menu.count()).toBe(0);
    // Other words in its place are offered again.
    await box.fill('/f');
    await menu.waitFor();
    await box.fill('');
    await box.pressSequentially('/');
    await menu.waitFor();
    // Nothing but the start of a command's name offers it.
    await box.fill('/help');
    expect(await menu.count()).toBe(0);
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
  });

  const loadChatStyles = async () => {
    // Named whole, so test:changed sees which stylesheets this reads.
    const sheets = [
      'src/renderer/src/styles/tokens.css',
      'src/renderer/src/styles/reset.css',
      'src/renderer/src/styles/primitives.css',
      'src/renderer/src/styles/layout.css',
      'src/renderer/src/panels/Chat.css'
    ].map((f) => readFileSync(resolve(f), 'utf8'));
    const layers = /^@layer [\w, ]+;$/m.exec(readFileSync(resolve('src/renderer/src/styles/index.css'), 'utf8'))?.[0] ?? '';
    await page.addStyleTag({ content: [layers, ...sheets].join('\n') });
  };

  for (const width of [260, 300])
    it(`keeps a paused edit's two stops whole under its words in a ${width}px chat (#6943)`, async () => {
      await loadChatStyles();
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate("so.ask(); so.editing('awaiting-input')");
      const strip = page.locator('.run-strip.asking');
      await strip.waitFor();
      type Side = { left: number; right: number; top: number; bottom: number; cut: boolean };
      const at = await page.evaluate<{ strip: number; phase: Side; keep: Side; undo: Side }>(`(() => {
        const el = document.querySelector('.run-strip.asking');
        const box = (s) => {
          const n = el.querySelector(s);
          const b = n.getBoundingClientRect();
          return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, cut: n.scrollWidth > n.clientWidth + 0.5 };
        };
        return { strip: el.getBoundingClientRect().right, phase: box('.run-phase'), keep: box('.run-keep'), undo: box('.run-stop') };
      })()`);
      expect(await strip.locator('.run-phase').innerText()).toBe('Paused');
      expect(at.phase.cut).toBe(false);
      for (const stop of [at.keep, at.undo]) {
        expect(stop.cut).toBe(false);
        expect(stop.right).toBeLessThanOrEqual(at.strip + 0.5);
        expect(stop.top).toBeGreaterThanOrEqual(at.phase.bottom - 0.5);
      }
    });

  // What each command does wraps in its column at the chat's narrowest rather than being cut short (#5432): the menu is
  // as wide as the composer, a little under the chat panel's 300px least and 320px default.
  for (const width of [260, 300])
    it(`shows what every command does in full in a ${width}px command menu (#5432)`, async () => {
      await loadChatStyles();
      // The menu lies over the page as wide as the window here (above), so the window is the composer's width.
      await page.setViewportSize({ width, height: 800 });
      // Include a branch so Compare is available too.
      await page.evaluate(`so.done(); {
        const current = window.answers['ai.conversations'];
        const branch = {...current.list[0], ...window.answers['ai.forkConversation']};
        window.answers['ai.conversations'] = {...current, list: [...current.list, branch]};
        so.edited();
      }`);
      await page.locator('[data-branch-count="1"]').waitFor({ state: 'attached' });
      await page.getByRole('textbox', { name: 'Message', exact: true }).pressSequentially('/');
      await page.getByRole('listbox', { name: 'Chat commands' }).waitFor();
      const rows = await page.evaluate<Array<{ text: string; cut: boolean; inside: boolean; lines: number }>>(`(() =>
        [...document.querySelectorAll('.slash-menu [role="option"]')].map((o) => {
          const hint = o.querySelector('.hint');
          const row = o.getBoundingClientRect();
          const name = o.querySelector('.slash-name').getBoundingClientRect();
          const b = hint.getBoundingClientRect();
          return {
            text: hint.textContent,
            cut: hint.scrollWidth > hint.clientWidth + 0.5 || hint.scrollHeight > hint.clientHeight + 0.5,
            inside: b.left >= name.right - 0.5 && b.right <= row.right + 0.5 && b.bottom <= row.bottom + 0.5,
            lines: Math.round(b.height / parseFloat(getComputedStyle(hint).lineHeight))
          };
        }))()`);
      expect(rows.map((r) => r.text)).toEqual([
        'Start a new conversation and keep this one',
        'Search this conversation',
        'See what chat can change',
        'Open conversations, branches and drafts',
        'Copy the chat as Markdown',
        'Compare this conversation’s variations side by side',
        'Branch from the last finished reply, with an optional name'
      ]);
      expect(rows.filter((r) => r.cut || !r.inside)).toEqual([]);
      // The long ones take more lines rather than losing their ends.
      expect(rows.at(-1)!.lines).toBeGreaterThan(1);
    });

  it('runs `/find` and `/export` in the editor, from the menu, Enter or Run, and never asks the AI (#4542)', async () => {
    await page.evaluate('so.done()');
    await page.evaluate(
      "window.copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => (window.copied.push(t), Promise.resolve()) } })"
    );
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    // Picked from the menu by a click.
    await box.pressSequentially('/f');
    await page.getByRole('option', { name: /\/find/ }).click();
    await page.getByRole('textbox', { name: 'Find in this conversation' }).waitFor();
    await page.waitForFunction("document.activeElement?.getAttribute('aria-label') === 'Find in this conversation'");
    expect(await page.evaluate("so.draft('c_r')")).toBe('');
    expect(await page.evaluate<string[]>('so.toasts()')).toContain('Opened search for this conversation.');
    // Closing Find gives the message back its focus.
    await page.keyboard.press('Escape');
    await page.waitForFunction("document.activeElement?.getAttribute('aria-label') === 'Message'");
    // Highlighted in the menu and run with Enter, from only part of its name.
    await box.pressSequentially('/ex');
    await box.press('Enter');
    await page.waitForFunction("window.copied.length === 1 && so.draft('c_r') === ''");
    expect(await page.evaluate<string>('window.copied[0]')).toContain('Question 0');
    expect(await page.evaluate<string[]>('so.toasts()')).toContain('Copied the conversation as Markdown.');
    // The whole command, sent with the button.
    await box.fill(' /export ');
    await page.getByRole('button', { name: 'Run /export', exact: true }).click();
    await page.waitForFunction("window.copied.length === 2 && so.draft('c_r') === ''");
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    // Enter with no menu open runs it too.
    await box.fill(' /export ');
    await box.press('Enter');
    await page.waitForFunction("window.copied.length === 3 && so.draft('c_r') === ''");
    // What is written while a copy is still on its way stays.
    await page.evaluate(
      "Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => new Promise((done) => (window.finishCopy = done)) } })"
    );
    await box.fill('/export');
    await box.press('Enter');
    await page.waitForFunction('!!window.finishCopy');
    await box.fill('/export ');
    const copies = (await page.evaluate<string[]>('so.toasts()')).length;
    await page.evaluate('window.finishCopy()');
    await page.waitForFunction(`so.toasts().length >= ${copies}`);
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    expect(await page.evaluate("so.draft('c_r')")).toBe('/export ');
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    // A command word followed by prose is an ordinary message.
    await box.fill('/export these notes');
    expect(await page.getByRole('listbox', { name: 'Chat commands' }).count()).toBe(0);
    await box.press('Enter');
    await page.waitForFunction("so.calls('ai.send').length === 1");
    expect(JSON.stringify(await page.evaluate("so.calls('ai.send')"))).toContain('/export these notes');
    expect(await page.evaluate('window.copied.length')).toBe(3);
  });

  it('runs a command while a request goes on rather than queueing it, and keeps it when it can’t run (#4542)', async () => {
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.fill('/find');
    await page.getByRole('button', { name: 'Run /find' }).click();
    await page.getByRole('textbox', { name: 'Find in this conversation' }).waitFor();
    expect(await page.evaluate('so.queued()')).toBeNull();
    // A clipboard that refuses leaves the command to try again.
    await page.evaluate("Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) } })");
    await box.fill('/export');
    await box.press('Enter');
    await page.waitForFunction("so.toasts().includes('Could not copy the conversation. Try again.')");
    expect(await page.evaluate("so.draft('c_r')")).toBe('/export');
    expect(await page.evaluate('so.queued()')).toBeNull();
    // While the AI waits on a question, `/` starts an answer and offers no menu.
    await page.evaluate('so.ask()');
    const answer = page.getByRole('textbox', { name: 'Your answer', exact: true });
    await answer.fill('/');
    expect(await page.getByRole('listbox', { name: 'Chat commands' }).count()).toBe(0);
    await answer.press('Enter');
    await page.waitForFunction("so.calls('ai.answer').length === 1");
    expect(await page.evaluate("so.calls('ai.answer')")).toEqual([['run_live', 'q1', '/']]);
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
  });

  it('runs a command typed where an answer goes, and never answers with it (#4542)', async () => {
    await page.evaluate('so.ask()');
    const answer = page.getByRole('textbox', { name: 'Your answer', exact: true });
    for (const press of [() => answer.press('Enter'), () => page.getByRole('button', { name: 'Run /find' }).click()]) {
      await answer.fill('/find');
      await press();
      await page.getByRole('textbox', { name: 'Find in this conversation' }).waitFor();
      expect(await answer.inputValue()).toBe('');
      await page.getByRole('button', { name: 'Close find' }).click();
    }
    expect(await page.evaluate("so.calls('ai.answer')")).toEqual([]);
  });

  /** The page's globals, read inside `page.evaluate` (the tests compile without the DOM's types; a type is erased). */
  type PageElement = { getAttribute(name: string): string | null };
  type PageGlobals = { document: { querySelector(s: string): PageElement | null; activeElement: PageElement | null } };

  describe('branches (#5173)', () => {
    const FORK = {
      id: 'c_fork',
      title: 'Coastal palette',
      named: true,
      createdAt: '2026-11-25T00:00:00.000Z',
      messages: [],
      lineage: { rootId: 'c_r', parentId: 'c_r', parentTitle: 'Renders', throughMessageId: 'm_a19', turnNumber: 20, ancestorIds: [] }
    };
    const row = (id: string, title: string, at: string, lineage?: object, extra: object = {}) => ({
      id,
      title,
      createdAt: at,
      updatedAt: at,
      prompts: [],
      replies: [],
      changes: [],
      ...(lineage ? { lineage } : {}),
      ...extra
    });
    /** The project's conversations: Renders, forked into Coastal, which was forked into Bold; Solo stands alone. */
    const LIST = [
      row('c_r', 'Renders', '2026-11-24T00:00:00.000Z'),
      row(
        'c_a',
        'Coastal',
        '2026-11-25T00:00:00.000Z',
        { rootId: 'c_r', parentId: 'c_r', parentTitle: 'Renders', throughMessageId: 'm_a1', turnNumber: 2, ancestorIds: [] },
        {
          design: {
            colors: [{ id: 'primary', value: '#0a7ea4', changed: true }],
            fonts: ['Georgia'],
            counts: { color: 2, typography: 1, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 }
          }
        }
      ),
      row('c_b', 'Bold', '2026-11-26T00:00:00.000Z', {
        rootId: 'c_r',
        parentId: 'c_a',
        parentTitle: 'Coastal',
        throughMessageId: 'm_x',
        turnNumber: 1,
        ancestorIds: ['c_r']
      }),
      row('c_solo', 'Solo', '2026-11-23T00:00:00.000Z')
    ];
    const listed = (list: unknown[]) =>
      page.evaluate((l) => {
        const w = globalThis as unknown as { answers: Record<string, unknown> };
        w.answers['ai.conversations'] = {
          active: l[0],
          list: l,
          organization: { sections: [], inbox: [], pinned: [], archived: [] },
          revision: 0
        };
      }, list as object[]);
    const trigger = () => page.getByRole('button', { name: /Conversations and branches/ });

    it('explains before a switch when opening a branch only opens its messages', async () => {
      await listed(LIST);
      await page.evaluate(
        `so.changed(); so.askToKeep(true); so.patch({snapshot:{...so.state('snapshot'),readOnly:{reason:'Already open.',canUnlock:true}}})`
      );
      const card = page.locator('[data-message-id="m_live"]');
      await card.getByRole('button', { name: 'Open Home' }).waitFor();
      expect(await card.getByRole('button', { name: /^(Undo|Keep)/ }).count()).toBe(0);
      await trigger().click();
      const note = page.getByTestId('switcher-canvas-note');
      expect(await note.innerText()).toContain('leaves the canvas unchanged');
      await page.evaluate(`so.patch({snapshot:{...so.state('snapshot'),readOnly:null,aiBusy:true}})`);
      expect(await note.innerText()).toContain('While the AI is working');
      await page.evaluate(
        `{ const s=so.state('snapshot'); so.patch({snapshot:{...s,aiBusy:false,state:{...s.state,manifest:{...s.state.manifest,editingMode:'content'}}}}) }`
      );
      expect(await note.innerText()).toContain('Unlock design editing');
    });

    it('runs a named /branch from the keyboard without sending a prompt', async () => {
      await page.evaluate('so.done()');
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), FORK);
      const box = page.getByRole('textbox', { name: 'Message', exact: true });
      await box.pressSequentially('/br');
      await box.press('Tab');
      expect(await box.inputValue()).toBe('/branch');
      await box.pressSequentially(' Coastal palette');
      expect(await page.getByRole('button', { name: 'Run /branch' }).count()).toBe(1);
      await box.press('Enter');
      await page.waitForFunction("so.shown() === 'c_fork'");
      expect(await page.evaluate("so.calls('ai.forkConversation')")).toEqual([
        ['c_r', 'w', { title: 'Coastal palette', requireDesign: true }]
      ]);
      expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
      expect(await page.evaluate("so.draft('c_r')")).toBe('');
    });

    it('forks from `/fork` with a name, from the latest reply, opens the fork and never asks the AI', async () => {
      await page.evaluate('so.done()');
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), FORK);
      const box = page.getByRole('textbox', { name: 'Message', exact: true });
      await box.fill('/fork   Coastal  palette ');
      await box.press('Enter');
      await page.waitForFunction("so.shown() === 'c_fork'");
      expect(await page.evaluate("so.calls('ai.forkConversation')")).toEqual([
        ['c_r', 'w', { title: 'Coastal palette', requireDesign: true }]
      ]);
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_fork']]);
      expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
      // The command left the box it was typed in once the fork was made.
      expect(await page.evaluate("so.draft('c_r')")).toBe('');
      expect(await page.evaluate<string[]>('so.toasts()')).toContainEqual('Created “Coastal palette”.');
      // The fork says where it came from, in one line under the head, its parent a way back.
      const bar = page.locator('.chat-lineage');
      // Its parent's name keeps a space of its own either side, so the reply never wraps away from it.
      expect(await bar.locator('.chat-lineage-text').innerText()).toBe('From\u00a0Renders\u00a0at reply 20');
      expect(await page.locator('.chat-title').innerText()).toBe('Coastal palette');
      // Hand off to parent (#5178): the parent opens with the fork named in its message box, after what it held.
      await page.evaluate("so.setDraft('c_r', 'Bring back')");
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), {
        id: 'c_r',
        title: 'Renders',
        createdAt: '2026-11-24T00:00:00.000Z',
        messages: []
      });
      await bar.getByRole('button', { name: 'Hand off to parent' }).click();
      await page.waitForFunction("so.shown() === 'c_r'");
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_fork'], ['c_r']]);
      expect(await page.evaluate("so.draft('c_r')")).toBe('Bring back @[Coastal palette](conversation:c_fork) ');
      expect(await page.locator('.composer-instructions').count()).toBe(0);
      expect(await page.evaluate("so.calls('ai.newConversation')")).toEqual([]);
    });

    it('keeps `/fork` in the box and says why when the fork is refused, with Electron’s prefix left out', async () => {
      await page.evaluate('so.done()');
      await page.evaluate(() => {
        const w = globalThis as unknown as { builder: { ai: { forkConversation: unknown } }; calls: unknown[][] };
        // The bridge's own answer for this one call: a refusal as Electron hands it over.
        const real = w.builder;
        (globalThis as unknown as { builder: unknown }).builder = new Proxy(real, {
          get: (t, k) =>
            k === 'ai'
              ? new Proxy((t as { ai: object }).ai, {
                  get: (a, n) =>
                    n === 'forkConversation'
                      ? (...args: unknown[]) => (
                          w.calls.push(['ai.forkConversation', args]),
                          Promise.reject(
                            new Error(
                              "Error invoking remote method 'ai:forkConversation': Error: The project changed, so no branch was created."
                            )
                          )
                        )
                      : (a as Record<string | symbol, unknown>)[n]
                })
              : (t as Record<string | symbol, unknown>)[k]
        });
      });
      const box = page.getByRole('textbox', { name: 'Message', exact: true });
      await box.fill('/fork');
      await box.press('Enter');
      await page.waitForFunction("so.toasts().some((t) => t.includes('no branch was created'))");
      expect(await page.evaluate<string[]>('so.toasts()')).toContainEqual('The project changed, so no branch was created.');
      expect(await page.evaluate("so.draft('c_r')")).toBe('/fork');
      expect(await page.evaluate('so.shown()')).toBe('c_r');
    });

    it('keeps `/compare` in the box and says how to make variations when there are none to compare yet (#5432)', async () => {
      await page.evaluate('so.done()');
      const box = page.getByRole('textbox', { name: 'Message', exact: true });
      await box.fill('/compare');
      await box.press('Enter');
      await page.waitForFunction("so.toasts().some((t) => t.includes('no variations'))");
      // The chat is in Ask mode here, where Try variations isn't offered.
      expect(await page.evaluate<string[]>('so.toasts()')).toContainEqual(
        'This conversation has no variations to compare yet. To make some, ask the AI for design directions, or use Try variations beside Send in Edit mode.'
      );
      expect(await page.evaluate("so.draft('c_r')")).toBe('/compare');
      expect(await page.evaluate('so.designVariations()')).toBeNull();
      expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    });

    it('offers Branch from here on every settled reply, and says why on one whose design is no longer kept', async () => {
      await page.evaluate('so.done()');
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), FORK);
      // Every settled reply has it; the one still running doesn't.
      await page.locator('[data-fork-from="m_a1"]').waitFor();
      expect(await page.locator('[data-fork-from]').count()).toBe(20);
      expect(await page.locator('[data-message-id="m_live"] [data-fork-from]').count()).toBe(0);
      // A reply whose design aged out of History is refused, saying why, and nothing is forked.
      const old = page.locator('[data-fork-from="m_a0"]');
      await page.waitForFunction(
        () =>
          (globalThis as unknown as PageGlobals).document.querySelector('[data-fork-from="m_a0"]')?.getAttribute('aria-disabled') === 'true'
      );
      expect(await old.getAttribute('aria-label')).toBe('Branch from here');
      expect(await old.innerText()).toBe('Branch');
      // Read again as History's kept designs change, never on an ordinary step.
      const reads = await page.evaluate<number>("so.calls('ai.forkPoints').length");
      await page.evaluate(
        "so.historyAs({ entries: [{ id: 'h_1', label: 'Edit', source: 'user', time: '', revision: 1, applied: true }] })"
      );
      await page.evaluate("so.historyAs({ turnStates: '1:run_a19:run_a19' })");
      await page.waitForFunction(
        (n) => (globalThis as unknown as { so: { calls(p: string): unknown[] } }).so.calls('ai.forkPoints').length > n,
        reads
      );
      expect(await page.evaluate<number>("so.calls('ai.forkPoints').length")).toBe(reads + 1);
      // Still pressable (a refused action keeps its focus and its reason), it forks nothing.
      await old.dispatchEvent('click');
      expect((await page.evaluate<string[]>('so.toasts()')).at(-1)).toMatch(/no longer kept, so you can’t branch from here/);
      expect(await page.evaluate("so.calls('ai.forkConversation')")).toEqual([]);
      // Another forks from its own reply exactly, and the fork opens.
      await page.locator('[data-fork-from="m_a5"]').click();
      await page.waitForFunction("so.shown() === 'c_fork'");
      expect(await page.evaluate("so.calls('ai.forkConversation')")).toEqual([
        ['c_r', 'w', { throughMessageId: 'm_a5', requireDesign: true }]
      ]);
      expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    });

    it('says the latest reply forks from the design as it is now, and an earlier one from the design it left (#5432)', async () => {
      const LATEST = 'Copy the chat through this reply and try a separate design, including edits made since this reply.';
      const EARLIER = 'Copy the chat and design as they were at this reply. Later changes stay in the original.';
      await page.evaluate('so.done()');
      const latest = page.locator('[data-fork-from="m_a19"]');
      await latest.waitFor();
      expect(await latest.getAttribute('aria-description')).toBe(LATEST);
      expect(await page.locator('[data-fork-from="m_a5"]').getAttribute('aria-description')).toBe(EARLIER);
      // A reply settling is the latest at once, before main is asked where the conversation can be forked from again:
      // the one before it forks from the design it left from then on.
      await page.evaluate(() => {
        const w = globalThis as unknown as { answers: Record<string, unknown> };
        w.answers['ai.forkPoints'] = new Promise(() => undefined);
      });
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate("so.result({ summary: 'Done.' })");
      const settled = page.locator('[data-fork-from="m_live"]');
      await settled.waitFor();
      expect(await settled.getAttribute('aria-description')).toBe(LATEST);
      expect(await latest.getAttribute('aria-description')).toBe(EARLIER);
    });

    it('reveals a nested draft and the design on the canvas without making either the open chat', async () => {
      await page.evaluate('so.done()');
      await listed(LIST);
      await page.evaluate("so.setDraft('c_b', 'Try warmer colors')");
      await trigger().click();
      const nested = page.locator('[data-branch-row="c_b"]');
      await nested.waitFor();
      expect(await nested.getAttribute('aria-selected')).toBe('false');
      expect(await nested.locator('.branch-about').innerText()).toContain('Draft');
      await page.keyboard.press('Escape');
      await page.evaluate("so.setDraft('c_b', ''); so.owner('c_b')");
      await trigger().click();
      await nested.waitFor();
      expect(await nested.locator('[data-branch-canvas]').innerText()).toBe('On canvas');
      expect(await nested.locator('.branch-about').innerText()).not.toContain('Draft');
      expect(await page.locator('[data-branch-row="c_r"]').getAttribute('aria-current')).toBe('true');
      await page.keyboard.press('Escape');
      await page.evaluate("so.owner('c_a')");
      await trigger().click();
      await nested.waitFor();
      expect(await page.locator('[data-branch-row="c_a"]').getAttribute('aria-expanded')).toBe('true');
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([]);
    });

    it('keeps a branch under the pointer as it is pressed at the bottom of a scrolling tree', async () => {
      await loadChatStyles();
      await page.evaluate('so.done()');
      await listed([LIST[0], ...Array.from({ length: 15 }, (_, i) => ({ ...LIST[1], id: `c_var${i}`, title: `Palette ${i}` }))]);
      await trigger().click();
      const last = page.locator('.branch-tree [data-branch-row]').last();
      await last.waitFor();
      const id = await last.getAttribute('data-branch-row');
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), { ...FORK, id });
      await last.scrollIntoViewIfNeeded();
      const tree = page.locator('.branch-tree');
      const before = await tree.boundingBox();
      const r = (await last.boundingBox())!;
      await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
      await page.mouse.down();
      const pressed = await tree.boundingBox();
      await page.mouse.up();
      expect(pressed).toEqual(before);
      await expect.poll(() => page.evaluate("so.calls('ai.openConversation')")).toEqual([[id]]);
    });

    it('opens every conversation as a tree from the title, worked from the keys, without taking the transcript’s height', async () => {
      await page.evaluate('so.done()');
      await listed(LIST);
      // The family's branches, counted in the head once the list is read.
      await page.evaluate('so.edited()');
      await page.waitForFunction(
        () =>
          (globalThis as unknown as PageGlobals).document.querySelector('[data-branch-count]')?.getAttribute('data-branch-count') === '2'
      );
      const log = page.locator('.chat-log');
      const before = await log.boundingBox();
      await trigger().click();
      const tree = page.getByRole('tree', { name: 'Conversations and branches' });
      await tree.waitFor();
      // The transcript keeps its height: the switcher lies over it.
      expect(await log.boundingBox()).toEqual(before);
      // With branches listed, what opening one does to the canvas is said before a row is picked, in the manager's words.
      const canvasNote = page.getByTestId('switcher-canvas-note');
      expect(await canvasNote.textContent()).toContain('puts its design on the canvas');
      expect(await page.getByRole('dialog', { name: 'Conversations and branches' }).getAttribute('aria-describedby')).toBe(
        await canvasNote.getAttribute('id')
      );
      // Newest family first; the open conversation expanded, its own branches under it, theirs folded.
      const titles = () => tree.locator('[role="treeitem"] .branch-title').allTextContents();
      expect(await titles()).toEqual(['Renders', 'Coastal', 'Solo']);
      const coastal = tree.locator('[data-branch-row="c_a"]');
      expect(await coastal.getAttribute('aria-level')).toBe('2');
      expect(await coastal.getAttribute('aria-expanded')).toBe('false');
      expect(await coastal.locator('.branch-relation').innerText()).toBe('Branched at reply 2');
      // Its design at a glance: its colour, its font, and what it changed, in words.
      expect(await coastal.locator('.branch-swatch').count()).toBe(1);
      // One compact line: no pill per category, the whole breakdown (and the fonts) in the accessible description.
      expect(await coastal.locator('.branch-summary').innerText()).toBe('3 changes');
      expect(await coastal.locator('.badge.branch-count, .badge.branch-font').count()).toBe(0);
      // The row's description (its "about" line) holds that breakdown for the keyboard and screen readers.
      expect(await coastal.locator('.branch-about .sr-only').textContent()).toBe('2 colors changed, 1 type change. 1 font: Georgia');
      expect(await coastal.getAttribute('aria-describedby')).toContain('-row-c_a-a');
      expect(await tree.locator('[data-branch-row="c_r"]').getAttribute('aria-current')).toBe('true');
      // The pointer's tooltip comes back after the hand-off button's, without leaving the row.
      const tipOf = page.locator('.tip').filter({ hasText: '2 colors changed, 1 type change. 1 font: Georgia' });
      await coastal.locator('.branch-design').hover();
      await tipOf.waitFor();
      await coastal.locator('[data-branch-handoff]').hover();
      await page.locator('.tip').filter({ hasText: 'Mention “Coastal” in its parent’s draft' }).waitFor();
      await tipOf.waitFor({ state: 'detached' });
      await coastal.locator('.branch-design').hover();
      await tipOf.waitFor();
      await page.mouse.move(0, 0);
      // The keyboard starts on the open conversation.
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
      );
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_a'
      );
      // Focus on the row opens its breakdown, the same words the pointer's tooltip says.
      await page.locator('.tip').filter({ hasText: '2 colors changed, 1 type change. 1 font: Georgia' }).waitFor();
      await page.keyboard.press('ArrowRight');
      expect(await titles()).toEqual(['Renders', 'Coastal', 'Bold', 'Solo']);
      expect(await coastal.getAttribute('aria-expanded')).toBe('true');
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_b'
      );
      expect(await tree.locator('[data-branch-row="c_b"]').getAttribute('aria-level')).toBe('3');
      await page.keyboard.press('ArrowLeft');
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_a'
      );
      await page.keyboard.press('ArrowLeft');
      expect(await titles()).toEqual(['Renders', 'Coastal', 'Solo']);
      await page.keyboard.press('End');
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_solo'
      );
      await page.keyboard.press('Home');
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
      );
      // Escape puts it away and gives the keyboard back to the title.
      await page.keyboard.press('Escape');
      expect(await tree.count()).toBe(0);
      expect(await page.evaluate('document.activeElement?.hasAttribute("data-conversation-switcher")')).toBe(true);
      // Tabbing past its last action leaves it as it came, by the title, never into the page after the popover.
      await page.keyboard.press('Enter');
      await tree.waitFor();
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
      );
      for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
      expect(await page.evaluate('document.activeElement?.getAttribute("data-branch-action")')).toBe('manage');
      await page.keyboard.press('Tab');
      expect(await page.evaluate('document.activeElement?.getAttribute("data-branch-action")')).toBe('more');
      await page.keyboard.press('Tab');
      expect(await tree.count()).toBe(0);
      expect(await page.evaluate('document.activeElement?.hasAttribute("data-conversation-switcher")')).toBe(true);
      // And Shift+Tab from the tree's row.
      await page.keyboard.press('Enter');
      await tree.waitFor();
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
      );
      await page.keyboard.press('Shift+Tab');
      expect(await tree.count()).toBe(0);
      expect(await page.evaluate('document.activeElement?.hasAttribute("data-conversation-switcher")')).toBe(true);
      // Enter opens the row the keyboard is on.
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), { ...FORK, id: 'c_a', title: 'Coastal' });
      await page.keyboard.press('Enter');
      await tree.waitFor();
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
      );
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.waitForFunction("so.shown() === 'c_a'");
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_a']]);
      expect(await tree.count()).toBe(0);
    });

    it('can inspect a draft and start another chat when the old model is unavailable, without sending anything', async () => {
      await page.evaluate('so.done()');
      const box = page.getByRole('textbox', { name: 'Message', exact: true });
      await box.fill('Keep this request for later');
      await page.evaluate('so.unconfigure()');
      expect(await box.count()).toBe(0);
      await page.getByRole('button', { name: 'Edit unsent draft' }).click();
      await expect.poll(() => box.inputValue()).toBe('Keep this request for later');
      await box.fill('');
      expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('Message');
      await box.fill('Keep this revised request');
      await page.getByRole('button', { name: 'Done editing draft' }).click();
      await expect.poll(() => page.evaluate('document.activeElement?.innerText')).toBe('Edit unsent draft');
      await page.keyboard.press('Enter');
      expect(await box.inputValue()).toBe('Keep this revised request');
      expect(await page.locator('.composer .send-btn').count()).toBe(0);
      await page.getByRole('button', { name: 'New conversation', exact: true }).click();
      await page.waitForFunction("so.shown() === 'c_new'");
      // The new chat starts at the setup, with no box of its own (#6137). The other chat's draft is kept, and the
      // conversation bar stays so it can be reached.
      await page.getByRole('heading', { name: 'Set up the AI assistant', exact: true }).waitFor();
      expect(await box.count()).toBe(0);
      expect(await page.locator('.chat-head').count()).toBe(1);
      expect(await page.evaluate("so.draft('c_r')")).toBe('Keep this revised request');
      expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
      expect(await page.evaluate("so.calls('ai.newConversation')")).toEqual([[]]);
    });

    it('runs /clear locally with the provider disconnected and keeps the old chat', async () => {
      await page.evaluate('so.done()');
      const box = page.getByRole('textbox', { name: 'Message', exact: true });
      await box.fill('/clear');
      await page.evaluate('so.unconfigure()');
      await page.getByRole('button', { name: 'Edit unsent draft' }).click();
      await box.press('Enter');
      await page.waitForFunction('so.confirming() !== null');
      await page.evaluate('so.confirm(true)');
      await page.waitForFunction("so.shown() === 'c_new'");
      expect(await page.evaluate("so.draft('c_r')")).toBe('');
      expect(await page.evaluate("so.calls('ai.newConversation')")).toEqual([[]]);
      expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
      expect(await page.evaluate("so.calls('ai.clearHistory')")).toEqual([]);
    });

    it('keeps the keyboard in the conversation opened with no provider set up, where there is no composer', async () => {
      await page.evaluate('so.done()');
      await listed(LIST);
      await page.evaluate('so.unconfigure()');
      expect(await page.getByRole('textbox', { name: 'Message', exact: true }).count()).toBe(0);
      // Coastal has a conversation to read, so the chat shows its log and the line to connect, not the first-use screen.
      await page.evaluate(
        (c) => {
          const w = globalThis as unknown as { liveConv: unknown; so: { conv(): { messages: unknown[] } } };
          w.liveConv = { ...c, messages: w.so.conv().messages };
        },
        { ...FORK, id: 'c_a', title: 'Coastal' }
      );
      await trigger().focus();
      await page.keyboard.press('Enter');
      const tree = page.getByRole('tree', { name: 'Conversations and branches' });
      await tree.waitFor();
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
      );
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.waitForFunction("so.shown() === 'c_a'");
      // The row that had focus went with the popover: the log it opened in takes it, as Jump to latest gives it.
      await page.waitForFunction(() => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('role') === 'log');
    });

    it('hands a fork in the tree off to its parent in one click, and the row in focus from the keys (#5178)', async () => {
      await page.evaluate('so.done()');
      await listed(LIST);
      await page.evaluate("so.setDraft('c_r', 'Keep')");
      await trigger().click();
      const tree = page.getByRole('tree', { name: 'Conversations and branches' });
      await tree.waitFor();
      // A conversation never forked has none to hand off to.
      expect(await tree.locator('[data-branch-handoff="c_r"]').count()).toBe(0);
      const actions = page.getByRole('group', { name: 'Conversation actions' });
      expect(await actions.getByRole('button', { name: 'Hand off to parent' }).count()).toBe(0);
      // From the keys: the row in focus is a fork, so the actions hand it off.
      await page.waitForFunction(
        () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
      );
      await page.keyboard.press('ArrowDown');
      await actions.getByRole('button', { name: 'Hand off to parent' }).waitFor();
      await page.keyboard.press('ArrowUp');
      expect(await actions.getByRole('button', { name: 'Hand off to parent' }).count()).toBe(0);
      // One click on the fork's row hands it off, and does not open the fork first.
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), {
        id: 'c_r',
        title: 'Renders',
        createdAt: '2026-11-24T00:00:00.000Z',
        messages: []
      });
      const coastal = tree.locator('[data-branch-row="c_a"]');
      await coastal.hover();
      await coastal.locator('[data-branch-handoff="c_a"]').click();
      await page.waitForFunction("so.draft('c_r') !== 'Keep'");
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_r']]);
      expect(await page.evaluate("so.draft('c_r')")).toBe('Keep @[Coastal](conversation:c_a) ');
      expect(await tree.count()).toBe(0);
    });

    it('reveals a nested branch with a paused queue alongside its draft and unread reply', async () => {
      await page.evaluate('so.done()');
      await listed(LIST);
      await page.evaluate(`so.setDraft('c_b', 'An unsent idea');
        so.patch({ chatUnread: { c_b: true }, chatQueue: {
          c_b: { workspaceKey: so.state('snapshot').workspaceKey, conversationId: 'c_b', items: [{ id: 'q1', text: 'Another idea' }], paused: 'You switched conversations.' }
        } })`);
      await trigger().locator('[data-paused-elsewhere="1"]').waitFor();
      expect(await trigger().locator('[data-elsewhere]').getAttribute('data-elsewhere')).toBe('unread');
      await trigger().click();
      const child = page.locator('[data-branch-row="c_b"]');
      await child.getByText('Queue paused').waitFor();
      expect(await child.getByText('Draft').count()).toBe(1);
      await page.evaluate('so.patch({chatQueue: {}})');
      await trigger().locator('[data-paused-elsewhere]').waitFor({ state: 'detached' });
    });

    it('shows each conversation’s live request and unread reply in the tree, and forks or starts one from beside it', async () => {
      await page.evaluate('so.done()');
      await listed(LIST);
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), FORK);
      await trigger().click();
      const tree = page.getByRole('tree', { name: 'Conversations and branches' });
      await tree.waitFor();
      await page.evaluate('so.waitsElsewhere()');
      await page.locator('[data-branch-row="c_solo"] [data-branch-run="queued"]').waitFor();
      expect(await page.locator('[data-elsewhere]').getAttribute('data-elsewhere')).toBe('queued');
      const actions = page.getByRole('group', { name: 'Conversation actions' });
      expect(await actions.getByRole('button', { name: 'New conversation' }).innerText()).toContain('start with no messages');
      expect(await actions.getByRole('button', { name: 'New branch' }).innerText()).toContain('try a separate design');
      await actions.getByRole('button', { name: 'New branch' }).click();
      await page.waitForFunction("so.shown() === 'c_fork'");
      expect(await page.evaluate("so.calls('ai.forkConversation')")).toEqual([['c_r', 'w', { requireDesign: true }]]);
    });

    it('gives the keyboard back to the title when a fork asked for from the switcher is refused', async () => {
      await page.evaluate('so.done()');
      await listed(LIST);
      await page.evaluate(() => {
        const real = (globalThis as unknown as { builder: object }).builder;
        (globalThis as unknown as { builder: unknown }).builder = new Proxy(real, {
          get: (t, k) =>
            k === 'ai'
              ? new Proxy((t as { ai: object }).ai, {
                  get: (a, n) =>
                    n === 'forkConversation'
                      ? () => Promise.reject(new Error('The project changed, so no branch was created.'))
                      : (a as Record<string | symbol, unknown>)[n]
                })
              : (t as Record<string | symbol, unknown>)[k]
        });
      });
      await trigger().click();
      await page.getByRole('tree', { name: 'Conversations and branches' }).waitFor();
      await page.getByRole('button', { name: 'New branch' }).click();
      await page.waitForFunction("so.toasts().some((t) => t.includes('no branch was created'))");
      // The popover went with the button that asked: focus is on the title it was opened from, not on nothing.
      await page.waitForFunction('document.activeElement?.hasAttribute("data-conversation-switcher")');
      expect(await page.evaluate('so.shown()')).toBe('c_r');
    });

    it('renames the conversation in place from the head', async () => {
      await page.evaluate('so.done()');
      await page.getByRole('button', { name: 'Rename conversation' }).click();
      const field = page.getByRole('textbox', { name: 'Conversation name' });
      expect(await field.inputValue()).toBe('Renders');
      // Escape keeps the name as it was.
      await field.fill('Never mind');
      await field.press('Escape');
      expect(await page.locator('.chat-title').innerText()).toBe('Renders');
      expect(await page.evaluate("so.calls('ai.renameConversation')")).toEqual([]);
      await page.getByRole('button', { name: 'Rename conversation' }).click();
      await field.fill('  Launch   plan ');
      await field.press('Enter');
      await page.waitForFunction("so.title() === 'Launch plan'");
      expect(await page.evaluate("so.calls('ai.renameConversation')")).toEqual([['c_r', 'Launch plan', 'w']]);
      expect(await page.locator('.chat-title').innerText()).toBe('Launch plan');
    });

    it('says a fork’s parent was deleted once the list no longer has it', async () => {
      await page.evaluate('so.done()');
      await listed([row('c_fork', 'Coastal palette', '2026-11-25T00:00:00.000Z', FORK.lineage)]);
      await page.evaluate((c) => (globalThis as unknown as { so: { show(c: unknown): void } }).so.show(c), { ...FORK, messages: [] });
      await page.waitForFunction(() => !!(globalThis as unknown as PageGlobals).document.querySelector('.chat-lineage-gone'));
      expect(await page.locator('.chat-lineage-text').innerText()).toBe('From “Renders”, since deleted, at reply 20');
      expect(await page.locator('.chat-lineage-parent').count()).toBe(0);
      // Its work is handed to a new conversation instead (#5178), the fork named in its message box.
      await trigger().click();
      const actions = page.getByRole('group', { name: 'Conversation actions' });
      await actions.getByRole('button', { name: 'Hand off to new chat' }).waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.chat-lineage').getByRole('button', { name: 'Hand off to new chat' }).click();
      await page.waitForFunction("so.shown() === 'c_new'");
      expect(await page.evaluate("so.calls('ai.newConversation')")).toEqual([[]]);
      expect(await page.evaluate("so.calls('ai.openConversation')")).not.toContainEqual(['c_r']);
      expect(await page.evaluate("so.draft('c_new')")).toBe('@[Coastal palette](conversation:c_fork) ');
      expect(await page.locator('.composer-instructions').innerText()).toBe('Add your question about the design.');
      await page.evaluate("so.setChatMode('edit')");
      expect(await page.locator('.composer-instructions').innerText()).toContain('Describe what to bring over');
      const box = page.getByRole('textbox', { name: 'Message', exact: true });
      await box.press('End');
      await box.press('a');
      expect(await page.locator('.composer-instructions').count()).toBe(0);
    });

    it('opens a branch picked while a change to the site is still being saved only once it has landed (#5403)', async () => {
      await page.evaluate('so.done()');
      await listed(LIST);
      await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), { ...FORK, id: 'c_a', title: 'Coastal' });
      await page.evaluate('so.saving()');
      await trigger().click();
      const tree = page.getByRole('tree', { name: 'Conversations and branches' });
      await tree.waitFor();
      await tree.locator('[data-branch-row="c_a"]').click();
      // The branch left keeps the change: the site is not given to the one picked while it is on its way.
      await page.waitForTimeout(150);
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([]);
      expect(await page.evaluate('so.shown()')).toBe('c_r');
      await page.evaluate('so.land()');
      await page.waitForFunction("so.shown() === 'c_a'");
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_a']]);
    });

    describe('one list of every conversation in the head (#5430)', () => {
      /**
       * Renders and its family, Solo, and Old: Solo (pinned) and Bold in a section of their own, Renders and Coastal
       * put in order outside it, Old archived.
       */
      const organized = () =>
        page.evaluate(
          (l) => {
            const w = globalThis as unknown as { answers: Record<string, unknown> };
            w.answers['ai.conversations'] = {
              active: l[0],
              list: l,
              organization: {
                sections: [{ id: 's_launch', name: 'Launch', ids: ['c_b', 'c_solo'] }],
                inbox: ['c_r', 'c_a'],
                pinned: ['c_solo'],
                archived: ['c_old']
              },
              revision: 1
            };
          },
          [...LIST, row('c_old', 'Old', '2026-11-27T00:00:00.000Z')] as object[]
        );

      it('lists them as the author organized them, in the order Ctrl+Tab steps through, archived ones left out', async () => {
        await page.evaluate('so.done()');
        await organized();
        await trigger().click();
        const dialog = page.getByRole('dialog', { name: 'Conversations and branches' });
        const launch = dialog.getByRole('tree', { name: 'Launch' });
        await launch.waitFor();
        const others = dialog.getByRole('tree', { name: 'Other conversations' });
        // Each section under its name, the pinned one first; the rest after them; Old is archived.
        expect(await launch.locator('[role="treeitem"] .branch-title').allTextContents()).toEqual(['Solo', 'Bold']);
        expect(await others.locator('[role="treeitem"] .branch-title').allTextContents()).toEqual(['Renders', 'Coastal']);
        expect(await dialog.locator('[data-branch-row="c_old"]').count()).toBe(0);
        expect(await dialog.locator('[data-branch-row="c_solo"] [data-branch-pinned]').count()).toBe(1);
        expect(await dialog.locator('[data-branch-row="c_r"] [data-branch-pinned]').count()).toBe(0);
        // Bold is in a section apart from Coastal, which it was forked from: it says so, never that Coastal is gone.
        expect(await dialog.locator('[data-branch-row="c_b"] .branch-relation').innerText()).toBe('Branched from “Coastal” at reply 1');
        expect(await dialog.locator('[data-branch-row="c_a"] .branch-relation').innerText()).toBe('Branched at reply 2');
        // When each was last active, for telling ones named alike apart.
        expect(await dialog.locator('[data-branch-row="c_r"] .branch-when').innerText()).not.toBe('');
        // The keyboard goes through every section as one list, from the open conversation.
        await page.waitForFunction(
          () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
        );
        await page.keyboard.press('Home');
        await page.waitForFunction(
          () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_solo'
        );
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.waitForFunction(
          () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-row') === 'c_r'
        );
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        // Ctrl+Tab from Renders steps to the next one the switcher lists, Coastal; Ctrl+Shift+Tab to the one before it,
        // Bold, at the end of the section above (in main's own order it would go round to Old, which is archived).
        await page.evaluate((c) => ((globalThis as unknown as { liveConv: unknown }).liveConv = c), {
          ...FORK,
          id: 'c_a',
          title: 'Coastal'
        });
        const message = page.getByRole('textbox', { name: 'Message', exact: true });
        await message.focus();
        await page.keyboard.press('Control+Tab');
        await expect.poll(() => page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_a']]);
        await page.waitForFunction("so.shown() === 'c_a'");
        await message.focus();
        await page.keyboard.press('Control+Shift+Tab');
        await expect.poll(() => page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_a'], ['c_b']]);
      });

      it('lists them only once a pin the manager is still saving has been saved', async () => {
        await page.evaluate('so.done()');
        await organized();
        // The pin's save is held on its way to main.
        await page.evaluate(() => {
          const w = globalThis as unknown as { answers: Record<string, unknown>; endSave: () => void };
          w.answers['ai.organizeConversations'] = new Promise(
            (r) =>
              (w.endSave = () =>
                r({
                  organization: {
                    sections: [{ id: 's_launch', name: 'Launch', ids: ['c_b', 'c_solo'] }],
                    inbox: ['c_r', 'c_a'],
                    pinned: ['c_solo', 'c_r'],
                    archived: ['c_old']
                  },
                  revision: 2
                }))
          );
        });
        await trigger().click();
        const dialog = page.getByRole('dialog', { name: 'Conversations and branches' });
        await dialog.getByRole('tree', { name: 'Launch' }).waitFor();
        await dialog.getByRole('button', { name: 'Find, rename or delete…' }).click();
        const manager = page.getByRole('dialog', { name: 'AI conversations' });
        await manager.getByRole('button', { name: 'Pin “Renders”' }).click();
        await expect.poll(() => page.evaluate("so.calls('ai.organizeConversations').length")).toBe(1);
        await manager.locator('.btn', { hasText: 'Close' }).click();
        await manager.waitFor({ state: 'detached' });
        // Opened while it saves, the switcher reads nothing yet: what it would read is the order from before the pin.
        const reads = () =>
          page.evaluate(
            () =>
              (globalThis as unknown as { calls: [string, unknown[]][] }).calls.filter(
                (c) => c[0] === 'ai.conversations' && JSON.stringify(c[1]) === '[{"design":true}]'
              ).length
          );
        const before = await reads();
        await trigger().click();
        await dialog.getByText('Listing conversations…').waitFor();
        await page.waitForTimeout(300);
        expect(await reads()).toBe(before);
        await page.evaluate('endSave()');
        await dialog.getByRole('tree', { name: 'Launch' }).waitFor();
        expect(await reads()).toBe(before + 1);
      });

      it('takes a key pressed while main reads what Clear history loses as its safe answer, and clears nothing', async () => {
        await page.evaluate('so.done()');
        await listed(LIST);
        // Main is still reading which designs would go (#5429).
        await page.evaluate(() => {
          const w = globalThis as unknown as { answers: Record<string, unknown>; endRead: () => void };
          w.answers['ai.designsLost'] = new Promise((r) => (w.endRead = () => r(['c_a'])));
        });
        const ask = async () => {
          await trigger().click();
          await page.getByRole('button', { name: 'More actions' }).click();
          await page.getByRole('menuitem', { name: /Clear history/ }).dispatchEvent('click');
        };
        await ask();
        await expect.poll(() => page.evaluate("so.calls('ai.designsLost').length")).toBe(1);
        // Keys elsewhere go on as pressed meanwhile.
        const message = page.getByRole('textbox', { name: 'Message', exact: true });
        await message.focus();
        await page.keyboard.type('a b');
        expect(await page.evaluate("so.draft('c_r')")).toBe('a b');
        await message.fill('');
        // Enter on the switcher's title, where the menu leaves the keyboard, before the question is up: the switcher
        // stays shut, and once main has answered, nothing is asked and nothing cleared.
        await trigger().focus();
        await page.keyboard.press('Enter');
        const switcher = page.getByRole('dialog', { name: 'Conversations and branches' });
        expect(await switcher.count()).toBe(0);
        await page.evaluate('endRead()');
        await page.waitForTimeout(200);
        expect(await page.evaluate('so.confirming()')).toBeNull();
        expect(await page.evaluate("so.calls('ai.clearHistory')")).toEqual([]);
        // Chosen again, it asks; and Enter goes back to opening the switcher.
        await page.evaluate("window.answers['ai.designsLost'] = []");
        await ask();
        await page.waitForFunction("so.confirming() === 'Clear AI conversation history?'");
        await page.evaluate('so.confirm(false)');
        await page.waitForFunction('so.confirming() === null');
        await trigger().focus();
        await page.keyboard.press('Enter');
        await switcher.waitFor();
      });

      it('offers a message left unsent in a new conversation back, with what is attached to it', async () => {
        await page.evaluate('so.done()');
        await listed(LIST);
        // c_lost and c_pic were new conversations left before anything was sent; Renders' own draft stays in Renders.
        // c_lost has one of each kind of attachment, and a model picked for it.
        const shot = {
          id: 's_abcdefgh',
          mediaType: 'image/png',
          width: 40,
          height: 30,
          viewport: { width: 1280, height: 800, breakpoint: 'desktop' },
          region: { x: 0, y: 0, width: 40, height: 30 },
          capturedAt: '2026-11-24T00:00:00.000Z'
        };
        const notes = { id: 'tf_notes', name: 'notes.txt', text: 'Open nine to five' };
        const card = { definitionId: 'c_card', label: 'Card' };
        const pick = { provider: 'local', id: 'test-model' };
        await page.evaluate(
          (a) =>
            (globalThis as unknown as { so: { patch(p: object): void } }).so.patch({
              chatDrafts: { c_r: 'Keep this here', c_lost: 'Write a calmer About page\nWith a photo' },
              chatImages: { c_lost: ['a_photo'], c_pic: ['a_one', 'a_two'] },
              chatTextFiles: { c_lost: [a.notes] },
              chatScreenshots: { c_lost: [a.shot] },
              chatCopiedComponent: { c_lost: a.card },
              chatModels: { c_lost: a.pick }
            }),
          { shot, notes, card, pick }
        );
        const state = (k: string) =>
          page.evaluate((key) => (globalThis as unknown as { so: { state(k: string): unknown } }).so.state(key), k);
        await trigger().click();
        const dialog = page.getByRole('dialog', { name: 'Conversations and branches' });
        const unsent = dialog.getByRole('group', { name: 'Not sent yet' });
        await unsent.waitFor();
        const drafts = unsent.getByRole('button');
        expect(await drafts.count()).toBe(2);
        expect(await drafts.nth(0).locator('.branch-title').innerText()).toBe('Write a calmer About page');
        expect(await drafts.nth(0).locator('.branch-about').innerText()).toBe('Draft with 4 attachments');
        expect(await drafts.nth(1).locator('.branch-title').innerText()).toBe('Message with 2 attachments');
        // Picked up, it opens in a new conversation of its own, with everything attached to it and its model, and is no
        // longer waiting.
        await drafts.nth(0).click();
        await page.waitForFunction("so.shown() === 'c_new'");
        expect(await dialog.count()).toBe(0);
        expect(await page.evaluate("so.draft('c_new')")).toBe('Write a calmer About page\nWith a photo');
        expect(await page.evaluate("so.draft('c_lost')")).toBe('');
        expect(await page.evaluate('so.chatImages()')).toEqual({ c_new: ['a_photo'], c_pic: ['a_one', 'a_two'] });
        expect(await state('chatTextFiles')).toEqual({ c_new: [notes] });
        expect(await state('chatScreenshots')).toEqual({ c_new: [shot] });
        expect(await state('chatCopiedComponent')).toEqual({ c_new: card });
        expect((await state('chatModels')) as Record<string, unknown>).toMatchObject({ c_new: pick });
        expect(await page.evaluate("so.draft('c_r')")).toBe('Keep this here');
        await trigger().click();
        await unsent.waitFor();
        expect(await unsent.getByRole('button').count()).toBe(1);
        // While the history is being cleared, no conversation opens: the draft says why it waits, and stays.
        await page.evaluate(() => {
          const w = globalThis as unknown as { answers: Record<string, unknown>; endClear: () => void };
          w.answers['ai.clearHistory'] = new Promise(
            (r) => (w.endClear = () => r({ id: 'c_clear', title: 'New conversation', createdAt: '2026-11-24T00:00:00.000Z', messages: [] }))
          );
        });
        await page.getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: /Clear history/ }).dispatchEvent('click');
        await page.waitForFunction("so.confirming() === 'Clear AI conversation history?'");
        await page.evaluate('so.confirm(true)');
        await expect.poll(() => page.evaluate("so.calls('ai.clearHistory').length")).toBe(1);
        await trigger().click();
        await unsent.waitFor();
        const waiting = unsent.getByRole('button');
        expect(await waiting.getAttribute('aria-disabled')).toBe('true');
        await waiting.dispatchEvent('click');
        await expect.poll(() => page.evaluate('so.toasts()')).toContain('The conversation history is being cleared.');
        expect(await page.evaluate("so.calls('ai.newConversation').length")).toBe(1);
        expect(await dialog.count()).toBe(1);
        await page.evaluate('endClear()');
        await page.waitForFunction("so.shown() === 'c_clear'");
      });

      it('copies this conversation and clears every one from More actions, each under what it acts on', async () => {
        await listed(LIST);
        await trigger().click();
        await page.getByRole('button', { name: 'More actions' }).click();
        const menu = page.getByRole('menu', { name: 'More conversation actions' });
        await menu.waitFor();
        // The menu is part of the switcher: opening it leaves the switcher open behind it (hidden from a screen reader
        // while the menu is open, as a menu does to everything else).
        expect(await page.locator('.branch-switcher').count()).toBe(1);
        // What each acts on, named over it.
        const rows = await menu.locator('.menu-label, [role="menuitem"]').allTextContents();
        expect(rows.map((r) => r.replace(/\.$/, ''))).toEqual([
          'This conversation',
          expect.stringMatching(/^Copy chat as Markdown/),
          'Every conversation in this project',
          expect.stringMatching(/^Clear history…/)
        ]);
        // Each heading names the group of what it is over, and the destructive command says its scope in its own name.
        expect(
          await menu
            .getByRole('group', { name: /^Every conversation in this project/ })
            .getByRole('menuitem', { name: 'Clear history for all AI conversations in this project', exact: true })
            .count()
        ).toBe(1);
        // A request is going: the history waits for it, and says so. Once it ends, the open menu says so at once.
        const clear = menu.getByRole('menuitem', { name: /Clear history/ });
        expect(await clear.getAttribute('aria-disabled')).toBe('true');
        expect(await clear.innerText()).toContain('Available when the AI finishes.');
        await page.evaluate('so.done()');
        await expect.poll(() => clear.getAttribute('aria-disabled')).not.toBe('true');
        expect(await clear.innerText()).not.toContain('Available when the AI finishes.');
        // Put away, the menu leaves the keyboard on its button in the switcher, which a second Escape puts away.
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        const switcher = page.getByRole('dialog', { name: 'Conversations and branches' });
        expect(await switcher.count()).toBe(1);
        await page.waitForFunction(
          () => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute('data-branch-action') === 'more'
        );
        await page.keyboard.press('Escape');
        await switcher.waitFor({ state: 'detached' });
        await trigger().click();
        // Put away by Tab, the keyboard goes on from its button: back to the stop before it, or out past the end, by the
        // switcher's title.
        const focusedOn = (attr: string, value: string) =>
          page.waitForFunction(
            ([a, v]) => (globalThis as unknown as PageGlobals).document.activeElement?.getAttribute(a) === v,
            [attr, value]
          );
        await page.getByRole('button', { name: 'More actions' }).click();
        await menu.waitFor();
        await page.keyboard.press('Shift+Tab');
        await menu.waitFor({ state: 'detached' });
        await focusedOn('data-branch-action', 'manage');
        await page.getByRole('button', { name: 'More actions' }).click();
        await menu.waitFor();
        await page.keyboard.press('Tab');
        await switcher.waitFor({ state: 'detached' });
        await focusedOn('aria-label', 'Conversations and branches');
        await trigger().click();
        // Open read-only here, main would delete nothing: Clear history says why it waits, rather than ask.
        const readOnly = (on: boolean) =>
          page.evaluate((o) => {
            const so = (globalThis as unknown as { so: { patch(p: object): void; state(k: string): object } }).so;
            so.patch({ snapshot: { ...so.state('snapshot'), readOnly: o } });
          }, on);
        await readOnly(true);
        await page.getByRole('button', { name: 'More actions' }).click();
        expect(await clear.getAttribute('aria-disabled')).toBe('true');
        expect(await clear.innerText()).toContain('This project is open read-only here.');
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        await readOnly(false);
        // Otherwise Clear history asks first, with the switcher put away, and clears nothing unless the answer is yes.
        await page.getByRole('button', { name: 'More actions' }).click();
        await menu.getByRole('menuitem', { name: /Clear history/ }).dispatchEvent('click');
        await page.waitForFunction("so.confirming() === 'Clear AI conversation history?'");
        expect(await page.locator('.branch-switcher').count()).toBe(0);
        // Answered, it gives the keyboard back to the switcher's title, however long main took to say what goes.
        expect(await page.evaluate('so.confirmOpener()')).toBe('Conversations and branches');
        expect(await page.evaluate("so.calls('ai.clearHistory')")).toEqual([]);
        await page.evaluate('so.confirm(false)');
        await page.waitForFunction('so.confirming() === null');
        expect(await page.evaluate("so.calls('ai.clearHistory')")).toEqual([]);
        await trigger().click();
        await page.getByRole('button', { name: 'More actions' }).click();
        await menu.getByRole('menuitem', { name: /Clear history/ }).dispatchEvent('click');
        await page.waitForFunction("so.confirming() === 'Clear AI conversation history?'");
        await page.evaluate('so.confirm(true)');
        await page.waitForFunction("so.shown() === 'c_clear'");
        // Main could not say which designs would go, so none is named to it.
        expect(await page.evaluate("so.calls('ai.clearHistory')")).toEqual([['w', undefined]]);
      });
    });
  });

  describe('design direction cards (#5179)', () => {
    const CARDS = [
      {
        id: 'dd_quiet0000',
        title: 'Quiet Modernism',
        rationale: 'Calm space lets the photography lead.',
        palette: [{ color: '#f4f1ec', name: 'Paper' }, { color: '#1f2a33' }],
        headingFont: 'Inter',
        bodyFont: 'Source Serif 4',
        emphasis: 'A gallery straight after the hero.'
      },
      {
        id: 'dd_craft0000',
        title: 'Warm Craft',
        rationale: 'Earthy colours for a hands-on practice.',
        palette: [{ color: '#b5653a' }, { color: '#f2e6d8' }],
        headingFont: 'Fraunces',
        bodyFont: 'Work Sans',
        emphasis: 'Story first, then process steps.'
      }
    ];
    /** The project's conversations as main lists them: Renders, and a branch of its last reply for each card in `made`. */
    const listed = (made: Array<[string, string]>) =>
      page.evaluate((m) => {
        const w = globalThis as unknown as { answers: Record<string, unknown> };
        const at = '2026-11-25T00:00:00.000Z';
        const row = (id: string, title: string, extra: object) => ({
          id,
          title,
          createdAt: at,
          updatedAt: at,
          prompts: [],
          replies: [],
          changes: [],
          ...extra
        });
        // Each was sent its direction: one request more than the 21 Renders had made by its last reply.
        const sent = Array.from({ length: 22 }, (_, i) => `Request ${i}`);
        const lineage = (directionId: string) => ({
          rootId: 'c_r',
          parentId: 'c_r',
          parentTitle: 'Renders',
          throughMessageId: 'm_live',
          turnNumber: 21,
          ancestorIds: [],
          directionId
        });
        const list = [row('c_r', 'Renders', {}), ...m.map(([id, d]) => row(id, 'Branch', { prompts: sent, lineage: lineage(d) }))];
        w.answers['ai.conversations'] = {
          active: list[0],
          list,
          organization: { sections: [], inbox: [], pinned: [], archived: [] },
          revision: 0
        };
      }, made);
    const card = (title: string) => page.locator('[data-message-id="m_live"] .direction', { hasText: title });
    const branchOf = (title: string) => card(title).locator('.direction-branch');

    it('shows a reply’s cards, branches a card once however often it is pressed, then opens its branch, and compares them all', async () => {
      await page.evaluate("so.ended('no-changes', 'edit')");
      await page.evaluate(
        (c) =>
          (globalThis as unknown as { so: { result(r: object): void } }).so.result({ summary: 'Two to try.', directions: c, ask: false }),
        CARDS
      );
      await expect.poll(() => page.locator('[data-message-id="m_live"] .direction').count()).toBe(2);
      expect(await page.locator('[data-message-id="m_live"] .reply-outcome-label').innerText()).toBe('2 directions proposed');
      expect(await branchOf('Quiet Modernism').innerText()).toBe('Try this direction');
      // Main takes its time: the button says so, and a second press asks nothing more of it.
      await page.evaluate(() => {
        const w = globalThis as unknown as { answers: Record<string, unknown>; releaseBranch: (r: unknown) => void };
        w.answers['ai.branchDirections'] = new Promise((r) => (w.releaseBranch = r));
      });
      await branchOf('Quiet Modernism').dblclick();
      await expect.poll(() => branchOf('Quiet Modernism').innerText()).toBe('Starting variation…');
      await branchOf('Quiet Modernism').click({ force: true });
      const asked = () => page.evaluate<unknown[][]>("so.calls('ai.branchDirections')");
      expect((await asked()).map((a) => a.slice(0, 4))).toEqual([['c_r', 'w', 'm_live', ['dd_quiet0000']]]);
      await listed([['c_quiet', 'dd_quiet0000']]);
      await page.evaluate(() =>
        (globalThis as unknown as { releaseBranch: (r: unknown) => void }).releaseBranch({
          ok: true,
          branches: [{ directionId: 'dd_quiet0000', conversationId: 'c_quiet', runId: 'run_q' }]
        })
      );
      // Branched beside the author, who stays where they were and is told where it is.
      await expect.poll(() => branchOf('Quiet Modernism').innerText()).toBe('Open variation');
      expect(await page.evaluate('so.shown()')).toBe('c_r');
      expect(await page.evaluate<string[]>('so.toasts()')).toContainEqual(
        '“Quiet Modernism” is being tried as a variation, in a branch of its own.'
      );

      // Compare all directions: only the card with no branch yet is asked for, then every branch is shown beside it.
      await page.evaluate(() => {
        (globalThis as unknown as { answers: Record<string, unknown> }).answers['ai.branchDirections'] = {
          ok: true,
          branches: [
            { directionId: 'dd_quiet0000', conversationId: 'c_quiet', existing: true },
            { directionId: 'dd_craft0000', conversationId: 'c_craft', runId: 'run_c' }
          ]
        };
      });
      await listed([
        ['c_quiet', 'dd_quiet0000'],
        ['c_craft', 'dd_craft0000']
      ]);
      await page.getByRole('button', { name: 'Compare all directions' }).click();
      await expect.poll(() => page.evaluate('so.designVariations()?.select ?? null')).toEqual(['c_r', 'c_quiet', 'c_craft']);
      expect((await asked()).map((a) => a.slice(0, 4))).toEqual([
        ['c_r', 'w', 'm_live', ['dd_quiet0000']],
        ['c_r', 'w', 'm_live', ['dd_quiet0000', 'dd_craft0000']]
      ]);
      // Every card has its branch now: Compare shows them again without asking main to make anything.
      await expect.poll(() => branchOf('Warm Craft').innerText()).toBe('Open variation');
      await page.getByRole('button', { name: 'Compare all directions' }).click();
      expect(await asked()).toHaveLength(2);
      // Open variation goes to the card's branch.
      await page.evaluate(
        () =>
          ((globalThis as unknown as { liveConv: unknown }).liveConv = {
            id: 'c_quiet',
            title: 'Quiet Modernism',
            createdAt: '2026-11-25T00:00:00.000Z',
            messages: []
          })
      );
      await branchOf('Quiet Modernism').click();
      await expect.poll(() => page.evaluate("so.calls('ai.openConversation')")).toEqual([['c_quiet']]);
    });

    it('stays where the author went while a card was being branched, and says where the branch is', async () => {
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate(
        (c) => (globalThis as unknown as { so: { result(r: object): void } }).so.result({ summary: 'Two to try.', directions: c }),
        CARDS
      );
      expect(await page.locator('[data-message-id="m_live"] .reply-outcome-label').innerText()).toBe('Answered, site unchanged');
      await page.evaluate(() => {
        const w = globalThis as unknown as { answers: Record<string, unknown>; releaseBranch: (r: unknown) => void };
        w.answers['ai.branchDirections'] = new Promise((r) => (w.releaseBranch = r));
      });
      await branchOf('Warm Craft').click();
      await expect.poll(() => page.evaluate<unknown[][]>("so.calls('ai.branchDirections')")).toHaveLength(1);
      // Another conversation opened meanwhile; main finds the card had a branch already.
      await page.evaluate("so.show({ id: 'c_other', title: 'Other', createdAt: '2026-11-24T00:00:00.000Z', messages: [] })");
      await page.evaluate(() =>
        (globalThis as unknown as { releaseBranch: (r: unknown) => void }).releaseBranch({
          ok: true,
          branches: [{ directionId: 'dd_craft0000', conversationId: 'c_craft', existing: true }]
        })
      );
      await expect.poll(() => page.evaluate<string[]>('so.toasts()')).toContainEqual('“Warm Craft” already has a variation.');
      expect(await page.evaluate('so.shown()')).toBe('c_other');
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([]);
    });

    it('leaves the author choosing in the conversation manager when a card’s branch is found meanwhile', async () => {
      await listed([]);
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate(
        (c) => (globalThis as unknown as { so: { result(r: object): void } }).so.result({ summary: 'Two to try.', directions: c }),
        CARDS
      );
      const shown = await page.evaluate<string>('so.shown()');
      await page.evaluate(() => {
        const w = globalThis as unknown as { answers: Record<string, unknown>; releaseBranch: (r: unknown) => void };
        w.answers['ai.branchDirections'] = new Promise((r) => (w.releaseBranch = r));
      });
      await branchOf('Warm Craft').click();
      await expect.poll(() => page.evaluate<unknown[][]>("so.calls('ai.branchDirections')")).toHaveLength(1);
      // The author opens the manager to choose a conversation, which moves nothing until they choose.
      await page.getByRole('button', { name: /Conversations and branches/ }).click();
      await page.locator('[data-branch-action="manage"]').click();
      const manager = page.getByRole('dialog', { name: 'AI conversations' });
      await manager.waitFor();
      await page.evaluate(() =>
        (globalThis as unknown as { releaseBranch: (r: unknown) => void }).releaseBranch({
          ok: true,
          branches: [{ directionId: 'dd_craft0000', conversationId: 'c_craft', existing: true }]
        })
      );
      // The branch is said, never opened over the author's choice.
      await expect.poll(() => page.evaluate<string[]>('so.toasts()')).toContainEqual('“Warm Craft” already has a variation.');
      expect(await page.evaluate("so.calls('ai.openConversation')")).toEqual([]);
      expect(await page.evaluate('so.shown()')).toBe(shown);
      expect(await manager.count()).toBe(1);
    });
  });

  it('says there is nothing to search or copy in an empty conversation, and keeps the command (#4542)', async () => {
    await page.evaluate('so.done()');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.fill('/clear');
    await box.press('Enter');
    await page.waitForFunction('so.confirming() !== null');
    await page.evaluate('so.confirm(true)');
    await page.waitForFunction("so.shown() === 'c_new'");
    await page.waitForFunction("so.toasts().includes('Started a new conversation.')");
    for (const [command, verb] of [
      ['/find', 'search'],
      ['/export', 'copy']
    ]) {
      await box.fill(command);
      await box.press('Enter');
      expect(await page.evaluate<string[]>('so.toasts()')).toContain(`This conversation is empty: there is nothing to ${verb} yet.`);
      expect(await box.inputValue()).toBe(command);
    }
    expect(await page.locator('.chat-find').count()).toBe(0);
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
  });

  it('shows a described choice as its label over a muted line, and answers with the label in one click or key (#2537)', async () => {
    const question = {
      text: 'How should the case studies be set up?',
      choices: ['A Collection', 'Separate pages', 'Not sure yet'],
      choiceDescriptions: ['One shared template; each case study is an entry you fill in.', 'Each page laid out on its own.', null]
    };
    await page.evaluate(`so.askWith(${JSON.stringify(question)})`);
    const card = page.locator('.question-card');
    await card.waitFor();
    // The button is named by its label alone, the answer it sends; its line describes it, to sight and to a screen reader.
    const described = card.getByRole('button', { name: 'A Collection', exact: true });
    expect(await described.locator('.choice-label').innerText()).toBe('A Collection');
    expect(await described.locator('.choice-description').innerText()).toBe(
      'One shared template; each case study is an entry you fill in.'
    );
    const describedBy = await described.getAttribute('aria-describedby');
    expect(await page.evaluate(`document.getElementById(${JSON.stringify(describedBy)})?.textContent`)).toBe(
      'One shared template; each case study is an entry you fill in.'
    );
    // A plain choice beside it stays one line, with nothing describing it.
    const plain = card.getByRole('button', { name: 'Not sure yet', exact: true });
    expect(await plain.getAttribute('aria-describedby')).toBeNull();
    expect(await plain.locator('.choice-description').count()).toBe(0);
    // Tab reaches the choices in order, and Enter answers with the label alone.
    await card.getByRole('button', { name: 'Separate pages', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate('document.activeElement?.textContent')).toContain('A Collection');
    await page.keyboard.press('Enter');
    await page.waitForFunction("so.calls('ai.answer').length === 1");
    expect(await page.evaluate("so.calls('ai.answer')")).toEqual([['run_live', 'q1', 'A Collection']]);
  });

  it('answers a described choice with its label in one click (#2537)', async () => {
    await page.evaluate(
      `so.askWith(${JSON.stringify({ text: 'Which URL structure?', choices: ['/work/name', '/name'], choiceDescriptions: ['Grouped under one address.', 'Each at the top level.'] })})`
    );
    await page.locator('.question-card').getByRole('button', { name: '/name', exact: true }).click();
    await page.waitForFunction("so.calls('ai.answer').length === 1");
    expect(await page.evaluate("so.calls('ai.answer')")).toEqual([['run_live', 'q1', '/name']]);
  });

  it('never sends `/clear` as the answer to the AI’s question (#1356)', async () => {
    await page.evaluate('so.ask()');
    const box = page.getByRole('textbox', { name: 'Your answer', exact: true });
    await box.fill('/clear');
    // Enter and Run each say why, and neither answers.
    await box.press('Enter');
    expect(await page.evaluate<string[]>('so.toasts()')).toEqual([expect.stringContaining('waiting for your answer')]);
    await page.getByRole('button', { name: 'Run /clear' }).click();
    expect(await page.evaluate<string[]>('so.toasts()')).toHaveLength(2);
    expect(await page.evaluate("so.calls('ai.answer')")).toEqual([]);
    expect(await page.evaluate('so.confirming()')).toBeNull();
    expect(await box.inputValue()).toBe('/clear');
  });

  it('brings an unapplied edit back to the composer without sending, leaving ordinary answers alone', async () => {
    await page.evaluate("so.ended('no-changes')");
    const retry = page.locator('[data-message-id="m_live"]').getByRole('button', { name: 'Edit and try again' });
    await page.evaluate('so.result({ ask: false })');
    expect(await retry.count()).toBe(0);
    await page.evaluate("so.result({ ask: true, checks: [{ status: 'issue', text: 'Broken link.' }] })");
    expect(await retry.count()).toBe(0);
    await page.evaluate("so.result({ ask: false, checks: [{ status: 'issue', text: 'No change was made.' }] })");
    await retry.click();
    await expect.poll(() => page.evaluate('so.draft()')).toBe('And the last one?');
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
  });

  it('offers the billing page, not a rewrite of the request, when the account has no credit (#3388)', async () => {
    // The run has ended, so the composer would otherwise take the request back.
    await page.evaluate("so.ended('failed')");
    await page.evaluate(
      "so.result({ status: 'failed', ask: false, repair: 'billing', summary: 'The AI request failed: no remaining credit.' }, { provider: 'openai', id: 'gpt-a', label: 'GPT A' })"
    );
    const card = page.locator('[data-message-id="m_live"] .result-card');
    await card.getByRole('button', { name: 'Open billing' }).click();
    expect(await page.evaluate("calls.filter((c) => c[0] === 'app.openExternal').map((c) => c[1][0])")).toEqual([
      'https://platform.openai.com/settings/organization/billing/overview'
    ]);
    expect(await card.getByRole('button', { name: /Edit and try again|Update API key/ }).count()).toBe(0);
  });

  it('offers Settings at the Developer mode switch under a turn that says the request needs it, keeping the conversation (#1329)', async () => {
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Unsent words');
    await page.evaluate('so.blocked()');
    const turn = page.locator('[data-message-id="m_live"]');
    const offer = turn.locator('.developer-mode-offer');
    await expect.poll(() => offer.innerText()).toContain('Turn it on in App settings › General, then ask again for what needs code.');
    // Earlier turns offer nothing.
    expect(await page.locator('.developer-mode-offer').count()).toBe(1);
    await offer.getByRole('button', { name: 'Open App settings' }).click();
    // Settings opens over the chat at the switch; turning it on stays the user's to do there.
    expect(await page.evaluate('so.modal()')).toEqual({ kind: 'settings', tab: 'general', focus: 'developer-mode' });
    expect(await page.evaluate("so.calls('app.setSettings')")).toEqual([]);
    expect(await page.locator('.chat-log [data-message-id]').count()).toBe(2 * TURNS + 2);
    expect(await page.getByRole('textbox', { name: 'Message', exact: true }).inputValue()).toBe('Unsent words');
    // The request repeats the one before it, so its target is not said again while there is nothing to retry.
    const caption = page.locator('[data-message-id="m_q"] .ctx');
    expect(await caption.count()).toBe(0);
    // Once it is on, the turn says to ask again instead.
    await page.evaluate('so.developerMode()');
    await expect.poll(() => offer.innerText()).toContain('Developer mode is on now. Ask again, as an edit, for what needs code.');
    // The request it would put back shows its target, which the retry carries on with.
    await expect.poll(() => caption.count()).toBe(1);
    // One click puts the request back in the box, as an edit, once the draft there may be replaced (#2049).
    expect(await offer.getByRole('button').count()).toBe(1);
    await offer.getByRole('button', { name: 'Edit and try again' }).click();
    await expect.poll(() => page.evaluate('so.confirming()')).toBe('Replace your draft?');
    await page.evaluate('so.confirm(true)');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect.poll(() => box.inputValue()).toBe('And the last one?');
    expect(await page.evaluate('so.chatMode()')).toBe('edit');
    // A question said no scope: as an edit it keeps to the page it was asked on, never the whole site unasked.
    expect(await page.evaluate('so.scope()')).toBe('page');
    await expect.poll(() => page.evaluate<boolean>("document.activeElement?.matches('.composer textarea') ?? false")).toBe(true);
  });

  it('heads a turn that kept changes beside what needs Developer mode Partly done, and puts its request back in one click once it is on (#2049)', async () => {
    await page.evaluate('so.partlyDone()');
    const turn = page.locator('[data-message-id="m_live"]');
    await expect.poll(() => turn.locator('.result-title').innerText()).toBe('Partly done');
    // What is left waits on the setting, not another pass: nothing to continue.
    expect(await turn.getByRole('button', { name: 'Continue' }).count()).toBe(0);
    const offer = turn.locator('.developer-mode-offer');
    expect(await offer.getByRole('button', { name: 'Edit and try again' }).count()).toBe(0);
    await page.evaluate('so.developerMode()');
    await offer.getByRole('button', { name: 'Edit and try again' }).click();
    // An empty box takes the request without asking, and nothing is sent: the author trims it first.
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect.poll(() => box.inputValue()).toBe('And the last one?');
    expect(await page.evaluate('so.confirming()')).toBeNull();
    expect(await page.evaluate("so.calls('ai.send')")).toEqual([]);
    expect(await page.evaluate('so.chatMode()')).toBe('edit');
    await expect.poll(() => page.evaluate<boolean>("document.activeElement?.matches('.composer textarea') ?? false")).toBe(true);
  });

  it('offers Settings under the user’s own waiting question that says the request needs Developer mode, never a guest’s (#1329)', async () => {
    const question = 'A working calculator needs Developer mode, which is off. Build a static version instead?';
    await page.evaluate(([q]) => (globalThis as unknown as { so: { ask(t: string, g?: string): void } }).so.ask(q), [question]);
    const offer = page.locator('.question-card .developer-mode-offer');
    await expect.poll(() => offer.innerText()).toContain('then ask again for what needs code once this request finishes');
    await offer.getByRole('button', { name: 'Open App settings' }).click();
    expect(await page.evaluate('so.modal()')).toEqual({ kind: 'settings', tab: 'general', focus: 'developer-mode' });
    // Once it is on, a request that started without it has nothing more to say.
    await page.evaluate('so.developerMode()');
    await expect.poll(() => offer.count()).toBe(0);
  });

  it('offers nothing under a collaborator’s waiting question, whose request never gets code (#1329)', async () => {
    await page.evaluate(() =>
      (globalThis as unknown as { so: { ask(t: string, g?: string): void } }).so.ask(
        'A working calculator needs Developer mode. Build a static version instead?',
        'Ann'
      )
    );
    await page.locator('.question-card').waitFor();
    expect(await page.locator('.question-card .developer-mode-offer').count()).toBe(0);
  });

  it('renders no message while an answer to the AI’s question is typed', async () => {
    await page.evaluate('so.ask()');
    const box = page.getByRole('textbox', { name: 'Your answer', exact: true });
    await box.click();
    const before = await renders();
    await box.pressSequentially('The Services page');
    expect(await box.inputValue()).toBe('The Services page');
    expect((await renders()) - before).toBe(0);
  });
  it('brings back the last message sent with ArrowUp in an empty box, and nothing over text being written (#1410)', async () => {
    await page.evaluate('so.done()');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.click();
    await box.press('ArrowUp');
    expect(await box.inputValue()).toBe('And the last one?');
    expect(await page.evaluate<string>('so.draft()')).toBe('And the last one?');
    // The caret is at the end, to go on writing.
    await page.waitForFunction(`document.activeElement?.selectionStart === ${'And the last one?'.length}`);
    // With text in the box, ArrowUp only moves the caret.
    await box.fill('Draft');
    await box.press('ArrowUp');
    expect(await box.inputValue()).toBe('Draft');
    // Nothing is sent by it.
    expect(await page.evaluate<number>("so.calls('ai.send').length")).toBe(0);
  });

  it('imports an image pasted into the box, and leaves text to paste as text (#1410)', async () => {
    await page.evaluate('so.done()');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.click();
    // A paste as the clipboard gives it: a picture, words, or both. Says whether the box kept it from pasting natively.
    const paste = (withImage: boolean, text = '') =>
      page.evaluate<boolean>(`(() => {
        const data = new DataTransfer();
        if (${withImage}) data.items.add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' }));
        if (${JSON.stringify(text)}) data.setData('text/plain', ${JSON.stringify(text)});
        const e = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
        document.querySelector('.composer textarea').dispatchEvent(e);
        return e.defaultPrevented;
      })()`);
    expect(await paste(false, 'Just words')).toBe(false);
    expect(await paste(true, 'Words beside a picture of them')).toBe(false);
    expect(await page.evaluate<number>("so.calls('project.stagePastedImages').length")).toBe(0);
    expect(await paste(true)).toBe(true);
    await page.waitForFunction("so.calls('project.releasePastedImages').length > 0");
    // Each call's arguments: the pictures, by type and bytes.
    const staged = await page.evaluate<Array<[Array<{ type: string; bytes: Record<string, number> }>]>>(
      "so.calls('project.stagePastedImages')"
    );
    expect(staged).toHaveLength(1);
    expect(staged[0][0].map((f) => f.type)).toEqual(['image/png']);
    expect(Object.values(staged[0][0][0].bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    // The written picture goes through the import review as a dropped one does, and is removed after.
    expect(await page.evaluate("so.calls('project.reviewImport')")).toEqual([[['/tmp/paste/Pasted image.png'], 'image']]);
    expect(await page.evaluate("so.calls('project.releasePastedImages')")).toEqual([['b1']]);
    // Released only once the review has read it.
    const order = await page.evaluate<string[]>("window.calls.map((c) => c[0]).filter((p) => p.startsWith('project.'))");
    expect(order.indexOf('project.releasePastedImages')).toBeGreaterThan(order.indexOf('project.reviewImport'));
  });

  it('answers a waiting question with a library image, or with a picture pasted into the answer box (#1968)', async () => {
    await page.evaluate('so.library()');
    await page.evaluate("so.ask('Which photo shows Mateo?')");
    await page.getByRole('textbox', { name: 'Your answer', exact: true }).waitFor();
    // The image menu answers the question: the library photo, or one added from the computer.
    await page.getByRole('button', { name: 'Answer with an image', exact: true }).click();
    expect(await page.getByRole('menuitem', { name: 'Add an image from your computer…' }).count()).toBe(1);
    await page.getByRole('menuitem', { name: 'Mateo portrait' }).click();
    await page.waitForFunction("so.calls('ai.answer').length === 1");
    expect(await page.evaluate("so.calls('ai.answer')")).toEqual([['run_live', 'q1', { assetId: 'a_photo1' }]]);
    // A library choice puts the caret back in the answer box once the menu closes.
    await page.waitForFunction("document.activeElement?.getAttribute('aria-label') === 'Your answer'");
    // A picture pasted into the answer box is imported for that question and answers it, never joining the next message.
    await page.evaluate(
      `Object.assign(window.answers, { 'project.reviewImport': { paths: ['/tmp/paste/Pasted image.png'], rows: [] }, 'project.importAssets': { ok: true, assetIds: ['a_new1'] } })`
    );
    const prevented = await page.evaluate<boolean>(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' }));
      const e = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
      document.querySelector('.composer textarea').dispatchEvent(e);
      return e.defaultPrevented;
    })()`);
    expect(prevented).toBe(true);
    await page.waitForFunction("so.calls('ai.answer').length === 2");
    const imported = await page.evaluate<Array<[string[], string, { answering?: unknown }]>>("so.calls('project.importAssets')");
    expect(imported).toHaveLength(1);
    expect(imported[0][0]).toEqual(['/tmp/paste/Pasted image.png']);
    expect(imported[0][1]).toBe('image');
    expect(imported[0][2].answering).toEqual({ runId: 'run_live', questionId: 'q1' });
    // Answered with the image the import returned, never another in the library.
    expect(await page.evaluate("so.calls('ai.answer')[1]")).toEqual(['run_live', 'q1', { assetId: 'a_new1' }]);
    expect(await page.evaluate('so.chatImages()')).toEqual({});
  });

  describe('a follow-up queued while the request runs (#1998)', () => {
    const box = () => page.getByRole('textbox', { name: 'Message', exact: true });
    const card = () => page.locator('.queued-message');
    const items = () => card().locator('.queued-item');
    const sends = () => page.evaluate<unknown[][]>("so.calls('ai.send')");
    const steers = () => page.evaluate<unknown[][]>("so.calls('ai.steer')");
    /** Queue a message with ⌘ or Ctrl and Enter, as the key hint says (#4540). */
    const queue = async (text = 'Now the footer') => {
      await box().fill(text);
      await box().press('ControlOrMeta+Enter');
      await card().waitFor();
    };

    // Queue and Steer beside the model button while the request runs (#5304): at the column's narrowest the model's name
    // keeps a readable part of itself, and every control stays inside the box, rather than the name giving all its room.
    for (const width of [300, 360, 480])
      it(`keeps the model’s name readable beside Queue and Steer in a ${width}px column (#5304)`, async () => {
        // Named whole, so test:changed sees which stylesheets this reads.
        const sheets = [
          'src/renderer/src/styles/tokens.css',
          'src/renderer/src/styles/reset.css',
          'src/renderer/src/styles/primitives.css',
          'src/renderer/src/styles/layout.css',
          'src/renderer/src/panels/Chat.css'
        ].map((f) => readFileSync(resolve(f), 'utf8'));
        const layers = /^@layer [\w, ]+;$/m.exec(readFileSync(resolve('src/renderer/src/styles/index.css'), 'utf8'))?.[0] ?? '';
        await page.addStyleTag({ content: [layers, ...sheets].join('\n') });
        await page.addStyleTag({ content: `#root { width: ${width}px; }` });
        await box().fill('Now the footer');
        await page.getByRole('button', { name: 'Queue', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Steer', exact: true }).waitFor();
        const r = await page.evaluate<{
          label: number;
          name: number;
          spill: number;
          overlap: boolean;
          words: number[];
          dump: string;
        }>(`(() => {
          const foot = document.querySelector('.composer-foot');
          const label = foot.querySelector('.composer-model .label');
          const f = foot.getBoundingClientRect();
          const parts = [...foot.children].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0);
          const overlap = parts.some((b, i) => i > 0 && b.left < parts[i - 1].right - 0.5);
          const spill = Math.max(0, ...parts.map((b) => b.right - f.right), ...parts.map((b) => f.left - b.left));
          // The width of the name's text, as one line with nothing cut.
          const probe = document.createElement('span');
          probe.style.cssText = 'position: absolute; white-space: nowrap; visibility: hidden';
          probe.textContent = label.textContent;
          label.appendChild(probe);
          const name = probe.getBoundingClientRect().width;
          probe.remove();
          const words = [...foot.querySelectorAll('.queue-btn-text')].map((w) => w.getBoundingClientRect().width);
          return { label: label.getBoundingClientRect().width, name, spill, overlap, words, dump: [...foot.children].map((e) => e.className + ':' + Math.round(e.getBoundingClientRect().width)).join(' ') + ' foot:' + Math.round(f.width) };
        })()`);
        // 'test-model', the whole of it, or at least its first several letters.
        expect(r.label, r.dump).toBeGreaterThanOrEqual(Math.min(r.name, 40));
        expect(r.spill, r.dump).toBe(0);
        expect(r.overlap, r.dump).toBe(false);
        // Icons alone below the breakpoint, words where there is room for them.
        if (width < 400)
          expect(
            r.words.every((w) => w <= 1),
            r.dump
          ).toBe(true);
        else
          expect(
            r.words.every((w) => w > 20),
            r.dump
          ).toBe(true);
        if (width < 400) {
          // The hidden word is the tooltip's name.
          await page.getByRole('button', { name: 'Queue', exact: true }).hover();
          await page.locator('.tip').filter({ hasText: 'Queue' }).waitFor();
        }
      });

    it('queues the message with what goes with it, and sends it once the request has ended cleanly', async () => {
      expect(await box().getAttribute('placeholder')).toBe('Steer now or queue a follow-up…');
      await queue();
      // Out of the box and onto its card, with Send now, Edit and Remove; nothing is sent yet, and nothing is said to wait.
      expect(await page.evaluate<string>('so.draft()')).toBe('');
      expect(await card().innerText()).toContain('Now the footer');
      expect(await card().locator('.queued-target').innerText()).toBe('Question about Home');
      expect(await card().getByRole('button', { name: 'Edit' }).count()).toBe(1);
      expect(await card().getByRole('button', { name: 'Remove' }).count()).toBe(1);
      expect(await card().getByRole('button', { name: 'Send now' }).isDisabled()).toBe(false);
      expect(await page.evaluate<string[]>('so.toasts()')).toEqual([]);
      expect(await steers()).toEqual([]);
      // The request's status alone ends nothing: its checks come with its result.
      await page.evaluate("so.ended('no-changes')");
      expect(await sends()).toEqual([]);
      await page.evaluate('so.result({})');
      await expect.poll(sends).toHaveLength(1);
      const [text, ctx, conversationId, recipient] = (await sends())[0] as [string, { mode?: string; pageTitle: string }, string, unknown];
      expect([text, ctx.mode, ctx.pageTitle, conversationId, recipient]).toEqual([
        'Now the footer',
        'ask',
        'Home',
        'c_r',
        { provider: 'local', model: 'test-model', localServer: 'http://127.0.0.1:9/v1' }
      ]);
      await card().waitFor({ state: 'detached' });
      expect(await page.evaluate('so.queued()')).toBeNull();
      // Sent once, whatever renders after it.
      await page.evaluate('so.idle()');
      expect(await sends()).toHaveLength(1);
    });

    it('lets the keyboard fold a long queue away without sending or discarding the follow-ups', async () => {
      await queue('First');
      await queue('Second');
      const summary = card().locator('summary');
      await summary.press('Enter');
      expect(await items().first().isVisible()).toBe(false);
      await queue('Third');
      expect(await items().last().isVisible()).toBe(false);
      expect(await summary.innerText()).toContain('3');
      await summary.press('Space');
      await items().last().waitFor();
      expect(await items().locator('.queued-text').allInnerTexts()).toEqual(['First', 'Second', 'Third']);
      expect(await sends()).toEqual([]);
      expect(await steers()).toEqual([]);
    });

    it('says what happened to a follow-up left in another chat and shows one Send action when it is the only item', async () => {
      await queue();
      await page.evaluate('so.secondQuestion()');
      await page.locator('[data-paused-elsewhere="1"]').waitFor();
      expect(await page.evaluate('so.queueAll().c_r.paused')).toBe('You switched conversations.');
      await page.evaluate('so.firstAgain()');
      await card()
        .getByText(/You switched conversations/)
        .waitFor();
      expect(await page.locator('[data-paused-elsewhere]').count()).toBe(0);
      expect(await card().getByRole('button', { name: 'Resume' }).count()).toBe(0);
      expect(await card().getByRole('button', { name: 'Send now' }).count()).toBe(1);
      expect(await sends()).toEqual([]);
    });

    it('queues several, and sends them one at a time, each once the request before it has ended cleanly (#4540)', async () => {
      await queue('Now the footer');
      await queue('And the header');
      expect(await items().count()).toBe(2);
      expect(await items().nth(0).innerText()).toContain('Now the footer');
      expect(await items().nth(1).innerText()).toContain('And the header');
      expect(await card().locator('.queued-head').innerText()).toContain('to send in order');
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      await expect.poll(sends).toHaveLength(1);
      expect(((await sends())[0] as [string])[0]).toBe('Now the footer');
      // The second waits for the request the first started, however long it takes to arrive.
      await expect.poll(() => items().count()).toBe(1);
      await page.evaluate("so.begun('run_next')");
      expect(await sends()).toHaveLength(1);
      await page.evaluate("so.finished('run_next')");
      await expect.poll(sends).toHaveLength(2);
      expect(((await sends())[1] as [string])[0]).toBe('And the header');
      await card().waitFor({ state: 'detached' });
    });

    it('pauses the rest when a request they wait for fails, and goes on from the first with Resume (#4540)', async () => {
      await queue('Now the footer');
      await queue('And the header');
      await page.evaluate("so.ended('failed')");
      await page.evaluate("so.result({ status: 'failed', summary: 'The server did not answer.' })");
      await expect.poll(() => card().locator('.queued-head').innerText()).toBe('Paused: The request before it did not succeed.');
      expect(await sends()).toEqual([]);
      await card().getByRole('button', { name: 'Resume' }).click();
      await expect.poll(sends).toHaveLength(1);
      expect(((await sends())[0] as [string])[0]).toBe('Now the footer');
      // Resumed: the second follows the first as before.
      await expect.poll(() => card().locator('.queued-head').innerText()).toContain('Queued');
      await page.evaluate("so.begun('run_next')");
      await page.evaluate("so.finished('run_next')");
      await expect.poll(sends).toHaveLength(2);
    });

    it('steers the running request with Enter, keeping the draft out of the queue (#4540)', async () => {
      await page.evaluate("window.answers['ai.steer'] = { ok: true }");
      await box().fill('Use a warmer tone');
      await box().press('Enter');
      await expect.poll(steers).toEqual([['run_live', 'Use a warmer tone']]);
      expect(await page.evaluate<string>('so.draft()')).toBe('');
      expect(await page.evaluate('so.queued()')).toBeNull();
      expect(await sends()).toEqual([]);
      // The Steer button does the same.
      await box().fill('And shorter');
      await page.getByRole('button', { name: 'Steer' }).click();
      await expect.poll(steers).toHaveLength(2);
    });

    it('keeps a steered message in the box until main takes it, and sends or queues nothing else meanwhile (#4540)', async () => {
      await page.evaluate("void (window.answers['ai.steer'] = new Promise((resolve) => (window.releaseSteer = resolve)))");
      await box().fill('Use a warmer tone');
      await box().press('Enter');
      await expect.poll(steers).toHaveLength(1);
      expect(await page.evaluate<string>('so.draft()')).toBe('Use a warmer tone');
      // Neither queued nor steered again while it is on its way.
      await box().press('ControlOrMeta+Enter');
      expect(await page.getByRole('button', { name: 'Queue' }).isDisabled()).toBe(true);
      expect(await page.evaluate('so.queued()')).toBeNull();
      // Nor sent as a request of its own once the request has ended, before main has answered.
      await page.evaluate('so.done()');
      await page.evaluate('so.idle()');
      const sendButton = page.getByRole('button', { name: 'Send', exact: true });
      await sendButton.waitFor();
      expect(await sendButton.isDisabled()).toBe(true);
      await box().press('Enter');
      expect(await sends()).toEqual([]);
      expect(await steers()).toHaveLength(1);
      expect(await page.evaluate<string>('so.draft()')).toBe('Use a warmer tone');
      await page.evaluate('window.releaseSteer({ ok: true })');
      await expect.poll(() => page.evaluate<string>('so.draft()')).toBe('');
      expect(await page.evaluate('so.queued()')).toBeNull();
      expect(await sends()).toEqual([]);
    });

    it('queues a message the request no longer takes, or that cannot go into it, and says so (#4540)', async () => {
      await page.evaluate(
        "window.answers['ai.steer'] = { ok: false, message: 'The request is finishing, so your message can’t be added to it.' }"
      );
      await box().fill('Use a warmer tone');
      await box().press('Enter');
      await card().waitFor();
      expect(await card().innerText()).toContain('Use a warmer tone');
      expect(await page.evaluate<string[]>('so.toasts()')).toContainEqual(
        expect.stringContaining('It was queued to go after the request.')
      );
      // An edit while a question runs is never sent into it, and the composer says so before it is sent: the box, the
      // key hint and Steer all say queue, with the reason under the chips, and Enter queues it.
      await page.evaluate("so.setChatMode('edit')");
      await box().fill('Make the heading bold');
      await expect
        .poll(() => page.locator('.composer-steer-why').innerText())
        .toBe('Press ↩ to queue your message after this request. It is an edit, and the request running is a question.');
      expect(await box().getAttribute('placeholder')).toBe('Queue a follow-up…');
      expect(await page.getByRole('button', { name: 'Steer', exact: true }).isDisabled()).toBe(true);
      expect((await box().getAttribute('aria-describedby'))?.split(' ')).toContain(
        await page.locator('.composer-steer-why').getAttribute('id')
      );
      await box().press('Enter');
      await expect.poll(() => items().count()).toBe(2);
      expect(await steers()).toHaveLength(1);
      // Its Send now says why it waits.
      expect(await items().nth(1).getByRole('button', { name: 'Send now' }).isDisabled()).toBe(true);
    });

    it('sends a queued message into the request with Send now, and drops one with Remove (#4540)', async () => {
      await page.evaluate("window.answers['ai.steer'] = { ok: true }");
      await queue('Now the footer');
      await queue('And the header');
      await items().nth(1).getByRole('button', { name: 'Remove' }).click();
      await expect.poll(() => items().count()).toBe(1);
      await items().nth(0).getByRole('button', { name: 'Send now' }).click();
      await expect.poll(steers).toEqual([['run_live', 'Now the footer']]);
      await card().waitFor({ state: 'detached' });
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      expect(await sends()).toEqual([]);
    });

    it('holds it when the request asks a question, and sends it only when the author says so', async () => {
      await queue();
      await page.evaluate('so.ask()');
      await expect.poll(() => card().innerText()).toContain('The AI asked you something first.');
      // Answered and finished cleanly: still the author's to send.
      await page.evaluate("so.ended('no-changes')");
      // The turn keeps its question.
      await page.evaluate('so.result({})');
      await card().getByRole('button', { name: 'Send now' }).waitFor();
      expect(await sends()).toEqual([]);
      await card().getByRole('button', { name: 'Send now' }).click();
      await expect.poll(sends).toHaveLength(1);
      await card().waitFor({ state: 'detached' });
    });

    it('holds it when the request is stopped, even if it then finishes cleanly', async () => {
      await queue();
      await page.evaluate('so.stopping()');
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      await expect.poll(() => card().innerText()).toContain('You stopped the request before it.');
      await card().getByRole('button', { name: 'Send now' }).waitFor();
      expect(await sends()).toEqual([]);
    });

    it('holds it when the request before it fails', async () => {
      await queue();
      await page.evaluate("so.ended('failed')");
      await page.evaluate("so.result({ status: 'failed', summary: 'The server did not answer.' })");
      await expect.poll(() => card().innerText()).toContain('The request before it did not succeed.');
      expect(await sends()).toEqual([]);
    });

    it('holds it from the Stop press, even when the request ends cleanly before main hears it', async () => {
      await queue();
      await page.getByRole('button', { name: /^Stop/ }).click();
      expect(await page.evaluate("so.calls('ai.stop')")).toEqual([['run_live']]);
      // No stopping status: the request had already finished.
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      await expect.poll(() => card().innerText()).toContain('You stopped the request before it.');
      expect(await sends()).toEqual([]);
    });

    it('holds it when queued while the request is stopping', async () => {
      await page.evaluate('so.stopping()');
      await queue();
      expect(await card().innerText()).toContain('You stopped the request before it.');
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      await card().getByRole('button', { name: 'Send now' }).waitFor();
      expect(await sends()).toEqual([]);
    });

    it('holds it when the model under the box changes after it was queued', async () => {
      // Queued for another model than the request went to, then the box is set back: the earlier messages' model has
      // them all, but the queued one, with what it carries, was written for the other.
      await page.evaluate("so.model('other-model')");
      await queue();
      await page.evaluate("so.model('test-model')");
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      await expect.poll(() => card().innerText()).toContain('Your next message goes to another model now.');
      expect(await sends()).toEqual([]);
    });

    it('treats `/clear` as the command from the Run button during a request too, never queuing it', async () => {
      await box().fill('/clear');
      await page.getByRole('button', { name: 'Run /clear' }).click();
      expect(await page.evaluate<string[]>('so.toasts()')).toContainEqual(expect.stringContaining('once the AI finishes'));
      expect(await page.evaluate('so.queued()')).toBeNull();
      expect(await page.evaluate("so.draft('c_r')")).toBe('/clear');
    });

    it('sends it before a request handed over while the request before it was ending', async () => {
      await page.evaluate('so.reached()');
      await queue();
      // The request's status has ended it, but its result has not arrived: the handed request waits too.
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.hand()');
      expect(await sends()).toEqual([]);
      await page.evaluate('so.result({})');
      await expect.poll(sends).not.toHaveLength(0);
      expect(((await sends())[0] as [string])[0]).toBe('Now the footer');
    });

    it('goes with the conversations Clear history deletes', async () => {
      await page.evaluate('so.stopping()');
      await queue();
      await page.evaluate("so.ended('cancelled')");
      await page.evaluate("so.result({ status: 'cancelled', summary: 'Stopped.' })");
      await page.getByRole('button', { name: /Conversations and branches/ }).click();
      await page.getByRole('button', { name: 'More actions' }).click();
      // The bundle leaves the stylesheets out, so the menu is not placed on screen: the item is pressed where it is.
      await page.getByRole('menuitem', { name: /Clear history/ }).dispatchEvent('click');
      await page.waitForFunction('so.confirming() !== null');
      await page.evaluate('so.confirm(true)');
      await page.waitForFunction("so.shown() === 'c_clear'");
      expect(await page.evaluate<number>('Object.keys(so.queueAll()).length')).toBe(0);
    });

    it('says which designs off the canvas Clear history loses, as main reads them when it is pressed (#5429)', async () => {
      await page.evaluate('so.stopping()');
      await page.evaluate("so.ended('cancelled')");
      await page.evaluate("so.result({ status: 'cancelled', summary: 'Stopped.' })");
      const details = () => page.evaluate<string[]>('so.confirmDetails()');
      const ask = async (lost: unknown) => {
        await page.evaluate(`window.answers['ai.designsLost'] = ${JSON.stringify(lost)}`);
        await page.getByRole('button', { name: /Conversations and branches/ }).click();
        await page.getByRole('button', { name: 'More actions' }).click();
        // The bundle leaves the stylesheets out, so the menu is not placed on screen: the item is pressed where it is.
        await page.getByRole('menuitem', { name: /Clear history/ }).dispatchEvent('click');
        await page.waitForFunction("so.confirming() === 'Clear AI conversation history?'");
      };
      // Two conversations' designs are off the canvas: the canvas's stays, and theirs go.
      await ask(['c_a', 'c_b']);
      expect(await page.evaluate("so.calls('ai.designsLost')")).toEqual([[null, 'w']]);
      expect(await details()).toEqual([
        '2 conversations have designs that aren’t on the canvas, so those go too and can’t be reopened.',
        'The design on the canvas stays, and you can still undo its changes.',
        'Deleted conversations can’t be brought back.'
      ]);
      await page.evaluate('so.confirm(false)');
      await page.waitForFunction('so.confirming() === null');
      // None off the canvas: every change the AI made stays on the site, as before.
      await ask([]);
      expect(await details()).toEqual([
        'Changes the AI made to your site stay, and you can still undo them.',
        'Deleted conversations can’t be brought back.'
      ]);
      await page.evaluate('so.confirm(false)');
      await page.waitForFunction('so.confirming() === null');
      expect(await page.evaluate("so.calls('ai.clearHistory')")).toEqual([]);
      await ask(['c_a']);
      expect((await details())[0]).toBe('A conversation’s design isn’t on the canvas, so it goes too and can’t be reopened.');
      // Confirmed, main is told which it said go, to refuse a clear that would lose another's by now.
      await page.evaluate('so.confirm(true)');
      await expect.poll(() => page.evaluate("so.calls('ai.clearHistory')")).toEqual([['w', ['c_a']]]);
      await page.waitForFunction("so.shown() === 'c_clear'");
    });

    it('pauses the queue when Stop is pressed outside the chat, even if the request then ends cleanly (#4540)', async () => {
      await queue();
      await page.evaluate('so.stopElsewhere()');
      expect(await page.evaluate("so.calls('ai.stop')")).toEqual([['run_live']]);
      // Main finished the request before it heard Stop: no stopping status came, and the queue still waits.
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      await expect.poll(() => card().locator('.queued-head').innerText()).toBe('Paused: You stopped the request before it.');
      expect(await sends()).toEqual([]);
    });

    it('leaves the queue as it was when the author keeps their draft rather than edit a queued message (#4540)', async () => {
      await queue('Now the footer');
      await queue('And the header');
      await box().fill('Something else');
      await items().nth(0).getByRole('button', { name: 'Edit' }).click();
      await page.waitForFunction("so.confirming() === 'Replace your draft?'");
      await page.evaluate('so.confirm(false)');
      await expect.poll(() => card().locator('.queued-head').innerText()).toContain('Queued');
      expect(await items().count()).toBe(2);
      expect(await box().inputValue()).toBe('Something else');
      // And it goes when the request ends, as before.
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      await expect.poll(sends).toHaveLength(1);
      expect(((await sends())[0] as [string])[0]).toBe('Now the footer');
    });

    it('puts it back in the box with Edit, and drops it with Remove', async () => {
      await queue();
      await card().getByRole('button', { name: 'Edit' }).click();
      await card().waitFor({ state: 'detached' });
      expect(await page.evaluate<string>('so.draft()')).toBe('Now the footer');
      // Queued again, then removed: gone, and never sent.
      await box().press('ControlOrMeta+Enter');
      await card().waitFor();
      await card().getByRole('button', { name: 'Remove' }).click();
      await card().waitFor({ state: 'detached' });
      expect(await page.evaluate<string>('so.draft()')).toBe('');
      await page.evaluate("so.ended('no-changes')");
      await page.evaluate('so.result({})');
      expect(await sends()).toEqual([]);
    });
  });
});
