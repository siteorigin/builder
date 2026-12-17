/**
 * The editor's placeholder for a media section with nothing to show yet (#6771): a Video with no video, a Map with no
 * place, an Embed with no address, a Gallery or Carousel with no images. It stands where the content will show, in the
 * content's shape, and says what goes there: the kind of media drawn as it is in Insert, its name, how it is filled,
 * and one button that selects the section and opens the field that fills it in the Inspector (the bridge's
 * `[data-so-media-action]`, runtime/bridge/edit-mode.js). After an attempt that failed (an address that isn't a
 * video, settings that name no place) the same box says what is wrong, marked `data-so-media-problem`.
 *
 * Only ever in the editor's variant of a component (generator `instrument`), inside an element marked
 * `data-so-editor-only`, so Preview and the exported site never have it. Its look is the bridge's
 * (`[data-so-media-cue]` in runtime/bridge.client.js): one look for every kind, on a light ground of its own so it reads
 * on any section's colours.
 */

/** What a placeholder is for: the icon it draws. */
export type MediaCueKind = 'video' | 'map' | 'embed' | 'slides' | 'images';

/** The icons, 24 × 24 strokes, as Insert draws each kind. */
const ICONS: Record<MediaCueKind, string> = {
  // A screen with a play button.
  video: '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5" /><path d="M10 9.2v5.6l4.6-2.8z" fill="currentColor" />',
  // A pin over a folded map.
  map: '<path d="M12 21s-6-5.6-6-10.2A6 6 0 0 1 18 10.8C18 15.4 12 21 12 21z" /><circle cx="12" cy="10.8" r="2.2" />',
  // A window with content in it.
  embed: '<rect x="2.5" y="4" width="19" height="16" rx="2.5" /><path d="M2.5 8.5h19M7 13l-2 2 2 2M17 13l2 2-2 2M13 12.5l-2 5" />',
  // One slide in front, the ones either side of it peeking out.
  slides: '<rect x="6.5" y="5" width="11" height="14" rx="1.8" /><path d="M3 7v10M21 7v10" />',
  // Pictures in a grid.
  images:
    '<rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="3" width="8" height="8" rx="1.5" /><rect x="3" y="13" width="8" height="8" rx="1.5" /><rect x="13" y="13" width="8" height="8" rx="1.5" />'
};

/** Svelte text: a quoted string literal, or (`{ expr }`) an expression of the component's. */
type Text = string | { expr: string };

const attr = (t: Text): string => (typeof t === 'string' ? JSON.stringify(t) : `{${t.expr}}`);

const out = (t: Text): string => (typeof t === 'string' ? `{${JSON.stringify(t)}}` : `{${t.expr}}`);

export interface MediaCue {
  kind: MediaCueKind;
  /** What it is, as Insert names it: “Video”. */
  label: Text;
  /** How it is filled, or after a failed attempt what is wrong. One sentence. */
  text: Text;
  /** The button: what it does (“Choose a video”). */
  action: Text;
  /** The property the button opens in the Inspector: a name, or (`{ expr }`) an expression naming it. */
  prop: Text;
  /** How the Inspector opens that field (field-reveal's control): `open` (the default) opens a choice's list or presses
   *  a picker's button; `replace` selects an address the author typed, to be typed over. */
  control?: Text;
  /** Svelte expression true after a failed attempt. */
  problem?: string;
}

/**
 * The placeholder's markup, for an editor variant's empty branch: on lines of their own indented by `indent` tabs, or
 * with `indent: null` on one line (for a code component's markup, where it is written into a line of its own).
 * `attrs` are more attributes for the box itself.
 */
export function mediaCueMarkup(cue: MediaCue, indent: number | null = 1, attrs = ''): string {
  const t = indent === null ? '' : '\t'.repeat(indent);
  const i = indent === null ? '' : '\t';
  const problem = cue.problem ? ` data-so-media-problem={${cue.problem} ? '' : undefined}` : '';
  const note = cue.problem
    ? `{${cue.problem} ? 'Visitors see nothing here until it’s fixed.' : 'Visitors won’t see this box.'}`
    : `{'Visitors won’t see this box.'}`;
  return [
    `${t}<div${attrs ? ` ${attrs}` : ''} data-so-media-cue="${cue.kind}"${problem}>`,
    `${t}${i}<svg data-so-media-icon viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[cue.kind]}</svg>`,
    `${t}${i}<strong data-so-media-label>${out(cue.label)}</strong>`,
    `${t}${i}<span data-so-media-text>${out(cue.text)}</span>`,
    `${t}${i}<button type="button" data-so-media-action=${attr(cue.prop)}${cue.control ? ` data-so-media-control=${attr(cue.control)}` : ''}>${out(cue.action)}</button>`,
    `${t}${i}<small data-so-media-note>${note}</small>`,
    `${t}</div>`
  ].join(indent === null ? '' : '\n');
}
