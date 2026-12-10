/**
 * `@` mentions in the AI chat composer (#1999): the token a mention is written as carries its own IDs, so two items
 * that share a name stay apart in the words themselves; the menu finds pages by title or address, the sections of the
 * page shown and of pages already named, the project's own components, collections and entries, and library images
 * and documents; and choosing one writes its token in place of what was typed after the `@`.
 */
import { describe, expect, it } from 'vitest';
import type { ChatMention, ConversationSummary } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { displayName } from '@engine/tree';
import { effectiveTokens } from '@engine/effective-tokens';
import {
  maskMentions,
  MAX_MENTIONS,
  mentionLabel,
  mentionSpans,
  mentionToken,
  messageMentions,
  plainMentions,
  readMentions
} from '@shared/chat-mentions';
import { autoTitle } from '@shared/conversations';
import {
  attachEdit,
  attachmentWords,
  componentDetails,
  draftBetween,
  draftOffset,
  editedDraft,
  filterChipRows,
  insertMention,
  mentionAtCaret,
  mentionMenuShows,
  mentionOptions,
  mentionQuery,
  shownDraft,
  shownOffset,
  swapMentionEdit,
  tokenSiblings,
  wholeMentionAt
} from '../../src/renderer/src/lib/chatMentions';
import { chatContextFor, composerScope } from '../../src/renderer/src/lib/chatTarget';

const asset = (id: string, name: string, kind: 'image' | 'document' | 'font', mime: string): AssetRecord =>
  ({ id, name, file: `static/assets/${id}`, mime, bytes: 1, hash: id, kind, createdAt: '2026-01-01T00:00:00Z' }) as AssetRecord;

/** A business starter with a Journal of two entries, a project component, and an image, a document and a font. */
function project(): ProjectState {
  const state = applyOperations(createStarterState('business', 'Riverside Solar', false), [
    {
      type: 'collection.create',
      collectionId: 'journal',
      name: 'Journal',
      kind: 'editorial',
      route: '/journal/',
      pages: { detail: true, archive: true }
    },
    { type: 'entry.create', collectionId: 'journal', entryId: 'en_panels', title: 'Choosing solar panels', draft: false, body: ['Notes.'] },
    { type: 'entry.create', collectionId: 'journal', entryId: 'en_batteries', title: 'Home batteries', draft: false, body: ['Notes.'] }
  ] as EditOperation[]).state;
  state.components.def_calc = {
    schemaVersion: 1,
    id: 'def_calc',
    componentId: 'def_calc',
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: 'Solar Calculator',
    description: '',
    category: 'content',
    tags: [],
    properties: {},
    parts: {},
    tree: { rootIds: ['n_root'], nodes: { n_root: { id: 'n_root', kind: 'element', tag: 'div', children: [] } } }
  } as ComponentDefinition;
  state.assets.assets.a_roof = asset('a_roof', 'Roof install', 'image', 'image/jpeg');
  state.assets.assets.a_guide = asset('a_guide', 'Solar guide', 'document', 'application/pdf');
  state.assets.assets.a_font = asset('a_font', 'Solar Sans', 'font', 'font/woff2');
  return state;
}

