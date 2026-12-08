/**
 * Comment pins on the canvas (#4547): the pins as the workspace keeps them, the editing rules (kept by a click outside,
 * put back by Escape), where a click lands one, what a Send of them carries, and how the AI request is checked and
 * told of them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, ChatMessage, RunStatus } from '@shared/api';
import type { ChatScreenshot } from '@shared/chat-screenshots';
import {
  cleanCommentPins,
  MAX_PIN_BATCH,
  NO_COMMENT_PINS,
  pinBatchText,
  pinFacts,
  pinScreenshotIds,
  readSentPins,
  type CommentPin,
  type CommentPinsState,
  type SentCommentPin
} from '@shared/comment-pins';
import { descOf } from '@shared/model';
import type { ElementRef } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { pruneChatScreenshots, UNNAMED_SCREENSHOT_MS } from '../../src/main/chat-screenshots';
import {
  afterSendPins,
  discardPinEdits,
  endedStatus,
  liveStatus,
  pinTally,
  withoutDonePins,
  withPinReopened,
  withRunStatus,
  keepPin,
  pinBatch,
  pinKey,
  pinPlace,
  pinsStillAsSent,
  sendablePins,
  withNewPin,
  withoutCrops,
  withoutPin,
  withPinCrop,
  withPinDraft,
  withPinIncluded,
  withDraftsKept,
  withPinMoved,
  withPinOpened
} from '../../src/renderer/src/lib/comment-pin-state';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

/** A one-pixel PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const shot = (id: string, pageId = 'p_home'): ChatScreenshot => ({
  id,
  mediaType: 'image/png',
  width: 424,
  height: 124,
  page: { id: pageId, title: 'Home', route: '/' },
  viewport: { width: 1280, height: 800, breakpoint: 'desktop' },
  region: { x: 88, y: 1188, width: 424, height: 124 },
  capturedAt: '2026-12-07T00:00:00.000Z'
});

/** The starter's home page and the refs of its first sections. */
function site() {
  const st = createStarterState('business', 'Test', false);
  const pageId = st.site.homePageId;
  const ref = (i: number): ElementRef => ({ owner: { kind: 'page', id: pageId }, instancePath: [], nodeId: st.pages[pageId].rootIds[i] });
  return { st, pageId, ref };
}

/** A pin dropped on `target`, through the same step a click takes. */
function drop(state: CommentPinsState, pageId: string, target: ElementRef, id: string) {
  return withNewPin(
    state,
    { pageId, target, label: 'Split hero', offset: { x: 0.5, y: 0.25 }, point: { x: 300, y: 1225 }, viewport: 1280 },
    id,
    new Date('2026-12-07T00:00:00.000Z')
  );
}

const said = (text: string, crop: ChatScreenshot | null = null, assetIds: string[] = []) => ({ text, assetIds, crop });

/** The request a Send of pins went as. */
const RUN = { conversationId: 'c_pins', runId: 'run_pins' };

