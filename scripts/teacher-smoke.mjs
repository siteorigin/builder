// The teacher capture smoke (#4921): one short chat in teacher mode (#4919, docs/learning-mode.md) through the test
// driver's Session, headless, in an isolated profile and project, and a check of the recording it leaves behind.
//
// The session starts the business-v1 fixture with teacher mode asked for in its options and a recordings folder of the
// run's own, outside the session's run folder and every project. It opens the AI panel, asks one question in Ask mode,
// waits for the run's terminal outcome through assistant.wait, and closes the session, which quits the app (its quit
// writes learning mode's last records) and removes the run folder. Then it reads the recordings folder: one JSONL file
// for the conversation, outside the project, whose `header` names the teacher target and the session, whose `request`
// lines are the run's, and whose last line is the run's `outcome`, with the status the chat showed.
//
// Only an open model teaches (@shared/teacher-endpoints): Kimi K3.1 Pro on Fireworks (strong) or DeepSeek V4.1 Flash 1214 on Fireworks (fast) unless SITEORIGIN_TEACHER_BASE_URL
// and SITEORIGIN_TEACHER_MODEL name another that is listed. Its request must carry the student's system message and the
// `teacher` block naming it. That needs a real provider, which costs money, so this is never part of `npm test` or
// `npm run test:e2e`: run it on purpose, after `npm run build`, with the key and the driver's live opt-in:
//
//   SITEORIGIN_DRIVER_LIVE=1 FIREWORKS_API_KEY=… npm run test:teacher-smoke
//   SITEORIGIN_DRIVER_LIVE=1 FIREWORKS_API_KEY=… npm run test:teacher-smoke -- --mode fast
//   npm run test:teacher-smoke -- --scripted     # free: a teacher launch given no key (no live opt-in) must send
//                                                # nothing and record no request, rather than ask another model
//
// The recordings are kept in .tmp/teacher-smoke/<run>/recordings/, with summary.json beside them; the session's own
// artifacts (artifacts/) are kept there too until the recording has been checked.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Session, TEACHER_TARGET } from '../tests/driver/session.ts';
import { isTeacherTarget, TEACHER_TARGETS, studentModel } from '../src/shared/ai-students.ts';
import { localKeyProblem } from '../src/shared/local.ts';
import { DEFAULT_TEACHER_MODE, readTeacherEndpoint, TEACHER_MODES } from '../src/shared/teacher-endpoints.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { values: opts } = parseArgs({
  options: {
    scripted: { type: 'boolean', default: false },
    target: { type: 'string', default: TEACHER_TARGET },
    // The caller's mode, for a live run; a scripted one checks the refusal and needs none.
    mode: {
      type: 'string',
      default: (!process.argv.includes('--scripted') && process.env.SITEORIGIN_TEACHER_MODE?.trim()) || DEFAULT_TEACHER_MODE
    },

    timeout: { type: 'string', default: '180' }
  }
});
const SCRIPTED = opts.scripted;
// A scripted smoke is free whatever the shell exports: without the live opt-in the session passes no teacher key on.
if (SCRIPTED) delete process.env.SITEORIGIN_DRIVER_LIVE;
if (!SCRIPTED && process.env.SITEORIGIN_DRIVER_LIVE !== '1')
  throw new Error('A live teacher smoke costs money: set SITEORIGIN_DRIVER_LIVE=1 and the teacher’s key, or pass --scripted.');
if (!SCRIPTED && !TEACHER_MODES.includes(opts.mode)) throw new Error(`Choose --mode from ${TEACHER_MODES.join(', ')}.`);
const TEACHER = readTeacherEndpoint({ ...process.env, SITEORIGIN_TEACHER_MODE: opts.mode }, 'teacher', localKeyProblem);
if (!SCRIPTED && 'refused' in TEACHER) throw new Error(`The teacher can't be used: ${TEACHER.refused}`);
if (!isTeacherTarget(opts.target)) throw new Error(`Choose --target from ${TEACHER_TARGETS.join(', ')}.`);
// How long the run may take once the session is ready, as the driver's live limit allows (LIVE_LIMITS: up to 900 s).
const TIMEOUT_S = Number(opts.timeout);
const TIMEOUT_MS = TIMEOUT_S * 1000;
if (!Number.isInteger(TIMEOUT_S) || TIMEOUT_S < 1 || TIMEOUT_S > 900)
  throw new Error('--timeout is a whole number of seconds from 1 to 900.');
const QUESTION = 'In one short sentence, what is this website about?';
const ANSWER = 'It is the website of a small interior design studio.';

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const PARENT = join(ROOT, '.tmp', 'teacher-smoke');
mkdirSync(PARENT, { recursive: true });
// A folder of each run's own, however close together two runs start.
const RUN = mkdtempSync(join(PARENT, `${stamp}${SCRIPTED ? '-scripted' : `-${TEACHER.host}`}-`));
const RECORDINGS = join(RUN, 'recordings');
const WORK = join(RUN, 'work');
// The session's artifacts (its replay record, the app's log), kept beside the recordings until they are checked.
const ARTIFACTS = join(RUN, 'artifacts');
mkdirSync(WORK, { recursive: true });

