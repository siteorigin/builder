import { useRef, useState, type FocusEvent } from 'react';
import { Plus, X } from 'lucide-react';
import type { GraphNode, OwnerRef } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import {
  DATA_ATTRIBUTE_KINDS,
  DATA_ATTRIBUTE_MAX,
  DATA_ATTRIBUTE_NAME_MAX,
  DATA_ATTRIBUTE_VALUE_MAX,
  dataNameProblem,
  dataTotalProblem,
  dataValueProblem
} from '@shared/data-attributes';
import { applyOps, applyWith, useStore, type PendingEdit } from '../../store';
import { DraftInput, Field, type DraftProblem } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';

type Entry = [string, string];
/** The new row's place among the rows' problems. */
const NEW_ROW = '\0new';

/** Whether the node renders an element of its own, the only kind that carries data attributes. */
export const takesDataAttributes = (node: GraphNode): boolean => DATA_ATTRIBUTE_KINDS.has(node.kind);

/** A short summary for the section's closed state: the names, or how many there are. */
export function dataAttributesSummary(node: GraphNode): string | undefined {
  const names = Object.keys(node.dataAttributes ?? {});
  if (!names.length) return undefined;
  return names.length === 1 ? names[0] : `${names.length} data attributes`;
}

/**
 * The element's own `data-*` attributes (#5390), one row each, name then value, for a script, an analytics hook or a
 * test to find it by. Every change sends the whole list as one undoable edit, which the engine checks, planned against
 * the project as shown: typed text goes through its field's own check that the project has not moved on, and a click
 * carries the revision it was read at, so an edit made meanwhile (another row's, the AI's) is never written over. A name
 * the site uses itself, one in capitals, or one the element already has is refused beside its field and never sent.
 * Clearing a name removes its row.
 */