describe('a pin dropped and written', () => {
  it('takes the next number, opens with nothing in it, and is kept by a click outside only once it says something', () => {
    const { pageId, ref } = site();
    let { state, pin } = drop(NO_COMMENT_PINS, pageId, ref(0), 'pin_aaaaaaaa');
    expect(pin).toMatchObject({ number: 1, included: true, saved: said(''), draft: said('') });
    expect(state.next).toBe(2);
    // Closed with nothing written, a pin never kept goes, and numbering starts again: its crop alone (every pin takes one
    // as it is dropped) says nothing.
    expect(keepPin(state, pin.id)).toEqual(NO_COMMENT_PINS);
    expect(keepPin(withPinCrop(state, pin.id, shot('s_cropcrop')), pin.id)).toEqual(NO_COMMENT_PINS);
    // Written and closed: kept, with no editor left open.
    state = withPinDraft(state, pin.id, said('Make the heading shorter'));
    state = keepPin(state, pin.id);
    expect(state.pins[0].saved.text).toBe('Make the heading shorter');
    expect(state.pins[0].draft).toBeUndefined();
    // Opened again and emptied, a click outside leaves it as it was kept.
    state = keepPin(withPinDraft(state, pin.id, said('   ')), pin.id);
    expect(state.pins[0].saved.text).toBe('Make the heading shorter');
    // An image alone is a comment.
    ({ state, pin } = drop(state, pageId, ref(1), 'pin_bbbbbbbb'));
    expect(pin.number).toBe(2);
    state = keepPin(withPinDraft(state, pin.id, said('', null, ['a_logo'])), pin.id);
    expect(state.pins).toHaveLength(2);
  });

  it('puts back what was kept on Escape, and takes away a pin never kept', () => {
    const { pageId, ref } = site();
    let { state, pin } = drop(NO_COMMENT_PINS, pageId, ref(0), 'pin_aaaaaaaa');
    state = withPinDraft(state, pin.id, said('Half written'));
    expect(discardPinEdits(state, pin.id)).toEqual(NO_COMMENT_PINS);
    state = keepPin(state, pin.id);
    state = withPinDraft(state, pin.id, said('Something else'));
    state = discardPinEdits(state, pin.id);
    expect(state.pins[0].saved.text).toBe('Half written');
    expect(state.pins[0].draft).toBeUndefined();
  });

  it('puts back a crop taken away or taken again in a reopened editor on Escape, and keeps what one held when another opens', () => {
    const { pageId, ref } = site();
    let { state, pin } = drop(NO_COMMENT_PINS, pageId, ref(0), 'pin_aaaaaaaa');
    state = keepPin(withPinDraft(state, pin.id, said('Tighter', shot('s_cropcrop'))), pin.id);
    for (const crop of [null, shot('s_retaketa')]) {
      const changed = withPinCrop(withPinOpened(state, null, pin.id), pin.id, crop);
      expect(changed.pins[0].saved.crop!.id).toBe('s_cropcrop');
      expect(discardPinEdits(changed, pin.id).pins[0].saved.crop!.id).toBe('s_cropcrop');
    }
    // Another pin's editor opening closes this one's as a click outside would: what it held is kept.
    ({ state } = drop(state, pageId, ref(1), 'pin_bbbbbbbb'));
    const edited = withPinDraft(withPinOpened(state, null, pin.id), pin.id, said('Tighter still', shot('s_cropcrop')));
    const switched = withPinOpened(edited, pin.id, 'pin_bbbbbbbb');
    expect(switched.pins[0]).toMatchObject({ saved: { text: 'Tighter still' } });
    expect(switched.pins[0].draft).toBeUndefined();
    expect(switched.pins[1].draft).toEqual(said(''));
  });

  it('keeps a crop in the open editor, loses it on a move or a cleared history, and is left out of Send on request', () => {
    const { pageId, ref } = site();
    let { state, pin } = drop(NO_COMMENT_PINS, pageId, ref(0), 'pin_aaaaaaaa');
    state = withPinCrop(state, pin.id, shot('s_cropcrop'));
    expect(state.pins[0].draft!.crop!.id).toBe('s_cropcrop');
    state = keepPin(withPinDraft(state, pin.id, { ...state.pins[0].draft!, text: 'Tighter' }), pin.id);
    expect(state.pins[0].saved.crop!.id).toBe('s_cropcrop');
    expect(withoutCrops(state).pins[0].saved.crop).toBeNull();
    const moved = withPinMoved(state, pin.id, {
      target: ref(1),
      label: 'Features',
      offset: { x: 0, y: 1 },
      point: { x: 0, y: 2000 },
      viewport: 390
    });
    expect(moved.pins[0]).toMatchObject({ number: 1, target: ref(1), viewport: 390, saved: { text: 'Tighter', crop: null } });
    expect(sendablePins(state, pageId)).toHaveLength(1);
    expect(sendablePins(withPinIncluded(state, pin.id, false), pageId)).toHaveLength(0);
    // Never kept, it is not sent; written in an editor left open (its words back after a reload), Send keeps and takes it.
    ({ state } = drop(state, pageId, ref(1), 'pin_bbbbbbbb'));
    expect(sendablePins(state, pageId).map((p) => p.id)).toEqual(['pin_aaaaaaaa']);
    expect(sendablePins(withDraftsKept(state, pageId), pageId).map((p) => p.id)).toEqual(['pin_aaaaaaaa']);
    state = withPinDraft(state, 'pin_bbbbbbbb', said('Written, not kept'));
    expect(sendablePins(withDraftsKept(state, pageId), pageId).map((p) => p.id)).toEqual(['pin_aaaaaaaa', 'pin_bbbbbbbb']);
    expect(withDraftsKept(state, 'pg_other')).toBe(state);
  });
});

