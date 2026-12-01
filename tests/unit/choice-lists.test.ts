import { describe, expect, it } from 'vitest';
import { fieldError, shareChoiceLists } from '@agent/macros';

const tones = 'default, muted, brand, inverse, accent, outline, soft, contrast, image, gradient';
const spaces = 'space.none, space.xs, space.sm, space.md, space.lg, space.xl, space.2xl, space.3xl';

describe('field problems that name the same choices (#2072)', () => {
  it('writes each list of choices once, the later problems naming the field that has it', () => {
    const issues = [
      { field: 'sections[0].props.tone', message: `Tone: must be one of ${tones}.` },
      { field: 'sections[1].props.tone', message: `Tone: must be one of ${tones}.` },
      { field: 'sections[2].props.gap', message: `Gap: there is no token "space.huge". Use one of: ${spaces}.` },
      { field: 'sections[3].props.gap', message: `Gap: there is no token "space.giant". Use one of: ${spaces}.` },
      { field: 'sections[4].props.tone', message: `Tone: must be one of ${tones}.` }
    ];
    const shared = shareChoiceLists(issues);
    expect(shared[0]).toBe(issues[0]);
    expect(shared[1].message).toBe('Tone: must be one of the choices listed for sections[0].props.tone.');
    expect(shared[2]).toBe(issues[2]);
    // A token's dots are part of the list, which ends at the sentence's full stop.
    expect(shared[3].message).toBe('Gap: there is no token "space.giant". Use one of: the choices listed for sections[2].props.gap.');
    expect(shared[4].message).toBe('Tone: must be one of the choices listed for sections[0].props.tone.');
    const error = fieldError(issues, 'Nothing was applied.');
    const text = JSON.stringify(error.content);
    expect(text.split(tones).length - 1).toBe(2);
    expect(text.split(spaces).length - 1).toBe(2);
    expect(text.length).toBeLessThan(JSON.stringify(issues).length * 2);
  });

  it('keeps two different lists, and short ones, as they are', () => {
    const issues = [
      { field: 'a', message: `Tone: must be one of ${tones}.` },
      { field: 'b', message: `Width: must be one of ${tones.replace('gradient', 'wide')}.` },
      { field: 'c', message: 'Size: must be one of sm, md, lg.' },
      { field: 'd', message: 'Size: must be one of sm, md, lg.' }
    ];
    expect(shareChoiceLists(issues)).toEqual(issues);
  });
});
