/**
 * The composer answers the question the AI is waiting on (issue #22): which question that is, what Enter does
 * with the composer's text, and how a turn's earlier questions and answers are shown.
 */
import { describe, expect, it } from 'vitest';
import { answeredImage, type ChatMessage, type Conversation } from '@shared/api';
import {
  chatBusy,
  clearRefusal,
  composerAction,
  imageLabels,
  isPaused,
  isStarting,
  offeredImages,
  questionHint,
  shownQuestions,
  waitingQuestion
} from '../../src/renderer/src/lib/chatQuestions';
import { slashArgument, slashCommand, slashMatches } from '../../src/renderer/src/lib/slashCommands';

const t = '2026-11-20T09:00:00.000Z';
const audience = { id: 'q_1', text: 'Who is the page for?', choices: ['New clients', 'Both equally'], answered: 'Both equally' };
const tone = { id: 'q_2', text: 'Which tone?', choices: ['Warm', 'Calm'] };
const turn = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm_a',
  role: 'assistant',
  text: '',
  time: t,
  runId: 'run_1',
  activities: [],
  questions: [audience, tone],
  ...extra
});
const conv = (...messages: ChatMessage[]): Conversation => ({
  id: 'c_1',
  title: 'Contact',
  createdAt: t,
  messages: [{ id: 'm_u', role: 'user', text: 'Interview me', time: t }, ...messages]
});

