import { useState, useId, useRef } from 'react';
import type { NumberProp, ScalarPropSchema, ProjectState, LinkValue, ImageValue } from '@shared/types';
import { type CatalogueKind } from '@shared/storefront/routes';
import { type PendingEdit } from '../../store';
import { readNumberDraft } from '../../lib/number-draft';
import { DraftInput, Switch, useFieldHome } from '../../components/ui';
import { declaredTokens } from '@engine/tokens';
import { DEFAULT_TEXT_MAX } from '@engine/values';
import { richTextToMarkdown, toRichText } from '@shared/richtext';
import { RichTextField } from '../../components/RichTextField';
import { isCalendarDate } from '@shared/dates';
import { ShopifyBindingField } from '../ShopifyBindingField';
import { LinkEditor } from './link-editor';
import { ImageEditor } from './image-editor';
import { AudioEditor, VideoEditor } from './media-editors';
import { IconPicker } from './icon-picker';
import { ChoicesEditor } from './choices-editor';
import { isGroupValue } from '@shared/site-grid';

/**
 * A number property's field. Text that is not a number in range ("12px") is never sent: it stays in the field with
 * the reason under it until it is corrected or put back with Escape. An emptied field sends nothing, and the saved
 * value comes back, unless it is `clearable`: then it sends null, for its default. The reason belongs to this field alone, so it goes with it.
 */
