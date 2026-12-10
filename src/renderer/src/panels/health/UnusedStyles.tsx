/**
 * The project's own site styles nothing uses (#5307, token-uses' unusedStyles), listed in Project health for reference:
 * no page, shared part, component, other style or component property links to one, and no CSS names it. Each can be
 * removed here at once, which changes nothing the site shows, with an Undo in the dialog's footer; or shown in Site
 * styles. Read-only, a live session's guest, and a project still opening see the list and change nothing.
 */
import { Palette } from 'lucide-react';
import type { TokenDef } from '@shared/types';
import { commitOps, getState, setState, undoAction, useStore } from '../../store';
import { openChangeView } from '../../lib/open-destination';
import { canSetHealthRules } from './HealthRules';
import { STYLE_NOUNS } from '../CustomTokens';
import { HealthGroup, HealthRow } from './parts';

/** Remove one unused style: the engine refuses it should something have come to use it since. */
async function removeStyle(t: TokenDef, said: (text: string, undo?: () => void) => void) {
  const r = await commitOps([{ type: 'token.remove', tokenId: t.id }], `Remove ${t.label}`);
  if (!r?.ok) return;
  if (getState().snapshot?.workspaceKey !== r.workspaceKey) return;
  said(`Removed “${t.label}”.`, undoAction(r)?.run);
}

export function UnusedStyles({
  styles,
  onRemoved
}: {
  styles: TokenDef[];
  /** What a removal did, with its Undo: said in the dialog's footer, where an Undo can be reached. */
  onRemoved: (text: string, undo?: () => void) => void;
}) {
  const can = useStore(canSetHealthRules);
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  if (!styles.length) return null;
  const show = (t: TokenDef) => {
    setState({ modal: null });
    openChangeView({ kind: 'siteStyles', section: 'tok-custom', tokenId: t.id }, opening);
  };
  return (
    <HealthGroup
      title="Unused styles"
      count={styles.length}
      tone="quiet"
      anchor="unused-styles"
      note={
        styles.length === 1
          ? 'Nothing on the site uses this style of your own, and no CSS names it. Removing it changes nothing on the site.'
          : 'Nothing on the site uses these styles of your own, and no CSS names them. Removing one changes nothing on the site.'
      }
    >
      {styles.map((t) => (
        <HealthRow
          key={t.id}
          item={`style:${t.id}`}
          tone="quiet"
          icon={<Palette />}
          actions={
            <>
              <button className="btn btn-sm" onClick={() => show(t)}>
                Show in Site styles
              </button>
              {can && (
                <button className="btn btn-sm" aria-label={`Remove ${t.label}`} onClick={() => void removeStyle(t, onRemoved)}>
                  Remove
                </button>
              )}
            </>
          }
        >
          <strong>{t.label}</strong>
          <span className="health-hint">{`A ${STYLE_NOUNS[t.group] ?? 'style'} nothing uses.`}</span>
        </HealthRow>
      ))}
    </HealthGroup>
  );
}
