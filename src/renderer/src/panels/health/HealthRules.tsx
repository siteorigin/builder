/**
 * Project health's rules for this project (#4553, shared/health-rules.ts): each advisory finding's menu, which turns its
 * check off or shows it as a problem, a warning or a note, and the checks turned off, listed with a switch that turns
 * each back on. Every change is one History step with an Undo beside its notice, kept in the project's manifest so
 * everyone working on the project sees the same list. A live session's guest and a project open read-only see the list
 * and change nothing.
 */
import { useMemo, useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import {
  canTuneFinding,
  findingRuleLevel,
  healthRuleLabel,
  healthRulesOf,
  OFF_ONLY_RULES,
  turnedOffRules,
  type HealthRuleLevel,
  type RuledFinding
} from '@shared/health-rules';
import { commitOps, getState, setState, toast, undoAction, useStore, type State } from '../../store';
import { Disclosure, SwitchRow, useMenu, type MenuItem } from '../../components/ui';
import { isRemoteShell } from '../../lib/remote-session';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { Tooltip } from '../../components/Tooltip';

/** Whether the project's rules can be changed here: this computer's own project, open to edit. */
export const canSetHealthRules = (s: Pick<State, 'snapshot' | 'remote'>): boolean =>
  !!s.snapshot && !s.snapshot.readOnly && !isRemoteShell(s) && !isRemoteOpening(s.snapshot.workspaceKey);

const LEVEL_WORDS: Record<Exclude<HealthRuleLevel, 'off'>, string> = { error: 'a problem', warning: 'a warning', info: 'a note' };

/**
 * Set one rule, with an Undo beside its notice: in Project health's footer while it is open (a notice's Undo can't be
 * reached past a dialog), else as a notice. A severity chosen is kept as chosen, even one a finding of the check already
 * has, since one check can report a warning on one page and a note on another; `null` puts the check back as it
 * reports itself (on again, for one turned off). Nothing is said when the project changed while it was saved.
 */
export async function setHealthRule(code: string, level: HealthRuleLevel | null): Promise<boolean> {
  const name = healthRuleLabel(code);
  const was = healthRulesOf(getState().snapshot?.state.manifest)[code];
  // The choice the project already holds: nothing to save, nor to undo.
  if ((was ?? null) === level) return true;
  const label =
    level === 'off'
      ? `Turn off “${name}”`
      : level === null
        ? was === 'off'
          ? `Turn on “${name}”`
          : `Show “${name}” as its check reports it`
        : `Show “${name}” as ${LEVEL_WORDS[level]}`;
  const r = await commitOps([{ type: 'health.setRule', code, level }], label);
  if (!r?.ok) return false;
  const s = getState();
  if (s.snapshot?.workspaceKey !== r.workspaceKey) return true;
  const text =
    level === 'off'
      ? `Turned off “${name}” for this project.`
      : level === null
        ? was === 'off'
          ? `Turned on “${name}” again.`
          : `“${name}” shows as its check reports it again.`
        : `“${name}” now shows as ${LEVEL_WORDS[level]}.`;
  if (s.modal?.kind === 'health' && r.entryId)
    setState({ healthRuleReceipt: { text, entryId: r.entryId, revision: r.revision, workspaceKey: r.workspaceKey } });
  else {
    // Project health's footer offers the last change made in it: one made elsewhere since leaves nothing there to undo.
    if (s.healthRuleReceipt) setState({ healthRuleReceipt: null });
    toast(text, 'info', undoAction(r));
  }
  return true;
}

/**
 * A finding's rule menu: turn its check off for this project, or show it as a problem, a warning or a note, the one
 * it is at now chosen. None for a finding whose check can't be tuned (anything reported as an error), nor where the
 * project can't be changed.
 */
export function HealthRuleMenu({ finding }: { finding: RuledFinding }) {
  const menu = useMenu();
  const shown = useStore(canSetHealthRules);
  if (!shown || !canTuneFinding(finding)) return null;
  const name = healthRuleLabel(finding.code);
  const code = finding.code;
  const items = (): MenuItem[] => {
    const rules = healthRulesOf(getState().snapshot?.state.manifest);
    const at = findingRuleLevel(finding, rules);
    const off: MenuItem = {
      label: 'Turn off',
      description: 'For everyone working on this project. Turn it on again from Turned off.',
      onSelect: () => void setHealthRule(code, 'off')
    };
    // Sample content is the author's to replace or keep, never a problem, a warning or a note.
    if (OFF_ONLY_RULES.has(code)) return [off];
    return [
      off,
      { separator: true },
      { heading: 'Show as' },
      { label: 'Error', checked: at === 'error', onSelect: () => void setHealthRule(code, 'error') },
      { label: 'Warning', checked: at === 'warning', onSelect: () => void setHealthRule(code, 'warning') },
      { label: 'Info', checked: at === 'info', onSelect: () => void setHealthRule(code, 'info') },
      ...(rules[code] !== undefined
        ? ([{ separator: true }, { label: 'Use the check’s own severity', onSelect: () => void setHealthRule(code, null) }] as MenuItem[])
        : [])
    ];
  };
  return (
    <>
      <Tooltip label="Check options">
        <button
          type="button"
          className="btn btn-sm btn-ghost health-rule-menu"
          {...menu.triggerProps()}
          aria-label={`Check options: ${name}`}
          onClick={(e) => menu.openAt(e.currentTarget, items, name)}
        >
          <Ellipsis aria-hidden="true" />
        </button>
      </Tooltip>
      {menu.node}
    </>
  );
}

/**
 * The checks this project has turned off, folded at the foot of Project health and in Site settings' Project group: each
 * with a switch that turns it back on, its findings shown again at once. Nothing while none is off.
 */
export function TurnedOffRules({ className, fallbackFocus }: { className?: string; fallbackFocus?: () => HTMLElement | null }) {
  // The manifest is replaced only when the project changes, so the list is worked out only then.
  const manifest = useStore((s) => s.snapshot?.state.manifest);
  const off = useMemo(() => turnedOffRules(manifest), [manifest]);
  const can = useStore(canSetHealthRules);
  const [busy, setBusy] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  if (!off.length) return null;
  const turnOn = async (code: string) => {
    setBusy(code);
    // Where focus goes once the switch is gone: the next one, the fold's summary, or, with none left, the place around it.
    // The fallback is found now, while the list is still in its place: the last switch takes its card with it.
    const scope = wrap.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body;
    const fallback = fallbackFocus?.() ?? null;
    let done = false;
    try {
      done = await setHealthRule(code, null);
    } finally {
      setBusy(null);
    }
    if (done)
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body && document.activeElement.isConnected) return;
        const to =
          wrap.current?.querySelector<HTMLElement>('.switch') ??
          wrap.current?.querySelector<HTMLElement>('summary') ??
          (fallback?.isConnected ? fallback : null) ??
          scope.querySelector<HTMLElement>('[tabindex="-1"]');
        // A heading takes focus only when told it may.
        if (to && !to.hasAttribute('tabindex') && to.matches('h1, h2, h3, h4')) to.tabIndex = -1;
        to?.focus();
      });
  };
  return (
    <div ref={wrap} className="health-turned-off-wrap">
      <Disclosure
        className={`health-turned-off${className ? ` ${className}` : ''}`}
        summary={`Turned off (${off.length})`}
        testId="health-turned-off"
      >
        <p className="field-hint">
          {can
            ? 'These checks don’t run for anyone working on this project. Turn one on to check for it again.'
            : 'These checks don’t run for anyone working on this project.'}
        </p>
        <div className="health-turned-off-list">
          {off.map((code) => (
            <SwitchRow
              key={code}
              checked={false}
              label={healthRuleLabel(code)}
              disabled={!can || busy !== null}
              onChange={() => void turnOn(code)}
            />
          ))}
        </div>
      </Disclosure>
    </div>
  );
}

/** Site settings' Project group's card for the checks this project has turned off (#4553): nothing while none is off. */
export function TurnedOffRulesCard() {
  const any = useStore((s) => turnedOffRules(s.snapshot?.state.manifest).length > 0);
  const card = useRef<HTMLElement>(null);
  if (!any) return null;
  // With the last check on again, the card goes: focus goes to the title of the card before it.
  const before = () => card.current?.previousElementSibling?.querySelector<HTMLElement>('.ssv-card-title') ?? null;
  return (
    <section ref={card} className="ssv-card project-health-rules" aria-labelledby="project-health-rules-title">
      <h3 className="ssv-card-title" id="project-health-rules-title">
        Project health
      </h3>
      <TurnedOffRules fallbackFocus={before} />
    </section>
  );
}
