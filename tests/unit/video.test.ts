import { describe, expect, it } from 'vitest';
import {
  checkVideoUrl,
  checkVideoValue,
  isVideoValue,
  parsePlayerUrl,
  parseStart,
  parseVideoUrl,
  videoAssetPath,
  videoEmbedUrl,
  videoWatchUrl,
  type HostedVideo
} from '@shared/video';
import type { AssetRecord } from '@shared/types';

const YT = 'dQw4w9WgXcQ';

describe('video addresses', () => {
  it.each([
    [`https://www.youtube.com/watch?v=${YT}`, YT],
    [`https://youtube.com/watch?v=${YT}&list=PL123&index=2`, YT],
    [`https://m.youtube.com/watch?v=${YT}`, YT],
    [`https://youtu.be/${YT}`, YT],
    ['https://youtu.be/aB3_x-9ZkQ0', 'aB3_x-9ZkQ0'],
    ['https://www.youtube.com/shorts/Zz9-_aaBBcc', 'Zz9-_aaBBcc'],
    [`https://youtu.be/${YT}?si=abc`, YT],
    [`https://www.youtube.com/embed/${YT}`, YT],
    [`https://www.youtube-nocookie.com/embed/${YT}`, YT],
    [`https://www.youtube.com/shorts/${YT}`, YT],
    [`https://www.youtube.com/live/${YT}`, YT],
    [`youtu.be/${YT}`, YT],
    [`www.youtube.com/watch?v=${YT}`, YT],
    [`  https://www.youtube.com/watch?v=${YT}  `, YT]
  ])('reads the YouTube video in %s', (url, id) => {
    expect(parseVideoUrl(url)).toMatchObject({ provider: 'youtube', id });
  });

  it.each([
    ['https://vimeo.com/76979871', { id: '76979871' }],
    ['https://www.vimeo.com/76979871', { id: '76979871' }],
    ['https://vimeo.com/76979871/1a2b3c4d5e', { id: '76979871', hash: '1a2b3c4d5e' }],
    ['https://player.vimeo.com/video/76979871', { id: '76979871' }],
    ['https://player.vimeo.com/video/123456789012', { id: '123456789012' }],
    ['https://vimeo.com/1', { id: '1' }],
    ['https://player.vimeo.com/video/76979871?h=1a2b3c4d5e', { id: '76979871', hash: '1a2b3c4d5e' }],
    ['https://vimeo.com/channels/staffpicks/76979871', { id: '76979871' }],
    ['https://vimeo.com/groups/shortfilms/videos/76979871', { id: '76979871' }],
    ['vimeo.com/76979871', { id: '76979871' }]
  ])('reads the Vimeo video in %s', (url, want) => {
    const got = parseVideoUrl(url);
    expect(got).toMatchObject({ provider: 'vimeo', ...want });
    if (!('hash' in want)) expect((got as HostedVideo | null)?.hash).toBeUndefined();
  });

  it.each([
    '',
    '   ',
    'not a url',
    'https://www.youtube.com/',
    'https://www.youtube.com/@studio',
    'https://www.youtube.com/playlist?list=PL123',
    // Player paths shaped like a video ID: a playlist and a channel's live stream.
    'https://www.youtube.com/embed/videoseries?list=PL123',
    'https://www.youtube-nocookie.com/embed/videoseries?list=PL123',
    'https://www.youtube.com/embed/live_stream?channel=UC1234567890',
    'https://vimeo.com/1234567890123',
    'https://www.youtube.com/watch?v=short',
    `https://www.youtube.com/watch?v=${YT}x`,
    `https://youtube.com.evil.example/watch?v=${YT}`,
    `https://evil.example/youtube.com/watch?v=${YT}`,
    `https://user:pass@www.youtube.com/watch?v=${YT}`,
    `https://www.youtube.com:8443/watch?v=${YT}`,
    `javascript:alert(1)//youtu.be/${YT}`,
    `data:text/html,youtu.be/${YT}`,
    `ftp://youtu.be/${YT}`,
    `https://youtu.be/${YT.slice(0, 10)}"><script>`,
    'https://vimeo.com/',
    'https://vimeo.com/studio',
    'https://vimeo.com/76979871/not-a-hash!',
    'https://player.vimeo.com/video/abc',
    'https://vimeo.com.evil.example/76979871',
    `https://www.you\ntube.com/watch?v=${YT}`,
    // Not a video file the site can play from where it is.
    'http://example.com/video.mp4',
    'example.com/video.mp4',
    '//cdn.example.com/video.mp4',
    '/assets/tour-1a2b3c4d.mp4',
    'https://example.com/tour.mov',
    'https://example.com/tour.mp4/',
    'https://example.com/watch?file=tour.mp4',
    'https://user:pass@cdn.example.com/tour.mp4',
    'https://:secret@cdn.example.com/tour.mp4',
    // A path in the site that looks like a hosted address: only the library names a site file.
    '/youtu.be/dQw4w9WgXcQ/tour.mp4',
    '/youtu.be/dQw4w9WgXcQ',
    'https://cdn.example.com\\tour.mp4',
    'ftp://cdn.example.com/tour.mp4',
    'javascript:alert(1)//x.mp4'
  ])('refuses %j', (url) => {
    expect(parseVideoUrl(url)).toBeNull();
  });

  it('refuses values that are not text', () => {
    expect(parseVideoUrl(undefined)).toBeNull();
    expect(parseVideoUrl({ url: `https://youtu.be/${YT}` })).toBeNull();
    expect(parseVideoUrl('https://youtu.be/' + 'x'.repeat(3000))).toBeNull();
    // The limit is on the whole address: a long but valid one is read, one character more is not.
    const at = (n: number) => `https://youtu.be/${YT}?si=` + 'a'.repeat(n - `https://youtu.be/${YT}?si=`.length);
    expect(parseVideoUrl(at(2048))).toMatchObject({ id: YT });
    expect(parseVideoUrl(at(2049))).toBeNull();
  });

  it('keeps the start time an address carries', () => {
    const start = (url: string) => (parseVideoUrl(url) as HostedVideo | null)?.start;
    expect(start(`https://youtu.be/${YT}?t=90`)).toBe(90);
    expect(start(`https://www.youtube.com/watch?v=${YT}&t=1m30s`)).toBe(90);
    expect(start(`https://www.youtube.com/embed/${YT}?start=42`)).toBe(42);
    expect(start('https://vimeo.com/76979871#t=1m5s')).toBe(65);
    expect(start(`https://youtu.be/${YT}?t=0`)).toBeUndefined();
    expect(start(`https://youtu.be/${YT}?t=soon`)).toBeUndefined();
    expect(parseStart('1h2m3s')).toBe(3723);
    expect(parseStart('m')).toBeUndefined();
    // A time too large to write back exactly is no start time.
    expect(parseStart(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseStart('9007199254740993')).toBeUndefined();
    expect(parseStart('99999999999999999h')).toBeUndefined();
  });

  it('builds the player address from the parsed parts only', () => {
    expect(videoEmbedUrl({ provider: 'youtube', id: YT })).toBe(`https://www.youtube-nocookie.com/embed/${YT}`);
    expect(videoEmbedUrl({ provider: 'youtube', id: YT, start: 90 })).toBe(`https://www.youtube-nocookie.com/embed/${YT}?start=90`);
    expect(videoEmbedUrl({ provider: 'youtube', id: YT, start: 90 }, { autoplay: true })).toBe(
      `https://www.youtube-nocookie.com/embed/${YT}?autoplay=1&start=90`
    );
    expect(videoEmbedUrl({ provider: 'vimeo', id: '76979871' })).toBe('https://player.vimeo.com/video/76979871?dnt=1');
    expect(videoEmbedUrl({ provider: 'vimeo', id: '76979871', hash: '1a2b3c4d5e', start: 65 }, { autoplay: true })).toBe(
      'https://player.vimeo.com/video/76979871?h=1a2b3c4d5e&dnt=1&autoplay=1#t=65s'
    );
    // Other parameters of the pasted address never reach the player.
    const parsed = parseVideoUrl(`https://www.youtube.com/watch?v=${YT}&autoplay=1&mute=0&origin=https://evil.example`) as HostedVideo;
    expect(videoEmbedUrl(parsed)).toBe(`https://www.youtube-nocookie.com/embed/${YT}`);
  });

  it('links to the video on its host', () => {
    expect(videoWatchUrl({ provider: 'youtube', id: YT, start: 5 })).toBe(`https://www.youtube.com/watch?v=${YT}&t=5s`);
    expect(videoWatchUrl({ provider: 'vimeo', id: '76979871', hash: 'abcdef12' })).toBe('https://vimeo.com/76979871/abcdef12');
    expect(videoWatchUrl({ provider: 'vimeo', id: '76979871', hash: 'abcdef12', start: 65 })).toBe(
      'https://vimeo.com/76979871/abcdef12#t=65s'
    );
  });

  it('says whether an address is empty, supported, or not', () => {
    expect(checkVideoUrl('')).toEqual({ status: 'empty' });
    expect(checkVideoUrl(undefined)).toEqual({ status: 'empty' });
    expect(checkVideoUrl(' \t ')).toEqual({ status: 'empty' });
    expect(checkVideoUrl(`https://youtu.be/${YT}`)).toMatchObject({ status: 'ok', source: { provider: 'youtube', id: YT } });
    expect(checkVideoUrl('https://example.com/tour.mp4')).toMatchObject({
      status: 'ok',
      source: { provider: 'file', src: 'https://example.com/tour.mp4', type: 'video/mp4' }
    });
    expect(checkVideoUrl('https://example.com/loop.webm')).toMatchObject({
      status: 'ok',
      source: { provider: 'file', type: 'video/webm' }
    });
    const bad = checkVideoUrl('https://example.com/tour.html');
    expect(bad.status).toBe('unsupported');
    expect(bad.status === 'unsupported' && bad.message).toMatch(/YouTube or Vimeo video or an MP4 or WebM file/);
  });

  it('says why a video file’s address cannot play from where it is', () => {
    const message = (url: string) => {
      const c = checkVideoUrl(url);
      return c.status === 'unsupported' ? c.message : c.status;
    };
    expect(message('http://cdn.example.com/tour.mp4')).toMatch(/starts with https:\/\//);
    expect(message('http://cdn.example.com/tour.mp4?sig=1')).toMatch(/starts with https:\/\//);
    expect(message('cdn.example.com/tour.webm')).toMatch(/whole address of the video file, starting with https:\/\/.*add it to Assets/);
    expect(message('/assets/tour-1a2b3c4d.mp4')).toMatch(/add it to Assets and choose it here/);
    expect(message(`https://cdn.example.com/${'a'.repeat(8200)}.mp4`)).toMatch(/longer than 8,192 characters/);
  });
});

describe('video files (#1899)', () => {
  it.each([
    ['https://media.example.com/tour.mp4', 'video/mp4'],
    ['https://media.example.com/clips/Loop.WEBM', 'video/webm'],
    ['https://cdn.example.com:8443/tour.mp4', 'video/mp4'],
    ['https://pub-1234.r2.dev/2026/demo.mp4#t=5', 'video/mp4'],
    ['  https://media.example.com/tour.mp4  ', 'video/mp4'],
    ['HTTPS://media.example.com/tour.webm', 'video/webm']
  ])('plays %j natively', (url, type) => {
    expect(parseVideoUrl(url)).toEqual({ provider: 'file', src: url.trim(), type });
  });

  it('keeps a signed address exactly as it was given, query and all', () => {
    const signed =
      'https://bucket.s3.amazonaws.com/demo.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA%2F20261129&X-Amz-Signature=ab%2Fcd&a=1&a=2';
    expect(parseVideoUrl(signed)).toEqual({ provider: 'file', src: signed, type: 'video/mp4' });
    // Longer than a hosted video's address may be, within a file's limit.
    const long = `https://cdn.example.com/demo.webm?token=${'x'.repeat(4000)}`;
    expect(parseVideoUrl(long)).toMatchObject({ provider: 'file', src: long });
    expect(parseVideoUrl(`https://cdn.example.com/demo.webm?token=${'x'.repeat(8192)}`)).toBeNull();
    // The limit is on the whole address: one exactly at it plays, one character more does not.
    const at = (n: number) => `https://cdn.example.com/demo.mp4?sig=${'s'.repeat(n - 'https://cdn.example.com/demo.mp4?sig='.length)}`;
    expect(parseVideoUrl(at(8192))).toMatchObject({ provider: 'file', src: at(8192) });
    expect(parseVideoUrl(at(8193))).toBeNull();
  });

  it('plays a file of the site only where the generator gives one, as the site’s player does', () => {
    expect(parsePlayerUrl('/assets/tour-1a2b3c4d.mp4')).toEqual({ provider: 'file', src: '/assets/tour-1a2b3c4d.mp4', type: 'video/mp4' });
    expect(parsePlayerUrl('https://media.example.com/tour.webm')).toMatchObject({ provider: 'file', type: 'video/webm' });
    expect(parsePlayerUrl(`https://youtu.be/${YT}`)).toMatchObject({ provider: 'youtube', id: YT });
    // The site's player reads a site path as a file of the site, never as a host's address.
    expect(parsePlayerUrl(`/youtu.be/${YT}/tour.mp4`)).toMatchObject({ provider: 'file', src: `/youtu.be/${YT}/tour.mp4` });
    expect(parsePlayerUrl(`/youtu.be/${YT}`)).toBeNull();
    for (const refused of [
      '//cdn.example.com/tour.mp4',
      '/assets/tour.mov',
      '/assets/a\u0001.mp4',
      ' /assets/tour.mp4',
      '/assets/tour.mp4?x=1'
    ])
      expect(parsePlayerUrl(refused)).toBeNull();
  });

  const video = (over: Partial<AssetRecord> = {}): AssetRecord => ({
    id: 'v1',
    name: 'Studio tour',
    file: 'static/assets/studio-tour-1a2b3c4d.mp4',
    mime: 'video/mp4',
    bytes: 1000,
    hash: 'h',
    kind: 'video',
    createdAt: '2026-11-29T00:00:00Z',
    ...over
  });

  it('reads a video value: a library video by its ID, or an address, never both', () => {
    expect(isVideoValue({ url: '' })).toBe(true);
    expect(isVideoValue({ assetId: 'v1' })).toBe(true);
    for (const not of [null, '', 'https://x', { assetId: 'v1', url: '' }, { assetId: null }, { url: 1 }, { assetId: 'v1', alt: '' }, []])
      expect(isVideoValue(not)).toBe(false);
    const assets = {
      v1: video(),
      p1: { ...video({ id: 'p1', kind: 'image', mime: 'image/png', file: 'static/assets/p-1a2b3c4d.png', name: 'Photo' }) }
    };
    expect(checkVideoValue({ assetId: 'v1' }, assets)).toMatchObject({
      status: 'ok',
      source: { provider: 'file', src: '/assets/studio-tour-1a2b3c4d.mp4', type: 'video/mp4' }
    });
    expect(checkVideoValue({ assetId: 'gone' }, assets)).toMatchObject({
      status: 'unsupported',
      message: expect.stringMatching(/no longer there/)
    });
    expect(checkVideoValue({ assetId: 'p1' }, assets)).toMatchObject({
      status: 'unsupported',
      message: expect.stringMatching(/“Photo” is not a video/)
    });
    expect(checkVideoValue({ url: `https://youtu.be/${YT}` }, assets)).toMatchObject({ status: 'ok', source: { provider: 'youtube' } });
    expect(checkVideoValue({ url: '' }, assets)).toEqual({ status: 'empty' });
    expect(videoAssetPath(video({ file: 'static/elsewhere/x.mp4' }))).toBeNull();
    expect(videoAssetPath(video({ file: 'static/assets/x.mov' }))).toBeNull();
    expect(videoAssetPath(video({ kind: 'image' }))).toBeNull();
  });
});
