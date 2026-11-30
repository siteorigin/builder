/**
 * The properties a placement's Content leaves out because, with its other settings as they are, they change nothing:
 * the settings of the services a contact form is not using, a header's logo size while it shows no logo, an embed's
 * height while its frame keeps an aspect ratio, and a video's playback unless it is a file. Each keeps its value for a
 * switch back. The Inspector draws its fields without them, and the field locator finds none of them (#2176).
 */
import { embedHiddenProps } from './embed';
import { formServiceSetup } from './form-contract';
import { headerHiddenProps } from './header-logo';
import type { ComponentDefinition, ProjectState } from './types';
import { videoHiddenProps } from './video';

export function contentHiddenProps(state: ProjectState, def: ComponentDefinition | undefined, props: Record<string, unknown>): string[] {
  return [...(formServiceSetup(def, props, state.site)?.hidden ?? []), ...headerHiddenProps(state, def, props), ...embedHiddenProps(def, props), ...videoHiddenProps(def, props, state.assets.assets)];
}
