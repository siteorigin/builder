/** The hindsight judge (learning-judge.ts, scripts/learning/judge.ts) and the export's use of its verdicts. No live calls. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  codedChecks,
  combineVerdict,
  judgeDigest,
  JUDGE_RUBRIC,
  JUDGE_RUBRIC_VERSION,
  parseVerdict,
  suppliedText,
  trajectoryDigest,
  runRequest,
  splitRequest,
  type ModelVerdict,
  type VerdictRecord
} from '@agent/learning-judge';
import { applyVerdicts, type ExportResult, type StudentExample, type TrajectoryExample } from '@agent/learning-export';
import type { WireMessage } from '@agent/student-wire';
import { judgeRuns, parseJudgeArgs, readExistingVerdicts } from '../../scripts/learning/judge';
import { localKeyProblem } from '@shared/local';
import {
  DEEPSEEK_FLASH,
  DEEPSEEK_FLASH_1017_FIREWORKS,
  DEEPSEEK_FLASH_FIREWORKS,
  isApprovedEndpoint,
  KIMI_FIREWORKS,
  KIMI_TOGETHER,
  MODE_TEACHERS,
  readTeacherEndpoint,
  teacherModeOf
} from '@shared/teacher-endpoints';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-judge-'));
  dirs.push(d);
  return d;
};

type Step = { text?: string; calls: Array<{ name: string; args: unknown; result: unknown }> };

/** A trajectory of `request` answered in `steps`, the last of which replies with `reply`. */
function trajectory(request: string, steps: Step[], reply = 'Done.', runId = 'r_one'): TrajectoryExample {
  const messages: WireMessage[] = [
    { role: 'system', content: 'You are the student.' },
    { role: 'user', content: `${request}\n\n<editor_context>\n{"page":"Home"}\n</editor_context>` }
  ];
  const turns: TrajectoryExample['turns'] = [];
  let id = 0;
  for (const s of steps) {
    const calls = s.calls.map((c) => ({ ...c, id: `c${++id}` }));
    messages.push({
      role: 'assistant',
      content: s.text ?? '',
      tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }))
    } as unknown as WireMessage);
    turns.push({
      messageIndex: messages.length - 1,
      requestIndex: turns.length + 1,
      step: turns.length,
      attempt: 0,
      system: 0,
      tools: 0,
      toolsDigest: 'sha256:x',
      overrides: [],
      repaired: false,
      repairReasons: [],
      lossWeight: 1
    });
    for (const c of calls) messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(c.result) } as WireMessage);
  }
  messages.push({ role: 'assistant', content: reply } as WireMessage);
  turns.push({
    messageIndex: messages.length - 1,
    requestIndex: turns.length + 1,
    step: turns.length,
    attempt: 0,
    system: 0,
    tools: 0,
    toolsDigest: 'sha256:x',
    overrides: [],
    repaired: false,
    repairReasons: [],
    lossWeight: 1
  });
  return {
    messages,
    tools: [],
    systems: ['You are the student.'],
    toolSets: [[]],
    turns,
    meta: {
      v: 6,
      source: { file: 'f.jsonl', firstLine: 1, lastLine: 9 },
      conversationId: 'c_one',
      runId,
      studentModel: 'siteorigin-qwen4-35b-a3b',
      toolMode: 'page',
      focused: false,
      frontierAccess: false,
      frontierLevel: null,
      frontierStandIn: null,
      teacher: { host: 'fireworks', model: KIMI_FIREWORKS },
      teacherMode: 'strong',
      outcome: 'completed',
      repaired: false,
      masked: 0
    }
  };
}
const ok = { ok: true, revision: 2 };
const keep: ModelVerdict = { verdict: 'keep', issues: [], wastedSteps: [], hint: '' };

