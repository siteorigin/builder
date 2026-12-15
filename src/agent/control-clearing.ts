/**
 * Taking away what placements set for a code component's layout control (#6333). The engine refuses a change of a control
 * that placements' values don't fit until it is sent with `clearValues`, and the editor names those placements before it
 * sends that. A run that sends it is asked about the same way: the app names every placement, in its own words, and
 * nothing is cleared until the author chooses to. The batch then lands at the revision the question was asked of, or not
 * at all.
 */
import type { EditOperation } from '@shared/ops';
import type { PartVariable, ProjectState } from '@shared/types';
import { controlLoss, lossWords } from '@engine/layout-controls';
import { partVariable, variableKey } from '@shared/part-variables';
import { walkOperations } from '@pipeline/apply';
import type { ToolHost, ToolOutcome } from './tools';
import { toolError } from './result';

export const CONTROL_VALUES_KEEP = 'Keep these values';
export const CONTROL_VALUES_CLEAR = 'Clear them';

/**
 * Asks the author before a batch clears values placements set for a layout control. Null lets the batch go on: it clears
 * none, the author chose to clear them, or the app refuses it anyway (an older revision, a component beyond what the run
 * may change, a collection's layout, which only the editor changes). Otherwise the outcome that says why nothing was applied.
 */
export async function confirmControlClearing(
  ops: EditOperation[],
  state: ProjectState,
  host: ToolHost,
  expectedRevision: number
): Promise<ToolOutcome | null> {
  const clears = (o: EditOperation) =>
    (o.type === 'component.setPartVariable' || o.type === 'component.removePartVariable') && o.clearValues === true;
  if (!ops.some(clears) || expectedRevision !== host.revision() || host.outsideReach?.(ops)) return null;
  const names: string[] = [];
  const lines: string[] = [];
  let refusedAnyway = false;
  let reached = 0;
  // Each is weighed against the project as the operations before it in the batch leave it.
  walkOperations(state, ops, (draft, o) => {
    reached++;
    if ((o.type !== 'component.setPartVariable' && o.type !== 'component.removePartVariable') || !o.clearValues) return null;
    const def = Object.hasOwn(draft.components, o.definitionId) ? draft.components[o.definitionId] : undefined;
    if (!def) return null;
    const next = o.type === 'component.setPartVariable' ? (o.declaration as PartVariable) : undefined;
    const loss = controlLoss(draft, def, o.variable, next);
    if (loss.layouts) refusedAnyway = true;
    if (!loss.placements) return null;
    const part = Object.keys(def.parts).find((p) => partVariable(def, p, variableKey(o.variable)));
    const name = `“${(part && partVariable(def, part, variableKey(o.variable))?.label) || o.variable}”`;
    names.push(name);
    lines.push(
      next
        ? `${name} in “${def.name}” would take ${next.min} to ${next.max}. It is set ${lossWords(loss)} to a value it would no longer take, which goes back to its starting value.`
        : `${name} in “${def.name}” would be removed. It is set ${lossWords(loss)}, which goes back to the component’s own layout.`
    );
    return null;
  });
  // Stopped by a change that can't land yet (a library font still to add, which is brought before the batch is applied):
  // what comes after it was never weighed.
  if (reached < ops.length)
    return toolError('INVALID_ARGUMENT', 'Nothing was applied: send a change with clearValues in a batch of its own, after the others.');
  if (!lines.length || refusedAnyway) return null;
  const question = `Clear what placements set for ${names.join(' and ')}?`;
  const detail = lines.join('\n\n');
  const offered = [CONTROL_VALUES_KEEP, CONTROL_VALUES_CLEAR];
  const answer = await (host.confirm ? host.confirm(question, offered, detail) : host.ask(`${question}\n${detail}`, offered));
  if (host.signal?.aborted) return toolError('CANCELLED', 'Canceled', { recoverable: false });
  if (answer === CONTROL_VALUES_CLEAR) return null;
  return toolError(
    'SCOPE_MISMATCH',
    answer === CONTROL_VALUES_KEEP
      ? `Nothing was applied: the author chose to keep what placements set for ${names.join(' and ')}. Leave the control taking those values, and do not send clearValues for it again in this request.`
      : `Nothing was applied: asked whether to clear what placements set for ${names.join(' and ')}, the author answered: "${answer}". Follow what they said. Clearing them asks again.`
  );
}
