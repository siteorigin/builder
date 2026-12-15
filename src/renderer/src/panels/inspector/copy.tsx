import { FileText, MousePointerClick, Component } from 'lucide-react';
import type { CopyOnlyGrant } from '@shared/api';
import type {
  ProjectState,
  ElementRef,
  OwnerRef,
  TextNode,
  InstanceNode,
  ComponentDefinition,
  ListProp,
  ListItem,
  ImageValue
} from '@shared/types';
import { richTextToMarkdown, toRichText } from '@shared/richtext';
import { RichTextField } from '../../components/RichTextField';
import { isDraftPage } from '@engine/published-state';
import { contentLabel, refTo, fieldLabel } from '../../lib/edit-label';
import { type PendingEdit, applyWith } from '../../store';
import { LockedFields, FieldHome, Field, DraftInput } from '../../components/ui';
import { copyEditablePropsOf, copyEditableTablesOf, copyEditableListsOf, copyEditableText } from '../../lib/copy-only';
import { countsLinks } from '@shared/link-count';
import { CountsLinks, PropField, ScalarField } from '../PropEditors';
import { asCodeTakes } from '../../lib/richtext';
import { pageContentLanguage } from '../../lib/content-language';
import { resolveRef, refLabel } from '@shared/model';
import { searchSummary } from '../../lib/sharing';
import { pageUpdater } from '../../lib/page-settings';
import { EntrySourceNote, SectionSources } from '../CollectionListControls';
import { FeedEntriesSection } from './feed-entries';
import { elementKind, Header, LEVEL, Section } from './chrome';
import { PageSearchSettings } from './page-settings';
import { applyListOp, applyTableEdit, nodeAlive, propAlive, readProp, rowAlive } from './edits';
import { itemTitle, useFieldRefusals } from './reveal';

/**
 * The Inspector of a live session's copy editor (#1318): the words of a page's own text element, or the copy and
 * pictures of a component placed on a page that the host lets a copy editor change, and nothing else. A part picked
 * inside a placement shows its placement's. With nothing selected, the page's search title and description (#2187).
 * While editing is paused the fields stay, locked, with why.
 */
export function CopyInspector({
  state,
  grant,
  selection,
  pageId,
  reason
}: {
  state: ProjectState;
  grant: CopyOnlyGrant;
  selection: ElementRef | null;
  pageId: string | null;
  reason: string;
}) {
  // Inside a component placed on a page, what a copy editor can change is its placement's own.
  const ref =
    selection && selection.owner.kind === 'page' && selection.instancePath.length
      ? { owner: selection.owner, instancePath: [], nodeId: selection.instancePath[0] }
      : selection;
  const node = ref && !ref.slot ? resolveRef(state, ref).node : undefined;
  const props = ref && node?.kind === 'instance' ? copyEditablePropsOf(state, grant, ref) : [];
  const tables = ref && node?.kind === 'instance' ? copyEditableTablesOf(state, grant, ref) : [];
  const lists = ref && node?.kind === 'instance' ? copyEditableListsOf(state, grant, ref) : [];
  const text = !!ref && node?.kind === 'text' && copyEditableText(state, ref);
  const note = grant.paused ? <p className="insp-note">{reason}</p> : null;
  const page = !ref && pageId && Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (page)
    return (
      <div className="panel-body insp">
        <Header title={page.title} titleLanguage={pageContentLanguage(state.site, page)} kind="Page (copy editing)" icon={<FileText />} />
        {note}
        <LockedFields value={grant.paused}>
          <Section title="Search & sharing" id="page-seo" level={LEVEL} scope={searchSummary(page)}>
            <PageSearchSettings page={page} state={state} draft={isDraftPage(state, page)} upd={pageUpdater(page)} />
          </Section>
        </LockedFields>
        <p className="faint insp-note">
          Select text or a section on the page to change its words and pictures. Everything else is the host’s to change.
        </p>
      </div>
    );
  if (!ref || !node)
    return (
      <div className="panel-body insp">
        <div className="empty-insp">
          <MousePointerClick />
          <span>Select text or a section on the page to change its words and pictures. Everything else is the host’s to change.</span>
        </div>
        {note}
      </div>
    );
  const title = refLabel(state, ref);
  const def = node.kind === 'instance' ? state.components[node.definitionId] : undefined;
  return (
    <div className="panel-body insp">
      <Header
        title={title}
        kind={`${def ? def.name : elementKind(node).name} (copy editing)`}
        icon={def ? <Component /> : elementKind(node).icon}
      />
      {note}
      <LockedFields value={grant.paused}>
        <Section title="Content" id="copy-content" level={LEVEL}>
          {text && node.kind === 'text' ? <CopyTextField state={state} owner={ref.owner} node={node} /> : null}
          {node.kind === 'instance' && def && (props.length || tables.length) ? (
            <CopyPropFields state={state} owner={ref.owner} node={node} def={def} props={props} tables={tables} />
          ) : null}
          {node.kind === 'instance' && def && lists.length ? (
            <CopyListFields state={state} owner={ref.owner} node={node} def={def} lists={lists} />
          ) : null}
          {!text && !props.length && !tables.length && !lists.length && (
            <p className="faint insp-note">
              Only the host can change this. As a copy editor, you change the words of the text on the site’s pages, and the copy and
              pictures of the sections the host lets you.
            </p>
          )}
        </Section>
      </LockedFields>
      {/* The collections the section shows, and the entry a card shows, are written in Content, which a copy editor has (#3018). */}
      {selection?.itemPath?.length ? <EntrySourceNote state={state} selection={selection} /> : null}
      {selection && !selection.itemPath?.length ? <FeedEntriesSection state={state} selection={selection} /> : null}
      <SectionSources state={state} owner={ref.owner} node={node} />
    </div>
  );
}