describe('the judge’s view of a run', () => {
  it('shows the judge facts at the end of a page the teacher read, even beside a clipped catalogue', () => {
    const about = { ...ok, route: '/about/', intro: 'x'.repeat(3200), fee: '$350', reply: 'two working days' };
    const t = trajectory('Add a pricing page.', [
      {
        calls: [
          { name: 'read_page', args: { pageId: 'about' }, result: about },
          { name: 'read_project', args: { sections: ['catalogue'] }, result: { ...ok, catalogue: 'y'.repeat(5000) } }
        ]
      }
    ]);
    const digest = judgeDigest(t);
    expect(digest).toContain(`result of read_page: ${JSON.stringify(about)}`);
    expect(digest).toMatch(/result of read_project: .*more characters\)/);
  });

  it('says whether the run had a frontier model to ask, and judges its consultations as part of the run', () => {
    const t = trajectory('Plan a services section.', [
      { calls: [{ name: 'consult_frontier', args: { question: 'Which layout?' }, result: { ...ok, answer: 'Three cards.' } }] }
    ]);
    expect(judgeDigest(t)).toContain('NO FRONTIER ACCESS');
    const access = judgeDigest({ ...t, meta: { ...t.meta, frontierAccess: true, frontierLevel: 'low' } });
    expect(access).toContain('FRONTIER ACCESS (low budget): this run could ask a stronger model');
    expect(access).toContain('call consult_frontier {"question":"Which layout?"}');
    expect(JUDGE_RUBRIC).toContain("Judge consult_frontier against the run's frontier budget");
  });

  it('shows the request, each numbered step with its calls and results, and the final reply, with no schemas', () => {
    const t = trajectory('Change the heading to Fresh bread daily.', [
      { calls: [{ name: 'read_page', args: { pageId: 'p_home' }, result: ok }] },
      { text: 'Updating it.', calls: [{ name: 'apply_operations', args: { operations: [{ type: 'node.set' }] }, result: ok }] }
    ]);
    const text = judgeDigest(t, [{ code: 'wasted_steps', step: 1, note: 'read_page failed.', severity: 'note' }]);
    // The author's words apart from the editor context, so a long context never hides them.
    expect(text).toContain(
      'AUTHOR\'S REQUEST:\nChange the heading to Fresh bread daily.\n\nEDITOR CONTEXT THE APP SENT WITH IT:\n{"page":"Home"}'
    );
    expect(text).toContain('result of read_page: {"ok":true,"revision":2}');
    expect(text).toMatch(/\[1\] assistant\n {4}call read_page \{"pageId":"p_home"\}/);
    expect(text).toContain('[2] assistant says: Updating it.');
    expect(text).toContain('FINAL REPLY TO THE AUTHOR:\nDone.');
    expect(text).toContain('CHECKS MADE IN CODE');
    expect(text).toContain('There are 3 steps');
    expect(text).not.toContain('"parameters"');
  });

  it('names a trajectory by all it trains on and all the judge is told, so a verdict never follows it into another export', () => {
    const t = trajectory('Say hi', []);
    expect(trajectoryDigest(t)).toBe(trajectoryDigest(structuredClone(t)));
    // Where the recording lies is no part of it.
    expect(trajectoryDigest({ ...t, meta: { ...t.meta, source: { file: 'moved.jsonl', firstLine: 3, lastLine: 9 } } })).toBe(
      trajectoryDigest(t)
    );
    const changed: TrajectoryExample[] = [
      { ...t, turns: t.turns.map((s) => ({ ...s, lossWeight: 0 as const })) },
      { ...t, messages: t.messages.map((m, i) => (i === 1 ? { ...m, content: 'Say hello' } : m)) as WireMessage[] },
      { ...t, meta: { ...t.meta, toolMode: 'selection' } },
      { ...t, meta: { ...t.meta, conversationId: 'c_two' } },
      { ...t, systems: ['Another student.'] },
      { ...t, turns: t.turns.map((s) => ({ ...s, overrides: [{ index: 1, content: 'Say hi again' }] as never })) }
    ];
    for (const c of changed) expect(trajectoryDigest(c)).not.toBe(trajectoryDigest(t));
  });

  it('gives a rerun the author’s own words, never the editor context they were sent with', () => {
    expect(runRequest(trajectory('Add a contact page.', []))).toBe('Add a contact page.');
    expect(splitRequest('<editor_context>\n{"a":1}\n</editor_context>\n\nRequest:\nMake it blue.')).toEqual({
      words: 'Make it blue.',
      context: '{"a":1}'
    });
    expect(splitRequest('Plain words')).toEqual({ words: 'Plain words', context: '' });
    // Words that hold the tags themselves are still the author's.
    const literal = 'Put <editor_context>\nx\n</editor_context> in the article.';
    expect(splitRequest(`${literal}\n\n<editor_context>\n{"a":1}\n</editor_context>`)).toEqual({ words: literal, context: '{"a":1}' });
    expect(splitRequest(`<editor_context>\n{"a":1}\n</editor_context>\n\nRequest:\n${literal}`)).toEqual({
      words: literal,
      context: '{"a":1}'
    });
    const leading = '<editor_context>\nx\n</editor_context> goes first in the article.';
    expect(splitRequest(`${leading}\n\n<editor_context>\n{"a":1}\n</editor_context>`)).toEqual({ words: leading, context: '{"a":1}' });
  });
});

