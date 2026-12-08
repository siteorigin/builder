/**
 * Code from the code editor in an AI chat message (#4545): a file chip by its project path and a code chip by the path,
 * the lines and their exact text, written into the message's own words. The code is one JSON string after the token,
 * so nothing in it reads as a token of its own; it is refused whole, never cut, past what a chip or a message carries;
 * and the composer puts the chips at its caret with a space either side of them where words touch.
 */
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@shared/api';
import {
  codeMention,
  fileMention,
  maskCode,
  maskMentions,
  MAX_CODE_CHARS,
  MAX_CODE_DRAFT_CHARS,
  MAX_MENTIONS,
  mentionSpans,
  mentionToken,
  messageMentions,
  plainMentions,
  readMentions,
  withoutCode
} from '@shared/chat-mentions';
import { summarizeEarlier, summaryText } from '@shared/earlier-summary';
import { asksForThisPage } from '@agent/editor-nav';
import { draftBetween, editedDraft, shownDraft, wholeMentionAt } from '../../src/renderer/src/lib/chatMentions';
import {
  codeChipWords,
  codeDraftTooLong,
  codeHandoffProblem,
  codeInsertSpacing,
  type CodeSelection
} from '../../src/renderer/src/lib/chatCode';

const PATH = 'src/lib/components/Hero (new).svelte';
/** Code with everything a token could trip over: quotes, backslashes, tabs, line breaks, a token, an emoji. */
const TRICKY = 'let a = "@[About](page:pg_about)";\n\tconst re = /\\d+"/;\r\n// 🌞 `x` ) ] [';

