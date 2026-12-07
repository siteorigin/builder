/**
 * The AI composer's dictation controls (#4536): the microphone with its download ring, the waveform and status under the
 * composer, and the words still being spoken painted at the caret in a dim italic, never inside a mention, while the
 * box's own text stays as it is.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMention } from '@shared/api';
import { mentionToken } from '@shared/chat-mentions';
import { shownDraft } from '../../src/renderer/src/lib/chatMentions';
import { ComposerDictation, type ComposerDictationState } from '../../src/renderer/src/lib/dictation/composer';

vi.mock('../../src/renderer/src/lib/dictation/capture-worklet.ts?worker&url', () => ({ default: 'capture-worklet.js' }));
vi.stubGlobal('document', { body: {}, addEventListener: () => {}, removeEventListener: () => {} });
vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });

// @ts-expect-error TS6142: the Node type-check project sets no --jsx; Vitest compiles the component itself.
const { DictationBar, DictationButton, dictationHint } = await import('../../src/renderer/src/panels/chat/Dictation');
// @ts-expect-error TS6142: as above.
const { MentionMarks } = await import('../../src/renderer/src/panels/chat/Mentions');

const dictation = new ComposerDictation({} as never);
const state = (s: Partial<ComposerDictationState>): ComposerDictationState => ({
  phase: 'idle',
  mode: null,
  download: null,
  partial: '',
  ...s
});
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

describe('the composer’s microphone button', () => {
  it('is a toggle named Dictate, pressed only while listening hands-free', () => {
    const idle = renderToStaticMarkup(createElement(DictationButton, { dictation, state: state({}) }));
    expect(idle).toContain('aria-label="Dictate"');
    expect(idle).toContain('aria-pressed="false"');
    expect(idle).not.toContain('composer-mic-ring');
    const free = renderToStaticMarkup(
      createElement(DictationButton, { dictation, state: state({ phase: 'listening', mode: 'hands-free' }) })
    );
    expect(free).toContain('aria-pressed="true"');
    expect(free).toMatch(/class="icon-btn sm composer-mic on"/);
    const held = renderToStaticMarkup(createElement(DictationButton, { dictation, state: state({ phase: 'listening', mode: 'hold' }) }));
    expect(held).toContain('aria-pressed="false"');
  });

  it('fills a ring as the model downloads', () => {
    const html = renderToStaticMarkup(
      createElement(DictationButton, {
        dictation,
        state: state({ phase: 'downloading', mode: 'hands-free', download: { tier: 'fast', progress: 0.426 } })
      })
    );
    expect(html).toContain('composer-mic-ring');
    expect(html).toContain('stroke-dasharray="42 100"');
  });
});

describe('the row under the composer', () => {
  it('shows nothing but an empty status region while idle', () => {
    const html = renderToStaticMarkup(createElement(DictationBar, { dictation, state: state({}) }));
    expect(html).toBe('<div class="sr-only" role="status"></div>');
  });

  it('shows the waveform and says what dictation is doing from the moment it is pressed', () => {
    const html = renderToStaticMarkup(createElement(DictationBar, { dictation, state: state({ phase: 'starting' }) }));
    expect(html).toContain('composer-wave');
    expect(html.match(/<span style="height:10%"><\/span>/g)).toHaveLength(24);
    expect(text(html)).toBe('Starting the microphone… Starting the microphone…');
    expect(dictationHint(state({ phase: 'listening', mode: 'hands-free' }))).toBe(
      'Listening. Say “new line”, “scratch that” or “send”, or click the microphone to stop.'
    );
    expect(dictationHint(state({ phase: 'listening', mode: 'hold' }))).toBe('Listening. Release to stop.');
    expect(dictationHint(state({ phase: 'finishing' }))).toBe('Finishing…');
  });

  it('shows a download’s percentage, which the status region leaves out', () => {
    const html = renderToStaticMarkup(
      createElement(DictationBar, {
        dictation,
        state: state({ phase: 'downloading', mode: 'hands-free', download: { tier: 'balanced', progress: 0.5 } })
      })
    );
    expect(html).toContain(
      '<div class="sr-only" role="status">Downloading the Balanced dictation model. Dictation starts once it’s ready.</div>'
    );
    expect(html).toContain('<span class="composer-dictation-progress">50%</span>');
  });
});

describe('words still being spoken, in the composer', () => {
  const box = { current: null };
  const marks = (draft: string, interim: { at: number; text: string } | null) =>
    renderToStaticMarkup(createElement(MentionMarks, { shown: shownDraft(draft), box, interim }));

  it('are painted at the caret in a dim italic, with the box’s own words around them', () => {
    const html = marks('Make the heading bigger', { at: 8, text: ' hero' });
    expect(html).toContain('class="composer-marks painted"');
    expect(html).toContain('Make the<em class="composer-interim"> hero</em> heading bigger');
    expect(marks('Make it', { at: 7, text: ' blue' })).toContain('Make it<em class="composer-interim"> blue</em>');
    expect(marks('', { at: 0, text: 'Make it blue' })).toContain('<em class="composer-interim">Make it blue</em>');
  });

  it('go after a mention, never inside its name, and leave the mention marked', () => {
    const hero: ChatMention = { kind: 'section', pageId: 'pg_1', nodeId: 'n_1', label: 'Split hero' };
    const draft = `Move ${mentionToken(hero)} up`;
    // 'Move @Split hero up': the caret inside the name.
    const html = marks(draft, { at: 9, text: ' now' });
    expect(html).toContain('<mark data-start="5">@Split hero</mark><em class="composer-interim"> now</em> up');
    expect(marks(draft, { at: 5, text: 'the ' })).toContain(
      'Move <em class="composer-interim">the </em><mark data-start="5">@Split hero</mark>'
    );
  });

  it('leave the layer as it was without them', () => {
    const html = marks('Make it blue', null);
    expect(html).toBe('<div class="composer-marks" aria-hidden="true"><div>Make it blue</div></div>');
  });
});
