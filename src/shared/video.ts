/**
 * Videos a page can show. Two hosts are supported, YouTube and Vimeo, whose videos always play in the host's own
 * player, which a visitor's browser loads from that host only when the visitor presses Play. A video file (#1899),
 * an MP4 or WebM clip from Assets or on the web at an https:// address, plays in the browser's own player instead.
 * The editor reads addresses here; the exported site runs its own copy of this reader (VIDEO_JS in
 * src/generator/video.ts), which tests keep in step with this one.
 */
import { isBinding, type AssetRecord, type ComponentDefinition, type VideoValue } from './types';
import { passesProps } from './embed';
import { videoFormat, type VideoFormat } from './video-files';

export type VideoProviderId = 'youtube' | 'vimeo';

export interface VideoProvider {
  id: VideoProviderId;
  /** The host's name, as authors and visitors know it. */
  name: string;
  /** Where a visitor's browser loads the player from when the video plays. */
  playerOrigin: string;
  /** Address forms an author can paste, for the inspector's help. */
  examples: string[];
}

export const VIDEO_PROVIDERS: Record<VideoProviderId, VideoProvider> = {
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    // YouTube's privacy-enhanced player: it sets no cookies until the video plays.
    playerOrigin: 'https://www.youtube-nocookie.com',
    examples: ['https://www.youtube.com/watch?v=…', 'https://youtu.be/…', 'https://www.youtube.com/shorts/…']
  },
  vimeo: {
    id: 'vimeo',
    name: 'Vimeo',
    playerOrigin: 'https://player.vimeo.com',
    examples: ['https://vimeo.com/…', 'https://player.vimeo.com/video/…']
  }
};

/** The hosts' names, for messages: "YouTube or Vimeo". */
export const VIDEO_PROVIDER_NAMES = Object.values(VIDEO_PROVIDERS)
  .map((p) => p.name)
  .join(' or ');

/** A YouTube or Vimeo video, as its address names it. */
export interface HostedVideo {
  provider: VideoProviderId;
  /** The host's ID for the video: 11 characters on YouTube, digits on Vimeo. */
  id: string;
  /** Vimeo's privacy hash, which an unlisted video's address carries. */
  hash?: string;
  /** Where playback starts, in whole seconds, when the address says. */
  start?: number;
}

/**
 * A video file the browser plays itself: an https:// address whose path ends in .mp4 or .webm, kept exactly as the
 * author gave it (a signed address's query included), or a file in the site (a library video, which the generator
 * gives as /assets/…).
 */
export interface VideoFile {
  provider: 'file';
  src: string;
  type: VideoFormat['mime'];
}

/** A supported video. */
export type VideoSource = HostedVideo | VideoFile;

/** What an author's video amounts to. */
export type VideoCheck =
  { status: 'empty' } | { status: 'unsupported'; message: string } | { status: 'ok'; source: VideoSource; asset?: AssetRecord };

const MAX_URL = 2048;
/** A video file's address may be longer, as a signed address for a private bucket is. */
export const MAX_FILE_URL = 8192;
/** A file in the site: a root-relative path, as the generator writes a library video's. */
const SITE_FILE = /^\/(?!\/)[^\\?#]*\.(mp4|webm)$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{1,12}$/;
const VIMEO_HASH = /^[0-9a-f]{6,32}$/i;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com']);
const VIMEO_HOSTS = new Set(['vimeo.com', 'player.vimeo.com']);
/** Paths whose next segment is the video ID on YouTube. */
const YOUTUBE_ID_PATHS = new Set(['embed', 'shorts', 'live', 'v', 'e']);
/** Player paths shaped like a video ID that play a playlist or a channel's stream instead. */
const YOUTUBE_NOT_VIDEOS = new Set(['videoseries', 'live_stream']);

/** A start time as YouTube and Vimeo write it ("90", "90s", "1m30s", "1h2m3s"), in seconds. */
export function parseStart(raw: string | null | undefined): number | undefined {
  const v = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (!v) return undefined;
  if (/^\d+$/.test(v)) return safeSeconds(Number(v));
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(v);
  if (!m || (!m[1] && !m[2] && !m[3])) return undefined;
  return safeSeconds(Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0));
}

/** Whole seconds a player address can carry and read back the same; anything else is no start time. */
const safeSeconds = (n: number): number | undefined => (Number.isSafeInteger(n) && n > 0 ? n : undefined);

