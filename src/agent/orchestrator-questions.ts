/** The questions a run asks the author: the model's own, and the app's before a change only the author may allow. */
import { FORM_ROUTING_PROPS } from '@engine/form-destinations';
import { type FormRoutingGrant, type FormRoutingReview, formRoutingPrompt, formRoutingQuestion } from '@engine/form-routing';
import { type ChatImageRef, type FormRoutingPrompt, type RunStatus, TYPED_YES } from '@shared/api';
import { maskMentions } from '@shared/chat-mentions';
import { newId } from '@shared/ids';
import { withoutNoteFeedback } from '@shared/live/notes';
import { pageGlance } from './context';
import { pageLabel, singlePageChoice, widenChoices } from './scope';
import type { ToolGroup } from './tool-groups';
import type { RunAttempt } from './orchestrator-attempt';
import { requestMessage } from './orchestrator-context';
import { confirmsWrite } from './orchestrator-groups';
import { readState, refused } from './orchestrator-project';
import { STOPPED_ANSWER, WRITE_NO } from './orchestrator-prompts';
import { type RunSession, typedAnswer } from './orchestrator-shared';

/**
 * Ask the user a question and wait for the answer. `resume` is what the run goes back to once it is answered: the
 * app's own question, asked while the run checks its work, goes back to checking. `own`: the app's own question (a
 * source connection #1964, an endpoint save or test #1974), never saveable, shown with what it would do (`detail`).
 */
export function askUser(
  attempt: RunAttempt,
  question: string,
  choices: string[],
  widenScope?: boolean,
  images?: ChatImageRef[],
  resume: RunStatus = 'running',
  routing?: FormRoutingPrompt,
  own?: { detail?: string; preview?: string },
  descriptions?: (string | null)[]
) {
  const { run, msg, signal, session, ask, webPages, requestText, ctx, indent, requestItem, owner } = attempt;

  return new Promise<string>((resolve) => {
    // Stopped before the question could be shown: there is nothing to wait for.
    if (signal.aborted) return resolve(STOPPED_ANSWER);
    attempt.activeMs += Date.now() - attempt.lastResume;
    // A question can never be granted more: nothing in it may change.
    const widen = !ask && !!widenScope && attempt.authority.kind !== 'site';
    const limit =
      attempt.authority.kind === 'component'
        ? 'the component'
        : attempt.authority.kind === 'page' || attempt.authority.kind === 'entry' || attempt.authority.kind === 'template'
          ? attempt.authority.label
          : 'the selection';
    const [yes, no] = widenChoices(attempt.authority);
    // A request that names exactly one other page may be allowed that page alone (#2611), and one sent from a selection
    // the page it is on (#2904), by its ID as it was offered.
    const single = widen ? singlePageChoice(readState(attempt), attempt.authority, requestText, ctx?.mentions) : null;
    const offered = widen ? (single ? [yes, single.choice, no] : [yes, no]) : choices;
    const id = newId('q');
    run.pendingQuestion = {
      id,
      ...(!widen && own?.preview ? { preview: own.preview } : {}),
      // Once the run let go of the project to restore a saved version (#1947), there is no run for a held edit to be saved into;
      // the app's own question (#1964, #1974) holds no edits of the author's to save: it allows exactly what it describes.
      saveable: !routing && !attempt.restored && !own,
      saving: new Set(),
      edits: [],
      resolve: (a) => {
        attempt.lastResume = Date.now();
        // Stop settles the question too; the run is stopping, not working again.
        if (signal.aborted) return resolve(a);
        owner.setStatus(run, resume);
        // An address the author typed as their answer is one they named; a choice offered is the model's own words.
        const typed = typedAnswer(msg.questions?.find((q) => q.id === id));
        if (typed) webPages?.name(maskMentions(withoutNoteFeedback(typed)));
        if (widen && (a === yes || TYPED_YES.test(a))) {
          attempt.authority = { kind: 'site' };
          // The request's own context says so too, so its allowedScope never contradicts the answer (#1961).
          requestItem.text = requestMessage(attempt);
          resolve(`${a}. You may now change anything needed for this request.`);
        } else if (widen && single && a === single.choice) {
          // That page alone, for this request: the conversation's scope stays as it was, and nothing else may change.
          const page = Object.hasOwn(session.state.pages, single.pageId) ? session.state.pages[single.pageId] : undefined;
          if (!page) return resolve(`${a}. That page is no longer in the site, so nothing more is allowed. Keep changes within ${limit}.`);
          attempt.authority = { kind: 'page', pageId: single.pageId, label: pageLabel(page.title) };
          // The run goes on from that page's sections, in the room the first look had once the request fitted. A
          // selection's run had no first look, and none is added now, past the room it was measured in: it reads the page.
          if (attempt.glance)
            attempt.glance = pageGlance(readState(attempt), single.pageId, attempt.glanceRoom, indent, attempt.slotDetails);
          requestItem.text = requestMessage(attempt);
          resolve(
            `${a}. You may now change only ${attempt.authority.label} (page ${single.pageId}): its sections and its own settings, ${single.current ? 'not other pages' : 'not the page this request was sent from'}. Keep changes within it.`
          );
        } else if (widen) resolve(`${a}. Keep changes within ${limit}.`);
        else resolve(a);
      }
    };
    // Each question is added to the turn, so earlier questions and their answers stay with it.
    // Only the app's own question about where a form sends (approveRouting) carries its review, for its dialog.
    (msg.questions ??= []).push({
      id,
      text: question,
      choices: offered,
      ...(widen ? { widen: true } : {}),
      ...(!widen && descriptions?.some((d) => d) && descriptions.length === choices.length ? { choiceDescriptions: descriptions } : {}),
      ...(!widen && images?.length ? { images } : {}),
      ...(!widen && routing ? { formRouting: routing } : {}),
      ...(!widen && own ? { own: true } : {}),
      ...(!widen && own?.detail ? { detail: own.detail } : {})
    });
    run.learn?.({ type: 'question', question: msg.questions.at(-1) });
    owner.setStatus(run, 'awaiting-input');
    owner.emitMessage(run, msg);
  });
}

