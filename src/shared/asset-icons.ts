import type { AssetRecord } from './types';

/**
 * An icon drawn from a single-colour SVG in the project's Assets (#2112), rather than one of the bundled icons. An icon
 * value stays a string, so bindings, lists and defaults carry it as they carry a bundled icon's name: a library SVG is
 * `asset:<assetId>`. The site draws it as a mask in the current text colour, so it takes the colour of the text around it.
 */
export const ASSET_ICON_PREFIX = 'asset:';

/** An asset ID as the library makes them (asset.add). */
const ASSET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/;

/** A library SVG's own file, as importing one stores it: sanitized on the way in (main/project/svg.ts). */
const SVG_FILE = /^static\/assets\/[a-z0-9][a-z0-9-]*\.svg$/;

/** The icon value naming library asset `assetId`. */
export const assetIconValue = (assetId: string): string => `${ASSET_ICON_PREFIX}${assetId}`;

/**
 * Whether a text names library asset `id` as an icon (#2112): `asset:<id>` as a whole string, in any quotes (code writes
 * it in any), its closing quote escaped too where code sits inside a document's JSON.
 */
export const namesSvgIcon = (text: string, id: string): boolean =>
  ['"', "'", '`'].some((q) => text.includes(`${q}${assetIconValue(id)}${q}`) || text.includes(`${q}${assetIconValue(id)}\\${q}`));

/** The asset ID an icon value names, when it is one in the `asset:<assetId>` form; whether that asset is fit to be one is isSvgIconAsset's. */
export function parseAssetIcon(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith(ASSET_ICON_PREFIX)) return undefined;
  const id = value.slice(ASSET_ICON_PREFIX.length);
  return ASSET_ID.test(id) ? id : undefined;
}

/** Whether a library asset can be drawn as an icon: an SVG picture whose file is one the library imported and sanitized. */
export function isSvgIconAsset(a: Pick<AssetRecord, 'kind' | 'mime' | 'file'> | undefined | null): boolean {
  return !!a && a.kind === 'image' && a.mime === 'image/svg+xml' && typeof a.file === 'string' && SVG_FILE.test(a.file);
}

/** The library SVG an icon value names, when it names one that is in the library and fit to be an icon. */
export function resolveAssetIcon(assets: Readonly<Record<string, AssetRecord>>, value: unknown): AssetRecord | undefined {
  const id = parseAssetIcon(value);
  if (id === undefined || !Object.hasOwn(assets, id)) return undefined;
  return isSvgIconAsset(assets[id]) ? assets[id] : undefined;
}

/**
 * Why a value in the `asset:` form can't be an icon, or undefined when it can (or is not in that form at all). Said so
 * an author or the assistant can tell a removed SVG from a picture that is no SVG.
 */
export function assetIconProblem(assets: Readonly<Record<string, AssetRecord>>, value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith(ASSET_ICON_PREFIX)) return undefined;
  const id = parseAssetIcon(value);
  if (id === undefined) return `"${value.slice(0, 80)}" is not a library icon: one is "asset:" followed by the ID of an SVG in Assets.`;
  if (!Object.hasOwn(assets, id)) return `there is no asset "${id}" in Assets for the icon "${value.slice(0, 80)}".`;
  const a = assets[id];
  if (!isSvgIconAsset(a)) return `"${a.name}" is not an SVG, so it can't be an icon. Only an SVG from Assets can.`;
  return undefined;
}

/** The public address of a library SVG's file in the site, root-relative ("/assets/mark-1a2b3c4d.svg"), as an image's is. */
export const assetIconPath = (a: Pick<AssetRecord, 'file'>): string => '/' + a.file.replace(/^static\//, '');