/** A page's own text element's words, as a copy editor types them in the Inspector. */
function CopyTextField({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: TextNode }) {
  const content = (value: unknown, edit?: PendingEdit) =>
    void applyWith(
      edit,
      [{ type: 'node.setContent', owner, nodeId: node.id, field: 'text', value }],
      contentLabel(state, 'text', refTo(owner, node.id)),
      `${node.id}:text`
    );
  return (
    <div data-field="text">
      <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
        {node.rich ? (
          <Field label="Text" hint="Or double-click the text on the page to edit it there." controlId={`${node.id}-copy-text`}>
            <RichTextField
              id={`${node.id}-copy-text`}
              value={richTextToMarkdown(toRichText(node.text), state.pages)}
              onCommit={(v, edit) => content(v, edit)}
              pages={state.pages}
              copyOnly
            />
          </Field>
        ) : (
          <Field label="Text" hint="Or double-click the text on the page to edit it there.">
            <DraftInput
              prose
              multiline
              rows={2}
              recover={`${owner.kind}:${owner.id}:${node.id}|text`}
              value={String(node.text)}
              onCommit={(v) => content(v)}
            />
          </Field>
        )}
      </FieldHome>
    </div>
  );
}

/**
 * The copy and pictures of a placement that the host lets a copy editor change, each a whole property, and the tables
 * whose cells' words and columns' names it may change one at a time (#3458), in the design's order.
 */