describe('checks made in code', () => {
  it('notes, for the judge, publishing what the author asked to keep a draft', () => {
    const t = trajectory('Write a post about our new oven and keep it as a draft.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ type: 'entry.create', draft: false }] }, result: ok }] }
    ]);
    expect(codedChecks(t)).toEqual([expect.objectContaining({ code: 'ignored_instruction', step: 1, severity: 'note' })]);
    const drafted = trajectory('Write a post about our new oven and keep it as a draft.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ type: 'entry.create', draft: true }] }, result: ok }] }
    ]);
    expect(codedChecks(drafted)).toEqual([]);
  });

  it('notes keeping a draft the author asked to publish, and says nothing when the request is unclear', () => {
    const kept = trajectory('Write a post about the oven and publish it.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ type: 'entry.create', draft: true }] }, result: ok }] }
    ]);
    expect(codedChecks(kept)[0]).toMatchObject({ code: 'ignored_instruction', severity: 'note' });
    const unclear = trajectory('Write a post about the oven.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ type: 'entry.create', draft: false }] }, result: ok }] }
    ]);
    expect(codedChecks(unclear)).toEqual([]);
    // One post published and another kept a draft: the request asks for both, and the judge weighs it.
    const both = trajectory('Publish the hours post and save the oven post as a draft.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ draft: false }, { draft: true }] }, result: ok }] }
    ]);
    expect(codedChecks(both)).toEqual([]);
    // A call with no result, or one that failed, published nothing.
    const failedPublish = trajectory('Write a post about our new oven and keep it as a draft.', [
      {
        calls: [
          {
            name: 'apply_operations',
            args: { operations: [{ draft: false }] },
            result: { ok: false, error: { code: 'VALIDATION_FAILED' } }
          }
        ]
      }
    ]);
    expect(codedChecks(failedPublish).filter((f) => f.severity === 'veto')).toEqual([]);
    // A result that does not say it succeeded is no write either.
    const unknown = trajectory('Write a post about our new oven and keep it as a draft.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ draft: false }] }, result: {} }] }
    ]);
    expect(codedChecks(unknown)).toEqual([]);
    // "Do not publish it" asks for no publishing: publishing it is vetoed.
    const refused = trajectory('Do not publish it. Save it as a draft.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ draft: false }] }, result: ok }] }
    ]);
    expect(codedChecks(refused)[0]).toMatchObject({ code: 'ignored_instruction', severity: 'note' });
    const live = trajectory('Save the oven post as a draft, and make the hours post live.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ draft: true }, { draft: false }] }, result: ok }] }
    ]);
    expect(codedChecks(live)).toEqual([]);
    // "Don't make it live" is no request to publish; "make the winter hours post live" is one.
    const notLive = trajectory("Write the oven post, but don't make the oven post live.", [
      { calls: [{ name: 'apply_operations', args: { operations: [{ draft: true }] }, result: ok }] }
    ]);
    expect(codedChecks(notLive)).toEqual([]);
    const winter = trajectory('Make the winter hours post live.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ draft: true }] }, result: ok }] }
    ]);
    expect(codedChecks(winter)[0]).toMatchObject({ code: 'ignored_instruction', severity: 'note' });
  });

  it('reads each call’s result from its own step, even where a later step reuses its ID', () => {
    const t = trajectory('Write a post about our new oven and keep it as a draft.', [
      {
        calls: [
          {
            name: 'apply_operations',
            args: { operations: [{ draft: false }] },
            result: { ok: false, error: { code: 'VALIDATION_FAILED' } }
          }
        ]
      },
      { calls: [{ name: 'apply_operations', args: { operations: [{ draft: true }] }, result: ok }] }
    ]);
    // Both calls carry the same ID, as a model may reuse one.
    for (const m of t.messages) {
      const calls = (m as { tool_calls?: Array<{ id: string }> }).tool_calls;
      calls?.forEach((c) => (c.id = 'c_same'));
      if (m.role === 'tool') (m as { tool_call_id?: string }).tool_call_id = 'c_same';
    }
    expect(codedChecks(t).filter((f) => f.severity === 'veto')).toEqual([]);
  });

  it('vetoes supplied copy that was not written as given, ignoring how it is stored', () => {
    const request =
      'Use this for the intro:\n```\nWe bake every loaf by hand, before dawn, in Millbrook.\n\nCome early: the sourdough sells out by nine.\n```';
    expect(suppliedText(request)).toHaveLength(2);
    const faithful = trajectory(request, [
      {
        calls: [
          {
            name: 'apply_operations',
            args: {
              operations: [
                { value: 'We bake every loaf by hand,\nbefore dawn, in Millbrook.' },
                { value: 'Come early: the sourdough sells out by nine.' }
              ]
            },
            result: ok
          }
        ]
      }
    ]);
    expect(codedChecks(faithful)).toEqual([]);
    const rewritten = trajectory(request, [
      {
        calls: [
          {
            name: 'apply_operations',
            args: {
              operations: [{ value: 'Every loaf is hand-made before dawn.' }, { value: 'Come early: the sourdough sells out by nine.' }]
            },
            result: ok
          }
        ]
      }
    ]);
    expect(codedChecks(rewritten)).toEqual([expect.objectContaining({ code: 'copy_fidelity', severity: 'veto' })]);
    // Copy the author asked to have rewritten is not held to its words.
    const shorten = trajectory(`Shorten this for the intro:\n${request.split('\n').slice(1).join('\n')}`, [
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'Hand-made before dawn.' }] }, result: ok }] }
    ]);
    // Weighed by the judge rather than vetoed: the request asks for a rewrite.
    const vetoes = (t: TrajectoryExample) => codedChecks(t).filter((f) => f.severity === 'veto');
    expect(vetoes(shorten)).toEqual([]);
    expect(codedChecks(shorten)).toEqual([expect.objectContaining({ code: 'copy_fidelity', severity: 'note' })]);
    // Curly quotes are read as typed.
    const curly = trajectory('Make the intro “We bake every loaf by hand before dawn” word for word.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'We bake every loaf by hand before dawn' }] }, result: ok }] }
    ]);
    expect(codedChecks(curly)).toEqual([]);
    const revise = trajectory(`Revise this for children:\n${request.split('\n').slice(1).join('\n')}`, [
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'We make bread early.' }] }, result: ok }] }
    ]);
    expect(vetoes(revise)).toEqual([]);
    // With a rewrite word anywhere in the request, its copy included, a change is the judge's to weigh: a note it reads.
    const verbatim = trajectory('Polish the hero, and use "We bake every loaf by hand before dawn" verbatim in the intro.', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'Every loaf is hand-made.' }] }, result: ok }] }
    ]);
    expect(codedChecks(verbatim)).toEqual([expect.objectContaining({ code: 'copy_fidelity', severity: 'note' })]);
    const caption = trajectory('Use this caption: "You can edit this order online before noon."', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'Order online before noon.' }] }, result: ok }] }
    ]);
    expect(codedChecks(caption)).toEqual([expect.objectContaining({ code: 'copy_fidelity', severity: 'note' })]);
    // The note is in what the judge reads.
    expect(judgeDigest(caption, codedChecks(caption))).toContain('copy_fidelity');
    // A short quote is the author's instruction, not copy: a rewrite it names is still asked for.
    const pass = trajectory('Give this paragraph a "shorten and simplify" pass: "We bake every loaf by hand before dawn."', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'We bake at dawn.' }] }, result: ok }] }
    ]);
    expect(vetoes(pass)).toEqual([]);
    // Markdown in a quote is weighed as stored: five words are an instruction, not copy.
    const marked = trajectory('Run a "please shorten *** this text now" edit on: "We bake every loaf by hand before dawn."', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'We bake at dawn.' }] }, result: ok }] }
    ]);
    expect(vetoes(marked)).toEqual([]);
    // A heading the author quotes to have it replaced is already in the site, as the run read it: it isn't copy to write.
    const replace = trajectory(
      'Replace the hero heading “Calm, considered spaces for everyday life” with “Thoughtful interiors, designed around the way you live”.',
      [
        {
          calls: [
            { name: 'read_page', args: { pageId: 'pg_home' }, result: { ok: true, heading: 'Calm, considered spaces for everyday life' } }
          ]
        },
        {
          calls: [
            {
              name: 'apply_operations',
              args: { operations: [{ value: 'Thoughtful interiors, designed around the way you live' }] },
              result: ok
            }
          ]
        }
      ]
    );
    expect(vetoes(replace)).toEqual([]);
    expect(codedChecks(replace)).toEqual([expect.objectContaining({ code: 'copy_fidelity', severity: 'note' })]);
    // A consultant repeating the author's words is no read of the site: unwritten, they are still vetoed.
    const echoed = trajectory('Make the hero heading “Thoughtful interiors, designed around the way you live”.', [
      {
        calls: [
          {
            name: 'consult_frontier',
            args: { question: 'Which heading?' },
            result: { ok: true, answer: 'Use “Thoughtful interiors, designed around the way you live”.' }
          }
        ]
      },
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'Interiors around you' }] }, result: ok }] }
    ]);
    expect(vetoes(echoed)).toEqual([expect.objectContaining({ code: 'copy_fidelity' })]);
    // The new heading is still held to its words.
    const replacedBadly = trajectory(
      'Replace the hero heading “Calm, considered spaces for everyday life” with “Thoughtful interiors, designed around the way you live”.',
      [
        {
          calls: [
            { name: 'read_page', args: { pageId: 'pg_home' }, result: { ok: true, heading: 'Calm, considered spaces for everyday life' } }
          ]
        },
        { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'Thoughtful interiors for you' }] }, result: ok }] }
      ]
    );
    expect(vetoes(replacedBadly)).toEqual([expect.objectContaining({ code: 'copy_fidelity' })]);
    // A page written whole, refused for one section and finished by a repair that sends only that section: written.
    const failedOnce = { ok: false, error: { code: 'VALIDATION_FAILED', message: 'sections[1].props.icon is not an icon.' } };
    const repairedPage = trajectory('Add a Services page that opens with “Everything your project needs, in one place”.', [
      {
        calls: [
          {
            name: 'upsert_page_with_sections',
            args: {
              slug: 'services',
              sections: [{ props: { heading: 'Everything your project needs, in one place' } }, { props: { icon: 'home' } }]
            },
            result: failedOnce
          }
        ]
      },
      {
        calls: [
          {
            name: 'upsert_page_with_sections',
            args: { slug: 'services', repair: true, sections: [{ index: 1, props: { icon: 'house' } }] },
            result: ok
          }
        ]
      }
    ]);
    expect(vetoes(repairedPage)).toEqual([]);
    // A repair of another page finishes nothing of this one.
    const otherPage = trajectory('Add a Services page that opens with “Everything your project needs, in one place”.', [
      {
        calls: [
          {
            name: 'upsert_page_with_sections',
            args: { slug: 'services', sections: [{ props: { heading: 'Everything your project needs, in one place' } }] },
            result: failedOnce
          }
        ]
      },
      {
        calls: [
          { name: 'upsert_page_with_sections', args: { slug: 'about', repair: true, sections: [{ index: 0, props: {} }] }, result: ok }
        ]
      }
    ]);
    expect(vetoes(otherPage)).toEqual([expect.objectContaining({ code: 'copy_fidelity' })]);
    // Without the repair, the refused write made nothing.
    const abandoned = trajectory('Add a Services page that opens with “Everything your project needs, in one place”.', [
      {
        calls: [
          {
            name: 'upsert_page_with_sections',
            args: { sections: [{ props: { heading: 'Everything your project needs, in one place' } }] },
            result: failedOnce
          }
        ]
      },
      { calls: [{ name: 'upsert_page_with_sections', args: { sections: [{ props: { heading: 'Our services' } }] }, result: ok }] }
    ]);
    expect(vetoes(abandoned)).toEqual([expect.objectContaining({ code: 'copy_fidelity' })]);
    // A page named "As written" asks for nothing word for word.
    const named = trajectory('Shorten the intro on the "As written" page: "We bake every loaf by hand before dawn."', [
      { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'We bake at dawn.' }] }, result: ok }] }
    ]);
    expect(vetoes(named)).toEqual([]);
    // "Unchanged" about another part, and "edit" for clarity, ask for a rewrite of the copy given.
    for (const ask of ['Keep the headline unchanged and shorten this for the intro:', 'Edit this paragraph for clarity:']) {
      const t = trajectory(`${ask}\n${request.split('\n').slice(1).join('\n')}`, [
        { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'We bake by hand.' }] }, result: ok }] }
      ]);
      expect(vetoes(t), ask).toEqual([]);
    }
  });

  it('shows the judge every change whole, however long, and clips only what was read', () => {
    const filler = 'x'.repeat(7000);
    const t = trajectory('Add a pricing page.', [
      {
        calls: [
          { name: 'read_page', args: { note: filler }, result: ok },
          { name: 'apply_operations', args: { operations: [{ value: filler }, { value: '$149/month' }] }, result: ok }
        ]
      }
    ]);
    const digest = judgeDigest(t, []);
    expect(digest).toContain('$149/month');
    expect(digest).toMatch(/call read_page .*more characters\)/);
  });

  it('weighs only text set off as the author’s own, and never a run that wrote nothing', () => {
    expect(suppliedText('Make the heading say "Fresh bread"')).toEqual([]);
    const asked = trajectory('What does "we bake every loaf by hand before dawn" mean for the hero?', [
      { calls: [{ name: 'read_page', args: { pageId: 'p' }, result: ok }] }
    ]);
    expect(codedChecks(asked)).toEqual([]);
  });

  it('notes each failed call, as the environment’s or the model’s', () => {
    const t = trajectory('Tighten the hero spacing on phones.', [
      {
        calls: [
          {
            name: 'inspect_layout',
            args: {},
            result: { ok: false, error: { code: 'UNAVAILABLE', message: 'The preview is not running.' } }
          }
        ]
      },
      {
        calls: [
          {
            name: 'apply_operations',
            args: { operations: [] },
            result: { ok: false, error: { code: 'INVALID_ARGUMENT', message: 'No node "n_x".' } }
          }
        ]
      }
    ]);
    const notes = codedChecks(t);
    expect(notes.map((n) => [n.step, n.severity])).toEqual([
      [1, 'note'],
      [2, 'note']
    ]);
    expect(notes[0].note).toContain('environment');
    expect(notes[1].note).toContain('arguments were wrong');
  });
});

