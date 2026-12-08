/**
 * The editor's rules for media hosts (#4644): the source Assets shows of the one kept, the breadcrumbs of a folder, the
 * cap on a drop, and which hosted files a video or audio field can take.
 */
import { describe, expect, it } from 'vitest';
import {
  folderCrumbs,
  hostedPickProblem,
  PROJECT_SOURCE,
  sourceShown,
  uploadCountProblem
} from '../../src/renderer/src/lib/media-host-rules';
import type { MediaHostConnection, MediaHostFile } from '../../src/shared/media-hosts';

const host = {
  id: 'mh_' + 'a'.repeat(24),
  provider: 'bunny',
  label: 'z',
  publicBaseUrl: null,
  zone: 'z',
  storageHost: 'storage.bunnycdn.com'
} as MediaHostConnection;
const file = (name: string, url: string | null = `https://cdn.example.com/${name}`): MediaHostFile => ({
  key: name,
  name,
  size: 1,
  modified: null,
  url
});

describe('media host sources', () => {
  it('shows the source kept while it is connected, and while the list is not known, else Project', () => {
    expect(sourceShown(host.id, [host])).toBe(host.id);
    expect(sourceShown(host.id, null)).toBe(host.id);
    expect(sourceShown(host.id, [])).toBe(PROJECT_SOURCE);
    expect(sourceShown(PROJECT_SOURCE, [host])).toBe(PROJECT_SOURCE);
  });

  it('leads a folder back to the top a folder at a time', () => {
    expect(folderCrumbs('')).toEqual([]);
    expect(folderCrumbs('a/b c/')).toEqual([
      { key: 'a/', name: 'a' },
      { key: 'a/b c/', name: 'b c' }
    ]);
  });

  it('uploads at most 100 dropped files at once', () => {
    expect(uploadCountProblem(100)).toBeNull();
    expect(uploadCountProblem(101)).toMatch(/at most 100 files.*101 were dropped/);
  });

  it('lets a field take only a file it plays, at a public address', () => {
    expect(hostedPickProblem(file('a.mp4'), 'video')).toBeNull();
    expect(hostedPickProblem(file('a.webm'), 'video')).toBeNull();
    expect(hostedPickProblem(file('a.mov'), 'video')).not.toBeNull();
    expect(hostedPickProblem(file('a.mp3'), 'video')).not.toBeNull();
    expect(hostedPickProblem(file('a.mp4', null), 'video')).toBe('No public address.');
    expect(hostedPickProblem(file('a.mp3'), 'audio')).toBeNull();
    expect(hostedPickProblem(file('a.mp4'), 'audio')).not.toBeNull();
  });
});
