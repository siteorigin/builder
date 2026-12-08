/**
 * Spoken commands in the chat's dictation (#4536): what one stretch of speech says, as words to write and commands to
 * act on. A command counts only when it is said on its own, as a whole sentence or clause between pauses or
 * punctuation ("Make it blue. New line." or a pause, then "Send."), never as an ordinary word inside one ("send the
 * form to the client" is words). Whisper writes each pause-bounded stretch with its own capitals and full stop, so
 * a command spoken after a pause is found whatever punctuation it comes with.
 */
import { spokenKey } from '@shared/dictation';

/** `newline` starts a new paragraph (a blank line, as the chat shows a message's paragraphs). */
export type DictationCommand = 'newline' | 'scratch' | 'send';

export type DictationPart = { kind: 'text'; text: string } | { kind: 'command'; command: DictationCommand };

/** Each command's spoken forms, in the words `normal` leaves (lower case, no punctuation, single spaces). */
const PHRASES: ReadonlyArray<readonly [string, DictationCommand]> = [
  ['new line', 'newline'],
  ['newline', 'newline'],
  ['next line', 'newline'],
  ['new paragraph', 'newline'],
  ['next paragraph', 'newline'],
  ['scratch that', 'scratch'],
  ['send', 'send'],
  ['send it', 'send'],
  ['send message', 'send'],
  ['send the message', 'send'],
  ['send that', 'send']
];
const COMMANDS: ReadonlyMap<string, DictationCommand> = new Map(PHRASES);

const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Whether `text` said on its own is a spoken command ("new line", "send"): a snippet can't be triggered by it (#4537). */
export const isSpokenCommand = (text: string): boolean =>
  [text, spokenKey(text), text.normalize('NFD').replace(/\p{M}/gu, '')].some((t) => COMMANDS.has(normal(t)));

/**
 * A clause ends at these: what a pause becomes in Whisper's text. Only before a space or the end, so a decimal ("0.5")
 * or an address ("example.com") stays whole.
 */
const CLAUSE_END = /(?:[.!?;:,…]+(?=\s|$)|[。！？]+)/u;

/** Abbreviations whose full stop ends no sentence: "Use the label e.g. Send." is words. */
const ABBREVIATION = /(?:^|\s)(?:e\.g|i\.e|etc|vs|cf|approx|mr|mrs|ms|dr|st|no)\.\s*$/iu;

/** Whether a clause ends a sentence: with a full stop, question or exclamation mark, not an abbreviation's. */
const endsSentence = (clause: string) => /[.!?…。！？]\s*$/u.test(clause) && !ABBREVIATION.test(clause);

/**
 * One stretch's words, as words and commands in the order they were said. Words between commands are kept exactly as
 * Whisper wrote them; a command's own punctuation goes with it, and so does the comma of the pause before it.
 *
 * "Send" ends the dictation and sends the message, so it is the one command that must come last and stand apart: the
 * whole stretch ("Send."), or its last sentence after one that ended ("Make it blue. Send."). Anywhere else ("Use the
 * label: Send. Keep it blue.") it is words, and nothing said is dropped.
 */
export function parseDictation(text: string): DictationPart[] {
  // Clauses with the punctuation that ends each, as they were written.
  const clauses: string[] = [];
  let rest = text;
  for (let m = CLAUSE_END.exec(rest); m; m = CLAUSE_END.exec(rest)) {
    clauses.push(rest.slice(0, m.index + m[0].length));
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest.trim()) clauses.push(rest);
  const parts: DictationPart[] = [];
  /** The words since the last command, as written. */
  let words = '';
  const flush = (beforeCommand: boolean) => {
    // The pause before a command is no comma in the words: "Make it blue, send." writes "Make it blue".
    const kept = (beforeCommand ? words.replace(/[,;:]+\s*$/u, '') : words).trim();
    if (kept) parts.push({ kind: 'text', text: kept });
    words = '';
  };
  clauses.forEach((clause, i) => {
    const command = COMMANDS.get(normal(clause));
    const sends = command === 'send' && i === clauses.length - 1 && (i === 0 || endsSentence(clauses[i - 1]!));
    if (command && (command !== 'send' || sends)) {
      flush(true);
      parts.push({ kind: 'command', command });
    } else words += clause;
  });
  flush(false);
  return parts;
}

/**
 * The words to write after `before` (the text up to the caret) and before `after`: a space between them and what is
 * already there unless a space, a line break or an opening bracket or quote is there already, and a capital where a
 * sentence or line begins, unless `keepCase` (they begin with a word as the author spells it, #4537). Whisper's own
 * capitals and punctuation are kept.
 */
export function joinDictated(before: string, words: string, after = '', keepCase = false): string {
  // Spaces at the ends go (the spacing is worked out here); line breaks a snippet's text begins or ends with stay.
  let out = words.replace(/^[^\S\n]+|[^\S\n]+$/g, '');
  if (!out.trim()) return '';
  const lead = before.trimEnd();
  const startsSentence = lead === '' || /[.!?…]$/u.test(lead) || /\n\s*$/u.test(before);
  if (startsSentence && !keepCase) out = out.charAt(0).toLocaleUpperCase() + out.slice(1);
  if (before !== '' && !out.startsWith('\n') && !/(?:[\s(\[{"“‘]|(?:^|[\s(\[{])')$/u.test(before)) out = ` ${out}`;
  if (after !== '' && !out.endsWith('\n') && !/^[\s.,!?;:…)]/u.test(after)) out = `${out} `;
  return out;
}
