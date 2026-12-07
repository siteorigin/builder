/**
 * The toolbar's reminder to save a version (#4621): none while the site matches a saved version, pending once work no
 * version holds is made, and due once the oldest of it is an hour old or it takes enough steps.
 */
import { describe, expect, it } from 'vitest';
import {
  VERSION_DUE_EDITS,
  VERSION_DUE_MS,
  VERSION_DUE_TEXT,
  VERSION_PENDING_TEXT,
  versionReminder
} from '../../src/renderer/src/lib/version-reminder';

const since = '2026-12-07T09:00:00.000Z';
const at = Date.parse(since);

describe('versionReminder', () => {
  it('is none while no work is unversioned', () => {
    expect(versionReminder(null, at)).toBeNull();
    expect(versionReminder(undefined, at)).toBeNull();
  });

  it('is pending after the first unversioned edit, with when it turns due', () => {
    expect(versionReminder({ since, edits: 1 }, at)).toEqual({ tier: 'pending', text: VERSION_PENDING_TEXT, dueAt: at + VERSION_DUE_MS });
  });

  it('turns due an hour after the oldest unversioned change, not a moment before', () => {
    expect(versionReminder({ since, edits: 1 }, at + VERSION_DUE_MS - 1)?.tier).toBe('pending');
    expect(versionReminder({ since, edits: 1 }, at + VERSION_DUE_MS)).toEqual({ tier: 'due', text: VERSION_DUE_TEXT, dueAt: null });
  });

  it('turns due at once with enough edits, however recent', () => {
    expect(versionReminder({ since, edits: VERSION_DUE_EDITS - 1 }, at)?.tier).toBe('pending');
    expect(versionReminder({ since, edits: VERSION_DUE_EDITS }, at)?.tier).toBe('due');
  });

  it('stays pending with no clock deadline when the time is unreadable', () => {
    expect(versionReminder({ since: 'later', edits: 2 }, at)).toEqual({ tier: 'pending', text: VERSION_PENDING_TEXT, dueAt: null });
  });
});
