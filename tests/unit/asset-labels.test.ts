import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import { labels, libraryLabels } from '../../src/renderer/src/panels/prop-editors/asset-labels';

const image = (id: string, name: string, createdAt = '2026-03-04T10:00:00.000Z') => ({ id, name, kind: 'image', createdAt }) as AssetRecord;

/** A project whose library counts how often its records are read: once for each pass over it. */
function project(records: AssetRecord[]) {
  const passes = vi.fn();
  const map = Object.fromEntries(records.map((a) => [a.id, a]));
  const assets = {
    get assets() {
      passes();
      return map;
    }
  };
  return { state: { assets } as unknown as ProjectState, passes };
}

const twins = () => [image('a', 'Team'), image('b', 'Team', '2026-05-06T10:00:00.000Z'), image('c', 'Office')];

describe('image names in the library', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('passes over a library once however many images are named', () => {
    const { state, passes } = project(twins());
    const dates = vi.spyOn(Date.prototype, 'toLocaleString');
    const first = labels(state, 'a');
    const written = dates.mock.calls.length;
    expect(first).toMatch(/^Team \(added \d+ /);
    expect(labels(state, 'b')).toMatch(/^Team \(added \d+ /);
    expect(labels(state, 'c')).toBe('Office');
    expect(labels(state, 'gone')).toBeUndefined();
    expect(libraryLabels(state.assets).names.get('c')?.label).toBe('Office');
    expect(passes).toHaveBeenCalledTimes(1);
    expect(dates.mock.calls.length).toBe(written);
  });

  it('works out a changed library again', () => {
    const before = project(twins());
    expect(labels(before.state, 'a')).toMatch(/^Team \(added/);
    const after = project([image('a', 'Team'), image('b', 'Board')]);
    expect(labels(after.state, 'a')).toBe('Team');
    expect(after.passes).toHaveBeenCalledTimes(1);
  });

  it('writes its dates again in a new time zone', () => {
    vi.stubEnv('TZ', 'UTC');
    // Two days apart in UTC, and one day in London's summer time.
    const { state, passes } = project([image('a', 'Team', '2026-07-01T23:30:00.000Z'), image('b', 'Team', '2026-07-02T10:00:00.000Z')]);
    expect(labels(state, 'a')).toMatch(/^Team \(added 1 [^,]+\)$/);
    vi.stubEnv('TZ', 'Europe/London');
    expect(labels(state, 'a')).toMatch(/^Team \(added 2 [^,]+, /);
    labels(state, 'b');
    expect(passes).toHaveBeenCalledTimes(2);
  });

  it('writes its dates again in a new locale', () => {
    const { state, passes } = project(twins());
    labels(state, 'a');
    const now = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions();
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...now, locale: 'x-other' });
    labels(state, 'a');
    labels(state, 'b');
    expect(passes).toHaveBeenCalledTimes(2);
  });

  it('keeps a library with no dates to write whatever the time zone', () => {
    vi.stubEnv('TZ', 'UTC');
    const { state, passes } = project([image('c', 'Office')]);
    labels(state, 'c');
    vi.stubEnv('TZ', 'Europe/London');
    labels(state, 'c');
    expect(passes).toHaveBeenCalledTimes(1);
  });
});
