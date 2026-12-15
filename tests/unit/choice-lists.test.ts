import { describe, expect, it } from 'vitest';
import { fieldError, shareChoiceLists } from '@agent/macros';

const tones = 'default, muted, brand, inverse, accent, outline, soft, contrast, image, gradient';
const spaces = 'space.none, space.xs, space.sm, space.md, space.lg, space.xl, space.2xl, space.3xl';

describe('field problems that name the same choices (#2072)', () => {
  it('keeps one sentence ending before repair guidance and preserves the original field detail', () => {
    const issue = { field: 'nodes[10]', message: 'Rich text takes no tag.' };
    const outcome = fieldError([issue], 'Nothing was applied.');
    expect(outcome.content).toMatchObject({
      error: { message: 'nodes[10]: Rich text takes no tag. Nothing was applied.', details: { fields: [issue] } }
    });
    expect(fieldError([{ field: 'nodes[0]', message: 'Use gridTemplate' }], 'Try again.').content).toMatchObject({
      error: { message: 'nodes[0]: Use gridTemplate. Try again.' }
    });
  });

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

  it('shares a list of fields or items too, and says the rest of the problem as it was', () => {
    const fields = 'heading, subheading, body, image, imageAlt, primaryLink, secondaryLink, tone, layout';
    const issues = [
      { field: 'sections[0].props.titel', message: `Hero has no field "titel". Fields: ${fields}` },
      { field: 'sections[1].props.titel', message: `Hero has no field "titel". Fields: ${fields}` }
    ];
    const error = fieldError(issues, 'Nothing was applied.').content as {
      error: { message: string; details: { fields: Array<{ field: string; message: string }> } };
    };
    expect(error.error.details.fields).toEqual([
      issues[0],
      { field: 'sections[1].props.titel', message: 'Hero has no field "titel". Fields: the choices listed for sections[0].props.titel' }
    ]);
    expect(error.error.message.endsWith('Nothing was applied.')).toBe(true);
  });

  it('never shares two lists that only begin alike, whatever full stops their choices have', () => {
    const issues = [
      {
        field: 'a',
        message: 'Plan: must be one of Standard configuration with extra support, Professional configuration. Training included, Gold.'
      },
      {
        field: 'b',
        message: 'Plan: must be one of Standard configuration with extra support, Professional configuration. Training included, Platinum.'
      }
    ];
    expect(shareChoiceLists(issues)).toEqual(issues);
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
