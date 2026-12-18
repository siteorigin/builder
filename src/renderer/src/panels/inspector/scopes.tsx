import { designStyles } from '@shared/variants';
import { type ReactNode, Fragment } from 'react';
import { Layers, Users, Pencil, FileText, ChevronDown } from 'lucide-react';
import type { ProjectState, OwnerRef, ComponentDefinition, InstanceNode, StyleValue } from '@shared/types';
import { type ShellPart, showsPart, isShellPart } from '@shared/page-shell';
import {
  shellMarkOf,
  shellMarkFor,
  shellLanguages,
  englishLanguageName,
  shellLanguageMark,
  shownShellRoots,
  shellLanguage
} from '@shared/shell-languages';
import { columnLayoutPart, partStacksInCode } from '@shared/styles';
import { forLabel, refTo } from '../../lib/edit-label';
import { entriesCount, entryNounLower } from '@shared/content';
import { hiddenWords, partCount, partVaries, partVisibility } from '../../lib/layout-parts';
import { sampleEntries } from '@shared/template-view';
import { getState, applyOps, setState, commitOps, useStore } from '../../store';
import { Tooltip } from '../../components/Tooltip';
import { useMenu } from '../../components/ui';
import { StyleControls } from '../StyleControls';
import type { SharedReach } from '../../lib/component-reach';
import { shellReach, shellPageNames, shellCollections, collectionReachText, sharedPagesPhrase, ownerLabel } from '@shared/model';
import { planLayers, groupCount, followChange } from '../../lib/actions';
import { siteLanguage, collectionLanguage, pageLanguage, languageKey } from '@shared/languages';
import { LEVEL, Scope, Section, type Tokens } from './chrome';
import { changes, countStyles } from './styling';

/** "both" for two, "all 3" for more. */
const allOf = (n: number) => (n === 2 ? 'both' : `all ${n}`);

/**
 * Several layers selected together in Layers: the fields below belong to the one everything follows, while
 * Duplicate and Delete (and their shortcuts) act on all of them. Said first, so neither surprises.
 */
export function GroupScope({ plan, title }: { plan: ReturnType<typeof planLayers>; title: string }) {
  if (!plan?.several) return null;
  // Quiet like the page scope, with the selection blue on its icon alone: this is the live selection, not a reach.
  return (
    <div className="insp-scope local group">
      <Layers />
      <span className="grow">
        <strong>{groupCount(plan.group)} selected.</strong> Editing {title}. Duplicate and Delete affect {allOf(plan.group.ids.length)}.
      </span>
    </div>
  );
}

/**
 * A language's own version of the shared header or footer (shared/shell-languages.ts): on a page in another language
 * than the site's that shows the shared one, a version of its own to translate; on a language's own, going back to the
 * shared one. Nothing for a site in one language.
 */
