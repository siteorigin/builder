import { setState } from '../store';

/** The three ways to share a project, peers in the idle Share popover (#5313). */
export type ShareMode = 'live' | 'review' | 'contributors';

/** The way last chosen, shown again the next time Share opens in this run of the app. */
export const shareMode: { last: ShareMode } = { last: 'live' };

/** Open Share at one way to share (the Command Menu's Share a live session…), as its tab would choose it. */
export function openShareAt(mode: ShareMode): void {
  shareMode.last = mode;
  setState({ shareOpen: true });
}
