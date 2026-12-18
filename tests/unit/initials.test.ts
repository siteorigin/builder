/**
 * A person's initials as the editor marks someone with no picture (#6847): an author in the directory, a byline and the
 * co-author list, and a live session's guest.
 */
import { describe, expect, it } from 'vitest';
import { initialsOf } from '../../src/renderer/src/lib/initials';

describe('initialsOf', () => {
  it('takes the first letter of the first word and of the last', () => {
    expect(initialsOf('Hannah Wells')).toBe('HW');
    expect(initialsOf('Theo  van der Berg')).toBe('TB');
  });

  it('splits at hyphens as at spaces', () => {
    expect(initialsOf('Maria-Christina Vandenberghe-Okonkwo')).toBe('MO');
  });

  it('gives one letter for one word, in capitals', () => {
    expect(initialsOf('jo')).toBe('J');
  });

  it('keeps a letter made of two code units whole', () => {
    expect(initialsOf('𝒜da Lovelace')).toBe('𝒜L');
  });

  it('gives nothing for a name with nothing in it', () => {
    expect(initialsOf('   ')).toBe('');
    expect(initialsOf(' - ')).toBe('');
  });
});
