/**
 * Spoken commands in the chat's dictation (#4536): what one stretch of speech says, as words to write and commands to
 * act on. A command counts only when it is said on its own, as a whole sentence or clause between pauses or
 * punctuation ("Make it blue. New line." or a pause, then "Send."), never as an ordinary word inside one ("send the
 * form to the client" is words). Whisper writes each pause-bounded stretch with its own capitals and full stop, so
 * a command spoken after a pause is found whatever punctuation it comes with.
 */

export type DictationCommand = 'newline' | 'paragraph' | 'scratch' | 'send';

export type DictationPart = { kind: 'text'; text: string } | { kind: 'command'; command: DictationCommand };

/** Each command's spoken forms, in the words `normal` leaves (lower case, no punctuation, single spaces). */
const PHRASES: ReadonlyArray<readonly [string, DictationCommand]> = [
  ['new line', 'newline'],
  ['newline', 'newline'],
  ['next line', 'newline'],
  ['new paragraph', 'paragraph'],
  ['next paragraph', 'paragraph'],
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

/** A clause ends at these: what a pause becomes in Whisper's text. */
const CLAUSE_END = /[.!?;:,…。！？]+/u;

/**
 * One stretch's words, as words and commands in the order they were said. Words between commands keep Whisper's own
 * punctuation; a command's own punctuation goes with it.
 */
export function parseDictation(text: string): DictationPart[] {
  const parts: DictationPart[] = [];
  const pushText = (t: string) => {
    const trimmed = t.trim();
    if (!trimmed) return;
    const last = parts.at(-1);
    if (last?.kind === 'text') last.text = `${last.text} ${trimmed}`;
    else parts.push({ kind: 'text', text: trimmed });
  };
  // Clauses with the punctuation that ends each, so the words keep it.
  const clauses: string[] = [];
  let rest = text;
  for (let m = CLAUSE_END.exec(rest); m; m = CLAUSE_END.exec(rest)) {
    clauses.push(rest.slice(0, m.index + m[0].length));
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest.trim()) clauses.push(rest);
  for (const clause of clauses) {
    const command = COMMANDS.get(normal(clause));
    if (command) {
      // The pause before a command is no comma in the words: "Make it blue, send." writes "Make it blue".
      const last = parts.at(-1);
      if (last?.kind === 'text') last.text = last.text.replace(/[,;:]+$/u, '');
      parts.push({ kind: 'command', command });
    } else pushText(clause);
  }
  return parts;
}

/** Whether a stretch ends the dictation by sending: "send" said on its own. */
export const sendsMessage = (parts: readonly DictationPart[]) => parts.some((p) => p.kind === 'command' && p.command === 'send');

/**
 * The words to write after `before` (the text up to the caret) and before `after`: a space between them and what is
 * already there unless a line break or space is there already, and a capital where a sentence or line begins.
 */
export function joinDictated(before: string, words: string, after = ''): string {
  let out = words.trim();
  if (!out) return '';
  const lead = before.trimEnd();
  const startsSentence = lead === '' || /[.!?…]$/u.test(lead) || /\n\s*$/u.test(before);
  if (startsSentence) out = out.charAt(0).toLocaleUpperCase() + out.slice(1);
  if (before !== '' && !/\s$/u.test(before)) out = ` ${out}`;
  if (after !== '' && !/^[\s.,!?;:…)]/u.test(after)) out = `${out} `;
  return out;
}

/** What a line or paragraph break writes after `before`: no spaces left dangling at the end of the line. */
export function breakText(command: 'newline' | 'paragraph'): string {
  return command === 'paragraph' ? '\n\n' : '\n';
}