describe('the question the composer answers', () => {
  it('is the last unanswered question of the active run while it waits for input', () => {
    expect(waitingQuestion(conv(turn()), 'run_1', 'awaiting-input')).toEqual({ runId: 'run_1', messageId: 'm_a', question: tone });
    // An earlier turn's unanswered question (a stopped request) is never the one waiting.
    const earlier = turn({ id: 'm_old', runId: 'run_0', questions: [{ id: 'q_0', text: 'Old?', choices: [] }] });
    expect(waitingQuestion(conv(earlier, turn()), 'run_1', 'awaiting-input')?.question.id).toBe('q_2');
  });

  it('is none while the run works, for another run, once answered, after the result, or without an ID', () => {
    expect(waitingQuestion(conv(turn()), 'run_1', 'running')).toBeNull();
    expect(waitingQuestion(conv(turn()), 'run_1', 'stopping')).toBeNull();
    expect(waitingQuestion(conv(turn()), 'run_2', 'awaiting-input')).toBeNull();
    expect(waitingQuestion(conv(turn({ questions: [audience, { ...tone, answered: 'Calm' }] })), 'run_1', 'awaiting-input')).toBeNull();
    expect(
      waitingQuestion(
        conv(turn({ result: { status: 'cancelled', summary: 'Stopped.', changes: [], validation: [], canUndo: false } })),
        'run_1',
        'awaiting-input'
      )
    ).toBeNull();
    expect(waitingQuestion(null, 'run_1', 'awaiting-input')).toBeNull();
  });

  it('answers on Enter when the box has text, and sends nothing for an empty box', () => {
    expect(composerAction({ text: 'Calm and understated', waiting: true, running: true })).toBe('answer');
    expect(composerAction({ text: '   \n', waiting: true, running: true })).toBe('none');
    // Back to ordinary chat once the question is answered: queued while this conversation's run works (#1998), held
    // while another conversation's does, sent after it ends.
    expect(composerAction({ text: 'Now the footer', waiting: false, running: true, queue: true })).toBe('queue');
    // Enter sends it into this conversation's request instead (#4540); in another's, it is still kept here.
    expect(composerAction({ text: 'Now the footer', waiting: false, running: true, queue: true, steer: true })).toBe('steer');
    expect(composerAction({ text: 'Now the footer', waiting: false, running: true, steer: true })).toBe('hold');
    expect(composerAction({ text: 'Now the footer', waiting: true, running: true, queue: true, steer: true })).toBe('answer');
    expect(composerAction({ text: 'Now', waiting: false, running: true, queue: true, steer: true, sinceAnswerMs: 200 })).toBe('none');
    expect(composerAction({ text: 'Now the footer', waiting: false, running: true })).toBe('hold');
    expect(composerAction({ text: 'Now the footer', waiting: false, running: false })).toBe('send');
    expect(composerAction({ text: '', waiting: false, running: false })).toBe('none');
  });

  it('never queues the message that comes back with the Enter that sent an answer (#1998)', () => {
    // The run resumes at once after a typed answer: the same key press is not a follow-up.
    expect(composerAction({ text: 'Now the footer', waiting: false, running: true, queue: true, sinceAnswerMs: 200 })).toBe('none');
    expect(composerAction({ text: 'Now the footer', waiting: false, running: true, queue: true, sinceAnswerMs: 5000 })).toBe('queue');
    expect(composerAction({ text: 'Now the footer', waiting: false, running: false, sinceAnswerMs: 200 })).toBe('none');
  });

  it('takes `/clear` on its own as the command, never as a message or an answer (#1356)', () => {
    expect(slashCommand('/clear')).toBe('clear');
    expect(slashCommand('  /clear \n')).toBe('clear');
    expect(slashCommand('/CLEAR')).toBeNull();
    // Anything else that starts with `/` is an ordinary message.
    expect(slashCommand('/clear the footer')).toBeNull();
    expect(slashCommand('/clearer')).toBeNull();
    expect(slashCommand('clear')).toBeNull();
    expect(slashCommand('/help')).toBeNull();
    expect(composerAction({ text: '/clear', waiting: false, running: false })).toBe('command');
    expect(composerAction({ text: ' /clear ', waiting: false, running: false })).toBe('command');
    // Not held for after the request, nor sent as the answer to its question.
    expect(composerAction({ text: '/clear', waiting: false, running: true })).toBe('command');
    expect(composerAction({ text: '/clear', waiting: true, running: true })).toBe('command');
    expect(composerAction({ text: '/clear now', waiting: false, running: false })).toBe('send');
  });

  it('takes `/find` and `/export` the same way, and offers a command only for the start of its name (#4542)', () => {
    for (const name of ['find', 'export', 'compare'] as const) {
      expect(slashCommand(` /${name}\n`)).toBe(name);
      expect(slashCommand(`/${name} these notes`)).toBeNull();
      expect(composerAction({ text: `/${name}`, waiting: false, running: false })).toBe('command');
      expect(composerAction({ text: `/${name}`, waiting: false, running: true, queue: true })).toBe('command');
      expect(composerAction({ text: `/${name}`, waiting: false, running: true, queue: false })).toBe('command');
      expect(composerAction({ text: `/${name}`, waiting: true, running: true })).toBe('command');
      expect(composerAction({ text: `/${name} these notes`, waiting: false, running: false })).toBe('send');
    }
    expect(slashMatches('/').map((c) => c.name)).toEqual(['clear', 'find', 'export', 'compare', 'fork']);
    expect(slashMatches('/ex').map((c) => c.name)).toEqual(['export']);
    expect(slashMatches('/c').map((c) => c.name)).toEqual(['clear', 'compare']);
    expect(slashMatches('/f').map((c) => c.name)).toEqual(['find', 'fork']);
    for (const draft of ['', ' /', '/help', '/export ', '/find\n', 'a /', '/E', '/fork Coastal']) expect(slashMatches(draft)).toEqual([]);
  });

  it('takes `/fork` with an optional name, the one command that reads on past its word (#5173)', () => {
    expect(slashCommand('/fork')).toBe('fork');
    expect(slashArgument('/fork')).toBe('');
    expect(slashCommand('  /fork  Coastal   palette \n')).toBe('fork');
    expect(slashArgument('  /fork  Coastal   palette \n')).toBe('Coastal palette');
    expect(slashArgument('/fork\nBold\nversion')).toBe('Bold version');
    // Only past a space: a longer word is a message, and so is anything the other commands are followed by.
    expect(slashCommand('/forked the header')).toBeNull();
    expect(slashCommand('/FORK')).toBeNull();
    expect(slashArgument('/export these notes')).toBe('');
    expect(composerAction({ text: '/fork Coastal', waiting: false, running: false })).toBe('command');
    expect(composerAction({ text: '/fork', waiting: false, running: true, queue: true })).toBe('command');
    expect(composerAction({ text: '/fork Coastal', waiting: true, running: true })).toBe('command');
    expect(composerAction({ text: '/forks', waiting: false, running: false })).toBe('send');
  });

  it('clears only when the New conversation button would, and with no request running (#1356)', () => {
    const ready = { loaded: true, configured: true, clearingHistory: false, sending: false, running: false, messages: 2 };
    expect(clearRefusal(ready)).toBeNull();
    expect(clearRefusal({ ...ready, running: true })).toMatch(/once the AI finishes/);
    expect(clearRefusal({ ...ready, running: true, waiting: true })).toMatch(/waiting for your answer/);
    expect(clearRefusal({ ...ready, sending: true })).toMatch(/still being sent/);
    expect(clearRefusal({ ...ready, sending: true, running: true })).toMatch(/once the AI finishes/);
    expect(clearRefusal({ ...ready, clearingHistory: true })).toMatch(/history is being cleared/);
    expect(clearRefusal({ ...ready, messages: 0 })).toMatch(/already empty/);
    expect(clearRefusal({ ...ready, configured: false })).toMatch(/App settings/);
    expect(clearRefusal({ ...ready, loaded: false })).toMatch(/still loading/);
  });

  it('never sends the message that comes back with an Enter pressed right after a typed answer', () => {
    expect(composerAction({ text: 'Now the footer', waiting: false, running: false, sinceAnswerMs: 200 })).toBe('none');
    expect(composerAction({ text: 'Now the footer', waiting: false, running: false, sinceAnswerMs: 900 })).toBe('none');
    expect(composerAction({ text: 'Now the footer', waiting: false, running: false, sinceAnswerMs: 1500 })).toBe('send');
    // A second answer is never held back.
    expect(composerAction({ text: 'Calm', waiting: true, running: true, sinceAnswerMs: 200 })).toBe('answer');
  });
});