describe('pins read back from the workspace file', () => {
  it('keeps each well formed pin once, and numbers the next one past the highest', () => {
    const { pageId, ref } = site();
    const { pin } = drop(NO_COMMENT_PINS, pageId, ref(0), 'pin_aaaaaaaa');
    const kept: CommentPin = { ...pin, saved: said('Shorter', shot('s_cropcrop')), draft: said('Shorter still', shot('s_redoredo')) };
    const raw = {
      next: 2,
      pins: [
        kept,
        { ...kept, number: 7 },
        { ...kept, id: 'pin_cccccccc' },
        { ...kept, id: 'pin_dddddddd', number: 4, target: { ...ref(0), slot: 'items' } },
        { ...kept, id: 'pin_eeeeeeee', number: 5, offset: { x: 2, y: 0 } },
        { ...kept, id: 'not a pin', number: 6 },
        { ...kept, id: 'pin_ffffffff', number: 3, included: false, saved: { text: 'x'.repeat(5000), assetIds: ['a', 'a', 'b'] } },
        { ...kept, id: 'pin_gggggggg', number: 8, occurrence: 3 },
        { ...kept, id: 'pin_hhhhhhhh', number: 9, occurrence: -1 }
      ]
    };
    const clean = cleanCommentPins(JSON.parse(JSON.stringify(raw)));
    expect(clean.pins.map((p) => p.id)).toEqual(['pin_aaaaaaaa', 'pin_ffffffff', 'pin_gggggggg', 'pin_hhhhhhhh']);
    expect(clean.pins.map((p) => p.occurrence)).toEqual([undefined, undefined, 3, undefined]);
    clean.pins.splice(2);
    expect(clean.next).toBe(10);
    expect(clean.pins[0]).toEqual(kept);
    expect(clean.pins[1]).toMatchObject({ included: false, saved: { assetIds: ['a', 'b'], crop: null } });
    expect(clean.pins[1].saved.text).toHaveLength(4000);
    expect(cleanCommentPins({ pins: 'no' })).toEqual(NO_COMMENT_PINS);
    expect(cleanCommentPins(null)).toEqual(NO_COMMENT_PINS);
  });

  it('names every crop a pin keeps for the chat folder’s sweep, which leaves them in place', async () => {
    expect(
      pinScreenshotIds({ pins: [{ saved: { crop: { id: 's_keptkept' } }, draft: { crop: { id: 's_drafting' } } }, null, { saved: {} }] })
    ).toEqual(['s_keptkept', 's_drafting']);
    expect(pinScreenshotIds(undefined)).toEqual([]);
    const dir = tempDir('so-pins-');
    const local = (...parts: string[]) => join(dir, '.siteorigin', ...parts);
    const folder = local('sessions', 'chat', 'screenshots');
    mkdirSync(folder, { recursive: true });
    const old = (Date.now() - UNNAMED_SCREENSHOT_MS - 60_000) / 1000;
    for (const id of ['s_keptkept', 's_drafting', 's_orphanss']) {
      writeFileSync(join(folder, `${id}.png`), PNG);
      utimesSync(join(folder, `${id}.png`), old, old);
    }
    expect(await pruneChatScreenshots(local, {}, { pinned: ['s_keptkept', 's_drafting'] })).toBe(1);
    expect(readdirSync(folder).sort()).toEqual(['s_drafting.png', 's_keptkept.png']);
  });
});

describe('where a click on the page lands a pin', () => {
  it('is the element the page reported under it, at its place in the element’s box and on the scrolled page', () => {
    const { st, pageId, ref } = site();
    const chain = [descOf(st, ref(0))];
    const box = { x: 100, y: 200, width: 400, height: 100 };
    const place = pinPlace(st, pageId, chain, [box], { x: 300, y: 225 }, { x: 0, y: 1000 })!;
    expect(place).toMatchObject({ target: ref(0), label: 'Split hero', box, offset: { x: 0.5, y: 0.25 }, point: { x: 300, y: 1225 } });
    expect(place.occurrence).toBeUndefined();
    // On a copy of an element the page shows several times, it is that copy; and scrolled across, so is its point.
    const copy = pinPlace(st, pageId, chain, [box], { x: 300, y: 225 }, { x: 40, y: 0 }, [2])!;
    expect(copy).toMatchObject({ occurrence: 2, point: { x: 340, y: 225 } });
    // The page is asked to measure it there, under a key that changes as it moves to another copy.
    const to = ({ box: _box, ...where }: NonNullable<typeof place>) => ({ ...where, viewport: 1280 });
    const { state, pin } = drop(NO_COMMENT_PINS, pageId, ref(0), 'pin_aaaaaaaa');
    const moved = withPinMoved(state, pin.id, to(copy));
    expect(moved.pins[0].occurrence).toBe(2);
    expect(pinKey(moved.pins[0])).not.toBe(pinKey(pin));
    expect(withPinMoved(moved, pin.id, to(place)).pins[0].occurrence).toBeUndefined();
    // A click just outside the box (the page rounds) stays on its edge.
    expect(pinPlace(st, pageId, chain, [box], { x: 99, y: 301 }, { x: 0, y: 0 })!.offset).toEqual({ x: 0, y: 1 });
  });

  it('is nothing on another page, on nothing the editor knows, or with no box to place it in', () => {
    const { st, pageId, ref } = site();
    const chain = [descOf(st, ref(0))];
    const box = { x: 0, y: 0, width: 10, height: 10 };
    expect(pinPlace(st, 'pg_other', chain, [box], { x: 1, y: 1 }, { x: 0, y: 0 })).toBeNull();
    expect(
      pinPlace(st, pageId, [{ ctx: 'page:pg_nowhere', node: 'n_nothing', items: '' }], [box], { x: 1, y: 1 }, { x: 0, y: 0 })
    ).toBeNull();
    expect(pinPlace(st, pageId, chain, [null], { x: 1, y: 1 }, { x: 0, y: 0 })).toBeNull();
    expect(pinPlace(st, pageId, chain, [{ ...box, width: 0 }], { x: 1, y: 1 }, { x: 0, y: 0 })).toBeNull();
  });
});

