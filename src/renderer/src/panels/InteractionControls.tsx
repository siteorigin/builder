/**
 * Edit everywhere's UI State & Interaction controls: the UI state a component's placements each hold (which tab
 * shows, whether a panel is open), what clicking one of its buttons does to it, and a container shown over the page
 * as a dialog or drawer while a yes/no state is on. Which elements show for which value is set under Conditions
 * (ConditionControls), and Component Studio's toolbar previews the component at any value, so a hidden tab or a
 * closed drawer can be selected and styled. Each change is planned from the project as it is when the author acts
 * (lib/ui-state) and sent against that revision, as the contract controls do, and is one Undo.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ProjectSnapshot } from '@shared/api';
import type { ButtonClickAction, ComponentDefinition, ElementNode, GraphNode, OverlayMode, OwnerRef, StateEnter, TextNode, UiStateSchema } from '@shared/types';
import { OVERLAY_MODES, STATE_ENTERS, conditionRef, isBinding, isStateRef } from '@shared/types';
import { apiActionRoutes, clickActionWords, MAX_COPY_TEXT } from '@shared/button-actions';
import { runsOnNode } from '@shared/deploy-target';
import { getTree } from '@engine/tree';
import type { EditOperation } from '@shared/ops';
import { declaredState } from '@engine/schema';
import { api, applyOps, getState, useStore } from '../store';
import { Disclosure, DraftInput, Field, Section, SwitchRow } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { isImeComposing } from '../lib/ime';
import {
  MAX_STATE_OPTIONS,
  OVERLAY_LABEL,
  STATE_ENTER_LABEL,
  actionWords,
  addOptionOp,
  addStateOp,
  clickActionOp,
  clickChoices,
  clickKey,
  initialStateOp,
  itemStateLists,
  itemStatePositions,
  newStateProblem,
  optionLabels,
  overlayOp,
  overlayOpensWhen,
  overlayRefusal,
  removeOptionOp,
  removeStateOp,
  renameOptionOp,
  renameStateOp,
  stateEnterOp,
  stateEnterRefusal,
  stateUseWords
} from '@shared/ui-state';
import { listOf } from '../lib/list-of';

/** The longest labels the operations take: a state's, and one option's. */
const LABEL_MAX = 80;

/** The definition as the project holds it now, for a change planned when the author acts. */
function current(defId: string): { snap: ProjectSnapshot; def: ComponentDefinition } | null {
  const snap = getState().snapshot;
  const def = snap && Object.hasOwn(snap.state.components, defId) ? snap.state.components[defId] : undefined;
  return snap && def ? { snap, def } : null;
}

/**
 * Plan a change on the project as it is now and send it against that revision: refused if the project moves on
 * before it lands, never applied to another project opened meanwhile. Null when there is nothing to change.
 */
function run(
  defId: string,
  plan: (def: ComponentDefinition) => EditOperation | null,
  label: string | ((def: ComponentDefinition) => string)
) {
  const now = current(defId);
  const op = now && plan(now.def);
  if (!now || !op) return null;
  const words = typeof label === 'string' ? label : label(now.def);
  return getState().snapshot?.workspaceKey === now.snap.workspaceKey
    ? applyOps([op], words, undefined, now.snap.revision)
    : Promise.resolve(null);
}

const KIND_WORDS: Record<UiStateSchema['type'], string> = { boolean: 'Yes or no', enum: 'Options', item: 'Active item' };

/** A section's summary: how many it holds, in plain words ("1 state"). */
const tally = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The component's UI state variables: add a yes/no state or one with options, rename it, its options and where every
 * placement starts, and remove what nothing uses any more (the engine names what still does).
 */
