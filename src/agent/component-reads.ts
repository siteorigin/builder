/**
 * Finding and reading components: search_components and read_component.
 */
import type { z } from 'zod';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { SavedComponent } from '@shared/api';
import { catalogueComponent, findTheme, listThemes, searchCatalogue, type CatalogueEntry, type ThemePack } from '@catalogue/index';
import type { ToolDefinition } from './types';
import { placementChoices, releasedSource, themeDesignReference } from './theme-design-reference';
import { componentDetail, componentStructure } from './context';
import { allTrees } from '@engine/tree';
import { examplesFor, exampleSection } from './examples';
import { MAX_RESULT_CHARS, toolError, type ResultOutcome, type ToolOutcome } from './result';
import { themeUpdateNote } from './theme-update';
import type { TOOL_ARGS } from './tool-args';
import type { ToolHost } from './tool-host';

/** The most characters of contracts one batched read_component returns, beyond the first. */
const BATCH_ROOM = 12_000;

/** How well a component matches a search: 3 for each word in its name, 1 for each found only in the rest. */
function searchScore(query: string, name: string, rest: string): number {
  const n = name.toLowerCase();
  const hay = `${n} ${rest}`.toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .reduce((s, w) => s + (n.includes(w) ? 3 : hay.includes(w) ? 1 : 0), 0);
}

/**
 * The project's own components matching a search, best first, scored as the catalogue search scores its own: a word
 * in the name counts most, one in the description or tags less. The shared header and footer are never offered.
 */