/** Two kept pins on the home page, the first with a crop, the second with a library image (`imageId`) or words. */
function twoPins(pageId: string, ref: (i: number) => ElementRef, imageId?: string) {
  let { state } = drop(NO_COMMENT_PINS, pageId, ref(0), 'pin_aaaaaaaa');
  state = keepPin(withPinDraft(state, 'pin_aaaaaaaa', said('Make the heading shorter', shot('s_cropcrop', pageId))), 'pin_aaaaaaaa');
  ({ state } = drop(state, pageId, ref(1), 'pin_bbbbbbbb'));
  state = keepPin(withPinDraft(state, 'pin_bbbbbbbb', imageId ? said('', null, [imageId]) : said('Use a darker photo')), 'pin_bbbbbbbb');
  return state;
}

describe('a Send of the page’s pins', () => {
  it('is one edit of the page naming each pin by number, carrying their crops, images and places', () => {
    const { st, pageId, ref } = site();
    const state = twoPins(pageId, ref, 'a_photo001');
    const image = { id: 'a_photo001' };
    const batch = pinBatch(st, pageId, sendablePins(state, pageId), 768);
    if ('error' in batch) throw new Error(batch.error);
    expect(batch.text).toBe('Pin 1 (Split hero): Make the heading shorter\n\nPin 2 (Split hero): See the attached image.');
    expect(batch.context).toMatchObject({
      pageId,
      selection: null,
      scope: 'page',
      viewport: 768,
      mode: 'edit',
      assetIds: [image.id],
      screenshots: [shot('s_cropcrop', pageId)]
    });
    expect(batch.context.pins).toEqual([
      expect.objectContaining({
        id: 'pin_aaaaaaaa',
        number: 1,
        target: ref(0),
        breakpoint: 'desktop',
        screenshotId: 's_cropcrop',
        text: 'Make the heading shorter'
      }),
      expect.objectContaining({ id: 'pin_bbbbbbbb', number: 2, target: ref(1), assetIds: [image.id] })
    ]);
    expect(batch.context.pins![1].screenshotId).toBeUndefined();
    // What it reads back as is what was sent.
    expect(readSentPins(JSON.parse(JSON.stringify(batch.context.pins)))).toEqual(batch.context.pins);
  });

  it('keeps the sent pins on the page with their request, but leaves one changed while the message waited a draft', () => {
    const { st, pageId, ref } = site();
    const state = twoPins(pageId, ref, 'a_photo001');
    const batch = pinBatch(st, pageId, sendablePins(state, pageId), 1280);
    if ('error' in batch) throw new Error(batch.error);
    const sentIds = (s: CommentPinsState) => s.pins.filter((p) => !!p.sent).map((p) => p.id);
    const draftIds = (s: CommentPinsState) => s.pins.filter((p) => !p.sent).map((p) => p.id);
    const bound = afterSendPins(state, batch.sent, RUN);
    expect(sentIds(bound)).toEqual(['pin_aaaaaaaa', 'pin_bbbbbbbb']);
    expect(bound.pins.map((p) => p.sent)).toEqual([
      { ...RUN, status: 'working' },
      { ...RUN, status: 'working' }
    ]);
    // What they said stays with them, and nothing sends them again.
    expect(bound.pins[0].saved).toEqual(state.pins[0].saved);
    expect(sendablePins(bound, pageId)).toEqual([]);
    expect(pinsStillAsSent(bound, st, batch.sent)).toBe(false);
    // A second binding (another request's) never takes a pin from the request it went with.
    expect(afterSendPins(bound, batch.sent, { conversationId: 'c_other', runId: 'run_other' })).toBe(bound);
    const edited = keepPin(withPinDraft(state, 'pin_bbbbbbbb', said('Use a darker photo')), 'pin_bbbbbbbb');
    expect(draftIds(afterSendPins(edited, batch.sent, RUN))).toEqual(['pin_bbbbbbbb']);
    expect(sentIds(afterSendPins(edited, batch.sent, RUN))).toEqual(['pin_aaaaaaaa']);
    const moved = withPinMoved(state, 'pin_aaaaaaaa', {
      target: ref(2),
      label: 'Other',
      offset: { x: 0, y: 0 },
      point: { x: 0, y: 0 },
      viewport: 1280
    });
    expect(draftIds(afterSendPins(moved, batch.sent, RUN))).toEqual(['pin_aaaaaaaa']);
    expect(sentIds(afterSendPins(moved, batch.sent, RUN))).toEqual(['pin_bbbbbbbb']);
    // Left out of Send, shown at another width or on another copy of its element, or with words in its open editor not
    // kept yet: it stays. An editor open on it with nothing changed doesn't keep it.
    const changed = (fn: (p: CommentPin) => CommentPin) => ({
      ...state,
      pins: state.pins.map((p) => (p.id === 'pin_aaaaaaaa' ? fn(p) : p))
    });
    for (const kept of [
      withPinIncluded(state, 'pin_aaaaaaaa', false),
      changed((p) => ({ ...p, viewport: 390 })),
      changed((p) => ({ ...p, occurrence: 2 })),
      withPinDraft(state, 'pin_aaaaaaaa', said('Not kept yet', shot('s_cropcrop', pageId)))
    ])
      expect(draftIds(afterSendPins(kept, batch.sent, RUN))).toEqual(['pin_aaaaaaaa']);
    // An editor open on it with nothing changed is closed by the binding: a sent pin holds no draft.
    const opened = afterSendPins(withPinOpened(state, null, 'pin_aaaaaaaa'), batch.sent, RUN);
    expect(sentIds(opened)).toEqual(['pin_aaaaaaaa', 'pin_bbbbbbbb']);
    expect(opened.pins[0].draft).toBeUndefined();
  });

  it('goes from the chat only as the canvas still has its pins', () => {
    const { st, pageId, ref } = site();
    const state = twoPins(pageId, ref, 'a_photo001');
    const batch = pinBatch(st, pageId, sendablePins(state, pageId), 1280);
    if ('error' in batch) throw new Error(batch.error);
    expect(pinsStillAsSent(state, st, batch.sent)).toBe(true);
    expect(pinsStillAsSent(withPinIncluded(state, 'pin_bbbbbbbb', false), st, batch.sent)).toBe(false);
    expect(pinsStillAsSent(withoutPin(state, 'pin_bbbbbbbb'), st, batch.sent)).toBe(false);
    const rewritten = keepPin(withPinDraft(state, 'pin_aaaaaaaa', said('Other words', shot('s_cropcrop', pageId))), 'pin_aaaaaaaa');
    expect(pinsStillAsSent(rewritten, st, batch.sent)).toBe(false);
    // Opened again with newer words not kept yet: those, not the words it waited with, are what the author means.
    expect(pinsStillAsSent(withPinOpened(state, null, 'pin_aaaaaaaa'), st, batch.sent)).toBe(true);
    expect(pinsStillAsSent(withPinDraft(state, 'pin_aaaaaaaa', said('Newer', shot('s_cropcrop', pageId))), st, batch.sent)).toBe(false);
    // Its element taken off the page meanwhile.
    const gone = structuredClone(st);
    const nodeId = state.pins[0].target.nodeId;
    gone.pages[pageId].rootIds = gone.pages[pageId].rootIds.filter((id) => id !== nodeId);
    delete gone.pages[pageId].nodes[nodeId];
    expect(pinsStillAsSent(state, gone, batch.sent)).toBe(false);
  });

  it('says why when it can’t be sent', () => {
    const { st, pageId, ref } = site();
    const state = twoPins(pageId, ref, 'a_photo001');
    const pins = sendablePins(state, pageId);
    expect(pinBatch(st, pageId, [], 1280)).toEqual({ error: 'Add a comment to a pin first.' });
    expect(pinBatch(st, 'pg_gone', pins, 1280)).toMatchObject({ error: expect.stringMatching(/no longer in the project/) });
    const gone = [{ ...pins[0], target: { ...pins[0].target, nodeId: 'n_deleted' } }];
    expect(pinBatch(st, pageId, gone, 1280)).toMatchObject({ error: expect.stringMatching(/^Pin 1 is on an element that is no longer/) });
    const many = Array.from({ length: MAX_PIN_BATCH + 1 }, (_, i) => ({
      ...pins[0],
      id: `pin_${String(i).padStart(8, '0')}`,
      number: i + 1
    }));
    expect(pinBatch(st, pageId, many, 1280)).toMatchObject({ error: expect.stringMatching(/^Up to 8 pins/) });
    const images = pins.map((p, i) => ({ ...p, saved: { ...p.saved, assetIds: [`a_${i}1`, `a_${i}2`, `a_${i}3`] } }));
    expect(pinBatch(st, pageId, images, 1280)).toMatchObject({ error: expect.stringMatching(/up to 4 images/) });
  });
});

