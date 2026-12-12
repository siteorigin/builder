import { describe, expect, it } from 'vitest';
import type { PropSchema } from '@shared/types';
import { isMotionProp, motionLast, placementOrder } from '../../src/renderer/src/lib/component-contract';

const text = (label: string, group = 'Text'): PropSchema => ({ type: 'string', label, default: '', group }) as PropSchema;
const choice = (label: string, values: string[], group = 'Text'): PropSchema =>
  ({ type: 'enum', label, default: values[0], options: values.map((value) => ({ value, label: value })), group }) as PropSchema;

// A split hero as a theme declares it: the heading's entrance between the heading and its supporting text.
const hero: Record<string, PropSchema> = {
  eyebrow: text('Eyebrow'),
  heading: text('Heading'),
  headingLevel: choice('Heading level', ['h1', 'h2']),
  headingEntrance: choice('Heading entrance', ['none', 'words']),
  lead: text('Supporting text'),
  primaryLabel: text('Primary button label', 'Actions')
};

describe("a placement's Content order", () => {
  it('knows an entrance by its key or its label, and nothing else as one', () => {
    expect(isMotionProp('headingEntrance', hero.headingEntrance)).toBe(true);
    expect(isMotionProp('reveal', choice('Image entrance', ['none', 'settle']))).toBe(true);
    expect(isMotionProp('headingLevel', hero.headingLevel)).toBe(false);
    // A text field that happens to mention an entrance is words the page shows, not a motion setting.
    expect(isMotionProp('entrance', text('Entrance'))).toBe(false);
  });

  it('puts a heading and its supporting text together, with the entrance after the heading level', () => {
    expect(motionLast(hero, placementOrder({ properties: hero }))).toEqual([
      'eyebrow',
      'heading',
      'lead',
      'primaryLabel',
      'headingLevel',
      'headingEntrance'
    ]);
  });
});
