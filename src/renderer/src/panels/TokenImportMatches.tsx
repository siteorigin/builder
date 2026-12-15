/**
 * The styles of a tokens file the site has from an earlier one with another value (#5915), in the import's review
 * (TokenImport.tsx): each by its path in the file, and for the author to choose, coming in as a separate style, which
 * is what happens unless they say otherwise, or updating the one here, shown with its value now, the file it has that
 * from and where the site uses it. A choice changes nothing until the import is applied.
 */
import { useId } from 'react';
import type { PresetMatch, PresetUpdates } from '@engine/style-preset';
import { sameValue } from '@shared/same';
import type { TokenUsage } from '../lib/project-worker/queries/token-uses';
import { ValueChange } from './PresetReview';
import { usedIn } from './token-used-in';

export function TokenImportMatches({
  matches,
  chosen,
  usage,
  disabled,
  onChoose
}: {
  matches: PresetMatch[];
  /** The style here each updates, by the incoming style's ID: none for one that comes in beside them. */
  chosen: PresetUpdates;
  /** Where the project uses its styles; null while it is worked out, and `failed` when it couldn't be. */
  usage: Pick<TokenUsage, 'places' | 'written'> | 'failed' | null;
  disabled: boolean;
  onChoose: (next: PresetUpdates) => void;
}) {
  const uid = useId();
  const pick = (id: string, to: string | null) => {
    const { [id]: _was, ...rest } = chosen;
    onChoose(to === null ? rest : { ...rest, [id]: to });
  };
  // All at once only where there is one style a token can mean: which of several is the author's to say.
  const clear = matches.filter((m) => m.styles.length === 1);
  const allChosen = clear.length > 0 && clear.every((m) => chosen[m.id] === m.styles[0].id);
  const where = (id: string) =>
    usage === null ? 'Looking for where it is used…' : usage === 'failed' ? 'Where it is used couldn’t be worked out.' : usedIn(usage, id);
  return (
    <section aria-labelledby={uid} data-token-matches>
      <div className="ps-match-head">
        <h3 id={uid}>Here from an earlier file, with another value</h3>
        {clear.length > 1 && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={disabled}
            onClick={() => onChoose(allChosen ? {} : { ...chosen, ...Object.fromEntries(clear.map((m) => [m.id, m.styles[0].id])) })}
            data-token-matches-all
          >
            {allChosen ? 'Update none' : clear.length === matches.length ? 'Update all' : `Update the ${clear.length} with one match`}
          </button>
        )}
      </div>
      <p className="ps-hint">
        Updating a style changes it everywhere the site uses it. Adding the new value as a separate style leaves those places as they are.
      </p>
      <div className="ps-matches">
        {matches.map((m, i) => {
          const path = m.origin.collection ? `${m.origin.path} in ${m.origin.collection}` : m.origin.path;
          return (
            <fieldset key={m.id} className="ps-match" disabled={disabled} data-token-match={m.id}>
              <legend className="ps-name">
                {m.label}
                <span className="ps-why mono">{path}</span>
              </legend>
              <div className="ps-match-options">
                <label className="ps-match-option">
                  <input
                    type="radio"
                    name={`${uid}-${i}`}
                    checked={chosen[m.id] === undefined}
                    onChange={() => pick(m.id, null)}
                    data-token-match-add
                  />
                  <span>{m.here ? `Keep “${m.here}”, which has the new value already` : 'Add the new value as a separate style'}</span>
                </label>
                {m.styles.map((s) => (
                  <label key={s.id} className="ps-match-option">
                    <input
                      type="radio"
                      name={`${uid}-${i}`}
                      checked={chosen[m.id] === s.id}
                      onChange={() => pick(m.id, s.id)}
                      data-token-match-update={s.id}
                    />
                    <span className="ps-stack">
                      <span>Update “{s.label}”</span>
                      {(!s.dark || !sameValue(s.before, s.after)) && <ValueChange group={m.group} before={s.before} after={s.after} />}
                      {s.dark && (
                        <span className="ps-kept">
                          <span className="badge">Dark</span>
                          <ValueChange group={m.group} before={s.dark.before} after={s.dark.after} />
                        </span>
                      )}
                      <span className="ps-why">
                        Imported from <span className="mono">{s.file}</span>. <span data-token-match-uses>{where(s.id)}</span>
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}
