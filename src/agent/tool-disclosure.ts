/**
 * First-turn choices for a model that can use the full editor. Keep its everyday edits close and let it
 * ask for the other domains in any language. This only subtracts from a run's existing offer. The engine,
 * scope checks, author confirmations and Content mode still decide what may actually be done.
 */
import { operationPolicy } from '@shared/operation-policy';
import type { OperationType } from '@shared/ops';
import { fitsEditTarget } from './scope';
import { DESIGN_TOOLS, type ToolGroup } from './tool-groups';
import type { RunTools } from './tools';
import type { ToolDefinition } from './types';

type Variant = { properties?: { type?: { const?: string } } };
type OperationItems = Variant & { oneOf?: Variant[]; anyOf?: Variant[] };

/** Read the offer itself, before any provider moves repeated schemas into definitions. */
function operationItems(tool: ToolDefinition | undefined): OperationItems | undefined {
  const props = tool?.parameters.properties as { operations?: { items?: OperationItems } } | undefined;
  return props?.operations?.items;
}

export function offeredOperationTypes(tool: ToolDefinition | undefined): string[] {
  const items = operationItems(tool);
  const variants = items?.oneOf ?? items?.anyOf ?? (items ? [items] : []);
  return variants.map((v) => v.properties?.type?.const).filter((t): t is string => typeof t === 'string');
}

/** Null means the basic content edits. The selection tools already make those edits without any IDs. */
function operationGroup(type: string, selection = false): ToolGroup | null {
  switch (type) {
    case 'instance.setProp':
    case 'instance.resetProp':
    case 'instance.listInsert':
    case 'instance.listMove':
    case 'instance.listRemove':
    case 'instance.editTable':
    case 'instance.setVariant':
      return selection ? 'selection_fields' : null;
    case 'node.setContent':
      return selection ? 'structure' : null;
    case 'node.setStyle':
    case 'node.setStylePresets':
    case 'node.resetStyles':
    case 'node.setHoverPreset':
    case 'node.setScrollMotion':
      return 'advanced_styles';
    case 'node.setStateAction':
    case 'node.setBinding':
    case 'instance.swapComponent':
      return 'components';
    case 'shell.localize':
    case 'shell.unlocalize':
    case 'theme.apply':
    case 'theme.applyVariation':
      return 'site_settings';
  }
  switch (operationPolicy(type)?.domain) {
    case 'asset':
      return 'assets';
    case 'site':
      return 'site_settings';
    case 'navigation':
      return type.startsWith('redirect.') ? 'seo' : 'page_manage';
    case 'page':
      return 'page_manage';
    case 'component':
      return 'components';
    case 'design':
      return 'advanced_styles';
    case 'commerce':
      return 'shop';
    default:
      return 'structure';
  }
}

type Options = {
  open: (group: ToolGroup) => boolean;
  selected: 'selection' | 'part' | null;
  part?: ReadonlySet<OperationType>;
  definition: boolean;
  needsElement: boolean;
  attachedImages: boolean;
  compactQuestion: boolean;
  compactPage: boolean;
  compactComponent: boolean;
  pageListComplete: boolean;
};

/** Extra reads in Ask are still reads. The post, layout and source workspaces keep their dedicated tools. */
function readGroup(name: string, run: RunTools, opts: Options): ToolGroup | null {
  switch (name) {
    case 'request_clarification':
      return opts.compactQuestion && !opts.attachedImages ? 'ask_author' : null;
    case 'audit_performance':
      return 'performance';
    case 'update_page_seo':
    case 'audit_seo':
      return 'seo';
    case 'read_source':
    case 'apply_source_patch':
      return 'component_source';
    case 'inspect_component':
      return opts.compactComponent ? null : 'checks';
    case 'validate_project':
    case 'inspect_layout':
      return 'checks';
    case 'read_component':
    case 'search_components':
      return run.mode === 'ask' ? 'components' : run.mode === 'selection' ? 'checks' : null;
    case 'read_project':
    case 'read_page':
      if (opts.compactComponent) return 'checks';
      if (name === 'read_project' && opts.compactQuestion && opts.pageListComplete) return 'checks';
      return run.mode === 'selection' || (opts.definition && run.mode !== 'ask') ? 'checks' : null;
    case 'inspect_element':
      if (opts.compactPage) return 'checks';
      if (run.mode === 'ask') return opts.selected ? null : 'checks';
      return run.mode === 'selection' && !opts.needsElement ? 'checks' : null;
    case 'search_assets':
      return (opts.compactPage || opts.compactComponent || opts.definition || run.mode === 'selection' || run.mode === 'ask') &&
        !opts.attachedImages
        ? 'assets'
        : null;
    case 'search_site_content':
      return run.mode === 'ask' ? 'find_replace' : null;
    case 'read_collection_entry':
    case 'list_collection_entries':
    case 'read_site_authors':
      return run.mode === 'ask' || run.mode === 'page' ? 'collection_entries' : null;
    default:
      if (run.mode === 'definition')
        return (Object.keys(DESIGN_TOOLS) as (keyof typeof DESIGN_TOOLS)[]).find((g) => DESIGN_TOOLS[g].includes(name)) ?? null;
      return null;
  }
}

export function discloseTools(run: RunTools, opts: Options): RunTools {
  if ((run.task && !opts.compactComponent) || !['site', 'page', 'general', 'selection', 'definition', 'ask'].includes(run.mode)) return run;
  const target = opts.definition ? (opts.selected ? 'design-node' : 'design') : opts.selected;
  const operations: Record<string, ToolGroup> = {};
  const tools = run.tools.filter((tool) => {
    if (opts.definition && run.mode !== 'ask' && ['read_source', 'apply_source_patch', 'update_page_seo', 'audit_seo'].includes(tool.name))
      return false;
    if (opts.selected && tool.name === 'update_page_seo') return false;
    if (opts.selected === 'part' && tool.name === 'apply_source_patch') return false;
    if (tool.name !== 'apply_operations') {
      const group = readGroup(tool.name, run, opts);
      return !group || opts.open(group);
    }

    // toolDefinitions returns a fresh clone. Trim the union here, before budget measurement, recording and
    // provider conversion. This also preserves page.update's different fields on a page and on the whole site.
    const items = operationItems(tool);
    if (!items) return false;
    const variants = items.oneOf ?? items.anyOf ?? [items];
    const shown = variants.filter((v) => {
      const type = v.properties?.type?.const as OperationType | undefined;
      if (!type) return false;
      if (opts.part && !opts.part.has(type)) return false;
      if (target && !fitsEditTarget(type, target)) return false;
      const group = opts.compactComponent && type === 'node.setContent' ? 'structure' : operationGroup(type, run.mode === 'selection');
      if (!group) return true;
      operations[type] = group;
      return opts.open(group);
    });
    if (!shown.length) return false;
    if (items.oneOf) items.oneOf = shown;
    else if (items.anyOf) items.anyOf = shown;
    return true;
  });
  return { ...run, tools, progressive: true, operationGroups: operations };
}
