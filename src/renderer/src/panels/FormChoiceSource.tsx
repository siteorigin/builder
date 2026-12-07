/**
 * A contact form question's choices from a collection (#3183), in the inspector: a dropdown or single-choice question
 * offers either the choices typed into it (`manual`, the usual choices editor) or a
 * collection's entries, chosen by collection and filters, labelled by one of their fields, with extra choices of its
 * own after them. Every change is one edit (instance.setChoiceSource).
 */
import { useId, type ReactNode } from 'react';
import type { ChoicesProp, InstanceNode, ListItem, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { normalizeCollectionQuery, queryCollection, type CollectionQuery } from '@shared/collection-query';
import { rowFieldSchemas } from '@shared/collection-rows';
import {
  DEFAULT_CHOICE_LABEL_FIELD,
  choiceConnectionProblem,
  choiceLabelProblem,
  choiceSourceOf,
  connectedChoices
} from '@shared/form-choice-sources';
import { queryProblem } from '@engine/collection-sources';
import { applyOps } from '../store';
import { ChoiceField, Field } from '../components/ui';
import { QueryControls } from './CollectionListControls';
import { ScalarField } from './PropEditors';
import './CollectionListControls.css';

const EXTRAS: ChoicesProp = {
  type: 'choices',
  label: 'Extra choices',
  default: [],
  description: 'Offered after the entries, such as “Help me choose”.'
};

/** The question's label, for history and messages. */
const questionWords = (item: ListItem) => (typeof item.label === 'string' && item.label.trim() ? `“${item.label.trim()}”` : 'the question');

export function FormChoiceSource({
  state,
  owner,
  node,
  item,
  manual,
  readOnly
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: InstanceNode;
  item: ListItem;
  manual: ReactNode;
  readOnly?: boolean;
}) {
  const id = useId();
  const connection = choiceSourceOf(node, item.id);
  const collections = Object.values(state.collections ?? {}).sort((a, b) => a.settings.name.localeCompare(b.settings.name));
  if (!collections.length && !connection) return <>{manual}</>;
  const words = questionWords(item);
  // Each edit sends only what it changes, and what it leaves out stays as saved: an edit still on its way to the
  // project is never undone by the next one carrying back what it changed.
  const send = (source: { query?: CollectionQuery; labelField?: string; extras?: unknown[] } | null, label: string) =>
    applyOps([{ type: 'instance.setChoiceSource', owner, nodeId: node.id, itemId: item.id, source } as EditOperation], label);
  const mode = connection ? 'collection' : 'own';
  const toggle = (
    <ChoiceField
      label="Choices from"
      value={mode}
      options={[
        { value: 'own', label: 'Typed in' },
        { value: 'collection', label: 'A collection' }
      ]}
      onChange={(v) => {
        if (v === mode || readOnly) return;
        if (v === 'own') return void send(null, `Type in the choices of ${words}`);
        void send(
          { query: { collectionId: collections[0].settings.id }, labelField: DEFAULT_CHOICE_LABEL_FIELD },
          `Offer a collection's entries as the choices of ${words}`
        );
      }}
    />
  );
  if (!connection)
    return (
      <div className="cq-source" data-choice-source={item.id}>
        {toggle}
        {manual}
      </div>
    );
  const query: CollectionQuery = normalizeCollectionQuery(connection.query) ?? {
    collectionId: String((connection.query as { collectionId?: unknown } | undefined)?.collectionId ?? '')
  };
  const collection = queryCollection(state, query);
  const labels = collection ? Object.entries(rowFieldSchemas(collection)).filter(([f]) => !choiceLabelProblem(collection, f)) : [];
  const problem = choiceConnectionProblem(state, connection) ?? queryProblem(state, owner, query);
  // A label field the collection no longer has is said on its own select, not again below.
  const labelGone = !!collection && !labels.some(([f]) => f === connection.labelField);
  const found = problem ? 0 : connectedChoices(state, { ...connection, extras: undefined }).length;
  const extras = connection.extras ?? [];
  return (
    <div className="cq-source cq-connected" data-choice-source={item.id}>
      {toggle}
      <QueryControls
        state={state}
        owner={owner}
        query={query}
        fixed
        onChange={(q) => {
          // Another collection without the field the choices were labelled with starts from its entries' titles.
          const next = queryCollection(state, q);
          const relabel = !!next && !!choiceLabelProblem(next, connection.labelField);
          void send({ query: q, ...(relabel ? { labelField: DEFAULT_CHOICE_LABEL_FIELD } : {}) }, `Choose which entries ${words} offers`);
        }}
        // A status, kept mounted, so the count a change of the query makes is heard as well as seen.
        note={
          <p className="insp-note faint">
            <span role="status">{problem ? null : found === 1 ? 'Offers 1 entry now.' : `Offers ${found} entries now.`}</span>
          </p>
        }
      />
      <Field label="Each choice shows" controlId={`${id}-label`} error={labelGone ? 'Its field is gone: choose another.' : undefined}>
        <select
          id={`${id}-label`}
          className="select sm"
          value={connection.labelField}
          disabled={readOnly}
          onChange={(e) => void send({ labelField: e.target.value }, `Choose what the choices of ${words} show`)}
        >
          {!labels.some(([f]) => f === connection.labelField) && <option value={connection.labelField}>Field no longer available</option>}
          {labels.map(([f, s]) => (
            <option key={f} value={f}>
              {s.label}
            </option>
          ))}
        </select>
      </Field>
      <ScalarField
        schema={EXTRAS}
        value={extras}
        state={state}
        onChange={(v) => send({ extras: Array.isArray(v) ? v : [] }, `Change the extra choices of ${words}`)}
      />
      {problem && !(labelGone && problem === choiceLabelProblem(collection!, connection.labelField)) && (
        <p className="insp-note error">{problem}</p>
      )}
      <p className="insp-note faint">
        Each entry is sent as the label it shows. The choices typed into the question are kept: they show again when its choices are typed
        in.
      </p>
    </div>
  );
}
