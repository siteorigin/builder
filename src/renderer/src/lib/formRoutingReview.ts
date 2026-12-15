/**
 * The app's own dialog for an AI change to where contact forms send (#1130). When the running request waits on the
 * question the app asks before such a change (agent/orchestrator-questions.ts approveRouting, the only question that carries
 * `formRouting`), the editor shows it in its confirm dialog, wherever the chat panel is: each affected form, and where
 * it sends before and after. Allow answers with the question's allow choice, which has the main process grant exactly
 * that batch; Keep, Escape, × and the backdrop all answer with its keep choice, so the turn goes on without it.
 */
import type { FormRoutingPrompt } from '@shared/api';
import type { WaitingQuestion } from './chatQuestions';

/** What the dialog is asked with: the store's confirmDialog request (store.ts ConfirmRequest), as this question fills it. */
export interface RoutingDialogRequest {
  key: string;
  title: string;
  body: string;
  icon: 'email' | 'code' | 'web' | 'unlock';
  confirmLabel: string;
  cancelLabel: string;
  formRouting: FormRoutingPrompt;
  details: Array<{ kind: 'risk' | 'keep'; text: string }>;
}

export type RoutingQuestion = WaitingQuestion & { question: { formRouting: FormRoutingPrompt } };

/** The waiting question, when it is the app's question about where forms send. */
export function routingQuestion(q: WaitingQuestion | null): RoutingQuestion | null {
  const prompt = q?.question.formRouting;
  return q && prompt && Array.isArray(prompt.forms) && q.question.choices.length === 2 ? (q as RoutingQuestion) : null;
}

/** Names the dialog for one question of one run, so it is asked once and taken back once that question is gone. */
export const routingKey = (q: WaitingQuestion) => `form-routing:${q.runId}:${q.question.id}`;

/**
 * The dialog for the question: its review, its two answers as the question words them, and what each one does. A
 * review of the site's head code (#2048), of where Site search sends visitors' searches (#2269), or of the site no
 * longer asking visitors for consent (#3615), or of embedded widgets the batch adds (#5511), says what that change does,
 * alone or beside the other changes the batch makes too.
 */
export function routingDialog(q: RoutingQuestion): RoutingDialogRequest {
  const [keep, allow] = q.question.choices;
  const forms = q.question.formRouting.forms.length;
  const head = !!q.question.formRouting.headCode;
  const search = !!q.question.formRouting.search;
  const consent = !!q.question.formRouting.consent;
  const widgets = q.question.formRouting.widgets?.added.length ?? 0;
  const comments = q.question.formRouting.comments?.added.length ?? 0;
  const commentHosts = new Set(q.question.formRouting.comments?.added.flatMap((c) => c.hosts) ?? []).size;
  const many = forms > 1;
  const details: RoutingDialogRequest['details'] = [
    ...(forms
      ? [{ kind: 'risk' as const, text: 'Whoever owns an address below receives what visitors write. Allow only addresses you recognize.' }]
      : []),
    ...(head
      ? [
          {
            kind: 'risk' as const,
            text: 'Head code runs in every visitor’s browser on the published website, and never in the editor’s preview. Allow it only if you recognize every script and address in it.'
          }
        ]
      : []),
    ...(search
      ? [
          {
            kind: 'risk' as const,
            text: 'Every search a visitor makes on the published website goes to the After address, and whoever runs it sees what they search for. Allow it only if you recognize that address.'
          }
        ]
      : []),
    ...(consent
      ? [
          {
            kind: 'risk' as const,
            text: 'Visitors are no longer asked first: what is listed loads without their consent, on any page that uses it, and the services in it can see their visits. Allow it only if your site doesn’t need their consent for any of it.'
          }
        ]
      : []),
    ...(widgets
      ? [
          {
            kind: 'risk' as const,
            text: 'A widget’s scripts run in every visitor’s browser on the published website, and never in the editor’s preview. Allow it only if you recognize every address its scripts load from.'
          }
        ]
      : []),
    ...(comments
      ? [
          {
            kind: 'risk' as const,
            text: 'Comments can load code from these addresses in the browser of any visitor who opens an entry, and whoever runs them can see those visits. Allow it only if you recognize every address.'
          }
        ]
      : []),
    { kind: 'keep', text: `${keep}: nothing in this change is applied, and the AI carries on without it.` }
  ];
  const kinds = [
    forms ? 'forms' : '',
    head ? 'head code' : '',
    search ? 'site search' : '',
    consent ? 'visitor consent' : '',
    widgets ? 'embedded widgets' : '',
    comments ? 'comments' : ''
  ].filter(Boolean);
  const alone = forms
    ? many
      ? 'Change where your forms send?'
      : 'Change where your form sends?'
    : head
      ? 'Change published head code?'
      : search
        ? 'Change where site search sends?'
        : consent
          ? 'Stop asking visitors for consent?'
          : widgets > 1
            ? 'Allow these widgets on your published site?'
            : widgets
              ? 'Allow this widget on your published site?'
              : commentHosts > 1
                ? 'Load comments from your own addresses?'
                : 'Load comments from your own address?';
  const title = kinds.length > 1 ? `Change your ${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}?` : alone;
  const whats = [
    forms ? `where ${many ? 'these contact forms send' : 'this contact form sends'} visitors’ messages` : '',
    head ? 'the head code of every page of the published website' : '',
    search ? 'where the published website’s site search sends visitors’ searches' : '',
    consent ? 'whether the published website asks visitors for consent: it would stop asking before other services load' : '',
    widgets ? `the published website’s embedded widgets: ${widgets > 1 ? 'they add scripts' : 'it adds scripts'} from other sites` : '',
    comments ? `where the published website’s ${comments > 1 ? 'collections load' : 'collection loads'} comments from` : ''
  ].filter(Boolean);
  const what = whats.length > 1 ? `${whats.slice(0, -1).join(', ')}, and ${whats.at(-1)}` : whats[0];
  return {
    key: routingKey(q),
    title,
    body: `The AI wants to change ${what}. Nothing changes unless you allow it.`,
    icon: forms ? 'email' : head ? 'code' : search ? 'web' : consent ? 'unlock' : widgets ? 'code' : 'web',
    confirmLabel: allow,
    cancelLabel: keep,
    formRouting: q.question.formRouting,
    details
  };
}