describe('sent pins on the canvas (#4548)', () => {
  const sent = () => {
    const { st, pageId, ref } = site();
    const state = twoPins(pageId, ref);
    const batch = pinBatch(st, pageId, sendablePins(state, pageId), 1280);
    if ('error' in batch) throw new Error(batch.error);
    return { st, pageId, ref, state: afterSendPins(state, batch.sent, RUN) };
  };
  const statuses = (s: CommentPinsState) => s.pins.map((p) => p.sent?.status ?? null);

  it('work while the request runs, and need the author while it waits on a question', () => {
    expect(liveStatus('preparing')).toBe('working');
    expect(liveStatus('running')).toBe('working');
    expect(liveStatus('validating')).toBe('working');
    expect(liveStatus('stopping')).toBe('working');
    expect(liveStatus('awaiting-input')).toBe('needs-you');
    const { state } = sent();
    const asking = withRunStatus(state, RUN.runId, 'needs-you');
    expect(statuses(asking)).toEqual(['needs-you', 'needs-you']);
    expect(statuses(withRunStatus(asking, RUN.runId, 'working'))).toEqual(['working', 'working']);
    // Another request's status is not theirs.
    expect(withRunStatus(state, 'run_other', 'failed')).toBe(state);
  });

  it('end as their turn’s result says, done only when it finished cleanly', () => {
    const result = (status: RunStatus, more: Partial<NonNullable<ChatMessage['result']>> = {}) =>
      ({ status, summary: '', changes: [], validation: [], canUndo: false, ...more }) as NonNullable<ChatMessage['result']>;
    expect(endedStatus(result('completed'))).toBe('done');
    expect(endedStatus(result('completed', { incomplete: false }))).toBe('done');
    // A request can say completed and still be unfinished, or wait on a setting.
    expect(endedStatus(result('completed', { incomplete: true }))).toBe('unfinished');
    expect(endedStatus(result('completed', { needs: 'developer-mode' }))).toBe('unfinished');
    expect(endedStatus(result('completed', { incomplete: true, needs: 'developer-mode' }))).toBe('unfinished');
    expect(endedStatus(result('partial'))).toBe('unfinished');
    expect(endedStatus(result('no-changes'))).toBe('unfinished');
    expect(endedStatus(result('cancelled'))).toBe('stopped');
    expect(endedStatus(result('failed'))).toBe('failed');
    expect(endedStatus(result('conflicted'))).toBe('failed');
    expect(endedStatus(result('running'))).toBe('interrupted');
  });

  it('never go back to working once ended, from a late event', () => {
    const { state } = sent();
    const failed = withRunStatus(state, RUN.runId, 'failed');
    expect(withRunStatus(failed, RUN.runId, 'working')).toBe(failed);
    expect(withRunStatus(failed, RUN.runId, 'needs-you')).toBe(failed);
    // An ended status read later (its result arrived after a read said interrupted) still corrects it.
    expect(statuses(withRunStatus(withRunStatus(state, RUN.runId, 'interrupted'), RUN.runId, 'done'))).toEqual(['done', 'done']);
  });

  it('are read-only: no draft, no move, no crop, no Send choice', () => {
    const { state, ref } = sent();
    expect(withPinDraft(state, 'pin_aaaaaaaa', said('Changed'))).toBe(state);
    expect(withPinOpened(state, null, 'pin_aaaaaaaa')).toBe(state);
    expect(withPinIncluded(state, 'pin_aaaaaaaa', false)).toBe(state);
    expect(withPinCrop(state, 'pin_aaaaaaaa', null)).toBe(state);
    expect(withPinCrop(state, 'pin_aaaaaaaa', shot('s_newcrop1'))).toBe(state);
    expect(
      withPinMoved(state, 'pin_aaaaaaaa', { target: ref(2), label: 'Other', offset: { x: 0, y: 0 }, point: { x: 0, y: 0 }, viewport: 1280 })
    ).toBe(state);
    // Closing its card keeps it as it is, by a click outside or Escape.
    expect(keepPin(state, 'pin_aaaaaaaa')).toBe(state);
    expect(discardPinEdits(state, 'pin_aaaaaaaa')).toBe(state);
  });

  it('reopen as drafts with what they said, taken by the next Send', () => {
    const { state, pageId } = sent();
    const failed = withRunStatus(state, RUN.runId, 'failed');
    const reopened = withPinReopened(failed, 'pin_aaaaaaaa');
    expect(reopened.pins[0].sent).toBeUndefined();
    expect(reopened.pins[0]).toMatchObject({ included: true, saved: state.pins[0].saved, number: 1 });
    expect(sendablePins(reopened, pageId).map((p) => p.id)).toEqual(['pin_aaaaaaaa']);
    // A request's later status no longer reaches the pin reopened from it.
    expect(statuses(withRunStatus(reopened, RUN.runId, 'done'))).toEqual([null, 'done']);
    expect(withPinReopened(reopened, 'pin_aaaaaaaa')).toBe(reopened);
  });

  it('are tallied for the bar, and the done ones clear in one step while the others stay', () => {
    const { state, pageId } = sent();
    expect(pinTally(state.pins)).toEqual({ working: 2, needsYou: 0, done: 0 });
    // A draft is not counted.
    expect(pinTally(withPinReopened(state, 'pin_aaaaaaaa').pins)).toEqual({ working: 1, needsYou: 0, done: 0 });
    const done = withRunStatus(state, RUN.runId, 'done');
    const one = { ...done, pins: done.pins.map((p, i) => (i ? { ...p, sent: { ...p.sent!, status: 'stopped' as const } } : p)) };
    expect(pinTally(one.pins)).toEqual({ working: 0, needsYou: 1, done: 1 });
    expect(withoutDonePins(one, pageId).pins.map((p) => p.id)).toEqual(['pin_bbbbbbbb']);
    expect(withoutDonePins(one, 'p_other')).toBe(one);
    expect(withoutDonePins(done, pageId)).toEqual(NO_COMMENT_PINS);
  });

  it('come back from the workspace file with their request, and no draft', () => {
    const { state } = sent();
    const raw = JSON.parse(JSON.stringify({ ...state, pins: state.pins.map((p) => ({ ...p, draft: said('Stray') })) }));
    const clean = cleanCommentPins(raw);
    expect(clean.pins.map((p) => p.sent)).toEqual([
      { ...RUN, status: 'working' },
      { ...RUN, status: 'working' }
    ]);
    expect(clean.pins.every((p) => p.draft === undefined)).toBe(true);
    // A request that doesn't read leaves a draft pin.
    raw.pins[0].sent = { ...RUN, status: 'gone' };
    raw.pins[1].sent = { conversationId: '', runId: 'run_pins', status: 'done' };
    expect(cleanCommentPins(raw).pins.map((p) => p.sent)).toEqual([undefined, undefined]);
  });
});

