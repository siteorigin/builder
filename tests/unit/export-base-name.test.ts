import { describe, expect, it } from 'vitest';
import { exportBaseName } from '@shared/project-name';

describe('exportBaseName', () => {
  it('keeps non-Latin words in the default export name', () => {
    expect(exportBaseName('مؤسسة المشرق الثقافية')).toBe('مؤسسة-المشرق-الثقافية');
    expect(exportBaseName('アルプス国際クリニック')).toContain('アルプス');
    expect(exportBaseName('My Site')).toBe('my-site');
  });
  it('falls back when nothing survives', () => {
    expect(exportBaseName('🌸🌸')).toBe('website');
    expect(exportBaseName('🌸', 'people')).toBe('people');
  });
});
