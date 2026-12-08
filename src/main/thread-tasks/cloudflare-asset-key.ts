/**
 * A static asset's Cloudflare key (hosting/cloudflare-asset-key.ts), hashed in a task thread (#4286) so a website's
 * files, up to 25 MB each, never hold up the main process.
 */
import { assetKeyOf } from '../hosting/cloudflare-asset-key';
import type { ThreadTask } from '../thread-protocol';

export interface AssetKeyInput {
  bytes: Uint8Array;
  ext: string;
}

const cloudflareAssetKey: ThreadTask<AssetKeyInput, string> = ({ bytes, ext }) => ({ value: assetKeyOf(bytes, ext) });

export default cloudflareAssetKey;
