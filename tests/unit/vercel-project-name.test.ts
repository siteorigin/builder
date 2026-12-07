import { describe, expect, it } from 'vitest';
import { VERCEL_PROJECT_NAME_RE } from '../../src/main/hosting/vercel';
import { vercelProjectName } from '@shared/vercel-name';

describe('the project name suggested to Vercel (#2501)', () => {
  it('makes a name Vercel takes from the website’s name', () => {
    expect(vercelProjectName('Harbour Lane Studio')).toBe('harbour-lane-studio');
    expect(vercelProjectName('Café — Zoë & Co.')).toBe('cafe-zoe-co.');
    expect(vercelProjectName('a --- b')).toBe('a-b');
    for (const name of ['Harbour Lane Studio', 'Café — Zoë & Co.', 'a --- b'])
      expect(vercelProjectName(name)).toMatch(VERCEL_PROJECT_NAME_RE);
  });

  it('keeps to Vercel’s 100 characters, with no hyphen left at the end of the cut', () => {
    expect(vercelProjectName('x'.repeat(200))).toBe('x'.repeat(100));
    expect(vercelProjectName(`${'x'.repeat(99)} yz`)).toBe('x'.repeat(99));
  });

  it('suggests nothing for a name written in Japanese', () => {
    expect(vercelProjectName('株式会社')).toBe('');
  });
});