describe('a turn shows every question it asked', () => {
  it('lists answered questions in order and leaves the waiting one to the composer', () => {
    const m = turn();
    const waiting = waitingQuestion(conv(m), 'run_1', 'awaiting-input');
    expect(shownQuestions(m, waiting).map((q) => [q.text, q.answered])).toEqual([[audience.text, 'Both equally']]);
    // Once the run is no longer waiting on it (stopped), the question shows as not answered.
    expect(shownQuestions(m, null).map((q) => [q.text, q.answered])).toEqual([
      [audience.text, 'Both equally'],
      [tone.text, undefined]
    ]);
  });

  it('leaves out a malformed stored question', () => {
    const m = turn({ questions: [null as never, { text: 'Kept?', choices: [], answered: 'Yes' }] });
    expect(shownQuestions(m, null).map((q) => q.text)).toEqual(['Kept?']);
  });

  it('reads no question from a singular `question` field: a turn keeps its questions in `questions` (#4312)', () => {
    const m = turn({ questions: undefined, question: { text: 'Which tone?', choices: ['Calm'], answered: 'Calm' } } as never);
    expect(shownQuestions(m, null)).toEqual([]);
  });
});

describe('a turn paused for the author', () => {
  it('is the one holding the question, or the live turn of a run that waits', () => {
    const asking = waitingQuestion(conv(turn()), 'run_1', 'awaiting-input');
    expect(isPaused(asking, 'm_a', true, true)).toBe(true);
    // The question message may arrive before the status, or the status before the question.
    expect(isPaused(asking, 'm_a', false, false)).toBe(true);
    expect(isPaused(null, 'm_a', true, true)).toBe(true);
    expect(isPaused(null, 'm_a', true, false)).toBe(false);
    // An earlier turn of a waiting run is finished, not paused.
    expect(isPaused(asking, 'm_old', false, true)).toBe(false);
  });
});

