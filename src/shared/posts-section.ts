/**
 * Foundation's Posts section (`blog.posts`, #2626), which lists a collection's entries in the layouts its index offers
 * (shared/archive-presets.ts, all but Full post). Its Content leaves out what its layout and settings leave unused:
 * Columns but for the layouts in columns (Grid, Masonry, Featured first), Image shape for those that keep each picture
 * as it is or show none (Masonry, Text only), and the Read more wording while the cue is off. Each keeps its value for
 * a switch back, and a layout or setting bound to data, only known where the page renders, leaves them in.
 */
import { ARCHIVE_LAYOUT_OPTIONS, type ArchiveLayoutId } from './archive-presets';
import { isBinding, type ComponentDefinition, type InstanceNode } from './types';

export const POSTS_COMPONENT_ID = 'blog.posts';

export function postsHiddenProps(def: ComponentDefinition | undefined, props: Record<string, unknown>, variants: InstanceNode['variants']): string[] {
  const axis = def?.variantAxes?.layout;
  if (!def || def.componentId !== POSTS_COMPONENT_ID || !axis) return [];
  const hidden: string[] = [];
  const layout = variants?.layout ?? axis.default;
  if (!isBinding(layout) && Object.hasOwn(ARCHIVE_LAYOUT_OPTIONS, layout)) {
    const options = ARCHIVE_LAYOUT_OPTIONS[layout as ArchiveLayoutId];
    if (!options.columns && def.properties.columns) hidden.push('columns');
    if (!options.shape && def.properties.imageShape) hidden.push('imageShape');
  }
  const more = def.properties.showReadMore;
  const cue = props.showReadMore ?? (more?.type === 'boolean' ? more.default : undefined);
  if (cue === false && def.properties.readMoreLabel) hidden.push('readMoreLabel');
  return hidden;
}