describe('sent pins read back from a request', () => {
  const sent = (over: Partial<SentCommentPin> = {}): SentCommentPin => ({
    id: 'pin_aaaaaaaa',
    number: 1,
    target: { owner: { kind: 'page', id: 'p_home' }, instancePath: ['n_card'], nodeId: 'n_title', partId: 'heading' },
    label: 'Card title',
    viewport: 390,
    breakpoint: 'phone',
    point: { x: 40.4, y: 1210.6 },
    offset: { x: 0.25, y: 0.5 },
    text: 'Bigger',
    ...over
  });

  it('are refused whole when any can’t be read, one repeats, or there are too many', () => {
    expect(readSentPins([sent({ number: 2 }), sent({ id: 'pin_bbbbbbbb' })])!.map((p) => p.number)).toEqual([1, 2]);
    expect(readSentPins([sent(), sent({ number: 2 })])).toBeNull();
    expect(readSentPins([sent(), sent({ id: 'pin_bbbbbbbb' })])).toBeNull();
    expect(readSentPins([sent({ target: { ...sent().target, slot: 'items' } as ElementRef })])).toBeNull();
    expect(readSentPins([sent({ id: '../x' })])).toBeNull();
    expect(readSentPins([])).toBeNull();
    const nine = Array.from({ length: 9 }, (_, i) => sent({ id: `pin_${String(i).padStart(8, '0')}`, number: i + 1 }));
    expect(readSentPins(nine)).toBeNull();
    // The breakpoint is the width's, whatever the request said.
    expect(readSentPins([sent({ viewport: 1280, breakpoint: 'phone' })])![0].breakpoint).toBe('desktop');
  });

  it('tell the model the element by its IDs, the width and place, the images and the crop, its words quoted', () => {
    expect(pinFacts(sent({ label: 'Card "title"', assetIds: ['a_one'] }), 2)).toBe(
      'Pin 1 is on "Card \\"title\\"" (node "n_title" of page "p_home", inside placement "n_card", part "heading"), ' +
        'dropped at 390 px wide (the phone breakpoint), at x 40, y 1211 of the page (25% across and 50% down the element). ' +
        'It attaches the library image "a_one". Its crop is shown as image 2.'
    );
    expect(pinFacts(sent({ target: { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: 'n_logo' } }), null)).toMatch(
      /node "n_logo" of the shared header or footer "header"\), .* It has no crop\.$/
    );
    expect(pinFacts(sent(), 'earlier')).toMatch(/Its crop went with that request only\.$/);
    expect(pinFacts(sent(), 'missing')).toMatch(/could not be read, so it is not shown\.$/);
    expect(pinBatchText([{ number: 3, label: '  Hero\n title ', text: ' Fix it ' }])).toBe('Pin 3 (Hero title): Fix it');
  });
});

