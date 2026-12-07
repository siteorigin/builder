/**
 * Copy chat as Markdown (#4541): the conversation's requests and replies in order under their own headings, with
 * attachments by name and the questions asked on the way, never its steps or tool output, capped at a size the
 * clipboard takes with a notice where it stops.
 */
import { describe, expect, it } from 'vitest';
import type { ChatMessage, Conversation } from '@shared/api';
import { mentionToken } from '@shared/chat-mentions';
import { TRUNCATED_NOTICE, plainMarkdown, transcriptMarkdown, transcriptMatcher } from '../../src/renderer/src/panels/chat/transcript';

const time = '2026-12-07T00:00:00.000Z';
const user = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: 'user', text, time, ...extra });
const reply = (id: string, summary: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: 'assistant',
  text: summary,
  time,
  runId: `run_${id}`,
  activities: [{ id: `a_${id}`, label: 'Read the page', status: 'done', tool: 'read_page', detail: 'raw tool output' }],
  result: { status: 'completed', summary, changes: [{ label: 'Changed the heading' }], validation: [], checks: [], canUndo: false },
  ...extra
});
const chat = (messages: ChatMessage[], title = 'Homepage tweaks'): Pick<Conversation, 'title' | 'messages'> => ({ title, messages });

describe('transcriptMarkdown', () => {
  it('writes the dialogue in order with attachments by name, leaving steps and tool output out', () => {
    const { markdown, truncated } = transcriptMarkdown(
      chat([
        user('u1', 'Make the hero brighter', {
          images: [{ assetId: 'as_1', name: 'hero*final.png' }],
          context: {
            pageId: 'p',
            pageTitle: 'Home',
            selection: null,
            selectionLabel: null,
            viewport: 1280,
            textFiles: [{ id: 'tf_a1', name: 'copy.txt', text: 'SECRET BODY' }],
            copiedComponent: { label: 'Pricing card' } as never
          }
        }),
        reply('a1', 'Brightened the **hero**.'),
        user('u2', ''),
        reply('a2', 'Done.')
      ])
    );
    expect(truncated).toBe(false);
    expect(markdown).toBe(
      [
        '# Homepage tweaks',
        '## You',
        'Make the hero brighter',
        'Attached:\n- hero\\*final.png\n- copy.txt\n- Pricing card',
        '## Assistant',
        'Brightened the **hero**.',
        '## You',
        '## Assistant',
        'Done.'
      ].join('\n\n') + '\n'
    );
    expect(markdown).not.toContain('SECRET BODY');
    expect(markdown).not.toContain('raw tool output');
    expect(markdown).not.toContain('Read the page');
  });

  it('writes mentions as @names, a guest by name, a streaming reply as far as it has come, and questions with answers', () => {
    const { markdown } = transcriptMarkdown(
      chat([
        user('u1', `Tidy ${mentionToken({ kind: 'page', pageId: 'p_about', label: 'About' })}`, { guest: { name: 'Sam', id: 'g1' } }),
        {
          id: 'a1',
          role: 'assistant',
          text: 'Working on the About page',
          time,
          questions: [{ id: 'q1', text: 'Which heading?', answered: 'The first' } as never]
        }
      ])
    );
    expect(markdown).toContain('## Sam (guest)\n\nTidy @About');
    expect(markdown).toContain('## Assistant\n\n> **Question:** Which heading?\n>\n> **Answer:** The first\n\nWorking on the About page');
  });

  it('closes a code fence a reply left open, so it cannot take in the next heading', () => {
    const { markdown } = transcriptMarkdown(chat([reply('a1', 'Here:\n```ts\nconst a = 1;'), user('u2', 'Thanks')]));
    expect(markdown).toContain('const a = 1;\n```\n\n## You\n\nThanks');
  });

  it('leaves out a turn that has said nothing yet', () => {
    const { markdown } = transcriptMarkdown(chat([user('u1', 'Hi'), { id: 'a1', role: 'assistant', text: '', time }]));
    expect(markdown).toBe('# Homepage tweaks\n\n## You\n\nHi\n');
  });

  it('stops within the cap with a notice, keeping whole sections and never half a character', () => {
    const many = Array.from({ length: 40 }, (_, i) => [
      user(`u${i}`, `Request ${i} ` + 'é'.repeat(200)),
      reply(`a${i}`, `Reply ${i} ` + '😀'.repeat(200))
    ]).flat();
    const max = 8 * 1024;
    const { markdown, truncated } = transcriptMarkdown(chat(many), null, max);
    expect(truncated).toBe(true);
    expect(new TextEncoder().encode(markdown).length).toBeLessThanOrEqual(max);
    expect(markdown.endsWith(`---\n\n${TRUNCATED_NOTICE}\n`)).toBe(true);
    expect(markdown.startsWith('# Homepage tweaks\n\n## You\n\nRequest 0')).toBe(true);
    expect(markdown).not.toContain('�');
    // A lone surrogate would be half an emoji.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(markdown)).toBe(false);
  });

  it('fits exactly at the cap without a notice', () => {
    const c = chat([user('u1', 'Hi')]);
    const whole = transcriptMarkdown(c).markdown;
    const bytes = new TextEncoder().encode(whole).length;
    expect(transcriptMarkdown(c, null, bytes)).toEqual({ markdown: whole, truncated: false });
    expect(transcriptMarkdown(c, null, bytes - 1).truncated).toBe(true);
  });
});

describe('transcriptMatcher and plainMarkdown', () => {
  it('ignores case and accents and matches every occurrence', () => {
    const m = transcriptMatcher('zurich')!;
    expect([...m('Zürich and ZURICH')]).toEqual([
      [0, 6],
      [11, 17]
    ]);
    expect(transcriptMatcher('   ')).toBeNull();
  });

  it('takes Markdown markup out of words', () => {
    expect(plainMarkdown('Also **reset** billing [address](https://x.test) and `code`')).toBe('Also reset billing address and code');
  });
});