function NumberInput({
  schema,
  value,
  onChange,
  id,
  describedBy,
  invalid,
  ariaLabel,
  placeholder,
  clearable,
  recover
}: {
  schema: NumberProp;
  value: unknown;
  onChange: (v: unknown, edit?: PendingEdit) => unknown;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  clearable?: boolean;
  recover?: string;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = `${useId()}-problem`;
  return (
    <>
      <DraftInput
        id={id}
        recover={recover}
        aria-describedby={[problem ? problemId : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined}
        aria-invalid={invalid || !!problem || undefined}
        value={String(value ?? schema.default)}
        check={(t) => {
          const read = readNumberDraft(t, schema);
          return 'problem' in read ? { message: read.problem } : null;
        }}
        onProblem={(p) => setProblem(p?.message ?? null)}
        // Checked against the property as it is when the field is left (see check); here only that it is a number,
        // since a commit made after the AI ran is the one built when typing began, and the engine checks the range.
        onCommit={(t, edit) => {
          const read = readNumberDraft(t);
          // Emptied, a value that can go back to its default (`clearable`) sends null; any other keeps the saved one.
          return 'value' in read ? onChange(read.value, edit) : 'empty' in read ? (clearable ? onChange(null, edit) : undefined) : false;
        }}
        ariaLabel={ariaLabel}
        placeholder={placeholder}
      />
      {problem && (
        <div className="field-error" id={problemId} role="alert">
          {problem}
        </div>
      )}
    </>
  );
}

/**
 * A text property's calendar day (format date), or none. The browser's date field gives '' for a day typed only in
 * part, which would read as clearing it: nothing is committed then, and the saved day stays until the date is
 * finished or cleared.
 */
function DateProp({
  wired,
  value,
  onChange,
  name
}: {
  wired: { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: true };
  value: string;
  onChange: (v: unknown) => unknown;
  name?: string;
}) {
  const input = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const unfinished = () => !!(input.current as HTMLInputElement | null)?.validity?.badInput;
  return (
    <DraftInput
      {...wired}
      type="date"
      inputRef={input}
      className={value ? 'input' : 'input date-empty'}
      value={value}
      ariaLabel={name}
      onCommit={(v) => (unfinished() || v === value || !(v === '' || isCalendarDate(v)) ? undefined : onChange(v))}
    />
  );
}

/**
 * The control for one scalar value. With `id`, a visible <label htmlFor> names it and `describedBy` points at
 * its hint; without, it names itself with aria-label.
 */
export function ScalarEditor({
  schema,
  value,
  onChange,
  state,
  label,
  id,
  describedBy,
  invalid,
  onLive,
  onRevert,
  placeholder,
  everywhere,
  template,
  copyOnly,
  clearable,
  tooLong
}: {
  schema: ScalarPropSchema;
  value: unknown;
  onChange: (v: unknown, edit?: PendingEdit) => unknown;
  state: ProjectState;
  label?: string;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  onLive?: (text: string) => void;
  onRevert?: () => void;
  placeholder?: string;
  everywhere?: boolean;
  template?: CatalogueKind | null;
  copyOnly?: boolean;
  clearable?: boolean;
  tooLong?: (text: string) => string | undefined;
}) {
  const name = id ? undefined : (label ?? schema.label);
  const wired = { id, 'aria-describedby': describedBy, 'aria-invalid': invalid || undefined };
  // The property's place (see FieldHome): what is typed and not saved yet is kept by it for a crash (lib/draft-copies.ts).
  const home = useFieldHome();
  switch (schema.type) {
    case 'string':
      // A calendar day: a date picker, which commits only a real date or nothing (clearing it).
      if (schema.format === 'date') return <DateProp wired={wired} value={String(value ?? '')} onChange={onChange} name={name} />;
      // A text counts against its own limit (a photo's caption) or the engine's default, and keeps text over it to shorten.
      // In the content's language, but running the way its own text starts: a text property may be copy (a heading in
      // Arabic) or an address, a key or a field's name, which stay left to right.
      // A one-line text wraps rather than hiding its end (a heading, a button's words), and Enter still saves it.
      return (
        <DraftInput
          {...wired}
          recover={home ? `${home.key}|text` : undefined}
          autosave
          multiline={schema.multiline}
          wrap={!schema.multiline}
          className={schema.multiline ? undefined : 'input input-wrap'}
          rows={schema.multiline ? 2 : undefined}
          value={String(value ?? '')}
          onCommit={onChange}
          onLive={onLive}
          onRevert={onRevert}
          ariaLabel={name}
          placeholder={placeholder}
          prose="auto"
          limit={schema.maxLength ?? DEFAULT_TEXT_MAX}
          quietCount
          tooLong={tooLong}
        />
      );
    case 'richtext':
      return (
        <RichTextField
          id={id}
          describedBy={describedBy}
          invalid={invalid}
          value={richTextToMarkdown(toRichText(value, schema.plainAs), state.pages, schema.plainAs)}
          onCommit={onChange}
          pages={state.pages}
          plainAs={schema.plainAs}
          ariaLabel={name}
          copyOnly={copyOnly}
          paragraphs={'paragraphsOnly' in schema}
          placeholder={`One paragraph per line; end a line with \\ to break it inside the paragraph. The buttons above add bold, italic, links${'paragraphsOnly' in schema ? '' : ', subheadings, quotes'} and lists.`}
        />
      );
    case 'number':
      return (
        <NumberInput
          schema={schema}
          value={value}
          onChange={onChange}
          id={id}
          describedBy={describedBy}
          invalid={invalid}
          ariaLabel={name}
          placeholder={placeholder}
          clearable={clearable}
          recover={home ? `${home.key}|number` : undefined}
        />
      );
    case 'boolean':
      return <Switch id={id} describedBy={describedBy} checked={!!value} onChange={onChange} label={name ?? schema.label} />;
    case 'enum':
      return (
        <select
          className="select"
          {...wired}
          value={String(value ?? schema.default)}
          onChange={(e) => onChange(e.target.value)}
          aria-label={name}
        >
          {schema.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case 'link':
      return (
        <LinkEditor value={value as LinkValue} onChange={onChange} state={state} label={label ?? schema.label} everywhere={everywhere} />
      );
    case 'image':
      return <ImageEditor value={value as ImageValue} onChange={onChange} state={state} title={label ?? schema.label} />;
    case 'video':
      return (
        <VideoEditor
          value={value}
          onChange={onChange}
          state={state}
          label={label ?? schema.label}
          id={id}
          describedBy={describedBy}
          invalid={invalid}
          required={schema.required}
        />
      );
    case 'audio':
      return (
        <AudioEditor
          value={value}
          onChange={onChange}
          state={state}
          title={label ?? schema.label}
          id={id}
          describedBy={describedBy}
          invalid={invalid}
        />
      );
    case 'icon':
      return (
        <IconPicker
          id={id}
          describedBy={describedBy}
          value={String(value ?? schema.default)}
          onChange={onChange}
          label={label ?? schema.label}
        />
      );
    case 'choices':
      return <ChoicesEditor schema={schema} value={value} onChange={onChange} label={label} />;
    case 'shopify':
      return (
        <ShopifyBindingField
          schema={schema}
          value={value}
          onChange={onChange}
          state={state}
          label={label ?? schema.label}
          id={id}
          describedBy={describedBy}
          invalid={invalid}
          everywhere={everywhere}
          template={template}
        />
      );
    case 'token': {
      // The site's tokens of the property's group, by name. One a theme switch took away stays shown until changed.
      const ref = value && typeof value === 'object' ? (value as { token?: unknown }).token : undefined;
      const current = typeof ref === 'string' ? ref : schema.default.token;
      const tokens = declaredTokens(state).filter((t) => isGroupValue(t, schema.tokenGroup));
      return (
        <select className="select" {...wired} value={current} onChange={(e) => onChange({ token: e.target.value })} aria-label={name}>
          {!tokens.some((t) => t.id === current) && <option value={current}>Missing style: {current}</option>}
          {tokens.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      );
    }
  }
}
