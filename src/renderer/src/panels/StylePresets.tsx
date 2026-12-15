/**
 * Style presets in the editor (#5388): named resting styles an element links to in order (shared/element-presets.ts).
 * The Inspector's Style section lists the presets the selected element links, weakest first, to move, unlink or edit,
 * with a list to link another and New preset, which moves the element's own resting styles a preset can hold into a new
 * preset linked to it, so it looks the same and the look can be shared. A preset is edited with the same style controls
 * as an element, for all sizes at rest only. Site styles' Yours section lists every preset with where it is used. Removing
 * one still linked asks first, saying how many elements it is linked to; they keep their own styles and other presets.
 *
 * Each change is planned on the project as this window has it when the author acts, and sent with that revision: a
 * change landed meanwhile (an earlier click still saving, a collaborator's edit) refuses it rather than being written
 * over, and the author chooses again.
 */
import './StylePresets.css';
import { useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, Unlink } from 'lucide-react';
import type { GraphNode, OwnerRef, ProjectState, ResponsiveStyles, StyleValue, TokenDef } from '@shared/types';
import type { EditOperation, Op } from '@shared/ops';
import { STYLE_COVERS, STYLE_PROP_MAP, type StyleLayer } from '@shared/styles';
import {
  isPresetStyleProp,
  linkedIds,
  MAX_LINKED_PRESETS,
  MAX_STYLE_PRESETS,
  presetById,
  presetLinkError,
  presetRules,
  presetsShown,
  presetValueError,
  presetUses,
  PRESET_STYLE_PROPS,
  sitePresets,
  STYLE_PRESET_NAME_MAX
} from '@shared/element-presets';
import { newId } from '@shared/ids';
import { ownerLabel, treeFor } from '@shared/model';
import { applyOps, commitOps, confirmDialog, useStore } from '../store';
import { DraftInput, Facts } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { describeStyleValue, FixedStyleScope, StyleControls } from './StyleControls';
import { styleKey } from './inspector/styling';
import type { ProvenanceLayerInfo } from './StyleProvenance';

/**
 * The presets an element links, as the style controls read them: each a layer under the element's own rules, and what
 * they give at each size together (a later preset over an earlier one, as the stylesheet cascades them), shown beneath
 * the element's own values.
 */
export function presetLayers(
  state: ProjectState,
  node: GraphNode
): { layers: StyleLayer[]; info: ProvenanceLayerInfo[]; inherited: ResponsiveStyles } | null {
  const linked = linkedIds(node).flatMap((id) => {
    const preset = presetById(state.tokens, id);
    return preset ? [preset] : [];
  });
  if (!linked.length) return null;
  const presets: StyleLayer[] = linked.map((preset) => ({ styles: { base: presetRules(preset) }, strength: 1 }));
  return {
    // Equally strong, the element's own rules come last: they win over every preset.
    layers: [...presets, { styles: node.styles, strength: 1 }],
    info: [...linked.map((preset) => ({ name: `Style preset ${preset.name}` })), { name: 'This element' }],
    inherited: presetsShown(state.tokens, node) ?? {}
  };
}

