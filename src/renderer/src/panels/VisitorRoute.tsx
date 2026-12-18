import { useId, useRef } from 'react';
import { Check, ExternalLink, TriangleAlert } from 'lucide-react';
import type { VisitorGoal } from '@shared/first-steps';
import { holdingMode, SITE_VISIBILITY_LABELS, type HoldingMode } from '@shared/site-visibility';
import {
  practiceAt,
  untested,
  visitorConfirmable,
  visitorLivePage,
  type VisitorPlace,
  type VisitorRoute as Route,
  type VisitorStage
} from '@pipeline/visitor-action';
import { api, getState, setState, toast, useStore } from '../store';
import { Segmented } from '../components/ui';
import { leaveStudio, openLayout, selectPage, setMode } from '../lib/actions';
import { openEditorDestination } from '../lib/open-destination';
import { keepingPages } from '../lib/small-window-pages';
import { platformKeys } from './CopyPaste';
import { confirmVisitorAction, updateVisitor } from '../lib/visitor-route';

/**
 * Get started's route to the site's main visitor action (#5878): which goal matters (asked when the site has a contact
 * form and a signup form), every place the website shows that form with whether it can send and where to, each place's
 * setting a click away, and how far the owner has got, through to their own word that a real one arrived through each
 * destination. The editor never sends one: a test is the owner's, from the live page.
 */

/** The step's name, by the goal it follows. */
export function visitorStepTitle(goal: VisitorGoal | null | undefined): string {
  if (goal === 'signup') return 'Make your signup form work';
  if (goal === 'contact') return 'Make your contact form work';
  return 'Make your forms work';
}

