import type { SourceManifest } from '@shared/api';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { designCalled } from '@generator/index';
import { normalizeProperties } from '@engine/schema';
import { declareCodeNames } from '@engine/definitions';
import { controlParts } from '@shared/part-variables';

/** Check repairs and manual edits against the same draft properties, controls and slot declarations. */
export function sourceContract(state: ProjectState | undefined, manifest?: unknown) {
  // The properties being edited (or the component's own) and its axes, which a user's code is warned against.
  const given = manifest && typeof manifest === 'object' ? (manifest as SourceManifest) : {};
  const def =
    typeof given.definitionId === 'string' && state && Object.hasOwn(state.components, given.definitionId)
      ? state.components[given.definitionId]
      : undefined;
  const draft =
    given.properties && typeof given.properties === 'object' && !Array.isArray(given.properties)
      ? (given.properties as Record<string, unknown>)
      : undefined;
  // The draft as saving would store it, its defaults filled in; one saving would refuse is checked as it stands.
  let properties = draft ? (draft as ComponentDefinition['properties']) : def?.properties;
  if (draft && state)
    try {
      properties = normalizeProperties(draft, state);
    } catch {
      // Saving refuses the draft and says why; the code is still held to what the draft names.
    }

  const definitionId = typeof given.definitionId === 'string' ? given.definitionId : undefined;
  const fields = {
    variantAxes: def?.variantAxes,
    designFile: !!(state && def && designCalled(state, def)),
    ...(properties ? { properties } : {})
  };
  const held = properties ? { manifest: { ...fields, properties } } : {};
  // A rejected repair must never make its own new parts mandatory in the next attempt.
  function check(names: Parameters<typeof declareCodeNames>[1] | null | undefined) {
    // The slots and parts the code declares by itself, as saving it declares them, so a slot it shows is checked.
    const contract: Pick<ComponentDefinition, 'kind' | 'parts' | 'slots' | 'handles'> = {
      kind: 'code',
      parts: { root: { nodeId: 'root', label: 'Root' } }
    };
    // The parts its layout controls are set on or drag (#6333), which the code must keep showing, setting and reading, as
    // saving it will hold it to.
    if (def?.kind === 'code' && def.owner === 'project') {
      for (const id of controlParts(def)) contract.parts[id] = def.parts[id];
      if (def.handles) contract.handles = def.handles;
    }
    if (names) declareCodeNames(contract, names);

    return { contract, ...held };
  }
  return { definitionId, fields, check };
}
