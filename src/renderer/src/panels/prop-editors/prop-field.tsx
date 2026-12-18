import { type ReactNode, useId, useRef, useEffect } from 'react';
import type { PropSchema, ProjectState, ListItem, ElementRef, ObjectProp } from '@shared/types';
import { refKey } from '@shared/types';
import { type CatalogueKind } from '@shared/storefront/routes';
import { type PendingEdit, getState, setState } from '../../store';
import { isImeComposing } from '../../lib/ime';
import type { ListPlace, TypedText } from '../../lib/reveal';
import { FieldHome, missingNote, NoDraftCopies, RequiredMark } from '../../components/ui';
import { unkeptProp } from '@shared/draft-copies';
import type { TableEdit } from '@engine/table';
import { formDestinationProp } from '@engine/fresh-site';
import { TableEditor } from '../TableEditor';
import {
  pairedWords,
  type FieldAction,
  type LinkPairs,
  type ListFill,
  type ListItemNotes,
  type ListOp,
  type ListOrder,
  type ListReveal,
  type ReadValue
} from './shared';
import { ComputedList } from './computed-list';
import { ListEditor } from './list-editor';
import { ScalarField } from './scalar-field';

function PropFieldBody({
  name,
  schema,
  value,
  onChange,
  onField,
  onList,
  onTable,
  read,
  alive,
  itemAlive,
  state,
  openItem,
  label,
  hint,
  fieldHint,
  annotate,
  hiddenFields,
  lastFields,
  itemField,
  linkPairs,
  linkWords,
  fieldLinks,
  error,
  action,
  place,
  everywhere,
  template,
  pickImages,
  pickOnly,
  fill,
  order,
  submenus,
  refused,
  linkStarts,
  setProps,
  copyOnly,
  sameTab,
  typedAt,
  tooLong,
  undescribed
}: {
  name: string;
  schema: PropSchema;
  value: unknown;
  onChange: (v: unknown, edit?: PendingEdit) => unknown;
  /** For an object: an edit of one field, which keeps the others. Without it the field is sent as `{ [field]: value }`. */
  onField?: (field: string, v: unknown, edit?: PendingEdit) => unknown;
  onList: (op: ListOp) => unknown;
  /** A table edit: one cell, row or column by ID. Resolves to whether it was applied. */
  onTable: (edit: TableEdit) => Promise<boolean>;
  /** The value as the project holds it now and its revision, for an edit built after earlier ones land. */
  read?: () => ReadValue | undefined;
  /** Whether the property is still the node's: text kept for its fields goes with it (see FieldHome). */
  alive?: () => boolean;
  /** For a list: whether a row's field is still there (the row, and the field in the list's schema). */
  itemAlive?: (itemId: string, field: string) => () => boolean;
  state: ProjectState;
  /** For a list: open this item, once per request ("Open in inspector"); the author can close it again. */
  openItem?: ListReveal;
  /** A shorter visible label, when a group heading already says what the field belongs to. */
  label?: string;
  /** For a scalar: what to say under it in place of the schema's description. */
  hint?: ReactNode;
  /** What is said quietly under one field of an object property. */
  fieldHint?: (field: string) => ReactNode;
  /** For a list: what to say about each item, such as the key a form field is sent under. */
  annotate?: (item: ListItem, index: number) => ListItemNotes | undefined;
  /** For a list: the fields of an item that do nothing for it (a form field's choices while it asks for text). */
  hiddenFields?: (item: ListItem) => readonly string[];
  /** For a list: the fields of an item shown after the rest, set apart (a form question's field name). */
  lastFields?: readonly string[];
  /** For a list: what shows in place of one field's editor of an item (`editor`), such as where a form question's choices come from. */
  itemField?: (item: ListItem, field: string, editor: ReactNode) => ReactNode;
  linkPairs?: LinkPairs;
  /** For a single field: a problem to show under it, and a fix for it. */
  error?: string;
  action?: FieldAction;
  /** For a list: the placement it belongs to, so the item open here is revealed on the page (see lib/reveal). */
  place?: ListPlace;
  /** A value in a component's design, shown on every page that places it (see ScalarField). */
  everywhere?: boolean;
  /**
   * With `everywhere`, in a storefront template: the kind of page it makes, whose own product or collection a Shopify
   * field left empty shows (see ShopifyBindingField).
   */
  template?: CatalogueKind | null;
  /** For a list that takes several library images at once (a Gallery): the item field each image goes in. */
  pickImages?: string | null;
  /** With `pickImages`: rows are added only by choosing images, never as a row to fill in by hand. */
  pickOnly?: boolean;
  /** For a list: a way to fill it from elsewhere in the project in one step. */
  fill?: ListFill;
  /** For a list: its order, when that is chosen elsewhere. */
  order?: ListOrder;
  /** For a header menu's list: its host moves a link with its submenu and adds a link into one (see ListEditor). */
  submenus?: boolean;
  /**
   * Why the last edit of the property, one field of an object (`field`) or one field of a list item (`itemId` and
   * `field`) was refused, said at that field in place of an error toast (see claimRefusals).
   */
  refused?: (at: { field?: string; itemId?: string }) => string | undefined;
  /** For a list: the kind each named link field of an item opens as while it goes nowhere (see ListEditor). */
  linkStarts?: Readonly<Record<string, 'url'>>;
  /** For a computed list: change other properties of the placement (its category, say) as one edit, from its empty state. */
  setProps?: (patch: Record<string, unknown>, label: string) => void;
  /** A live session's copy editor's field (#1318): a picture is replaced from the library and described, nothing more. */
  copyOnly?: boolean;
  /**
   * For a link the visitor is taken to in the same tab (a form's page after sending): a page, a document or a web
   * address, with no new tab, section on the page, email or phone to offer.
   */
  sameTab?: boolean;
  /** For a text property of a code placement: the placement, so what is typed shows on the page before it is saved. */
  typedAt?: ElementRef;
  /** For a text property with a length limit: what to say about text over it in place of the count (see DraftInput). */
  tooLong?: (text: string) => string | undefined;
  /** For an image: why a picture in it needs no description (see ImageEditor). */
  undescribed?: string;
  /** For a link, and an object's link fields: where their words are (see propWords). */
  linkWords?: string;
  fieldLinks?: LinkPairs;
}) {
  // Any feed set at all, even a hand-edited one this version does not have, is never offered as items to write.
  if (schema.type === 'list' && schema.feed !== undefined)
    return <ComputedList name={name} schema={schema} state={state} place={place} setProps={setProps} />;
  // Fields inside belong to this property of the node around them (see FieldHome).
  if (schema.type === 'list')
    return (
      <FieldHome part={`prop:${name}`} alive={alive}>
        <ListEditor
          name={name}
          schema={schema}
          items={Array.isArray(value) ? (value as ListItem[]) : []}
          onList={onList}
          itemAlive={itemAlive}
          state={state}
          openItem={openItem}
          annotate={annotate}
          hiddenFields={hiddenFields}
          lastFields={lastFields}
          itemField={itemField}
          linkPairs={linkPairs}
          place={place}
          read={read}
          everywhere={everywhere}
          pickImages={pickImages ?? undefined}
          pickOnly={pickOnly}
          fill={fill}
          order={order}
          submenus={submenus}
          refused={refused}
          linkStarts={linkStarts}
          error={refused?.({}) ?? missingNote(schema, value)}
        />
      </FieldHome>
    );
  if (schema.type === 'table')
    return (
      <FieldHome part={`prop:${name}`} alive={alive}>
        <TableEditor
          name={name}
          schema={schema}
          value={value}
          pages={state.pages}
          onTable={onTable}
          refused={refused?.({})}
          openRow={openItem}
          copyOnly={copyOnly}
        />
      </FieldHome>
    );
  if (schema.type === 'object')
    return (
      <FieldHome part={`prop:${name}`} alive={alive}>
        <ObjectEditor
          name={name}
          schema={schema}
          value={value}
          onField={onField ?? ((f, v, edit) => onChange({ [f]: v }, edit))}
          state={state}
          label={label}
          everywhere={everywhere}
          error={error ?? refused?.({}) ?? missingNote(schema, value)}
          action={action}
          refused={refused && ((field) => refused({ field }))}
          fieldHint={fieldHint}
          fieldLinks={fieldLinks}
        />
      </FieldHome>
    );
  const field = (onLive?: (text: string) => void, onRevert?: () => void) => (
    <ScalarField
      schema={schema}
      value={value}
      onChange={onChange}
      read={read}
      state={state}
      label={label}
      hint={hint}
      error={refused?.({}) ?? error}
      action={action}
      everywhere={everywhere}
      template={template}
      copyOnly={copyOnly}
      sameTab={sameTab}
      onLive={onLive}
      onRevert={onRevert}
      tooLong={tooLong}
      undescribed={undescribed}
      linkWords={linkWords}
    />
  );
  const shown =
    typedAt && schema.type === 'string' ? (
      <TypedOnPage at={typedAt} prop={name}>
        {field}
      </TypedOnPage>
    ) : (
      field()
    );
  return (
    <FieldHome part={`prop:${name}`} alive={alive}>
      {shown}
    </FieldHome>
  );
}

