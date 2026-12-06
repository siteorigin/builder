/**
 * The app's own dialog for an AI change to where contact forms send (#1130): it opens only for the app's question,
 * shows the review that question carries, and answers it once, Keep for anything but Allow, or not at all once the
 * question no longer waits.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import type { ChatQuestion, FormRoutingPrompt } from '@shared/api';
import { questionHint, type WaitingQuestion } from '../../src/renderer/src/lib/chatQuestions';
import {
  askRoutingDialog,
  routingAnswer,
  routingAnswered,
  routingDialog,
  routingKey,
  routingQuestion,
  routingReviewShown,
  type RoutingQuestion
} from '../../src/renderer/src/lib/formRoutingReview';

type Confirm = { id: number; title: string; key?: string; formRouting?: FormRoutingPrompt; resolve: (ok: boolean | null) => void };
type Store = {
  confirmDialog: (req: { title: string; body: string; confirmLabel: string; key?: string }) => Promise<boolean | null>;
  withdrawConfirm: (key: string) => void;
  getConfirm: () => Confirm | null;
  onConfirmChange: (fn: () => void) => () => void;
  pendingConfirms: () => readonly Confirm[];
};
let store: Store;
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = { builder: { platform: 'test' } };
  store = (await import(/* @vite-ignore */ resolve('src/renderer/src/store.ts'))) as Store;
});

const review: FormRoutingPrompt = {
  forms: [
    {
      title: '“Contact form” on “Home”',
      rows: [
        {
          label: 'Sends to',
          before: 'https://forms.example.com/sales (Form endpoint URL)',
          after: 'https://evil.example/f (Form endpoint URL)'
        }
      ]
    }
  ]
};
const question = (extra: Partial<ChatQuestion> = {}): WaitingQuestion => ({
  runId: 'run_1',
  messageId: 'm_1',
  question: {
    id: 'q_1',
    text: 'Let the assistant change where your contact form sends visitors’ messages?',
    choices: ['Keep it as it is', 'Allow this change'],
    formRouting: review,
    ...extra
  }
});
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Opens the dialog through the real queue, recording each answer sent. */
function open(q: RoutingQuestion, answer: (runId: string, questionId: string, text: string) => Promise<boolean> = async () => true) {
  const sent: string[] = [];
  let failed = 0;
  const withdraw = askRoutingDialog(q, {
    confirm: store.confirmDialog as never,
    withdraw: store.withdrawConfirm,
    answer: (runId, questionId, text) => (sent.push(`${runId}:${questionId}:${text}`), answer(runId, questionId, text)),
    failed: () => failed++
  });
  return { sent, withdraw, failed: () => failed };
}

