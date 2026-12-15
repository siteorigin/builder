import { Fragment, type ReactNode } from 'react';
import { MessageCircleQuestion, Palette, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Tooltip, TooltipProvider } from '../components/Tooltip';
import { openSiteStyles } from '../lib/actions';
import { useAiRunMark } from '../lib/ai-run-mark';
import { cancelPendingAiFocus, openAiPanel } from '../lib/view-menu';
import { offeredRightTabs, rightRailIds, rightRailPress, rightRailPressed, type RightRailId } from '../lib/right-rail';
import { getState, setState, useStore, type RightTab } from '../store';
import { RAIL_TIP_OFFSET, useRailStop } from './Rail';

/** Each button's name and icon, and the panel it shows (its aria-controls while shown). */
const BUTTONS: Record<RightRailId, { label: string; icon: ReactNode; panel: string }> = {
  ai: { label: 'AI', icon: <Sparkles />, panel: 'editor-ai' },
  inspect: { label: 'Inspector', icon: <SlidersHorizontal />, panel: 'editor-dock' },
  styles: { label: 'Site styles', icon: <Palette />, panel: 'editor-dock' }
};

/**
 * Whether a key or an assistive technology pressed a button rather than a pointer, so the focus it moves shows the ring
 * (#6141). Enter and Space click with no click count (detail 0). Chromium's accessibility default action (VoiceOver, Voice
 * Control, UI Automation's Invoke) clicks with a count of 1 but no input device behind it, where a mouse, pen or touch
 * click always has one.
 */
export function pressedByKey(e: { detail: number; isTrusted: boolean; nativeEvent: Event }) {
  if (e.detail === 0) return true;
  const native = e.nativeEvent as Event & { sourceCapabilities?: unknown };
  return e.isTrusted && 'sourceCapabilities' in native && native.sourceCapabilities === null;
}

/**
 * Press a rail button: its panel shown or hidden, Site styles by name so its own rules apply (lib/right-rail). `byKey` says
 * a key or an assistive technology pressed it (pressedByKey), so the AI heading shows the focus ring when it takes focus, and a mouse click leaves it off (#6141).
 */
export function pressRightRail(id: RightRailId, byKey = false) {
  const r = rightRailPress(getState(), id);
  if (r === 'styles') openSiteStyles();
  else if (r?.aiOpen) openAiPanel('rail', byKey);
  else if (r) {
    if (id === 'ai') cancelPendingAiFocus();
    setState(r);
  }
}

/**
 * The right rail (#2965), at the window's right edge, the left rail's match: AI, a rule, then the right panel's views,
 * the Inspector and Site styles. Each button shows its panel, and the pressed one hides it again, while the rail stays.
 * The pressed buttons are what the window shows. The AI button carries the run's state,
 * so a run working or waiting for an answer is seen while the column is hidden. A guest's role and Content mode leave
 * out what they don't open.
 */
export function RightRail() {
  const ids = useStore((s) => rightRailIds(s).join(' '))
    .split(' ')
    .filter(Boolean) as RightRailId[];
  const pressed = useStore((s) =>
    rightRailIds(s)
      .filter((id) => rightRailPressed(s, id))
      .join(' ')
  ).split(' ');
  // The right panel's own shortcut shows and hides it on the view it keeps: that view's button names it.
  const remembered = useStore((s): RightTab | null => {
    const views = offeredRightTabs(s);
    return views.includes(s.rightTab) ? s.rightTab : (views[0] ?? null);
  });
  const run = useAiRunMark();
  // The rail's Tab stop, short of one last focused: the right panel's view on screen, else the AI.
  const { ref, current, setStop, onKey } = useRailStop(ids, pressed.find((id) => id !== 'ai') ?? (pressed[0] || null));
  const views = ids.filter((id) => id !== 'ai');
  const groups = [ids.includes('ai') ? (['ai'] as RightRailId[]) : [], views].filter((g) => g.length > 0);

  const button = (id: RightRailId) => {
    const on = pressed.includes(id);
    const b = BUTTONS[id];
    const live = id === 'ai' ? run : null;
    // Edit with AI's key shows the AI from anywhere and hides it only from inside it, so the button names it while the AI
    // is hidden, as the toolbar's toggle does. The right panel's key shows and hides the view the panel keeps.
    const shortcut = id === 'ai' ? (on ? undefined : 'askAi') : id === remembered ? 'toggleRightPanel' : undefined;
    return (
      // Beside the rail, past its edge, never over the next button.
      <Tooltip
        key={id}
        label={b.label}
        shortcut={shortcut}
        state={[live?.label, on && 'Press again to hide'].filter(Boolean).join('. ') || undefined}
        side="left"
        offset={RAIL_TIP_OFFSET}
      >
        <button
          data-rail={id}
          className={`icon-btn${id === 'ai' ? ' rail-ai' : ''}`}
          tabIndex={current === id ? 0 : -1}
          aria-pressed={on}
          aria-controls={on ? b.panel : undefined}
          aria-label={b.label}
          aria-description={live ? live.label : undefined}
          data-run={live?.phase}
          onFocus={() => setStop(id)}
          onClick={(e) => pressRightRail(id, pressedByKey(e))}
        >
          {b.icon}
          {/* The sparkle stays (it says which view this is); its corner says the run: an arc turning while it works, a
              solid question bubble while it waits for the author's answer. */}
          {live &&
            (live.phase === 'asking' ? (
              <MessageCircleQuestion className="ai-run-ask" aria-hidden="true" />
            ) : (
              <span className="ai-run-mark" aria-hidden="true" />
            ))}
        </button>
      </Tooltip>
    );
  };

  // The run is announced by the AI's own live region (it stays in the page while the column is hidden) and its outcome by
  // the toolbar's: the button carries the phase as its description, and announces nothing of its own.
  return (
    <TooltipProvider>
      <div ref={ref} className="rail rail-right" role="toolbar" aria-orientation="vertical" aria-label="Right panels" onKeyDown={onKey}>
        {groups.map((g, i) => (
          <Fragment key={g[0]}>
            {i > 0 && <div className="rail-sep" role="separator" aria-orientation="horizontal" />}
            <div className="rail-group" role="group" aria-label={g[0] === 'ai' ? 'Assistant' : 'Right panel'}>
              {g.map(button)}
            </div>
          </Fragment>
        ))}
      </div>
    </TooltipProvider>
  );
}
