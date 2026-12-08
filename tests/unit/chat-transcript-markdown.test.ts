/**
 * Copy chat as Markdown (#4541): the conversation's requests and replies in order under their own headings, with
 * attachments by name and the questions asked on the way, never its steps or tool output, capped at a size the
 * clipboard takes with a notice where it stops.
 */
import { describe, expect, it } from 'vitest';
import type { ChatMessage, Conversation } from '@shared/api';
import { mentionToken } from '@shared/chat-mentions';
import {
  COMPACTED_NOTE,
  TRUNCATED_NOTICE,
  plainMarkdown,
  transcriptMarkdown,
  transcriptMatcher
} from '../../src/renderer/src/panels/chat/transcript';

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
  it('marks where the conversation was compacted (#4543), after the last message it took in', () => {
    const messages = [user('u1', 'First ask'), reply('a1', 'First reply'), user('u2', 'Second ask'), reply('a2', 'Second reply')];
    const { markdown } = transcriptMarkdown({
      ...chat(messages),
      compactions: [
        { throughId: 'a1', time },
        { throughId: 'gone', time }
      ]
    });
    expect(markdown.split(COMPACTED_NOTE)).toHaveLength(2);
    expect(markdown.indexOf('First reply')).toBeLessThan(markdown.indexOf(COMPACTED_NOTE));
    expect(markdown.indexOf(COMPACTED_NOTE)).toBeLessThan(markdown.indexOf('Second ask'));
    expect(transcriptMarkdown(chat(messages)).markdown).not.toContain(COMPACTED_NOTE);
    // After the second reply, the note follows it, not the first.
    const later = transcriptMarkdown({ ...chat(messages), compactions: [{ throughId: 'a2', time }] }).markdown;
    expect(later.indexOf(COMPACTED_NOTE)).toBeGreaterThan(later.indexOf('Second reply'));
    // Each compaction has its note.
    const both = transcriptMarkdown({
      ...chat(messages),
      compactions: [
        { throughId: 'a1', time },
        { throughId: 'a2', time }
      ]
    }).markdown;
    expect(both.split(COMPACTED_NOTE)).toHaveLength(3);
  });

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
        // A finished turn is copied as its result says it, not the words it streamed on the way.
        reply('a2', 'Done.', { text: 'Working on it' })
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
          questions: [
            { id: 'q1', text: 'Which heading?', answered: 'The first\n```\n# not a heading' } as never,
            { id: 'q2', text: 'And the footer?' } as never
          ]
        }
      ])
    );
    expect(markdown).toContain('## Sam (guest)\n\nTidy @About');
    // Every line of an answer stays in its quote, its fence closed there, so nothing in it reaches the document.
    expect(markdown).toContain(
      '## Assistant\n\n> **Question:** Which heading?\n>\n> **Answer:** The first\n> ```\n> # not a heading\n> ```\n\n' +
        '> **Question:** And the footer?\n>\n> **Answer:** Not answered\n\nWorking on the About page'
    );
  });

  it('writes what the author added while a request ran where the model heard it, and one never heard last (#4540)', () => {
    const page = mentionToken({ kind: 'page', pageId: 'p_about', label: 'About' });
    const turn = reply('a1', 'Done.', {
      questions: [
        { id: 'q1', text: 'Which heading?', choices: [], answered: 'The first' },
        { id: 'q2', text: 'And the footer?', choices: [], answered: 'Yes' }
      ],
      steers: [
        { id: 's1', text: `Also ${page}`, time, heard: true, asked: 1 },
        { id: 's2', text: 'Keep it short', time, heard: true, asked: 2 },
        { id: 's3', text: 'And bold', time }
      ]
    });
    const { markdown } = transcriptMarkdown(chat([user('u1', 'Fix the headings'), turn]));
    expect(markdown).toContain(
      '## Assistant\n\n> **Question:** Which heading?\n>\n> **Answer:** The first\n\n> **You added:** Also @About\n\n' +
        '> **Question:** And the footer?\n>\n> **Answer:** Yes\n\n> **You added:** Keep it short\n\n' +
        '> **You added, not picked up:** And bold\n\nDone.'
    );
  });

  it('closes a code fence a reply left open, so it cannot take in the next heading', () => {
    const { markdown } = transcriptMarkdown(chat([reply('a1', 'Here:\n```ts\nconst a = 1;'), user('u2', 'Thanks')]));
    expect(markdown).toContain('const a = 1;\n```\n\n## You\n\nThanks');
    const long = transcriptMarkdown(chat([reply('a1', '~~~~\n~~~\nstill code')])).markdown;
    expect(long).toContain('~~~~\n~~~\nstill code\n~~~~\n');
    // Words after a closing marker make it part of the code, and a Windows line end changes nothing.
    expect(transcriptMarkdown(chat([reply('a1', '```\n``` not a close\ncode')])).markdown).toContain('code\n```\n');
    expect(transcriptMarkdown(chat([reply('a1', 'Here:\r\n```ts\r\nconst a = 1;')])).markdown).toContain('const a = 1;\n```\n');
  });

  it('leaves closed fences and inline triple backticks as they are', () => {
    const words = 'Run ```npm ci``` first.\n```literal```\n\n```\ncode\n```\nAfter.';
    const { markdown } = transcriptMarkdown(chat([reply('a1', words), user('u2', 'Ok')]));
    expect(markdown).toContain(`${words}\n\n## You\n\nOk`);
  });

  it('leaves out a turn that has said nothing yet', () => {
    const { markdown } = transcriptMarkdown(
      chat([
        user('u1', 'Hi'),
        { id: 'a1', role: 'assistant', text: '', time },
        { id: 'a2', role: 'assistant', text: '', time, questions: [{ id: 'q', text: 'Which page?' } as never] }
      ])
    );
    expect(markdown).toBe(
      '# Homepage tweaks\n\n## You\n\nHi\n\n## Assistant\n\n> **Question:** Which page?\n>\n> **Answer:** Not answered\n'
    );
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

  it('cuts into a section that does not fit at a word, closing the fence it is in', () => {
    const code = Array.from({ length: 400 }, (_, i) => `line ${i} 😀 café`).join('\n');
    const max = 4 * 1024;
    const { markdown, truncated } = transcriptMarkdown(
      chat([user('u1', 'Show me'), reply('a1', `Here:\n\n\`\`\`\n${code}\n\`\`\``)]),
      null,
      max
    );
    expect(truncated).toBe(true);
    const bytes = new TextEncoder().encode(markdown).length;
    expect(bytes).toBeLessThanOrEqual(max);
    // Most of the room went to the reply, which was cut, not dropped.
    expect(bytes).toBeGreaterThan(max - 400);
    expect(markdown).toMatch(/## Assistant\n\nHere:\n\n```\nline 0 😀 café\n[\s\S]*\n```\n\n---\n\n_This copy stops here/);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(markdown)).toBe(false);
  });

  it('fits exactly at the cap without a notice, counting bytes rather than characters', () => {
    const c = chat([user('u1', 'Héllo 😀')]);
    const whole = transcriptMarkdown(c).markdown;
    const bytes = new TextEncoder().encode(whole).length;
    expect(bytes).toBeGreaterThan(whole.length);
    expect(transcriptMarkdown(c, null, bytes)).toEqual({ markdown: whole, truncated: false });
    const short = transcriptMarkdown(c, null, bytes - 1);
    expect(short.truncated).toBe(true);
    expect(new TextEncoder().encode(short.markdown).length).toBeLessThanOrEqual(bytes - 1);
  });

  it('copies a stored result without its list of changes', () => {
    const broken = reply('a1', 'It failed.', {});
    broken.result = { status: 'failed', summary: 'It failed.' } as never;
    expect(transcriptMarkdown(chat([broken])).markdown).toContain('## Assistant\n\nIt failed. Nothing on your site was changed.');
  });

  it('escapes names that would read as a list number, an entity or formatting', () => {
    const { markdown } = transcriptMarkdown(
      chat([
        user('u1', 'See', {
          images: [
            { assetId: 'as_1', name: '1. draft.md' },
            { assetId: 'as_2', name: 'R&amp;D_notes.pdf' },
            { name: 'no asset.png' } as never
          ]
        })
      ])
    );
    expect(markdown).toContain('Attached:\n- 1\\. draft.md\n- R\\&amp;D\\_notes.pdf\n');
    expect(markdown).not.toContain('no asset.png');
  });
});

describe('transcriptMatcher and plainMarkdown', () => {
  it('ignores case and accents and matches every occurrence', () => {
    const m = transcriptMatcher('zurich')!;
    expect([...m('Zürich and ZURICH')]).toEqual([
      [0, 6],
      [11, 17]
    ]);
    expect([...transcriptMatcher('head')!('Headers ahead')]).toEqual([
      [0, 4],
      [9, 13]
    ]);
    expect(transcriptMatcher('   ')).toBeNull();
  });

  it('takes Markdown markup out of words', () => {
    expect(plainMarkdown('Also **reset** billing [address](https://x.test) and `snake_case`')).toBe(
      'Also reset billing address and snake_case'
    );
    expect(plainMarkdown('## Heading\n- item one\n1. first')).toBe('Heading\nitem one\nfirst');
    expect(plainMarkdown('reset _billing_ address, __really__')).toBe('reset billing address, really');
  });
});