type Turn = (req: CanonicalModelRequest) => ModelEvent[];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Turn[]) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000,
      vision: true
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : finish('Done.')) yield ev;
  }
}

const userItems = (req: CanonicalModelRequest) => req.items.filter((i): i is Extract<CanonicalItem, { kind: 'user' }> => i.kind === 'user');
const editorContext = (req: CanonicalModelRequest) =>
  JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(userItems(req).at(-1)!.text)![1]);

async function setup() {
  const dir = tempDir('so-pins-run-');
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const adapter = new FakeAdapter([]);
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b)
  });
  const st = session.state;
  const pageId = st.site.homePageId;
  const ref = (i: number): ElementRef => ({ owner: { kind: 'page', id: pageId }, instancePath: [], nodeId: st.pages[pageId].rootIds[i] });
  const state = twoPins(pageId, ref);
  const batch = pinBatch(st, pageId, sendablePins(state, pageId), 1280);
  if ('error' in batch) throw new Error(batch.error);
  const folder = session.local('sessions', 'chat', 'screenshots');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 's_cropcrop.png'), PNG);
  const send = (context: ChatContext, text = batch.text) => orch.send(text, context);
  const run = async (context: ChatContext, text = batch.text) => {
    const r = await send(context, text);
    expect(r.ok, r.message).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  };
  /** Leave the last turn unfinished, as a request that stopped part way leaves it. */
  const unfinished = () => (orch.conversation!.messages.at(-1)!.result!.incomplete = true);
  const otherPageId = Object.keys(st.pages).find((id) => id !== pageId)!;
  return { adapter, batch, send, run, unfinished, pageId, otherPageId };
}

