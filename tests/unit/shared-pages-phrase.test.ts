import { describe, expect, it } from 'vitest';
import { sharedPagesPhrase } from '../../src/renderer/src/panels/inspector/scopes';

describe('sharedPagesPhrase', () => {
  it('uses the singular verb for one page', () => {
    expect(sharedPagesPhrase(1)).toBe('the 1 page that uses it');
  });
  it('keeps the plural form for more', () => {
    expect(sharedPagesPhrase(4)).toBe('all 4 pages that use it');
  });
});
