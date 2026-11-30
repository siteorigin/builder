import type { ProjectState } from '@shared/types';

/**
 * For a published copy of the project (publishedState), the components only its left-out drafts place
 * (draftOnlyComponents), worked out when first asked. What the generator lists for the whole site from every component
 * (the library SVGs icons show, #2112) leaves those out, as the export holds their files out of the website.
 */
const heldOf = new WeakMap<ProjectState, () => ReadonlySet<string>>();

export function markProjection(projected: ProjectState, held: () => ReadonlySet<string>): void {
  let known: ReadonlySet<string> | undefined;
  heldOf.set(projected, () => (known ??= held()));
}

/** The components a published copy holds out, by ID: none for the project itself. */
export const heldComponents = (state: ProjectState): ReadonlySet<string> => heldOf.get(state)?.() ?? new Set();
