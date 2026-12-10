/**
 * Design directions (#5179): the cards a reply proposed, each a distinct look for the site (its name, why it fits, its
 * colors, its heading and body fonts and the layout it puts weight on), stacked to fit the chat's narrowest column.
 * Each offers Try this direction, which tries it as a variation in its own branch of the conversation and, once there
 * is one, Open variation (#5432: the words of Design Variations, with the branch named where it is told); a reply
 * with two or three offers Compare all directions, which tries every one and shows them side by side in Design
 * Variations. The chat says which cards have branches and does the branching; each reply reaches it through this
 * context, so the turns themselves stay as they were memoized. Without it (a reply shown elsewhere) the cards are shown
 * alone.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Columns3, GitBranch, MessagesSquare } from 'lucide-react';
import type { ChatMessage, DesignDirection, RunState } from '@shared/api';
import { storedDirections, swatchLabel } from '@shared/design-directions';
import { toast, useStore } from '../../store';
import { Tooltip } from '../../components/Tooltip';
import { Spinner } from '../../components/ui';
import { directionKey } from '../../lib/design-directions';
import { runLabel } from '../../lib/conversations';
import { RunBadge } from './RunBadge';

/** No request going: one object, so the store's selector returns the same value each time it is asked. */
const NO_RUNS: Record<string, RunState> = {};

export interface TurnDirections {
  /** The conversation branched for each card, by `directionKey`, as the project's conversations list them. */
  branches: ReadonlyMap<string, string>;
  /** Cards being branched now, by `directionKey`. */
  busy: ReadonlySet<string>;
  /** Why no card can be branched now (a read-only project, the history being cleared), or null. */
  blocked: string | null;
  /** Branch reply `messageId`'s cards `directionIds`; `compare` shows them side by side once they are. */
  branch: (messageId: string, directionIds: string[], compare: boolean) => void;
  /** Open the conversation a card was branched into. */
  open: (conversationId: string) => void;
}

export const TurnDirectionsContext = createContext<TurnDirections | null>(null);

/** Why Compare all directions waits: a card is being branched, and the comparison is asked for once it is. */
const COMPARE_BUSY = 'A direction is being started as a variation. Compare them once it is.';

/** A reply's design direction cards, when it has any: an ordinary reply shows nothing. */
export function DesignDirections({ m }: { m: ChatMessage }) {
  const cards = storedDirections(m.result?.directions);
  const actions = useContext(TurnDirectionsContext);
  if (!cards.length) return null;
  const ids = cards.map((d) => d.id);
  const anyBusy = !!actions && ids.some((id) => actions.busy.has(directionKey(m.id, id)));
  const allMade = !!actions && ids.every((id) => actions.branches.has(directionKey(m.id, id)));
  const compare = () => {
    if (!actions) return;
    if (anyBusy) return toast(COMPARE_BUSY, 'info');
    if (actions.blocked && !allMade) return toast(actions.blocked, 'info');
    actions.branch(m.id, ids, true);
  };
  return (
    <section className="directions" aria-label="Design directions">
      <ol className="direction-list">
        {cards.map((d) => (
          <DirectionCard key={d.id} m={m} d={d} actions={actions} />
        ))}
      </ol>
      {actions && cards.length >= 2 && (
        <Tooltip
          label="Compare all directions"
          state={
            anyBusy
              ? COMPARE_BUSY
              : actions.blocked && !allMade
                ? actions.blocked
                : allMade
                  ? 'Show every direction’s variation side by side'
                  : 'Try every direction as a variation and show them side by side as they are made'
          }
        >
          <button
            type="button"
            className="btn btn-sm direction-compare"
            aria-disabled={anyBusy || (!!actions.blocked && !allMade) || undefined}
            aria-busy={anyBusy || undefined}
            onClick={compare}
          >
            <Columns3 aria-hidden="true" /> Compare all directions
          </button>
        </Tooltip>
      )}
    </section>
  );
}

/** One direction: what it proposes, then its way to a variation of its own. */
function DirectionCard({ m, d, actions }: { m: ChatMessage; d: DesignDirection; actions: TurnDirections | null }) {
  const key = directionKey(m.id, d.id);
  const made = actions?.branches.get(key) ?? null;
  const busy = !!actions?.busy.has(key);
  const titleId = `direction-${m.id}-${d.id}`;
  // Its branch's request while one is filed (#5180): the card says the variation is still being made, as the stage and
  // the switcher do, rather than offering Open variation as if it were done.
  const run = useStore((s) => (made ? (Object.values(s.aiRuns ?? NO_RUNS).find((r) => r.conversationId === made) ?? null) : null));
  const working = made && run ? runLabel(made, run) : null;
  // Heard once its branch's request ends, as the badge just goes.
  const wasWorking = useRef(!!working);
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    if (working) setFinished(false);
    else if (wasWorking.current) setFinished(true);
    wasWorking.current = !!working;
  }, [working]);
  const press = () => {
    if (!actions) return;
    if (made) return actions.open(made);
    if (busy) return toast(`“${d.title}” is being started as a variation.`, 'info');
    if (actions.blocked) return toast(actions.blocked, 'info');
    actions.branch(m.id, [d.id], false);
  };
  return (
    <li className="direction" data-direction-id={d.id} aria-labelledby={titleId}>
      <div className="direction-head">
        <h4 className="direction-title" id={titleId}>
          {d.title}
        </h4>
        {made && working && <RunBadge id={made} run={run} />}
        {/* Said aloud as it changes, with the direction's name, in a region that stays put so every change is heard. */}
        <span className="sr-only" role="status">
          {made && working ? `${d.title}: ${working}` : finished ? `${d.title}: the AI has finished with this variation` : ''}
        </span>
      </div>
      <p className="direction-rationale">{d.rationale}</p>
      <ul className="direction-palette" aria-label={`Colors of ${d.title}`}>
        {d.palette.map((s, i) => (
          <li key={i} className="direction-swatch" style={{ background: s.color }}>
            <span className="sr-only">{swatchLabel(s)}</span>
          </li>
        ))}
      </ul>
      <dl className="direction-facts">
        <div>
          <dt>Headings</dt>
          <dd>{d.headingFont}</dd>
        </div>
        <div>
          <dt>Body text</dt>
          <dd>{d.bodyFont}</dd>
        </div>
        <div>
          <dt>Layout</dt>
          <dd>{d.emphasis}</dd>
        </div>
      </dl>
      {actions && (
        <Tooltip
          state={
            made
              ? working
                ? `${working}. Open the variation of “${d.title}”, a branch of this conversation`
                : `Open the variation of “${d.title}”, a branch of this conversation`
              : busy
                ? `“${d.title}” is being started as a variation`
                : (actions.blocked ?? `Try “${d.title}” as a variation, in a branch of this conversation that starts at this reply`)
          }
        >
          <button
            type="button"
            className="btn btn-sm direction-branch"
            data-branch={made ?? undefined}
            aria-disabled={(!made && (busy || !!actions.blocked)) || undefined}
            aria-busy={busy || undefined}
            onClick={press}
          >
            {made ? <MessagesSquare aria-hidden="true" /> : busy ? <Spinner decorative /> : <GitBranch aria-hidden="true" />}
            {made ? 'Open variation' : busy ? 'Starting variation…' : 'Try this direction'}
          </button>
        </Tooltip>
      )}
    </li>
  );
}
