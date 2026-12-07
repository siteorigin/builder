/**
 * The pictures a list's rows show that a release section crops one row at a time (a Gallery's images, a Team's
 * portraits), so each row can lead to its own picture's Image focus and say when it has one of its own (#4094).
 */
import type { ComponentDefinition, InstanceNode, ResponsiveScope, StyleScope } from '@shared/types';
import { codePartImage } from '@generator/checks';
import { itemStylesOf, repeatedPartList } from '@shared/item-styles';
import { placementStyleControls } from '@shared/styles';

/**
 * The part that crops each image field of a list's rows, by field: the one part of a release section's code (or a
 * Make unique copy of it) repeated over that list whose picture is that field of its item, and whose Style offers
 * Image focus there. A field two parts show is left out, since a row's way to its focus could lead to either.
 */
export function listPictureParts(def: ComponentDefinition, list: string, codeStyled: boolean): Map<string, string> {
  if (!(def.owner === 'theme' || def.provenance?.pack)) return new Map();
  const found = new Map<string, string[]>();
  for (const p of Object.keys(def.parts)) {
    if (p === 'root' || repeatedPartList(def, p) !== list) continue;
    const picture = codePartImage(def, p);
    if (!picture || !('$item' in picture) || !placementStyleControls(def, p, codeStyled)?.includes('objectPosition')) continue;
    found.set(picture.$item, [...(found.get(picture.$item) ?? []), p]);
  }
  return new Map([...found].flatMap(([field, parts]) => (parts.length === 1 ? [[field, parts[0]] as const] : [])));
}

const isSet = (v: unknown) => v !== undefined && v !== null;

/** Whether one item keeps a focus point of its own for a part, at any size or container width. */
export function itemHasOwnFocus(def: ComponentDefinition, inst: InstanceNode, partId: string, itemId: string): boolean {
  const own = itemStylesOf(def, inst, partId, itemId);
  return !!own && Object.values(own).some((props) => isSet(props?.objectPosition));
}

/**
 * The size a row's way to its picture's focus opens Style at: the previewed screen size when Style is on All sizes
 * and the item keeps a focus of its own there, since the all-sizes point doesn't show in the preview and its crop
 * can't be chosen on the picture; otherwise the size being edited, as the author left it.
 */
export function itemFocusScope(
  def: ComponentDefinition,
  inst: InstanceNode,
  partId: string,
  itemId: string,
  scope: StyleScope,
  preview: ResponsiveScope
): StyleScope {
  return scope === 'base' && isSet(itemStylesOf(def, inst, partId, itemId)?.[preview]?.objectPosition) ? preview : scope;
}
