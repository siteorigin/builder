/**
 * A static asset's Cloudflare key (hosting/cloudflare-asset-key.ts), hashed in a task thread (#4286) so a website's
 * files, up to 25 MB each, never hold up the main process. The bytes hashed come back with the key, moved rather than
 * copied, so an upload sends exactly the bytes its key names.
 */
import { assetKeyOf } from '../hosting/cloudflare-asset-key';
import type { ThreadTask } from '../thread-protocol';

export interface AssetKeyInput {
  bytes: Uint8Array;
  ext: string;
}

const cloudflareAssetKey: ThreadTask<AssetKeyInput, { key: string; bytes: Uint8Array }> = ({ bytes, ext }) => {
  const key = assetKeyOf(bytes, ext);
  return { value: { key, bytes }, transfer: [bytes] };
};

export default cloudflareAssetKey;