function ShellLanguageAction({
  state,
  part,
  nodeId,
  pageId,
  collectionId
}: {
  state: ProjectState;
  part: ShellPart;
  nodeId: string;
  pageId: string | null;
  collectionId?: string | null;
}) {
  const tree = state.site.shell[part];
  const mark = shellMarkOf(tree, nodeId);
  if (mark === undefined) return null;
  const site = siteLanguage(state.site);
  const page = pageId && Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  // A collection's layout on screen shows the version its collection's language picks (#2126); a page, its own.
  const collection = collectionId && Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const shown = collection
    ? collectionLanguage(state, collection.settings)
    : page && showsPart(page, part)
      ? pageLanguage(state.site, page)
      : undefined;
  // The page on screen shows this version in a language that can have one of its own: not the site's, which shows the
  // shared one, nor the version's own (pages in "es-MX" showing the Spanish one can have one of their own).
  const own =
    shown !== undefined &&
    shellMarkFor(shellLanguages(tree), shown, site) === mark &&
    languageKey(shown) !== languageKey(site) &&
    (!mark || languageKey(mark) !== languageKey(shown))
      ? shown
      : undefined;
  const unlocalize = mark ? `Use the shared ${part} on ${englishLanguageName(mark)} pages` : null;
  const localize = own ? `Give ${englishLanguageName(own)} pages their own ${part}` : null;
  if (!unlocalize && !localize) return null;
  const makeOwn = async () => {
    const before = getState().selection;
    const results = await applyOps([{ type: 'shell.localize', part, language: shellLanguageMark(own!) }], localize!);
    const copies = Array.isArray(results) ? (results[0] as { copies?: unknown } | undefined)?.copies : undefined;
    const now = getState().selection;
    // The copy of what was selected is selected in its place, ready to translate: only while nothing else has been
    // chosen since. Its list items have IDs of their own, so a single item is given up for the element holding it.
    if (
      !copies ||
      typeof copies !== 'object' ||
      !now ||
      JSON.stringify(now) !== JSON.stringify(before) ||
      now.owner.kind !== 'shell' ||
      now.owner.id !== part
    )
      return;
    const map = copies as Record<string, string>;
    const top = now.instancePath[0] ?? now.nodeId;
    if (!Object.hasOwn(map, top)) return;
    const { itemPath: _items, ...ref } = now;
    void _items;
    setState({
      selection: now.instancePath.length ? { ...ref, instancePath: [map[top], ...now.instancePath.slice(1)] } : { ...ref, nodeId: map[top] }
    });
  };
  const useShared = async () => {
    const watch = followChange(getState().snapshot!.workspaceKey);
    const r = await commitOps([{ type: 'shell.unlocalize', part, language: mark! }], unlocalize!).finally(watch.stop);
    if (!r?.ok || !watch.still()) return;
    // The one those pages show now is selected, so the Inspector stays on this part. Read from the project as it is
    // when the answer lands (it may not show the removal yet): an Undo meanwhile can have taken what was there.
    const now = getState().snapshot!.state;
    const live = now.site.shell[part];
    const [root] = shownShellRoots(
      { ...live, rootIds: live.rootIds.filter((id) => shellLanguage(live.nodes[id]) !== mark) },
      mark!,
      siteLanguage(now.site)
    );
    if (root) setState({ selection: { owner: { kind: 'shell', id: part }, instancePath: [], nodeId: root } });
  };
  return (
    <div className="insp-scope-action">
      {localize && (
        <Tooltip
          state={`A copy only ${englishLanguageName(own!)} pages show, linking to published ${englishLanguageName(own!)} versions of pages where they exist, to translate`}
        >
          <button type="button" className="btn btn-sm insp-inline-btn" onClick={() => void makeOwn()}>
            {localize}
          </button>
        </Tooltip>
      )}
      {unlocalize && (
        <Tooltip state={`${englishLanguageName(mark)} pages show the ${part} every other language shows`}>
          <button type="button" className="btn btn-sm insp-inline-btn" onClick={() => void useShared()}>
            {unlocalize}
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/**
 * Who a change affects. `reach`: where else a placed project component's shared design shows (see sharedReach), said
 * first, so a placement on one page never reads as page-only (#2147).
 */
export function OwnerScope({
  owner,
  state,
  aside,
  reach
}: {
  owner: OwnerRef;
  state: ProjectState;
  aside?: ReactNode;
  reach?: SharedReach | null;
}) {
  const pageId = useStore((s) => s.pageId);
  const selection = useStore((s) => s.selection);
  const layoutOf = useStore((s) => s.templateMode?.collectionId ?? null);
  const layoutIndex = useStore((s) => !!s.templateMode?.archive);
  const templateMode = useStore((s) => (s.templateMode?.collectionId === owner.id ? s.templateMode : null));
  const sample = templateMode?.entryId ?? null;
  if (owner.kind === 'shell') {
    // The selected node of this part, as its own tree holds it: a language's own version reaches that language's pages.
    const nodeId =
      selection?.owner.kind === 'shell' && selection.owner.id === owner.id ? (selection.instancePath[0] ?? selection.nodeId) : undefined;
    const { pages: n, here } = shellReach(
      state,
      owner.id,
      pageId,
      nodeId,
      layoutOf ? { collectionId: layoutOf, archive: layoutIndex } : null
    );
    // Which pages inherit it, by name: one edit here (a notice, a menu link) reaches every one of them.
    const names = shellPageNames(state, owner.id, 5, nodeId);
    // A collection's index and entry pages show the part too: said by collection, after the site's pages.
    const collections = shellCollections(state, owner.id, nodeId).map(collectionReachText);
    const pageCount = n + collections.length;
    const mark = isShellPart(owner.id) && nodeId !== undefined ? shellMarkOf(state.site.shell[owner.id], nodeId) : undefined;
    return (
      <Scope tone="shared" icon={<Users />} aside={aside}>
        <strong>
          Shared {owner.id}
          {mark ? ` for ${englishLanguageName(mark)} pages` : ''}.
        </strong>{' '}
        {here ? '' : 'Not shown on this page. '}
        {pageCount === 0 ? (
          'No page shows it.'
        ) : (
          <>
            Changes show on{' '}
            {n > 0 && (
              <>
                {sharedPagesPhrase(n)}:{' '}
                <Tooltip label={names.all} silent={names.all === names.text}>
                  <span className="insp-scope-pages">
                    {/* Each name is isolated, so an RTL page title keeps the commas and "and" between names in place. */}
                    {names.listed.map((name, i) => (
                      <Fragment key={i}>
                        {i === 0 ? '' : i === names.listed.length - 1 ? ' and ' : ', '}
                        <bdi>{name}</bdi>
                      </Fragment>
                    ))}
                  </span>
                </Tooltip>
                {collections.length > 0 ? ', and ' : ''}
              </>
            )}
            {collections.map((text, i) => (
              <Fragment key={i}>
                {i === 0 ? '' : i === collections.length - 1 ? ' and ' : ', '}
                <bdi>{text}</bdi>
              </Fragment>
            ))}
            .
          </>
        )}
        {isShellPart(owner.id) && nodeId !== undefined && (
          <ShellLanguageAction state={state} part={owner.id} nodeId={nodeId} pageId={pageId} collectionId={layoutOf} />
        )}
      </Scope>
    );
  }
  if (owner.kind === 'component')
    return (
      <Scope tone="definition" icon={<Pencil />}>
        <strong>Component design.</strong> Changes apply everywhere {state.components[owner.id]?.name ?? 'it'} is used.
      </Scope>
    );
  if (owner.kind === 'template') {
    const c = Object.hasOwn(state.collections, owner.id) ? state.collections[owner.id] : undefined;
    const n = c ? Object.keys(c.entries).length : 0;
    const noun = entryNounLower(c);
    // The part selected in this layout (the section a part inside a component sits in), if any.
    const at =
      selection?.owner.kind === 'template' && selection.owner.id === owner.id ? (selection.instancePath[0] ?? selection.nodeId) : null;
    // A part shown only on some entries reaches only those (#5922): said as a count, with why the entry on the page
    // does not show it when it does not. Its own rule and those of the parts it is inside count. A part of the layout
    // itself says so in its own Which posts show it section, beside the rule (#6854); a part inside a section placed in
    // the layout, which has no such section, says it here.
    const inside = !!selection && selection.instancePath.length > 0;
    const varies = !!at && !!c && inside && partVaries(state, owner.id, at);
    const reach = varies && at ? partCount(state, owner.id, at) : null;
    const entry = varies && c && sample && Object.hasOwn(c.entries, sample) ? c.entries[sample] : undefined;
    const why = entry && at ? hiddenWords(state, owner.id, at, entry) : '';
    const all = n === 1 ? `its 1 ${noun}` : `all ${entriesCount(c, n)}`;
    // Who an edit reaches is said apart from where the part shows now (#5922): a style given to a part shown on only
    // some entries is the layout's, and reaches an entry that comes to show it too.
    const now =
      reach && reach.shown < n && n > 1
        ? reach.shown === 0
          ? ' Shown on none of them now.'
          : ` Shown on ${reach.shown} of them now.`
        : '';
    const text =
      n === 0
        ? `No ${noun} uses it yet.`
        : !at
          ? n === 1
            ? `1 ${noun} uses it.`
            : `All ${entriesCount(c, n)} use it.`
          : `Changes apply to ${all}.${now}`;
    const hiddenHere = !!why;
    // A post that does show it, to look at it on: the first the layout can be shown with.
    const showing =
      hiddenHere && at
        ? sampleEntries(state, owner.id).find((e) => e.id !== sample && partVisibility(state, owner.id, at, e)?.shown)
        : undefined;
    return (
      <Scope
        tone="shared"
        icon={<Users />}
        aside={
          showing ? (
            <button
              type="button"
              className="btn btn-sm insp-scope-action"
              data-testid="scope-show-with"
              onClick={() => templateMode && setState({ templateMode: { ...templateMode, entryId: showing.id } })}
            >
              Show a {noun} with it
            </button>
          ) : (
            aside
          )
        }
      >
        <span id="insp-template-reach">
          <strong>{c?.settings.name ?? 'Collection'} layout.</strong> {text}
          {hiddenHere && (
            <span className="insp-scope-line" data-testid="scope-hidden-here">
              Hidden here: {why.replace(/^its /, `this ${noun}’s `).replace(/^it /, `this ${noun} `)}.
            </span>
          )}
        </span>
      </Scope>
    );
  }
  if (owner.kind === 'archive')
    return (
      <Scope tone="shared" icon={<Users />} aside={aside}>
        <strong>{state.collections[owner.id]?.settings.name ?? 'Collection'} index layout.</strong> Changes show on its index and its
        category and tag pages.
      </Scope>
    );
  if (reach)
    return (
      <Scope tone="shared" icon={<Users />} aside={aside}>
        <strong>{reach.title}</strong> {reach.text} Settings here are only on the {ownerLabel(state, owner)} page.
      </Scope>
    );
  return (
    <Scope tone="local" icon={<FileText />} aside={aside}>
      Only on the {ownerLabel(state, owner)} page
    </Scope>
  );
}

/**
 * A compact "Parts" menu: the way from a section down to one of its parts, beside the Style jump, and from one part
 * across to another (the current one checked).
 */
export function PartsButton({ title, parts }: { title: string; parts: Array<{ label: string; select: () => void; current?: boolean }> }) {
  const menu = useMenu();
  return (
    <>
      <Tooltip state={`Select a part of ${title}`}>
        <button
          className="insp-mini"
          {...menu.triggerProps()}
          onClick={(e) =>
            menu.openAt(
              e.currentTarget,
              parts.map((p) => ({ label: p.label, onSelect: p.select, ...(p.current !== undefined ? { checked: p.current } : {}) })),
              `Parts of ${title}`
            )
          }
        >
          Parts <ChevronDown aria-hidden="true" />
        </button>
      </Tooltip>
      {menu.node}
    </>
  );
}

/**
 * A Section's columns, arranged where the Section is selected rather than through Parts: its Container's Arrange,
 * Columns, Column sizes and gaps (see columnLayoutPart). Any other change made to the Container shows here too, so
 * nothing that outranks a column change (a Custom CSS rule, say) is out of sight while the columns are set. Nothing for
 * a component that is no Section.
 */
/** A History label worked out from the project as it is now, or `fallback` while none is open. */
const named = (label: (st: ProjectState) => string, fallback: string) => {
  const st = getState().snapshot?.state;
  return st ? label(st) : fallback;
};

export function ColumnLayout({
  owner,
  def,
  node,
  variants,
  tokens,
  onSet
}: {
  owner: OwnerRef;
  def: ComponentDefinition;
  node: InstanceNode;
  variants: Parameters<typeof designStyles>[2];
  tokens: Tokens;
  onSet: (partId: string) => (property: string, value: StyleValue | null, expectedRevision?: number) => unknown;
}) {
  const columns = columnLayoutPart(def);
  const part = columns ? def.parts[columns.partId] : undefined;
  if (!columns || !part) return null;
  const set = countStyles(node.overrides?.[columns.partId]);
  return (
    <Section title="Column layout" id="columns" level={LEVEL} scope={[part.label, set ? changes(set) : ''].filter(Boolean).join(', ')}>
      <StyleControls
        styles={node.overrides?.[columns.partId]}
        inherited={designStyles(def, part.nodeId, variants)}
        wideColumns
        allowed={columns.controls}
        stacksInCode={partStacksInCode(def, columns.partId)}
        tokens={tokens}
        onSet={onSet(columns.partId)}
        onReset={(sc) =>
          void applyOps(
            [{ type: 'node.resetStyles', owner, nodeId: node.id, partId: columns.partId, scope: sc }],
            named((st) => forLabel(st, `Reset ${part.label.toLowerCase()}`, refTo(owner, node.id)), `Reset ${part.label.toLowerCase()}`)
          )
        }
        // Column layout styles a part inside the selection, which the canvas does not show in a state.
        states={false}
        target={`the ${part.label.toLowerCase()}`}
      />
    </Section>
  );
}