describe('busy for assistive technology (#490)', () => {
  it('is busy while the AI works, and ready for input while a question waits on the author', () => {
    const asking = waitingQuestion(conv(turn()), 'run_1', 'awaiting-input');
    // The live turn holding the question, and the log around it, are not busy: the author is the one to act.
    expect(chatBusy(true, isPaused(asking, 'm_a', true, true))).toBeUndefined();
    expect(chatBusy(true, true)).toBeUndefined();
    // Working, before a question and once the run resumes, is busy; an idle chat or a finished turn never is.
    expect(chatBusy(true, isPaused(null, 'm_a', true, false))).toBe(true);
    expect(chatBusy(true, false)).toBe(true);
    expect(chatBusy(false, false)).toBeUndefined();
    expect(chatBusy(false, true)).toBeUndefined();
  });

  it('stays ready until the run resumes, even once the answer is recorded', () => {
    // The answered turn arrives before the status leaves awaiting-input: no question waits, but the run has not resumed.
    const answered = turn({ questions: [audience, { ...tone, answered: 'Calm' }] });
    const asking = waitingQuestion(conv(answered), 'run_1', 'awaiting-input');
    expect(asking).toBeNull();
    expect(chatBusy(true, isPaused(asking, answered.id, true, true))).toBeUndefined();
    expect(chatBusy(true, isPaused(null, answered.id, true, false))).toBe(true);
  });
});

describe('the "Getting started" spinner', () => {
  it('shows for a live turn with nothing yet, and never while that turn waits for the author', () => {
    const empty = turn({ activities: [] });
    expect(isStarting(empty, true, false)).toBe(true);
    // A question with no activity rows is a turn waiting on the author: nothing may keep spinning.
    expect(isStarting(empty, true, true)).toBe(false);
    expect(isStarting(empty, false, false)).toBe(false);
    expect(isStarting(turn({ text: 'Looking' }), true, false)).toBe(false);
    expect(isStarting(turn({ activities: [{ id: 'a', label: 'Reading', status: 'done' }] }), true, false)).toBe(false);
  });
});