/**
 * Whether the dialog on screen is this review (#1322): while it is, the editor's other prompts for the same question
 * (the canvas notice, the chat card's hint, the toolbar's title) stop pointing at the chat, which the dialog covers.
 * Only the question on screen counts, so a routing review waiting behind another dialog leaves them as they are.
 */
export const routingReviewShown = (onScreen: { formRouting?: unknown } | null): boolean => !!onScreen?.formRouting;

/** The answer a closed dialog gives: Allow only for the allow button, Keep for anything else. */
export const routingAnswer = (q: WaitingQuestion, ok: boolean | null): string =>
  ok === true ? q.question.choices[1] : q.question.choices[0];

/** Questions whose answer the dialog has given and that are not known to have failed: never asked again. */
const answered = new Set<string>();
/** Whether the dialog has answered the question (`routingKey`), its answer sent or on its way. */
export const routingAnswered = (key: string) => answered.has(key);

const reviewListeners = new Set<() => void>();
/** Show the waiting question's dialog again (the chat card's Review button), after an answer that could not be sent. */
export function requestRoutingReview() {
  for (const fn of reviewListeners) fn();
}
export function onRoutingReview(fn: () => void): () => void {
  reviewListeners.add(fn);
  return () => void reviewListeners.delete(fn);
}

/**
 * Ask the question in the dialog and send its answer. Returns a function that takes the dialog back unanswered, for
 * when the question no longer waits (answered in the composer, the request stopped, the project closed): the dialog
 * then sends nothing.
 */
export function askRoutingDialog(
  q: RoutingQuestion,
  deps: {
    confirm: (req: RoutingDialogRequest) => Promise<boolean | null>;
    withdraw: (key: string) => void;
    answer: (runId: string, questionId: string, answer: string) => Promise<boolean>;
    /** The answer could not be sent: the question may be asked again. */
    failed: () => void;
    /** The answer was sent. */
    sent?: (answer: string) => void;
  }
): () => void {
  let live = true;
  const key = routingKey(q);
  void deps.confirm(routingDialog(q)).then(async (ok) => {
    if (!live) return;
    live = false;
    // Answered: a Review asked for while the answer is on its way opens nothing.
    answered.add(key);
    const text = routingAnswer(q, ok);
    const sent = await deps.answer(q.runId, q.question.id, text).catch(() => false);
    if (sent) return deps.sent?.(text);
    answered.delete(key);
    deps.failed();
  });
  return () => {
    if (!live) return;
    live = false;
    deps.withdraw(key);
  };
}