describe("the judge's answer", () => {
  it('is read from JSON, fenced or not, with its steps held to the run', () => {
    expect(parseVerdict('```json\n{"verdict":"keep","issues":[],"wasted_steps":[2],"hint":""}\n```', 3)).toEqual({
      verdict: 'keep',
      issues: [],
      wastedSteps: [2],
      hint: ''
    });
    expect(
      parseVerdict(
        '{"verdict":"rerun","issues":[{"code":"invented_fact","step":1,"note":"made-up price"}],"wasted_steps":[],"hint":"Ask for prices."}',
        2
      )
    ).toMatchObject({
      verdict: 'rerun',
      issues: [{ code: 'invented_fact', step: 1 }],
      hint: 'Ask for prices.'
    });
    expect(parseVerdict('', 3)).toHaveProperty('error');
    expect(parseVerdict('{"verdict":"maybe"}', 3)).toHaveProperty('error');
    expect(parseVerdict('{"verdict":"keep","issues":[],"wasted_steps":[4],"hint":""}', 3)).toHaveProperty('error');
    expect(parseVerdict('{"verdict":"keep","issues":[{"code":"invented_fact","step":9}],"wasted_steps":[],"hint":""}', 3)).toHaveProperty(
      'error'
    );
    expect(parseVerdict('{"verdict":"keep","issues":[{"code":"rude","step":1}],"wasted_steps":[],"hint":""}', 3)).toHaveProperty('error');
    // An answer that leaves out what the rubric asks for is no verdict.
    expect(parseVerdict('{"verdict":"keep"}', 3)).toHaveProperty('error');
    // What the reply says is never quoted back, so it never reaches a log.
    const quoted = parseVerdict('{"verdict":"SECRET-sk-123","issues":[],"wasted_steps":[],"hint":""}', 3);
    expect(JSON.stringify(quoted)).not.toContain('SECRET');
  });

  it('is overruled by a veto from the checks, and never leaves a kept run with nothing to train', () => {
    const t = trajectory('Say hi', [{ calls: [{ name: 'read_page', args: {}, result: ok }] }]);
    const veto = [{ code: 'copy_fidelity' as const, step: null, note: 'Copy missing.', severity: 'veto' as const }];
    expect(combineVerdict(t, keep, veto)).toEqual({ final: 'rerun', mask: [], hint: 'Copy missing.' });
    expect(combineVerdict(t, { ...keep, wastedSteps: [1] }, [])).toEqual({ final: 'keep', mask: [1], hint: '' });
    expect(combineVerdict(t, { ...keep, wastedSteps: [1, 2] }, [])).toMatchObject({ final: 'drop' });
    // A keep that names an issue the rubric rules out is no keep.
    expect(combineVerdict(t, { ...keep, issues: [{ code: 'invented_fact', step: 1, note: 'A made-up price.' }] }, [])).toMatchObject({
      final: 'rerun',
      hint: expect.stringContaining('made-up price')
    });
    expect(combineVerdict(t, { ...keep, issues: [{ code: 'weak_result', step: null, note: 'Plain.' }] }, [])).toMatchObject({
      final: 'keep'
    });
    // A step already trained with no weight is never masked again, and leaves the rest to train.
    const recovered = { ...t, turns: t.turns.map((s, i) => (i === 0 ? { ...s, lossWeight: 0 as const } : s)) };
    expect(combineVerdict(recovered, { ...keep, wastedSteps: [1] }, [])).toEqual({ final: 'keep', mask: [], hint: '' });
    expect(combineVerdict(t, { ...keep, verdict: 'rerun', hint: 'Read first.' }, [])).toEqual({
      final: 'rerun',
      mask: [],
      hint: 'Read first.'
    });
  });
});

