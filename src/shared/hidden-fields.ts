/**
 * The properties a placement's Content leaves out because, with its other settings as they are, they change nothing:
 * the settings of the services a contact form is not using, a header's logo size while it shows no logo, a footer's logo while it shows none, an embed's
 * height while its frame keeps an aspect ratio, a video's playback unless it is a file, what the Posts section's
 * layout does not use, a Logo strip's ticker settings while it wraps, and the source a Product grid is not reading
 * (#4225), a footer's headings for columns of links no link is in (#4941), and whatever the component's own property
 * rules hide (#4531, shared/prop-rules.ts). Each keeps its value for a switch back. The Inspector draws its fields
 * without them, and the field locator finds none of them (#2176). `variants` are the placement's chosen options, and
 * `listSources` the lists it fills from a collection.
 */
import { embedHiddenProps } from './embed';
import { footerColumnHiddenProps } from './footer-columns';
import { formServiceSetup } from './form-contract';
import { footerHiddenProps, headerHiddenProps } from './header-logo';
import { logoStripHiddenProps } from './logo-strip';
import { postsHiddenProps } from './posts-section';
import { productGridHiddenProps } from './product-grid';
import { ruleHiddenProps } from './prop-rules';
import type { ComponentDefinition, InstanceNode, ProjectState } from './types';
import { videoHiddenProps } from './video';

export function contentHiddenProps(
  state: ProjectState,
  def: ComponentDefinition | undefined,
  props: Record<string, unknown>,
  variants: InstanceNode['variants'],
  listSources?: InstanceNode['listSources']
): string[] {
  return [
    ...(formServiceSetup(def, props, state.site)?.hidden ?? []),
    ...headerHiddenProps(state, def, props),
    ...footerHiddenProps(def, props),
    ...footerColumnHiddenProps(def, props, listSources),
    ...embedHiddenProps(def, props),
    ...videoHiddenProps(def, props, state.assets.assets),
    ...postsHiddenProps(def, props, variants),
    ...logoStripHiddenProps(def, variants),
    ...productGridHiddenProps(def, props),
    ...ruleHiddenProps(def, props, variants)
  ];
}