/**
 * A batch the session refused because it changes where a contact form sends (engine/form-routing), the site's
 * head code (engine/head-code-review, #2048), where Site search sends (engine/search-review, #2269), or whether
 * the site asks visitors for consent (engine/consent-review, #3615), or adds an embedded widget's scripts
 * (engine/widgets, #5511), or has a collection's comments load from an address of the author's own
 * (engine/comment-review, #5768), sent again once the user allows exactly those
 * changes when the app asks, in its own words. The model never asks for it, words it, or answers it: only this question's Allow (or a
 * typed yes to it) grants the batch it names.
 */
export async function approveRouting(
  attempt: RunAttempt,
  review: FormRoutingReview,
  send: (grant: FormRoutingGrant) => ReturnType<RunSession['apply']>
) {
  const { run, signal, session } = attempt;

  const site = {
    headCode: review.headCode,
    search: review.search,
    consent: review.consent,
    widgets: review.widgets,
    comments: review.comments
  };
  const { text, choices, allow } = formRoutingQuestion(review.changes, site);
  // The editor shows it in its own dialog, each form's destination before and after (#1130), the head code whole
  // on each side, the address Site search sends to, and what loads without asking once the site stops asking.
  const answer = await askUser(
    attempt,
    text,
    choices,
    false,
    undefined,
    run.status === 'awaiting-input' ? 'running' : run.status,
    formRoutingPrompt(review.changes, site)
  );
  if (signal.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  if (answer !== allow && !TYPED_YES.test(answer)) {
    const kept = [
      review.changes.length ? 'where the contact form sends its messages' : '',
      review.headCode ? 'the site’s head code as it is' : '',
      review.search ? 'where Site search sends visitors’ searches' : '',
      review.consent ? 'the site asking visitors for consent' : '',
      review.widgets ? 'the site’s embedded widgets as they are' : '',
      review.comments ? 'where its collections load comments from' : ''
    ]
      .filter(Boolean)
      .join(' and ');
    const without = [
      review.changes.length ? `a form's ${FORM_ROUTING_PROPS.join(', ')}, or the design or code that decides them` : '',
      review.headCode ? 'the site’s headCode' : '',
      review.search
        ? `the site's search (its Upstash search (SearchSocket) provider or endpoint: searches would go to ${review.search.after})`
        : '',
      review.consent ? 'the site’s privacyConsent (keep it on)' : '',
      review.widgets ? 'an embed’s widget code (keep each embed’s url an address, or the widget code it already has)' : '',
      review.comments
        ? `a collection's comments (keep them off any address of the user's own: ${[...new Set(review.comments.added.flatMap((c) => c.hosts))].join(', ')})`
        : ''
    ]
      .filter(Boolean)
      .join(', or ');
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      `The user kept ${kept}. Nothing in this batch was applied: send the rest of it again without changing ${without}.`,
      true
    );
  }
  // Only the session gives a grant, for the review it filed, while the project is as the user saw it.
  const grant = session.grantFormRouting(review.id);
  if (!grant)
    return refused(
      attempt,
      'STALE_REVISION',
      'The project changed while the user was asked, so their answer no longer covers this batch. Nothing in it was applied: read the latest state and send it again.',
      true
    );
  return send(grant);
}

/**
 * Whether the author allows a write the model opened by its own reading of the request (#2342, CONFIRMED_GROUPS): the
 * app's own question, naming exactly what would be kept. Null when it may go ahead (or the author's own words opened
 * it); otherwise what the model is told, and the rest of the response waits until it has heard it.
 */
export async function confirmWrite(
  attempt: RunAttempt,
  g: ToolGroup,
  question: string,
  yes: string,
  what: string,
  must = confirmsWrite(attempt, g)
): Promise<string | null> {
  const { run, signal } = attempt;

  if (!must) return null;
  const answer = await askUser(
    attempt,
    question,
    [yes, WRITE_NO],
    false,
    undefined,
    run.status === 'awaiting-input' ? 'running' : run.status,
    undefined,
    {}
  );
  if (answer === yes && !signal.aborted) return null;
  attempt.declinedWrite = true;
  const typed = answer !== WRITE_NO && answer !== STOPPED_ANSWER && answer.trim() ? ` They answered: "${answer.trim()}".` : '';
  return `the author did not confirm ${what}, so nothing was done.${typed} Act on their answer, and never do it without their "${yes}".`;
}
