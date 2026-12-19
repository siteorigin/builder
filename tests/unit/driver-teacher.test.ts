// Teacher capture through the test driver (#4921): a session is recorded in teacher mode only when its caller asks for
// it in the session's options, with a folder closing never removes; every other session's app gets neither the learning
// variables nor the teacher switch, whatever the driver's own environment sets.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { matchWelcomeCards, observedProject, welcomeLimit } from '../driver/welcome.ts';
import { parseLearningLabels } from '../../src/main/learning';
import type { Failure, Reply } from '../driver/protocol.ts';
import { Session, TEACHER_ENV_PASSED, TEACHER_TARGET, checkTeacherDir, isInside, parseTeacher, sessionLaunch } from '../driver/session.ts';
import type { SessionPaths, StartPhase, TeacherCapture } from '../driver/session.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'driver-teacher-')));
it('checks project identity and folder state on a recorded Welcome card', () => {
  const item = { dir: 'fixture', id: 'project', name: 'One', description: '' };
  expect(observedProject([item], item)).toBe(item);
  for (const wrong of [{ dir: 'other' }, { name: 'Two' }, { missing: true }])
    expect(() => observedProject([item], { ...item, ...wrong })).toThrow(/outside/);
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A checkout with a built app that is never launched: enough for a session to start making its folders. */
const appRoot = join(scratch, 'app');
mkdirSync(join(appRoot, 'out', 'main'), { recursive: true });
mkdirSync(join(appRoot, 'out', 'renderer'), { recursive: true });
writeFileSync(join(appRoot, 'out', 'main', 'index.js'), '// main');
writeFileSync(join(appRoot, 'out', 'renderer', 'index.html'), '<!doctype html>');
writeFileSync(join(appRoot, 'package.json'), '{"version":"9.9.9"}');

let n = 0;
const req = (op: string, extra: Record<string, unknown> = {}) => ({ v: 1, id: `t${++n}`, op, ...extra });
const err = (r: Reply): Failure => {
  if (r.ok) throw new Error(`${r.op} succeeded`);
  return r;
};

const paths: SessionPaths = {
  root: '/r',
  profile: '/r/profile',
  workspace: '/r/workspace',
  projects: '/r/workspace/SiteOrigin',
  imports: '/r/imports',
  exports: '/r/exports',
  home: '/r/home',
  tmp: '/r/tmp',
  artifacts: '/r/artifacts'
};

/** A driver started from a shell that exports every learning variable, as a person recording their own chats would. */
const ambient = {
  PATH: '/bin',
  SITEORIGIN_LEARNING: '1',
  SITEORIGIN_LEARNING_DIR: '/Users/me/learning',
  SITEORIGIN_LEARNING_LABELS: 'experiment=mine'
};

const LEARNING_VARS = ['SITEORIGIN_LEARNING', 'SITEORIGIN_LEARNING_DIR', 'SITEORIGIN_LEARNING_LABELS'];

describe('launching a session', () => {
  it('records nothing unless the session asks for teacher mode, whatever the driver’s environment sets', () => {
    for (const teacher of [undefined, null])
      for (const headed of [false, true]) {
        const { env, args } = sessionLaunch(paths, { base: ambient, teacher, headed, labels: { 'driver-session': 's-1' } });
        for (const name of LEARNING_VARS) expect(env[name]).toBeUndefined();
        expect(args).toEqual(['--user-data-dir=/r/profile']);
        expect(env[headed ? 'SITEORIGIN_HEADED' : 'SITEORIGIN_HEADLESS']).toBe('1');
        expect(env[headed ? 'SITEORIGIN_HEADLESS' : 'SITEORIGIN_HEADED']).toBeUndefined();
      }
  });

  it('asks for teacher mode with the switch, learning mode on, its folder and the labels together, in its own profile', () => {
    const { env, args } = sessionLaunch(paths, {
      base: ambient,
      teacher: { dir: '/data/teacher/run-1', labels: { experiment: 'teacher-v1' } },
      labels: { 'driver-session': 's-1', fixture: 'business-v1', provider: 'openai' }
    });
    expect(TEACHER_TARGET).toBe('siteorigin');
    expect(args).toEqual(['--user-data-dir=/r/profile', '--learning-teacher=siteorigin']);
    expect(env).toMatchObject({
      SITEORIGIN_LEARNING: '1',
      SITEORIGIN_LEARNING_DIR: '/data/teacher/run-1',
      SITEORIGIN_LEARNING_LABELS: 'experiment=teacher-v1,driver-session=s-1,fixture=business-v1,provider=openai',
      // Still the session's own profile, Documents and home, headless, with no provider key from the environment.
      SITEORIGIN_USER_DATA: '/r/profile',
      SITEORIGIN_DOCUMENTS: '/r/workspace',
      HOME: '/r/home',
      SITEORIGIN_HEADLESS: '1',
      OPENAI_API_KEY: ''
    });
  });
});

describe("a teacher session's open model (#4919)", () => {
  const keyed = {
    ...ambient,
    FIREWORKS_API_KEY: 'fw-secret',
    TOGETHER_API_KEY: 'tg-secret',
    DEEPSEEK_API_KEY: 'ds-secret',
    SITEORIGIN_TEACHER_API_KEY: 'own-secret',
    SITEORIGIN_TEACHER_MODEL: 'accounts/fireworks/models/kimi-k3p1-pro',
    SITEORIGIN_TEACHER_NOTE: 'An ambient note'
  };
  const teacher = { dir: '/data/t' };

  it('passes the separate adviser key only to an explicit live frontier budget and redacts it', () => {
    const base = { ...keyed, SITEORIGIN_DRIVER_LIVE: '1', OPENAI_API_KEY: 'astra-secret', SITEORIGIN_FRONTIER_API_KEY: 'ambient-secret' };
    const capture = { ...teacher, frontier: 'low' as const };
    const on = sessionLaunch(paths, { teacher: parseTeacher(capture), base });
    expect(on.env.SITEORIGIN_FRONTIER_API_KEY).toBe('astra-secret');
    expect(on.keys).toContain('astra-secret');
    expect(on.env.OPENAI_API_KEY).toBe('');
    for (const off of [
      sessionLaunch(paths, { teacher, base }),
      sessionLaunch(paths, { teacher: capture, base: { ...base, SITEORIGIN_DRIVER_LIVE: '' } })
    ]) {
      expect(off.env.SITEORIGIN_FRONTIER_API_KEY).toBeUndefined();
      expect(off.keys).not.toContain('astra-secret');
    }
  });

  it('passes the teacher and its key to the app only with the live opt-in, and names the key as a secret', () => {
    const off = sessionLaunch(paths, { teacher, base: keyed });
    for (const name of TEACHER_ENV_PASSED) expect(off.env[name] || undefined, name).toBeUndefined();
    expect(off.keys).toEqual([]);
    const on = sessionLaunch(paths, { teacher, base: { ...keyed, SITEORIGIN_DRIVER_LIVE: '1' } });
    expect(on.env).toMatchObject({
      FIREWORKS_API_KEY: 'fw-secret',
      TOGETHER_API_KEY: 'tg-secret',
      DEEPSEEK_API_KEY: 'ds-secret',
      SITEORIGIN_TEACHER_API_KEY: 'own-secret',
      SITEORIGIN_TEACHER_MODEL: 'accounts/fireworks/models/kimi-k3p1-pro'
    });
    expect(on.keys.sort()).toEqual(['ds-secret', 'fw-secret', 'own-secret', 'tg-secret']);
    // A note is the session's alone, never one the driver's shell exports.
    expect(on.env.SITEORIGIN_TEACHER_NOTE).toBeUndefined();
  });

  it('never passes them to a session that is not a teacher one', () => {
    const { env, keys } = sessionLaunch(paths, { base: { ...keyed, SITEORIGIN_DRIVER_LIVE: '1' } });
    for (const name of [...TEACHER_ENV_PASSED, 'SITEORIGIN_TEACHER_NOTE']) expect(env[name] || undefined, name).toBeUndefined();
    expect(keys).toEqual([]);
  });

  it("gives the teacher a session's note, checked, and nothing for a blank one", () => {
    const noted = parseTeacher({ ...teacher, note: '  Use the supplied copy word for word.  ' });
    expect(sessionLaunch(paths, { teacher: noted, base: ambient }).env.SITEORIGIN_TEACHER_NOTE).toBe(
      'Use the supplied copy word for word.'
    );
    expect(
      sessionLaunch(paths, { teacher: parseTeacher({ ...teacher, note: '  ' }), base: ambient }).env.SITEORIGIN_TEACHER_NOTE
    ).toBeUndefined();
    expect(() => parseTeacher({ ...teacher, note: 'x'.repeat(2001) })).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
    expect(parseTeacher({ ...teacher, note: 'x'.repeat(2000) }).note).toHaveLength(2000);
  });

  it('records the hosted model with frontier access only when the session asks, never from the shell', () => {
    const on = sessionLaunch(paths, { teacher: parseTeacher({ ...teacher, frontier: 'high' }), base: ambient });
    expect(on.env.SITEORIGIN_TEACHER_FRONTIER).toBe('high');
    expect(
      sessionLaunch(paths, { teacher: parseTeacher({ ...teacher, frontier: 'low' }), base: ambient }).env.SITEORIGIN_TEACHER_FRONTIER
    ).toBe('low');
    // A shell that exports it passes nothing on: the session's own option alone asks for it.
    const shell = { ...ambient, SITEORIGIN_DRIVER_LIVE: '1', SITEORIGIN_TEACHER_FRONTIER: 'high' };
    expect(sessionLaunch(paths, { teacher: parseTeacher(teacher), base: shell }).env.SITEORIGIN_TEACHER_FRONTIER).toBeUndefined();
    expect(sessionLaunch(paths, { teacher: parseTeacher({ ...teacher }), base: shell }).env.SITEORIGIN_TEACHER_FRONTIER).toBeUndefined();
    // Only the hosted model has it.
    for (const target of ['local-2b', 'local-0.8b', 'local-4b'] as const)
      expect(() => parseTeacher({ ...teacher, target, frontier: 'low' }), target).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
    expect(() => parseTeacher({ ...teacher, frontier: true as never })).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });

  it('teaches in the mode the session chooses, and in no mode it does not know', () => {
    expect(sessionLaunch(paths, { teacher: parseTeacher({ ...teacher, mode: 'fast' }), base: ambient }).env.SITEORIGIN_TEACHER_MODE).toBe(
      'fast'
    );
    expect(sessionLaunch(paths, { teacher: parseTeacher(teacher), base: ambient }).env.SITEORIGIN_TEACHER_MODE).toBeUndefined();
    expect(sessionLaunch(paths, { teacher: parseTeacher({ ...teacher, mode: 'strong' }), base: ambient }).env.SITEORIGIN_TEACHER_MODE).toBe(
      'strong'
    );
    // With the live opt-in, the driver's own mode is passed on unless the session names one; the app refuses a bad one.
    const live = { ...ambient, SITEORIGIN_DRIVER_LIVE: '1', SITEORIGIN_TEACHER_MODE: 'fast' };
    expect(sessionLaunch(paths, { teacher: parseTeacher(teacher), base: live }).env.SITEORIGIN_TEACHER_MODE).toBe('fast');
    expect(sessionLaunch(paths, { teacher: parseTeacher({ ...teacher, mode: 'strong' }), base: live }).env.SITEORIGIN_TEACHER_MODE).toBe(
      'strong'
    );
    expect(() => parseTeacher({ ...teacher, mode: 'quick' as never })).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });
});

describe('a teacher capture', () => {
  it.each(['local-0.8b', 'local-2b', 'local-4b'] as const)(
    'passes the %s student through to the app in the launch arguments alone',
    (target) => {
      const teacher = parseTeacher({ target, dir: '/data/t' });
      const { args, env } = sessionLaunch(paths, { teacher, base: ambient });
      expect(args).toEqual(['--user-data-dir=/r/profile', '--learning-teacher=' + target]);
      expect(Object.values(env)).not.toContain(target);
      expect(() => parseTeacher({ target: 'unknown' as never, dir: '/data/t' })).toThrow(/teacher.target/);
    }
  );
  it('takes an absolute folder and labels the app reads back whole', () => {
    expect(parseTeacher({ dir: '/data/t/../teacher', labels: { experiment: ' v1 ' } })).toEqual({
      dir: resolve('/data/teacher'),
      labels: { experiment: 'v1' }
    });
    for (const bad of [
      { dir: 'relative/teacher' },
      { dir: '' },
      { dir: '/data/t', labels: { 'a,b': 'x' } },
      { dir: '/data/t', labels: { 'a=b': 'x' } },
      { dir: '/data/t', labels: { note: 'one, two' } },
      { dir: '/data/t', labels: { ' ': 'x' } },
      { dir: '/data/t', labels: { 'driver-session': 'mine' } },
      { dir: '/data/t', labels: { model: 'mine' } },
      { dir: '/data/t', labels: { ' model ': 'mine' } },
      { dir: '/data/t', labels: { experiment: 'one', ' experiment ': 'two' } },
      // The app trims the folder it is given: one with a space around it would be another folder than the one checked.
      { dir: '/data/t ' },
      { dir: '/data/t /' },
      { dir: '/data/t\0x' },
      { dir: '/data/t', labels: { note: 'a\0b' } },
      { dir: ' /data/t' }
    ] as TeacherCapture[])
      expect(() => parseTeacher(bad), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });

  it('writes its labels so the app reads back each one as it was given', () => {
    // An own `__proto__` key, as JSON makes it (a literal one would set the prototype instead).
    const given = JSON.parse('{"experiment":"v1","prompt":"a=b","__proto__":"kept"}') as Record<string, string>;
    const teacher = parseTeacher({ dir: '/data/t', labels: given });
    const { env } = sessionLaunch(paths, { teacher, labels: { 'driver-session': 's-1', model: 'gpt-x' } });
    const { labels, problems } = parseLearningLabels(env.SITEORIGIN_LEARNING_LABELS);
    expect(problems).toEqual([]);
    expect(Object.entries(labels)).toEqual([
      ['experiment', 'v1'],
      ['prompt', 'a=b'],
      ['__proto__', 'kept'],
      ['driver-session', 's-1'],
      ['model', 'gpt-x']
    ]);
  });

  it('refuses a folder closing the session would remove, by any path to it', async () => {
    const root = mkdtempSync(join(scratch, 'root-'));
    const artifacts = mkdtempSync(join(scratch, 'artifacts-'));
    const owned = { root, artifacts };
    const link = join(scratch, `link-${n++}`);
    symlinkSync(root, link);
    const safe = mkdtempSync(join(scratch, 'safe-'));
    const safeLink = join(scratch, `safe-link-${n++}`);
    symlinkSync(safe, safeLink);
    const dangling = join(scratch, `dangling-${n++}`);
    symlinkSync(join(scratch, 'nowhere', 'at-all'), dangling);
    for (const dir of [
      root,
      join(root, 'teacher'),
      join(artifacts, 'deep', 'teacher'),
      join(link, 'teacher'),
      join(dangling, 'teacher'),
      join(artifacts, '..records'),
      // A name ending in a space, which the app would trim into the artifacts folder.
      `${artifacts} `
    ])
      await expect(checkTeacherDir(dir, owned), dir).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    // Beside them, or holding them (closing removes only what the session made), a folder of the caller's stays.
    for (const [dir, real] of [
      [join(scratch, 'teacher-run'), join(scratch, 'teacher-run')],
      [join(scratch, 'kept', 'not-made-yet'), join(scratch, 'kept', 'not-made-yet')],
      [join(scratch, '..records'), join(scratch, '..records')],
      [scratch, scratch],
      // Through a link to a folder of the caller's, the app is given where the link leads.
      [join(safeLink, 'teacher'), join(safe, 'teacher')],
      // A name that starts with a backslash is a name like any other where it is allowed (not on Windows).
      ...(process.platform === 'win32' ? [] : [[join(scratch, '\\recordings'), join(scratch, '\\recordings')]])
    ])
      await expect(checkTeacherDir(dir, owned), dir).resolves.toBe(real);
  });

  it('tells a folder named with two dots from the folder above', () => {
    expect(isInside('/r/artifacts', '/r/artifacts/..records')).toBe(true);
    expect(isInside('/r/artifacts', '/r/..records')).toBe(false);
    expect(isInside('/r/artifacts', '/r')).toBe(false);
    expect(isInside('/r/artifacts', '/r/artifacts')).toBe(true);
  });
});

describe('a teacher session starting', () => {
  /** A session asking for teacher mode whose start stops at `phase` until released, in a parent folder of its own. */
  function teacherSession(dir: string, phase: StartPhase = 'provider') {
    const parentDir = mkdtempSync(join(scratch, 'parent-'));
    let reached!: () => void;
    const atPhase = new Promise<void>((r) => (reached = r));
    const held = new Promise<void>(() => undefined);
    const session = new Session({
      appRoot,
      parentDir,
      teacher: { dir },
      hooks: { phase: (p) => (p === phase ? (reached(), held) : undefined) }
    });
    return { session, parentDir, atPhase };
  }

  it('refuses a relative folder before it makes anything', async () => {
    const { session, parentDir } = teacherSession('teacher');
    const r = err(await session.call(req('session.start', { args: { keepArtifacts: 'never' } })));
    expect(r.error.code).toBe('BAD_REQUEST');
    expect(session.paths).toBeNull();
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('refuses a folder inside the artifacts it would remove, and removes only what it made', async () => {
    const callerDir = mkdtempSync(join(scratch, 'caller-'));
    writeFileSync(join(callerDir, 'sentinel.txt'), 'the caller’s');
    // The session's artifacts go in a child of the caller's folder named for it; a link there points into it.
    const into = join(scratch, `into-${n++}`);
    const { session, parentDir } = teacherSession(join(into, 'teacher'));
    symlinkSync(join(callerDir, session.id), into);
    const r = err(await session.call(req('session.start', { args: { artifactsDir: callerDir, keepArtifacts: 'never' } })));
    expect(r.error).toMatchObject({ code: 'BAD_REQUEST', details: { phase: 'root', sessionState: 'closed' } });
    expect(readdirSync(parentDir)).toEqual([]);
    expect(readdirSync(callerDir)).toEqual(['sentinel.txt']);
  });

  it('starts with a folder of its own, which it leaves to the app to make', async () => {
    const dir = join(scratch, `teacher-${n++}`);
    const { session, atPhase } = teacherSession(dir);
    const starting = session.call(req('session.start', { args: { keepArtifacts: 'never' } }));
    await atPhase;
    expect(session.state).toBe('starting');
    await session.call(req('session.close'));
    await starting;
    expect(existsSync(dir)).toBe(false);
  });
});

describe('Welcome attempt reporting', () => {
  it('compares the actual theme and kit pair even when two cards have identical titles', () => {
    const picks = ['foundation', 'harbor'].map((themeId) => ({ themeId, kitId: 'studio', kitName: 'Studio' }));
    const cards = picks.map(({ themeId, kitId, kitName }) => ({ id: themeId + '/' + kitId, name: kitName }));
    expect(matchWelcomeCards([], [])).toBe(true);
    expect(matchWelcomeCards([], cards)).toBe(false);
    expect(matchWelcomeCards(picks, cards)).toBe(true);
    expect(matchWelcomeCards(picks, [...cards].reverse())).toBe(false);
    expect(matchWelcomeCards(picks, cards.slice(1))).toBe(false);
    expect(matchWelcomeCards(picks, [cards[0], { ...cards[1], name: 'Other' }])).toBe(false);
  });
  it('reports a model exhausting the comparison budget as a failed attempt with evidence, and keeps provider errors fatal', () => {
    const failed = { type: 'failed' as const, sequence: 3, runId: 'run', error: { code: 'limit' as const, message: 'No steps left.' } };
    expect(welcomeLimit(failed, 'teacher')).toEqual({ model: 'teacher', recommendations: [], error: 'No steps left.' });
    expect(welcomeLimit(failed, undefined)).toBeUndefined();
    expect(welcomeLimit({ ...failed, error: { code: 'model', message: 'Host unavailable' } }, 'teacher')).toBeUndefined();
  });
});
