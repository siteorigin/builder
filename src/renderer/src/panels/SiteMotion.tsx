import { APPEAR_PRESETS, MOTION_SPEEDS, PAGE_TRANSITIONS, type MotionSpeed, type PageTransition, type ProjectState, type SiteMotion } from '@shared/types';
import { siteMotion } from '@shared/motion';
import { commitOps, getState, shownAt, toast } from '../store';
import { Field } from '../components/ui';
import { APPEAR_LABELS } from './EntranceControls';

const SPEED_LABELS: Record<MotionSpeed, string> = { brisk: 'Brisk', standard: 'Standard', leisurely: 'Leisurely' };
const TRANSITION_LABELS: Record<PageTransition, string> = { none: 'None', 'cross-fade': 'Cross-fade' };

/** What a site with no motion style shows: no site entrance, the presets' own timing, and pages that change at once. */
const UNSET: SiteMotion = { entrance: 'none', speed: 'standard' };

// Choices are saved one at a time, in the order they were made.
let queue: Promise<void> = Promise.resolve();
let saved: { opening: string; revision: number } | null = null;

/**
 * One half of the motion style changed, the other as the project holds it once the choice before is on show: each edit
 * carries the whole style, so one planned from an older copy would put the other half back.
 */
function choose(change: Partial<SiteMotion>, label: string) {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return;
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
      const motion = { ...(siteMotion(now.state.tokens) ?? UNSET), ...change };
      // Refused if the project moved on (an Undo, a collaborator), which would otherwise be put back by the other half.
      const r = await commitOps([{ type: 'token.setMotion', motion }], label, undefined, now.revision);
      if (r) saved = { opening, revision: r.revision };
    })
    // One choice that fails never stops the next.
    .catch(() => toast(`${label} did not happen. Choose again.`, 'error'));
}

/** Site styles' Motion: the entrance the pages' sections take, how quickly entrances play, and how pages give way to one another (shared/motion.ts). */
export function SiteMotionControls({ state }: { state: ProjectState }) {
  const motion = siteMotion(state.tokens) ?? UNSET;
  return (
    <div className="ss-group ss-motion">
      <Field label="Entrance style" hint="How each page’s sections come in, unless a section or its design chooses its own.">
        <select className="select sm" value={motion.entrance} onChange={(e) => choose({ entrance: e.target.value as SiteMotion['entrance'] }, 'Change entrance style')}>
          <option value="none">None</option>
          {APPEAR_PRESETS.map((p) => (
            <option key={p} value={p}>
              {APPEAR_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Speed" hint="How quickly sections and containers come in.">
        <select className="select sm" value={motion.speed} onChange={(e) => choose({ speed: e.target.value as MotionSpeed }, 'Change motion speed')}>
          {MOTION_SPEEDS.map((s) => (
            <option key={s} value={s}>
              {SPEED_LABELS[s]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Page transition" hint="How one page gives way to the next as a visitor follows a link, on the published site. Back and Forward, and the editor’s preview, change at once.">
        <select className="select sm" value={motion.pageTransition ?? 'none'} onChange={(e) => choose({ pageTransition: e.target.value as PageTransition }, 'Change page transition')}>
          {PAGE_TRANSITIONS.map((t) => (
            <option key={t} value={t}>
              {TRANSITION_LABELS[t]}
            </option>
          ))}
        </select>
      </Field>
      <p className="field-hint">Visitors who ask for reduced motion see everything in place, without animation. The entrance style never animates the header, footer or navigation.</p>
    </div>
  );
}
