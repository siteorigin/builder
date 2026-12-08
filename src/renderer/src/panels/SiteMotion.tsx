import {
  APPEAR_PRESETS,
  MOTION_SPEEDS,
  PAGE_TRANSITIONS,
  type MotionSpeed,
  type PageTransition,
  type ProjectState,
  type SiteMotion
} from '@shared/types';
import { findTheme } from '@catalogue/index';
import { resolveSiteMotion, themeMotion } from '@catalogue/motion';
import type { ReactNode } from 'react';
import { commitOps, getState, shownAt, toast } from '../store';
import { Field } from '../components/ui';
import { APPEAR_LABELS } from './EntranceControls';

const SPEED_LABELS: Record<MotionSpeed, string> = { brisk: 'Brisk', standard: 'Standard', leisurely: 'Leisurely' };
const TRANSITION_LABELS: Record<PageTransition, string> = { none: 'None', 'cross-fade': 'Cross-fade' };

/**
 * What a site with no motion style, and a theme without one, shows: no site entrance, the presets' own timing, and
 * pages that change at once.
 */
const UNSET: SiteMotion = { entrance: 'none', speed: 'standard' };

// Choices are saved one at a time, in the order they were made.
let queue: Promise<void> = Promise.resolve();
let saved: { opening: string; revision: number } | null = null;

/**
 * One half of the motion style changed, the other as the project shows it once the choice before is on show (its own
 * style, else its theme's): each edit carries the whole style, so one planned from an older copy would put the other
 * half back. `null` removes the site's own style, so it follows its theme's again.
 */
function choose(change: Partial<SiteMotion> | null, label: string): Promise<boolean> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return Promise.resolve(false);
  let done = false;
  queue = queue
    .then(async () => {
      if (saved?.opening === opening && !(await shownAt(saved.revision, opening))) {
        // The next choice is not held to it: its own revision still guards what it is planned from.
        saved = null;
        toast(`${label} did not happen. Choose again.`, 'error');
        return;
      }
      const now = getState().snapshot;
      if (now?.workspaceKey !== opening) return;
      const motion = change && { ...(resolveSiteMotion(now.state)?.motion ?? UNSET), ...change };
      // Refused if the project moved on (an Undo, a collaborator), which would otherwise be put back by the other half.
      const r = await commitOps([{ type: 'token.setMotion', motion }], label, undefined, now.revision);
      if (r) saved = { opening, revision: r.revision };
      done = !!r;
    })
    // One choice that fails never stops the next.
    .catch(() => toast(`${label} did not happen. Choose again.`, 'error'));
  return queue.then(() => done);
}

/** Remove the site's own motion style, so it follows its theme's again: queued behind any choice still saving. */
export const resetSiteMotion = () => choose(null, 'Use the theme’s motion');

/** A motion style as Site styles words it ("Lift, Standard speed", then ", Cross-fade pages" when its pages cross-fade). */
export const describe = (m: SiteMotion) =>
  `${m.entrance === 'none' ? 'None' : APPEAR_LABELS[m.entrance]}, ${SPEED_LABELS[m.speed]} speed${m.pageTransition && m.pageTransition !== 'none' ? `, ${TRANSITION_LABELS[m.pageTransition]} pages` : ''}`;

/** The reset mark Site styles puts on a changed value, as it draws it there. */
export type MotionReset = (props: { label: string; theme: string; onReset: () => Promise<boolean> }) => ReactNode;

/**
 * Site styles' Motion: the entrance the pages' sections take, how quickly entrances play, and how pages give way to
 * one another (catalogue/motion.ts).
 * A site without its own style shows its theme's, named as the theme's default; once the author changes it (`none`
 * turns it off), the reset mark puts the theme's back.
 */
export function SiteMotionControls({ state, reset }: { state: ProjectState; reset: MotionReset }) {
  const resolved = resolveSiteMotion(state);
  const motion = resolved?.motion ?? UNSET;
  const theme = themeMotion(state.site.themeId);
  const themeName = findTheme(state.site.themeId)?.name ?? 'the theme';
  return (
    // A row to Site styles' reset: once the reset mark goes, focus moves to the entrance's select.
    <div className="ss-group ss-motion" data-ss-row>
      {resolved && (theme || resolved.source === 'site') && (
        <p className="ss-motion-source" data-motion-source={resolved.source}>
          {resolved.source === 'theme' ? (
            <>
              <span>{themeName}’s default motion.</span> Change it here, or choose None to turn it off.
            </>
          ) : (
            <>
              {/* Removing the site's own style puts the theme's back: none, for a theme that declares none, which a
                  theme switched to later would otherwise find masked. */}
              <span>{theme ? `Changed from ${themeName}’s default` : `Set for this site; ${themeName} has no motion of its own`}</span>
              {theme && ` (${describe(theme)})`}.
              {reset({ label: 'Motion', theme: theme ? `motion, ${describe(theme)}` : 'motion, none', onReset: resetSiteMotion })}
            </>
          )}
        </p>
      )}
      <Field label="Entrance style" hint="How each page’s sections come in, unless a section or its design chooses its own.">
        <select
          className="select sm"
          value={motion.entrance}
          onChange={(e) => void choose({ entrance: e.target.value as SiteMotion['entrance'] }, 'Change entrance style')}
        >
          <option value="none">None</option>
          {APPEAR_PRESETS.map((p) => (
            <option key={p} value={p}>
              {APPEAR_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Speed" hint="How quickly sections and containers come in.">
        <select
          className="select sm"
          value={motion.speed}
          onChange={(e) => void choose({ speed: e.target.value as MotionSpeed }, 'Change motion speed')}
        >
          {MOTION_SPEEDS.map((s) => (
            <option key={s} value={s}>
              {SPEED_LABELS[s]}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Page transition"
        hint="How one page gives way to the next as a visitor follows a link, on the published site. Back and Forward, and the editor’s preview, change at once."
      >
        <select
          className="select sm"
          value={motion.pageTransition ?? 'none'}
          onChange={(e) => void choose({ pageTransition: e.target.value as PageTransition }, 'Change page transition')}
        >
          {PAGE_TRANSITIONS.map((t) => (
            <option key={t} value={t}>
              {TRANSITION_LABELS[t]}
            </option>
          ))}
        </select>
      </Field>
      <p className="field-hint">
        Visitors who ask for reduced motion see everything in place, without animation. The entrance style never animates the header, footer
        or navigation.
      </p>
    </div>
  );
}