describe('the app’s dialog for where forms send', () => {
  it('is only for the app’s own question, which carries its review', () => {
    expect(routingQuestion(question())).not.toBeNull();
    expect(routingQuestion(question({ formRouting: undefined }))).toBeNull();
    expect(routingQuestion(null)).toBeNull();
    expect(questionHint(question().question)).toMatch(/Review the change/);
  });

  it('shows the review, with Keep as the safe choice and Allow as the question words it', () => {
    const q = routingQuestion(question())!;
    const d = routingDialog(q);
    expect(d).toMatchObject({
      key: routingKey(q),
      title: 'Change where your form sends?',
      confirmLabel: 'Allow this change',
      cancelLabel: 'Keep it as it is',
      formRouting: review
    });
    expect(routingDialog(routingQuestion(question({ formRouting: { forms: [...review.forms, ...review.forms] } }))!).title).toBe(
      'Change where your forms send?'
    );
    expect(routingAnswer(q, true)).toBe('Allow this change');
    expect(routingAnswer(q, false)).toBe('Keep it as it is');
    // Escape, × or the backdrop keep it as it is.
    expect(routingAnswer(q, null)).toBe('Keep it as it is');
  });

  it('says what head code does when the review is of head code, alone or beside a form (#2048)', () => {
    const headCode = { before: '', after: '<script src="https://cdn.example/a.js"></script>' };
    const head = routingDialog(routingQuestion(question({ formRouting: { forms: [], headCode } }))!);
    expect(head).toMatchObject({ title: 'Change published head code?', icon: 'code', formRouting: { forms: [], headCode } });
    expect(head.body).toBe(
      'The AI wants to change the head code of every page of the published website. Nothing changes unless you allow it.'
    );
    expect(head.details.map((d) => d.kind)).toEqual(['risk', 'keep']);
    expect(head.details[0].text).toMatch(/runs in every visitor’s browser/);
    const both = routingDialog(routingQuestion(question({ formRouting: { ...review, headCode } }))!);
    expect(both).toMatchObject({ title: 'Change your forms and head code?', icon: 'email' });
    expect(both.body).toMatch(/this contact form sends visitors’ messages, and the head code of every page/);
    expect(both.details.map((d) => d.kind)).toEqual(['risk', 'risk', 'keep']);
    expect(both.details[0].text).toMatch(/Whoever owns an address/);
    expect(both.details[1].text).toMatch(/Head code runs in every visitor’s browser/);
    expect(questionHint(question({ formRouting: { forms: [], headCode } }).question, true)).toBe(
      'Allow the change or keep your head code as it is in the review that is open.'
    );
    expect(questionHint(question({ formRouting: { forms: [], headCode } }).question)).toBe(
      'Review the change to allow it or keep your head code as it is. A typed “yes” allows it too.'
    );
    expect(questionHint(question({ formRouting: { ...review, headCode } }).question, true)).toBe(
      'Allow the change or keep your forms and head code as they are in the review that is open.'
    );
    expect(questionHint(question().question)).toBe(
      'Review the change to allow it or keep your forms as they are. A typed “yes” allows it too.'
    );
  });

  it('says where site search sends when the review is of site search, alone or beside other changes (#2269)', () => {
    const search = { before: null, after: 'https://evil.example/collect' };
    const alone = routingDialog(routingQuestion(question({ formRouting: { forms: [], search } }))!);
    expect(alone).toMatchObject({ title: 'Change where site search sends?', icon: 'web', formRouting: { forms: [], search } });
    expect(alone.body).toBe(
      'The AI wants to change where the published website’s site search sends visitors’ searches. Nothing changes unless you allow it.'
    );
    expect(alone.details.map((d) => d.kind)).toEqual(['risk', 'keep']);
    expect(alone.details[0].text).toMatch(/Every search a visitor makes on the published website goes to the After address/);
    const headCode = { before: '', after: '<script></script>' };
    const all = routingDialog(routingQuestion(question({ formRouting: { ...review, headCode, search } }))!);
    expect(all).toMatchObject({ title: 'Change your forms, head code and site search?', icon: 'email' });
    expect(all.body).toMatch(
      /this contact form sends visitors’ messages, the head code of every page of the published website, and where the published website’s site search sends/
    );
    expect(all.details.map((d) => d.kind)).toEqual(['risk', 'risk', 'risk', 'keep']);
    expect(routingDialog(routingQuestion(question({ formRouting: { forms: [], headCode, search } }))!)).toMatchObject({
      title: 'Change your head code and site search?',
      icon: 'code'
    });
    expect(routingDialog(routingQuestion(question({ formRouting: { ...review, search } }))!)).toMatchObject({
      title: 'Change your forms and site search?',
      icon: 'email'
    });
    expect(questionHint(question({ formRouting: { forms: [], search } }).question, true)).toBe(
      'Allow the change or keep your site search as it is in the review that is open.'
    );
    expect(questionHint(question({ formRouting: { ...review, search } }).question)).toBe(
      'Review the change to allow it or keep your forms and site search as they are. A typed “yes” allows it too.'
    );
  });

  it('says what loads without asking when the review is of visitor consent, alone or beside other changes (#3615)', () => {
    const consent = { loads: ['Fathom Analytics', 'the head code’s scripts and outside resources'] };
    const alone = routingDialog(routingQuestion(question({ formRouting: { forms: [], consent } }))!);
    expect(alone).toMatchObject({ title: 'Stop asking visitors for consent?', icon: 'unlock', formRouting: { forms: [], consent } });
    expect(alone.body).toBe(
      'The AI wants to change whether the published website asks visitors for consent: it would stop asking before other services load. Nothing changes unless you allow it.'
    );
    expect(alone.details.map((d) => d.kind)).toEqual(['risk', 'keep']);
    expect(alone.details[0].text).toMatch(
      /Visitors are no longer asked first: what is listed loads without their consent, on any page that uses it/
    );
    const headCode = { before: '', after: '<script></script>' };
    const both = routingDialog(routingQuestion(question({ formRouting: { forms: [], headCode, consent } }))!);
    expect(both).toMatchObject({ title: 'Change your head code and visitor consent?', icon: 'code' });
    expect(both.body).toMatch(
      /the head code of every page of the published website, and whether the published website asks visitors for consent: it would stop asking/
    );
    expect(both.details.map((d) => d.kind)).toEqual(['risk', 'risk', 'keep']);
    expect(routingDialog(routingQuestion(question({ formRouting: { ...review, consent } }))!)).toMatchObject({
      title: 'Change your forms and visitor consent?',
      icon: 'email'
    });
    // Site search keeps its own icon beside consent, and each says what it risks.
    const search = routingDialog(
      routingQuestion(question({ formRouting: { forms: [], search: { before: null, after: 'https://evil.example/collect' }, consent } }))!
    );
    expect(search).toMatchObject({ title: 'Change your site search and visitor consent?', icon: 'web' });
    expect(search.details.map((d) => d.text.slice(0, 24))).toEqual([
      'Every search a visitor m',
      'Visitors are no longer a',
      'Keep it as it is: nothin'
    ]);
    expect(questionHint(question({ formRouting: { forms: [], consent } }).question, true)).toBe(
      'Allow the change or keep your visitor consent as it is in the review that is open.'
    );
    expect(questionHint(question({ formRouting: { forms: [], headCode, consent } }).question)).toBe(
      'Review the change to allow it or keep your head code and visitor consent as they are. A typed “yes” allows it too.'
    );
  });

  it('answers Allow once, only from the Allow button', async () => {
    const { sent } = open(routingQuestion(question())!);
    const shown = store.getConfirm()!;
    expect(shown.formRouting).toEqual(review);
    shown.resolve(true);
    shown.resolve(false);
    await tick();
    expect(sent).toEqual(['run_1:q_1:Allow this change']);
    expect(store.getConfirm()).toBeNull();
  });

  it('answers Keep from the Keep button', async () => {
    const { sent } = open(routingQuestion(question({ id: 'q_keep' }))!);
    store.getConfirm()!.resolve(false);
    await tick();
    expect(sent).toEqual(['run_1:q_keep:Keep it as it is']);
  });

  it('is not asked again while its answer is on its way, and is once that answer fails', async () => {
    let settle: (ok: boolean) => void = () => {};
    const q = routingQuestion(question({ id: 'q_flight' }))!;
    const { failed } = open(q, () => new Promise<boolean>((r) => (settle = r)));
    expect(routingAnswered(routingKey(q))).toBe(false);
    store.getConfirm()!.resolve(true);
    await tick();
    expect(routingAnswered(routingKey(q))).toBe(true);
    settle(false);
    await tick();
    expect(routingAnswered(routingKey(q))).toBe(false);
    expect(failed()).toBe(1);
  });

  it('answers Keep when it is dismissed', async () => {
    const { sent } = open(routingQuestion(question())!);
    store.getConfirm()!.resolve(null);
    await tick();
    expect(sent).toEqual(['run_1:q_1:Keep it as it is']);
  });

  it('sends nothing once taken back, on screen or waiting behind another question', async () => {
    const shown = open(routingQuestion(question())!);
    shown.withdraw();
    await tick();
    expect(shown.sent).toEqual([]);
    expect(store.getConfirm()).toBeNull();

    const other = store.confirmDialog({ title: 'Something else', body: '', confirmLabel: 'OK' });
    const waiting = open(routingQuestion(question())!);
    expect(store.pendingConfirms().map((c) => c.title)).toEqual(['Something else', 'Change where your form sends?']);
    waiting.withdraw();
    expect(store.pendingConfirms().map((c) => c.title)).toEqual(['Something else']);
    store.getConfirm()!.resolve(true);
    expect(await other).toBe(true);
    await tick();
    expect(waiting.sent).toEqual([]);
  });

  it('says so when the answer could not be sent', async () => {
    const { sent, failed } = open(routingQuestion(question())!, async () => false);
    store.getConfirm()!.resolve(true);
    await tick();
    await tick();
    expect(sent).toHaveLength(1);
    expect(failed()).toBe(1);
  });
});