export function DataAttributesField({ owner, node, readOnly = false }: { owner: OwnerRef; node: GraphNode; readOnly?: boolean }) {
  const entries: Entry[] = Object.entries(node.dataAttributes ?? {});
  const revision = useStore((s) => s.snapshot?.revision);
  // The new row's name while one is being added (null: none), kept here until it is sent and saved.
  const [pending, setPending] = useState<string | null>(null);
  // What is wrong with each row's name, by row: a row removed or corrected takes its own message with it.
  const [problems, setProblems] = useState<Record<string, string>>({});
  // A row keeps its identity across a rename, so the value field beside a name being saved stays where it is: each name
  // has a key of its own, which a rename hands on, so a name used again later is a new row with a new key.
  const ids = useRef(new Map<string, string>());
  const made = useRef(0);
  const keyOf = (name: string) => {
    let key = ids.current.get(name);
    if (key === undefined) ids.current.set(name, (key = `row${++made.current}`));
    return key;
  };
  const noted = (key: string, message: string | null) =>
    setProblems((p) => {
      if ((p[key] ?? null) === message) return p;
      const { [key]: _gone, ...rest } = p;
      return message ? { ...rest, [key]: message } : rest;
    });
  const save = (next: Entry[], label: string, edit?: PendingEdit) => {
    const ops: EditOperation[] = [
      { type: 'node.setContent', owner, nodeId: node.id, field: 'dataAttributes', value: next.length ? Object.fromEntries(next) : null }
    ];
    return edit ? applyWith(edit, ops, label) : applyOps(ops, label, undefined, revision);
  };
  /** Why a name typed in row `at` (or the new row, -1) can't be saved; empty is allowed where it removes the row. */
  const nameProblem = (at: number, text: string): DraftProblem | null => {
    const name = text.trim();
    if (!name) return null;
    const p = dataNameProblem(name);
    if (p) return { message: p, ...(name.toLowerCase() !== name ? { suggestion: name.toLowerCase(), fix: 'Use lower case' } : {}) };
    if (entries.some(([n], i) => i !== at && n === name)) return { message: `This element already has ${name}.` };
    return null;
  };
  /** Why a value typed in row `at` can't be saved: one line of plain text, and all the values together not too long. */
  const valueProblem = (at: number, text: string): DraftProblem | null => {
    const message =
      dataValueProblem(entries[at][0], text) ?? dataTotalProblem(entries.reduce((sum, [, v], i) => sum + (i === at ? text : v).length, 0));
    return message ? { message } : null;
  };
  const rename = (at: number, text: string, edit?: PendingEdit) => {
    const name = text.trim();
    const [was, value] = entries[at];
    if (name === was) return undefined;
    if (!name)
      return save(
        entries.filter((_, i) => i !== at),
        `Remove ${was}`,
        edit
      );
    const key = keyOf(was);
    ids.current.delete(was);
    ids.current.set(name, key);
    return save(
      entries.map((e, i): Entry => (i === at ? [name, value] : e)),
      `Rename ${was} to ${name}`,
      edit
    );
  };
  const revalue = (at: number, value: string, edit?: PendingEdit) => {
    const [name, was] = entries[at];
    if (value === was) return undefined;
    return save(
      entries.map((e, i): Entry => (i === at ? [name, value] : e)),
      `Set ${name}`,
      edit
    );
  };
  const remove = (at: number) => {
    const [name] = entries[at];
    noted(keyOf(name), null);
    ids.current.delete(name);
    void save(
      entries.filter((_, i) => i !== at),
      `Remove ${name}`
    );
  };
  // The new row's name as last typed, read when the row is left (its handlers may outlive the render that made them).
  const typed = useRef<string | null>(null);
  typed.current = pending;
  const cancel = () => {
    typed.current = null;
    setPending(null);
    noted(NEW_ROW, null);
  };
  /** Sends the new row's name, with an empty value; the row closes once it is saved, and stays to fix otherwise. */
  const adding = useRef(false);
  /** The new row (its name and Cancel) left for anywhere else: a valid name is added, as any field saves when left, and an
   *  empty one is no row at all. Only Cancel or Escape throws a name away. */
  const leaveNew = (e: FocusEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null) || typed.current === null) return;
    const name = typed.current.trim();
    if (!name) return cancel();
    if (!nameProblem(-1, name)) void add();
  };
  const add = async () => {
    const name = (typed.current ?? '').trim();
    if (!name) return cancel();
    // Enter, then the field left while it saves, sends it once.
    if (nameProblem(-1, name) || adding.current) return;
    adding.current = true;
    try {
      if ((await save([...entries, [name, '']], `Add ${name}`)) !== null) cancel();
    } finally {
      adding.current = false;
    }
  };
  const pendingProblem = pending === null ? null : nameProblem(-1, pending);
  // Only a row still shown speaks: one the AI or an Undo took away takes its message with it.
  const shown = pendingProblem?.message ?? entries.flatMap(([n]) => [problems[keyOf(n)], problems[`${keyOf(n)}:value`]]).find(Boolean);
  const full = entries.length >= DATA_ATTRIBUTE_MAX;
  return (
    <Field
      label="Data attributes"
      info="Written onto this element in the preview and the published site, such as data-track with the value hero, for a script, an analytics tool or a test to find it by. An empty value adds the attribute on its own. Names the site uses itself (data-so-…, data-appear…) can’t be used."
      hint={full && !readOnly ? `An element has at most ${DATA_ATTRIBUTE_MAX} data attributes.` : undefined}
      error={shown}
    >
      <div className="insp-data-attrs">
        {entries.length > 0 && (
          <ul className="insp-data-attrs-list">
            {entries.map(([name, value], i) => {
              const key = keyOf(name);
              return (
                <li key={key} className="insp-data-attrs-row">
                  <DraftInput
                    code={{}}
                    value={name}
                    ariaLabel={`Name of ${name}`}
                    aria-invalid={!!problems[key]}
                    limit={DATA_ATTRIBUTE_NAME_MAX}
                    quietCount
                    readOnly={readOnly}
                    check={(text) => nameProblem(i, text)}
                    onProblem={(p) => noted(key, p?.message ?? null)}
                    onCommit={(v, edit) => rename(i, v, edit)}
                  />
                  <DraftInput
                    code={{}}
                    value={value}
                    ariaLabel={`Value of ${name}`}
                    placeholder="No value"
                    limit={DATA_ATTRIBUTE_VALUE_MAX}
                    quietCount
                    readOnly={readOnly}
                    check={(text) => valueProblem(i, text)}
                    onProblem={(p) => noted(`${key}:value`, p?.message ?? null)}
                    onCommit={(v, edit) => revalue(i, v, edit)}
                  />
                  {!readOnly && (
                    <Tooltip label="Remove">
                      <button type="button" className="icon-btn sm" aria-label={`Remove ${name}`} onClick={() => remove(i)}>
                        <X />
                      </button>
                    </Tooltip>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {pending !== null && !readOnly && (
          <div
            className="insp-data-attrs-row"
            onBlur={leaveNew}
            // Escape throws the name away from either control, before the editor reads it as leaving the selection.
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              e.stopPropagation();
              cancel();
            }}
          >
            <input
              className="code-input"
              value={pending}
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label="New data attribute’s name"
              aria-invalid={!!pendingProblem}
              placeholder="data-track"
              maxLength={DATA_ATTRIBUTE_NAME_MAX}
              onChange={(e) => setPending(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void add();
                }
              }}
              // Left by the store before the Inspector shows something else (a pick on the canvas), so the name is added.
              data-draft-field=""
            />
            <Tooltip label="Cancel">
              <button
                type="button"
                data-draft-field=""
                className="icon-btn sm"
                aria-label="Cancel the new data attribute"
                // Pressed before the name is left, so leaving it never adds what Cancel throws away.
                onMouseDown={(e) => e.preventDefault()}
                onClick={cancel}
              >
                <X />
              </button>
            </Tooltip>
          </div>
        )}
        {!readOnly && pending === null && (
          <button type="button" className="btn btn-sm insp-inline-btn" disabled={full} onClick={() => setPending('')}>
            <Plus /> Add data attribute
          </button>
        )}
      </div>
    </Field>
  );
}