/** What the owner sends to test it, and what arriving means: a message in their inbox, a sign-up in their list. */
export const VISITOR_WORDS: Record<VisitorGoal, { form: string; one: string; arrived: string }> = {
  contact: { form: 'contact form', one: 'a message', arrived: 'It reached my inbox' },
  signup: { form: 'signup form', one: 'a sign-up', arrived: 'It’s in my list' }
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The step's hint while it is the next one: how far setting it up has got. */
export function visitorStepHint(route: Route): string {
  if (!route.goal) return 'Choose which matters most, then connect each place it appears.';
  const open = route.places.filter((p) => p.problem).length;
  if (!open) return 'Every place is connected.';
  return `${plural(open, 'place')} still to connect, of ${route.places.length}.`;
}

/** Where the form appears, in a sentence: how many places, and how many of the website's pages they reach. */
function whereText(goal: VisitorGoal, places: readonly VisitorPlace[]): string {
  const pages = places.reduce((n, p) => n + p.pages, 0);
  if (places.length === 1)
    return `Your ${VISITOR_WORDS[goal].form} appears in one place${pages > 1 ? `, on ${plural(pages, 'page')}` : ''}.`;
  return `Your ${VISITOR_WORDS[goal].form} appears in ${places.length} places, on ${plural(pages, 'page')}.`;
}

/**
 * What the route says the owner has done, and what is left, by stage: a practice, an export and a live test differ.
 * `page` is where the next test is sent from; `left` and `of` count the destinations still to confirm. While the site is
 * held (`holding`), an export has the holding page alone, so none would have the form.
 */
function stageText(
  stage: VisitorStage,
  route: Route,
  page: string | null,
  left: number,
  of: number,
  holding: HoldingMode | null,
  confirmedAt?: string
): string {
  const one = route.goal ? VISITOR_WORDS[route.goal].one : 'a message';
  const from = page ? `from the ${page} page` : 'from the live site';
  // Each list or inbox the forms send to is tested on its own.
  const more = of > 1 && left < of ? ` ${of - left} of ${of} places it sends to confirmed.` : '';
  switch (stage) {
    case 'choose':
      return 'Choose what matters most, to check every place it appears.';
    case 'setup': {
      if (!route.places.length) return 'No page shows it yet.';
      const ready = route.places.filter((p) => !p.problem).length;
      return route.places.length === 1
        ? 'Connect it so it reaches you.'
        : `${ready} of ${route.places.length} places can send. Each place sends with its own settings, so connect every one.`;
    }
    case 'ready':
      return `Connected. Try a practice send in Preview, which sends nothing, then publish and send ${one} for real.`;
    case 'rehearsed':
      return `Practiced in Preview, which sends nothing. Publish or export the site, then send ${one} for real.`;
    case 'unexported':
      if (holding)
        return `${SITE_VISIBILITY_LABELS[holding]} is on, so an export has the holding page alone. Make the site Public, export the website again and put the new files on your host, then send ${one} to test it.`;
      return `The files you last exported don’t have your ${route.goal ? VISITOR_WORDS[route.goal].form : 'form'} as it is now. Export the website again and put the new files on your host, then send ${one} to test it.`;
    case 'exported':
      return `The website’s files are exported. Once a host serves them, send ${one} ${page ? `from the ${page} page` : 'from the site'} and check that it arrives.${more}`;
    case 'pushed':
      return `The site is in its Git repository. Once a host builds it, send ${one} ${page ? `from the ${page} page` : 'from the site'} and check that it arrives.${more}`;
    case 'unpublished':
      return `Where it sends changed since you last published, so the live site still sends to the old place. Publish, then send ${one} to test it.`;
    case 'unverified':
      return `Published, but the live site didn’t answer its check. Once it does, send ${one} ${from} and check that it arrives.${more}`;
    case 'live':
      return `Your site is live. Send ${one} ${from} and check that it arrives. Nothing is sent for you.${more}`;
    case 'confirmed':
      return `You confirmed ${one} arrived${of > 1 ? ` through each of the ${of} places it sends to` : ''}${confirmedAt ? `, last on ${dateText(confirmedAt)}` : ''}.`;
    case 'changed':
      return `Where it sends changed since you confirmed ${one} arrived. Send a fresh test ${from}.`;
  }
}

function dateText(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Open a place's form at the setting that fixes it (or connects it), or the component placement whose design holds it. */
function openPlace(p: VisitorPlace) {
  keepingPages(() =>
    openEditorDestination(
      p.direct
        ? { kind: 'form', owner: p.owner, nodeId: p.nodeId, setting: p.setting }
        : { kind: 'element', owner: p.owner, nodeId: p.nodeId },
      'pages'
    )
  );
}

/**
 * A practice send: Preview where the form is, where a form's send is answered inside the page. The first page that
 * shows one, else a layout's first entry; a shared part's form shows on the page Preview is on.
 */
function practise(places: readonly VisitorPlace[]) {
  const st = getState().snapshot?.state;
  if (!st) return;
  const at = practiceAt(st, places);
  leaveStudio();
  if (at && 'pageId' in at) keepingPages(() => selectPage(at.pageId, null));
  else if (at) openLayout(at.collectionId, at.entryId);
  setMode('preview');
}

export function VisitorRoutePanel({
  route,
  id,
  held,
  dismissable
}: {
  route: Route;
  id: string;
  /** The project is open read-only: nothing here can be changed. */
  held: boolean;
  /** It can be put away (Not now): not once every step is done. */
  dismissable: boolean;
}) {
  const goalLabel = useId();
  const stageRef = useRef<HTMLParagraphElement>(null);
  const liveUrl = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.url);
  const site = useStore((s) => s.snapshot?.state.site);
  const record = useStore((s) => s.firstSteps?.visitor);
  const { goal, places, stage } = route;
  const holding = holdingMode(site);
  const live = goal && liveUrl && site ? visitorLivePage(goal, places, liveUrl, site, record) : null;
  const prints = [...new Set(places.map((p) => p.print))];
  const left = untested(places, record);
  // The destination the next test confirms: the live page's, else (a site on a host of the owner's) the first left.
  const next = live ?? (left.length ? places.find((p) => p.print === left[0]) : undefined);
  const nextPage = live?.title ?? (next && 'at' in next ? (next.at?.title ?? next.label) : null);
  const testing = visitorConfirmable(stage) && stage !== 'ready' && stage !== 'rehearsed' && stage !== 'confirmed';
  const lastConfirmed = Object.values(record?.confirmed ?? {})
    .sort()
    .at(-1);

  const confirm = () => {
    if (!next) return;
    const opening = getState().snapshot?.workspaceKey;
    const done = confirmVisitorAction(opening, next.print);
    if (!done) return;
    // The button goes with the test it confirmed: focus goes to what the route now says.
    requestAnimationFrame(() => stageRef.current?.focus({ preventScroll: true }));
    toast('Recorded. A change of where it sends will ask for a fresh test.', 'info', {
      label: 'Undo',
      opening,
      run: done.undo
    });
  };
  const dismiss = () => {
    updateVisitor({ dismissed: true });
    toast(`Put away. Show Get started from the command menu (${platformKeys('⌘K')}) brings it back.`, 'info', {
      label: 'Undo',
      opening: getState().snapshot?.workspaceKey,
      run: () => updateVisitor({ dismissed: undefined })
    });
  };

  return (
    <div className="gs-route" id={id} data-testid="gs-route">
      {route.goals.length > 1 && (
        <div className="gs-route-goal">
          <span id={goalLabel} className="gs-route-ask">
            What should visitors do first?
          </span>
          <Segmented
            radio
            full
            labelledBy={goalLabel}
            value={goal}
            locked={held}
            onChange={(g) => updateVisitor({ goal: g })}
            options={[
              { value: 'contact', label: 'Send a message' },
              { value: 'signup', label: 'Sign up' }
            ]}
          />
        </div>
      )}
      {goal && places.length > 0 && (
        <>
          <p className="gs-route-where">{whereText(goal, places)}</p>
          <ul className="gs-route-places" data-testid="gs-route-places">
            {places.map((p) => (
              <li key={`${p.owner.kind}:${p.owner.id}:${p.nodeId}:${p.print}`} className={p.problem ? 'open' : 'set'}>
                <span className="gs-route-mark" aria-hidden="true">
                  {p.problem ? <TriangleAlert /> : <Check />}
                </span>
                <span className="gs-route-place">
                  <span className="gs-route-label">
                    {p.label}
                    {p.shared && <span className="gs-route-reach">Shared, on {plural(p.pages, 'page')}</span>}
                  </span>
                  <span className="gs-route-dest">
                    {p.problem ? <span className="sr-only">Can’t send yet: </span> : <span className="sr-only">Sends to </span>}
                    {p.problem ?? p.destination}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={held}
                  onClick={() => openPlace(p)}
                  aria-label={`${p.problem ? 'Fix' : 'Settings'}: ${p.label}`}
                >
                  {p.problem ? 'Fix' : 'Settings'}
                </button>
              </li>
            ))}
          </ul>
          {/* Another list or inbox for one place is the owner's to choose: said, never flagged. */}
          {prints.length > 1 && !places.some((p) => p.problem) && (
            <p className="gs-route-note">They send to {prints.length} different places, each as you set it.</p>
          )}
        </>
      )}
      <p ref={stageRef} tabIndex={-1} className="gs-route-stage" data-testid="gs-route-stage" data-stage={stage}>
        {stageText(stage, route, nextPage, left.length, prints.length, holding, lastConfirmed)}
      </p>
      {testing && next && prints.length > 1 && (
        <p className="gs-route-note">Test the form that sends to {places.find((p) => p.print === next.print)?.destination}.</p>
      )}
      <div className="gs-route-actions">
        {(stage === 'ready' || stage === 'rehearsed') && (
          <button type="button" className="btn btn-sm" onClick={() => practise(places)}>
            Practice in Preview
          </button>
        )}
        {stage === 'unexported' && !holding && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={held}
            onClick={() => setState({ modal: { kind: 'export', tab: 'files' } })}
          >
            Export again
          </button>
        )}
        {live && stage !== 'unpublished' && (testing || stage === 'confirmed') && (
          <button data-external-link type="button" className="btn btn-sm" onClick={() => void api.app.openExternal(live.url)}>
            <ExternalLink size={13} aria-hidden /> <span className="label">Open the {live.title} page</span>
          </button>
        )}
        {goal && testing && next && (
          <button type="button" className="btn btn-sm" disabled={held} onClick={confirm}>
            {VISITOR_WORDS[goal].arrived}
          </button>
        )}
        {dismissable && stage !== 'confirmed' && (
          <button type="button" className="btn btn-ghost btn-sm gs-route-dismiss" disabled={held} onClick={dismiss}>
            Not now
          </button>
        )}
      </div>
    </div>
  );
}