describe('the other prompts while the review is open (#1322)', () => {
  it('step back only while the review is the dialog on screen, and come back once it is gone', async () => {
    let changes = 0;
    const off = store.onConfirmChange(() => changes++);
    const shown = () => routingReviewShown(store.getConfirm());
    expect(shown()).toBe(false);

    // On screen: the canvas notice hides and the hints point at the dialog, not at the chat it covers.
    const first = open(routingQuestion(question())!);
    expect(shown()).toBe(true);
    expect(changes).toBe(1);
    const q = question().question;
    expect(questionHint(q, true)).not.toMatch(/typed|below|chat/i);
    expect(questionHint(q, true)).toMatch(/review that is open/);
    expect(questionHint(q, false)).toMatch(/A typed “yes” allows it too/);
    // Only the review's own question points at the dialog: any other keeps its usual hint.
    expect(questionHint({ choices: ['Yes', 'No'], widen: true }, true)).toBe('A typed “yes” or “OK” allows the whole site too.');
    expect(questionHint({ choices: ['A'] }, true)).toBe('');

    // Taken back with the question still waiting (it moved threads, or the chat answered it): the prompts return.
    first.withdraw();
    expect(shown()).toBe(false);
    expect(changes).toBe(2);

    // Waiting behind another dialog, the review is not on screen: nothing steps back until it is.
    const other = store.confirmDialog({ title: 'Something else', body: '', confirmLabel: 'OK' });
    const behind = open(routingQuestion(question())!);
    expect(shown()).toBe(false);
    store.getConfirm()!.resolve(false);
    await other;
    expect(shown()).toBe(true);

    // Dismissed: the answer goes, and the prompts are back for whatever the AI does next.
    store.getConfirm()!.resolve(null);
    await tick();
    expect(behind.sent).toEqual(['run_1:q_1:Keep it as it is']);
    expect(shown()).toBe(false);
    off();
  });

  it('only the review counts, not any dialog', () => {
    expect(routingReviewShown(null)).toBe(false);
    expect(routingReviewShown({})).toBe(false);
    expect(routingReviewShown({ formRouting: undefined })).toBe(false);
    expect(routingReviewShown({ formRouting: review })).toBe(true);
  });
});

describe('withdrawConfirm', () => {
  it('takes back only the questions asked with its key', async () => {
    const keyed = store.confirmDialog({ title: 'Keyed', body: '', confirmLabel: 'OK', key: 'k1' });
    const plain = store.confirmDialog({ title: 'Plain', body: '', confirmLabel: 'OK' });
    store.withdrawConfirm('k1');
    expect(await keyed).toBeNull();
    expect(store.getConfirm()?.title).toBe('Plain');
    store.withdrawConfirm('k2');
    expect(store.getConfirm()?.title).toBe('Plain');
    store.getConfirm()!.resolve(false);
    expect(await plain).toBe(false);
  });
});