describe('a request that sends comment pins', () => {
  it('shows the crops with the request, tells the model each pin’s facts, and only their words afterwards', async () => {
    const env = await setup();
    await env.run(env.batch.context);
    const first = env.adapter.requests[0];
    expect(userItems(first).at(-1)!.images).toHaveLength(1);
    const pins = env.batch.context.pins!;
    expect(editorContext(first).pins).toEqual([pinFacts(pins[0], 1), pinFacts(pins[1], null)]);
    const before = env.adapter.requests.length;
    await env.run({ ...env.batch.context, pins: undefined, screenshots: undefined, assetIds: undefined }, 'Thanks, and the footer?');
    const later = env.adapter.requests[before];
    expect(userItems(later).some((i) => i.images?.length)).toBe(false);
    const replayed = userItems(later).find((i) => i.text.startsWith('Pin 1 (Split hero)'))!;
    expect(replayed.text).toContain(pinFacts(pins[0], 'earlier'));
    expect(replayed.text).toContain(pinFacts(pins[1], null));
  });

  it('is refused before it joins the conversation when its pins aren’t what a Send makes', async () => {
    const env = await setup();
    const c = env.batch.context;
    const pins = c.pins!;
    const refused = [
      { ...c, mode: 'ask' as const },
      { ...c, selection: pins[0].target },
      { ...c, scope: 'selection' as const },
      { ...c, pageId: 'pg_other' },
      { ...c, screenshots: undefined },
      { ...c, pins: [pins[0], { ...pins[1], assetIds: ['a_photo001'] }] },
      { ...c, pins: [pins[0], { ...pins[1], number: 1 }] },
      { ...c, pins: [{ ...pins[0], target: { ...pins[0].target, owner: { kind: 'page' as const, id: 'pg_other' } } }] },
      { ...c, pins: [] },
      // Pins are of the page on the canvas, never of a post or a task of the AI's.
      { ...c, post: { collectionId: 'c_posts', entryId: 'e_first', title: 'First' } },
      { ...c, task: 'component' as const }
    ];
    for (const context of refused) expect((await env.send(context)).ok, JSON.stringify(context).slice(0, 80)).toBe(false);
    expect(env.adapter.requests).toHaveLength(0);
    // Eight crops, one for each pin, fit; a written message keeps its four.
    const crops = Array.from({ length: 8 }, (_, i) => shot(`s_crop000${i}`, env.pageId));
    const eight = crops.map((s, i) => ({ ...pins[0], id: `pin_0000000${i}`, number: i + 1, screenshotId: s.id }));
    await env.run({ ...c, assetIds: undefined, pins: eight, screenshots: crops });
    expect(editorContext(env.adapter.requests[0]).pins).toHaveLength(8);
    expect((await env.send({ ...c, assetIds: undefined, pins: undefined, screenshots: crops }, 'Look')).ok).toBe(false);
  });

  it('carries its pins into a typed “continue” on their page only, and on across the site once that was allowed', async () => {
    const env = await setup();
    const c = env.batch.context;
    const pins = c.pins!;
    const plain = { ...c, pins: undefined, screenshots: undefined, assetIds: undefined };
    const continued = async (context: ChatContext) => {
      const before = env.adapter.requests.length;
      await env.run(context, 'Continue');
      const req = env.adapter.requests[before];
      return { pins: editorContext(req).pins ?? [], images: userItems(req).at(-1)!.images ?? [] };
    };
    await env.run(c);
    env.unfinished();
    // On their page: the pins and their crop go on with it, each pin's images only as far as this request attached them.
    expect(await continued(plain)).toEqual({ pins: [pinFacts(pins[0], 1), pinFacts(pins[1], null)], images: [expect.anything()] });
    // On another page it carries neither: a request of its own there.
    await env.run(c);
    env.unfinished();
    expect(await continued({ ...plain, pageId: env.otherPageId })).toEqual({ pins: [], images: [] });
    // The result card's Continue, widened to the whole site part way through, goes on with the pins it was sent with.
    await env.run(c);
    env.unfinished();
    expect((await continued({ ...c, scope: 'site' })).pins).toHaveLength(2);
  });
});
