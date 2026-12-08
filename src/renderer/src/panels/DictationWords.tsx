/**
 * Settings › Dictation's own words (#4537): the Vocabulary (words dictation spells the author's way, with what it has
 * been heard to write for them) and the Snippets (text written when a trigger is spoken), each a list with Add, Edit and
 * Delete. A change is saved at once, as the rest of Settings is.
 */
import { useId, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import {
  DICTATION_HEARD_AS_MAX,
  DICTATION_PHRASE_MAX,
  DICTATION_SNIPPET_TEXT_MAX,
  DICTATION_SNIPPETS_MAX,
  DICTATION_TERMS_MAX,
  DEFAULT_DICTATION_SETTINGS,
  dictationWordKey,
  heardKey,
  saidTogether,
  spokenKey,
  type DictationSnippet,
  type DictationTerm
} from '@shared/dictation';
import { toast, useStore } from '../store';
import { changeDictationWords } from '../lib/dictation/words';
import { isSpokenCommand } from '../lib/dictation/commands';
import { sameSpoken } from '../lib/dictation/vocabulary';
import { isImeComposing } from '../lib/ime';

const quoted = (list: readonly string[]) => list.map((h) => `“${h}”`).join(', ');

/** The mishearings typed in one box, split at its commas. */
export const heardAsList = (text: string): string[] =>
  text
    .split(',')
    .map((h) => h.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** Why `word`, heard as `heardAs`, can't be saved at `at` in `list` (null for a new one), or null when it can. */
export function termProblem(
  list: readonly DictationTerm[],
  word: string,
  at: number | null,
  heardAs: readonly string[] = []
): string | null {
  const w = word.trim();
  if (!w) return 'Type the word as it should be written.';
  if (w.length > DICTATION_PHRASE_MAX) return `A word can be at most ${DICTATION_PHRASE_MAX} characters.`;
  if (!spokenKey(w)) return 'A word needs a letter or a digit.';
  if (heardAs.length > DICTATION_HEARD_AS_MAX) return `A word can be heard as at most ${DICTATION_HEARD_AS_MAX} other things.`;
  const long = heardAs.find((h) => h.length > DICTATION_PHRASE_MAX);
  if (long) return `“${long.slice(0, 20)}…” is too long: each can be at most ${DICTATION_PHRASE_MAX} characters.`;
  const other = list.findIndex((t, i) => i !== at && dictationWordKey(t.word) === dictationWordKey(w));
  if (other >= 0) return `“${list[other]!.word}” is already in your vocabulary.`;
  // A mishearing that is another word, or another word's mishearing, would change that word wherever it is said: told
  // apart as dictation tells them apart (vocabulary.ts). One that is a spoken command is acted on before any word is.
  for (const h of heardAs) {
    if (isSpokenCommand(h)) return `“${h}” is a spoken command in the chat, so it can’t be a mishearing.`;
    if (!saidTogether(h)) return `“${h}” can’t be heard as written: dictation hears words said together, without symbols around them.`;
    const word = list.find((t, i) => i !== at && sameSpoken(t.word, h));
    if (word) return `“${h}” is a word in your vocabulary, so it can’t be a mishearing too.`;
    const owner = list.find((t, i) => i !== at && t.heardAs.some((x) => heardKey(x) === heardKey(h)));
    if (owner) return `“${h}” is already a mishearing of “${owner.word}”.`;
  }
  const heardOf = list.find((t, i) => i !== at && t.heardAs.some((x) => sameSpoken(x, w)));
  if (heardOf) return `“${w}” is a mishearing of “${heardOf.word}”. Take it from there first.`;
  return at === null && list.length >= DICTATION_TERMS_MAX ? `Your vocabulary can hold at most ${DICTATION_TERMS_MAX} words.` : null;
}

/** Why a snippet with `trigger` and `text` can't be saved at `at` in `list` (null for a new one), or null when it can. */
export function snippetProblem(list: readonly DictationSnippet[], trigger: string, text: string, at: number | null): string | null {
  const t = trigger.trim();
  if (!t) return 'Type the words you will say.';
  if (t.length > DICTATION_PHRASE_MAX) return `A trigger can be at most ${DICTATION_PHRASE_MAX} characters.`;
  if (!spokenKey(t)) return 'A trigger needs a letter or a digit.';
  // Said on its own it would be the command, in the chat's hands-free dictation, however it is written.
  if (isSpokenCommand(t)) return `“${t}” is a spoken command in the chat. Choose other words.`;
  // Dictation finds a trigger only in words said together: "Node.js" is one word, "Summary. Send" two clauses.
  if (!saidTogether(t)) return 'A trigger can’t be heard as written: use words said together, without symbols around them.';
  if (!text.trim()) return 'Type the text to write.';
  if (text.length > DICTATION_SNIPPET_TEXT_MAX) return `A snippet’s text can be at most ${DICTATION_SNIPPET_TEXT_MAX} characters.`;
  const other = list.findIndex((s, i) => i !== at && heardKey(s.trigger) === heardKey(t));
  if (other >= 0) return `“${list[other]!.trigger}” is already a snippet’s trigger.`;
  return at === null && list.length >= DICTATION_SNIPPETS_MAX ? `You can have at most ${DICTATION_SNIPPETS_MAX} snippets.` : null;
}

/** Save a change to the lists as they are when it runs, saying why when it can't be. */
const save = (change: Parameters<typeof changeDictationWords>[0]) =>
  changeDictationWords(change).catch((e: unknown) => {
    toast(`Dictation’s words couldn’t be saved: ${(e as Error)?.message ?? e}`, 'error');
    throw e;
  });

/** Where the entry first shown as `was` is in `list` now, by its key: -1 once it has gone. */
const placeOf = <T,>(list: readonly T[], key: (e: T) => string, was: T | null) => (was ? list.findIndex((e) => key(e) === key(was)) : -1);
const termKey = (t: DictationTerm) => dictationWordKey(t.word);
const snippetKey = (s: DictationSnippet) => spokenKey(s.trigger);

/**
 * A word's mishearings as the form saves them: the form's, and any added to the word since the form opened (a correction
 * saved from the chat meanwhile), which the form never showed and so never meant to remove.
 */
export function mergedHeardAs(formed: readonly string[], opened: readonly string[], now: readonly string[]): string[] {
  // The form's own first, each once (as saving keeps them); then as many of the newest added meanwhile as fit.
  const own = formed.filter((h, i) => formed.findIndex((x) => heardKey(x) === heardKey(h)) === i);
  const known = new Set([...own, ...opened].map(heardKey));
  const added = now.filter((h) => !known.has(heardKey(h)));
  const room = Math.max(0, DICTATION_HEARD_AS_MAX - own.length);
  return [...own, ...(room ? added.slice(-room) : [])];
}

/** One list's rows, with the row being edited (or added, at the end) as its form. */
function EntryList<T>({
  id,
  title,
  hint,
  entries,
  entryKey,
  noun,
  empty,
  label,
  detail,
  form,
  onRemove
}: {
  id: string;
  title: string;
  hint: ReactNode;
  entries: readonly T[];
  /** What tells one entry from the others: the form open for one stays with it when others come or go. */
  entryKey: (e: T) => string;
  /** What one entry is called, for the Add button and the screen reader's names. */
  noun: string;
  empty: string;
  label: (e: T) => string;
  detail: (e: T) => ReactNode;
  /** The form for `was`, or for a new entry. */
  form: (was: T | null, done: () => void) => ReactNode;
  onRemove: (e: T) => void;
}) {
  /** The key of the entry being edited, while one is, or `new` while one is added. */
  const [editing, setEditing] = useState<{ key: string } | 'new' | null>(null);
  const done = () => setEditing(null);
  return (
    <section aria-labelledby={`${id}-title`}>
      <h3 className="settings-group-title" id={`${id}-title`}>
        {title}
      </h3>
      <p className="field-hint dictation-words-hint">{hint}</p>
      <ul className="settings-group dictation-words" data-testid={id}>
        {entries.map((e) =>
          editing !== null && editing !== 'new' && editing.key === entryKey(e) ? (
            <li key={entryKey(e)} className="settings-row">
              {form(e, done)}
            </li>
          ) : (
            <li key={entryKey(e)} className="settings-row dictation-word">
              <div className="dictation-word-text">
                <span className="settings-row-label">{label(e)}</span>
                {detail(e)}
              </div>
              <div className="dictation-tier-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`Edit ${label(e)}`}
                  onClick={() => setEditing({ key: entryKey(e) })}
                >
                  Edit
                </button>
                <button type="button" className="btn btn-sm" aria-label={`Delete ${label(e)}`} onClick={() => onRemove(e)}>
                  Delete
                </button>
              </div>
            </li>
          )
        )}
        {!entries.length && editing !== 'new' && <li className="settings-row field-hint">{empty}</li>}
        {editing === 'new' ? (
          <li className="settings-row">{form(null, done)}</li>
        ) : (
          <li className="settings-row dictation-words-add">
            <button type="button" className="btn btn-sm" onClick={() => setEditing('new')}>
              <Plus aria-hidden="true" /> Add {noun}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

/** The form's Save and Cancel, and why it can't be saved yet once the author has tried. */
function FormFoot({ problem, tried, onCancel }: { problem: string | null; tried: boolean; onCancel: () => void }) {
  return (
    <>
      {tried && problem && (
        <div className="field-error" role="alert">
          {problem}
        </div>
      )}
      <div className="dictation-word-form-actions">
        <button type="submit" className="btn btn-sm btn-primary">
          Save
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </>
  );
}

/** Escape in a form puts it away, and goes no further (Settings itself stays open); not one that ends an IME's composing. */
const escapes = (cancel: () => void) => (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || isImeComposing(e)) return;
  e.preventDefault();
  e.stopPropagation();
  cancel();
};

function TermForm({ list, opened, done }: { list: readonly DictationTerm[]; opened: DictationTerm | null; done: () => void }) {
  const id = useId();
  // The word as it was when the form opened: what the form changes, wherever it is in the list by the time it is saved.
  const [was] = useState(opened);
  const [word, setWord] = useState(was?.word ?? '');
  const [heard, setHeard] = useState(was?.heardAs.join(', ') ?? '');
  const [tried, setTried] = useState(false);
  const at = placeOf(list, termKey, was);
  const problem = termProblem(list, word, at < 0 ? null : at, heardAsList(heard));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem) return;
    const formed = { word: word.replace(/\s+/g, ' ').trim(), heardAs: heardAsList(heard) };
    // Made to the list as it is when saved: another change since (a correction saved from the chat) is kept.
    void save((now) => {
      const list = now.vocabulary;
      const i = placeOf(list, termKey, was);
      // Mishearings learned meanwhile kept, as many as there is room for beside the form's own.
      const heardAs = i < 0 ? formed.heardAs : mergedHeardAs(formed.heardAs, was?.heardAs ?? [], list[i]!.heardAs);
      const term = { ...formed, heardAs };
      return (
        termProblem(list, term.word, i < 0 ? null : i, term.heardAs) ?? {
          vocabulary: i < 0 ? [...list, term] : list.map((t, j) => (j === i ? term : t))
        }
      );
    }).then(done, () => {});
  };
  return (
    <form className="dictation-word-form" onSubmit={submit} onKeyDown={escapes(done)} aria-label={was ? `Edit ${was.word}` : 'Add a word'}>
      <label className="field-label" htmlFor={`${id}-word`}>
        Word
      </label>
      <input
        id={`${id}-word`}
        className="input"
        value={word}
        maxLength={DICTATION_PHRASE_MAX}
        autoFocus
        spellCheck={false}
        placeholder="SiteOrigin"
        onChange={(e) => setWord(e.target.value)}
      />
      <label className="field-label" htmlFor={`${id}-heard`}>
        Heard as <span className="dictation-optional">(optional)</span>
      </label>
      <input
        id={`${id}-heard`}
        className="input"
        value={heard}
        spellCheck={false}
        placeholder="sight origin, site oregon"
        aria-describedby={`${id}-heard-hint`}
        onChange={(e) => setHeard(e.target.value)}
      />
      <div className="field-hint" id={`${id}-heard-hint`}>
        What dictation writes when it mishears the word, separated by commas.
      </div>
      <FormFoot problem={problem} tried={tried} onCancel={done} />
    </form>
  );
}

function SnippetForm({ list, opened, done }: { list: readonly DictationSnippet[]; opened: DictationSnippet | null; done: () => void }) {
  const id = useId();
  const [was] = useState(opened);
  const [trigger, setTrigger] = useState(was?.trigger ?? '');
  const [text, setText] = useState(was?.text ?? '');
  const [tried, setTried] = useState(false);
  const at = placeOf(list, snippetKey, was);
  const problem = snippetProblem(list, trigger, text, at < 0 ? null : at);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem) return;
    const snippet = { trigger: trigger.replace(/\s+/g, ' ').trim(), text };
    void save((now) => {
      const list = now.snippets;
      const i = placeOf(list, snippetKey, was);
      return (
        snippetProblem(list, snippet.trigger, snippet.text, i < 0 ? null : i) ?? {
          snippets: i < 0 ? [...list, snippet] : list.map((x, j) => (j === i ? snippet : x))
        }
      );
    }).then(done, () => {});
  };
  return (
    <form
      className="dictation-word-form"
      onSubmit={submit}
      onKeyDown={escapes(done)}
      aria-label={was ? `Edit ${was.trigger}` : 'Add a snippet'}
    >
      <label className="field-label" htmlFor={`${id}-trigger`}>
        When you say
      </label>
      <input
        id={`${id}-trigger`}
        className="input"
        value={trigger}
        maxLength={DICTATION_PHRASE_MAX}
        autoFocus
        placeholder="my email"
        onChange={(e) => setTrigger(e.target.value)}
      />
      <label className="field-label" htmlFor={`${id}-text`}>
        Write
      </label>
      <textarea
        id={`${id}-text`}
        className="textarea"
        rows={3}
        value={text}
        maxLength={DICTATION_SNIPPET_TEXT_MAX}
        placeholder="hello@example.com"
        onChange={(e) => setText(e.target.value)}
      />
      <FormFoot problem={problem} tried={tried} onCancel={done} />
    </form>
  );
}

/** Settings › Dictation's Vocabulary and Snippets, as the settings hold them. */
export function DictationWords() {
  const dictation = useStore((s) => s.settings?.dictation) ?? DEFAULT_DICTATION_SETTINGS;
  return <DictationWordLists vocabulary={dictation.vocabulary} snippets={dictation.snippets} />;
}

/** The Vocabulary and Snippets lists, for these words and snippets. */
export function DictationWordLists({
  vocabulary,
  snippets
}: {
  vocabulary: readonly DictationTerm[];
  snippets: readonly DictationSnippet[];
}) {
  const removeTerm = (gone: DictationTerm) => {
    void save((now) => ({ vocabulary: now.vocabulary.filter((t) => termKey(t) !== termKey(gone)) })).then(
      () => toast(`“${gone.word}” was removed from your dictation vocabulary.`, 'info'),
      () => {}
    );
  };
  const removeSnippet = (gone: DictationSnippet) => {
    void save((now) => ({ snippets: now.snippets.filter((x) => snippetKey(x) !== snippetKey(gone)) })).then(
      () => toast(`The “${gone.trigger}” snippet was removed.`, 'info'),
      () => {}
    );
  };
  return (
    <>
      <EntryList
        id="settings-dictation-vocabulary"
        title="Vocabulary"
        hint="Names and words dictation writes your way, such as a brand or a component’s name. Add what it mishears one as to put that right too."
        entries={vocabulary}
        entryKey={termKey}
        noun="word"
        empty="No words yet."
        label={(t) => t.word}
        detail={(t) => (t.heardAs.length ? <span className="field-hint">Heard as {quoted(t.heardAs)}</span> : null)}
        form={(was, done) => <TermForm list={vocabulary} opened={was} done={done} />}
        onRemove={removeTerm}
      />
      <EntryList
        id="settings-dictation-snippets"
        title="Snippets"
        hint="Text dictation writes when you say its trigger, on its own or after “insert” or “paste”."
        entries={snippets}
        entryKey={snippetKey}
        noun="snippet"
        empty="No snippets yet."
        label={(s) => s.trigger}
        detail={(s) => <span className="field-hint dictation-snippet-text">{s.text}</span>}
        form={(was, done) => <SnippetForm list={snippets} opened={was} done={done} />}
        onRemove={removeSnippet}
      />
    </>
  );
}