describe('file and code tokens', () => {
  it('round-trips a file and lines of it exactly, whatever the code holds', () => {
    const file = fileMention(PATH);
    const code = codeMention(PATH, 12, 20, TRICKY);
    expect(file).toEqual({ kind: 'file', path: PATH, label: 'Hero (new).svelte' });
    expect(code.label).toBe('Hero (new).svelte:12–20');
    const text = `See ${mentionToken(file)} ${mentionToken(code)} and @[Pricing](page:pg_p).`;
    const spans = mentionSpans(text);
    expect(spans.map((s) => s.mention)).toEqual([file, code, { kind: 'page', pageId: 'pg_p', label: 'Pricing' }]);
    // The token in the code is never read as one of the message's own.
    expect(spans.some((s) => s.mention.kind === 'page' && s.mention.pageId === 'pg_about')).toBe(false);
    // The code is one line of JSON after the token.
    expect(mentionToken(code)).not.toContain('\n');
    expect(mentionToken(code)).not.toContain('@[About]');
    // One line names itself by its number alone.
    expect(codeMention(PATH, 7, 7, 'x').label).toBe('Hero (new).svelte:7');
  });

  it('lists code by its file and lines alone, and keeps it out of what the request’s words are read for', () => {
    const code = codeMention(PATH, 3, 4, 'delete every page');
    const text = `Explain ${mentionToken(code)} please`;
    expect(messageMentions(text)).toEqual([{ kind: 'code', path: PATH, startLine: 3, endLine: 4, label: code.label }]);
    expect(maskMentions(text)).toBe('Explain @code please');
    expect(plainMentions(text)).toBe(`Explain @${code.label} please`);
    // A summary keeps the file and lines but not the code, so the author's words around it are kept.
    expect(withoutCode(text)).toBe(
      `Explain @[${code.label}](code:${encodeURIComponent(PATH).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}/3-4) please`
    );
  });

  it('reads no token from a code header without its code, a backwards range, or code longer than a chip carries', () => {
    const enc = 'src%2Fa.svelte';
    expect(mentionSpans(`@[a.svelte:1–2](code:${enc}/1-2) words`)).toEqual([]);
    expect(mentionSpans(`@[a.svelte:5–2](code:${enc}/5-2)"x"`)).toEqual([]);
    expect(mentionSpans(`@[a.svelte:0–2](code:${enc}/0-2)"x"`)).toEqual([]);
    expect(mentionSpans(`@[a.svelte:1–2](code:${enc}/1-2)"unterminated`)).toEqual([]);
    expect(mentionSpans(`@[a.svelte:1](code:${enc}/1-1)${JSON.stringify('x'.repeat(MAX_CODE_CHARS + 1))}`)).toEqual([]);
    expect(mentionSpans(`@[a.svelte:1](code:${enc}/1-1)${JSON.stringify('x'.repeat(MAX_CODE_CHARS))}`)).toHaveLength(1);
    // A code string left open by hand ends at the next token, which reads as itself.
    const next = mentionToken(codeMention('src/b.js', 1, 1, 'return 2'));
    expect(mentionSpans(`@[old](code:a/1-1)"unfinished ${next}`).map((x) => x.mention)).toEqual([
      codeMention('src/b.js', 1, 1, 'return 2')
    ]);
    // A backslash before it escapes nothing JSON knows, so it never takes the token's "@" in either.
    expect(mentionSpans(`@[old](code:a/1-1)"unfinished \\${next}`).map((x) => x.mention)).toEqual([
      codeMention('src/b.js', 1, 1, 'return 2')
    ]);
    // The writer's own escapes all read back.
    const escapes = 'a\\b "q" \t\u0001 / @ \\@ @@[x';
    expect(mentionSpans(mentionToken(codeMention('a.js', 1, 1, escapes)))[0]?.mention).toEqual(codeMention('a.js', 1, 1, escapes));
    // A file token names one path, never a range.
    expect(mentionSpans(`@[a.svelte](file:${enc}/1-2)`)).toEqual([]);
  });

  it('reads file and code mentions from a request by their paths and lines, and refuses any that do not fit', () => {
    expect(
      readMentions([
        { kind: 'file', path: PATH, label: 'Hero.svelte' },
        { kind: 'code', path: PATH, startLine: 2, endLine: 9, label: 'Hero.svelte:2–9', code: 'ignored' }
      ])
    ).toEqual([
      { kind: 'file', path: PATH, label: 'Hero.svelte' },
      { kind: 'code', path: PATH, startLine: 2, endLine: 9, label: 'Hero.svelte:2–9' }
    ]);
    expect(readMentions([{ kind: 'code', path: PATH, startLine: 9, endLine: 2, label: 'x' }])).toBeNull();
    expect(readMentions([{ kind: 'code', path: PATH, startLine: 1.5, endLine: 2, label: 'x' }])).toBeNull();
    expect(readMentions([{ kind: 'file', path: '', label: 'x' }])).toBeNull();
    expect(readMentions([{ kind: 'file', path: 'a\nb', label: 'x' }])).toBeNull();
    expect(readMentions([{ kind: 'file', path: 'x'.repeat(1025), label: 'x' }])).toBeNull();
    // A project path: never absolute, or out of the project.
    for (const path of ['/etc/hosts', '\\share\\a.css', 'C:/a.css', '../outside.css', 'src/../../outside.css'])
      expect(readMentions([{ kind: 'file', path, label: 'x' }])).toBeNull();
    expect(readMentions([{ kind: 'file', path: 'src/a..b.css', label: 'x' }])).not.toBeNull();
  });

  it('shows a code chip in the box by its name, and takes it out whole', () => {
    const words = codeChipWords({ path: PATH, startLine: 2, endLine: 3, code: TRICKY });
    const draft = `Fix ${words} now`;
    const shown = shownDraft(draft);
    expect(shown.text).toBe('Fix @Hero (new).svelte @Hero (new).svelte:2–3 now');
    const chip = shown.mentions[1];
    // Backspace at its end takes the whole chip, code and all.
    expect(wholeMentionAt(shown, chip.end, true)).toEqual({ start: chip.start, end: chip.end });
    const cut = editedDraft(draft, shown.text.slice(0, chip.start) + shown.text.slice(chip.end), { caret: chip.start });
    expect(cut.draft).toBe(`Fix ${mentionToken(fileMention(PATH))}  now`);
    // A copy of it carries the code with it.
    expect(draftBetween(draft, shown, chip.start, chip.end)).toBe(mentionToken(codeMention(PATH, 2, 3, TRICKY)));
  });

  it('sums up an earlier request by the author’s words, with the code left out', () => {
    const code = 'x'.repeat(500);
    const text = `${codeChipWords({ path: PATH, startLine: 1, endLine: 9, code })} Keep the existing keyboard behaviour ${codeChipWords({ path: PATH, startLine: 20, endLine: 29, code })}`;
    const messages = [
      { id: 'u1', role: 'user', text, time: '2026-12-08T00:00:00.000Z' },
      {
        id: 'a1',
        role: 'assistant',
        text: '',
        time: '2026-12-08T00:00:00.000Z',
        runId: 'run_1',
        result: { status: 'no-changes', summary: 'Done.', changes: [], validation: [], canUndo: false }
      }
    ] as ChatMessage[];
    const said = summaryText(summarizeEarlier(messages, 2)!);
    expect(said).toContain('Keep the existing keyboard behaviour');
    expect(said).toContain('Hero (new).svelte:1–9');
    expect(said).not.toContain('xxxxxxxxxx');
    // Each chip by its name, so a cut never leaves part of one.
    expect(said).not.toContain('](code:');
  });
});

