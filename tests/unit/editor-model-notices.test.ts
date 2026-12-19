import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error The model publisher runs as a standalone JavaScript module.
import { checkModelNotices } from '../../scripts/models/notices.mjs';

describe('the published Studio One model bundle', () => {
  const licence = readFileSync(join(__dirname, '../../build/licences/qwen3.5.LICENSE'), 'utf8');
  const origins = 'Based on Qwen/Qwen3.5-0.8B, Qwen/Qwen3.5-2B and Qwen/Qwen3.5-4B.';
  const changes = 'SiteOrigin adapted the language weights for Studio and quantized the result.';
  const text = [origins, changes, licence, 'Engine notices'].join('\n\n');

  it('accepts the upstream licence, all three bases and the notice of changes on either platform', () => {
    expect(licence).toContain('Copyright 2026 Alibaba Cloud');
    expect(() => checkModelNotices(text)).not.toThrow();
    expect(() => checkModelNotices(text.replaceAll('\n', '\r\n'))).not.toThrow();
  });

  it('rejects a rebranded package with missing attribution, missing changes or only a link to Apache', () => {
    for (const missing of [
      'Qwen/Qwen3.5-0.8B',
      'Qwen/Qwen3.5-2B',
      'Qwen/Qwen3.5-4B',
      changes,
      'quantized',
      'Copyright 2026 Alibaba Cloud',
      '4. Redistribution.'
    ]) {
      expect(() => checkModelNotices(text.replace(missing, ''))).toThrow(/notices/i);
    }
    expect(() => checkModelNotices(origins + changes + 'https://www.apache.org/licenses/LICENSE-2.0')).toThrow(/notices/i);
  });
});