describe('mention tokens', () => {
  const page: ChatMention = { kind: 'page', pageId: 'pg_pricing', label: 'Pricing' };
  const sectionA: ChatMention = { kind: 'section', pageId: 'pg_home', nodeId: 'n_a', label: 'Overview' };
  const sectionB: ChatMention = { kind: 'section', pageId: 'pg_home', nodeId: 'n_b', label: 'Overview' };

  it('round-trips every kind, in the order the message names them', () => {
    const all: ChatMention[] = [
      page,
      sectionA,
      { kind: 'component', definitionId: 'def_calc', label: 'Solar Calculator' },
      { kind: 'collection', collectionId: 'journal', label: 'Journal' },
      { kind: 'entry', collectionId: 'journal', entryId: 'en_panels', label: 'Choosing solar panels' },
      { kind: 'asset', assetId: 'a_roof', label: 'Roof install' },
      { kind: 'token', tokenId: 'color.brand', label: 'Brand' },
      { kind: 'conversation', conversationId: 'c_warm1', label: 'Warm Grid' }
    ];
    const text = `Compare ${all.map(mentionToken).join(' and ')}.`;
    expect(messageMentions(text)).toEqual(all);
    expect(mentionToken(page)).toBe('@[Pricing](page:pg_pricing)');
    expect(mentionToken(sectionA)).toBe('@[Overview](section:pg_home/n_a)');
    expect(mentionToken({ kind: 'token', tokenId: 'color.brand', label: 'Brand' })).toBe('@[Brand](token:color.brand)');
    // A token's one ID: two read as no token at all.
    expect(mentionSpans('@[Brand](token:color.brand/x)')).toEqual([]);
    // A conversation by its ID (#5174), which is only ever a conversation's: anything else is the words it is.
    expect(mentionToken({ kind: 'conversation', conversationId: 'c_warm1', label: 'Warm Grid' })).toBe(
      '@[Warm Grid](conversation:c_warm1)'
    );
    for (const bad of ['@[Warm](conversation:c_warm1/c_x)', '@[Warm](conversation:pg_home)', '@[Warm](conversation:C_UP)'])
      expect(mentionSpans(bad), bad).toEqual([]);
    // Named twice under two names: one item, by its first name.
    expect(messageMentions('@[Warm Grid](conversation:c_warm1) or @[Warm](conversation:c_warm1)')).toEqual([
      { kind: 'conversation', conversationId: 'c_warm1', label: 'Warm Grid' }
    ]);
  });

  it('keeps two items that share a name apart, by position, and names each once', () => {
    const text = `Copy the heading from ${mentionToken(sectionA)} to ${mentionToken(sectionB)}, then check ${mentionToken(sectionA)} again`;
    expect(mentionSpans(text).map((s) => s.mention)).toEqual([sectionA, sectionB, sectionA]);
    expect(messageMentions(text)).toEqual([sectionA, sectionB]);
    // Deleting the first token leaves the other: the words still say which is which.
    const edited = text.replace(mentionToken(sectionA), 'the top');
    expect(messageMentions(edited)).toEqual([sectionB, sectionA]);
    expect(plainMentions(text)).toBe('Copy the heading from @Overview to @Overview, then check @Overview again');
  });

  it('holds any name and any ID without breaking the token', () => {
    const odd: ChatMention = { kind: 'entry', collectionId: 'a/b (c)', entryId: "it's 100%!", label: 'Plans [new]\nand\\ more' };
    const token = mentionToken(odd);
    expect(token).not.toMatch(/\n/);
    expect(messageMentions(`See ${token}.`)).toEqual([{ ...odd, label: 'Plans new and more' }]);
    expect(mentionLabel('   ')).toBe('Untitled');
    expect(mentionLabel('x'.repeat(200))).toBe(`${'x'.repeat(79)}…`);
    // Cut where a token can still read it: never inside an emoji.
    const emoji = mentionLabel(`${'x'.repeat(78)}😀😀`);
    expect(emoji).toBe(`${'x'.repeat(78)}…`);
    expect(messageMentions(mentionToken({ kind: 'page', pageId: 'p', label: `${'x'.repeat(78)}😀😀` }))).toHaveLength(1);
    // The longest ID a message can carry, in any script, still makes a token that reads back.
    const long: ChatMention = { kind: 'asset', assetId: '图'.repeat(200), label: 'Wide' };
    expect(messageMentions(mentionToken(long))).toEqual([long]);
    // An emoji in an ID is kept whole; only a half of one, which no real ID has, is replaced.
    const emojiId: ChatMention = { kind: 'asset', assetId: 'a_😀', label: 'Smile' };
    expect(messageMentions(mentionToken(emojiId))).toEqual([emojiId]);
    expect(messageMentions(mentionToken({ kind: 'asset', assetId: 'a_\uD83D', label: 'Half' }))).toEqual([
      { kind: 'asset', assetId: 'a_\uFFFD', label: 'Half' }
    ]);
  });

  it('leaves a broken or mismatched token as the words it is', () => {
    expect(messageMentions('@[Pricing](page:)')).toEqual([]);
    expect(messageMentions('@[Pricing](widget:pg_1)')).toEqual([]);
    expect(messageMentions('@[Pricing](page:pg_1/n_2)')).toEqual([]);
    expect(messageMentions('@[Hero](section:pg_1)')).toEqual([]);
    expect(messageMentions('@[Hero](section:pg_1/%E0%A4%A)')).toEqual([]);
    expect(messageMentions('email me at a@[b](page:c')).toEqual([]);
    expect(messageMentions(`@[Long](page:${'x'.repeat(201)})`)).toEqual([]);
  });

  it('lists every item named, so a message naming too many can be refused rather than cut', () => {
    const many = Array.from({ length: MAX_MENTIONS + 5 }, (_, i) => mentionToken({ kind: 'page', pageId: `pg_${i}`, label: `P${i}` })).join(
      ' '
    );
    expect(messageMentions(many).map((m) => (m as { pageId: string }).pageId)).toEqual(
      Array.from({ length: MAX_MENTIONS + 5 }, (_, i) => `pg_${i}`)
    );
  });

  it('tells items apart by kind and by each ID, never by how they join', () => {
    const page: ChatMention = { kind: 'page', pageId: 'x', label: 'X' };
    const component: ChatMention = { kind: 'component', definitionId: 'x', label: 'X' };
    const a: ChatMention = { kind: 'entry', collectionId: 'a/b', entryId: 'c', label: 'E' };
    const b: ChatMention = { kind: 'entry', collectionId: 'a', entryId: 'b/c', label: 'E' };
    expect(messageMentions([page, component, a, b].map(mentionToken).join(' '))).toEqual([page, component, a, b]);
  });

  it('reads the words around the items without their names, and titles a conversation by their names', () => {
    const brief = mentionToken({ kind: 'page', pageId: 'pg_about', label: 'Update the project description' });
    expect(maskMentions(`Compare ${brief} with the homepage`)).toBe('Compare @page with the homepage');
    const text = `Compare ${brief} with home`;
    // As the orchestrator names a conversation by its first request.
    expect(autoTitle(plainMentions(text))).not.toMatch(/\]\(/);
  });

  it('reads what the renderer sent strictly: known kinds with the IDs they need, no more than a message carries', () => {
    expect(readMentions(undefined)).toBeUndefined();
    expect(readMentions([page, sectionA])).toEqual([page, sectionA]);
    // Extra fields never travel on.
    expect(readMentions([{ ...page, evil: true }])).toEqual([page]);
    expect(readMentions([{ kind: 'token', tokenId: 'space.md', label: 'Medium' }])).toEqual([
      { kind: 'token', tokenId: 'space.md', label: 'Medium' }
    ]);
    expect(readMentions([{ kind: 'token', tokenId: '', label: 'Medium' }])).toBeNull();
    expect(readMentions([{ kind: 'conversation', conversationId: 'c_warm1', label: 'Warm Grid' }])).toEqual([
      { kind: 'conversation', conversationId: 'c_warm1', label: 'Warm Grid' }
    ]);
    expect(readMentions([{ kind: 'conversation', conversationId: '../c_x', label: 'Warm Grid' }])).toBeNull();
    expect(readMentions([{ kind: 'conversation', label: 'Warm Grid' }])).toBeNull();
    expect(readMentions([{ kind: 'token', label: 'Medium' }])).toBeNull();
    for (const bad of [
      null,
      'x',
      {},
      [null],
      [{ ...page, label: 'x'.repeat(201) }],
      [{ kind: 'page', label: 'P' }],
      [{ kind: 'widget', id: 'x', label: 'P' }],
      [{ kind: 'section', pageId: 'p', label: 'S' }],
      [{ kind: 'page', pageId: '', label: 'P' }],
      [{ kind: 'page', pageId: 'p' }],
      [{ kind: 'page', pageId: 'x'.repeat(201), label: 'P' }],
      Array.from({ length: MAX_MENTIONS + 1 }, () => page)
    ])
      expect(readMentions(bad), JSON.stringify(bad)?.slice(0, 80)).toBeNull();
  });
});

