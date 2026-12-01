/**
 * An entry's list field edited in the Content writer (#2940): the Inspector's list editor drives it, and each of its
 * edits (a row added, removed, moved, or one cell of a row changed) becomes the list's whole new value, sent as one
 * entry.update so it is one undo step. Rows are found by their own IDs, never by place, so a quick second edit builds
 * on the first (see nextBase) and each row keeps its words through a move.
 */
import type { ListFieldSchema, ListItem } from "@shared/types";
import { MAX_LIST_FIELD_ROWS } from "@shared/types";
import { isCellValue, listFieldRows } from "@shared/list-field";
import { isEmptyPropValue } from "@shared/required";
import { newId } from "@shared/ids";

/** What the list editor asks of an entry's list (see PropEditors' ListOp); picking images and repairs are not among them. */
export type ListEdit =
  | { kind: "insert"; item?: Record<string, unknown>; index?: number }
  | { kind: "remove"; itemId: string }
  | { kind: "move"; itemId: string; index: number }
  | { kind: "field"; itemId: string; field: string; value: unknown };

/** The most rows the list holds. */
const most = (schema: Pick<ListFieldSchema, "max">) =>
  Math.min(schema.max ?? MAX_LIST_FIELD_ROWS, MAX_LIST_FIELD_ROWS);

/**
 * The list after one edit, with the ID of the row it added; null when the edit changes nothing or cannot be made (a row
 * that is no longer there, a cell the list does not have or a value of another kind for one, more rows than the list
 * holds, fewer than it needs). A new row starts with each cell's own default.
 */
export function editList(
  rows: readonly ListItem[],
  edit: ListEdit,
  schema: Pick<ListFieldSchema, "fields" | "min" | "max">,
  makeId: () => string = () => newId("i"),
): { rows: ListItem[]; added: string | null } | null {
  const at =
    "itemId" in edit ? rows.findIndex((r) => r.id === edit.itemId) : -1;
  switch (edit.kind) {
    case "insert": {
      if (rows.length >= most(schema)) return null;
      const taken = new Set(rows.map((r) => r.id));
      let id = makeId();
      while (taken.has(id)) id = makeId();
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(edit.item ?? {}))
        if (Object.hasOwn(schema.fields, k) && isCellValue(schema.fields[k], v))
          given[k] = v;
      const [row] = listFieldRows(schema, [{ ...given, id }]);
      if (!row) return null;
      const next = [...rows];
      const place =
        edit.index !== undefined &&
        Number.isInteger(edit.index) &&
        edit.index >= 0 &&
        edit.index <= rows.length
          ? edit.index
          : rows.length;
      next.splice(place, 0, row);
      return { rows: next, added: id };
    }
    case "remove":
      if (at < 0 || rows.length - 1 < (schema.min ?? 0)) return null;
      return { rows: rows.filter((_, i) => i !== at), added: null };
    case "move": {
      if (
        at < 0 ||
        !Number.isInteger(edit.index) ||
        edit.index < 0 ||
        edit.index >= rows.length ||
        edit.index === at
      )
        return null;
      const next = rows.filter((_, i) => i !== at);
      next.splice(edit.index, 0, rows[at]);
      return { rows: next, added: null };
    }
    case "field": {
      if (at < 0 || !Object.hasOwn(schema.fields, edit.field)) return null;
      // Rich text is written as Markdown, which the engine settles into blocks when it saves.
      const cell = schema.fields[edit.field];
      if (
        !isCellValue(cell, edit.value) &&
        !(cell.type === "richtext" && typeof edit.value === "string")
      )
        return null;
      if (JSON.stringify(rows[at][edit.field]) === JSON.stringify(edit.value))
        return null;
      return {
        rows: rows.map((r, i) =>
          i === at ? { ...r, [edit.field]: edit.value } : r,
        ),
        added: null,
      };
    }
  }
}

/** Whether every cell the list requires has a value in the row: one that does not cannot be saved yet. */
export const rowComplete = (
  row: ListItem,
  schema: Pick<ListFieldSchema, "fields">,
): boolean =>
  Object.entries(schema.fields).every(
    ([k, cell]) => !cell.required || !isEmptyPropValue(cell, row[k]),
  );

/** What one edit does to an entry's list: the rows now waiting to be filled in, and the whole list to save (null: nothing to save yet). */
export interface ListChange {
  staged: ListItem[];
  save: ListItem[] | null;
  /** What the save is, for its undo step's name. */
  kind: ListEdit["kind"];
}

/**
 * One edit of an entry's list, given the rows it holds (`base`) and the rows added but not saved yet (`staged`). The
 * engine refuses a row that lacks a cell the list requires, and a list of fewer rows than it needs, so a new row waits
 * (staged, shown after the others) until its required cells are filled and the list has the rows it needs, and is then
 * saved with them in one step. Every other edit is saved at once. Null when the edit changes nothing or cannot be made.
 */
export function changeList(
  base: readonly ListItem[],
  staged: readonly ListItem[],
  edit: ListEdit,
  schema: Pick<ListFieldSchema, "fields" | "min" | "max">,
  makeId?: () => string,
): ListChange | null {
  const ready = (waiting: ListItem[]): ListItem[] | null =>
    waiting.length &&
    waiting.every((r) => rowComplete(r, schema)) &&
    base.length + waiting.length >= (schema.min ?? 0)
      ? [...base, ...waiting]
      : null;
  if (edit.kind === "insert") {
    const made = editList(
      [...base, ...staged],
      { kind: "insert", item: edit.item },
      schema,
      makeId,
    );
    if (!made?.added) return null;
    const waiting = [...staged, made.rows[made.rows.length - 1]];
    const save = ready(waiting);
    return { staged: save ? [] : waiting, save, kind: "insert" };
  }
  const at =
    "itemId" in edit ? staged.findIndex((r) => r.id === edit.itemId) : -1;
  if (at < 0) {
    const r = editList(base, edit, schema, makeId);
    return r ? { staged: [...staged], save: r.rows, kind: edit.kind } : null;
  }
  // A row waiting: removed, moved among the waiting rows, or filled in (and saved once it is complete).
  if (edit.kind === "remove")
    return {
      staged: staged.filter((_, i) => i !== at),
      save: null,
      kind: "remove",
    };
  if (edit.kind === "move") {
    const r = editList(
      staged,
      { ...edit, index: edit.index - base.length },
      { ...schema, min: 0 },
    );
    return r ? { staged: r.rows, save: null, kind: "move" } : null;
  }
  const r = editList(staged, edit, schema);
  if (!r) return null;
  const save = ready(r.rows);
  return { staged: save ? [] : r.rows, save, kind: save ? "insert" : "field" };
}
