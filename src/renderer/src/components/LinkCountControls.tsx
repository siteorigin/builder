import { useId, useState } from 'react';
import type { LinkCount, SiteDoc } from '@shared/types';
import { EVENT_SERVICES, eventServices, integration } from '@shared/integrations';
import { LINK_EVENT_MAX, eventText, linkEventProblem } from '@shared/link-count';
import { SwitchRow } from './ui';

/** Names joined as a sentence says them: "A", "A and B", "A, B and C". */
const listed = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * Whether each click on a link is counted in the site's analytics, and under what name (#3614): a switch, and while it
 * is on, the event's name, which the link's own words stand in for while it is empty. Only a link that leads off the
 * site or to a file can be counted (shared/link-count.ts), so callers show it for those alone. A site with no service
 * that records events is told which ones do, and the choice is kept for when one is added.
 *
 * `live` (a dialog that applies the link as a whole): every change to the name is passed on as it is typed, one that
 * cannot be used included, so the dialog can refuse to apply it (countProblem) rather than apply the last one that
 * could. Otherwise the name is passed on once it is finished (Enter, or leaving the field), as one edit, and only when
 * it can be used.
 */
export function LinkCountControls({
  value,
  onChange,
  site,
  words,
  live
}: {
  value: LinkCount | undefined;
  onChange: (count: LinkCount | undefined) => void;
  site: Pick<SiteDoc, 'integrations'>;
  /** The link's own words, when known: what the event is named while the name is empty. */ words?: string;
  live?: boolean;
}) {
  const id = useId();
  const services = eventServices(site);
  // Plausible lists an event only under a goal of its name (https://plausible.io/docs/custom-event-goals).
  const goal = services.includes(integration('plausible').name)
    ? ' Plausible lists it once it has a custom event goal of the same name.'
    : '';
  // Enhanced measurement (https://support.google.com/analytics/answer/9216061) records every outbound click and download too.
  const google = services.includes(integration('googleAnalytics').name)
    ? ' Google Analytics also records its own click or file_download event for it while Enhanced measurement has those on.'
    : '';
  // Its script records every click that leaves the site by itself, so only a file of the site's own is recorded by name.
  const ahrefs = services.includes(integration('ahrefs').name)
    ? ' Ahrefs Web Analytics records links to other sites itself, by address. It lists a file once the event’s name is added under Tracked events there.'
    : '';
  // A goal of its takes no capitals or spaces.
  const datafast = services.includes(integration('datafast').name)
    ? ' DataFast names its goal in lowercase with underscores, so Book a call is book_a_call.'
    : '';
  // Its view of named events counts only names without spaces.
  const betterloop = services.includes(integration('betterloop').name)
    ? ' Betterloop names its event with periods for spaces, so Book a call is Book.a.call.'
    : '';
  const cabin = services.includes(integration('cabin').name)
    ? ' Cabin Analytics records events only on a Cabin plan that includes them.'
    : '';
  // It logs a click that leaves the site, or a download, as an action of its own beside the goal.
  const clicky = services.includes(integration('clicky').name)
    ? ' Clicky records it as a goal, beside its own entry for a link to another site or a download.'
    : '';
  const hint = !value
    ? undefined
    : services.length
      ? `Recorded in ${listed(services)} on the published site, never from the editor’s preview.${goal}${google}${ahrefs}${datafast}${betterloop}${cabin}${clicky}`
      : `Recorded once the site has ${listed(EVENT_SERVICES).replace(/ and (?=[^,]*$)/, ' or ')}: add one in Site settings › Integrations.`;
  return (
    <div className="link-count">
      <SwitchRow
        checked={!!value}
        onChange={(on) => onChange(on ? { ...(value ?? {}) } : undefined)}
        label="Count clicks in analytics"
        hint={hint}
      />
      {/* Typed as it goes (live), the name is the field's own; otherwise a new one (an undo) starts it afresh. */}
      {value && (
        <EventName
          key={live ? 'live' : (value.event ?? '')}
          id={`${id}-event`}
          value={value.event ?? ''}
          words={words}
          live={live}
          onChange={(event) => onChange(event ? { event } : {})}
        />
      )}
    </div>
  );
}

/** The event's name: kept as typed while it is too long or holds control characters, said beside it, never cut short. */
function EventName({
  id,
  value,
  words,
  live,
  onChange
}: {
  id: string;
  value: string;
  words?: string;
  live?: boolean;
  onChange: (event: string) => void;
}) {
  const [text, setText] = useState(value);
  const problem = linkEventProblem(eventText(text));
  const commit = () => {
    if (problem || eventText(text) === value) return;
    onChange(eventText(text));
  };
  const shown = words ? eventText(words).slice(0, LINK_EVENT_MAX) : '';
  return (
    <div className="link-count-name">
      <label className="field-label" htmlFor={id}>
        Event name
      </label>
      <input
        id={id}
        className="input sm"
        value={text}
        placeholder={shown || 'The link’s words'}
        spellCheck={false}
        aria-invalid={problem ? true : undefined}
        aria-describedby={`${id}-note`}
        onChange={(e) => {
          setText(e.target.value);
          if (live) onChange(eventText(e.target.value));
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !live) {
            e.preventDefault();
            commit();
          }
        }}
      />
      {problem ? (
        <div className="field-error" id={`${id}-note`} role="alert">
          {problem}
        </div>
      ) : (
        <div className="field-hint" id={`${id}-note`}>
          {shown ? `Leave it empty to use the link’s words, “${shown}”.` : 'Leave it empty to use the link’s words as visitors see them.'}
        </div>
      )}
    </div>
  );
}
