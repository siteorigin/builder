/** The fields a code part's picture can come from, as one placement holds them (#6440), for its Inspector to lead to. */
import type { ComponentDefinition, ImageValue, InstanceNode, ListItem, ProjectState } from '@shared/types';
import { isBinding, isEntryBinding } from '@shared/types';
import { contentHiddenProps } from '@shared/hidden-fields';
import { effectiveItem } from '@shared/page-teasers';
import { placementRuleFields } from '@shared/prop-rules';
import { codePartPictureSources } from '@generator/code-part-pictures';

/** One way to a picture: its name, its file when it has one, and the field it is changed in. */
export type PicturePlace = { label: string; assetId?: string; list?: boolean; at: { prop: string; itemId?: string; field?: string } };

/** A list with more pictures than this is opened as a whole, rather than at one of them. */
const MOST = 6;

/**
 * The fields a part's picture can come from, as its placement holds them: those with a picture, or every one while
 * none has. A list gives each of its pictures apart; one filled from a collection, or with many, is one way to the list.
 * A field the placement's Content leaves out is left out here.
 */
export function picturePlaces(state: ProjectState, def: ComponentDefinition, inst: InstanceNode, partId: string): PicturePlace[] {
  const sources = codePartPictureSources(def, partId);
  if (!sources.length) return [];
  const hidden = contentHiddenProps(state, def, inst.props, inst.variants, inst.listSources);
  const ruled = placementRuleFields(def, inst);
  const full: PicturePlace[] = [];
  const empty: PicturePlace[] = [];
  const add = (place: PicturePlace, has: boolean) => void (has ? full : empty).push(place);
  const fileOf = (v: unknown) => (v as ImageValue | null | undefined)?.assetId ?? undefined;
  const fieldOf = (v: unknown, fallback: Record<string, unknown>, field: string) =>
    [v as Record<string, unknown> | null | undefined, fallback].find((x) => x && Object.hasOwn(x, field))?.[field];
  for (const { prop, field } of sources) {
    if (hidden.includes(prop)) continue;
    const schema = def.properties[prop];
    const value = inst.props[prop] ?? ruled.fallback(prop);
    const bound = isBinding(value) || isEntryBinding(value);
    if (schema.type === 'image') {
      const assetId = bound ? undefined : fileOf(value);
      add({ label: schema.label, assetId, at: { prop } }, bound || !!assetId);
    } else if (schema.type === 'object' && field) {
      const assetId = bound ? undefined : fileOf(fieldOf(value, schema.default, field) ?? schema.fields[field].default);
      add({ label: `${schema.label} ${schema.fields[field].label.toLowerCase()}`, assetId, at: { prop, field } }, bound || !!assetId);
    } else if (schema.type === 'list' && field) {
      const whole: PicturePlace = { label: `Open ${schema.label.toLowerCase()} list`, list: true, at: { prop } };
      const connected = bound || Object.hasOwn(inst.listSources ?? {}, prop);
      const items = !connected && Array.isArray(value) ? (value as ListItem[]) : [];
      const pictured = items.flatMap((item, i) => {
        // A page list's card shows the picture of the page it links to until it has its own.
        const shown = effectiveItem(state, schema, item);
        const assetId = fileOf(Object.hasOwn(shown, field) ? shown[field] : schema.fields[field].default);
        return assetId && item.id ? [{ item, i, assetId }] : [];
      });
      const several = sources.filter((s) => s.prop === prop).length > 1;
      if (connected || !pictured.length || pictured.length > MOST) {
        // Once, however many of the list's fields hold a picture, and as one with pictures when any does.
        const has = connected || pictured.length > 0;
        if (!(has ? full : [...full, ...empty]).some((x) => x.list && x.at.prop === prop)) add(whole, has);
      } else
        for (const { item, i, assetId } of pictured) {
          const place = `${schema.label}, ${schema.itemLabel.toLowerCase()} ${i + 1}`;
          add(
            {
              label: several ? `${place}, ${schema.fields[field].label.toLowerCase()}` : place,
              assetId,
              at: { prop, itemId: item.id, field }
            },
            true
          );
        }
    }
  }
  return full.length ? full : empty;
}