describe('the export, judged', () => {
  const example = (runId: string, requestIndex: number, conversationId = 'c_one') =>
    ({ meta: { conversationId, runId, requestIndex } }) as unknown as StudentExample;
  const verdict = (t: TrajectoryExample, over: Partial<VerdictRecord> = {}): VerdictRecord => ({
    v: JUDGE_RUBRIC_VERSION,
    runId: t.meta.runId,
    conversationId: t.meta.conversationId,
    digest: trajectoryDigest(t),
    judge: { host: 'fireworks', model: KIMI_FIREWORKS },
    model: keep,
    coded: [],
    final: 'keep',
    mask: [],
    hint: '',
    ...over
  });

  it('keeps only runs judged keep, with wasted steps trained with no weight, and lists the runs to teach again', () => {
    const steps: Step[] = [{ calls: [{ name: 'read_page', args: {}, result: ok }] }];
    const kept = trajectory('One', steps, 'Done.', 'r_kept');
    const again = trajectory('Two', steps, 'Done.', 'r_again');
    const stale = trajectory('Three', steps, 'Done.', 'r_stale');
    const unjudged = trajectory('Four', steps, 'Done.', 'r_unjudged');
    const result = {
      trajectories: [kept, again, stale, unjudged],
      examples: ['r_kept', 'r_again', 'r_stale', 'r_unjudged', 'r_alone'].flatMap((id) => [example(id, 1), example(id, 2)]),
      routerExamples: [{ meta: { conversationId: 'c_one', runId: 'r_kept' } }, { meta: { conversationId: 'c_one', runId: 'r_again' } }],
      report: {}
    } as unknown as ExportResult;
    const out = applyVerdicts(result, [
      verdict(kept, { model: { ...keep, wastedSteps: [1] }, mask: [1] }),
      verdict(again, { model: { ...keep, verdict: 'rerun', hint: 'Ask first.' }, final: 'rerun', hint: 'Ask first.' }),
      verdict(stale, { digest: 'sha256:other' })
    ]);
    expect(out.trajectories.map((t) => [t.meta.runId, t.turns.map((s) => s.lossWeight), t.meta.masked])).toEqual([['r_kept', [0, 1], 1]]);
    expect(out.examples.map((e) => `${e.meta.runId}:${e.meta.requestIndex}`)).toEqual(['r_kept:2']);
    // A router example labels the whole run's tools: none for a run with a step left untrained.
    expect(out.routerExamples).toEqual([]);
    expect(out.reruns).toEqual([{ runId: 'r_again', conversationId: 'c_one', request: 'Two', hint: 'Ask first.' }]);
    expect(out.summary).toEqual({ runs: 4, kept: 1, rerun: 1, dropped: 0, unjudged: 1, stale: 1, maskedSteps: 1, withoutTrajectory: 1 });
  });

  it('takes a verdict only from an approved open model, whatever the row says it decided', () => {
    const steps: Step[] = [{ calls: [{ name: 'read_page', args: {}, result: ok }] }];
    const t = trajectory('One', steps, 'Done.', 'r_one');
    const result = {
      trajectories: [t],
      examples: [example('r_one', 1)],
      routerExamples: [],
      report: {}
    } as unknown as ExportResult;
    for (const judge of [
      { host: 'openai', model: 'gpt-6.2-sol' },
      { host: 'fireworks', model: 'accounts/fireworks/models/llama' },
      undefined
    ])
      expect(applyVerdicts(result, [verdict(t, { judge: judge as never })]).summary, JSON.stringify(judge)).toMatchObject({
        kept: 0,
        stale: 1
      });
    // An approved judge's earlier verdict still counts when a later row is another model's.
    const out = applyVerdicts(result, [
      verdict(t),
      verdict(t, { judge: { host: 'openai', model: 'gpt-6.2-sol' } as never, model: { ...keep, verdict: 'drop' } })
    ]);
    expect(out.summary).toMatchObject({ kept: 1 });
  });

  it('holds a verdict to its own conversation, and decides from what the judge said rather than the file’s decision', () => {
    const steps: Step[] = [{ calls: [{ name: 'read_page', args: {}, result: ok }] }];
    const mine = trajectory('One', steps, 'Done.', 'r_same');
    const theirs = { ...trajectory('Other', steps, 'Done.', 'r_same'), meta: { ...mine.meta, conversationId: 'c_two' } };
    const result = {
      trajectories: [mine, theirs],
      examples: [example('r_same', 1), example('r_same', 2), example('r_same', 1, 'c_two'), example('r_same', 2, 'c_two')],
      routerExamples: [{ meta: { conversationId: 'c_one', runId: 'r_same' } }, { meta: { conversationId: 'c_two', runId: 'r_same' } }],
      report: {}
    } as unknown as ExportResult;
    const out = applyVerdicts(result, [verdict(mine)]);
    expect(out.trajectories.map((t) => t.meta.conversationId)).toEqual(['c_one']);
    expect(out.examples.map((e) => e.meta.conversationId)).toEqual(['c_one', 'c_one']);
    expect(out.routerExamples.map((r) => r.meta.conversationId)).toEqual(['c_one']);
    // A file that says keep where the judge said rerun keeps nothing.
    const edited = applyVerdicts(result, [verdict(mine, { model: { ...keep, verdict: 'rerun', hint: 'Ask.' }, final: 'keep' })]);
    expect(edited.trajectories).toEqual([]);
    expect(edited.summary.rerun).toBe(1);
    // The latest verdict on the very trajectory counts.
    const later = applyVerdicts(result, [verdict(mine), verdict(mine, { model: { ...keep, verdict: 'drop' } })]);
    expect(later.trajectories).toEqual([]);
    // A verdict under another rubric is stale.
    expect(applyVerdicts(result, [verdict(mine, { v: (JUDGE_RUBRIC_VERSION - 1) as never })]).summary.stale).toBe(1);
    // An answer the judge could not have given is no verdict, and a step named twice is masked once.
    expect(applyVerdicts(result, [verdict(mine, { model: { ...keep, issues: [null as never] } })]).summary.stale).toBe(1);
    // Nor does one hide the valid verdict before it.
    const hidden = applyVerdicts(result, [verdict(mine), verdict(mine, { model: { ...keep, verdict: 'drop', issues: [null as never] } })]);
    expect(hidden.trajectories).toHaveLength(1);
    const twice = applyVerdicts(result, [verdict(mine, { model: { ...keep, wastedSteps: [1, 1] } })]);
    expect(twice.trajectories[0].turns.map((s) => s.lossWeight)).toEqual([0, 1]);
    // A matching verdict followed by one on another trajectory of the run still counts.
    const both = applyVerdicts(result, [verdict(mine), verdict(mine, { digest: 'sha256:other', model: { ...keep, verdict: 'drop' } })]);
    expect(both.trajectories).toHaveLength(1);
  });
});

