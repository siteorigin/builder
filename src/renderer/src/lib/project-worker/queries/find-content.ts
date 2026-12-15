import type { CopyOnlyGrant } from '@shared/api';
import type { ContentMatch } from '@shared/find-content';
import type { GuestRole } from '@shared/live/limits';
import { projectQuery } from '../protocol';

/** A search of Find and replace (panels/FindReplace.tsx), as the dialog asks it of the project worker (#4299). */
export interface SiteFind {
  /** The words to find, as typed. */
  query: string;
  matchCase: boolean;
  wholeWord: boolean;
  /** One of the starter's sample contact details, by its group's key (SampleContactGroup.key), found wherever the published website shows it, in place of `query`. */
  sample: string | null;
  /** A live session's guest: the matches its role does not reach are held (lib/find-guest.ts). */
  role: GuestRole | null;
  grant: CopyOnlyGrant | null;
}

export interface SiteFound {
  matches: ContentMatch[];
  /**
   * Nothing found with Match case on: what the same search finds without it, so the dialog offers that way out only when
   * it leads somewhere, and says whether those matches differ only in capitals. Null otherwise.
   */
  caseless: { count: number; capitalsOnly: boolean } | null;
}

/** Every match of a Find and replace search in the site's content, worked out away from the editor's thread. */
export const findSiteContent = projectQuery<SiteFind, SiteFound>('find-content');
