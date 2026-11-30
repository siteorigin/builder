/**
 * The one document format this app reads (`SCHEMA_VERSION`). Nothing converts a document of any other: whatever holds
 * it is refused, in words that name both formats.
 */
import { SCHEMA_VERSION } from './types';

/** Whether `version`, as a document declares it, is a format other than this app's. */
export const isOtherFormat = (version: unknown): version is number => typeof version === 'number' && version !== SCHEMA_VERSION;

/** Why `subject`, in format `found`, is not read. */
export function formatRefusal(subject: string, found: number): string {
  const newer = found > SCHEMA_VERSION;
  return `${subject} is in format ${found}, from ${newer ? 'a newer' : 'an older'} version of SiteOrigin Builder. This version reads only format ${SCHEMA_VERSION}.${newer ? ' Update the app.' : ''}`;
}