export function searchProjectComponents(state: ProjectState, query: string, limit: number) {
  const mine = Object.values(state.components).filter((d) => d.owner === 'project' && d.category !== 'shell');
  if (!query.trim()) return mine.slice(0, limit);
  return mine
    .map((d) => ({ d, score: searchScore(query, d.name, `${d.description ?? ''} ${(d.tags ?? []).join(' ')}`) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.d);
}

/**
 * The author's saved components (#1970) matching a search, best first, scored as the project's own are, with "saved",
 * "library" and the project each was saved from counted as words about it.
 */
export function searchSavedComponents(saved: SavedComponent[], query: string, limit: number): Array<{ c: SavedComponent; score: number }> {
  const scored = saved.map((c) => ({
    c,
    score: searchScore(query, c.name, `${c.description ?? ''} ${c.role} saved library personal ${c.from ?? ''}`)
  }));
  if (!query.trim()) return scored.slice(0, limit);
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * The first read of a theme code section with structure: true (#3447): its contract, beside the first page of its
 * release's markup, CSS and token values (and a placement's choices, when one is named), or the reference alone when
 * the two would not fit one result. read_component returns it, and a Make it my own run (#3478) starts with it.
 */
export function themeReferenceRead(
  state: ProjectState,
  def: ComponentDefinition,
  released: NonNullable<ReturnType<typeof releasedSource>>,
  opts: { placement?: { node: InstanceNode; owner: OwnerRef }; scale?: number } = {}
): Record<string, unknown> {
  const update = themeUpdateNote(state, Object.hasOwn(state.components, def.id) && state.components[def.id] === def ? def : undefined);
  const contract = { ...componentDetail(def), ...(update ? { themeUpdate: update } : {}) };
  const structure = themeDesignReference(state, def, released, { placement: opts.placement, scale: opts.scale });
  const both = { ...contract, structure };
  if (JSON.stringify(both).length <= MAX_RESULT_CHARS - 1000) return both;
  return { definitionId: def.id, note: 'Its contract is long: read_component without structure shows it.', structure };
}

/** The catalogue also supplies a definitionId for a component which is not installed yet.
 * Reading that design does not create a file, or make it a project definition for a nested instance. */
function referenceContext(def: ComponentDefinition, installed: boolean, owner: OwnerRef | undefined, host: ToolHost, pack?: ThemePack) {
  if (!installed)
    return {
      catalogueOnly:
        'Use componentId "' +
        def.componentId +
        '"' +
        (pack ? ' with packId "' + pack.id + '" in node.insert' : ' for a new instance') +
        '. Its definitionId is not installed. It has no project file.'
    };
  if (!host.consultFrontier) return {};
  const referenceFiles = ['siteorigin/tokens.json'];
  if (owner?.kind === 'page') referenceFiles.push('siteorigin/pages/' + owner.id + '.json');
  if (owner?.kind === 'shell') referenceFiles.push('siteorigin/site.json');
  if (owner?.kind === 'archive' || owner?.kind === 'template')
    referenceFiles.push('siteorigin/collections/' + owner.id + '/collection.json');
  if (owner?.kind === 'component') referenceFiles.push('siteorigin/components/' + owner.id + '/component.json');
  referenceFiles.push('siteorigin/components/' + def.id + '/component.json');
  // Give the reminder when a real placement and its files are in hand, before the first build.
  // The caller still decides whether the request needs design help.
  if (owner && host.firstConsultAvailable?.())
    return {
      referenceFiles,
      designAdvice:
        'For a new reusable component whose look is open, call consult_frontier with the relevant referenceFiles before you build. A visual cue can still leave the design open. Skip for edits and specified designs.'
    };
  return { referenceFiles };
}

/**
 * read_component's answer: a component's contract, and with structure how its design is built. `pack` is another
 * installed theme the read names (#3800), whose component is read from that theme, or from the project's copy once it
 * has one; without it a componentId means the site theme's.
 */
function readComponent(
  state: ProjectState,
  host: ToolHost,
  a: z.infer<(typeof TOOL_ARGS)['read_component']>,
  pack: ThemePack | undefined
): ToolOutcome {
  // A theme component already in the project is described as installed: a newer theme's properties (a heading
  // level, say) are not there until it is updated, and placing it uses the installed one. What the newer version
  // adds is said beside it (themeUpdate), with whether this project can take it.
  // Another theme's is its own design, never the site theme's of the same ID.
  const themed = a.componentId
    ? pack
      ? pack.components.find((c) => c.componentId === a.componentId && c.category !== 'shell')
      : catalogueComponent(state, a.componentId)
    : undefined;
  if (pack && !themed)
    return toolError(
      'INVALID_ARGUMENT',
      `${pack.name} has no component "${a.componentId!.slice(0, 80)}". search_components finds its components.`
    );
  const installed = themed && Object.hasOwn(state.components, themed.id) ? state.components[themed.id] : undefined;
  // An own key only: "constructor" is no component either.
  const def = a.definitionId
    ? Object.hasOwn(state.components, a.definitionId)
      ? state.components[a.definitionId]
      : undefined
    : (installed ?? themed);
  if (!def) {
    if (a.componentId && !a.definitionId && Object.hasOwn(state.components, a.componentId))
      return toolError(
        'INVALID_ARGUMENT',
        'Read this project design with definitionId "' + a.componentId.slice(0, 120) + '". Leave componentId out.'
      );
    return toolError('INVALID_ARGUMENT', 'Component not found. Use search_components.');
  }
  if ((a.section !== undefined || a.offset !== undefined || a.placement !== undefined) && !a.structure)
    return toolError(
      'INVALID_ARGUMENT',
      'section, offset and placement go with structure: true. Send placement without section or offset.'
    );
  // A placement named with the design, by its node ID: one of this component, wherever the run may read.
  let placed: { node: InstanceNode; owner: OwnerRef } | undefined;
  if (a.placement !== undefined) {
    if (a.offset !== undefined || a.section !== undefined)
      return toolError('INVALID_ARGUMENT', 'placement comes with the first part of a design: leave section and offset out.');
    // A run limited to a collection's layout reads that layout alone, never the page behind it.
    const layout = host.layoutLimit?.() ?? null;
    const trees = allTrees(state).filter((t) => !layout || (t.owner.kind === layout.owner.kind && t.owner.id === layout.owner.id));
    const found = trees.flatMap(({ tree, owner }) =>
      Object.hasOwn(tree.nodes, a.placement!) && tree.nodes[a.placement!]?.kind === 'instance'
        ? [{ node: tree.nodes[a.placement!] as InstanceNode, owner }]
        : []
    );
    const named = a.placement.slice(0, 80);
    if (!found.length)
      return toolError(
        'INVALID_ARGUMENT',
        `No placement "${named}"${layout ? ` in ${layout.label}` : ''}: name a placed component's node ID.`
      );
    const own = found.filter((f) => f.node.definitionId === def.id);
    if (!own.length) {
      const actual = found[0].node.definitionId;
      const display = state.components[actual]?.name ?? actual;
      if (found.length === 1 && display === def.name)
        return toolError(
          'INVALID_ARGUMENT',
          '"' +
            named +
            '" places ' +
            display +
            ' with definitionId "' +
            actual +
            '". Read that definitionId with this placement, or omit placement for the other design.'
        );
      return toolError('INVALID_ARGUMENT', '"' + named + '" places ' + display + ', not ' + def.name + '.');
    }
    // Node IDs are unique within a tree, not across them: one that two trees use names neither for certain.
    if (own.length > 1)
      return toolError(
        'INVALID_ARGUMENT',
        `"${named}" places ${def.name} in ${own.length} places (${own.map((f) => `${f.owner.kind} ${f.owner.id}`).join(', ')}): inspect_element reads the one you mean with its owner.`
      );
    placed = own[0];
  }
  // A theme's code section is read as a design reference (#3447): its release's markup, CSS and token values, each a
  // page at a time, without Developer mode. A project's own code is not: its source is read_source's, in Developer
  // mode alone, and so is any change a project made to a theme's copy (releasedSource shows the release alone).
  const released = a.structure ? releasedSource(state, def) : null;
  const scale = host.designScale?.();
  if (a.section !== undefined && !released)
    return toolError('INVALID_ARGUMENT', "section reads a theme code section's markup, CSS or tokens: this component has none.");
  if (released && a.offset && !a.section)
    return toolError('INVALID_ARGUMENT', 'offset goes with section: "markup", "css" or "tokens", whichever you read on in.');
  if (released && a.section)
    return {
      ok: true,
      content: {
        definitionId: def.id,
        structure: themeDesignReference(state, def, released, { section: a.section, offset: a.offset, scale })
      }
    };
  // A design read part by part: the contract came with the first part.
  if (a.structure && a.offset) return { ok: true, content: { definitionId: def.id, structure: componentStructure(state, def, a.offset) } };
  const reference = a.structure ? referenceContext(def, Object.hasOwn(state.components, def.id), placed?.owner, host, pack) : {};
  if (released) return { ok: true, content: { ...reference, ...themeReferenceRead(state, def, released, { placement: placed, scale }) } };
  const update = themeUpdateNote(state, Object.hasOwn(state.components, def.id) && state.components[def.id] === def ? def : undefined);
  const updateNote = update ? { themeUpdate: update } : {};
  if (a.structure && def.kind === 'code') {
    const note =
      def.owner === 'project'
        ? "This component is the project's own code: its source is read with read_source, in Developer mode alone."
        : 'No release of its theme is here to show how it is built.';
    const own = { definitionId: def.id, kind: 'code', note: `${note} Its contract above is what placements use.` };
    return {
      ok: true,
      content: {
        ...reference,
        ...componentDetail(def),
        ...updateNote,
        structure: { ...own, ...(placed ? { placement: placementChoices(state, def, placed.node, placed.owner) } : {}) }
      }
    };
  }
  if (a.structure) {
    // The first part shares one result with the contract. When the two would not fit one result whole (and so
    // lose the next part's offset), the design is read alone and the contract is left to a read without structure.
    // A named placement's choices come with the first part, in room of their own.
    const placement = placed ? { placement: placementChoices(state, def, placed.node, placed.owner) } : {};
    const contract = { ...reference, ...componentDetail(def), ...updateNote };
    const room = MAX_RESULT_CHARS - 1000 - JSON.stringify(placement).length;
    const both = { ...contract, structure: { ...componentStructure(state, def, 0, room - JSON.stringify(contract).length), ...placement } };
    if (JSON.stringify(both).length <= MAX_RESULT_CHARS - 200) return { ok: true, content: both };
    return {
      ok: true,
      content: {
        ...reference,
        definitionId: def.id,
        note: 'Its contract is long: read_component without structure shows it.',
        structure: { ...componentStructure(state, def, 0, room), ...placement }
      }
    };
  }
  // Worked examples are the site theme's, each placed by a bare componentId: never another theme's design of that ID.
  const examples = pack || fromOtherTheme(state, def) ? [] : examplesFor(state, def.componentId).map(exampleSection);
  return { ok: true, content: { ...componentDetail(def), ...updateNote, ...(examples.length ? { workedExamples: examples } : {}) } };
}

/**
 * One read_component call for one component, with the theme it names (#3800) said beside it.
 */
export function readComponentTool(state: ProjectState, host: ToolHost, a: z.infer<(typeof TOOL_ARGS)['read_component']>): ToolOutcome {
  // Another installed theme's component, named by its theme (#3800): read before the project has it, and placed with
  // node.insert's packId. The site theme named outright reads as its bare ID does.
  if (a.packId !== undefined && (a.componentId === undefined || a.definitionId !== undefined))
    return toolError('INVALID_ARGUMENT', 'packId names the theme of a componentId: give it with componentId, and no definitionId.');
  const foreign = a.packId !== undefined && a.packId !== state.site.themeId;
  const pack = foreign ? findTheme(a.packId!) : undefined;
  if (foreign && !pack)
    return toolError(
      'INVALID_ARGUMENT',
      `The theme "${a.packId!.slice(0, 40)}" is not installed. search_components finds the installed themes' components.`
    );
  // A run that finds no other theme's components (a live session guest's, or one that cannot place them) reads only
  // those the project already has.
  if (
    pack &&
    host.findsOtherThemes?.() === false &&
    !pack.components.some((c) => c.componentId === a.componentId && Object.hasOwn(state.components, c.id))
  )
    return toolError(
      'SCOPE_MISMATCH',
      `${pack.name}'s components are not offered to this request: only the site theme's, and those the project has.`
    );
  const read = readComponent(state, host, a, pack);
  // An installed copy of another theme's component, read by its definitionId, is named by its theme too.
  const named =
    a.definitionId && Object.hasOwn(state.components, a.definitionId) ? foreignTheme(state, state.components[a.definitionId]) : undefined;
  const from = pack ?? named;
  if (!from || !read.ok) return read;
  // From the component read: a componentId sent beside a definitionId names nothing of it.
  const componentId = pack ? a.componentId : state.components[a.definitionId!].componentId;
  // Said with every read of it, so the placement names the same theme.
  return { ...read, content: { packId: from.id, theme: from.name, placeWith: { componentId, packId: from.id }, ...read.content } };
}

/**
 * read_component with componentIds: each component's contract in one result, in the order named. An ID that cannot be
 * read says why beside the others, never failing them. A result that would not fit whole holds the contracts that do,
 * and names the rest to read again.
 */
export function readComponents(state: ProjectState, host: ToolHost, a: z.infer<(typeof TOOL_ARGS)['read_component']>): ToolOutcome {
  const ids = a.componentIds ?? [];
  if (a.componentId !== undefined || a.definitionId !== undefined)
    return toolError(
      'INVALID_ARGUMENT',
      'componentIds goes alone: name one component with componentId or definitionId, or several with componentIds.'
    );
  if (a.structure !== undefined || a.section !== undefined || a.offset !== undefined || a.placement !== undefined)
    return toolError('INVALID_ARGUMENT', "componentIds reads contracts alone: read a design's structure one component at a time.");
  // What is left out is named by a count: the IDs are the ones the call sent, and the components returned say which were read.
  const components: Record<string, unknown>[] = [];
  let left = 0;
  let used = 0;
  for (const raw of [...new Set(ids)]) {
    const one = readComponentTool(state, host, { componentId: raw, ...(a.packId !== undefined ? { packId: a.packId } : {}) });
    const id = raw.slice(0, 120);
    const entry: Record<string, unknown> = one.ok
      ? { componentId: id, ...(one.content as Record<string, unknown>) }
      : {
          componentId: id,
          error: ((one.content as { error?: { message?: string } }).error?.message ?? 'Component not found.').slice(0, 400)
        };
    const size = JSON.stringify(entry).length;
    // A batch stays well under a result, so a small context window still has room for the model's next step; one large
    // contract may fill the result alone, when the note of what is left out still fits beside it.
    if (used + size > BATCH_ROOM && (components.length || size > MAX_RESULT_CHARS - 600)) {
      left++;
      continue;
    }
    used += size;
    components.push(entry);
  }
  const rest = left
    ? { notRead: { count: left, reason: 'The result is full: read the components missing here again, a few at a time.' } }
    : {};
  return { ok: true, content: { components, ...rest } };
}

/**
 * Whether a run finds other installed themes' components (#3800): a question, or a run whose tools can place one
 * (node.insert, which takes packId, among its operations); never a live session guest's, who may not place one. A
 * small model's page run builds with its page tool, which places the site theme's alone.
 */
export function findsOtherThemes(tools: readonly ToolDefinition[], run: { ask: boolean; delegated: boolean }): boolean {
  if (run.delegated) return false;
  if (run.ask) return true;
  return tools.some(
    (t) => (t.name === 'apply_operations' || t.name === 'edit_collection_layout') && JSON.stringify(t.parameters).includes('"node.insert"')
  );
}

/** The query less the words of a name, as they were when it has none of them. */
function withoutWords(query: string, name: string): string {
  const named = new Set(name.toLowerCase().split(/\s+/).filter(Boolean));
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const rest = words.filter((w) => !named.has(w));
  return rest.length === words.length ? query : rest.join(' ');
}

/** Whether a theme component in the project came from a theme other than the site's, installed here or not. */
function fromOtherTheme(state: ProjectState, def: ComponentDefinition): boolean {
  return def.owner === 'theme' && !!def.provenance?.pack && def.provenance.pack !== state.site.themeId;
}

/** The installed theme other than the site's that a theme component in the project came from, if it did. */
function foreignTheme(state: ProjectState, def: ComponentDefinition): ThemePack | undefined {
  return fromOtherTheme(state, def) && def.componentId ? findTheme(def.provenance!.pack!) : undefined;
}

/** The installed themes other than the site's that the assistant finds components in, as Insert offers them: never a development fixture. */
function otherThemes(state: ProjectState): ThemePack[] {
  return listThemes().filter((t) => t.id !== state.site.themeId && !t.devOnly);
}

/** Prefer a live example to the stock design. A definition on a shelf (including its children)
 * is not a placement. Only offer a node ID that read_component can resolve unambiguously. */
function referencePlacements(state: ProjectState, host: ToolHost) {
  const layout = host.layoutLimit?.();
  const page = host.pageLimit?.()?.pageId ?? (host.onlyShownPage?.() ? host.shownPageId?.() : undefined);
  const best = new Map<string, { placement: string; usedOn: OwnerRef; label: string; styled: boolean; variants: boolean }>();
  const named: { definitionId: string; placement: string; name: string }[] = [];
  if (host.entryLimit?.()) return { best };
  const trees = allTrees(state).filter(({ owner }) => !layout || (owner.kind === layout.owner.kind && owner.id === layout.owner.id));
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { tree } of trees) {
    for (const n of Object.values(tree.nodes)) {
      if (n.kind !== 'instance') continue;
      const key = JSON.stringify([n.definitionId, n.id]);
      if (seen.has(key)) ambiguous.add(key);
      seen.add(key);
    }
  }
  for (const { tree, owner, label } of trees) {
    if (owner.kind === 'component' || (page && (owner.kind !== 'page' || owner.id !== page))) continue;
    for (const n of Object.values(tree.nodes)) {
      if (n.kind !== 'instance' || ambiguous.has(JSON.stringify([n.definitionId, n.id]))) continue;
      const styled = !!(Object.keys(n.overrides ?? {}).length || Object.keys(n.itemOverrides ?? {}).length);
      const variants = !!Object.keys(n.variants ?? {}).length;
      // A search for a different kind of component may miss the section the
      // author named as a design reference. Keep it separate from keyword
      // matches. A project component can wrap the original section.
      if (host.designReference) {
        const def = state.components[n.definitionId];
        const tree = def?.owner === 'project' ? def.tree : undefined;
        const inner = tree?.rootIds.length === 1 ? tree.nodes[tree.rootIds[0]] : undefined;
        const heading = n.props.heading ?? (inner?.kind === 'instance' ? inner.props.heading : undefined);
        if (def && host.designReference(heading, def.owner === 'project' ? def.name : undefined))
          named.push({ definitionId: n.definitionId, placement: n.id, name: def.name });
      }
      const prior = best.get(n.definitionId);
      if (!prior || (styled && !prior.styled) || (styled === prior.styled && variants && !prior.variants))
        best.set(n.definitionId, { placement: n.id, usedOn: owner, label: label.slice(0, 80), styled, variants });
    }
  }
  // A placement instruction can name both neighbours. Prefer the one
  // customized in this project, but leave a tie to the author.
  const customized = named.filter((hit) => state.components[hit.definitionId]?.owner === 'project');
  const choices = customized.length ? customized : named;
  return { best, named: choices.length === 1 ? choices[0] : undefined };
}

/** search_components: the site theme’s components, other installed themes’, the project’s own and the author’s saved ones, as one list. */
export async function searchComponents(
  a: z.infer<(typeof TOOL_ARGS)['search_components']>,
  state: ProjectState,
  host: ToolHost
): Promise<ToolOutcome | ResultOutcome> {
  const limit = a.limit ?? 8;
  const { best: references, named } = referencePlacements(state, host);
  const ranked = <T extends object>(id: string | undefined, score: number, hit: T) => {
    if (!id) return { score, hit };
    const ref = references.get(id);
    if (!ref) return { score, hit };
    // A placed custom design can beat one extra tag, never another whole name match.
    const project = state.components[id]?.owner === 'project';
    const bonus = project ? 1.75 : ref.styled ? 1.5 : ref.variants ? 1.25 : 0.5;
    return {
      score: score + (a.query.trim() ? bonus : 0),
      hit: {
        ...hit,
        placement: ref.placement,
        usedOn: ref.usedOn,
        usedOnName: ref.label,
        ...(ref.styled ? { styled: true } : {}),
        ...(ref.variants ? { variantSelected: true } : {})
      }
    };
  };
  const hit = (e: CatalogueEntry) => ({
    score: searchScore(a.query, e.name, `${e.description} ${e.tags.join(' ')} ${e.category} ${e.componentId}`),
    hit: { componentId: e.componentId, name: e.name, description: e.description, variants: e.axes, ...(e.block ? { block: true } : {}) }
  });
  // Limit only after comparing placements. Otherwise an earlier unused hit can hide the best reference.
  const all = Number.MAX_SAFE_INTEGER;
  const themed = searchCatalogue(state, a.query, all).map((e) => {
    const r = hit(e);
    return ranked(catalogueComponent(state, e.componentId)?.id, r.score, r.hit);
  });
  // Every other installed theme's components too (#3800), as Insert offers them: each names its theme, since two
  // themes can each ship their own design under one component ID, and a bare ID always means the site theme's.
  // Its theme's name counts as words about it too, so "Kowhai pricing" finds that theme's pricing, and "Kowhai" its
  // components: the theme's catalogue is searched for the other words, or listed when there are none.
  const others = ((host.findsOtherThemes?.() ?? true) ? otherThemes(state) : []).flatMap((t) =>
    searchCatalogue(t.id, withoutWords(a.query, t.name), all).map((e) => {
      const r = hit(e);
      return ranked(
        t.components.find((c) => c.componentId === e.componentId)?.id,
        searchScore(a.query, e.name, `${e.description} ${e.tags.join(' ')} ${e.category} ${e.componentId} ${t.name}`),
        { ...r.hit, packId: t.id, theme: t.name }
      );
    })
  );
  const project = searchProjectComponents(state, a.query, all).map((d) =>
    ranked(d.id, searchScore(a.query, d.name, `${d.description ?? ''} ${(d.tags ?? []).join(' ')}`), {
      definitionId: d.id,
      name: d.name,
      description: d.description,
      kind: d.kind,
      projectComponent: true
    })
  );
  // The author's personal library, kept on this computer for every project (#1970): not in this project until inserted.
  // A library that cannot be read lists nothing of it, and the search still answers.
  let unread = false;
  const library = host.savedComponents
    ? await host.savedComponents().catch(() => {
        unread = true;
        return [];
      })
    : [];
  const saved = searchSavedComponents(library, a.query, limit).map(({ c, score }) => ({
    score,
    hit: {
      savedId: c.id,
      digest: c.digest,
      name: c.name,
      ...(c.description ? { description: c.description } : {}),
      role: c.role,
      ...(c.code ? { code: true } : {}),
      ...(c.from ? { savedFrom: c.from } : {}),
      savedComponent: true
    }
  }));
  // For equal relevance and usage keep the catalogue's original order.
  const results = [...themed, ...project, ...others, ...saved]
    .map((r, i) => ({ ...r, i }))
    .sort((x, y) => y.score - x.score || x.i - y.i)
    .slice(0, limit)
    .map((r) => r.hit);
  return {
    ok: true,
    content: {
      results,
      ...(named ? { namedReference: named } : {}),
      ...(unread
        ? {
            libraryNote:
              "The author's personal library could not be read, so none of their saved components are listed: say so rather than that they have none."
          }
        : {})
    }
  };
}
