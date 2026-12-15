import type { PostImportRedirection } from '@shared/api';
import { enterToggles, ReviewDisclosure, ReviewHeading } from './ImportReview';

/** How many rules left to the author are listed open; more fold behind their count. */
const MANUAL_SHOWN = 5;
/** From this many rules to confirm on, one button ticks or unticks them all. */
const ALL_FROM = 5;

/** The rules the author can confirm: each a redirect the import can add. */
export const keepable = (list: readonly PostImportRedirection[] | undefined): PostImportRedirection[] =>
  (list ?? []).filter((r) => !!r.to && !r.kept && !r.reason);

/** Where a rule led on the old site, its own address left off; nothing when that is where it leads here too. */
function ledTo({ target, to }: PostImportRedirection): string | undefined {
  const path = target?.replace(/^https?:\/\/[^/]+(?=\/)/i, '');
  return path && path.replace(/\/$/, '') !== to?.replace(/\/$/, '') ? path : undefined;
}

/**
 * The rules of the old site's Redirection plugin in an import's review (#6157): each it can keep, with the old address
 * and where that leads once imported, ticked until the author leaves it out (`left`, by ID), then each other one with
 * why it is theirs to look at.
 */
export function PostImportRedirections({
  rules,
  left,
  setLeft,
  disabled
}: {
  rules: readonly PostImportRedirection[];
  left: ReadonlySet<string>;
  setLeft: (left: ReadonlySet<string>) => void;
  disabled: boolean;
}) {
  const offered = keepable(rules);
  const kept = rules.filter((r) => r.kept);
  const manual = rules.filter((r) => !r.kept && !offered.includes(r));
  const ticked = offered.filter((r) => !left.has(r.id)).length;
  const set = (id: string, on: boolean) => {
    const next = new Set(left);
    if (on) next.delete(id);
    else next.add(id);
    setLeft(next);
  };
  const manualList = (
    <>
      <p className="import-review-what">
        The import doesn’t bring these. Add a redirect for each one still needed in Site settings, under Redirects.
      </p>
      <ul className="import-names single" data-testid="post-import-redirections-manual">
        {manual.map((r) => (
          <li key={r.id}>
            <code>{r.from}</code>
            {r.target ? (
              <>
                {' '}
                went to <code>{r.target}</code>.
              </>
            ) : (
              ':'
            )}{' '}
            {r.reason}
          </li>
        ))}
      </ul>
    </>
  );
  const manualSaid = `${manual.length.toLocaleString()} ${manual.length === 1 ? 'redirect' : 'redirects'} to check by hand`;
  return (
    <section
      className="import-review-group post-import-redirections"
      aria-labelledby="post-import-redirections"
      data-testid="post-import-redirections"
    >
      <ReviewHeading id="post-import-redirections">Redirects from the old site</ReviewHeading>
      {offered.length > 0 && (
        <>
          <p className="import-review-what" id="post-import-redirections-what">
            The old site’s Redirection plugin sent visitors on from these addresses. Each one ticked keeps working here.
          </p>
          {offered.length >= ALL_FROM && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={() => {
                // Those another way of importing offers stay as they were left.
                const others = [...left].filter((id) => !offered.some((r) => r.id === id));
                setLeft(new Set([...others, ...(ticked ? offered.map((r) => r.id) : [])]));
              }}
              data-testid="post-import-redirections-all"
            >
              {ticked ? 'Untick all' : 'Tick all'}
            </button>
          )}
          <ul className="post-import-redirections-list" aria-describedby="post-import-redirections-what">
            {offered.map((r) => {
              const was = ledTo(r);
              const on = !left.has(r.id);
              return (
                <li key={r.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={disabled}
                      onChange={(e) => set(r.id, e.target.checked)}
                      onKeyDown={(e) => enterToggles(e, () => set(r.id, !on))}
                      data-testid="post-import-redirection"
                    />
                    <span>
                      <code>{r.from}</code> goes to {r.title ? `“${r.title}” at ` : ''}
                      <code>{r.to}</code>
                      {r.temporary && (
                        <>
                          {' '}
                          <span className="badge">Temporary</span>
                        </>
                      )}
                      {r.pending && ' once that is published'}
                      {was && (
                        <span className="muted">
                          {' '}
                          (on the old site, <code>{was}</code>)
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {kept.length > 0 && (
        <p className="import-review-what" data-testid="post-import-redirections-kept">
          {kept.length === 1
            ? '1 redirect of the old site already works'
            : `${kept.length.toLocaleString()} redirects of the old site already work`}{' '}
          on this website.
        </p>
      )}
      {manual.length > MANUAL_SHOWN ? (
        <ReviewDisclosure summary={manualSaid} testId="post-import-redirections-check">
          {manualList}
        </ReviewDisclosure>
      ) : (
        manual.length > 0 && (
          <div>
            <h4 className="post-import-choice-title">{manualSaid}</h4>
            {manualList}
          </div>
        )
      )}
    </section>
  );
}
