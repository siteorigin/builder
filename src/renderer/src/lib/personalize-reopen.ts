import type { ProjectState } from '@shared/types';
import { openingStillStarter, personalizeTarget } from '@shared/personalize';
import { isUntouchedStarterPart } from '@shared/starter-parts';
import { planSitePersonalization } from '@pipeline/personalize-site';
import { getState, setState } from '../store';
import { closeDesignVariations, selectPage, setMode } from './actions';
import { untouchedSite } from './chatTarget';
import { aiHandoffOffered, isRemoteShell } from './remote-session';

/**
 * Personalize with AI opened again by the author (#6816). The card's offer gives way once the site is edited, but the
 * brief stays to be had, from the command menu, while any of the starter's words are left for a draft to write: the
 * author asks for it, and nothing is drafted until they say Draft.
 */

type EditorState = ReturnType<typeof getState>;

/** Whether the card may write into the project now: AI features on, in this computer's own window, not read-only. */
export const personalizeWritable = (s: EditorState) => aiHandoffOffered(s) && !isRemoteShell(s) && !s.snapshot?.readOnly;

/** Whether a starter's parts are marked, so its whole site can be drafted (#5507). */
export const siteDraftable = (state: ProjectState) => !!state.manifest.starterParts && Object.keys(state.manifest.starterParts).length > 0;

const wordsLeft = new WeakMap<ProjectState, boolean>();

/**
 * Whether a whole-site draft has anything to write in `state`: a part still as the kit made it with words for the
 * model, or a page's search settings, as main plans it (planSitePersonalization). Read once for each project state.
 */
export function starterWordsLeft(state: ProjectState): boolean {
  let known = wordsLeft.get(state);
  if (known === undefined) {
    // A page's search settings still the kit's settle it without planning every section's words.
    const seoLeft = state.site.pageOrder.some((pageId) => isUntouchedStarterPart(state, { kind: 'seo', pageId }));
    known = seoLeft || planSitePersonalization(state).jobs.length > 0;
    wordsLeft.set(state, known);
  }
  return known;
}

/** Whether the home page's opening can be drafted on its own: it is still as the starter made it. */
export function openingLeft(state: ProjectState): boolean {
  const target = personalizeTarget(state);
  return !!target && openingStillStarter(state, target);
}

/**
 * Whether the brief can be opened for `state`: a whole-site draft with something left to write, or a home page opening
 * still as the starter made it (on a starter whose parts aren't marked, only while the whole site is).
 */
export function personalizeReopenable(state: ProjectState): boolean {
  if (siteDraftable(state)) return starterWordsLeft(state) || openingLeft(state);
  return !!state.manifest.starterKit && !!personalizeTarget(state) && untouchedSite(state);
}

/**
 * Opens Personalize with AI's brief on the home page, in Edit, for the project open now: the card takes the request as
 * it shows (PersonalizeCard), clearing a Close of earlier. It drafts nothing.
 */
export function reopenPersonalize() {
  const s = getState();
  const snap = s.snapshot;
  if (!snap || !personalizeWritable(s)) return;
  if (s.mode !== 'edit') setMode('edit');
  // Design Variations over the canvas would hide the brief: it gives way, as the canvas is what was asked for.
  closeDesignVariations();
  selectPage(snap.state.site.homePageId);
  setState({ personalizeAsked: snap.workspaceKey });
}