function CopyPropFields({
  state,
  owner,
  node,
  def,
  props,
  tables
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: InstanceNode;
  def: ComponentDefinition;
  props: string[];
  tables: string[];
}) {
  const here = refTo(owner, node.id);
  const { claim, refused } = useFieldRefusals(`${owner.kind}:${owner.id}:${node.id}`);
  const set = (prop: string, value: unknown, edit?: PendingEdit) =>
    applyWith(
      edit,
      [{ type: 'instance.setProp', owner, nodeId: node.id, prop, value }],
      fieldLabel(state, def.properties[prop]?.label ?? prop, here),
      `${node.id}:${prop}`
    );
  const shown = Object.keys(def.properties).filter((key) => props.includes(key) || tables.includes(key));
  return (
    <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
      {shown.map((key) => {
        const schema = def.properties[key];
        // Named by its property, as a placement's own Content names it, so Find and replace's Open lands on it.
        return (
          <div key={key} data-field={key}>
            <CountsLinks.Provider value={countsLinks(def)}>
              <PropField
                name={key}
                schema={schema}
                value={node.props[key] ?? schema.default}
                onChange={(v, edit) => claim(key, {}, () => set(key, v, edit))}
                onList={() => undefined}
                onTable={
                  tables.includes(key)
                    ? (edit) => claim(key, {}, () => applyTableEdit(owner, node.id, key, edit, fieldLabel(state, schema.label, here)))
                    : async () => false
                }
                read={() => readProp(owner, node.id, key)}
                alive={propAlive(owner, node.id, key)}
                refused={refused(key)}
                state={state}
                typedAt={def.kind === 'code' ? here : undefined}
                copyOnly
              />
            </CountsLinks.Provider>
          </div>
        );
      })}
    </FieldHome>
  );
}

/**
 * The copy and pictures of the items of a placement's lists that the host lets a copy editor change (#2191): each item
 * in the list's order, under its name, with only those fields. The list keeps its items: none is added, removed or
 * moved here. Laid out as findField reads a list item's field, so Find and replace's Open and a double-click on the
 * page land on it.
 */
function CopyListFields({
  state,
  owner,
  node,
  def,
  lists
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: InstanceNode;
  def: ComponentDefinition;
  lists: { prop: string; fields: string[] }[];
}) {
  const here = refTo(owner, node.id);
  const { claim, refused } = useFieldRefusals(`${owner.kind}:${owner.id}:${node.id}`);
  return (
    <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
      {lists.map(({ prop, fields }) => {
        const schema = asCodeTakes(state, def, prop, def.properties[prop] as ListProp);
        const items = (Array.isArray(node.props[prop]) ? node.props[prop] : schema.default) as ListItem[];
        return (
          <div key={prop} data-field={prop} className="copy-list">
            <p className="copy-list-title">{schema.label}</p>
            {items.map((item, i) => (
              <div
                key={item.id}
                id={`list-item-${item.id}`}
                className="insp-group"
                role="group"
                aria-label={`${schema.itemLabel} ${i + 1}`}
              >
                <p className="copy-list-item-title faint">{itemTitle(def, items, prop, item.id).replace(/^./, (c) => c.toUpperCase())}</p>
                <FieldHome part={`prop:${prop}`} alive={propAlive(owner, node.id, prop)}>
                  {fields.map((field) => {
                    const f = schema.fields[field];
                    const value = Object.hasOwn(item, field) ? item[field] : f.default;
                    // A picture is replaced from the library, never added: an item without one has none to change.
                    const id = f.type === 'image' ? (value as ImageValue | null)?.assetId : undefined;
                    if (
                      f.type === 'image' &&
                      !(typeof id === 'string' && Object.hasOwn(state.assets.assets, id) && state.assets.assets[id].kind === 'image')
                    )
                      return null;
                    const at = { itemId: item.id, field };
                    const set = (value: unknown, edit?: PendingEdit) =>
                      claim(prop, at, () =>
                        applyListOp(
                          owner,
                          node.id,
                          prop,
                          { kind: 'field', itemId: item.id, field, value, edit },
                          fieldLabel(state, schema.label, here),
                          `${node.id}:${prop}:${item.id}:${field}`
                        )
                      );
                    return (
                      <div key={field} data-field={field}>
                        <FieldHome part={`item:${item.id}:${field}`} alive={rowAlive(owner, node.id, prop, item.id, field)}>
                          <CountsLinks.Provider value={countsLinks(def)}>
                            <ScalarField
                              schema={f}
                              value={value}
                              state={state}
                              onChange={set}
                              copyOnly
                              {...(refused(prop)(at) ? { error: refused(prop)(at) } : {})}
                            />
                          </CountsLinks.Provider>
                        </FieldHome>
                      </div>
                    );
                  })}
                </FieldHome>
              </div>
            ))}
          </div>
        );
      })}
    </FieldHome>
  );
}
