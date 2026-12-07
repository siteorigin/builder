import { LIVE_PROTOCOL_VERSION } from './limits';
import type { ProtocolErrorCode } from './messages';

/**
 * What the relay says when a peer's handshake carries another live protocol version (#4207). It names the version the
 * relay speaks, in the words a relay has always used for it, so any copy of the app can tell which side is behind:
 * from a relay built before this was written down as from one built after.
 */
export const unsupportedVersionMessage = (relayVersion: number = LIVE_PROTOCOL_VERSION): string =>
  `version: Invalid input: expected ${relayVersion}`;

const UNSUPPORTED_VERSION_RE = /^version: Invalid input: expected (\d{1,6})$/;

/** The protocol version a relay's UNSUPPORTED_VERSION message names, or null when it names none this app can read. */
export function relayProtocolVersion(message: string): number | null {
  const match = UNSUPPORTED_VERSION_RE.exec(message);
  return match ? Number(match[1]) : null;
}

/**
 * Why this app and the relay cannot hold a live session together, in words the author can act on: which side to
 * update, when the relay's message says which side is behind.
 */
export function versionMismatchMessage(relayMessage: string): string {
  const relay = relayProtocolVersion(relayMessage);
  if (relay !== null && relay < LIVE_PROTOCOL_VERSION)
    return 'The live session relay runs an older version of live sessions than this copy of SiteOrigin Builder. Try again later, once the relay has been updated.';
  if (relay !== null && relay > LIVE_PROTOCOL_VERSION)
    return 'The live session relay runs a newer version of live sessions than this copy of SiteOrigin Builder. Update SiteOrigin Builder, then try again.';
  return 'The live session relay and this copy of SiteOrigin Builder run different versions of live sessions. Check for an update to SiteOrigin Builder, or try again later.';
}

/** What each refusal from the relay tells the author. The relay's own message is for its logs, never the UI. */
const REFUSALS: Readonly<Record<Exclude<ProtocolErrorCode, 'UNSUPPORTED_VERSION'>, string>> = {
  INVALID_FRAME: 'The relay could not read a message from SiteOrigin Builder.',
  TOO_LARGE: 'The relay refused a message that was too large.',
  WRONG_STATE: 'The relay could not do that at this point in the live session.',
  AUTH_FAILED: 'The relay could not confirm this connection to the live session.',
  ROOM_NOT_FOUND: 'The relay could not find this live session. It may have ended.',
  ROOM_FULL: 'This live session is full.',
  RATE_LIMITED: 'Too many requests reached the relay. Wait a moment, then try again.',
  FORBIDDEN: 'The relay did not allow that in this live session.',
  INTERNAL: 'The relay could not finish the request. Try again in a moment.'
};

/** A relay's `protocol:error` as the author reads it: plain words for its code, never the relay's own text. */
export function protocolErrorMessage(error: { code: ProtocolErrorCode; message: string }): string {
  return error.code === 'UNSUPPORTED_VERSION' ? versionMismatchMessage(error.message) : REFUSALS[error.code];
}