const step = (s) => console.log(`- ${s}`);
const session = new Session({
  parentDir: WORK,
  teacher: { dir: RECORDINGS, target: opts.target, ...(SCRIPTED ? {} : { mode: opts.mode }), labels: { experiment: 'teacher-smoke' } }
});
let n = 0;
const ok = async (op, args, extra = {}) => {
  const reply = await session.call({ v: 1, id: `r${++n}`, op, ...(args ? { args } : {}), ...extra });
  if (!reply.ok) throw new Error(`${op} ${JSON.stringify(args ?? {})}: ${reply.error.code} ${reply.error.message}`);
  return reply.result;
};
const find = async (role, name, extra = {}) => (await ok('ui.locate', { role, name, scope: 'editor', ...extra })).node;
const click = async (role, name, extra = {}) => ok('ui.click', { target: { ref: (await find(role, name, extra)).ref } });

/** The run the question started, found by its request after `after`. */
async function startedBy(after, text) {
  const until = Date.now() + 30_000;
  for (;;) {
    const s = (await ok('assistant.observe', { after })).entries.find((e) => e.type === 'run.started' && e.request.text === text);
    if (s) return s;
    if (Date.now() > until) throw new Error(`No run started for "${text}".`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

let wait = null;
let closed = null;
let failed = true;
try {
  step(`start: business-v1, teacher mode, ${SCRIPTED ? 'with no key' : `${TEACHER.model} on ${TEACHER.host}`}`);
  // The scripted model is the one Settings name: a teacher launch sends to its teacher whatever Settings name.
  await session.start({ fixture: 'business-v1', keepArtifacts: 'always', artifactsDir: ARTIFACTS }, { timeoutMs: 180_000 });
  await ok('assistant.script', { scenario: 'answer', params: { text: ANSWER } });

  step('ask one question from the AI panel, in Ask mode');
  // A project opens with the AI closed (#2964).
  await click('button', 'AI');
  await click('button', 'What your next message does: Edit');
  await click('menuitemradio', 'Ask', { exact: false });
  const box = await find('textbox', 'Message');
  await ok('ui.fill', { target: { ref: box.ref }, text: QUESTION });
  const at = (await ok('assistant.observe', {})).next;
  await ok('ui.press', { key: 'Enter' });

  if (SCRIPTED) {
    step('no run starts: the launch has no teacher to send to, and sends to no other model');
    await new Promise((r) => setTimeout(r, 5000));
    const entries = (await ok('assistant.observe', { after: at })).entries;
    assert.ok(!entries.some((e) => e.type === 'run.started'), 'nothing was sent');
  } else {
    const started = await startedBy(at, QUESTION);
    step('wait for the run to end');
    wait = await ok('assistant.wait', { runId: started.runId, after: at }, { timeoutMs: TIMEOUT_MS + 30_000 });
    assert.equal(wait.reason, 'terminal', `the run ended rather than asking: ${JSON.stringify(wait.run?.question ?? null)}`);
    // A run cut off after some text had arrived ends too, cancelled: only an answered question passes.
    assert.equal(wait.run.result?.status, 'no-changes', `the run answered: ${JSON.stringify(wait.run.result ?? null)}`);
    assert.ok(wait.run.text.trim(), 'the run answered');
    assert.notEqual(wait.run.text.trim(), ANSWER, 'the teacher answered, not the model Settings name');
  }
  failed = false;
} finally {
  step('close the session: the app quits and writes its last records');
  // A failure to close never hides the failure that led to it.
  closed = await session.close({ failed }).catch((e) => {
    if (failed) {
      console.error(`The session did not close cleanly either: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
    throw e;
  });
}

assert.equal(closed.ended, 'quit', 'the app quit on its own, so learning mode wrote its last records');
assert.ok(!existsSync(session.paths.root), 'the session removed its run folder');

if (SCRIPTED) {
  const recorded = existsSync(RECORDINGS)
    ? readdirSync(RECORDINGS)
        .filter((f) => f.endsWith('.jsonl'))
        .flatMap((f) => readFileSync(join(RECORDINGS, f), 'utf8').split('\n').filter(Boolean))
        .map((l) => JSON.parse(l))
    : [];
  assert.ok(!recorded.some((r) => r.type === 'request'), 'no request was recorded');
  writeFileSync(join(RUN, 'summary.json'), `${JSON.stringify({ mode: 'scripted', sent: 0 }, null, 2)}\n`);
  rmSync(ARTIFACTS, { recursive: true, force: true });
  console.log('PASS teacher smoke (scripted): a teacher launch with no key sent nothing and recorded no request.');
  process.exit(0);
}

step('read the recording');
const files = readdirSync(RECORDINGS).filter((f) => f.endsWith('.jsonl'));
assert.equal(files.length, 1, `one conversation, one file: ${files.join(', ')}`);
const file = realpathSync(join(RECORDINGS, files[0]));
/** Whether `path` is outside `folder`: a `..` part, never a name that starts with two dots. */
const outside = (folder, path) => {
  const rel = relative(folder, path);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
};
// Outside the session's run folder, which held its profile and every project it made, and outside any project at all.
assert.ok(outside(session.paths.root, file), `the recording is outside ${session.paths.root}`);
for (let at = dirname(file); at !== dirname(at); at = dirname(at))
  assert.ok(!existsSync(join(at, 'siteorigin.project.json')), `the recording is outside the project ${at}`);
const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
const records = lines.map((l, i) => {
  try {
    return JSON.parse(l);
  } catch {
    throw new Error(`Line ${i + 1} of ${file} is not JSON.`);
  }
});
const { runId, conversationId } = wait.run;
assert.ok(conversationId, 'the run names its conversation');

const header = records[0];
assert.equal(header.type, 'header', 'the file starts with its header');
assert.equal(header.conversationId, conversationId);
assert.equal(header.teacher, opts.target, 'the header names the model teacher mode teaches for');
assert.equal(header.continued, false);
assert.equal(header.labels['driver-session'], session.id, 'the header names the session');
assert.equal(header.labels.experiment, 'teacher-smoke');
assert.equal(header.labels.fixture, 'business-v1');
for (const r of records) assert.equal(r.conversationId, conversationId, `every record is the conversation's: ${r.type}`);

const user = records.find((r) => r.type === 'user' && r.runId === runId);
assert.ok(user, 'the question is recorded');
assert.equal(user.mode, 'ask');
assert.equal(user.message?.text, QUESTION);
assert.ok(typeof user.project === 'string' && !outside(session.paths.root, user.project), 'the question names the session’s project');
assert.ok(outside(user.project, file), `the recording is outside the project ${user.project}`);
const requests = records.filter((r) => r.type === 'request' && r.runId === runId && r.call === 'turn');
assert.ok(requests.length >= 1, "the run's requests are recorded");
assert.deepEqual(header.teacherEndpoint, { host: TEACHER.host, model: TEACHER.model }, 'the header names the open model that taught');
assert.ok(!readFileSync(file, 'utf8').includes(TEACHER.key), "the teacher's key is in no record");
for (const r of requests) {
  assert.equal(r.provider, 'local');
  assert.equal(r.model, TEACHER.model);
  assert.ok(typeof r.student?.system === 'string' && r.student.system.trim(), "the request carries the student's system message");
  assert.ok(typeof r.request?.system === 'string' && r.request.system !== r.student.system, 'the teacher was sent its own');
  assert.equal(r.teacher?.v, 6);
  assert.equal(r.teacher?.frontierAccess, false, 'a launch without frontier access offers no consult_frontier');
  assert.equal(r.teacher?.frontierLevel, null);
  assert.deepEqual(r.teacher?.endpoint, { host: TEACHER.host, model: TEACHER.model });
  assert.equal(r.teacher?.target, opts.target);
  assert.equal(r.teacher?.studentModel, studentModel(opts.target));
  assert.equal(r.teacher?.toolMode, 'ask');
  assert.equal(r.teacher?.focused, opts.target !== 'siteorigin');
  assert.match(r.teacher?.toolsDigest ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.ok(Array.isArray(r.student?.tools) && r.student.tools.length, "the request carries the student's tools");
  assert.match(r.student?.toolsDigest ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(
    r.student.tools.map((t) => t.name),
    r.request.tools.map((t) => t.name),
    'the student is offered the tools the teacher was'
  );
  for (const k of ['wordsOpenedGroups', 'branchGroups', 'viewGroups', 'requestedGroups', 'initialMenu'])
    assert.ok(Array.isArray(r.teacher?.[k]), `the teacher block records ${k}`);
  assert.deepEqual(r.teacher.wordsOpenedGroups, [], "a teacher's words open no group");
}
assert.ok(
  records.some((r) => r.type === 'response' && r.runId === runId && r.call === 'turn' && r.reply),
  "the model's answer is recorded"
);

const outcome = records.at(-1);
assert.equal(outcome.type, 'outcome', 'the last record is the outcome');
assert.equal(outcome.runId, runId);
assert.equal(outcome.status, wait.run.result.status, 'the outcome is the one the chat showed');

const summary = {
  mode: TEACHER.host,
  model: TEACHER.model,
  file: relative(ROOT, file),
  records: Object.fromEntries([...new Set(records.map((r) => r.type))].map((t) => [t, records.filter((r) => r.type === t).length])),
  requests: requests.length,
  outcome: outcome.status
};
writeFileSync(join(RUN, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
// Checked: the session's artifacts are no longer needed.
rmSync(ARTIFACTS, { recursive: true, force: true });
console.log(`PASS teacher smoke: ${summary.file}, ${requests.length} request(s), outcome ${summary.outcome}`);