/**
 * A property's editor. A credential's text is never kept outside its field for a crash (lib/draft-copies.ts): a
 * property named as one, or (`secret`) one the design hands on to a form's destination (see credentialProp).
 */
export function PropField({ secret, ...props }: Parameters<typeof PropFieldBody>[0] & { secret?: boolean }) {
  const body = <PropFieldBody {...props} />;
  return secret || unkeptProp(props.name) ? <NoDraftCopies>{body}</NoDraftCopies> : body;
}

/** Whether a design's property holds a credential: by its name, or because the design hands it on to a form's
 *  destination or Turnstile key, however deep (engine/fresh-site). */
export const credentialProp = (components: ProjectState['components'], defId: string, prop: string): boolean =>
  unkeptProp(prop) || formDestinationProp(components, defId, prop);

/**
 * Shows on the page what is typed into a code placement's text field before it is saved (see lib/reveal). Typing ends
 * when the field is left or goes; Escape cancels it. A save landing meanwhile ends nothing: the field keeps the text
 * being typed, so the page does too.
 */
function TypedOnPage({
  at,
  prop,
  children
}: {
  at: ElementRef;
  prop: string;
  children: (onLive: (text: string) => void, onRevert: () => void) => ReactNode;
}) {
  const owner = useId();
  const cancelling = useRef(false);
  const end = (cancelled = false) => {
    const t = getState().typedText;
    // Escape also cancels text already left, whose save was refused or is still on its way.
    if (t?.owner === owner && (t.text !== null || (cancelled && !t.cancelled)))
      setState({ typedText: { ...t, text: null, cancelled } satisfies TypedText });
  };
  useEffect(() => () => end(), [refKey(at), prop]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div
      style={{ display: 'contents' }}
      onBlur={() => {
        end(cancelling.current);
        cancelling.current = false;
      }}
      onKeyDownCapture={(e) => {
        if (e.key === 'Escape' && !isImeComposing(e) && (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement))
          cancelling.current = true;
      }}
    >
      {children(
        (text) => setState({ typedText: { owner, ref: at, prop, text } }),
        () => end(true)
      )}
    </div>
  );
}