describe('the @ being typed', () => {
  it('starts the text or follows a space or bracket, and runs to the caret on one line', () => {
    expect(mentionQuery('@', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(mentionQuery('Move @Solar Calc', 16)).toEqual({ start: 5, end: 16, query: 'Solar Calc' });
    expect(mentionQuery('Move (@pri', 10)).toEqual({ start: 6, end: 10, query: 'pri' });
    // The caret in the middle of the words: only what is before it.
    expect(mentionQuery('Move @Solar Calc', 9)).toEqual({ start: 5, end: 9, query: 'Sol' });
  });

  it('is never an email address, a new line, a leading space, or a token already written', () => {
    expect(mentionQuery('greg@example', 12)).toBeNull();
    expect(mentionQuery('@solar\nnext', 11)).toBeNull();
    expect(mentionQuery('@ solar', 7)).toBeNull();
    const token = mentionToken({ kind: 'page', pageId: 'pg_1', label: 'Pricing' });
    expect(mentionQuery(`See ${token}`, 4 + token.length)).toBeNull();
    expect(mentionQuery(`See ${token}`, 8)).toBeNull();
    expect(mentionQuery('anything', null)).toBeNull();
    expect(mentionQuery('', 0)).toBeNull();
  });

  it('follows parentheses in a name, and a title as long as an entry can have', () => {
    for (const typed of ['@Pricing (', '@Pricing (2026)', '@hero (1).jpg', '@1) Intro'])
      expect(mentionQuery(typed, typed.length)?.query).toBe(typed.slice(1));
    const long = 'A very long journal entry title about choosing solar panels '.repeat(4).slice(0, 200);
    expect(mentionQuery(`@${long}`, long.length + 1)?.query).toBe(long);
  });

  it('ends at the bracket that closes the one the @ sits inside', () => {
    expect(mentionQuery('(see @Pricing)', 14)).toBeNull();
    expect(mentionQuery('(see @Pricing) and', 18)).toBeNull();
    expect(mentionQuery('(see @Pricing (2026)', 20)?.query).toBe('Pricing (2026)');
    expect(mentionQuery('(a) then @1) Intro', 18)?.query).toBe('1) Intro');
    const token = mentionToken({ kind: 'page', pageId: 'pg_1', label: 'Pricing (2026)' });
    expect(mentionQuery(`${token} (`, token.length + 2)).toBeNull();
    // A bracket inside a written token's name is not one the next @ sits inside.
    const odd = `${mentionToken({ kind: 'page', pageId: 'pg_1', label: 'Smile :(' })} @1) Intro`;
    expect(mentionQuery(odd, odd.length)?.query).toBe('1) Intro');
    // Nor is an @ inside a written token's name ever one being typed.
    const inner = mentionToken({ kind: 'page', pageId: 'pg_1', label: 'Discuss @Pricing' });
    expect(mentionQuery(inner, inner.indexOf('@Pricing') + 8)).toBeNull();
  });

  it('finds names however their accents are composed', () => {
    const state = project();
    const nfd = 'Zu\u0308rich Medical Lab';
    state.assets.assets.a_menu = asset('a_menu', 'Cafe\u0301-menu.pdf', 'document', 'application/pdf');
    state.assets.assets.a_nfd = asset('a_nfd', nfd, 'image', 'image/jpeg');
    state.assets.assets.a_nfc = asset('a_nfc', nfd.normalize('NFC'), 'image', 'image/jpeg');
    const rows = mentionOptions(state, 'Z\u00fcrich');
    expect(rows.map((r) => r.mention)).toMatchObject([{ assetId: 'a_nfd', label: nfd }, { assetId: 'a_nfc' }]);
    // The two look the same, so each carries its ID.
    expect(rows.map((r) => r.detail)).toEqual(['Image, a_nfd', 'Image, a_nfc']);
    expect(mentionOptions(state, 'Caf\u00e9-menu').map((r) => r.key)).toEqual(['asset:a_menu']);
    // And the other way round: decomposed words typed against composed names.
    expect(mentionOptions(state, 'Zu\u0308rich').map((r) => r.key)).toEqual(['asset:a_nfd', 'asset:a_nfc']);
  });

  it('matches a long run of words only against a name that starts with them, so prose is left alone', () => {
    const state = project();
    const title = 'Caf\u00e9 pricing and rates for the annual plan update review '.repeat(5).slice(0, 200).trim();
    state.collections!.journal.entries.en_long = { ...state.collections!.journal.entries.en_panels, id: 'en_long', slug: 'long', title };
    const typed = `@${title.normalize('NFD')}`;
    const at = mentionQuery(typed, typed.length)!;
    expect(at.query.length).toBeGreaterThan(200);
    expect(mentionOptions(state, at.query).map((r) => r.key)).toEqual(['entry:journal/en_long']);
    // The same words in another order match while they are short, and not once they run on.
    expect(mentionOptions(state, 'review caf\u00e9').map((r) => r.key)).toEqual(['entry:journal/en_long']);
    expect(mentionOptions(state, 'caf\u00e9 review the annual plan and update the rates')).toEqual([]);
  });

  it('turns from loose to prefix matching past 40 folded characters', () => {
    const state = project();
    state.assets.assets.a_wide = asset('a_wide', 'Alpha bravo charlie delta echo foxtrot golf', 'image', 'image/jpeg');
    const keys = (q: string) => mentionOptions(state, q).map((r) => r.key);
    const forty = 'foxtrot charlie bravo alpha delta golf e';
    expect(forty).toHaveLength(40);
    expect(keys(forty)).toEqual(['asset:a_wide']);
    expect(keys(`${forty}c`)).toEqual([]);
    // Spacing is not counted.
    expect(keys(forty.replace(/ /g, '   '))).toEqual(['asset:a_wide']);
    // Full-width letters read as the plain ones.
    expect(keys('\uff26\uff4f\uff58\uff54\uff52\uff4f\uff54')).toEqual(['asset:a_wide']);
  });

  it('ranks a word in parentheses as a word of the name', () => {
    const state = project();
    state.assets.assets.a_re = asset('a_re', 'Repricing', 'image', 'image/jpeg');
    state.assets.assets.a_guide2 = asset('a_guide2', 'Guide (Pricing)', 'image', 'image/jpeg');
    expect(
      mentionOptions(state, 'pricing')
        .filter((r) => r.group === 'Images and documents')
        .map((r) => r.key)
    ).toEqual(['asset:a_guide2', 'asset:a_re']);
  });

  it('says nothing matches only for one short word', () => {
    expect(mentionMenuShows('zzz', 0)).toBe(true);
    expect(mentionMenuShows('x'.repeat(40), 0)).toBe(true);
    expect(mentionMenuShows('x'.repeat(41), 0)).toBe(false);
    expect(mentionMenuShows('two words', 0)).toBe(false);
    expect(mentionMenuShows(`two ${'x'.repeat(60)}`, 1)).toBe(true);
  });

  it('writes the chosen item in its place with a space after it, and puts the caret after that', () => {
    const m: ChatMention = { kind: 'page', pageId: 'pg_1', label: 'Pricing' };
    const token = mentionToken(m);
    expect(insertMention('Link to @pri', { start: 8, end: 12, query: 'pri' }, m)).toEqual({
      text: `Link to ${token} `,
      caret: 8 + token.length + 1
    });
    // Words after the caret stay, with one space between.
    expect(insertMention('Link @pri now', { start: 5, end: 9, query: 'pri' }, m)).toEqual({
      text: `Link ${token} now`,
      caret: 5 + token.length + 1
    });
    expect(insertMention('Link @prinow', { start: 5, end: 9, query: 'pri' }, m)).toEqual({
      text: `Link ${token} now`,
      caret: 5 + token.length + 1
    });
  });
});

describe('the box shows each mention by its name (#4187)', () => {
  const hero: ChatMention = { kind: 'section', pageId: 'pg_2fk61659', nodeId: 'n_glas9aya', label: 'Split hero' };
  const pricing: ChatMention = { kind: 'page', pageId: 'pg_price', label: 'Pricing' };
  const H = mentionToken(hero);
  const P = mentionToken(pricing);
  const draft = `Move ${H} above ${P} now`;

  it('shows a token as @ and its name, with no kind or ID, and finds each offset in both', () => {
    const shown = shownDraft(draft);
    expect(shown.text).toBe('Move @Split hero above @Pricing now');
    expect(shown.text).toBe(plainMentions(draft));
    expect(shown.mentions.map((m) => [m.start, m.end, draft.slice(m.from, m.to)])).toEqual([
      [5, 16, H],
      [23, 31, P]
    ]);
    // Either side of a mention, offsets move by what its IDs take; inside its name, they are at the token's end.
    expect(draftOffset(shown, 5)).toBe(5);
    expect(draftOffset(shown, 20)).toBe(20 + H.length - 11);
    expect(draftOffset(shown, 23)).toBe(23 + H.length - 11);
    expect(draftOffset(shown, 27)).toBe(23 + H.length - 11 + P.length);
    expect(draftOffset(shown, 16)).toBe(5 + H.length);
    expect(draftOffset(shown, 10)).toBe(5 + H.length);
    expect(draftOffset(shown, shown.text.length)).toBe(draft.length);
    expect(shownOffset(shown, 5)).toBe(5);
    expect(shownOffset(shown, 5 + H.length)).toBe(16);
    expect(shownOffset(shown, 20 + H.length - 11)).toBe(20);
    expect(shownOffset(shown, 8)).toBe(16);
    expect(shownOffset(shown, draft.length)).toBe(shown.text.length);
    expect(shownDraft('No mentions here')).toEqual({ text: 'No mentions here', mentions: [] });
  });

  it('keeps every mention through typing before, between and after them', () => {
    // Typed at the start, between the two, at the end, and right against a mention's last letter.
    expect(editedDraft(draft, 'Now Move @Split hero above @Pricing now', { caret: 4 })).toEqual({ draft: `Now ${draft}`, caret: 4 });
    expect(editedDraft(draft, 'Move @Split hero just above @Pricing now', { caret: 22 })).toEqual({
      draft: `Move ${H} just above ${P} now`,
      caret: 5 + H.length + ' just '.length
    });
    expect(editedDraft(draft, 'Move @Split hero above @Pricing now!', { caret: 36 })).toEqual({
      draft: `${draft}!`,
      caret: draft.length + 1
    });
    expect(editedDraft(draft, 'Move @Split heros above @Pricing now', { caret: 17 }).draft).toBe(`Move ${H}s above ${P} now`);
    // A newline typed between two mentions with nothing else between them.
    const pair = `${H}${P}`;
    expect(editedDraft(pair, '@Split hero\n@Pricing', { caret: 12 })).toEqual({ draft: `${H}\n${P}`, caret: H.length + 1 });
  });

  it('turns a mention an edit cuts into back into the plain words it showed, and keeps the others', () => {
    // A letter typed inside the name: the same text as one typed after it, told apart by the caret.
    expect(editedDraft(draft, 'Move @Split heroo above @Pricing now', { caret: 16 }).draft).toBe(`Move @Split heroo above ${P} now`);
    expect(editedDraft(draft, 'Move @Split heroo above @Pricing now', { caret: 17 }).draft).toBe(`Move ${H}o above ${P} now`);
    // A letter of the name deleted, and a selection across a name's end replaced.
    expect(editedDraft(draft, 'Move @Split her above @Pricing now', { caret: 15 })).toEqual({
      draft: `Move @Split her above ${P} now`,
      caret: 15
    });
    expect(editedDraft(draft, 'Move @Split X @Pricing now', { caret: 13 }).draft).toBe(`Move @Split X ${P} now`);
    // A whole mention deleted leaves no trace of its item.
    expect(editedDraft(draft, 'Move  above @Pricing now', { caret: 5 })).toEqual({ draft: `Move  above ${P} now`, caret: 5 });
    // What the box shows always reads back as the box.
    expect(editedDraft(draft, 'Mo@Pricing now', { caret: 2 }).draft).toBe(`Mo${P} now`);
    expect(editedDraft(draft, 'Move @Spl hero above @Pricing now', { caret: 9 }).draft).toBe(`Move @Spl hero above ${P} now`);
    for (const [next, caret] of [
      ['Move @Spl hero above @Pricing now', 9],
      ['Mo@Pricing now', 2],
      ['', 0]
    ] as const)
      expect(shownDraft(editedDraft(draft, next, { caret }).draft).text).toBe(next);
  });

  it('writes a known edit exactly as given, and falls back to the difference when the box reads otherwise', () => {
    // A mention chosen from the menu replaces the `@` typed, which shares its first letters with the name.
    const typed = 'Link @Spl';
    const known = { start: 5, end: 9, shown: '@Split hero ', draft: `${H} ` };
    expect(editedDraft(typed, 'Link @Split hero ', { caret: 17, known })).toEqual({ draft: `Link ${H} `, caret: 5 + H.length + 1 });
    // One mention put over another of the same name changes the draft, though not the box.
    const roof1 = mentionToken({ kind: 'asset', assetId: 'a_1', label: 'Roof' });
    const roof2 = mentionToken({ kind: 'asset', assetId: 'a_2', label: 'Roof' });
    expect(editedDraft(`See ${roof1}`, 'See @Roof', { known: { start: 4, end: 9, shown: '@Roof', draft: roof2 } }).draft).toBe(
      `See ${roof2}`
    );
    // A paste the box changed on the way in is read as plain words.
    expect(editedDraft(typed, 'Link @Split  hero ', { caret: 18, known }).draft).toBe('Link @Split  hero ');
  });

  it('copies a stretch with each mention wholly inside it as its token, and any it cuts as plain words', () => {
    const shown = shownDraft(draft);
    expect(draftBetween(draft, shown, 0, shown.text.length)).toBe(draft);
    expect(draftBetween(draft, shown, 5, 16)).toBe(H);
    expect(draftBetween(draft, shown, 0, 10)).toBe('Move @Spli');
    expect(draftBetween(draft, shown, 10, 31)).toBe(`t hero above ${P}`);
    expect(draftBetween(draft, shown, 3, 3)).toBe('');
  });

  it('takes a whole mention for Backspace from its end or inside it, and Delete from its start or inside it', () => {
    const shown = shownDraft(draft);
    expect(wholeMentionAt(shown, 16, true)).toEqual({ start: 5, end: 16 });
    expect(wholeMentionAt(shown, 9, true)).toEqual({ start: 5, end: 16 });
    expect(wholeMentionAt(shown, 5, true)).toBeNull();
    expect(wholeMentionAt(shown, 5, false)).toEqual({ start: 5, end: 16 });
    expect(wholeMentionAt(shown, 9, false)).toEqual({ start: 5, end: 16 });
    expect(wholeMentionAt(shown, 16, false)).toBeNull();
    expect(wholeMentionAt(shown, 23, false)).toEqual({ start: 23, end: 31 });
    expect(wholeMentionAt(shown, 2, true)).toBeNull();
    expect(wholeMentionAt(shown, 31, true)).toEqual({ start: 23, end: 31 });
    expect(wholeMentionAt(shown, 27, true)).toEqual({ start: 23, end: 31 });
    expect(wholeMentionAt(shown, 22, false)).toBeNull();
  });
});

describe('what the @ menu lists', () => {
  const state = project();
  const home = state.site.homePageId;
  const keys = (q: string, opts?: Parameters<typeof mentionOptions>[2]) => mentionOptions(state, q, opts).map((o) => o.key);

  it('finds each kind by its name: pages, components, collections, entries, images and documents, never fonts', () => {
    expect(mentionOptions(state, 'solar calc')).toEqual([
      {
        key: 'component:def_calc',
        group: 'Components',
        label: 'Solar Calculator',
        detail: 'Component',
        mention: { kind: 'component', definitionId: 'def_calc', label: 'Solar Calculator' }
      }
    ]);
    expect(keys('journal')).toEqual(
      expect.arrayContaining(['collection:journal', 'entry:journal/en_panels', 'entry:journal/en_batteries'])
    );
    expect(mentionOptions(state, 'batteries')).toEqual([
      expect.objectContaining({
        key: 'entry:journal/en_batteries',
        group: 'Entries',
        label: 'Home batteries',
        mention: { kind: 'entry', collectionId: 'journal', entryId: 'en_batteries', label: 'Home batteries' }
      })
    ]);
    expect(mentionOptions(state, 'roof')).toEqual([
      expect.objectContaining({ key: 'asset:a_roof', group: 'Images and documents', detail: 'Image' })
    ]);
    expect(mentionOptions(state, 'guide')).toEqual([expect.objectContaining({ key: 'asset:a_guide', detail: 'PDF' })]);
    expect(keys('solar sans')).toEqual([]);
    // A theme's own components are the catalogue's, not the project's.
    const themeName = Object.values(state.components).find((d) => d.owner === 'theme')!.name;
    expect(
      mentionOptions(state, themeName)
        .filter((o) => o.group === 'Components')
        .map((o) => o.key)
    ).toEqual([]);
  });

  it('finds a page by its address as well as its title, with its address beside it', () => {
    const other = Object.values(state.pages).find((p) => p.id !== home)!;
    const byRoute = mentionOptions(state, other.route).filter((o) => o.group === 'Pages');
    expect(byRoute[0]).toMatchObject({
      key: `page:${other.id}`,
      label: other.title,
      detail: other.route,
      mention: { kind: 'page', pageId: other.id }
    });
    expect(mentionOptions(state, state.pages[home].title).find((o) => o.key === `page:${home}`)).toMatchObject({ detail: '/' });
  });

  it('lists the sections of the page shown, and of a page the message already names, by their names', () => {
    const other = Object.values(state.pages).find((p) => p.id !== home && p.rootIds.length)!;
    const sectionsOf = (opts: Parameters<typeof mentionOptions>[2]) =>
      mentionOptions(state, '', opts).filter((o) => o.group === 'Sections');
    const shown = sectionsOf({ pageId: home });
    const first = state.pages[home].nodes[state.pages[home].rootIds[0]];
    expect(shown[0]).toMatchObject({
      key: `section:${home}/${first.id}`,
      label: displayName(state, first),
      mention: { kind: 'section', pageId: home, nodeId: first.id }
    });
    expect(shown[0].detail).toBe(`Section 1 of ${state.pages[home].rootIds.length} on ${state.pages[home].title}`);
    expect(shown.every((o) => o.key.startsWith(`section:${home}/`))).toBe(true);
    // Named in the message: its sections can be named too, searched by its title.
    const text = `Move the hero of ${mentionToken({ kind: 'page', pageId: other.id, label: other.title })} to @`;
    const named = mentionOptions(state, other.title, { pageId: home, text }).filter((o) => o.group === 'Sections');
    expect(named.length).toBeGreaterThan(0);
    expect(named.every((o) => o.key.startsWith(`section:${other.id}/`))).toBe(true);
    // Without a page shown or named, no sections.
    expect(sectionsOf({})).toEqual([]);
  });

  it('tells same-named images apart by their IDs, and always leaves room for the last group', () => {
    const s = structuredClone(state);
    s.assets.assets.a_dup = asset('a_dup', 'Roof install', 'image', 'image/jpeg');
    expect(mentionOptions(s, 'roof install').map((o) => o.detail)).toEqual(['Image, a_roof', 'Image, a_dup']);
    expect(mentionOptions(state, 'roof install').map((o) => o.detail)).toEqual(['Image']);
    // Every group full of matches: the assets still show.
    for (let i = 0; i < 8; i++) {
      s.pages[`pg_h${i}`] = { ...structuredClone(s.pages[s.site.homePageId]), id: `pg_h${i}`, title: `Hero ${i}`, route: `/hero-${i}/` };
      s.site.pageOrder.push(`pg_h${i}`);
      s.components[`def_h${i}`] = { ...structuredClone(s.components.def_calc), id: `def_h${i}`, name: `Hero ${i}` };
    }
    s.assets.assets.a_hero = asset('a_hero', 'Hero', 'image', 'image/jpeg');
    expect(mentionOptions(s, 'hero').some((o) => o.key === 'asset:a_hero')).toBe(true);
  });

  it('puts names that start with the query first, keeps each group short, and caps the list', () => {
    const s = structuredClone(state);
    for (let i = 0; i < 20; i++)
      s.assets.assets[`a_x${i}`] = asset(`a_x${i}`, i === 7 ? 'Panels on a roof' : `Roof panels ${i}`, 'image', 'image/jpeg');
    const rows = mentionOptions(s, 'panels').filter((o) => o.group === 'Images and documents');
    expect(rows).toHaveLength(6);
    expect(rows[0].label).toBe('Panels on a roof');
    // Nothing typed yet: a few of each.
    const browsing = mentionOptions(s, '');
    expect(browsing.filter((o) => o.group === 'Images and documents')).toHaveLength(4);
    expect(browsing.length).toBeLessThanOrEqual(36);
  });
});

describe('conversations in the @ menu (#5174)', () => {
  const state = project();
  const at = '2026-12-09T10:00:00Z';
  const summary = (id: string, title: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
    id,
    title,
    createdAt: at,
    updatedAt: at,
    prompts: [],
    replies: [],
    changes: [],
    ...over
  });
  const lineage = (parentId: string, parentTitle: string, turnNumber: number) => ({
    rootId: 'c_root',
    parentId,
    parentTitle,
    throughMessageId: 'm_x',
    turnNumber,
    ancestorIds: [parentId]
  });
  const counts = { color: 0, typography: 0, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 };
  // The list as main gives it: the most recently active first.
  const list = [
    summary('c_other', 'Warm newsletter'),
    summary('c_open', 'Editorial Dark', { lineage: lineage('c_root', 'Site refresh', 2) }),
    summary('c_warm', 'Warm Grid', {
      lineage: lineage('c_root', 'Site refresh', 2),
      design: { colors: [{ id: 'color.brand', value: '#c2410c', changed: true }], fonts: [], counts: { ...counts, color: 2, sections: 1 } }
    }),
    summary('c_child', 'Editorial, lighter', {
      lineage: { ...lineage('c_open', 'Editorial Dark', 3), ancestorIds: ['c_open', 'c_root'] },
      design: { colors: [], fonts: [], counts }
    }),
    summary('c_root', 'Site refresh')
  ];
  const rows = (q: string) =>
    mentionOptions(state, q, { conversations: list, conversationId: 'c_open' }).filter((o) => o.group === 'Conversations');

  it('lists every conversation but the open one, its family first, saying how each is related and what it changed', () => {
    expect(rows('')).toEqual([
      {
        key: 'conversation:c_warm',
        group: 'Conversations',
        label: 'Warm Grid',
        detail: 'Sibling branch, 2 colors and 1 section changed',
        swatch: '#c2410c',
        mention: { kind: 'conversation', conversationId: 'c_warm', label: 'Warm Grid' }
      },
      expect.objectContaining({ key: 'conversation:c_child', detail: 'Forked from this conversation at turn 3, design unchanged' }),
      expect.objectContaining({ key: 'conversation:c_root', detail: 'This conversation was forked from it' }),
      // Then the rest, unrelated.
      expect.objectContaining({ key: 'conversation:c_other', detail: 'Conversation' })
    ]);
    expect(rows('warm').map((r) => r.key)).toEqual(['conversation:c_warm', 'conversation:c_other']);
    expect(rows('warm')[1].detail).toBe('Conversation');
    // Found by how it is related, too.
    expect(rows('sibling').map((r) => r.key)).toEqual(['conversation:c_warm']);
    expect(rows('editorial dark')).toEqual([]);
  });

  it('ranks the open conversation’s family ahead of better matches from elsewhere, and never lets them crowd it out', () => {
    const crowd = [
      ...Array.from({ length: 8 }, (_, i) => summary(`c_w${i}`, `Warm newsletter ${i}`)),
      summary('c_open', 'Editorial Dark', { lineage: lineage('c_root', 'Site refresh', 2) }),
      // A word inside its title matches, where the others' titles start with it.
      summary('c_sib', 'Editorial Warm Grid', { lineage: lineage('c_root', 'Site refresh', 2) }),
      summary('c_root', 'Site refresh')
    ];
    const found = mentionOptions(state, 'warm', { conversations: crowd, conversationId: 'c_open' }).filter(
      (o) => o.group === 'Conversations'
    );
    expect(found[0].key).toBe('conversation:c_sib');
    expect(found.length).toBeGreaterThan(1);
  });

  it('leads the menu with the open conversation’s family, and leaves the order alone outside a branch family (#5409)', () => {
    const groups = (opts: { conversationId?: string }) => [
      ...new Set(mentionOptions(state, '', { conversations: list, ...opts }).map((o) => o.group))
    ];
    expect(groups({ conversationId: 'c_open' })[0]).toBe('Conversations');
    // c_other was never forked: it has no family, so Conversations keeps its place after the project's own items.
    const alone = groups({ conversationId: 'c_other' });
    expect(alone).toContain('Conversations');
    expect(alone[0]).not.toBe('Conversations');
  });

  it('tells two conversations of one name apart by their IDs', () => {
    const twins = [
      summary('c_open', 'Editorial Dark', { lineage: lineage('c_root', 'Site refresh', 2) }),
      summary('c_a', 'Warm Grid', { lineage: lineage('c_root', 'Site refresh', 2) }),
      summary('c_b', 'Warm Grid', { lineage: lineage('c_root', 'Site refresh', 2) })
    ];
    const found = mentionOptions(state, 'warm', { conversations: twins, conversationId: 'c_open' }).filter(
      (o) => o.group === 'Conversations'
    );
    expect(found.map((o) => o.detail)).toEqual(['Sibling branch, c_a', 'Sibling branch, c_b']);
  });

  it('lists none without the conversations, and the rest of the menu as before', () => {
    expect(mentionOptions(state, 'warm').some((o) => o.group === 'Conversations')).toBe(false);
    const named = mentionOptions(state, 'solar calc', { conversations: list, conversationId: 'c_open' });
    expect(named.map((o) => o.key)).toEqual(['component:def_calc']);
  });
});

describe('the context a message is sent with', () => {
  it('carries the items the message names, and nothing when it names none', () => {
    const state = project();
    const scope = composerScope(state, {
      pageId: state.site.homePageId,
      selection: null,
      definitionMode: null,
      writer: false,
      seo: null,
      post: null,
      template: null
    });
    const mentions: ChatMention[] = [{ kind: 'component', definitionId: 'def_calc', label: 'Solar Calculator' }];
    const enabled = { page: true, scope: 'page' as const };
    expect(chatContextFor(state, scope, { enabled, viewport: 1280, mentions }).mentions).toEqual(mentions);
    expect(chatContextFor(state, scope, { enabled, viewport: 1280, mentions: [] })).not.toHaveProperty('mentions');
    expect(chatContextFor(state, scope, { enabled, viewport: 1280 })).not.toHaveProperty('mentions');
  });
});

describe('design token mentions and the composer’s chip popovers (#4544)', () => {
  const state = project();
  const tokens = effectiveTokens(state);
  const brand = tokens.find((t) => t.id === 'color.brand')!;

  it('lists design tokens with a swatch for a colour and the value for spacing, fonts, text styles and corners', () => {
    const rows = mentionOptions(state, 'brand').filter((o) => o.group === 'Design tokens');
    expect(rows[0]).toEqual({
      key: 'token:color.brand',
      group: 'Design tokens',
      label: brand.label,
      detail: `Color: ${brand.value}`,
      mention: { kind: 'token', tokenId: 'color.brand', label: brand.label },
      swatch: brand.value
    });
    expect(mentionOptions(state, 'medium').find((o) => o.key === 'token:space.md')?.detail).toBe('Spacing: 16px');
    expect(mentionOptions(state, 'body font').find((o) => o.key === 'token:font.body')?.detail).toBe('Font: Inter Variable');
    // A text style by its family, followed through its link to a font, and its size.
    expect(mentionOptions(state, 'heading 3').find((o) => o.key === 'token:text.h3')?.detail).toBe('Text style: Inter Variable at 1.2rem');
    // A token linked to another shows the value it comes to.
    expect(mentionOptions(state, 'button corners').find((o) => o.key === 'token:radius.button')?.detail).toBe('Corner: 999px');
    // Only a colour has a swatch.
    expect(mentionOptions(state, 'medium').find((o) => o.key === 'token:space.md')).not.toHaveProperty('swatch');
    // "Small" spacing, corner and text style read apart by their kind, with no IDs beside them.
    const small = mentionOptions(state, 'small').filter((o) => o.group === 'Design tokens');
    expect(small.length).toBeGreaterThan(1);
    expect(small.every((o) => !o.detail.includes(o.mention.kind === 'token' ? o.mention.tokenId : '\0'))).toBe(true);
  });

  it('fills the site’s colour variables into a swatch, and tells same-named tokens of one kind apart by their IDs', () => {
    const s = structuredClone(state);
    s.tokens.custom.push(
      { id: 'color.mixed', label: 'Mixed', group: 'color', value: 'color-mix(in srgb, var(--so-color-brand) 50%, white)' },
      { id: 'color.spaced', label: 'Spaced', group: 'color', value: 'color-mix(in srgb, var( --so-color-mixed , red) 50%, black)' },
      { id: 'x'.repeat(201), label: 'Too long to carry', group: 'color', value: '#111111' },
      {
        id: 'text.numeric',
        label: 'Numeric',
        group: 'text',
        value: { family: 'Inter', size: 18 as unknown as string, lineHeight: '1', weight: 400, tracking: '0' }
      },
      { id: 'color.brand-2', label: brand.label, group: 'color', value: '#000000' }
    );
    expect(mentionOptions(s, 'mixed').find((o) => o.key === 'token:color.mixed')?.swatch).toBe(
      `color-mix(in srgb, ${brand.value} 50%, white)`
    );
    // Through a variable with spaces and a fallback, and through one that is itself a mix of another.
    expect(mentionOptions(s, 'spaced').find((o) => o.key === 'token:color.spaced')?.swatch).toBe(
      `color-mix(in srgb, color-mix(in srgb, ${brand.value} 50%, white) 50%, black)`
    );
    expect(mentionOptions(s, 'numeric').find((o) => o.key === 'token:text.numeric')?.detail).toBe('Text style: Inter at 18');
    // An ID no token can carry is never offered.
    expect(mentionOptions(s, 'too long to carry')).toEqual([]);
    const twins = mentionOptions(s, brand.label).filter((o) => o.label === brand.label && o.group === 'Design tokens');
    expect(twins.map((o) => o.detail)).toEqual([`Color: ${brand.value}, color.brand`, 'Color: #000000, color.brand-2']);
    // And in a chip's list of its group.
    expect(
      tokenSiblings(s, 'color.accent')!
        .rows.filter((r) => r.label === brand.label)
        .map((r) => r.detail)
    ).toEqual([`${brand.value}, color.brand`, '#000000, color.brand-2']);
  });

  it('lists a token’s siblings of its group for its chip, each by its value, and nothing for a token gone from the site', () => {
    const siblings = tokenSiblings(state, 'space.md')!;
    expect(siblings.group).toBe('space');
    expect(siblings.rows.map((r) => r.key)).toEqual(tokens.filter((t) => t.group === 'space').map((t) => `token:${t.id}`));
    expect(siblings.rows.find((r) => r.key === 'token:space.md')?.detail).toBe('16px');
    expect(tokenSiblings(state, 'color.gone')).toBeNull();
  });

  it('swaps a chip in place for another token, with its token in the draft and its name in the box', () => {
    const a = mentionToken({ kind: 'token', tokenId: 'color.brand', label: 'Brand' });
    const b = mentionToken({ kind: 'token', tokenId: 'color.brand-2', label: 'Brand' });
    const draft = `Use ${a} and ${b} here`;
    const shown = shownDraft(draft);
    expect(shown.text).toBe('Use @Brand and @Brand here');
    // The second of two same-named chips: by its place, never its name.
    const second = mentionAtCaret(shown, 17)!;
    expect(second.mention).toEqual({ kind: 'token', tokenId: 'color.brand-2', label: 'Brand' });
    const swap = swapMentionEdit(draft, second, { kind: 'token', tokenId: 'color.accent', label: 'Accent' });
    expect(swap.draft).toBe(`Use ${a} and @[Accent](token:color.accent) here`);
    expect(swap.edit).toEqual({ start: 15, end: 21, shown: '@Accent', draft: '@[Accent](token:color.accent)' });
    expect(swap.caret).toBe(22);
    // As the box reads the edit: the first chip keeps its item.
    const read = editedDraft(draft, 'Use @Brand and @Accent here', { known: swap.edit });
    expect(read.draft).toBe(swap.draft);
    // Swapped for one of the same name, the box's words stay as they were and the draft still changes.
    const same = swapMentionEdit(draft, second, { kind: 'token', tokenId: 'color.brand', label: 'Brand' });
    expect(editedDraft(draft, shown.text, { known: same.edit }).draft).toBe(`Use ${a} and ${a} here`);
  });

  it('finds the chip a caret is in, just after, or just before, and none elsewhere', () => {
    const shown = shownDraft(`x ${mentionToken({ kind: 'token', tokenId: 'space.md', label: 'Medium' })} y`);
    expect(mentionAtCaret(shown, 4)?.start).toBe(2);
    expect(mentionAtCaret(shown, 9)?.start).toBe(2);
    expect(mentionAtCaret(shown, 2)?.start).toBe(2);
    expect(mentionAtCaret(shown, 0)).toBeNull();
    expect(mentionAtCaret(shown, 11)).toBeNull();
  });

  it('writes a component’s prop, variant and slot after its chip, in order, quoted so no value names an item', () => {
    expect(attachmentWords({ kind: 'prop', key: 'heading', value: 'Summer "offers"' })).toBe(' (prop "heading" = "Summer \\"offers\\"")');
    expect(attachmentWords({ kind: 'variant', key: 'tone', value: 'dark' })).toBe(' (variant "tone" = "dark")');
    expect(attachmentWords({ kind: 'slot', key: 'actions' })).toBe(' (slot "actions")');
    const sneaky = attachmentWords({ kind: 'prop', key: 'heading', value: '@[Home](page:pg_x)' });
    expect(mentionSpans(sneaky)).toEqual([]);
    const calc = mentionToken({ kind: 'component', definitionId: 'def_calc', label: 'Solar Calculator' });
    let draft = `Add ${calc} to the page`;
    for (const words of [
      attachmentWords({ kind: 'variant', key: 'tone', value: 'dark' }),
      attachmentWords({ kind: 'slot', key: 'actions' })
    ]) {
      const shown = shownDraft(draft);
      const edit = attachEdit(draft, shown, shown.mentions[0], words);
      const next = shown.text.slice(0, edit.edit.start) + words + shown.text.slice(edit.edit.end);
      expect(editedDraft(draft, next, { known: edit.edit }).draft).toBe(edit.draft);
      expect(shownDraft(edit.draft).text.slice(edit.caret - words.length, edit.caret)).toBe(words);
      draft = edit.draft;
    }
    expect(draft).toBe(`Add ${calc} (variant "tone" = "dark") (slot "actions") to the page`);
  });

  it('lists a component’s props, variant options and slots, and nothing for one gone from the site', () => {
    const s = structuredClone(state);
    const def = s.components.def_calc;
    def.properties = { heading: { type: 'string', label: 'Heading', default: '' } } as typeof def.properties;
    def.variantAxes = { tone: { label: 'Tone', default: 'light', options: { light: { label: 'Light' }, dark: { label: 'Dark' } } } };
    def.slots = { actions: { label: 'Actions' } };
    expect(componentDetails(s, 'def_calc')).toEqual({
      name: 'Solar Calculator',
      props: [{ key: 'heading', label: 'Heading', type: 'string' }],
      variants: [
        { axis: 'tone', axisLabel: 'Tone', option: 'light', label: 'Light', isDefault: true },
        { axis: 'tone', axisLabel: 'Tone', option: 'dark', label: 'Dark', isDefault: false }
      ],
      slots: [{ key: 'actions', label: 'Actions' }]
    });
    expect(componentDetails(s, 'def_gone')).toBeNull();
  });

  it('filters a popover’s rows by every word typed, in a row’s name or detail', () => {
    const rows = [
      { label: 'Brand', detail: '#1f5a4c' },
      { label: 'Brand (strong)', detail: '#16443a' },
      { label: 'Accent', detail: '#d98f48' }
    ];
    expect(filterChipRows(rows, '')).toBe(rows);
    expect(filterChipRows(rows, 'brand strong').map((r) => r.label)).toEqual(['Brand (strong)']);
    expect(filterChipRows(rows, '#d98').map((r) => r.label)).toEqual(['Accent']);
  });
});
