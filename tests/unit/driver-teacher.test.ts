// Teacher capture through the test driver (#4921): a session is recorded in teacher mode only when its caller asks for
// it in the session's options, with a folder closing never removes; every other session's app gets neither the learning
// variables nor the teacher switch, whatever the driver's own environment sets.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Failure, Reply } from '../driver/protocol.ts';
import { Session, TEACHER_TARGET, checkTeacherDir, parseTeacher, sessionLaunch } from '../driver/session.ts';
import type { SessionPaths, StartPhase } from '../driver/session.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'driver-teacher-')));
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
    for (const teacher of [undefined, null]) {
      const { env, args } = sessionLaunch(paths, { base: ambient, teacher, labels: { 'driver-session': 's-1' } });
      for (const name of LEARNING_VARS) expect(env[name]).toBeUndefined();
      expect(args).toEqual(['--user-data-dir=/r/profile']);
      expect(args.some((a) => a.startsWith('--learning-teacher'))).toBe(false);
      expect(env.SITEORIGIN_HEADLESS).toBe('1');
    }
  });

  it('asks for teacher mode with the switch, learning mode on, its folder and the labels together, in its own profile', () => {
    const { env, args } = sessionLaunch(paths, {
      base: ambient,
      teacher: { dir: '/data/teacher/run-1', labels: { experiment: 'teacher-v1' } },
      labels: { 'driver-session': 's-1', fixture: 'business-v1', provider: 'openai' }
    });
    expect(args).toEqual(['--user-data-dir=/r/profile', `--learning-teacher=${TEACHER_TARGET}`]);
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

describe('a teacher capture', () => {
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
      { dir: '/data/t', labels: { model: 'mine' } }
    ])
      expect(() => parseTeacher(bad), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });

  it('refuses a folder closing the session would remove, by any path to it', async () => {
    const root = mkdtempSync(join(scratch, 'root-'));
    const artifacts = mkdtempSync(join(scratch, 'artifacts-'));
    const owned = { root, artifacts };
    const link = join(scratch, `link-${n++}`);
    symlinkSync(root, link);
    for (const dir of [root, join(root, 'teacher'), join(artifacts, 'deep', 'teacher'), scratch, join(link, 'teacher')])
      await expect(checkTeacherDir(dir, owned), dir).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    for (const dir of [join(scratch, 'teacher-run'), join(scratch, 'kept', 'not-made-yet')])
      await expect(checkTeacherDir(dir, owned), dir).resolves.toBeUndefined();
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
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('refuses a folder inside the artifacts it would remove, and removes only what it made', async () => {
    const callerDir = mkdtempSync(join(scratch, 'caller-'));
    writeFileSync(join(callerDir, 'sentinel.txt'), 'the caller’s');
    const { session, parentDir } = teacherSession(callerDir);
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
