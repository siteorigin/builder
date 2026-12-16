import { expect, it, vi } from 'vitest';

it('formats the redirect limit only for a site that needs the warning', async () => {
  vi.resetModules();
  const formats = vi.spyOn(Number.prototype, 'toLocaleString');
  try {
    const rules = await import('@generator/host-redirects');
    const limits = () => formats.mock.contexts.filter((n) => Number(n) === rules.CLOUDFLARE_RULES_MAX);
    expect(limits()).toHaveLength(0);
    expect(rules.excessRulesMessage()).toContain('2,000 rules');
    expect(rules.excessRulesMessage()).toContain('Cloudflare Pages');
    expect(limits()).toHaveLength(1);
  } finally {
    formats.mockRestore();
  }
});

it('only constructs segmenters for a cut that needs them and reuses them across entries', async () => {
  vi.resetModules();
  const created = vi.spyOn(Intl, 'Segmenter');
  try {
    const { startOfText } = await import('@generator/entry-summary');
    expect(startOfText('One short line')).toBe('One short line');
    expect(startOfText('one two three four', 12)).toBe('one two…');
    expect(created).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) expect(startOfText('abcdefghi', 5)).toBe('abcd…');
    expect(created.mock.calls.map(([, options]) => options?.granularity)).toEqual(['word', 'grapheme']);
  } finally {
    created.mockRestore();
  }
});
