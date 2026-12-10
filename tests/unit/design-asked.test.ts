/**
 * The design a publish or an export was asked for (#5406): a switch to another conversation's design that lands after
 * the author pressed it (while a folder is chosen, or before the request reached main) is seen when the project is
 * captured.
 */
import { describe, expect, it } from 'vitest';
import { designMoved, designSeen, onDesignAsked } from '../../src/main/design-asked';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('onDesignAsked', () => {
  it('sees a switch that landed after the request came in, through its asynchronous work', async () => {
    const session = { designPuts: 2 };
    const seen = await onDesignAsked(session, undefined, async () => {
      await tick();
      const before = designMoved(session);
      session.designPuts++;
      await tick();
      return [before, designMoved(session)];
    });
    expect(seen).toEqual([false, true]);
    // Outside any request: nothing to compare with.
    expect(designMoved(session)).toBe(false);
  });

  it('compares with the count the editor showed when it was pressed, not when it arrived', async () => {
    const session = { designPuts: 3 };
    // Pressed on 2: a switch landed on the way.
    expect(await onDesignAsked(session, 2, async () => designMoved(session))).toBe(true);
    expect(await onDesignAsked(session, 3, async () => designMoved(session))).toBe(false);
  });

  it('keeps the outer request’s count, and says nothing of another session', async () => {
    const session = { designPuts: 0 };
    const other = { designPuts: 0 };
    const seen = await onDesignAsked(session, undefined, async () => {
      session.designPuts++;
      return onDesignAsked(session, 1, async () => [designMoved(session), designMoved(other)]);
    });
    expect(seen).toEqual([true, false]);
  });

  it('runs the work as it is with no project open', async () => {
    expect(await onDesignAsked(null, 0, async () => 'done')).toBe('done');
    expect(await onDesignAsked(undefined, undefined, async () => 'done')).toBe('done');
  });
});

describe('designSeen', () => {
  it('takes only a whole count from the editor', () => {
    expect(designSeen(4)).toBe(4);
    expect(designSeen(0)).toBe(0);
    expect(designSeen(undefined)).toBeUndefined();
    // Something that is no count stops the capture rather than going unchecked.
    for (const bad of [-1, 1.5, '4', null, Number.NaN, Infinity]) expect(designSeen(bad)).toBe(-1);
    const session = { designPuts: 0 };
    return onDesignAsked(session, designSeen('0'), async () => expect(designMoved(session)).toBe(true));
  });
});
