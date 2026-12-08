/**
 * Picking frames of a canvas recording (#4539): stepping held to the recording, Pick evenly from the first frame,
 * clicks and Shift-click ranges held to the message's free screenshot slots, and playback finding the frame of a time.
 */
import { describe, expect, it } from 'vitest';
import { frameAt, pickEvenly, pickRange, secondsLabel, stepFrame, togglePick } from '../../src/renderer/src/lib/frame-picks';

describe('picking frames of a recording', () => {
  it('steps within the recording', () => {
    expect(stepFrame(0, -1, 20)).toBe(0);
    expect(stepFrame(5, 10, 20)).toBe(15);
    expect(stepFrame(15, 10, 20)).toBe(19);
    expect(stepFrame(3, -10, 20)).toBe(0);
    expect(stepFrame(15, -10, 20)).toBe(5);
    expect(stepFrame(3, 1, 0)).toBe(0);
  });

  it('picks every nth frame from the first', () => {
    expect(pickEvenly(20, 5, 8)).toEqual([0, 5, 10, 15]);
    expect(pickEvenly(10, 3, 4)).toEqual([0, 3, 6, 9]);
    expect(pickEvenly(3, 10, 8)).toEqual([0]);
    expect(pickEvenly(20, 3, 0)).toEqual([]);
  });

  it('spreads the picks over the whole recording when there are more than the free slots', () => {
    // Every 2nd of 60 frames is 30 candidates (0 to 58): four slots take the first, the last and two between.
    expect(pickEvenly(60, 2, 4)).toEqual([0, 20, 38, 58]);
    expect(pickEvenly(60, 2, 2)).toEqual([0, 58]);
    expect(pickEvenly(60, 2, 1)).toEqual([0]);
    expect(pickEvenly(60, 2, 3)).toEqual([0, 30, 58]);
  });

  it('toggles a frame, refusing one past the cap', () => {
    expect(togglePick([1, 4], 2, 4)).toEqual({ picks: [1, 2, 4], full: false });
    expect(togglePick([1, 2, 4], 2, 4)).toEqual({ picks: [1, 4], full: false });
    expect(togglePick([1, 2], 3, 2)).toEqual({ picks: [1, 2], full: true });
    // Unpicking is always possible, even at the cap.
    expect(togglePick([1, 2], 1, 2)).toEqual({ picks: [2], full: false });
    expect(togglePick([5], 6, 1)).toEqual({ picks: [5], full: true });
  });

  it('picks a Shift-click range either way, nearest the anchor first until the cap', () => {
    expect(pickRange([], 2, 5, 8)).toEqual({ picks: [2, 3, 4, 5], full: false });
    expect(pickRange([0], 6, 3, 8)).toEqual({ picks: [0, 3, 4, 5, 6], full: false });
    expect(pickRange([0], 2, 9, 3)).toEqual({ picks: [0, 2, 3], full: true });
    expect(pickRange([0], 9, 2, 3)).toEqual({ picks: [0, 8, 9], full: true });
    // Frames already picked in the range take no more of the cap.
    expect(pickRange([3, 4], 2, 5, 4)).toEqual({ picks: [2, 3, 4, 5], full: false });
    expect(pickRange([0], 7, 7, 4)).toEqual({ picks: [0, 7], full: false });
  });

  it('finds the frame showing at a time of playback', () => {
    const at = [0, 150, 310, 470];
    expect(frameAt(at, 0)).toBe(0);
    expect(frameAt(at, 149)).toBe(0);
    expect(frameAt(at, 150)).toBe(1);
    expect(frameAt(at, 400)).toBe(2);
    expect(frameAt(at, 5000)).toBe(3);
    expect(frameAt([], 100)).toBe(0);
    expect(secondsLabel(1234)).toBe('1.2 s');
    expect(secondsLabel(-50)).toBe('0.0 s');
  });
});
