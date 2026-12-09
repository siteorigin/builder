/**
 * The editor's preview controls as the assistant sets them (#1405): the canvas's width, the palette it previews and
 * Edit or Preview, changed in the editor window as the toolbar changes them, and while Component Studio is open, what
 * its preview bar shows (#1980), and the page the canvas shows (#2747). Nothing here is the site's: no revision, no
 * History step.
 */
import type { ViewportPreset } from './styles';

/** The toolbar's width presets, by name. */
export type PreviewPreset = ViewportPreset;
export type PreviewSchemeChoice = 'system' | 'light' | 'dark';
export type PreviewModeChoice = 'edit' | 'preview';
/** Component Studio's sample content: its starting content, long copy, empty fields, or a right-to-left or largest table. */
export type PreviewStudioSample = 'defaults' | 'long' | 'empty' | 'rtl' | 'largest';
export type PreviewStudioStateValue = boolean | string | number;

/** What Component Studio's preview bar shows, as a call asks for it: each part it names, the rest left as they are. */
export interface PreviewStudioSettings {
  /** The component the request is about: the bar of another component's studio is never changed. */
  definitionId?: string;
  sample?: PreviewStudioSample;
  /** The option to show on each variant axis named. */
  variants?: Array<{ axis: string; option: string }>;
  /** The value to preview each UI state at (a boolean, an option's value, or an item's position from 0); null: where visitors start. */
  states?: Array<{ name: string; value: PreviewStudioStateValue | null }>;
}

/** What a call asks for: each setting it names, the others left as they are. */
export interface PreviewControlSettings {
  viewport?: PreviewPreset;
  /** A width in CSS px instead of a preset. */
  width?: number;
  scheme?: PreviewSchemeChoice;
  mode?: PreviewModeChoice;
  studio?: PreviewStudioSettings;
  /** The page to show, by its ID, opened as Pages opens it (its row unfolded into view). */
  pageId?: string;
}

/** What the main process asks the editor window to do. */
export interface PreviewControlRequest extends PreviewControlSettings {
  requestId: string;
  /** When the main process stops waiting for an answer (Date.now() time): a request reaching the editor later is not applied. */
  deadline: number;
  /**
   * The opening of the project the request's run works on (#5167): an editor showing another one by the time the request
   * is applied (it was still loading while a project was opened) changes nothing.
   */
  workspaceKey: string;
}

/** One setting the editor could not change, and why, in words the author reads too. */
export interface PreviewControlRefusal {
  setting: 'viewport' | 'width' | 'scheme' | 'mode' | 'studio' | 'page';
  reason: string;
}

/** What the editor shows once the request is applied, and what it refused. `error`: nothing could be done at all. */
export type PreviewControlResult =
  | {
      /** The controls as they now stand. */
      now: {
        width: number;
        preset: PreviewPreset | null;
        scheme: PreviewSchemeChoice;
        mode: PreviewModeChoice;
        darkPalette: boolean;
        /** The page the canvas shows, once a request names one. */
        page?: { id: string; title: string; route: string };
        /** Component Studio's bar, while it is open: the content shown (a sample, or a placement's own), each axis's option and each UI state's value. */
        studio?: {
          component: string;
          content: PreviewStudioSample | 'placement';
          variants: Record<string, string>;
          states: Record<string, PreviewStudioStateValue>;
        };
      };
      /** The settings this request changed (one already as asked is not listed). */
      changed: Array<PreviewControlRefusal['setting']>;
      refused: PreviewControlRefusal[];
    }
  | { error: string };