function toUrl(raw: string): URL | null {
  let s = raw.trim();
  // Addresses are often pasted without their scheme: "youtu.be/…", "www.youtube.com/watch?v=…".
  if (s.startsWith('//')) s = 'https:' + s;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password || u.port) return null;
    return u;
  } catch {
    return null;
  }
}

function youtube(u: URL, host: string): HostedVideo | null {
  const parts = u.pathname.split('/').filter(Boolean);
  let id: string | undefined;
  if (host === 'youtu.be') id = parts[0];
  else if (parts[0] === 'watch') id = u.searchParams.get('v') ?? undefined;
  else if (parts.length >= 2 && YOUTUBE_ID_PATHS.has(parts[0])) id = parts[1];
  if (!id || !YOUTUBE_ID.test(id) || YOUTUBE_NOT_VIDEOS.has(id)) return null;
  const start = parseStart(u.searchParams.get('t') ?? u.searchParams.get('start'));
  return { provider: 'youtube', id, ...(start ? { start } : {}) };
}

function vimeo(u: URL, host: string): HostedVideo | null {
  const parts = u.pathname.split('/').filter(Boolean);
  let id: string | undefined;
  let hash: string | undefined;
  if (host === 'player.vimeo.com') {
    if (parts[0] !== 'video' || parts.length !== 2) return null;
    id = parts[1];
  } else if (parts[0] === 'channels' && parts.length === 3) {
    id = parts[2];
  } else if (parts[0] === 'groups' && parts[2] === 'videos' && parts.length === 4) {
    id = parts[3];
  } else if (parts.length === 1 || parts.length === 2) {
    // vimeo.com/{id}, or vimeo.com/{id}/{hash} for an unlisted video.
    id = parts[0];
    hash = parts[1];
  }
  // An unlisted video's hash may also come as ?h= on any of the forms.
  hash ??= u.searchParams.get('h') ?? undefined;
  if (!id || !VIMEO_ID.test(id)) return null;
  if (hash !== undefined && !VIMEO_HASH.test(hash)) return null;
  const start = parseStart(/^#t=(.+)$/.exec(u.hash)?.[1]);
  return { provider: 'vimeo', id, ...(hash ? { hash: hash.toLowerCase() } : {}), ...(start ? { start } : {}) };
}

/**
 * A video file at an https:// address, written out in full: its path ends in .mp4 or .webm (a query or fragment, as a
 * signed address has, may follow). Anything else, a plain-http or relative address among them, is no file.
 */
function videoFile(raw: string): VideoFile | null {
  const s = raw.trim();
  if (s.length > MAX_FILE_URL || !/^https:\/\//i.test(s) || s.includes('\\')) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
  const format = videoFormat(u.pathname);
  return format ? { provider: 'file', src: s, type: format.mime } : null;
}

/** A hosted video's address, read as YouTube or Vimeo write it, or null. */
function hostedVideo(raw: string): HostedVideo | null {
  if (raw.length > MAX_URL) return null;
  const u = toUrl(raw);
  if (!u) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be' || YOUTUBE_HOSTS.has(host)) return youtube(u, host);
  if (VIMEO_HOSTS.has(host)) return vimeo(u, host);
  return null;
}

/**
 * The supported video an author's address names: one YouTube or Vimeo video, or a video file at an https:// address.
 * Null for anything else (another host, a channel page, a page that is not a file, a hostile address).
 */
export function parseVideoUrl(raw: unknown): VideoSource | null {
  if (typeof raw !== 'string' || !raw.trim() || CONTROL.test(raw.trim())) return null;
  // A path in the site ("/youtu.be/…/tour.mp4") is no address of a video's host: only a library video names one.
  if (/^\/(?!\/)/.test(raw.trim())) return null;
  return hostedVideo(raw) ?? videoFile(raw);
}

/**
 * The video the site's player plays for the address it is given: what parseVideoUrl reads, and also a video file in
 * the site itself (a root-relative path, which is what the generator gives a library video as). This is the reader
 * the site's copy (VIDEO_JS) mirrors.
 */
export function parsePlayerUrl(raw: unknown): VideoSource | null {
  if (typeof raw === 'string' && SITE_FILE.test(raw) && !CONTROL.test(raw) && raw.length <= MAX_FILE_URL)
    return { provider: 'file', src: raw, type: videoFormat(raw)!.mime };
  return parseVideoUrl(raw);
}

/** Whether an address is empty, a supported video, or something the page cannot show, with a message that says why. */
export function checkVideoUrl(raw: unknown): VideoCheck {
  if (typeof raw !== 'string' || !raw.trim()) return { status: 'empty' };
  const source = parseVideoUrl(raw);
  if (source) return { status: 'ok', source };
  const s = raw.trim();
  // An address that names a video file, but not one the site can play from where it is.
  if (videoFormat(s.replace(/[?#].*$/, ''))) {
    if (/^http:\/\//i.test(s))
      return {
        status: 'unsupported',
        message: 'A video file must be on a secure address, one that starts with https://. Paste its https:// address.'
      };
    if (s.length > MAX_FILE_URL)
      return {
        status: 'unsupported',
        message: `This address is longer than ${MAX_FILE_URL.toLocaleString('en-US')} characters. Paste a shorter address for the video file.`
      };
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s))
      return {
        status: 'unsupported',
        message:
          'Paste the whole address of the video file, starting with https://. To play a file from your computer, add it to Assets and choose it here.'
      };
  }
  return {
    status: 'unsupported',
    message: `This address isn’t a ${VIDEO_PROVIDER_NAMES} video or an MP4 or WebM file. Paste the address of a single video from ${VIDEO_PROVIDER_NAMES}, or of a video file that ends in .mp4 or .webm.`
  };
}

/** Whether a value is a video property's value: a library video by ID, or an address (see VideoValue). */
export function isVideoValue(v: unknown): v is VideoValue {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== 1) return false;
  return (
    (keys[0] === 'assetId' && typeof (v as { assetId: unknown }).assetId === 'string') ||
    (keys[0] === 'url' && typeof (v as { url: unknown }).url === 'string')
  );
}

/** The library video a value chooses, by ID, or undefined for an address. */
export const videoAssetId = (v: unknown): string | undefined => (isVideoValue(v) && 'assetId' in v ? v.assetId : undefined);

/** The address a value holds, or '' for a library video or no video. */
export const videoAddress = (v: unknown): string => (isVideoValue(v) && 'url' in v ? v.url : '');

/** No video: what a video property is cleared to. */
export const NO_VIDEO: VideoValue = Object.freeze({ url: '' }) as VideoValue;

/** Where a library video is in the site, root-relative ("/assets/tour-1a2b3c4d.mp4"), or null when it is not one. */
export function videoAssetPath(asset: AssetRecord | undefined): string | null {
  if (asset?.kind !== 'video' || typeof asset.file !== 'string' || !asset.file.startsWith('static/assets/')) return null;
  const path = '/' + asset.file.slice('static/'.length);
  return SITE_FILE.test(path) ? path : null;
}

/**
 * Whether a video property's value is no video, one the page plays, or one it cannot, with a message that says why.
 * A library video plays while it is in Assets as a video.
 */
export function checkVideoValue(value: unknown, assets: Record<string, AssetRecord>): VideoCheck {
  if (!isVideoValue(value)) return { status: 'empty' };
  if ('url' in value) return checkVideoUrl(value.url);
  const asset = Object.hasOwn(assets, value.assetId) ? assets[value.assetId] : undefined;
  const src = videoAssetPath(asset);
  if (!asset || !src)
    return {
      status: 'unsupported',
      message: asset
        ? `“${asset.name}” is not a video. Choose a video from Assets.`
        : 'The video chosen from Assets is no longer there. Choose another video, or paste an address.'
    };
  return { status: 'ok', source: { provider: 'file', src, type: videoFormat(src)!.mime }, asset };
}

/**
 * The player's address. Every parameter is built here from parsed parts, never copied from the author's address.
 * `autoplay` is for a player loaded by the visitor's own click, so one click starts the video.
 */
export function videoEmbedUrl(source: HostedVideo, opts: { autoplay?: boolean } = {}): string {
  const params = new URLSearchParams();
  if (source.provider === 'youtube') {
    if (opts.autoplay) params.set('autoplay', '1');
    if (source.start) params.set('start', String(source.start));
    const q = params.toString();
    return `${VIDEO_PROVIDERS.youtube.playerOrigin}/embed/${source.id}${q ? `?${q}` : ''}`;
  }
  if (source.hash) params.set('h', source.hash);
  // Vimeo's player stops tracking the visitor with dnt.
  params.set('dnt', '1');
  if (opts.autoplay) params.set('autoplay', '1');
  return `${VIDEO_PROVIDERS.vimeo.playerOrigin}/video/${source.id}?${params.toString()}${source.start ? `#t=${source.start}s` : ''}`;
}

/** The video's own page on its host, for a visitor who would rather watch it there. */
export function videoWatchUrl(source: HostedVideo): string {
  if (source.provider === 'youtube') return `https://www.youtube.com/watch?v=${source.id}${source.start ? `&t=${source.start}s` : ''}`;
  return `https://vimeo.com/${source.id}${source.hash ? `/${source.hash}` : ''}${source.start ? `#t=${source.start}s` : ''}`;
}

/**
 * Whether a frame address is exactly a player address this builder writes (with or without autoplay), so the
 * editor's preview may load it inside the previewed page. Any other parameter, path or host is refused.
 */
export function isVideoPlayerUrl(raw: unknown): boolean {
  if (typeof raw !== 'string' || !Object.values(VIDEO_PROVIDERS).some((p) => raw.startsWith(p.playerOrigin + '/'))) return false;
  const source = parseVideoUrl(raw);
  return !!source && source.provider !== 'file' && (videoEmbedUrl(source) === raw || videoEmbedUrl(source, { autoplay: true }) === raw);
}

/** Where a visitor's browser loads the player from, as a person reads it. */
const playerHost = (p: VideoProviderId) => new URL(VIDEO_PROVIDERS[p].playerOrigin).host;

/** What the inspector says at a video's fields: an error replaces the field's description, a hint adds to what it says. */
export interface VideoFieldNotes {
  url?: { hint?: string; error?: string };
  title?: { error?: string };
}

/** Where an address's file is served from, as a person reads it ("cdn.example.com"). */
const fileHost = (src: string): string => {
  try {
    return new URL(src).host;
  } catch {
    return '';
  }
};

/**
 * The inspector's word on a video's title and address: whether the video is one visitors can play, where their browser
 * loads it from, and that a video needs a title for screen readers. Only a file shows a playback (videoHiddenProps).
 */
export function videoFieldNotes(props: Record<string, unknown>, assets: Record<string, AssetRecord>): VideoFieldNotes {
  const check = checkVideoValue(props.url, assets);
  if (check.status === 'empty') return {};
  if (check.status === 'unsupported') return { url: { error: `${check.message} Visitors see no video until then.` } };
  const untitled = typeof props.title !== 'string' || !props.title.trim();
  if (check.source.provider === 'file') {
    const host = check.asset ? '' : fileHost(check.source.src);
    const notes: VideoFieldNotes = {
      url: {
        hint: check.asset
          ? `“${check.asset.name}” from Assets, played in the site’s own player.`
          : `A video file, played in the site’s own player. Visitors’ browsers load it from ${host}.`
      }
    };
    if (untitled) notes.title = { error: 'Add a title that says what the video is. Screen readers announce it as the video’s name.' };
    return notes;
  }
  const name = VIDEO_PROVIDERS[check.source.provider].name;
  const notes: VideoFieldNotes = {
    url: {
      hint: `A ${name} video. Visitors’ browsers load ${name}’s player from ${playerHost(check.source.provider)} only when they press Play, in Preview or on your published site. Edit never plays it.`
    }
  };
  if (untitled)
    notes.title = { error: `Add a title that says what the video is. Without one, screen readers announce only “Video from ${name}”.` };
  return notes;
}

/** The theme's videos: the Video section and the Compact video block, which show the same player. */
export const isVideoContract = (componentId: string | undefined): boolean => componentId === 'media.video' || componentId === 'block.video';

/**
 * The video properties its Content leaves out: the playback, unless the video is a file the site's own player plays.
 * No video, one it cannot play, and a YouTube or Vimeo video, which plays in its host's player, take none. The
 * playback keeps its value for a switch back, and a video bound to data, only known where the page renders, leaves it in.
 */
export function videoHiddenProps(
  def: ComponentDefinition | undefined,
  props: Record<string, unknown>,
  assets: Record<string, AssetRecord>
): string[] {
  // The theme's video, or a copy of it made unique (its provenance names the video), with the video and playback it
  // passes to the player.
  if (
    !def ||
    !(
      isVideoContract(def.componentId) ||
      (isVideoContract(def.provenance?.componentId) && passesProps(def.source, 'VideoPlayer', ['url', 'playback']))
    )
  )
    return [];
  if (def.properties.url?.type !== 'video' || def.properties.playback?.type !== 'enum') return [];
  const value = props.url ?? def.properties.url.default;
  if (isBinding(value)) return [];
  const check = checkVideoValue(value, assets);
  return check.status === 'ok' && check.source.provider === 'file' ? [] : ['playback'];
}
