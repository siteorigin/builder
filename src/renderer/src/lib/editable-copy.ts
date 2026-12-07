/**
 * An editable copy of a code component (#3463): its Svelte source copied into a project code component that records
 * where it came from, opened in the code workspace. Made from the library (no placement moves to it), from one
 * placement (that one switches), or for every placement (a choice of its own, which names how many). Each needs
 * Developer mode, and says so in place of failing.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { themeDefinition } from '@engine/install';
import { getState, setState, shownAt } from '../store';

/** A theme's code component: edited only through a copy of its source. */
export const isThemeCode = (def: ComponentDefinition): boolean => def.owner === 'theme' && def.kind === 'code';

/**
 * The component a Duplicate dialog copies: the project's own, or an entry of the site's theme the project hasn't placed
 * yet, which the copy installs with it (component.duplicate).
 */
export const copySource = (state: ProjectState, definitionId: string): ComponentDefinition | undefined =>
  themeDefinition(state, definitionId);

/** What a copy of `def` needs that the editor lacks, said in place of the dialog's form; null when nothing. */
export function copyNeedsDeveloperMode(def: ComponentDefinition, developerMode: boolean): string | null {
  if (developerMode || def.kind !== 'code') return null;
  return `“${def.name}” is a code component. A copy of it is a new code component whose Svelte source you edit, which needs Developer mode.`;
}

/** App settings at the Developer mode switch. */
export const openDeveloperMode = () => setState({ modal: { kind: 'settings', tab: 'general', focus: 'developer-mode' } });

/**
 * Open a code copy just made in the code workspace, once the editor shows it, and only while the dialog that made it
 * is still the one open in the same project: a dialog the author moved on from closes nothing and opens nothing.
 * Returns whether it opened.
 */
export async function openCodeCopy(
  copyId: string | undefined,
  made: { revision: number; workspaceKey: string },
  from: { modal: unknown; workspaceKey?: string }
): Promise<boolean> {
  if (!copyId) return false;
  await shownAt(made.revision, made.workspaceKey);
  const now = getState();
  const copy = now.snapshot && Object.hasOwn(now.snapshot.state.components, copyId) ? now.snapshot.state.components[copyId] : undefined;
  if (
    copy?.kind !== 'code' ||
    now.modal !== from.modal ||
    now.snapshot?.workspaceKey !== from.workspaceKey ||
    now.snapshot?.workspaceKey !== made.workspaceKey
  )
    return false;
  setState({ modal: { kind: 'source', definitionId: copyId } });
  return true;
}