/** A preset's name no other preset has: "Preset 1", "Preset 2", … */
function freshName(state: ProjectState): string {
  const taken = new Set(Object.values(sitePresets(state.tokens)).map((p) => String(p?.name ?? '').toLocaleLowerCase()));
  for (let i = 1; ; i++) if (!taken.has(`preset ${i}`)) return `Preset ${i}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Where a preset is linked, as a short phrase: "Home (2), the shared header". Two pages of the same title are two places. */
function placesOf(state: ProjectState, presetId: string): { count: number; places: string } {
  const uses = presetUses(state).get(presetId) ?? [];
  const counts = new Map<string, { label: string; n: number }>();
  for (const u of uses) {
    const key = `${u.owner.kind}:${u.owner.id}`;
    const at = counts.get(key) ?? { label: ownerLabel(state, u.owner), n: 0 };
    counts.set(key, { ...at, n: at.n + 1 });
  }
  return { count: uses.length, places: [...counts.values()].map(({ label, n }) => (n > 1 ? `${label} (${n})` : label)).join(', ') };
}

/** The project as this window has it now, for a change planned on it, with the revision that change is sent against. */
const current = () => {
  const snap = useStore.getState().snapshot;
  return snap && !snap.readOnly ? snap : null;
};

/**
 * Remove a preset: at once while nothing links it, otherwise once the author agrees to unlink it from the elements the
 * question names. Sent against the project the question was asked about, so a link made while it was open is never
 * unlinked unasked: the change is refused, and the author chooses again.
 */
export async function removePreset(presetId: string): Promise<void> {
  const snap = current();
  const preset = snap && presetById(snap.state.tokens, presetId);
  if (!snap || !preset) return;
  const { count, places } = placesOf(snap.state, presetId);
  if (count) {
    const ok = await confirmDialog({
      title: `Delete the style preset “${preset.name}”?`,
      body: `It is linked to ${plural(count, 'element', 'elements')} on ${places}. They lose its styles and keep their own styles and any other presets.`,
      confirmLabel: 'Unlink and delete',
      tone: 'caution'
    });
    if (!ok || useStore.getState().snapshot?.workspaceKey !== snap.workspaceKey) return;
  }
  await applyOps(
    [{ type: 'stylePreset.remove', presetId, ...(count ? { detach: true } : {}) }],
    `Delete style preset ${preset.name}`,
    undefined,
    snap.revision
  );
}

/** A preset's styles as a list to read, for a project that can't be changed. */
function PresetSummary({ styles, tokens }: { styles: Record<string, StyleValue>; tokens: TokenDef[] }) {
  const rows = Object.entries(styles).filter(([k]) => STYLE_PROP_MAP[k]);
  if (!rows.length) return <p className="faint sp-uses">No styles yet.</p>;
  return (
    <dl className="sp-summary">
      {rows.map(([k, v]) => (
        <div key={k} className="sp-summary-row">
          <dt>{STYLE_PROP_MAP[k].label}</dt>
          <dd>{describeStyleValue(STYLE_PROP_MAP[k], v, tokens) || String(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One preset's name, where it is linked, and its styles, edited for all sizes at rest. */
export function PresetEditor({ state, presetId, tokens, id }: { state: ProjectState; presetId: string; tokens: TokenDef[]; id?: string }) {
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const nameId = useId();
  const preset = presetById(state.tokens, presetId);
  const { count, places } = useMemo(() => placesOf(state, presetId), [state, presetId]);
  // One object, so the controls tell the preset's own rules among their layers.
  const styles = useMemo(() => (preset ? { base: preset.styles } : undefined), [preset]);
  if (!preset || !styles) return null;
  // The controls offer only what a preset holds; the project checks each value again as it saves it.
  const setOp = (property: string, value: StyleValue | null): EditOperation => ({
    type: 'stylePreset.setStyle',
    presetId,
    property,
    value: value as Op<'stylePreset.setStyle'>['value']
  });
  return (
    <div className="sp-editor" id={id} data-preset-id={presetId}>
      <div className="field">
        <label className="field-label" htmlFor={nameId}>
          Name
        </label>
        <DraftInput
          id={nameId}
          value={preset.name}
          limit={STYLE_PRESET_NAME_MAX}
          quietCount
          readOnly={readOnly}
          onCommit={(v) =>
            !readOnly && v.trim() && v.trim() !== preset.name
              ? applyOps([{ type: 'stylePreset.rename', presetId, name: v }], `Rename style preset ${preset.name}`)
              : undefined
          }
        />
      </div>
      <p className="faint sp-uses">
        {count ? `Linked to ${plural(count, 'element', 'elements')} on ${places}.` : 'Not linked to any element yet.'} A change here
        restyles the elements it is linked to at every size, except where an element sets that style itself or links a later preset that
        does.
      </p>
      {readOnly ? (
        <PresetSummary styles={preset.styles} tokens={tokens} />
      ) : (
        <FixedStyleScope.Provider value="base">
          <StyleControls
            styles={styles}
            inherited={undefined}
            layers={[{ styles, strength: 1 }]}
            layerInfo={[{ name: `Style preset ${preset.name}` }]}
            allowed={[...PRESET_STYLE_PROPS]}
            tokens={tokens}
            states={false}
            onSet={(property, value, expectedRevision, _state, opts) =>
              commitOps(
                [setOp(property, value)],
                `Change ${STYLE_PROP_MAP[property]?.label ?? property} in style preset ${preset.name}`,
                styleKey(property, `preset:${presetId}:${property}`, value, opts),
                expectedRevision
              )
            }
            onSetMany={(changes, doing) =>
              commitOps(
                changes.map((c) => setOp(c.property, c.value)),
                `${doing} in style preset ${preset.name}`
              )
            }
          />
        </FixedStyleScope.Provider>
      )}
      {!readOnly && (
        <button className="btn btn-sm sp-delete" onClick={() => void removePreset(presetId)}>
          <Trash2 /> Delete preset
        </button>
      )}
    </div>
  );
}

/**
 * Styles a preset can hold that an element's own style kept beside them overrides unless they are written after it: text
 * decoration beside a drawn underline (which turns the usual one off), line wrapping beside truncation (which turns it
 * off). Moved into a preset they would be written before it and lose, so New preset leaves them where they are.
 */
const KEPT_BESIDE: Record<string, readonly string[]> = {
  underlineReveal: ['textDecorationLine', 'textDecorationStyle', 'textDecorationColor', 'textDecorationThickness'],
  truncate: ['whiteSpace', 'overflow', 'textOverflow']
};

/**
 * The Inspector's style presets for an element of a page, the shared header or footer, or a layout: those it links in
 * order, a list to link another, and New preset. Nothing where an element takes no presets (a component's design).
 */
export function ElementPresets({
  state,
  owner,
  node,
  tokens,
  label
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: GraphNode;
  tokens: TokenDef[];
  /** What the element is called, for History and the buttons' names. */
  label: string;
}) {
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const [editing, setEditing] = useState<string | null>(null);
  const baseId = useId();
  if (presetLinkError(owner.kind, node)) return null;
  const linked = linkedIds(node);
  // The links to presets the site has, in order: what Move reorders and what counts against the most an element links.
  const valid = linked.filter((id) => presetById(state.tokens, id));
  const all = sitePresets(state.tokens);
  const unlinked = Object.keys(all)
    .filter((id) => !linked.includes(id) && presetById(state.tokens, id))
    .sort((a, b) => all[a].name.localeCompare(all[b].name));
  /** The element as the project has it now, with the presets it links that the site has. */
  const now = () => {
    const snap = current();
    const n = snap && treeFor(snap.state, owner)?.nodes[node.id];
    return snap && n ? { snap, n, links: linkedIds(n).filter((id) => presetById(snap.state.tokens, id)) } : null;
  };
  // The whole list is sent, so a link to a preset the site no longer has goes with any change to it.
  const setLinks = (edit: (links: string[]) => string[] | null, doing: string) => {
    const at = now();
    const next = at && edit(at.links);
    if (!at || !next) return;
    void applyOps(
      [{ type: 'node.setStylePresets', owner, nodeId: node.id, presetIds: next }],
      `${doing} for ${label}`,
      undefined,
      at.snap.revision
    );
  };
  const move = (id: string, by: -1 | 1) =>
    setLinks((links) => {
      const i = links.indexOf(id);
      if (i < 0 || i + by < 0 || i + by >= links.length) return null;
      const next = [...links];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    }, 'Reorder style presets');
  // Its own resting styles for all sizes that a preset can hold move into the new preset, linked last: it looks the same.
  const newPreset = async () => {
    const at = now();
    if (!at || Object.keys(sitePresets(at.snap.state.tokens)).length >= MAX_STYLE_PRESETS) return;
    const kept = new Set(
      Object.entries(KEPT_BESIDE).flatMap(([by, props]) =>
        Object.values(at.n.styles ?? {}).some((rules) => rules && rules[by] !== undefined) ? props : []
      )
    );
    // A value of its own with a priority stays its own too: a preset can't hold one.
    const base = Object.entries(at.n.styles?.base ?? {});
    const moves = ([k, v]: [string, unknown]) => isPresetStyleProp(k) && !kept.has(k) && !presetValueError(v);
    // And what a style staying on it covers (a Border's sides, a text style's size) stays with it, since the element's
    // own rule is written after the preset's and its covering style would otherwise win over them there.
    const covered = new Set(base.filter((e) => !moves(e)).flatMap(([k]) => STYLE_COVERS[k] ?? []));
    const own = base.filter((e) => moves(e) && !covered.has(e[0]));
    const presetId = newId('sp');
    const ops: EditOperation[] = [
      {
        type: 'stylePreset.create',
        presetId,
        name: freshName(at.snap.state),
        styles: Object.fromEntries(own) as Op<'stylePreset.create'>['styles']
      },
      { type: 'node.setStylePresets', owner, nodeId: node.id, presetIds: [...at.links, presetId] },
      ...own.map(([property]) => ({
        type: 'node.setStyle' as const,
        owner,
        nodeId: node.id,
        scope: 'base' as const,
        property,
        value: null
      }))
    ];
    const done = await applyOps(ops, `New style preset from ${label}`, undefined, at.snap.revision);
    if (done) setEditing(presetId);
  };
  const full = valid.length >= MAX_LINKED_PRESETS;
  const canCreate = !full && Object.keys(all).length < MAX_STYLE_PRESETS;
  return (
    <div className="sp-element" role="group" aria-labelledby={`${baseId}-head`}>
      <div className="sp-element-head">
        <span className="field-label" id={`${baseId}-head`}>
          Style presets
        </span>
        {!readOnly && canCreate && (
          <Tooltip label="Move this element's resting styles into a new preset">
            <button className="btn btn-sm sp-new" onClick={() => void newPreset()}>
              <Plus /> New preset
            </button>
          </Tooltip>
        )}
      </div>
      {linked.length > 0 && (
        <ol className="sp-presets-list">
          {linked.map((id) => {
            const preset = presetById(state.tokens, id);
            const name = preset?.name ?? 'A removed preset';
            const i = valid.indexOf(id);
            const open = editing === id && !!preset;
            const panel = `${baseId}-${id}`;
            return (
              <li key={id} className={`sp-row${open ? ' is-open' : ''}`}>
                <span className="sp-name">{name}</span>
                {!readOnly && (
                  <span className="sp-actions">
                    {preset && (
                      <Tooltip label={open ? 'Close' : 'Edit preset'}>
                        <button
                          className="icon-btn"
                          aria-label={open ? `Close the style preset ${name}` : `Edit the style preset ${name}`}
                          aria-expanded={open}
                          aria-controls={open ? panel : undefined}
                          onClick={() => setEditing(open ? null : id)}
                        >
                          <Pencil />
                        </button>
                      </Tooltip>
                    )}
                    {preset && (
                      <Tooltip label="Move up">
                        <button className="icon-btn" aria-label={`Move ${name} up`} disabled={i <= 0} onClick={() => move(id, -1)}>
                          <ArrowUp />
                        </button>
                      </Tooltip>
                    )}
                    {preset && (
                      <Tooltip label="Move down">
                        <button
                          className="icon-btn"
                          aria-label={`Move ${name} down`}
                          disabled={i < 0 || i === valid.length - 1}
                          onClick={() => move(id, 1)}
                        >
                          <ArrowDown />
                        </button>
                      </Tooltip>
                    )}
                    <Tooltip label="Unlink">
                      <button
                        className="icon-btn"
                        aria-label={`Unlink ${name} from ${label}`}
                        onClick={() => {
                          if (editing === id) setEditing(null);
                          setLinks((links) => links.filter((x) => x !== id), `Unlink style preset ${name}`);
                        }}
                      >
                        <Unlink />
                      </button>
                    </Tooltip>
                  </span>
                )}
                {/* Keyed by preset, so a draft or a pending save in one preset's controls never carries into another's. */}
                {open && <PresetEditor key={id} id={panel} state={state} presetId={id} tokens={tokens} />}
              </li>
            );
          })}
        </ol>
      )}
      {valid.length > 1 && <p className="faint sp-note">A later preset wins where two set the same style.</p>}
      {linked.length > 0 && <p className="faint sp-note">This element’s own styles win over its presets.</p>}
      {!readOnly && !full && unlinked.length > 0 && (
        <select
          className="select sp-pick"
          aria-label={`Link a style preset to ${label}`}
          value=""
          onChange={(e) => {
            const id = e.target.value;
            if (id)
              setLinks(
                (links) => (links.includes(id) || links.length >= MAX_LINKED_PRESETS ? null : [...links, id]),
                `Link style preset ${all[id]?.name ?? ''}`
              );
          }}
        >
          <option value="">Link a preset…</option>
          {unlinked.map((id) => (
            <option key={id} value={id}>
              {all[id].name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/** Site styles' list of the site's style presets: each with where it is linked, to edit, rename or delete. */
export function PresetLibrary({ state, tokens }: { state: ProjectState; tokens: TokenDef[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const baseId = useId();
  const all = sitePresets(state.tokens);
  const ids = Object.keys(all)
    .filter((id) => presetById(state.tokens, id))
    .sort((a, b) => all[a].name.localeCompare(all[b].name));
  const uses = useMemo(() => presetUses(state), [state]);
  return (
    <div className="ss-group sp-library" role="group" aria-label="Style presets">
      <div className="ss-detail-label">Style presets</div>
      {ids.length ? (
        <ul className="sp-presets-list">
          {ids.map((id) => {
            const n = uses.get(id)?.length ?? 0;
            const preset = all[id];
            const panel = `${baseId}-${id}`;
            return (
              <li key={id} className={`sp-row${open === id ? ' is-open' : ''}`}>
                <button
                  className="sp-name sp-toggle"
                  aria-expanded={open === id}
                  aria-controls={open === id ? panel : undefined}
                  onClick={() => setOpen(open === id ? null : id)}
                >
                  {preset.name}
                </button>
                <Facts className="faint">
                  {plural(Object.keys(preset.styles).length, 'style', 'styles')}
                  {n ? `linked to ${plural(n, 'element', 'elements')}` : 'not linked'}
                </Facts>
                {open === id && <PresetEditor id={panel} state={state} presetId={id} tokens={tokens} />}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ss-none">
          No style presets yet. Select an element and choose New preset in its Style section to share its look with other elements.
        </p>
      )}
    </div>
  );
}
