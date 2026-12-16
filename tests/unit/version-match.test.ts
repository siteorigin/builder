/**
 * Which saved versions the snapshot says the site matches (#4216): only for the site the answer was worked out for, a
 * moment after it settles, and never held up by a project that was closed while its answer was being worked out.
 */
import { describe, expect, it } from 'vitest';
import { VersionMatch } from '../../src/main/controller/version-match';
import type { ProjectSession } from '../../src/main/project/session';

/** A stand-in session: its documents, list and revision, and an answer given when the test says. */
function session(answer: string[]) {
  const pending: Array<() => void> = [];
  const s = {
    revision: 1,
    inputs: { docs: {}, versions: [] as object[], problem: null as string | null },
    answer,
    asked: 0,
    hold: false,
    versionMatchInputs() {
      return s.inputs;
    },
    async matchingVersions(_hashes: unknown, stop: () => boolean) {
      s.asked++;
      if (s.hold) await new Promise<void>((resolve) => pending.push(resolve));
      return stop() ? null : s.answer;
    },
    release: () => pending.splice(0).forEach((r) => r())
  };
  return s;
}
type Fake = ReturnType<typeof session>;
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
};

describe('VersionMatch (#4216)', () => {
  function setup(first: Fake) {
    let current: Fake | null = first;
    const epochs = new Map<Fake, number>();
    let told = 0;
    const m = new VersionMatch(
      () => current as unknown as ProjectSession | null,
      (s) => epochs.get(s as unknown as Fake) ?? 0,
      () => told++,
      0
    );
    const ids = (s: Fake) => m.ids(s as unknown as ProjectSession);
    return {
      m,
      ids,
      told: () => told,
      open: (s: Fake | null) => (current = s),
      bump: (s: Fake) => epochs.set(s, (epochs.get(s) ?? 0) + 1)
    };
  }

  it('says nothing until it knows, then only for the site it was worked out for', async () => {
    const s = session(['v1']);
    const { ids, told, bump } = setup(s);
    expect(ids(s)).toBeUndefined();
    await until(() => told() === 1);
    expect(ids(s)).toEqual(['v1']);
    // An edit, the files alone changing, a new list: no answer from before stands.
    s.revision = 2;
    expect(ids(s)).toBeUndefined();
    await until(() => told() === 2);
    bump(s);
    expect(ids(s)).toBeUndefined();
    await until(() => told() === 3);
    s.inputs = { ...s.inputs, versions: [] };
    expect(ids(s)).toBeUndefined();
    await until(() => told() === 4);
    // Documents changed at the same revision (a save still landing).
    s.inputs = { ...s.inputs, docs: {} };
    expect(ids(s)).toBeUndefined();
    await until(() => told() === 5);
    expect(ids(s)).toEqual(['v1']);
  });

  it('drops a match at once when files are seen changing outside the app, and looks again', async () => {
    const s = session(['v1']);
    const { m, ids, told } = setup(s);
    ids(s);
    await until(() => told() === 1);
    s.answer = [];
    m.filesChanged();
    // The editor is told straight away, with no match, before the next answer, and once for a burst of events.
    expect(told()).toBe(2);
    m.filesChanged();
    expect(told()).toBe(2);
    expect(ids(s)).toBeUndefined();
    await until(() => told() === 3);
    expect(ids(s)).toEqual([]);
    // Nor is “none matches” kept on screen once the files change: the site may be a saved version again.
    s.answer = ['v1'];
    m.filesChanged();
    expect(told()).toBe(4);
    expect(ids(s)).toBeUndefined();
    await until(() => told() === 5);
    expect(ids(s)).toEqual(['v1']);
  });

  it('works out an answer given while it worked as the site was, for the site as it is', async () => {
    const s = session(['v1']);
    const { ids, told } = setup(s);
    s.hold = true;
    ids(s);
    await until(() => s.asked === 1);
    s.revision = 2;
    s.answer = ['v2'];
    s.hold = false;
    s.release();
    await until(() => told() === 1);
    expect(s.asked).toBe(2);
    expect(ids(s)).toEqual(['v2']);
  });

  it('drops a pending match even if the same project needs one again before it finishes', async () => {
    const s = session(['v1']);
    const { m, ids, told } = setup(s);
    s.hold = true;
    ids(s);
    await until(() => s.asked === 1);
    m.forget();
    expect(ids(s)).toBeUndefined();
    s.hold = false;
    s.release();
    await until(() => told() === 1);
    expect(s.asked).toBe(2);
    expect(ids(s)).toEqual(['v1']);
  });

  it('works out the next project’s answer once a pass for the one closed meanwhile ends', async () => {
    const a = session(['va']);
    const b = session(['vb']);
    const { m, ids, told, open } = setup(a);
    a.hold = true;
    ids(a);
    await until(() => a.asked === 1);
    m.forget();
    open(b);
    expect(ids(b)).toBeUndefined();
    a.release();
    await until(() => told() === 1);
    expect(ids(b)).toEqual(['vb']);
    expect(ids(a)).toBeUndefined();
  });
});
