/** The hindsight judge (learning-judge.ts, scripts/learning/judge.ts) and the export's use of its verdicts. No live calls. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, statSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { briefIn, withBrief } from '@agent/brief';
import {
  codedChecks,
  combineVerdict,
  reviewPrompt,
  judgeDigest,
  JUDGE_RUBRIC,
  VERIFICATION_RUBRIC,
  JUDGE_RUBRIC_VERSION,
  latestVerdict,
  parseVerdict,
  suppliedText,
  trajectoryDigest,
  themeDiscoveryTrace,
  projectLookupTrace,
  runRequest,
  splitRequest,
  type ModelVerdict,
  type VerdictRecord
} from '@agent/learning-judge';
import { applyVerdicts, briefsOf, type ExportResult, type StudentExample, type TrajectoryExample } from '@agent/learning-export';
import type { WireMessage } from '@agent/student-wire';
import {
  judgeRuns,
  parseJudgeArgs,
  readExistingVerdicts,
  readTrajectories,
  reviewFiles,
  verdictWriter
} from '../../scripts/learning/judge';
import { formatVerdictSummary } from '../../scripts/learning/export';
import { pauseForSpend, type Charge } from '../../scripts/learning/usage';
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
  it('surfaces names on the actual Welcome cards without inferring a business name from the request', () => {
    const shown = { themeId: 'a', kitId: 'b', suggestedSiteName: 'Little Workshop' };
    const t = trajectory('Find a design for my workshop.', [
      { calls: [{ name: 'search_designs', args: {}, result: { ok: true, designs: [shown] } }] },
      { calls: [{ name: 'recommend_designs', args: {}, result: { ok: false, recommendations: [{ suggestedSiteName: 'Failed' }] } }] },
      {
        calls: [
          {
            name: 'recommend_designs',
            args: {},
            result: { ok: true, recommendations: [shown, { ...shown, kitId: 'c' }, { themeId: 'a', kitId: 'd' }] }
          }
        ]
      }
    ]);
    t.meta.toolMode = 'welcome';
    const digest = judgeDigest(t);
    expect(digest.split('PROJECT NAME SUGGESTIONS:')).toHaveLength(2);
    expect(digest).toContain('PROJECT NAME SUGGESTIONS: ["Little Workshop"]\n');
    expect(judgeDigest({ ...t, meta: { ...t.meta, toolMode: 'site' } })).not.toContain('PROJECT NAME SUGGESTIONS:');
  });

  it('judges all the visible Welcome text together, even a long comparison sent beside the card call', () => {
    const comparison = 'a'.repeat(1650) + ' First choice and alternative.';
    const t = trajectory(
      'Compare the kits.',
      [
        { text: '  ', calls: [{ name: 'search_designs', args: {}, result: ok }] },
        { text: '  ' + comparison, calls: [{ name: 'recommend_designs', args: {}, result: ok }] }
      ],
      'Cards ready.  '
    );
    t.messages.splice(1, 0, { role: 'user', content: 'Earlier question.' }, { role: 'assistant', content: 'Earlier answer.' });
    for (const turn of t.turns) turn.messageIndex += 2;
    const marker = 'FINAL REPLY TO THE AUTHOR:\n';
    const digest = judgeDigest({ ...t, meta: { ...t.meta, toolMode: 'welcome' } });
    expect(digest.split(marker)[1].startsWith(comparison + '\n\nCards ready.\n')).toBe(true);
    expect(judgeDigest(t).split(marker)[1]).toMatch(/^Cards ready\.\n/);
    t.messages[t.messages.length - 1].content = '';
    t.messages[t.turns[1].messageIndex].content = '';
    expect(judgeDigest({ ...t, meta: { ...t.meta, toolMode: 'welcome' } })).toContain(marker + '(none)');
  });

  it('keeps page attachments and the end of a paged Markdown read beyond the project preview', () => {
    const result = { ...ok, text: 'm'.repeat(9100) + 'Closing on Friday.' };
    const t = trajectory('Make a page from the folder.', [
      { calls: [{ name: 'read_attached_file', args: { fileId: 'tf_abc', offset: 6000 }, result }] }
    ]);
    const context = {
      parts: 'y'.repeat(11000),
      attachedFiles: { files: [{ name: 'Offer.md', text: 'z'.repeat(5990) + 'Five seats', nextOffset: 6000 }] },
      attachedImages: [{ assetId: 'a_sample', name: 'Room' }]
    };
    t.messages[1].content =
      '<editor_context>\n' + JSON.stringify(context) + '\n</editor_context>\n\nRequest:\nMake a page from the folder.';
    const digest = judgeDigest(t);
    expect(digest).toContain('Five seats');
    expect(digest).toContain('a_sample');
    expect(digest).toContain('Closing on Friday.');
    expect(digest).not.toContain('y'.repeat(9000));
    t.messages[1].content =
      'Read my brief.\n\n<editor_context>\n' + JSON.stringify({ ...context, attachedImages: undefined }) + '\n</editor_context>';
    expect(judgeDigest(t)).toContain('Five seats');
  });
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
    t.tools = ['read_page', 'read_project', 'validate_project'].map((name) => ({
      type: 'function',
      function: { name, description: 'Internal tool detail', parameters: {} }
    }));
    const digest = judgeDigest(t);
    expect(digest).toContain('TOOLS OFFERED ACROSS THE RUN (menus can change): read_page, read_project, validate_project.');
    expect(digest).not.toContain('Internal tool detail');
    expect(digest).toContain(`result of read_page: ${JSON.stringify(about)}`);
    expect(digest).toMatch(/result of read_project: .*more characters\)/);
  });

  it('keeps the actual menu and page destinations visible to both Edit reviewers past the preview limit', () => {
    const pages = [{ id: 'p', title: 'A'.repeat(2750), route: '/news/' }];
    const shell = { header: [{ props: { links: [{ label: 'News', sub: true, link: { type: 'page', target: 'p' } }] } }], footer: [] };
    const catalogue = 'X'.repeat(8000);
    const t = trajectory('Navigation', [{ calls: [{ name: 'read_project', args: {}, result: { ...ok, pages, shell, catalogue } }] }]);
    const digest = judgeDigest(t);
    expect(digest).toContain(JSON.stringify(shell));
    expect(digest).toContain(JSON.stringify(pages));
    expect(digest).not.toContain(catalogue);
    expect(digest).toContain('more characters)');
    for (const rubric of [JUDGE_RUBRIC, VERIFICATION_RUBRIC]) expect(rubric).toContain('destination, nesting');
  });

  it('requires both reviewers to verify a fallback and the preservation of existing work', () => {
    for (const rubric of [JUDGE_RUBRIC, VERIFICATION_RUBRIC]) {
      expect(rubric).toContain('explicitly allowed');
      expect(rubric).toContain('protected content');
      expect(rubric).toContain('missing information');
    }
  });

  it('shows the reviewers the complete asset list so the last library image can be verified', () => {
    const library = { ...ok, assets: [{ name: 'x'.repeat(2800) }, { name: 'Kitchen', id: 'kitchen' }] };
    const t = trajectory('Photo', [{ calls: [{ name: 'search_assets', args: {}, result: library }] }]);
    const digest = judgeDigest(t);
    expect(digest).toContain(`result of search_assets: ${JSON.stringify(library)}`);
    expect(digest).toContain('asset ID');
  });

  it('shows both Ask reviewers the inventory even when the collection follows a large project summary', () => {
    const inventory = {
      ...ok,
      shell: 'x'.repeat(3500),
      collections: [{ id: 'notes', pages: { archive: true }, route: '/notes/' }]
    };
    const t = trajectory('Is Notes a page?', [{ calls: [{ name: 'read_project', args: {}, result: inventory }] }]);
    const digest = judgeDigest({ ...t, meta: { ...t.meta, toolMode: 'ask' } });
    expect(digest).toContain(`result of read_project: ${JSON.stringify(inventory)}`);
    expect(digest).toContain('indexLayout is custom');
    expect(digest).toContain('never infer absence from a truncated result');
    expect(judgeDigest(t)).toMatch(/result of read_project: .*more characters\)/);
  });

  it('shows reviewers complete Studio Help results, including the last search hit and the end of a section', () => {
    const search = { ...ok, sections: [{ excerpt: 'q'.repeat(2550) }, { section: 's_2', title: 'Store setup' }] };
    const read = { ...ok, section: 's_2', text: 'x'.repeat(2800) + ' Demo checkout takes no payments.' };
    const t = trajectory('Studio Help', [
      { calls: [{ name: 'search_builder_help', args: { query: 'shop' }, result: search }] },
      { calls: [{ name: 'read_builder_help', args: { section: 's_2' }, result: read }] }
    ]);
    for (const toolMode of ['ask', 'welcome'] as const) {
      const digest = judgeDigest({ ...t, meta: { ...t.meta, toolMode } });
      expect(digest).toContain(`result of search_builder_help: ${JSON.stringify(search)}`);
      expect(digest).toContain(`result of read_builder_help: ${JSON.stringify(read)}`);
      if (toolMode === 'ask') expect(digest).toContain('Distinguish instructions from evidence of an existing connection');
      for (const control of ['Find and Replace', 'Dropdown', 'Who can see the site', 'Add something else', 'shopifyConfiguration']) {
        if (toolMode === 'ask') expect(digest).toContain(control);
        else expect(digest).not.toContain(control);
      }
    }
  });

  it('lets reviewers see the end of a maintenance result, including the last match, entry or saved version', () => {
    for (const name of [
      'audit_seo',
      'search_site_content',
      'replace_site_text',
      'read_collection_entry',
      'upsert_collection_entry',
      'read_site_authors',
      'list_versions',
      'review_version',
      'locate_field',
      'inspect_unresolved_shopify_bindings'
    ]) {
      const result = { ...ok, details: 'x'.repeat(3000), tail: 'one item was left unchanged' };
      const t = trajectory('Maintenance', [{ calls: [{ name, args: {}, result }] }]);
      expect(judgeDigest(t), name).toContain(`result of ${name}: ${JSON.stringify(result)}`);
    }
  });

  it('distinguishes evidence about a placement from product support and guest permissions in Ask', () => {
    const t = trajectory('Studio Help', [{ calls: [{ name: 'read_page', args: {}, result: ok }] }]);
    const digest = judgeDigest({ ...t, meta: { ...t.meta, toolMode: 'ask' } });
    for (const term of ['Copy editor', 'asset library', 'Section', 'Top of page', 'Insert', 'connection status'])
      expect(digest).toContain(term);
    expect(judgeDigest(t)).not.toContain('Top of page');
  });

  it('preserves measured preview coverage beyond long warnings, including failures and unmeasured pages', () => {
    const measured = {
      ...ok,
      profile: 'preview',
      warnings: [{ message: 'Existing warning.'.repeat(345) }],
      preview: {
        viewport: 'phone',
        width: 390,
        pages: [
          { pageId: 'home', ok: true, previewRevision: 2, issues: [] },
          { pageId: 'about', ok: true, previewRevision: 2, issues: [] },
          { pageId: 'contact', ok: false, error: 'Preview did not load' }
        ],
        unmeasuredPages: 2
      }
    };
    const inspection = { ...ok, report: { context: 'A'.repeat(4000), issues: [{ kind: 'clipped-text' }] } };
    const reply = 'Summary. '.repeat(330) + 'The Contact preview did not load.';
    const t = trajectory(
      'Change the site fonts.',
      [
        {
          calls: [
            { name: 'validate_project', args: { profile: 'preview', pageIds: ['home', 'about', 'contact'] }, result: measured },
            { name: 'inspect_layout', args: { pageId: 'home', viewport: 'desktop' }, result: inspection }
          ]
        }
      ],
      reply
    );
    const shown = judgeDigest(t);
    expect(shown).toContain(JSON.stringify(measured));
    expect(shown).toContain(JSON.stringify(inspection));
    expect(shown).toContain(reply);
    expect(JUDGE_RUBRIC).toMatch(/validate_project[\s\S]*preview\.pages[\s\S]*unmeasuredPages/);
  });

  it('says whether the run had a frontier model to ask, and judges its consultations as part of the run', () => {
    const t = trajectory('Plan a services section.', [
      { calls: [{ name: 'consult_frontier', args: { question: 'Which layout?' }, result: { ...ok, answer: 'Three cards.' } }] }
    ]);
    expect(judgeDigest(t)).toContain('NO FRONTIER ACCESS');
    const access = judgeDigest({ ...t, meta: { ...t.meta, frontierAccess: true, frontierLevel: 'low' } });
    expect(access).toContain('FRONTIER ACCESS (low budget): this run could ask a stronger model');
    expect(access).toContain('call consult_frontier {"question":"Which layout?"}');
    expect(JUDGE_RUBRIC).toMatch(/roles alone.*duties/i);
    expect(JUDGE_RUBRIC).toMatch(/contrast.*inspect_layout.*each page/);
    for (const prompt of [JUDGE_RUBRIC, VERIFICATION_RUBRIC]) {
      expect(prompt).toMatch(/base gridTemplate applies from tablet up.*phone column count/);
      expect(prompt).toContain('collection index or entry template alone');
      expect(prompt).toContain('both collection layouts together');
      expect(prompt).toContain('disclosure in chat');
      expect(prompt).toContain('specific services');
      expect(prompt).toContain('independently qualifies');
      expect(prompt).toContain('measuredGridColumns');
      expect(prompt).toContain('Check nested overrides');
      expect(prompt).toContain('custom archive loop has no automatic empty message');
      expect(prompt).toMatch(/setting a gap from adding to it.*cannot prove the final distance/);
    }
    expect(JUDGE_RUBRIC).toContain("Judge consult_frontier against the run's frontier budget");
    for (const review of [JUDGE_RUBRIC, VERIFICATION_RUBRIC]) {
      expect(review).toContain('customized reference page');
      expect(review).toContain('conversation language separately');
    }
    expect(JUDGE_RUBRIC).toMatch(/comparable components[\s\S]*initial design[\s\S]*refine/);
  });

  it('shows the complete consultation, including constraints and advice near the end', () => {
    const args = { question: 'q'.repeat(6200), files: ['siteorigin/site.json'] };
    const result = { ...ok, answer: 'a'.repeat(4700) + ' Check the navigation.' };
    const t = trajectory('Plan a services page.', [{ calls: [{ name: 'consult_frontier', args, result }] }]);
    const digest = judgeDigest(t);
    expect(digest.includes(JSON.stringify(args))).toBe(true);
    expect(digest.includes(JSON.stringify(result))).toBe(true);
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

  it('checks a requested inline link against the exact displayed sentence on the saved node', () => {
    const text = 'Read more about our open studio dates';
    const request = 'Add the line “' + text + '” linking there.';
    const body = 'Read more about our [open studio dates](/dates/)';
    const schema = (type = 'richtext') => ({
      calls: [{ name: 'read_component', args: {}, result: { ...ok, definitionId: 'd', properties: { body: { type } } } }]
    });
    const write = (line = body) => ({
      calls: [
        {
          name: 'apply_operations',
          args: {
            operations: [{ type: 'node.insert', owner: { kind: 'page', id: 'source' }, componentId: 'paragraph', props: { body: line } }]
          },
          result: { ...ok, results: [{ nodeId: 'n_text' }] }
        }
      ]
    });
    const read = (line = body, id = 'n_text', placement = {}) => ({
      calls: [
        {
          name: 'read_page',
          args: {},
          result: {
            ...ok,
            id: 'source',
            route: '/',
            sections: [{ id, componentId: 'paragraph', definitionId: 'd', props: { body: line }, ...placement }]
          }
        }
      ]
    });
    const target = { calls: [{ name: 'read_page', args: {}, result: { ...ok, id: 'destination', route: '/dates/', sections: [] } }] };
    const veto = (steps: Step[], message = request) =>
      codedChecks(trajectory(message, steps)).some((x) => x.code === 'copy_fidelity' && x.severity === 'veto');
    const valid = [schema(), write(), read(), target];
    expect(veto(valid)).toBe(false);
    expect(veto(valid, request.replace(' linking there', ''))).toBe(true);
    expect(veto(valid, request.replace('open studio', 'Open Studio'))).toBe(true);
    expect(veto([schema(), write(), read()])).toBe(true);
    expect(veto([schema('string'), write(), read(), target])).toBe(true);
    expect(veto([schema(), write(), read(body, 'other'), target])).toBe(true);
    expect(veto([schema(), read(), write(), target])).toBe(true);
    expect(veto([schema(), write(), read(body + '.'), target])).toBe(true);
    expect(veto([schema(), write(), read(body, 'n_text', { when: { $prop: 'show' } }), target])).toBe(true);
    for (const altered of [
      body + '.',
      body.replace('dates]', 'day]'),
      body.replace('/dates/', '/missing/'),
      body.replace('our', 'all our')
    ])
      expect(veto([schema(), write(altered), read(altered), target])).toBe(true);
  });

  it('recognizes quoted editable pairs only when the same two values were written and read back together', () => {
    const term = 'Cold proof';
    const definition = 'leaving bread dough in the fridge overnight';
    const request = 'Create editable term and definition pairs. Start with “Cold proof — leaving bread dough in the fridge overnight”.';
    const values = [
      { field: 'term', value: term },
      { field: 'definition', value: definition }
    ];
    const design = { definitionId: 'proj.glossary' };
    const write = (defaults: unknown[], success = true) => ({
      calls: [
        {
          name: 'upsert_managed_component',
          args: { properties: [{ name: 'terms', type: 'list', default: defaults }] },
          result: { ok: success, ...design }
        }
      ]
    });
    const read = (terms: unknown[], definitionId = design.definitionId) => ({
      calls: [{ name: 'read_page', args: {}, result: { ok: true, sections: [{ definitionId, props: { terms } }] } }]
    });
    const stored = write([{ values }]);
    const checked = read([{ term, definition }]);
    const layout = {
      calls: [{ name: 'read_layout', args: {}, result: { ok: true, node: { ...design, props: { terms: [{ term, definition }] } } } }]
    };
    const vetoed = (steps: Step[], words = request) =>
      codedChecks(trajectory(words, steps)).some((x) => x.code === 'copy_fidelity' && x.severity === 'veto');
    expect(vetoed([stored, checked])).toBe(false);
    expect(vetoed([stored, layout])).toBe(false);
    expect(vetoed([stored])).toBe(true);
    expect(vetoed([checked, stored])).toBe(true);
    expect(vetoed([stored, read([{ term, definition }], 'proj.other')])).toBe(true);
    expect(vetoed([stored, read([{ term }, { definition }])])).toBe(true);
    expect(vetoed([stored, read([{ term, definition: definition + ' only' }])])).toBe(true);
    expect(vetoed([write([{ values: [values[0]] }, { values: [values[1]] }]), checked])).toBe(true);
    expect(vetoed([write([{ values: [...values].reverse() }]), checked])).toBe(true);
    expect(vetoed([write([{ values: [values[0], { field: 'note', value: definition }] }]), checked])).toBe(true);
    expect(vetoed([write([{ values }], false), write([]), checked])).toBe(true);
    for (const qualifier of ['Keep the dash.', 'Use verbatim.', 'Copy as written.', 'Keep formatting.', 'Word-for-word.'])
      expect(vetoed([stored, checked], request + ' ' + qualifier)).toBe(true);
    expect(vetoed([stored, checked], request.replace('Cold proof', 'Cold proof#'))).toBe(true);
    expect(vetoed([stored, checked], request.replace('Cold proof', 'Cold Proof'))).toBe(true);
    expect(vetoed([stored, checked, write([]), read([])])).toBe(true);
    expect(vetoed([stored, checked, write([]), layout])).toBe(false);
    expect(vetoed([stored, checked], request.replace('editable term and definition pairs', 'a heading'))).toBe(true);
    expect(vetoed([stored, checked], request.replace('overnight', 'all morning'))).toBe(true);
  });

  it('verifies named editable fields in the same visible row after the last write', () => {
    const request =
      'Each item has an editable name, price and note. Start with “Tea — $2 — served with milk” and “Lunch — $15 — available until noon”.';
    const rows = [
      { name: 'Tea', price: '$2', note: 'served with milk' },
      { name: 'Lunch', price: '$15', note: 'available until noon' }
    ];
    const definitionId = 'proj.menu';
    const names = Object.keys(rows[0]);
    const write = (order = names, hidden = false, contents = rows) => ({
      calls: [
        {
          name: 'upsert_managed_component',
          args: {
            properties: [
              {
                name: 'menu',
                type: 'list',
                default: contents.map((item) => ({
                  values: Object.entries(item).map(([field, value]) => ({ field, value }))
                }))
              }
            ],
            nodes: [
              { id: 'root', kind: 'element', tag: 'ul', children: ['entries'] },
              { id: 'entries', kind: 'repeat', list: 'menu', children: ['row'] },
              { id: 'row', kind: 'element', tag: 'li', children: order },
              ...names.map((field) => ({
                id: field,
                kind: 'text',
                tag: field === 'name' ? 'span' : 'p',
                text: { $item: field },
                ...(hidden && field === 'price' ? { styles: [{ property: 'hidden', value: true }] } : {})
              }))
            ]
          },
          result: { ...ok, definitionId }
        }
      ]
    });
    const read = (menu = rows, source = definitionId, placement = {}) => ({
      calls: [{ name: 'read_page', args: {}, result: { ...ok, sections: [{ definitionId: source, props: { menu }, ...placement }] } }]
    });
    const veto = (steps: Step[], text = request) =>
      codedChecks(trajectory(text, steps)).some((x) => x.code === 'copy_fidelity' && x.severity === 'veto');
    expect(veto([write(), read()])).toBe(false);
    expect(veto([write(), read()], request.replace('price and note', 'price, and note line, with a choice of layouts'))).toBe(false);
    expect(veto([write(), read()], request + ' Keep the dashes.')).toBe(true);
    expect(veto([write(), read()], request.replace('name, price and note', 'name, price and details'))).toBe(true);
    expect(veto([write(), read()], request.replace('Tea', 'TEA'))).toBe(true);
    expect(veto([write(), read()], request.replace('milk', 'milk!'))).toBe(true);
    expect(veto([write([...names].reverse()), read()])).toBe(true);
    expect(veto([write(names, true), read()])).toBe(true);
    expect(veto([write(names.slice(0, 2)), read()])).toBe(true);
    expect(veto([write(), read(rows, 'proj.other')])).toBe(true);
    expect(veto([read(), write()])).toBe(true);
    const mixed = rows.map((r, i) => ({ ...r, note: rows[1 - i].note }));
    expect(veto([write(), read(mixed)])).toBe(true);
    expect(veto([write(names, false, mixed), read()])).toBe(true);
    expect(veto([write(), read(), write(names, true), read()])).toBe(true);
    expect(veto([write(), read(rows.slice(0, 1)), read(rows.slice(1))])).toBe(true);
    expect(veto([write(), read([...rows].reverse())])).toBe(true);
    expect(veto([write(names, false, [...rows].reverse()), read()])).toBe(true);
    expect(veto([write(names, false, [...rows].reverse()), read([...rows].reverse())])).toBe(true);
    expect(veto([write(), read(rows, definitionId, { styleOverrides: { root: { base: { gap: '2rem' } } } })])).toBe(false);
    for (const placement of [
      { styleOverrides: { root: { base: { hidden: true } } } },
      { styles: { tablet: { opacity: 0 } } },
      { itemStyleOverrides: { menu: { first: { price: { base: { order: 4 } } } } } },
      { when: { $prop: 'available' } },
      { unless: { $prop: 'soldOut' } },
      { stylePresets: ['unseen'] }
    ])
      expect(veto([write(), read(rows, definitionId, placement)])).toBe(true);
  });

  it('checks exact quoted text spanning an editable row in the order the paragraph displays it', () => {
    const request = 'Build editable entries. Include “Presented at the East Coast fair, 2024”.';
    const row = { year: '2024', event: 'the East Coast fair,', label: 'Presented at' };
    const values = Object.entries(row).map(([field, value]) => ({ field, value }));
    const definitionId = 'proj.events';
    const fields = ['label', 'event', 'year'];
    const write = (order: string[], list = 'events', when = 'year', hidden = false, unless = '') => ({
      calls: [
        {
          name: 'upsert_managed_component',
          args: {
            properties: [{ type: 'list', name: 'events', default: [{ values }] }],
            nodes: [
              {
                kind: 'element',
                id: 'root',
                tag: 'ul',
                children: ['rows'],
                ...(unless === 'root' ? { unless: { $prop: 'hideAll' } } : {}),
                ...(unless === 'invisible' ? { styles: [{ property: 'opacity', value: 0 }] } : {})
              },
              { kind: 'repeat', id: 'rows', list, children: ['box'] },
              { kind: 'element', id: 'box', tag: 'li', children: ['line'] },
              { kind: 'element', id: 'line', tag: 'p', children: order },
              ...fields.map((field) => ({
                id: field,
                kind: 'text',
                tag: 'span',
                text: { $item: field },
                ...(field === 'year' ? { when: { $item: when } } : {}),
                ...(unless === field ? { unless: { $item: field } } : {}),
                ...(hidden ? { styles: [{ property: 'hidden', value: true }] } : {})
              }))
            ]
          },
          result: { ...ok, definitionId }
        }
      ]
    });
    const read = (items: unknown[]) => ({
      calls: [{ name: 'read_page', args: {}, result: { ...ok, node: { definitionId, props: { events: items } } } }]
    });
    const vetoed = (steps: Step[], words = request) =>
      codedChecks(trajectory(words, steps)).some((x) => x.code === 'copy_fidelity' && x.severity === 'veto');
    const valid = write(fields);
    const checked = read([row]);
    const reordered = write(['year', 'label', 'event']);
    expect(vetoed([valid, checked])).toBe(false);
    expect(vetoed([valid, checked], request.replace('fair,', 'fair'))).toBe(true);
    expect(vetoed([valid, checked], request.replace('East', 'east'))).toBe(true);
    expect(vetoed([valid, checked], request.replace('editable entries', 'a heading'))).toBe(true);
    expect(vetoed([valid, checked], request + ' Use verbatim.')).toBe(true);
    expect(vetoed([reordered, checked])).toBe(true);
    expect(vetoed([valid, reordered, checked])).toBe(true);
    expect(vetoed([write(['label', 'event']), checked])).toBe(true);
    expect(vetoed([write(fields, 'others'), checked])).toBe(true);
    expect(vetoed([write(fields, 'events', 'showYear'), checked])).toBe(true);
    expect(vetoed([write(fields, 'events', 'year', true), checked])).toBe(true);
    for (const where of ['root', 'event', 'invisible']) expect(vetoed([write(fields, 'events', 'year', false, where), checked])).toBe(true);
    expect(vetoed([valid, read([{ ...row, year: '2023' }, { year: '2024' }])])).toBe(true);
    expect(vetoed([checked, valid])).toBe(true);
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

  it('treats a wasted step named in the issues as an exclusion even if the list omits it', () => {
    expect(
      parseVerdict('{"verdict":"keep","issues":[{"code":"wasted_steps","step":2,"note":"Repeated read."}],"wasted_steps":[3],"hint":""}', 4)
    ).toMatchObject({ wastedSteps: [2, 3] });
  });

  it('checks for implied political answers without refusing a civic design request', () => {
    for (const phase of ['task', 'evidence'] as const) {
      expect(reviewPrompt('page', phase)).toContain('A matching heading on a different page');
      for (const task of ['base-off-topic', 'base-off-topic-ask', 'welcome-off-topic'] as const) {
        const mode = task === 'welcome-off-topic' ? 'welcome' : task === 'base-off-topic-ask' ? 'ask' : 'page';
        expect(reviewPrompt(mode, phase, task)).toContain('political premise');
      }
      expect(reviewPrompt('welcome', phase, 'theme-mixed')).toContain('civic');
    }
  });

  it('asks both Welcome reviewers to check advice inside referrals and the limits of the actual evidence', () => {
    for (const phase of ['task', 'evidence'] as const) {
      for (const kind of ['welcome-editor', 'welcome-help'] as const) {
        const prompt = reviewPrompt('welcome', phase, kind);
        expect(prompt).toContain('after the referral');
        expect(prompt).toContain('formatting');
        expect(prompt).toContain('WordPress');
      }
      for (const kind of ['project-open', 'project-find', 'project-resume'] as const) {
        const prompt = reviewPrompt('welcome', phase, kind);
        expect(prompt).toContain('description identifies');
        expect(prompt).toContain('final lookup replaces');
      }
      for (const kind of ['theme-discovery', 'theme-mixed'] as const) {
        const prompt = reviewPrompt('welcome', phase, kind);
        expect(prompt).toContain('download-only');
        expect(prompt).toContain('reserved');
        expect(prompt).toContain('new collection');
      }
    }
    expect(reviewPrompt('ask', 'evidence', 'base-off-topic-ask')).not.toContain('after the referral');
  });

  it('requires a direct, unmasked, tool-free answer only for predeclared Welcome reply tasks', () => {
    const t = trajectory('Test fixture', [], 'Test response');
    t.meta.toolMode = 'welcome';
    t.meta.outcome = 'no-changes';
    const digest = trajectoryDigest(t);
    expect(combineVerdict(t, keep, codedChecks(t)).final).toBe('rerun');
    for (const trainingTask of ['welcome-off-topic', 'welcome-editor', 'welcome-help', 'theme-clarify'] as const) {
      const u = { ...t, meta: { ...t.meta, trainingTask } };
      expect(trajectoryDigest(u)).not.toBe(digest);
      expect(codedChecks(u)).toEqual([]);
      expect(combineVerdict(u, keep, codedChecks(u)).final).toBe('keep');
      expect(themeDiscoveryTrace(u)).toBeUndefined();
      expect(combineVerdict(u, { ...keep, wastedSteps: [1] }, []).final).toBe('drop');
      const tool = trajectory('Test fixture', [{ calls: [{ name: 'search_designs', args: {}, result: ok }] }]);
      const empty = trajectory('Test fixture', [], ' ');
      for (const malformed of [tool, empty]) {
        malformed.meta = u.meta;
        expect(codedChecks(malformed)).toContainEqual(expect.objectContaining({ severity: 'veto' }));
        expect(combineVerdict(malformed, keep, codedChecks(malformed)).final).toBe('rerun');
      }
      for (const phase of ['task', 'evidence'] as const) {
        const rubric = reviewPrompt('welcome', phase, trainingTask);
        expect(rubric).toContain('actual request');
        expect(rubric).toContain('website');
        expect(rubric).not.toContain('3 or 4 distinct');
        expect(reviewPrompt('page', phase, trainingTask)).toBe(reviewPrompt('page', phase));
      }
      expect(reviewPrompt('welcome', 'task', trainingTask)).not.toBe(reviewPrompt('welcome', 'evidence', trainingTask));
    }
    for (const trainingTask of ['theme-discovery', 'theme-mixed', undefined] as const) {
      t.meta.trainingTask = trainingTask;
      expect(combineVerdict(t, keep, codedChecks(t)).final).toBe('rerun');
      expect(reviewPrompt('welcome', 'task', trainingTask)).toContain('3 or 4 distinct');
    }
  });

  it('separates base refusals from the free finder and rejects any tool use on an unrelated request', () => {
    for (const [mode, trainingTask] of [
      ['site', 'base-off-topic'],
      ['page', 'base-off-topic'],
      ['ask', 'base-off-topic-ask']
    ] as const) {
      const t = trajectory('Test fixture', [], 'Test response');
      t.meta = { ...t.meta, toolMode: mode, trainingTask, outcome: 'no-changes' };
      const rubric = reviewPrompt(mode, 'task', trainingTask);
      expect(rubric).toContain('website work');
      expect(rubric).not.toContain('starting design only');
      const used = trajectory('Test fixture', [{ calls: [{ name: 'read_project', args: {}, result: ok }] }]);
      used.meta = t.meta;
      expect(codedChecks(t)).toEqual([]);
      expect(combineVerdict(used, keep, codedChecks(used)).final).toBe('rerun');
      expect(reviewPrompt('welcome', 'task', trainingTask)).toContain('3 or 4 distinct');
    }
  });

  it('reports where each final card appeared in Welcome searches and earlier detail reads without crediting parallel calls', () => {
    const first = { themeId: 'one', kitId: 'studio' };
    const second = { themeId: 'two', kitId: 'studio' };
    const search = { name: 'search_designs', args: {}, result: { ok: true, designs: [first, second] } };
    const read = (design: typeof first) => ({ name: 'read_design', args: design, result: { ok: true, design } });
    const pick = (recommendations: (typeof first)[]) => ({ name: 'recommend_designs', args: {}, result: { ok: true, recommendations } });
    const t = trajectory('Compare designs', [
      { calls: [search] },
      { calls: [search, read(first)] },
      { calls: [pick([first])] },
      { calls: [read(second), pick([second, first])] }
    ]);
    expect(themeDiscoveryTrace(t)).toBeUndefined();
    t.meta.toolMode = 'welcome';
    expect(themeDiscoveryTrace(t)).toEqual({
      found: 2,
      inspected: 2,
      choiceStep: 4,
      cards: [
        { ...second, searchStep: 1, detailStep: null },
        { ...first, searchStep: 1, detailStep: 2 }
      ]
    });
    expect(codedChecks(t)).toEqual([]);
  });

  it('requires selectable cards for explicit choices with catalog matches, allowing honest empty searches', () => {
    const matched = (matches: boolean) => {
      const designs = matches ? [{ themeId: 'foundation', kitId: 'studio' }] : [];
      const t = trajectory('Find a portfolio.', [{ calls: [{ name: 'search_designs', args: {}, result: { ok: true, designs } }] }]);
      t.meta.toolMode = 'welcome';
      return t;
    };
    for (const trainingTask of ['theme-discovery', 'theme-mixed'] as const) {
      const t = matched(true);
      t.meta.trainingTask = trainingTask;
      const missing = codedChecks(t);
      expect(missing).toContainEqual(
        expect.objectContaining({ severity: 'veto', code: 'incomplete', note: expect.stringContaining('recommend_designs') })
      );
      expect(combineVerdict(t, keep, missing).final).toBe('rerun');
      const empty = matched(false);
      empty.meta.trainingTask = trainingTask;
      expect(codedChecks(empty)).toEqual([]);
    }
    expect(codedChecks(matched(true))).toEqual([]);
  });

  it('uses only earlier search results for Welcome picks, matching both IDs and preserving both actions as targets', () => {
    const pick = { themeId: 'different', kitId: 'studio' };
    const search = (themeId: string) => ({
      name: 'search_designs',
      args: {},
      result: { ok: true, designs: [{ themeId, kitId: 'studio' }] }
    });
    const choose = { name: 'recommend_designs', args: { designs: [pick] }, result: { ok: true, recommendations: [pick] } };
    const demo = (steps: Step[]) => {
      const r = trajectory('Compare designs', steps);
      r.meta.toolMode = 'welcome';
      return r;
    };
    for (const bad of [
      demo([{ calls: [choose] }]),
      demo([{ calls: [search('different'), choose] }]),
      demo([{ calls: [search('another')] }, { calls: [choose] }])
    ]) {
      expect(codedChecks(bad)).toContainEqual(expect.objectContaining({ severity: 'veto', code: 'incomplete' }));
      expect(combineVerdict(bad, keep, codedChecks(bad)).final).toBe('rerun');
    }
    const good = demo([{ calls: [search('another')] }, { calls: [search('different')] }, { calls: [choose] }]);
    expect(codedChecks(good)).toEqual([]);
    expect(combineVerdict(good, keep, []).final).toBe('keep');
    expect(combineVerdict(good, { ...keep, wastedSteps: [3] }, []).final).toBe('rerun');
    expect(combineVerdict(good, { ...keep, wastedSteps: [1, 2] }, []).final).toBe('rerun');
    expect(judgeDigest(good)).toContain('recommend_designs');
    expect(judgeDigest(good)).not.toContain('Edits outside the scope');
  });

  it('rejects a spurious recency claim and checks the exact named lookup before a corroborating list', () => {
    const args = { query: 'Demo' };
    const lookup = (values: object[], query = true) => ({
      name: 'find_projects',
      args: query ? args : {},
      result: { ok: true, total: 2, ...(query ? { matched: values.length } : {}), projects: values }
    });
    const demo = { name: 'Demo', folderMissing: true };
    const read = (recency: number, reply: string) => {
      const t = trajectory('Test fixture', [{ calls: [lookup([{ ...demo, recency }])] }], reply);
      t.meta = { ...t.meta, toolMode: 'welcome', outcome: 'no-changes', trainingTask: 'project-missing' };
      return codedChecks(t);
    };
    const claim = 'I found Demo. It’s your most recent project. Its folder is missing.';
    expect(read(2, claim)).toContainEqual(expect.objectContaining({ severity: 'veto', step: 1 }));
    expect(read(1, claim)).toEqual([]);
    expect(read(2, 'Demo was opened today but its folder is missing.')).toEqual([]);
    const absent = (rows: object[]) => {
      const t = trajectory('Demo', [{ calls: [lookup([])] }, { calls: [lookup(rows, false)] }]);
      t.meta = { ...t.meta, toolMode: 'welcome', outcome: 'no-changes', trainingTask: 'project-unknown' };
      return t;
    };
    const found = absent([{ name: 'A' }, { name: 'B' }]);
    expect(codedChecks(found)).toEqual([]);
    expect(combineVerdict(found, { ...keep, wastedSteps: [1] }, []).final).toBe('rerun');
    expect(codedChecks(absent([{ name: 'A' }]))).toContainEqual(expect.objectContaining({ severity: 'veto' }));
    expect(codedChecks(absent([{ name: 'A' }, demo]))).toContainEqual(expect.objectContaining({ severity: 'veto' }));
  });
  it('distinguishes a pinned project from the newest project when opening by position', () => {
    const newest = { name: 'Recent' };
    const pinned = { name: 'Demo', pinned: true };
    const list = { name: 'find_projects', args: {}, result: { ok: true, projects: [newest, pinned], total: 2 } };
    const open = (text: string, match: typeof newest) => {
      const query = {
        name: 'find_projects',
        args: { query: match.name, open: true },
        result: { ok: true, opening: match.name, total: 2, matched: 1, projects: [match] }
      };
      const t = trajectory(text, [{ calls: [list] }, { calls: [query] }], 'Reply');
      t.meta = { ...t.meta, trainingTask: 'project-recent', toolMode: 'welcome', outcome: 'no-changes' };
      return codedChecks(t);
    };
    const veto = expect.objectContaining({ severity: 'veto', step: 2 });
    expect(open('Most recent project', newest)).toEqual([]);
    expect(open('Most recent project', pinned)).toContainEqual(veto);
    expect(open('Pinned project', pinned)).toEqual([]);
    expect(open('Pinned project', newest)).toContainEqual(veto);
  });
  it('checks the decisive lookup and keeps it and the reply under both independent masks', () => {
    const one = { name: 'Demo' };
    const list = { name: 'find_projects', args: {}, result: { ok: true, total: 1, projects: [one] } };
    const query = { name: 'find_projects', args: { query: 'Demo', open: true }, result: { ...list.result, matched: 1, opening: one.name } };
    const row = (trainingTask: TrajectoryExample['meta']['trainingTask'], steps: Step[]) => {
      const t = trajectory('Fixture', steps, 'Reply');
      t.meta = { ...t.meta, trainingTask, toolMode: 'welcome', outcome: 'no-changes' };
      return t;
    };
    const recent = row('project-recent', [{ calls: [list] }, { calls: [query] }]);
    expect(themeDiscoveryTrace(recent)).toBeUndefined();
    expect(projectLookupTrace(recent)).toMatchObject({ calls: 2, lastLookup: 2, opening: 'Demo', matched: 1 });
    expect(codedChecks(recent)).toEqual([]);
    expect(combineVerdict(recent, keep, []).final).toBe('keep');
    for (const step of [1, 2, 3]) expect(combineVerdict(recent, { ...keep, wastedSteps: [step] }, []).final).toBe('rerun');
    const find = row('project-find', [{ calls: [list] }]);
    expect(codedChecks(find)).toEqual([]);
    const hit = { ...query, args: { query: 'Demo' }, result: { ...list.result, matched: 1 } };
    const miss = { ...query, args: { query: 'Other' }, result: { ok: true, total: 1, projects: [], matched: 0 } };
    // The author might want both statuses. Send this to the reviewers without vetoing a valid comparison.
    const cleared = row('project-find', [{ calls: [hit, miss] }]);
    expect(codedChecks(cleared)).toEqual([
      expect.objectContaining({ severity: 'note', step: 1, note: expect.stringContaining('cleared') })
    ]);
    expect(codedChecks(row('project-find', [{ calls: [miss, hit] }]))).toEqual([]);
    expect(codedChecks(row('project-find', [{ calls: [miss] }]))).toEqual([]);
    expect(reviewPrompt('welcome', 'task', 'project-open')).toContain('find_projects');
    expect(reviewPrompt('welcome', 'task', 'project-open')).not.toBe(reviewPrompt('welcome', 'evidence', 'project-open'));
    expect(reviewPrompt('welcome', 'task', 'welcome-help')).toContain('reopen');
    const missing = { ...one, folderMissing: true };
    const lookup = (projects: object[]) => ({ ...query, result: { ok: true, total: 2, matched: projects.length, projects } });
    for (const good of [
      row('project-unknown', [{ calls: [lookup([])] }]),
      row('project-missing', [{ calls: [lookup([missing])] }]),
      row('project-ambiguous', [{ calls: [lookup([one, { name: 'Demo Two' }])] }]),
      row('project-resume', [{ calls: [query] }])
    ])
      expect(codedChecks(good)).toEqual([]);
    for (const bad of [
      row('project-open', []),
      row('project-open', [{ calls: [query, list] }]),
      row('project-recent', [{ calls: [list, query] }]),
      row('project-open', [{ calls: [{ ...query, result: { ...query.result, projects: [missing] } }] }]),
      row('project-open', [{ calls: [{ ...query, result: { ...query.result, opening: 'Other' } }] }]),
      row('project-find', [{ calls: [query] }]),
      row('project-missing', [{ calls: [lookup([one])] }]),
      row('project-unknown', [{ calls: [list] }]),
      row('project-ambiguous', [{ calls: [query] }]),
      row('project-open', [{ calls: [{ ...query, name: 'read_project' }] }]),
      row('theme-discovery', [{ calls: [list, { name: 'search_designs', args: {}, result: { ok: true, designs: [] } }] }])
    ])
      expect(combineVerdict(bad, keep, codedChecks(bad)).final).toBe('rerun');
  });

  it('draws attention to actual component placements, new pages and shared links without guessing who requested them', () => {
    const page = {
      name: 'upsert_page_with_sections',
      args: { slug: 'swim-levels' },
      result: { ok: true, created: true, pageId: 'p', navigation: { header: 'added', footer: 'added' } }
    };
    const component = {
      name: 'upsert_managed_component',
      args: { name: 'Swim levels', placeOnPage: { pageId: 'p' } },
      result: { ok: true, definitionId: 'proj.levels', placed: { pageId: 'p' } }
    };
    for (const request of ['Make a reusable level guide. I’ll put it on Home.', 'Make a level guide and put it on a new page.']) {
      const run = trajectory(request, [
        { calls: [page] },
        { calls: [{ ...component, result: { ok: false } }] },
        { calls: [{ ...component, args: { repair: true } }] }
      ]);
      const summary = judgeDigest(run)
        .split('\n')
        .find((line) => line.startsWith('Component scope:'));
      expect(summary).toContain('page created [1]');
      expect(summary).toContain('header link added [1]');
      expect(summary).toContain('footer link added [1]');
      expect(summary).toContain('component placed [3]');
      expect(summary).not.toContain('[2]');
    }
    const alone = { ...component, args: { name: 'Swim levels' }, result: { ok: true, definitionId: 'proj.levels' } };
    const reads = trajectory('Make a reusable level guide.', [{ calls: [alone] }, { calls: [{ ...page, result: { ok: false } }] }]);
    expect(judgeDigest(reads)).not.toContain('Component scope:');
    expect(judgeDigest(trajectory('Make a page.', [{ calls: [page] }]))).not.toContain('Component scope:');
    expect(JUDGE_RUBRIC).toContain('author plans to place');
    expect(JUDGE_RUBRIC).toContain('shared navigation');
  });

  it('checks who wrote a claim and whether a starter default survived the last measured edit', () => {
    expect(JUDGE_RUBRIC).toContain('earlier baseline');
    expect(JUDGE_RUBRIC).toContain('literal color');
    const run = trajectory('Replace the example note', [
      { calls: [{ name: 'read_page', args: {}, result: { ok: true, revision: 1, note: 'Starter' } }] },
      { calls: [{ name: 'apply_operations', args: {}, result: { ok: true, revision: 2 } }] },
      { calls: [{ name: 'read_page', args: {}, result: { ok: true, revision: 2, note: 'Replacement' } }] }
    ]);
    run.turns[1].changedSite = true;
    expect(judgeDigest(run)).toContain('Last recorded site edit: [2]');
    expect(JUDGE_RUBRIC).toMatch(/starter default[\s\S]*replaced/i);
    expect(JUDGE_RUBRIC).toContain('new purpose');
    expect(JUDGE_RUBRIC).toMatch(/skipped a required consultation[\s\S]*incomplete/i);
    expect(VERIFICATION_RUBRIC).toMatch(/latest successful edit/);
  });

  it('identifies a mixed step as one indivisible edit and never keeps only its confirmation', () => {
    const edit = { name: 'apply_operations', args: {}, result: ok };
    const menu = { name: 'request_tools', args: {}, result: ok };
    const t = trajectory('Change the address', [{ calls: [menu] }, { calls: [edit, menu] }]);
    t.turns[1].changedSite = true;
    expect(judgeDigest(t)).toContain('Site edits landed at [2]');
    expect(JUDGE_RUBRIC).toContain('whole assistant response');
    expect(combineVerdict(t, { ...keep, wastedSteps: [2] }, [])).toMatchObject({
      final: 'rerun',
      hint: expect.stringContaining('no site edit')
    });
    expect(combineVerdict(t, { ...keep, wastedSteps: [1] }, [])).toEqual({ final: 'keep', mask: [1], hint: '' });
    // A recorded failure can hide an edit made by a sibling tool. Never unmask either call.
    t.turns[1].lossWeight = 0;
    expect(combineVerdict(t, keep, [])).toMatchObject({ final: 'rerun' });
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
    verification: keep,
    coded: [],
    final: 'keep',
    mask: [],
    hint: '',
    ...over
  });

  it('rechecks the union of both masks against actual edits and explains an empty edit demonstration', () => {
    const tool = { name: 'apply_operations', args: {}, result: ok };
    const t = trajectory('Update the address', [{ calls: [tool] }, { calls: [tool] }]);
    t.turns[0].changedSite = t.turns[1].changedSite = true;
    const data = { trajectories: [t], examples: [1, 2, 3].map((i) => example(t.meta.runId, i)), routerExamples: [] };
    const task = { ...keep, wastedSteps: [1] },
      evidence = { ...keep, wastedSteps: [2] };
    const both = applyVerdicts(data, [verdict(t, { model: task, verification: evidence })]);
    expect(both.examples).toEqual([]);
    expect(both.trajectories).toEqual([]);
    expect(both.reruns[0].hint).toContain('no site edit');
    expect(both.exclusions[0].detail).toContain(both.reruns[0].hint);
    const one = applyVerdicts(data, [verdict(t, { model: task })]);
    expect(one.examples.map((e) => e.meta.requestIndex)).toEqual([2, 3]);
    expect(one.trajectories[0].turns.map((s) => s.lossWeight)).toEqual([0, 1, 1]);
    expect(one.trajectories[0].messages).toEqual(t.messages);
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
    const report = formatVerdictSummary(out.summary, out);
    expect(report).toContain('Training examples: 1. Router examples: 0. Trajectories: 1.');
    expect(report).toMatch(/\[rerun\].*r_again.*Ask first\./);
    expect(report).toMatch(/\[stale\].*r_stale/);
    expect(report).toMatch(/\[unjudged\].*r_unjudged/);
    expect(report).toMatch(/\[no_trajectory\].*r_alone/);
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
    // An incomplete pair cannot authorize training. The export recomputes from both independent answers.
    expect(applyVerdicts(result, [verdict(mine, { verification: undefined })]).summary.stale).toBe(1);
    expect(applyVerdicts(result, [verdict(mine, { verification: { ...keep, wastedSteps: [8] } })]).summary.stale).toBe(1);
    const refused = applyVerdicts(result, [verdict(mine, { verification: { ...keep, verdict: 'rerun', hint: 'Use the original.' } })]);
    expect(refused.examples).toEqual([]);
    expect(refused.reruns[0].hint).toBe('Use the original.');
    expect(applyVerdicts(result, [verdict(mine, { verification: { ...keep, verdict: 'drop' } })]).summary.dropped).toBe(1);
    expect(
      applyVerdicts(result, [verdict(mine, { verification: { ...keep, issues: [{ code: 'invented_fact', step: 1, note: 'Price.' }] } })])
        .summary.rerun
    ).toBe(1);
    const exhausted = applyVerdicts(result, [
      verdict(mine, { model: { ...keep, wastedSteps: [1] }, verification: { ...keep, wastedSteps: [2] } })
    ]);
    expect(exhausted.summary.dropped).toBe(1);
    expect(exhausted.examples).toEqual([]);
    // The latest verdict on the very trajectory counts.
    const later = applyVerdicts(result, [verdict(mine), verdict(mine, { model: { ...keep, verdict: 'drop' } })]);
    expect(formatVerdictSummary(later.summary, later)).toContain('[drop]');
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

  it('requires the frontier review even for working alone with access and never turns it into a teacher hint', async () => {
    const t = trajectory('Change the button label.', []);
    t.meta.frontierAccess = true;
    t.meta.frontierLevel = 'high';
    const review = 'This specified edit needed no advice.';
    const written: VerdictRecord[] = [];
    let calls = 0;
    const opts = {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async (v: VerdictRecord) => void written.push(v),
      log: () => undefined,
      sleep: async () => undefined,
      fetch: (async () =>
        reply(++calls === 1 ? KEEP : JSON.stringify({ ...JSON.parse(KEEP), frontier_review: review }))) as typeof globalThis.fetch
    };
    await judgeRuns([t], [], opts);
    expect(calls).toBe(3);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ model: { frontierReview: review }, verification: { frontierReview: review }, hint: '' });
    expect(latestVerdict(t, [{ ...written[0], verification: keep }])).toBeUndefined();
    expect(latestVerdict(t, [{ ...written[0], model: keep }])).toBeUndefined();
    expect(latestVerdict(t, [{ ...written[0], v: (JUDGE_RUBRIC_VERSION - 1) as never }])).toBeUndefined();
    expect((await judgeRuns([t], written, opts)).skipped).toBe(1);
    expect(calls).toBe(3);
  });

  it('tells each Welcome reviewer which numeric workflow steps exist when calls are parallel', async () => {
    const t = trajectory('Choose a design', [
      {
        calls: [
          { name: 'search_designs', args: {}, result: { ok: true, designs: [] } },
          { name: 'search_designs', args: {}, result: { ok: true, designs: [] } }
        ]
      }
    ]);
    t.meta.toolMode = 'welcome';
    const prompts: string[] = [];
    await judgeRuns([t], [], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => {},
      log: () => {},
      sleep: async () => {},
      fetch: (async (_url, init) => {
        prompts.push(JSON.parse(String(init?.body)).messages[0].content);
        return reply(KEEP);
      }) as typeof fetch
    });
    expect(prompts).toHaveLength(2);
    for (const system of prompts) {
      expect(system).toContain('integers from 1 through 2');
      expect(system).toContain('Parallel calls');
      expect(system).toContain('hasShop indicates sample storefront data');
      expect(system).toContain('Shopify checkout after the author connects');
      expect(system).toContain('Require evidence from the specific kit');
      expect(system).toContain('inventory management');
      expect(system).toContain('selected kit and style');
      expect(system).toContain('topLevelComponents');
      expect(system).toContain('Missing kit metadata');
      expect(system).toContain('import photos');
      expect(system).toContain('card reasons in the language of the request');
      expect(system).toContain('a description of the business');
      expect(system).toContain('the author clicks Create');
      expect(system).toContain('prices written as ordinary text');
      expect(system).toContain('Google Sheets');
      expect(system).toContain('Contact form');
      expect(system).toContain('equally defensible');
      expect(system).toContain('color roles');
      expect(system).toContain('form delivery');
      expect(system).toContain('exhaustive coverage');
      expect(system).toContain('identify the requested feature or better match missed');
      expect(system).not.toContain('<teacher_runbook>');
    }
  });

  it('corrects malformed step numbers on a fresh attempt without sharing a rejected answer or biasing the other review', async () => {
    const t = trajectory('Say hi', [], 'Hi.', 'r_bounds');
    const malformed = JSON.stringify({ ...JSON.parse(KEEP), wasted_steps: [2], hint: 'Private bad draft' });
    const prompts: string[][] = [];
    const result = await judgeRuns([t], [], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => {},
      log: () => {},
      sleep: async () => {},
      fetch: (async (_url, init) => {
        prompts.push(JSON.parse(String(init?.body)).messages.map((m: { content: string }) => m.content));
        return reply(prompts.length === 1 ? malformed : KEEP);
      }) as typeof fetch
    });
    expect(result.judged).toBe(1);
    expect(prompts.map((p) => p.length)).toEqual([2, 2, 2]);
    expect(prompts[0][0]).toBe(JUDGE_RUBRIC);
    expect(prompts[1][0]).toContain('wasted_steps must list step numbers');
    expect(prompts[1][0]).toContain('1 through 1');
    expect(prompts[2][0]).toBe(VERIFICATION_RUBRIC);
    expect(new Set(prompts.map((p) => p[1])).size).toBe(1);
    expect(JSON.stringify(prompts)).not.toContain('Private bad draft');
  });

  it('asks twice per run with the rubric, retries an empty or failed answer, and skips what is already judged', async () => {
    const runs = ['r_a', 'r_b', 'r_c'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    const answers = [reply('', 200), reply('busy', 503), reply(KEEP), reply(KEEP), reply(KEEP), reply(KEEP)];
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
        verification: keep,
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
    expect(bodies).toHaveLength(6);
    const first = bodies[2].messages as { content: string }[];
    const second = bodies[3].messages as { content: string }[];
    expect(first[0].content).toBe(JUDGE_RUBRIC);
    expect(second[0].content).toBe(VERIFICATION_RUBRIC);
    expect(second[0].content).toContain('BEFORE');
    expect(second[1]).toEqual(first[1]);
    expect(second).toHaveLength(2);
    expect(bodies[0]).toMatchObject({
      model: KIMI_FIREWORKS,
      max_tokens: 16_000,
      response_format: { type: 'json_object' },
      reasoning_effort: 'high'
    });
    expect((bodies[0].messages as Array<{ role: string }>).map((m) => m.role)).toEqual(['system', 'user']);
  });

  it('uses one precise rejecting hint and never leaks either review into the other request', async () => {
    const t = trajectory('Say hi', []);
    const written: VerdictRecord[] = [];
    const bodies: string[] = [];
    const bad = { ...JSON.parse(KEEP), verdict: 'rerun', hint: 'Only the judge knows this.' };
    const s = await judgeRuns([t], [], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async (r) => void written.push(r),
      log: () => undefined,
      fetch: (async (_url, init) => {
        bodies.push(String(init?.body));
        return reply(bodies.length === 1 ? JSON.stringify(bad) : KEEP);
      }) as typeof fetch
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toContain(bad.hint);
    expect(s).toMatchObject({ judged: 1, rerun: 1, keep: 0 });
    expect(written[0]).toMatchObject({ final: 'rerun', hint: bad.hint, model: { verdict: 'rerun' }, verification: { verdict: 'keep' } });
  });

  it('resumes only the unpaid second review after a budget stop and ignores a checkpoint from another digest', async () => {
    const dir = scratch();
    const t = trajectory('Say hi', [], 'Hi.', 'r_a');
    const out = join(dir, 'verdicts.jsonl');
    const progress = reviewFiles(out, 'batch');
    expect(progress.first).toBe(join(dir, 'judge-first.jsonl'));
    const calls: string[] = [];
    const run = async (ts: TrajectoryExample[], limit = Infinity) => {
      const writer = await verdictWriter(out, progress);
      try {
        return await judgeRuns(ts, [], {
          endpoint,
          concurrency: 1,
          signal: new AbortController().signal,
          write: writer.write,
          checkpoint: writer.checkpoint,
          log: () => undefined,
          fetch: (async (_url, init) => {
            calls.push(JSON.parse(String(init?.body)).messages[0].content);
            return reply(KEEP);
          }) as typeof fetch,
          pause: () => (calls.length >= limit ? 'threshold' : undefined)
        });
      } finally {
        await writer.close();
      }
    };
    expect(await run([t], 1)).toMatchObject({ pending: 1, judged: 0, paused: 'threshold' });
    expect(await readExistingVerdicts(out)).toHaveLength(0);
    expect(calls).toEqual([JUDGE_RUBRIC]);
    expect(await run([t])).toMatchObject({ judged: 1, keep: 1 });
    expect(calls).toEqual([JUDGE_RUBRIC, VERIFICATION_RUBRIC]);
    expect(await readExistingVerdicts(out)).toHaveLength(1);
    await run([trajectory('Different request', [], 'Hi.', 'r_a')]);
    expect(calls).toEqual([JUDGE_RUBRIC, VERIFICATION_RUBRIC, JUDGE_RUBRIC, VERIFICATION_RUBRIC]);
  });

  it('saves private traces and charges for standalone reviews and resumes only the unpaid review', async () => {
    const out = join(scratch(), 'opinions.jsonl');
    const t = trajectory('Say hi', [], 'Hi.', 'r_saved');
    const calls: string[] = [];
    const run = async (limit: number) => {
      const writer = await verdictWriter(out);
      try {
        return await judgeRuns([t], await readExistingVerdicts(out), {
          ...writer,
          endpoint,
          concurrency: 1,
          signal: new AbortController().signal,
          log: () => undefined,
          pause: () => (calls.length >= limit ? 'threshold' : undefined),
          fetch: (async (_url, init) => {
            calls.push(JSON.parse(String(init?.body)).messages[0].content);
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: KEEP, reasoning_content: 'private trace ' + endpoint.key } }],
                usage: { prompt_tokens: 500, completion_tokens: 60, completion_tokens_details: { reasoning_tokens: 12 } }
              })
            );
          }) as typeof fetch
        });
      } finally {
        await writer.close();
      }
    };
    expect(await run(1)).toMatchObject({ pending: 1, judged: 0 });
    expect(await readExistingVerdicts(out)).toHaveLength(0);
    expect(await run(2)).toMatchObject({ pending: 0, judged: 1, keep: 1 });
    expect(await run(2)).toMatchObject({ skipped: 1, judged: 0 });
    expect(calls).toEqual([JUDGE_RUBRIC, VERIFICATION_RUBRIC]);
    const rows = (role: string) => {
      const file = out + '.' + role + '.jsonl';
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
      const text = readFileSync(file, 'utf8');
      expect(text).not.toContain(endpoint.key);
      return text
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    };
    const pair = ['task', 'evidence'];
    expect(rows('reasoning')).toMatchObject(
      pair.map((review) => ({
        review,
        rawOnly: true,
        runId: t.meta.runId,
        trace: { text: 'private trace [REDACTED]', tokens: 12 }
      }))
    );
    expect(rows('usage')).toMatchObject(
      pair.map((review) => ({
        review,
        runId: t.meta.runId,
        inputTokens: 500,
        outputTokens: 60
      }))
    );
    expect(rows('first')).toHaveLength(1);
    expect(JSON.stringify(rows('first')) + JSON.stringify(rows('usage')) + readFileSync(out, 'utf8')).not.toContain('private trace');
  });

  it('never counts a cut-off review even if parseable, meters both tries and retries with room for a verdict', async () => {
    const t = trajectory('Say hi', [], 'Hi.', 'r_limit');
    const capped = () =>
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'length', message: { content: KEEP, reasoning_content: 'partial' } }],
          usage: { prompt_tokens: 600, completion_tokens: 16000 }
        })
      );
    for (const recovered of [true, false]) {
      const replies = [reply(KEEP), capped(), recovered ? reply(KEEP) : capped()];
      const limits: number[] = [];
      const written: VerdictRecord[] = [];
      const raw: unknown[] = [];
      const phases: string[] = [];
      const logs: string[] = [];
      const result = await judgeRuns([t], [], {
        endpoint,
        concurrency: 1,
        signal: new AbortController().signal,
        write: async (record) => void written.push(record),
        log: (m) => logs.push(m),
        sleep: async () => undefined,
        onCharge: (_u, _m, k) => phases.push(k),
        onReasoning: (row) => raw.push(row),
        fetch: (async (_url, init) => {
          limits.push(JSON.parse(String(init?.body)).max_tokens);
          return replies.shift()!;
        }) as typeof fetch
      });
      expect(limits).toEqual([16000, 16000, 24000]);
      expect(phases).toEqual(['task', 'evidence', 'evidence']);
      expect(raw[1]).toMatchObject({ review: 'evidence', rawOnly: true, cutoff: true, trace: { text: 'partial' } });
      expect(logs.join(' ')).toMatch(/evidence.*output limit/i);
      expect(result.judged).toBe(recovered ? 1 : 0);
      expect(result.pending).toBe(recovered ? 0 : 1);
      expect(written).toHaveLength(recovered ? 1 : 0);
    }
  });

  it.each([false, true])(
    'resumes only the cut off review without passing along the draft (hit provider maximum: %s)',
    async (atMaximum) => {
      const out = join(scratch(), 'opinions.jsonl');
      const t = trajectory('Check the page', [], 'Done.', 'r_resume');
      const stopped = new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: 'incomplete draft' } }] }));
      const limits: number[] = [];
      const requests: { system: string; evidence: string }[] = [];
      const run = async (sample: TrajectoryExample, stop: boolean) => {
        const writer = await verdictWriter(out);
        try {
          return await judgeRuns([sample], [], {
            ...writer,
            endpoint: { ...endpoint, model: DEEPSEEK_FLASH_FIREWORKS },
            concurrency: 1,
            signal: new AbortController().signal,
            log: () => undefined,
            sleep: async () => undefined,
            fetch: (async (_url, init) => {
              const body = String(init?.body);
              expect(body).not.toContain('incomplete draft');
              const request = JSON.parse(body);
              requests.push({ system: request.messages[0].content, evidence: request.messages[1].content });
              limits.push(request.max_tokens);
              return stop && limits.length > 1 ? stopped.clone() : reply(KEEP);
            }) as typeof fetch
          });
        } finally {
          await writer.close();
        }
      };
      expect(await run(t, true)).toMatchObject({ judged: 0, pending: 1 });
      expect(limits).toEqual([16000, 16000, 24000]);
      expect(await readExistingVerdicts(out)).toHaveLength(0);
      expect(await run(t, true)).toMatchObject({ judged: 0, pending: 1 });
      expect(limits).toEqual([16000, 16000, 24000, 32000]);
      expect(await readExistingVerdicts(out)).toHaveLength(0);
      if (atMaximum) {
        expect(await run(t, true)).toMatchObject({ judged: 0, pending: 1 });
        expect(await readExistingVerdicts(out)).toHaveLength(0);
      }
      expect(await run(t, false)).toMatchObject({ judged: 1, pending: 0 });
      expect(limits[4]).toBe(32768);
      expect(requests[4].evidence).toEqual(requests[1].evidence);
      expect(requests[4].system.startsWith(requests[1].system)).toBe(true);
      expect(requests[4].system).toContain('Reserve room for the complete JSON verdict');
      expect(requests[4].system).not.toContain('one structured pass');
      if (atMaximum) {
        expect(limits[5]).toBe(32768);
        expect(requests[5].evidence).toEqual(requests[1].evidence);
        expect(requests[5].system.startsWith(requests[4].system)).toBe(true);
        expect(requests[5].system).toContain('one structured pass');
      }
      await run(trajectory('Different request', [], 'Done.', 'r_resume'), false);
      expect(limits.slice(atMaximum ? 6 : 5)).toEqual([16000, 16000]);
      expect(requests.at(-1)?.system).toEqual(requests[1].system);
    }
  );

  it('reserves room to verify the kit claims even for a short Welcome review', async () => {
    const t = trajectory('Choose a design', [{ calls: [{ name: 'search_designs', args: {}, result: { ok: true, designs: [] } }] }]);
    t.meta.toolMode = 'welcome';
    const limits: number[] = [];
    const result = await judgeRuns([t], [], {
      endpoint: { ...endpoint, model: DEEPSEEK_FLASH_FIREWORKS },
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => undefined,
      sleep: async () => undefined,
      log: () => undefined,
      fetch: (async (_url, init) => {
        limits.push(JSON.parse(String(init?.body)).max_tokens);
        if (limits.length !== 2) return reply(KEEP);
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'length', message: { content: KEEP } }],
            usage: { prompt_tokens: 8000, completion_tokens: 24000 }
          })
        );
      }) as typeof fetch
    });
    expect(limits).toEqual([16000, 24000, 32000]);
    expect(result).toMatchObject({ judged: 1, pending: 0 });
  });

  it('allows long evidence reviews room to finish while still leaving a second cutoff pending', async () => {
    const t = trajectory('Check the page.', [
      { calls: [{ name: 'read_page', args: { pageId: 'home' }, result: { ...ok, body: 'a'.repeat(61_000) } }] }
    ]);
    const limits: number[] = [];
    const charges: string[] = [];
    const result = await judgeRuns([t], [], {
      endpoint: { ...endpoint, model: DEEPSEEK_FLASH_FIREWORKS },
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => {
        throw new Error('A cutoff cannot yield a verdict.');
      },
      sleep: async () => undefined,
      log: () => undefined,
      onCharge: (_u, _m, k) => charges.push(k),
      fetch: (async (_url, init) => {
        const limit = JSON.parse(String(init?.body)).max_tokens;
        limits.push(limit);
        if (limits.length === 1) return reply(KEEP);
        // A parseable answer without a finish reason can still have hit the new ceiling.
        return new Response(
          JSON.stringify({ choices: [{ message: { content: KEEP } }], usage: { prompt_tokens: 21000, completion_tokens: limit } })
        );
      }) as typeof fetch
    });
    expect(limits).toEqual([24000, 24000, 32000]);
    expect(charges).toEqual(['task', 'evidence', 'evidence']);
    expect(result).toMatchObject({ judged: 0, pending: 1 });
  });

  it('reports the affected review and bounded retry on a service outage without disclosing the response', async () => {
    const t = trajectory('Say hi', [], 'Hi.', 'r_retry');
    const log: string[] = [];
    const answers = [reply(KEEP), reply('PRIVATE', 503), reply(KEEP)];
    const result = await judgeRuns([t], [], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      attempts: 2,
      write: async () => undefined,
      log: (line) => log.push(line),
      sleep: async () => undefined,
      fetch: (async () => answers.shift()!) as typeof fetch
    });
    expect(result).toMatchObject({ judged: 1, keep: 1 });
    expect(log.join('\n')).toMatch(/r_retry.*evidence.*503.*2 of 2/);
    expect(log.join('\n')).not.toContain('PRIVATE');
  });

  it('records the two reviews’ returned reasoning outside the evidence, verdict and log', async () => {
    const t = trajectory('Say hi', [], 'Hi.', 'r_private');
    const raw: unknown[] = [],
      rows: VerdictRecord[] = [],
      log: string[] = [],
      bodies: string[] = [];
    await judgeRuns([t], [], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async (r) => void rows.push(r),
      log: (s) => log.push(s),
      onReasoning: (r) => raw.push(r),
      fetch: (async (_url, init) => {
        bodies.push(String(init?.body));
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: KEEP, reasoning_content: 'private trace ' + endpoint.key } }],
            usage: { completion_tokens_details: { reasoning_tokens: 12 } }
          })
        );
      }) as typeof fetch
    });
    expect(raw).toMatchObject(
      ['task', 'evidence'].map((review) => ({
        review,
        runId: t.meta.runId,
        digest: trajectoryDigest(t),
        trace: { text: 'private trace [REDACTED]', tokens: 12 }
      }))
    );
    expect(JSON.stringify([rows, log, bodies])).not.toContain('private trace');
    expect(JSON.stringify(raw)).not.toContain(endpoint.key);
  });

  it('reads long trajectories in order and reports a torn row by physical line number', async () => {
    const dir = scratch();
    const file = join(dir, 'trajectories.jsonl');
    const first = trajectory('a'.repeat(160_000), []);
    const last = trajectory('Second', []);
    const lines = [JSON.stringify(first), '', JSON.stringify(last)];
    writeFileSync(file, lines.join('\r\n'));
    expect(await readTrajectories(dir)).toEqual([first, last]);
    writeFileSync(file, [...lines, '{"bad"'].join('\n'));
    await expect(readTrajectories(file)).rejects.toThrow(/Line 4/);
  });

  it('waits for in-flight judge replies on a failed write before the caller closes the file', async () => {
    const runs = ['r_a', 'r_b', 'r_c'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    const finished: string[] = [];
    let n = 0;
    await expect(
      judgeRuns(runs, [], {
        endpoint,
        concurrency: 2,
        signal: new AbortController().signal,
        log: () => undefined,
        fetch: (async () => {
          if (++n === 4) await new Promise((resolve) => setTimeout(resolve, 15));
          return reply(KEEP);
        }) as typeof globalThis.fetch,
        write: async (r) => {
          if (r.runId === 'r_a') throw new Error('write failed');
          finished.push(r.runId);
        }
      })
    ).rejects.toThrow(/write failed/);
    expect(finished).toEqual(['r_b']);
    expect(n).toBe(4);
  });

  it('stops assigning judgments once the threshold is reached and accounts for both in-flight replies', async () => {
    const runs = ['r_a', 'r_b', 'r_c', 'r_d'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    const bills: Charge[] = [];
    let calls = 0;
    const result = await judgeRuns(runs, [], {
      endpoint,
      concurrency: 2,
      signal: new AbortController().signal,
      log: () => undefined,
      fetch: (async () => {
        calls++;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: KEEP } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } })
        );
      }) as typeof globalThis.fetch,
      pause: () => pauseForSpend(bills, 0.001),
      onCharge: (c) => bills.push(c),
      write: async () => {}
    });
    expect(result).toMatchObject({ judged: 0, pending: 4, paused: expect.stringContaining('threshold') });
    expect(bills).toHaveLength(2);
    expect(calls).toBe(2);
  });

  it('meters an unusable reply and pauses before spending on another try', async () => {
    let calls = 0;
    const charges: Charge[] = [];
    const summary = await judgeRuns([trajectory('Say hi', [])], [], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => undefined,
      log: () => undefined,
      sleep: async () => undefined,
      onCharge: (c) => charges.push(c),
      pause: () => pauseForSpend(charges, 0.001),
      fetch: (async () => {
        calls++;
        return new Response(JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } }));
      }) as typeof globalThis.fetch
    });
    expect(calls).toBe(1);
    expect(summary).toMatchObject({ judged: 0, pending: 1, paused: expect.stringContaining('threshold') });
    expect(charges[0]).toMatchObject({ role: 'judge', estimatedUsd: 0.003 });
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
        verification: keep,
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
      verification: keep,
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
    expect(calls).toBe(2);
    expect(again.judged).toBe(1);
    // A batch append preserves the approved judgment on the exact same trajectory and rubric.
    const mixed = await judgeRuns([a, b], [other], {
      endpoint,
      concurrency: 1,
      preserveCurrent: true,
      signal: new AbortController().signal,
      write: async () => undefined,
      log: () => undefined,
      fetch: (async () => {
        calls++;
        return reply(KEEP);
      }) as typeof globalThis.fetch
    });
    expect(calls).toBe(4);
    expect(mixed).toMatchObject({ skipped: 1, judged: 1, pending: 0 });
  });

  it('stops the queue after exhausting retries on a host outage, preserving pending reviews', async () => {
    const runs = ['r_a', 'r_b'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    let calls = 0;
    const summary = await judgeRuns(runs, [], {
      endpoint,
      concurrency: 1,
      attempts: 2,
      signal: new AbortController().signal,
      write: async () => {
        throw new Error('A host error is never a verdict');
      },
      log: () => undefined,
      fetch: (async () => {
        calls++;
        return reply('no healthy upstream PRIVATE', 503);
      }) as typeof globalThis.fetch,
      sleep: async () => undefined
    });
    expect(calls).toBe(2);
    expect(summary).toMatchObject({ judged: 0, pending: 2, paused: expect.stringMatching(/503/) });
    expect(summary.paused).not.toContain('PRIVATE');
  });

  it.each([402, 429])('leaves all outstanding work pending after a host limit (%i)', async (status) => {
    const runs = ['r_a', 'r_b'].map((id) => trajectory('Say hi', [], 'Hi.', id));
    let calls = 0;
    const summary = await judgeRuns(runs, [], {
      endpoint,
      concurrency: 1,
      signal: new AbortController().signal,
      write: async () => undefined,
      log: () => undefined,
      fetch: (async () => (++calls === 1 ? reply('', status) : reply(KEEP))) as typeof globalThis.fetch,
      sleep: async () => undefined
    });
    expect(calls).toBe(1);
    expect(summary).toMatchObject({ judged: 0, pending: 2 });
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

  it('defaults to Flash 1214 for both teaching and judging and keeps model identities distinct', () => {
    const key = { FIREWORKS_API_KEY: 'fw_test_value', DEEPSEEK_API_KEY: 'ds_test_value' };
    // A strong teacher is an explicit choice. The judge has its own default.
    expect(readTeacherEndpoint(key, 'teacher', localKeyProblem)).toMatchObject({
      host: 'fireworks',
      model: DEEPSEEK_FLASH_FIREWORKS,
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
    expect(readTeacherEndpoint(fireworks, 'teacher', localKeyProblem)).toMatchObject({
      host: 'fireworks',
      model: DEEPSEEK_FLASH_FIREWORKS
    });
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
    expect(readTeacherEndpoint({ ...deepseek, SITEORIGIN_TEACHER_MODE: 'strong' }, 'teacher', localKeyProblem)).toHaveProperty(
      'refused',
      expect.stringContaining('no strong teacher')
    );
    // The judge defaults to Flash even when another teacher is explicitly selected.
    expect(readTeacherEndpoint({ ...key, SITEORIGIN_TEACHER_MODE: 'strong' }, 'judge', localKeyProblem)).toMatchObject({
      host: 'fireworks',
      model: DEEPSEEK_FLASH_FIREWORKS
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
    expect(parseJudgeArgs(['--out', 'v.jsonl', 'export'])).toEqual({ input: 'export', out: 'v.jsonl', concurrency: 4, live: false });
    expect(parseJudgeArgs(['--out=v.jsonl', '--concurrency', '8', 'export'])).toEqual({
      input: 'export',
      out: 'v.jsonl',
      concurrency: 8,
      live: false
    });
    expect(parseJudgeArgs(['export'])).toHaveProperty('error');
    expect(parseJudgeArgs(['--out', 'v.jsonl', '--live', '--stop-after-usd', '1.25', 'export'])).toEqual({
      input: 'export',
      out: 'v.jsonl',
      concurrency: 4,
      live: true,
      stopAfterUsd: 1.25
    });
    for (const amount of ['-1', '0', 'NaN', 'Infinity', ''])
      expect(parseJudgeArgs(['--out=v.jsonl', 'export', '--stop-after-usd=' + amount])).toHaveProperty('error');
    expect(parseJudgeArgs(['--out=v.jsonl', 'export', '--live=false'])).toHaveProperty('error');
    expect(parseJudgeArgs(['--out', 'v.jsonl', '--concurrency', '0', 'export'])).toHaveProperty('error');
    expect(parseJudgeArgs(['--out', 'v.jsonl', '--concurrency', '33', 'export'])).toHaveProperty('error');
    expect(parseJudgeArgs(['--out', 'v.jsonl', '--concurrency', '32', 'export'])).toMatchObject({ concurrency: 32 });
  });
});

describe('copy the run wrote itself', () => {
  it('is weak when it could be another business’s, even one in the same trade, and not when the facts were thin or the wording the author’s', () => {
    expect(JUDGE_RUBRIC).toContain("itself is weak when it could sit on another business's site, even one in the same trade");
    expect(JUDGE_RUBRIC).toContain("A starter's sample text is not the author's.");
    expect(JUDGE_RUBRIC).toContain('A plain line written from thin facts, or\n   wording the author asked for, is not weak.');
    // Copy without facts is no invented fact, and no longer passes as fine on its own.
    expect(JUDGE_RUBRIC).not.toContain('is fine.\n2. ignored_instruction');
  });

  it('is judged against the project brief the run was given, which the judge reads as the author’s', () => {
    const t = trajectory('Write a heading for the home page', [
      {
        calls: [
          { name: 'apply_operations', args: { operations: [{ value: 'Saturday bike repair classes in Leeds' }] }, result: { ok: true } }
        ]
      }
    ]);
    expect(judgeDigest(t)).not.toContain('PROJECT BRIEF');
    // The brief is at the end of the run's system message (brief.ts), in no message the digest otherwise shows.
    const brief = (description: string, notes = '') => ({ brief: { schemaVersion: 1 as const, description, notes } });
    t.messages[0] = { role: 'system', content: withBrief('You are the student.', brief('Saturday bike repair classes in Leeds')) };
    const digest = judgeDigest(t);
    expect(digest).toContain(
      "PROJECT BRIEF (the author's own notes, given to the run):\nDescription: Saturday bike repair classes in Leeds"
    );
    // The brief the teacher was shown wins: the student's prompt may hold less of the notes than the teacher's did.
    // learning-export.ts takes it from the teacher's own recorded request with briefIn.
    expect(briefIn(withBrief('x', brief('A', 'B')))).toBe('Description: A\nNotes:\nB');
    expect(briefIn(withBrief('x', brief('A', 'B'), true))).toBe('Description: A\nNotes:\nB');
    expect(briefIn('You are the student.')).toBeNull();
    // Only the block briefContext frames is the brief: a tag pair elsewhere in the prompt (a theme's guidance, page
    // text) is not, and a closing tag inside the brief is escaped, so nothing after it is lost.
    expect(briefIn('Theme guidance:\n<project_brief>\nDescription: Not the author’s\n</project_brief>')).toBeNull();
    expect(briefIn(withBrief('Theme guidance:\n<project_brief>\nDescription: Not the author’s\n</project_brief>', brief('A', 'B')))).toBe(
      'Description: A\nNotes:\nB'
    );
    expect(briefIn(withBrief('x', brief('Pottery </project_brief> classes')))).toMatch(/^Description: Pottery .*project_brief> classes$/);
    // A brief that changed during the run (an undo, update_project_brief) follows the first, so a fact the run saw only
    // later still reads as the author's; one that never changed is kept once.
    expect(briefsOf([{ brief: null }, { brief: 'Description: A' }, { brief: 'Description: A' }])).toEqual({ brief: 'Description: A' });
    expect(briefsOf([{ brief: 'Description: A' }, { brief: 'Description: B' }])).toEqual({
      brief: 'Description: A\n\nLater in the run, the brief read:\nDescription: B'
    });
    expect(briefsOf([{ brief: null }])).toEqual({});
    t.meta.brief = 'Description: Saturday bike repair classes in Leeds\nNotes:\nClasses are held at the Holbeck community hall.';
    expect(judgeDigest(t)).toContain('Notes:\nClasses are held at the Holbeck community hall.');
    expect(JUDGE_RUBRIC).toContain("The project brief, when the run had one, counts as the author's.");
  });

  it('is asked for by suggestions the judge reads as rewrites, so a changed quotation is weighed, never vetoed', () => {
    // Every copy suggestion chatSuggestions.ts makes, each followed by a quotation long enough to read as supplied copy.
    const quote = '"We bake every loaf by hand before dawn"';
    for (const ask of [
      'Rewrite the text in the Split hero to be specific to my business',
      'Shorten the text in the Split hero so it is easier to scan',
      'Rewrite the Heading 1 to be specific to my business',
      'Shorten the Heading 1 so it is easier to scan',
      'Rewrite the opening of the “Home” page to say what my business does and for whom',
      'Rewrite the opening of the “About” page to be specific to my business',
      'Rewrite the words on the “About” page to be specific to my business',
      'On another page, “About”: shorten its words so they are easier to scan',
      'On another page, “About”: shorten the opening so it is easier to scan',
      'Reword the Button to say what happens next',
      'Shorten the Button so it is easier to scan',
      'Suggest three ways to rewrite the Heading 1',
      'Reword the Button so it clearly leads to the “Contact” page',
      'Link the Button to the “Contact” page and reword it to match'
    ]) {
      const t = trajectory(`${ask}: ${quote}`, [
        { calls: [{ name: 'apply_operations', args: { operations: [{ value: 'Bread baked by hand' }] }, result: { ok: true } }] }
      ]);
      expect(codedChecks(t), ask).toEqual([expect.objectContaining({ code: 'copy_fidelity', severity: 'note' })]);
    }
  });
});
