/** Dispatched on window to open New project as a redesign of the open project (Site styles → Change theme). */
export const REDESIGN_EVENT = 'siteorigin:redesign';

/**
 * A redesigned copy asked for (#4992): the installed theme it starts on, chosen in Site styles' theme picker, and the
 * opening of the project it copies (its snapshot's workspaceKey), so another project open by then is never the one copied.
 */
export interface RedesignRequest {
  themeId: string;
  opening: string;
}

/** Ask the editor for New project as a redesigned copy of the open project, on theme `themeId`. */
export function requestRedesign(request: RedesignRequest): void {
  window.dispatchEvent(new CustomEvent<RedesignRequest>(REDESIGN_EVENT, { detail: request }));
}

/** The request a REDESIGN_EVENT carries, or null for one that names none. */
export function redesignRequestOf(e: Event): RedesignRequest | null {
  const d = (e as CustomEvent<unknown>).detail;
  return d &&
    typeof d === 'object' &&
    typeof (d as RedesignRequest).themeId === 'string' &&
    typeof (d as RedesignRequest).opening === 'string'
    ? { themeId: (d as RedesignRequest).themeId, opening: (d as RedesignRequest).opening }
    : null;
}