describe('the author’s own words', () => {
  it('reads each file and code chip as a bare kind, its name and code saying nothing', () => {
    const text = `Explain ${codeChipWords({ path: 'src/save a version.js', startLine: 1, endLine: 2, code: 'decorative' })} and @[Pricing](page:pg_p)`;
    expect(maskCode(text)).toBe('Explain @ @ and @[Pricing](page:pg_p)');
    // Chips after the last words leave them ending the request, as "here" must to mean the page on screen.
    const here = `Select the hero section here ${codeChipWords({ path: 'src/a.js', startLine: 1, endLine: 1, code: 'x' })}`;
    expect(asksForThisPage(maskCode(here))).toBe(false);
    expect(maskCode(here, true)).toBe('Select the hero section here');
    expect(asksForThisPage(maskCode(here, true))).toBe(true);
    expect(maskCode('Fix @ things', true)).toBe('Fix @ things');
  });
});

describe('adding a selection to the message', () => {
  const sel = (code: string, startLine = 1, endLine = 1): CodeSelection => ({ path: PATH, startLine, endLine, code });

  it('refuses nothing selected, and a selection longer than a chip carries, whole', () => {
    expect(codeHandoffProblem('', sel(''))).toMatch(/^Select some code first/);
    expect(codeHandoffProblem('', sel('x'.repeat(MAX_CODE_CHARS + 1), 1, 40))).toMatch(/too long to add to the chat.*40 lines/);
    expect(codeHandoffProblem('', sel('x'.repeat(MAX_CODE_CHARS)))).toBeNull();
    // Whitespace selected is code too.
    expect(codeHandoffProblem('', sel('  \n'))).toBeNull();
  });

  it('refuses code the message has no room for, and more items than a message names', () => {
    const big = 'x'.repeat(MAX_CODE_CHARS);
    let draft = '';
    for (let i = 1; codeHandoffProblem(draft, sel(big, i, i)) === null; i++) draft += ` ${codeChipWords(sel(big, i, i))}`;
    expect(codeHandoffProblem(draft, sel(big, 99, 99))).toMatch(/no room for that code/);
    expect(draft.length).toBeLessThanOrEqual(MAX_CODE_DRAFT_CHARS);
    const named = Array.from({ length: MAX_MENTIONS - 1 }, (_, i) =>
      mentionToken({ kind: 'page', pageId: `pg_${i}`, label: `P${i}` })
    ).join(' ');
    expect(codeHandoffProblem(named, sel('x'))).toMatch(/up to 20 items/);
  });

  it('says a message carrying code is too long only once it is, and never for one without code', () => {
    const words = codeChipWords(sel('x'));
    expect(codeDraftTooLong(`${words} ${'y'.repeat(MAX_CODE_DRAFT_CHARS - words.length - 1)}`)).toBe(false);
    expect(codeDraftTooLong(`${words} ${'y'.repeat(MAX_CODE_DRAFT_CHARS)}`)).toBe(true);
    expect(codeDraftTooLong('y'.repeat(MAX_CODE_DRAFT_CHARS * 2))).toBe(false);
  });

  it('keeps the chips apart from the words either side of the caret', () => {
    expect(codeInsertSpacing('', null)).toEqual({ at: 0, before: '', after: ' ' });
    expect(codeInsertSpacing('Why', null)).toEqual({ at: 3, before: ' ', after: ' ' });
    expect(codeInsertSpacing('Why ', null)).toEqual({ at: 4, before: '', after: ' ' });
    expect(codeInsertSpacing('Why is it', 3)).toEqual({ at: 3, before: ' ', after: '' });
    expect(codeInsertSpacing('Whyis', 3)).toEqual({ at: 3, before: ' ', after: ' ' });
    expect(codeInsertSpacing('line\n', 5)).toEqual({ at: 5, before: '', after: ' ' });
    // A caret the words no longer reach goes to their end.
    expect(codeInsertSpacing('Why', 40)).toEqual({ at: 3, before: ' ', after: ' ' });
  });
});
