/**
 * How the site uses a video or a recording (#5986): players that play it, and links to it. Replacing the file changes
 * both, so whatever describes its uses says which there are. A link downloads its file or opens it in the browser
 * (LinkValue.open), so nothing here calls it a download (#6463).
 */
export interface MediaUses {
  players: number;
  links: number;
}

/** "1 player", "2 links", "1 player and 1 link". */
export function mediaUsesPhrase({ players, links }: MediaUses): string {
  const played = players ? `${players} player${players === 1 ? '' : 's'}` : '';
  const linked = links ? `${links} link${links === 1 ? '' : 's'}` : '';
  return played && linked ? `${played} and ${linked}` : played || linked;
}

/** What a result says when only links used a file that now has another in its place. */
export function linksNow(links: number, from: string, to: string): string {
  if (links === 1) return `The link to ${from} now goes to ${to}.`;
  return `${links === 2 ? 'Both links' : `All ${links} links`} to ${from} now go to ${to}.`;
}
