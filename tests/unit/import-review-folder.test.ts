import { describe, expect, it } from 'vitest';
import { fromFolders } from '../../src/renderer/src/lib/import-folder';

describe('Import Review folder line', () => {
  it('tells same-named photos apart by their last two folders', () => {
    expect(fromFolders(['/Users/a/Trips/Shoreline/IMG_8614.png', '/Users/a/Trips/Mussels/IMG_8614.png'])).toEqual([
      'Trips/Shoreline',
      'Trips/Mussels'
    ]);
    expect(fromFolders(['C:\\Photos\\Day 2\\IMG_8614.png'])).toEqual(['Photos/Day 2']);
  });
  it('grows the label until same-suffix folders differ', () => {
    const [a, b] = fromFolders(['/2025/DCIM/100APPLE/IMG_1.png', '/2026/DCIM/100APPLE/IMG_1.png']);
    expect(a).not.toBe(b);
    expect(a).toBe('2025/DCIM/100APPLE');
  });
  it('keeps growing past one round when ancestors also match', () => {
    const [a, b] = fromFolders(['/2025/archive/DCIM/100APPLE/IMG_1.png', '/2026/archive/DCIM/100APPLE/IMG_1.png']);
    expect([a, b]).toEqual(['2025/archive/DCIM/100APPLE', '2026/archive/DCIM/100APPLE']);
  });
  it('treats a backslash as a filename character on posix paths', () => {
    expect(fromFolders(['/Users/a/Photos/IMG\\8614.png'])).toEqual(['Users/a'.split('/').concat('Photos').slice(-2).join('/')]);
  });
  it('keeps two folders for files of different names, or in one folder, however deep (never the whole path)', () => {
    const tmp = '/private/var/folders/3v/abc/T/siteorigin-design-1/fixtures';
    expect(fromFolders([`${tmp}/IMG_1.png`, `${tmp}/IMG_2.heic`, `${tmp}/notes.pdf`])).toEqual([
      'siteorigin-design-1/fixtures',
      'siteorigin-design-1/fixtures',
      'siteorigin-design-1/fixtures'
    ]);
    // The same file chosen twice reads the same however much of its path is shown.
    expect(fromFolders([`${tmp}/IMG_1.png`, `${tmp}/IMG_1.png`])).toEqual(['siteorigin-design-1/fixtures', 'siteorigin-design-1/fixtures']);
    // Different names in folders that end alike are told apart by their names, not their paths.
    expect(fromFolders(['/2025/DCIM/100APPLE/IMG_1.png', '/2026/DCIM/100APPLE/IMG_2.png'])).toEqual(['DCIM/100APPLE', 'DCIM/100APPLE']);
  });
  it('is empty for a file with no folder', () => {
    expect(fromFolders(['IMG_8614.png', '/IMG_8614.png'])).toEqual(['', '']);
  });
});