export function UiStateSection({ def, level }: { def: ComponentDefinition; level: number }) {
  const names = Object.keys(def.state ?? {});
  return (
    <Section
      title="UI state"
      id="def-state"
      level={level}
      keepMounted
      scope={names.length ? tally(names.length, 'state', 'states') : undefined}
    >
      {names.length === 0 && (
        <p className="insp-note muted">
          Values visitors change with the component’s buttons, such as which tab shows or whether a panel is open. Choose what a button does
          under When clicked.
        </p>
      )}
      {names.map((name) => (
        <StateGroup key={name} def={def} name={name} />
      ))}
      <NewState def={def} />
    </Section>
  );
}

function StateGroup({ def, name }: { def: ComponentDefinition; name: string }) {
  const id = useId();
  const s = declaredState(def, name);
  const uses = stateUseWords(def, name);
  if (!s) {
    return (
      <div className="contract-group" role="group" aria-label={name} data-state={name}>
        <div className="field-error">The UI state “{name}” is damaged. Remove it, or undo the change that damaged it.</div>
        <button className="btn btn-sm" onClick={() => void run(def.id, (d) => removeStateOp(d, name), `Remove ${name} state`)}>
          <Trash2 aria-hidden="true" /> Remove
        </button>
      </div>
    );
  }
  const title = s.label || name;
  const atMinimum = s.type === 'enum' && s.options.length <= 2;
  return (
    <div className="contract-group" role="group" aria-label={title} data-state={name}>
      <div className="field">
        <label htmlFor={`${id}-label`}>State</label>
        <div className="contract-row">
          <div className="contract-row-main">
            <DraftInput
              id={`${id}-label`}
              recover={`state:${def.id}:${name}|label`}
              aria-describedby={`${id}-uses`}
              value={s.label}
              limit={LABEL_MAX}
              quietCount
              onCommit={(v) => {
                if (!v.trim()) return false;
                void run(def.id, (d) => renameStateOp(d, name, v), `Rename ${title} state`);
              }}
            />
            {uses.length > 2 ? (
              // Led by what it discloses, so it is not read as opening the options below.
              <Disclosure
                className="contract-uses"
                summaryId={`${id}-uses`}
                summary={`${KIND_WORDS[s.type]}, used by ${uses.length} elements`}
              >
                <ul className="contract-meta">
                  {uses.map((u) => (
                    <li key={u}>{u}</li>
                  ))}
                </ul>
              </Disclosure>
            ) : (
              <span className="contract-meta" id={`${id}-uses`}>
                {KIND_WORDS[s.type]}, {uses.length ? `used by ${listOf(uses)}` : 'not used yet'}
              </span>
            )}
            {uses.length > 0 && (
              <span className="contract-meta" id={`${id}-stays`}>
                Clear its uses to remove it.
              </span>
            )}
          </div>
          <Tooltip label="Remove">
            <button
              className="icon-btn"
              aria-label={`Remove ${title}`}
              aria-disabled={uses.length > 0 || undefined}
              aria-describedby={uses.length ? `${id}-uses ${id}-stays` : undefined}
              onClick={() => !uses.length && void run(def.id, (d) => removeStateOp(d, name), `Remove ${title} state`)}
            >
              <Trash2 />
            </button>
          </Tooltip>
        </div>
      </div>
      {s.type === 'item' ? (
        <Field
          label="Each placement starts on"
          hint={`This ${(def.properties[s.list] as { itemLabel?: string } | undefined)?.itemLabel?.toLowerCase() || 'item'} of ${def.properties[s.list]?.label || s.list} (the last one when a placement has fewer). Buttons in a repeat of the list make their item the active one; content there shows for it under Conditions.`}
        >
          <select
            className="select sm"
            value={String(s.initial)}
            onChange={(e) =>
              void run(
                def.id,
                (d) => initialStateOp(d, name, Number(e.target.value)),
                `Start ${title} at item ${Number(e.target.value) + 1}`
              )
            }
          >
            {itemStatePositions(def, s).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      ) : s.type === 'boolean' ? (
        <Field label="Each placement starts">
          <select
            className="select sm"
            value={s.initial ? 'on' : 'off'}
            onChange={(e) => void run(def.id, (d) => initialStateOp(d, name, e.target.value === 'on'), `Start ${title} ${e.target.value}`)}
          >
            <option value="off">Off</option>
            <option value="on">On</option>
          </select>
        </Field>
      ) : (
        <>
          <ul className="contract-list" aria-label={`${title} options`}>
            {s.options.map((o) => (
              <li key={o.value} className="contract-row" data-option={o.value}>
                <div className="contract-row-main">
                  <DraftInput
                    className="input sm"
                    value={o.label}
                    limit={LABEL_MAX}
                    quietCount
                    ariaLabel={`Name of the ${o.label} option`}
                    onCommit={(v) => {
                      if (!v.trim()) return false;
                      void run(def.id, (d) => renameOptionOp(d, name, o.value, v), `Rename ${o.label} option`);
                    }}
                  />
                </div>
                <Tooltip label="Remove">
                  <button
                    className="icon-btn md"
                    aria-label={`Remove ${o.label}`}
                    aria-disabled={atMinimum || undefined}
                    aria-describedby={atMinimum ? `${id}-minimum` : undefined}
                    onClick={() => !atMinimum && void run(def.id, (d) => removeOptionOp(d, name, o.value), `Remove ${o.label} option`)}
                  >
                    <Trash2 />
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
          {atMinimum && (
            <p className="insp-note muted" id={`${id}-minimum`}>
              A state with options keeps at least two.
            </p>
          )}
          <AddOption def={def} name={name} label={title} />
          <Field label="Each placement starts on" controlId={`${id}-start`}>
            <select
              id={`${id}-start`}
              className="select sm"
              value={s.initial}
              onChange={(e) =>
                void run(
                  def.id,
                  (d) => initialStateOp(d, name, e.target.value),
                  `Start ${title} at ${s.options.find((o) => o.value === e.target.value)?.label ?? e.target.value}`
                )
              }
            >
              {s.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
    </div>
  );
}

/** Enter (not one that ends an input method's composition) adds. */
const onEnter = (add: () => void) => (e: KeyboardEvent<HTMLInputElement>) => {
  if (!isImeComposing(e) && e.key === 'Enter') add();
};

function AddOption({ def, name, label }: { def: ComponentDefinition; name: string; label: string }) {
  const id = useId();
  const [text, setText] = useState('');
  const s = declaredState(def, name);
  const full = s?.type === 'enum' && s.options.length >= MAX_STATE_OPTIONS;
  const add = async () => {
    const sent = text;
    if (!sent.trim() || full) return;
    // Only the text sent is cleared: one typed while it was being saved stays.
    if ((await run(def.id, (d) => addOptionOp(d, name, sent), `Add ${sent.trim()} option`)) !== null) setText((t) => (t === sent ? '' : t));
  };
  return (
    <>
      <div className="contract-add">
        <input
          className="input sm"
          value={text}
          placeholder="New option"
          aria-label={`New ${label.toLowerCase()} option`}
          aria-describedby={full ? `${id}-full` : undefined}
          maxLength={LABEL_MAX}
          disabled={full}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onEnter(() => void add())}
        />
        <button className="btn btn-sm" disabled={!text.trim() || full} onClick={() => void add()}>
          <Plus aria-hidden="true" /> Add option
        </button>
      </div>
      {full && (
        <p className="insp-note muted" id={`${id}-full`}>
          It has {MAX_STATE_OPTIONS} options, the most a state can have.
        </p>
      )}
    </>
  );
}

function NewState({ def }: { def: ComponentDefinition }) {
  const id = useId();
  const [label, setLabel] = useState('');
  const [type, setType] = useState<UiStateSchema['type']>('enum');
  const [options, setOptions] = useState('');
  const lists = itemStateLists(def);
  const [chosenList, setList] = useState('');
  const list = lists.some((l) => l.name === chosenList) ? chosenList : lists[0]?.name;
  const listed = optionLabels(options);
  const problem = newStateProblem(def, label, type, listed, list);
  // A problem is said once there is something to say it about: an untouched form only waits for its name. Once an add
  // is refused for it, it is an error on the field to fix, until that is fixed.
  const [tried, setTried] = useState(false);
  const shown = problem && (tried || label.trim() || options.trim()) ? problem : null;
  const refused = tried && !!problem;
  const badName = refused && !label.trim();
  const badOptions = refused && !badName && type === 'enum';
  const add = async () => {
    if (problem) return setTried(true);
    setTried(false);
    const [sentLabel, sentOptions] = [label, options];
    const done = await run(
      def.id,
      (d) => (newStateProblem(d, label, type, listed, list) ? null : addStateOp(d, label, type, listed, list)),
      `Add ${label.trim()} state`
    );
    // Only what was sent is cleared: text typed while it was being saved stays.
    if (done !== null) {
      setLabel((t) => (t === sentLabel ? '' : t));
      if (type === 'enum') setOptions((t) => (t === sentOptions ? '' : t));
    }
  };
  const any = Object.keys(def.state ?? {}).length > 0;
  const button = (
    <button
      className="btn btn-sm contract-add-end"
      disabled={!!problem}
      aria-describedby={shown ? `${id}-problem` : `${id}-start`}
      onClick={() => void add()}
    >
      <Plus aria-hidden="true" /> Add state
    </button>
  );
  return (
    <div className="contract-group" role="group" aria-labelledby={`${id}-title`}>
      <div className="field-label" id={`${id}-title`}>
        {any ? 'Another state' : 'New state'}
      </div>
      <div className="contract-add">
        <input
          className="input sm"
          value={label}
          placeholder={type === 'enum' ? 'Name, e.g. Billing' : 'Name, e.g. Menu open'}
          aria-label="Name of the state"
          aria-describedby={shown ? `${id}-problem` : undefined}
          aria-invalid={badName || undefined}
          maxLength={LABEL_MAX}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={onEnter(() => void add())}
        />
        <select
          className="select sm contract-kind"
          aria-label="Kind of state"
          value={type}
          onChange={(e) => setType(e.target.value as UiStateSchema['type'])}
        >
          <option value="enum">Options</option>
          <option value="boolean">Yes or no</option>
          {(lists.length > 0 || type === 'item') && <option value="item">Active item of a list</option>}
        </select>
      </div>
      <div className="contract-add">
        {type === 'item' && (
          <select
            className="select sm"
            aria-label="The list whose active item it holds"
            value={list ?? ''}
            onChange={(e) => setList(e.target.value)}
          >
            {lists.map((l) => (
              <option key={l.name} value={l.name}>
                {l.label}
              </option>
            ))}
          </select>
        )}
        {type === 'enum' && (
          <input
            className="input sm"
            value={options}
            placeholder="Options, e.g. Monthly, Annual"
            aria-label="Its options, separated by commas"
            aria-describedby={shown ? `${id}-problem` : undefined}
            aria-invalid={badOptions || undefined}
            onChange={(e) => setOptions(e.target.value)}
            onKeyDown={onEnter(() => void add())}
          />
        )}
        {button}
      </div>
      {shown ? (
        <p className={refused ? 'field-error' : 'insp-note muted'} id={`${id}-problem`}>
          {shown}
        </p>
      ) : (
        <p className="insp-note muted" id={`${id}-start`}>
          {type === 'enum'
            ? 'Each placement starts on the first option.'
            : type === 'item'
              ? 'Each placement starts on the first item.'
              : 'Each placement starts off.'}
        </p>
      )}
    </div>
  );
}

type ClickKind = 'link' | ButtonClickAction['kind'];

/**
 * What clicking a button does in place of going somewhere (#5392): go to its link (and, in a component's design, what
 * it changes of the component's UI state, below), copy text to the visitor's clipboard, or call one of the site's own
 * API endpoints with a GET. Choosing to copy or call shows the text or the endpoint to give, and only giving it
 * changes the button: then, in one change, it goes nowhere, changes no UI state, and does that.
 */
export function ButtonActionFields({ owner, node }: { owner: OwnerRef; node: GraphNode & { kind: 'link' } }) {
  const id = useId();
  const action = node.clickAction;
  // A way chosen and not given yet: the text to copy, or the endpoint to call, is asked for first.
  const [chosen, setChosen] = useState<ClickKind | null>(null);
  useEffect(() => setChosen(null), [node.id, action?.kind]);
  const kind: ClickKind = chosen ?? action?.kind ?? 'link';
  const developer = useStore((s) => !!s.settings?.developerMode && s.remote.phase !== 'admitted');
  const withServer = useStore((s) => (s.snapshot ? runsOnNode(s.snapshot.state.site) : false));
  const bound = isBinding(node.link);
  const name = node.name?.trim() || (typeof node.label === 'string' && node.label.trim() ? `“${node.label.trim()}”` : 'the button');
  // The change last sent, until it is answered: going back to the link waits for it, so an action given as the author
  // left its field (the text to copy, saved on blur) is cleared rather than kept.
  const sending = useRef<{ done: Promise<unknown>; value: ButtonClickAction | null } | null>(null);
  // Planned from the project as it is when the author acts, against that revision: refused if the button has gone. A
  // clear sent after waiting clears only an action the author knew of (`known`), never one given meanwhile elsewhere.
  const send = (next: ButtonClickAction | null, words: string, known?: readonly string[]) => {
    const snap = getState().snapshot;
    let live: GraphNode | undefined;
    try {
      live = snap ? getTree(snap.state, owner).nodes[node.id] : undefined;
    } catch {
      live = undefined;
    }
    if (!snap || live?.kind !== 'link' || (!next && !live.clickAction)) return;
    if (!next && known && !known.includes(JSON.stringify(live.clickAction))) return;
    const ops: EditOperation[] = [];
    if (next) {
      // One click does one thing: it goes nowhere and changes no UI state while it copies or calls.
      if ((live.link as { type?: unknown } | undefined)?.type !== 'none')
        ops.push({ type: 'node.setContent', owner, nodeId: node.id, field: 'link', value: { type: 'none', target: '' } });
      if (live.stateAction !== undefined) ops.push({ type: 'node.setStateAction', owner, nodeId: node.id, action: null });
    }
    ops.push({ type: 'node.setContent', owner, nodeId: node.id, field: 'clickAction', value: next });
    const sent = {
      value: next,
      done: applyOps(ops, words, undefined, snap.revision).finally(() => {
        if (sending.current === sent) sending.current = null;
      })
    };
    sending.current = sent;
  };
  return (
    <>
      <Field
        label="Does"
        controlId={id}
        hint={
          bound
            ? 'Its link comes from a property or an entry, so it goes there. Set its link to none in the design to make it copy text or call an endpoint.'
            : kind === 'link'
              ? undefined
              : 'In place of going somewhere. The editor runs it in Preview.'
        }
      >
        <select
          id={id}
          className="select"
          value={kind}
          onChange={(e) => {
            const next = e.target.value as ClickKind;
            if (next === 'link') {
              setChosen(null);
              const waiting = sending.current;
              if (waiting) {
                const known = [action, waiting.value].filter((a) => !!a).map((a) => JSON.stringify(a));
                void waiting.done.then(() => send(null, `Make ${name} go to its link`, known));
              } else if (action) send(null, `Make ${name} go to its link`);
            } else setChosen(next === action?.kind ? null : next);
          }}
        >
          <option value="link">Goes to its link</option>
          <option value="copy" disabled={bound && kind !== 'copy'}>
            Copies text
          </option>
          {(developer || kind === 'api') && (
            <option value="api" disabled={bound && kind !== 'api'}>
              Calls an API endpoint
            </option>
          )}
        </select>
      </Field>
      {kind === 'copy' && (
        <Field label="Text to copy" hint="Copied as written. Visitors are told it was copied, or that their browser didn’t allow it.">
          <DraftInput
            multiline
            rows={3}
            className="input"
            limit={MAX_COPY_TEXT}
            spellCheck={false}
            recover={`${owner.kind}:${owner.id}:${node.id}|clickAction`}
            value={action?.kind === 'copy' ? action.text : ''}
            onCommit={(v) => {
              if (!v.trim()) return false;
              send({ kind: 'copy', text: v }, `Copy text when ${name} is clicked`);
            }}
          />
        </Field>
      )}
      {kind === 'api' && (
        <ApiRouteField
          current={action?.kind === 'api' ? action.route : undefined}
          server={withServer}
          onPick={(route) => send({ kind: 'api', route }, `Call ${route} when ${name} is clicked`)}
        />
      )}
    </>
  );
}

/**
 * The site's own API endpoints a button can call: each that answers a GET with no parameters in its address, listed
 * from the project when the field shows and again when the author comes back to the app (an endpoint changed in
 * another editor). Offered in Developer mode, as Site settings lists them; one already chosen stays shown either way.
 */
function ApiRouteField({ current, server, onPick }: { current: string | undefined; server: boolean; onPick: (route: string) => void }) {
  const id = useId();
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  const developer = useStore((s) => !!s.settings?.developerMode && s.remote.phase !== 'admitted');
  const [list, setList] = useState<{ routes: string[] } | { error: string } | null>(null);
  // While a listing is out, the one shown may be out of date: nothing in it can be chosen until it is answered.
  const [listing, setListing] = useState(false);
  // Only the latest listing counts: one overtaken by another, or for a project since closed, is dropped.
  const asked = useRef(0);
  useEffect(() => {
    setList(null);
    if (!developer || !opening) return;
    const load = () => {
      const mine = ++asked.current;
      setListing(true);
      const done = (next: { routes: string[] } | { error: string }) => {
        if (mine !== asked.current) return;
        setList(next);
        setListing(false);
      };
      api.project.listEndpoints(opening).then(
        (r) => done(r.ok ? { routes: apiActionRoutes(r.endpoints) } : { error: r.message }),
        (e: unknown) => done({ error: e instanceof Error ? e.message : String(e) })
      );
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      asked.current++;
      setListing(false);
      window.removeEventListener('focus', load);
    };
  }, [developer, opening]);
  const routes = developer && list && 'routes' in list ? list.routes : [];
  const missing = !!current && !!list && 'routes' in list && !routes.includes(current);
  const hint = !developer
    ? 'Your site’s endpoints are listed in Developer mode.'
    : !list
      ? 'Looking for endpoints…'
      : 'error' in list
        ? `Your site’s endpoints can’t be listed: ${list.error}`
        : !routes.length
          ? 'None of your site’s endpoints answers a GET without parameters yet. Add one in Site settings, under API endpoints.'
          : server
            ? 'Called with a GET. Visitors are told while it works, then whether it answered.'
            : 'Called with a GET, which only a site with its server can answer. Choose Site with server in Site settings, under Deployment.';
  return (
    <Field
      label="Endpoint"
      controlId={id}
      hint={hint}
      error={missing ? `${current} isn’t one of your site’s endpoints that answers a GET. Choose another.` : undefined}
    >
      <select
        id={id}
        className="select"
        value={current ?? ''}
        disabled={!developer || listing}
        onChange={(e) => e.target.value && e.target.value !== current && onPick(e.target.value)}
      >
        {!current && <option value="">Choose an endpoint</option>}
        {current && !routes.includes(current) && <option value={current}>{current}</option>}
        {routes.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** What clicking a button of the design does to the component's UI state: nothing else, or one change to one state. */
export function ClickActionSection({ def, node, level }: { def: ComponentDefinition; node: GraphNode & { kind: 'link' }; level: number }) {
  const id = useId();
  const choices = clickChoices(def, node.id);
  const action = node.stateAction;
  const key = clickKey(action);
  const known = choices.some((c) => c.key === key);
  const stepping = !!action && (action.op === 'next' || action.op === 'prev');
  const name = node.name?.trim() || 'the button';
  // A plan made from what the section shows: refused (nothing sent) when the button's action changed since.
  const still = (d: ComponentDefinition) => {
    const live = d.tree?.nodes[node.id];
    return live?.kind === 'link' && clickKey(live.stateAction) === key ? live : null;
  };
  return (
    <Section
      title="When clicked"
      id="def-click"
      level={level}
      scope={action ? actionWords(def, action) : node.clickAction ? clickActionWords(node.clickAction) : undefined}
    >
      <ButtonActionFields owner={{ kind: 'component', id: def.id }} node={node} />
      {node.clickAction ? null : choices.length > 1 || action ? (
        <>
          <Field
            label="Also changes"
            controlId={id}
            hint="The button keeps its link. With no link it only does this, and every placement shows it."
            error={
              !known && action
                ? `This changes “${action.state}” in a way the component’s UI state no longer allows. Choose another, or clear it.`
                : undefined
            }
          >
            <select
              id={id}
              className="select"
              value={known ? key : `missing:${key}`}
              onChange={(e) => {
                const choice = choices.find((c) => c.key === e.target.value);
                if (choice)
                  void run(
                    def.id,
                    (d) => clickActionOp(d, node, choice),
                    choice.action ? `${choice.label} when ${name} is clicked` : `Clear what ${name} changes`
                  );
              }}
            >
              {choices.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
              {!known && action && <option value={`missing:${key}`}>{actionWords(def, action)} (missing)</option>}
            </select>
          </Field>
          {stepping && known && (
            <SwitchRow
              checked={action.wrap === true}
              label="Go round at the end"
              hint="After the last option it goes back to the first (and before the first, to the last)."
              onChange={(v) => {
                const choice = choices.find((c) => c.key === key);
                if (choice)
                  void run(
                    def.id,
                    (d) => (still(d) ? clickActionOp(d, still(d)!, choice, v) : null),
                    v ? `Go round when ${name} is clicked` : `Stop at the end when ${name} is clicked`
                  );
              }}
            />
          )}
        </>
      ) : (
        <p className="insp-note muted">
          Add UI state to the component (UI state, on the whole component) to make this button switch a tab or open a panel.
        </p>
      )}
    </Section>
  );
}

/** Whether to offer the Dialog or drawer control for a node: a container below the top, while the design has a yes/no state or it already is one. */
export function overlayOffered(def: ComponentDefinition, node: GraphNode): node is ElementNode {
  if (node.kind !== 'element') return false;
  // One set already (a hand edit's on the top element, say) can always be cleared.
  if (node.overlay !== undefined) return true;
  return !def.tree?.rootIds.includes(node.id) && Object.keys(def.state ?? {}).some((n) => declaredState(def, n)?.type === 'boolean');
}

/** Show a container over the page as a dialog or drawer while its yes/no state is on, or in its place. */
export function OverlaySection({ def, node, level }: { def: ComponentDefinition; node: ElementNode; level: number }) {
  const id = useId();
  const refusal = overlayRefusal(def, node);
  const mode = node.overlay;
  // A value a hand edit left that is no way of showing it: listed as it is, so choosing In its place clears it.
  const known = !mode || (OVERLAY_MODES as readonly string[]).includes(mode);
  const opens = overlayOpensWhen(def, node);
  return (
    <Section
      title="Dialog or drawer"
      id="def-overlay"
      level={level}
      defaultOpen={!!mode}
      scope={mode ? (known ? OVERLAY_LABEL[mode] : String(mode)) : undefined}
    >
      <Field
        label="Show it"
        controlId={id}
        error={mode && refusal ? `It shows in its place for now: this container ${refusal}` : undefined}
        hint={
          !mode && refusal
            ? `This container ${refusal}`
            : mode && !refusal && opens
              ? `Over the page while ${opens}: its buttons open and close it, and Escape closes it. Preview it open in Component Studio to edit what is inside.`
              : undefined
        }
      >
        <select
          id={id}
          className="select"
          value={mode ?? ''}
          onChange={(e) => {
            const next = (e.target.value || null) as OverlayMode | null;
            void run(
              def.id,
              (d) => overlayOp(d, node, next),
              next
                ? `Show ${node.name?.trim() || 'container'} as a ${next === 'dialog' ? 'dialog' : 'drawer'}`
                : `Show ${node.name?.trim() || 'container'} in its place`
            );
          }}
        >
          <option value="">In its place</option>
          {!known && <option value={String(mode)}>{String(mode)} (not a dialog or drawer)</option>}
          {OVERLAY_MODES.map((m) => (
            <option key={m} value={m} disabled={!!refusal && m !== mode}>
              {OVERLAY_LABEL[m]}
            </option>
          ))}
        </select>
      </Field>
    </Section>
  );
}

/**
 * Whether to offer the Entrance control for a node: a container or text below the top whose own condition reads one of
 * the design's UI states (a tab's panel, a disclosure's content), or one that already has an entrance.
 */
export function stateEnterOffered(def: ComponentDefinition, node: GraphNode): node is ElementNode | TextNode {
  if (node.kind !== 'element' && node.kind !== 'text') return false;
  // One set already (a hand edit's, or one whose condition was removed since) can always be cleared.
  if (node.stateEnter !== undefined) return true;
  if (def.tree?.rootIds.includes(node.id) || (node.kind === 'element' && node.overlay !== undefined)) return false;
  return [node.when, node.unless].some((c) => {
    const ref = conditionRef(c);
    return isStateRef(ref) && !!declaredState(def, ref.$state);
  });
}

/** Bring content into view with a short fade or lift each time a visitor's click shows it, or show it at once. */
export function StateEnterSection({ def, node, level }: { def: ComponentDefinition; node: ElementNode | TextNode; level: number }) {
  const id = useId();
  const preset = node.stateEnter;
  const refusal = stateEnterRefusal(def, node);
  // A value a hand edit left that is no entrance: listed as it is, so choosing At once clears it.
  const known = !preset || (STATE_ENTERS as readonly string[]).includes(preset);
  const what = node.kind === 'text' ? 'text' : 'container';
  return (
    <Section
      title="Entrance"
      id="def-state-enter"
      level={level}
      defaultOpen={!!preset}
      scope={preset ? (known ? STATE_ENTER_LABEL[preset] : String(preset)) : undefined}
    >
      <Field
        label="When its state shows it"
        controlId={id}
        error={preset && refusal ? `It shows at once for now: this ${what} ${refusal}` : undefined}
        hint={
          !preset && refusal
            ? `This ${what} ${refusal}`
            : 'Plays each time a visitor’s click shows it, never as the page first draws. Visitors who ask for reduced motion see it at once, and hiding it is always at once.'
        }
      >
        <select
          id={id}
          className="select"
          value={preset ?? ''}
          onChange={(e) => {
            const next = (e.target.value || null) as StateEnter | null;
            void run(
              def.id,
              (d) => stateEnterOp(d, node, next),
              next
                ? `${STATE_ENTER_LABEL[next]} ${node.name?.trim() || what}`
                : `Show ${node.name?.trim() || what} at once`
            );
          }}
        >
          <option value="">At once</option>
          {!known && <option value={String(preset)}>{String(preset)} (not an entrance)</option>}
          {STATE_ENTERS.map((m) => (
            <option key={m} value={m} disabled={!!refusal && m !== preset}>
              {STATE_ENTER_LABEL[m]}
            </option>
          ))}
        </select>
      </Field>
    </Section>
  );
}