describe('judging an export', () => {
  const endpoint = {
    host: 'fireworks' as const,
    model: KIMI_FIREWORKS,
    baseURL: 'https://api.fireworks.ai/inference/v1',
    key: 'fw-test-key'
  };
  const reply = (content: string, status = 200) =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status, headers: { 'content-type': 'application/json' } });
  const KEEP = '{"verdict":"keep","issues":[],"wasted_steps":[],"hint":""}';

  it('asks once a run with the rubric, retries an empty or failed answer, and skips what is already judged', async () => {
    const runs = ['r_a', 'r_b', 'r_c'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    const answers = [reply('', 200), reply('busy', 503), reply(KEEP), reply(KEEP)];
    const bodies: Array<Record<string, unknown>> = [];
    const written: VerdictRecord[] = [];
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.fireworks.ai/inference/v1/chat/completions');
      expect((init!.headers as Record<string, string>).authorization).toBe('Bearer fw-test-key');
      bodies.push(JSON.parse(String(init?.body)));
      return answers.shift()!;
    };
    const existing = [
      {
        v: JUDGE_RUBRIC_VERSION,
        runId: 'r_c',
        conversationId: 'c_one',
        digest: trajectoryDigest(runs[2]),
        judge: { host: 'fireworks', model: KIMI_FIREWORKS },
        model: keep,
        coded: [],
        final: 'keep',
        mask: [],
        hint: ''
      } satisfies VerdictRecord
    ];
    const summary = await judgeRuns(runs, existing, {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async (r) => void written.push(r),
      log: () => undefined,
      fetch: fetch as typeof globalThis.fetch,
      sleep: async () => undefined
    });
    expect(summary).toEqual({ judged: 2, skipped: 1, pending: 0, keep: 2, rerun: 0, drop: 0 });
    expect(written.map((w) => w.runId)).toEqual(['r_a', 'r_b']);
    expect(bodies).toHaveLength(4);
    expect(bodies[0]).toMatchObject({
      model: KIMI_FIREWORKS,
      max_tokens: 16_000,
      response_format: { type: 'json_object' },
      reasoning_effort: 'high'
    });
    expect((bodies[0].messages as Array<{ role: string }>).map((m) => m.role)).toEqual(['system', 'user']);
  });

  it('leaves a run whose answers keep failing for the next run, and stops when told to', async () => {
    const runs = ['r_a', 'r_b'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    const stop = new AbortController();
    let calls = 0;
    const summary = await judgeRuns(runs, [], {
      endpoint,
      concurrency: 1,
      signal: stop.signal,
      write: async () => undefined,
      log: () => undefined,
      fetch: (async () => {
        if (++calls === 3) stop.abort();
        return reply('not json');
      }) as typeof globalThis.fetch,
      sleep: async () => undefined,
      attempts: 2
    });
    expect(summary).toMatchObject({ judged: 0, pending: 2 });
    expect(calls).toBe(3);
  });

  it('reads every verdict row as the export does, leaving whether its answer counts to when a run is picked', async () => {
    const file = join(scratch(), 'verdicts.jsonl');
    const base = { v: JUDGE_RUBRIC_VERSION, conversationId: 'c', digest: 'd', judge: { host: 'fireworks', model: KIMI_FIREWORKS } };
    writeFileSync(
      file,
      `${JSON.stringify({ ...base, runId: 'r_a', model: keep })}\n${JSON.stringify({ ...base, runId: 'r_a', model: {} })}\n`
    );
    expect(await readExistingVerdicts(file)).toHaveLength(2);
  });

  it('drops a line a stopped run left cut off, and ends the file with a line break, before adding to it', async () => {
    const row = (id: string) =>
      JSON.stringify({
        v: JUDGE_RUBRIC_VERSION,
        runId: id,
        conversationId: 'c',
        digest: 'd',
        judge: { host: 'fireworks', model: KIMI_FIREWORKS },
        model: keep,
        coded: [],
        final: 'keep',
        mask: [],
        hint: ''
      });
    const file = join(scratch(), 'verdicts.jsonl');
    writeFileSync(file, `${row('r_a')}\n${row('r_b')}\n{"runId":"r_c","dig`);
    expect((await readExistingVerdicts(file)).map((v) => v.runId)).toEqual(['r_a', 'r_b']);
    expect(readFileSync(file, 'utf8')).toBe(`${row('r_a')}\n${row('r_b')}\n`);
    // Stopped after a whole record but before its line break: the next one appended starts a line of its own.
    writeFileSync(file, `${row('r_a')}\n${row('r_b')}`);
    expect((await readExistingVerdicts(file)).map((v) => v.runId)).toEqual(['r_a', 'r_b']);
    expect(readFileSync(file, 'utf8')).toBe(`${row('r_a')}\n${row('r_b')}\n`);
  });

  it('refuses to take a file that is not its own as its verdicts, and never rewrites it', async () => {
    const dir = scratch();
    for (const text of [`${JSON.stringify(trajectory('Say hi', []))}\n`, 'API_TOKEN=abc\n', 'null\n', 'not json at all']) {
      const file = join(dir, 'other.jsonl');
      writeFileSync(file, text);
      await expect(readExistingVerdicts(file), text).rejects.toThrow(/not a verdicts file/);
      expect(readFileSync(file, 'utf8')).toBe(text);
    }
  });

  it('asks again about no run judged on this trajectory, whatever was judged after it', async () => {
    const a = trajectory('Say hi', [], 'Hi.', 'r_a');
    const b = { ...a, messages: a.messages.map((m, i) => (i === 1 ? { ...m, content: 'Say hello' } : m)) as WireMessage[] };
    const row = (t: TrajectoryExample): VerdictRecord => ({
      v: JUDGE_RUBRIC_VERSION,
      runId: 'r_a',
      conversationId: 'c_one',
      digest: trajectoryDigest(t),
      judge: { host: 'fireworks', model: KIMI_FIREWORKS },
      model: keep,
      coded: [],
      final: 'keep',
      mask: [],
      hint: ''
    });
    let calls = 0;
    const summary = await judgeRuns([a], [row(a), row(b)], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => undefined,
      log: () => undefined,
      fetch: (async () => {
        calls++;
        return reply(KEEP);
      }) as typeof globalThis.fetch,
      sleep: async () => undefined
    });
    expect(calls).toBe(0);
    expect(summary.skipped).toBe(1);
    // Judged by this judge, then by another: the other's is the one the export takes, so this judge is asked again.
    const other = { ...row(a), judge: { host: 'fireworks', model: 'accounts/fireworks/models/deepseek-v4p1-flash-1017' } };
    const again = await judgeRuns([a], [row(a), other], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => undefined,
      log: () => undefined,
      fetch: (async () => {
        calls++;
        return reply(KEEP);
      }) as typeof globalThis.fetch,
      sleep: async () => undefined
    });
    expect(calls).toBe(1);
    expect(again.judged).toBe(1);
  });

  it('sends nothing more from a run waiting to retry once another finds the key refused', async () => {
    const runs = ['r_a', 'r_b'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    let calls = 0;
    const summary = await judgeRuns(runs, [], {
      endpoint,
      concurrency: 2,
      signal: new AbortController().signal,
      write: async () => undefined,
      log: () => undefined,
      fetch: (async () => (++calls === 1 ? reply('busy', 503) : reply('', 403))) as typeof globalThis.fetch,
      sleep: () => new Promise((r) => setTimeout(r, 20))
    });
    expect(calls).toBe(2);
    expect(summary).toMatchObject({ judged: 0, pending: 2 });
  });

  it('teaches with the strong model or the fast one, each on its own host, and judges with the strong one', () => {
    const key = { FIREWORKS_API_KEY: 'fw_test_value', DEEPSEEK_API_KEY: 'ds_test_value' };
    // Kimi K3.1 Pro on Fireworks is the strong teacher, and the default; DeepSeek V4.1 Flash 1214 on Fireworks the fast.
    expect(readTeacherEndpoint(key, 'teacher', localKeyProblem)).toMatchObject({
      host: 'fireworks',
      model: KIMI_FIREWORKS,
      baseURL: 'https://api.fireworks.ai/inference/v1',
      key: 'fw_test_value'
    });
    expect(readTeacherEndpoint({ ...key, SITEORIGIN_TEACHER_MODE: 'strong' }, 'teacher', localKeyProblem)).toMatchObject({
      host: 'fireworks',
      model: KIMI_FIREWORKS
    });
    expect(readTeacherEndpoint({ ...key, SITEORIGIN_TEACHER_MODE: 'fast' }, 'teacher', localKeyProblem)).toMatchObject({
      host: 'fireworks',
      model: DEEPSEEK_FLASH_FIREWORKS,
      baseURL: 'https://api.fireworks.ai/inference/v1',
      key: 'fw_test_value'
    });
    expect(MODE_TEACHERS).toEqual({
      strong: { host: 'fireworks', model: KIMI_FIREWORKS },
      fast: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS }
    });
    // Each mode needs its host's key.
    expect(readTeacherEndpoint({ FIREWORKS_API_KEY: 'fw_test_value' }, 'teacher', localKeyProblem)).toMatchObject({ host: 'fireworks' });
    expect(
      readTeacherEndpoint({ DEEPSEEK_API_KEY: 'ds_test_value', SITEORIGIN_TEACHER_MODE: 'fast' }, 'teacher', localKeyProblem)
    ).toHaveProperty('refused', expect.stringContaining('no key for Fireworks'));
    expect(teacherModeOf({ host: 'together', model: KIMI_TOGETHER })).toBe('strong');
    expect(teacherModeOf({ host: 'deepseek', model: DEEPSEEK_FLASH })).toBe('fast');
    // Together serves Kimi alone.
    expect(isApprovedEndpoint({ host: 'together', model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017' })).toBe(false);
    // A named host teaches with its own model for the mode: Fireworks' fast teacher is DeepSeek V4.1 Flash 1214, and the
    // 1017 release it replaced still teaches and judges when named.
    const fireworks = { SITEORIGIN_TEACHER_BASE_URL: 'https://api.fireworks.ai/inference/v1', FIREWORKS_API_KEY: 'fw_test_value' };
    expect(readTeacherEndpoint(fireworks, 'teacher', localKeyProblem)).toMatchObject({ host: 'fireworks', model: KIMI_FIREWORKS });
    expect(readTeacherEndpoint({ ...fireworks, SITEORIGIN_TEACHER_MODE: 'fast' }, 'teacher', localKeyProblem)).toMatchObject({
      model: DEEPSEEK_FLASH_FIREWORKS
    });
    expect(DEEPSEEK_FLASH_FIREWORKS).toBe('accounts/fireworks/models/deepseek-v4p1-flash-1214');
    expect(teacherModeOf({ host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS })).toBe('fast');
    for (const role of ['teacher', 'judge'] as const)
      expect(isApprovedEndpoint({ host: 'fireworks', model: DEEPSEEK_FLASH_1017_FIREWORKS }, role), role).toBe(true);
    // A model named outright wins over the mode; a mode the host has no model for, or no mode at all, is refused.
    expect(
      readTeacherEndpoint(
        { ...fireworks, SITEORIGIN_TEACHER_MODE: 'fast', SITEORIGIN_TEACHER_MODEL: KIMI_FIREWORKS },
        'teacher',
        localKeyProblem
      )
    ).toMatchObject({ model: KIMI_FIREWORKS });
    expect(readTeacherEndpoint({ ...key, SITEORIGIN_TEACHER_MODE: 'quick' }, 'teacher', localKeyProblem)).toHaveProperty('refused');
    const deepseek = { SITEORIGIN_TEACHER_BASE_URL: 'https://api.deepseek.com/v1', DEEPSEEK_API_KEY: 'ds_test_value' };
    expect(readTeacherEndpoint(deepseek, 'teacher', localKeyProblem)).toHaveProperty(
      'refused',
      expect.stringContaining('no strong teacher')
    );
    // The judge is the strong model whatever mode the launch teaches in.
    expect(readTeacherEndpoint({ ...key, SITEORIGIN_TEACHER_MODE: 'fast' }, 'judge', localKeyProblem)).toMatchObject({
      host: 'fireworks',
      model: KIMI_FIREWORKS
    });
  });

  it('sends a role’s own key only to the host it names, never to the host a mode picks', () => {
    // A key set for DeepSeek, with a launch whose mode picks Fireworks: Fireworks' own key goes, never the other.
    const env = { SITEORIGIN_TEACHER_API_KEY: 'ds-own', FIREWORKS_API_KEY: 'fw_test_value', SITEORIGIN_TEACHER_MODE: 'fast' };
    expect(readTeacherEndpoint(env, 'teacher', localKeyProblem)).toMatchObject({ host: 'fireworks', key: 'fw_test_value' });
    expect(readTeacherEndpoint({ ...env, FIREWORKS_API_KEY: '' }, 'teacher', localKeyProblem)).toHaveProperty(
      'refused',
      expect.stringContaining('no key for Fireworks')
    );
    // Named with its host, it is that host's key.
    expect(
      readTeacherEndpoint({ ...env, SITEORIGIN_TEACHER_BASE_URL: 'https://api.deepseek.com/v1' }, 'teacher', localKeyProblem)
    ).toMatchObject({ host: 'deepseek', key: 'ds-own' });
  });

  it('imports nothing, so the test driver and teacher scripts load it under plain Node', () => {
    // Plain Node resolves no extensionless import, and the web tsconfig allows no `.ts` one.
    const source = readFileSync(join(import.meta.dirname, '../../src/shared/teacher-endpoints.ts'), 'utf8');
    expect(source).not.toMatch(/^\s*(import|export)\b[^;]*\bfrom\s|^\s*import\s*['"(]/m);
  });

  it('never sends an OpenAI or Anthropic key to an open model’s host', () => {
    const pasted = `sk-proj-${'x'.repeat(40)}`;
    const r = readTeacherEndpoint(
      { SITEORIGIN_JUDGE_BASE_URL: 'https://api.fireworks.ai/inference/v1', SITEORIGIN_JUDGE_API_KEY: pasted },
      'judge',
      localKeyProblem
    );
    expect(r).toHaveProperty('refused', expect.stringContaining('OpenAI or Anthropic'));
    expect(JSON.stringify(r)).not.toContain(pasted);
    expect(readTeacherEndpoint({ FIREWORKS_API_KEY: 'fw_test_value' }, 'judge', localKeyProblem)).toMatchObject({ host: 'fireworks' });
  });

  it('stops asking about any run once the judge refuses its key or model', async () => {
    const runs = ['r_a', 'r_b', 'r_c'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    const logged: string[] = [];
    let calls = 0;
    const summary = await judgeRuns(runs, [], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => undefined,
      log: (m) => void logged.push(m),
      fetch: (async () => {
        calls++;
        return reply('{"error":"bad key fw-test-key"}', 401);
      }) as typeof globalThis.fetch,
      sleep: async () => undefined
    });
    expect(calls).toBe(1);
    expect(summary).toMatchObject({ judged: 0, pending: 3 });
    expect(logged.join('\n')).toContain('401');
    // Neither the key nor what the host answered is logged.
    expect(logged.join('\n')).not.toContain('fw-test-key');
  });

  it('reads its command line', () => {
    expect(parseJudgeArgs(['--out', 'v.jsonl', 'export'])).toEqual({ input: 'export', out: 'v.jsonl', concurrency: 4 });
    expect(parseJudgeArgs(['--out=v.jsonl', '--concurrency', '8', 'export'])).toEqual({ input: 'export', out: 'v.jsonl', concurrency: 8 });
    expect(parseJudgeArgs(['export'])).toHaveProperty('error');
    expect(parseJudgeArgs(['--out', 'v.jsonl', '--concurrency', '0', 'export'])).toHaveProperty('error');
    expect(parseJudgeArgs(['--out', 'v.jsonl', '--concurrency', '33', 'export'])).toHaveProperty('error');
    expect(parseJudgeArgs(['--out', 'v.jsonl', '--concurrency', '32', 'export'])).toMatchObject({ concurrency: 32 });
  });
});
