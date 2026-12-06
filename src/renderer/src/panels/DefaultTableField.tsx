import { useId } from 'react';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { TableEdit } from '@engine/table';
import { api, applyOps, commitOps, getState, useStore } from '../store';
import { FieldHome, Switch } from '../components/ui';
import { defaultReach, reachText } from '../lib/design-content';
import { tableDefaultKey, tableDefaultOp, tableMarkOp } from '../lib/default-table';
import { TableEditor } from './TableEditor';

/**
 * A design's default table, edited in Component Studio with the placement's table editor (#3452): what every placement
 * without a table of its own shows, and what new placements start with. Beside it, whether the table is sample content
 * an author is to replace before publishing (`sampleDefault`).
 */
export function DefaultTableField({ state, def, prop }: { state: ProjectState; def: ComponentDefinition; prop: string }) {
  const sampleId = useId();
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  if (schema?.type !== 'table') return null;
  const onTable = (edit: TableEdit) =>
    applyOps(
      [tableDefaultOp(def.id, prop, edit)],
      `Edit ${schema.label} default in the ${def.name} design`,
      tableDefaultKey(def.id, prop, edit)
    ).then((r) => r !== null);
  const mark = async (on: boolean) => {
    // Planned on the schema as the project holds it now. A cell saved as the switch was clicked (its blur) can land
    // first: the mark is then planned once more on the project's own copy, with that cell in it.
    let snap = getState().snapshot;
    const workspace = snap?.workspaceKey;
    // Only ever sent to the project it was planned on: a project opened meanwhile could share its IDs and revision.
    for (let tries = 0; snap && snap.workspaceKey === workspace && getState().snapshot?.workspaceKey === workspace && tries < 2; tries++) {
      const now = snap.state.components[def.id];
      const op = now && tableMarkOp(now, prop, 'sampleDefault', on);
      if (!op) return;
      const r = await commitOps([op], `${on ? 'Mark' : 'Unmark'} ${schema.label} as sample content`, undefined, snap.revision, {
        replanStale: tries === 0
      });
      if (!r || r.ok || r.error?.code !== 'STALE_REVISION') return;
      snap = await api.project.snapshot().catch(() => null);
    }
  };
  return (
    <div className="default-table" data-field={prop} data-default-table={prop}>
      {/* The default's place, as its other fields have it: cells typed in are kept for a crash (#3838). */}
      <FieldHome
        root={`default:${def.id}:${prop}`}
        alive={() => Object.hasOwn(getState().snapshot?.state.components[def.id]?.properties ?? {}, prop)}
      >
        <TableEditor name={prop} schema={schema} value={schema.default} pages={state.pages} onTable={onTable} />
      </FieldHome>
      <p className="insp-note muted">Each placement starts from this table. {reachText(defaultReach(state, def.id, prop))}</p>
      {!readOnly && (
        <span className="contract-required" data-sample-default>
          <label htmlFor={sampleId}>Sample content</label>
          <Switch
            id={sampleId}
            checked={schema.sampleDefault === true}
            onChange={(on) => void mark(on)}
            label={`${schema.label} is sample content`}
            describedBy={`${sampleId}-hint`}
          />
        </span>
      )}
      {!readOnly && (
        <p className="insp-note muted" id={`${sampleId}-hint`}>
          On: placeholder rows for each placement to replace. Off: ready to publish as it is.
        </p>
      )}
    </div>
  );
}
