import { languageKey } from '@shared/languages';
import { LANGUAGE_SUGGESTIONS } from './site-details';

/** The label a suggested language shows beside its code: its English name, then its own when that differs. */
export const suggestionLabel = (l: { name: string; ownName: string | null }) => (l.ownName ? `${l.name} (${l.ownName})` : l.name);

/**
 * The languages a language field suggests as it is typed, by English name, own name or code: each option's value is
 * the code the field saves and its label the names, so choosing one saves its code. A field points its `list` at `id`.
 * Languages in `exclude` (by languageKey) aren't suggested: a page's versions already have them.
 */
export function LanguageSuggestions({ id, exclude }: { id: string; exclude?: ReadonlySet<string> }) {
  return (
    <datalist id={id}>
      {LANGUAGE_SUGGESTIONS.filter((l) => !exclude?.has(languageKey(l.code))).map((l) => (
        <option key={l.code} value={l.code}>
          {suggestionLabel(l)}
        </option>
      ))}
    </datalist>
  );
}