/** An object property: its fields under its name, each edited on its own. */
function ObjectEditor({
  name,
  schema,
  value,
  onField,
  state,
  label,
  everywhere,
  error,
  action,
  refused,
  fieldHint,
  fieldLinks
}: {
  name: string;
  schema: ObjectProp;
  value: unknown;
  onField: (field: string, v: unknown, edit?: PendingEdit) => unknown;
  state: ProjectState;
  label?: string;
  everywhere?: boolean;
  error?: string;
  action?: FieldAction;
  refused?: (field: string) => string | undefined;
  fieldHint?: (field: string) => ReactNode;
  fieldLinks?: LinkPairs;
}) {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : schema.default;
  const errorId = useId();
  return (
    <fieldset className="insp-group" data-object={name} aria-describedby={error ? `${errorId}` : undefined}>
      <legend className="insp-group-title">
        {label ?? schema.label}
        {schema.required && <RequiredMark />}
      </legend>
      {schema.description && <div className="field-hint">{schema.description}</div>}
      {Object.entries(schema.fields).map(([key, f]) => (
        <div key={key} data-object-field={key} style={{ display: 'contents' }}>
          {/* Each field is its own place within the object's (see FieldHome). */}
          <FieldHome part={`field:${key}`}>
            <ScalarField
              schema={f}
              value={Object.hasOwn(v, key) ? v[key] : Object.hasOwn(schema.default, key) ? schema.default[key] : f.default}
              onChange={(x, edit) => onField(key, x, edit)}
              state={state}
              everywhere={everywhere}
              error={refused?.(key)}
              hint={fieldHint?.(key)}
              linkWords={pairedWords(fieldLinks, schema.fields, { ...schema.default, ...v }, key)}
            />
          </FieldHome>
        </div>
      ))}
      {/* A problem with the object as a whole, such as a button whose link is missing, and its fix. */}
      {error && (
        <div className="field-error" id={errorId}>
          {error}
        </div>
      )}
      {action && (
        <button className="btn btn-sm insp-inline-btn" onClick={action.run}>
          {action.label}
        </button>
      )}
    </fieldset>
  );
}
