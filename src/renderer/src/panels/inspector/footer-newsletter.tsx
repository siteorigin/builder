import { useRef } from 'react';
import { Pencil } from 'lucide-react';
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { footerNewsletter, footerNewsletterOps } from '@shared/footer-newsletter';
import { formConnectionDiagnostic } from '@pipeline/validate';
import { contentModeRefusal } from '@pipeline/content-mode';
import { applyOps, useStore } from '../../store';
import { SwitchRow } from '../../components/ui';
import { useProjectBlock } from '../../components/BlockedNote';
import { Section } from './chrome';
import { selectAndFocus } from './reveal';

/**
 * The shared footer's newsletter sign-up (#4131): a switch that puts one Signup form in the footer's Newsletter sign-up
 * slot, or takes it out, and the way to its settings while it is on. Shown only for a footer placement whose
 * component declares that slot. The form is an ordinary Signup placement, so it is set up where any Signup form is.
 */
export function FooterNewsletterSection({
  state,
  owner,
  node,
  level
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: InstanceNode;
  level: number;
}) {
  // The project as the switch was read from it: a change planned against it is refused once the project has moved on,
  // so turning it off never removes a sign-up set up since (another window's, the AI's).
  const revision = useStore((s) => s.snapshot?.revision);
  const hold = useProjectBlock('change the footer’s sign-up');
  // A change on its way: a second press waits for it. The switch stays enabled meanwhile, so a keyboard press never loses
  // focus to the page while the change saves.
  const busy = useRef(false);
  const newsletter = footerNewsletter(state, owner, node);
  if (!newsletter) return null;
  const on = newsletter.childId !== null;
  const child = on ? state.site.shell.footer.nodes[newsletter.childId!] : undefined;
  // Said here as Project health says it, so turning it on leads straight on to connecting it.
  const unconnected = !!child && !!formConnectionDiagnostic(state, owner, 'Footer', child);
  const refused = contentModeRefusal(state, footerNewsletterOps(state, owner, node, !on));
  const change = async (next: boolean) => {
    const ops = footerNewsletterOps(state, owner, node, next);
    if (!ops.length || busy.current) return;
    busy.current = true;
    try {
      await applyOps(
        ops,
        next ? 'Add a newsletter sign-up to the footer' : 'Remove the newsletter sign-up from the footer',
        undefined,
        revision
      );
    } finally {
      busy.current = false;
    }
  };
  return (
    <Section title="Newsletter sign-up" id="footer-newsletter" level={level} scope={on ? 'On' : 'Off'}>
      <SwitchRow
        checked={on}
        onChange={(next) => void change(next)}
        label="Show a sign-up form"
        hint={
          refused?.message ??
          hold?.text ??
          (on
            ? 'Above the small print on every page that shows this footer. Turning it off removes the form and its settings.'
            : 'One Signup form across the footer, set up once for every page that shows it.')
        }
        disabled={!!hold || !!refused}
      />
      {child && (
        <>
          {unconnected && (
            <p className="insp-note muted">
              Not connected to a form service yet, so visitors can’t send it. Finish connecting it in its settings.
            </p>
          )}
          <div className="action-grid">
            <button className="btn btn-sm" onClick={() => selectAndFocus({ owner, instancePath: [], nodeId: child.id })}>
              <Pencil /> Edit sign-up
            </button>
          </div>
        </>
      )}
    </Section>
  );
}