describe('questions that offer library images (#12)', () => {
  it('names each picture, and adds the asset ID only where another shown with it, or in the library, has the same name', () => {
    expect(
      imageLabels([
        { assetId: 'a_yca1j3rh', name: 'hero' },
        { assetId: 'a_hodln13r', name: 'Hero ' },
        { assetId: 'a_kitchen', name: 'Kitchen' }
      ])
    ).toEqual([
      { assetId: 'a_yca1j3rh', name: 'hero', label: 'hero (a_yca1j3rh)', sharedName: true },
      { assetId: 'a_hodln13r', name: 'Hero ', label: 'Hero (a_hodln13r)', sharedName: true },
      { assetId: 'a_kitchen', name: 'Kitchen', label: 'Kitchen', sharedName: false }
    ]);
    // One "hero" attached while another is in the library: still told apart. The same image listed twice is not a clash.
    const library = [
      { assetId: 'a_yca1j3rh', name: 'hero' },
      { assetId: 'a_hodln13r', name: 'hero' },
      { assetId: 'a_nook', name: 'Reading nook' }
    ];
    expect(imageLabels([{ assetId: 'a_hodln13r', name: 'hero' }], library)).toEqual([
      { assetId: 'a_hodln13r', name: 'hero', label: 'hero (a_hodln13r)', sharedName: true }
    ]);
    expect(imageLabels([{ assetId: 'a_nook', name: 'Reading nook' }], library)).toEqual([
      { assetId: 'a_nook', name: 'Reading nook', label: 'Reading nook', sharedName: false }
    ]);
    // A hand-edited library name that is not text clashes with nothing and breaks nothing.
    expect(
      imageLabels(
        [{ assetId: 'a_1', name: 'hero' }],
        [
          { assetId: 'a_odd', name: 42 as never },
          { assetId: 'a_odd2', name: 42 as never }
        ]
      )
    ).toEqual([{ assetId: 'a_1', name: 'hero', label: 'hero', sharedName: false }]);
  });

  it('reads the offered pictures of a saved question in order, leaving out anything malformed', () => {
    expect(
      offeredImages({
        images: [
          { assetId: 'a_1', name: 'hero' },
          null,
          { assetId: 7, name: 'x' },
          { assetId: 'a_x' },
          { assetId: 'a_2', name: 'hero' }
        ] as never
      })
    ).toEqual([
      { assetId: 'a_1', name: 'hero' },
      { assetId: 'a_2', name: 'hero' }
    ]);
    expect(offeredImages({})).toEqual([]);
    expect(offeredImages({ images: 'a_1' as never })).toEqual([]);
  });

  it('adds a footnote only where the answers and the answer box do not say it: a typed yes widening the request', () => {
    const img = [{ assetId: 'a_1', name: 'hero' }];
    // The answers and the answer box say how to answer, so no line explains the card.
    expect(questionHint({ choices: [], images: img })).toBe('');
    expect(questionHint({ choices: ['Keep it'], images: img })).toBe('');
    expect(questionHint({ choices: ['A'] })).toBe('');
    expect(questionHint({ choices: [] })).toBe('');
    // Typing can grant a wider change, which no answer on the card shows.
    expect(questionHint({ choices: ['Yes', 'No'], widen: true })).toBe('A typed “yes” or “OK” allows the whole site too.');
  });

  it('finds the image that answered: one offered, or the author’s own (#1968), never a malformed one', () => {
    const offered = [
      { assetId: 'a_1', name: 'hero' },
      { assetId: 'a_2', name: 'hero' }
    ];
    expect(answeredImage({ answeredAssetId: 'a_2' }, offered)).toEqual({ assetId: 'a_2', name: 'hero' });
    expect(answeredImage({ answeredAssetId: 'a_9', answeredImage: { assetId: 'a_9', name: 'mateo' } }, offered)).toEqual({
      assetId: 'a_9',
      name: 'mateo'
    });
    expect(answeredImage({}, offered)).toBeNull();
    // An offered image is the answer as offered, whatever a stored own image under its ID says.
    expect(answeredImage({ answeredAssetId: 'a_2', answeredImage: { assetId: 'a_2', name: 'other' } }, offered)).toEqual({
      assetId: 'a_2',
      name: 'hero'
    });
    expect(answeredImage({ answeredAssetId: 'a_9', answeredImage: { assetId: 'a_9', name: 7 } as never }, offered)).toBeNull();
    // A transcript read back from disk: an own image that names another ID, or no name, is not the answer.
    expect(answeredImage({ answeredAssetId: 'a_9', answeredImage: { assetId: 'a_8', name: 'mateo' } }, offered)).toBeNull();
    expect(answeredImage({ answeredAssetId: 'a_9', answeredImage: { assetId: 'a_9' } as never }, offered)).toBeNull();
  });

  it('shows an answered picture question in the turn like any other', () => {
    const asked = {
      id: 'q1',
      text: 'Which photo?',
      choices: ['Keep it'],
      images: [
        { assetId: 'a_1', name: 'hero' },
        { assetId: 'a_2', name: 'hero' }
      ],
      answered: 'hero',
      answeredAssetId: 'a_2'
    };
    const m: ChatMessage = { id: 'm1', role: 'assistant', text: '', time: '', questions: [asked] };
    expect(shownQuestions(m, null)).toEqual([{ ...asked, key: 'q1', index: 0 }]);
  });
});
