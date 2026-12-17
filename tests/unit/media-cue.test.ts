// The editor's placeholder for a media section with nothing to show yet (#6771, generator/media-cue.ts): one look for
// Video, Map, Embed and an empty list of images, with a button that opens the field that fills it, only ever in the
// editor's variant of a component.
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { mediaCueMarkup } from '@generator/media-cue';
import { videoPlayerSvelte } from '@generator/video';
import { mapFrameSvelte } from '@generator/map';
import { embedFrameSvelte } from '@generator/embed';

describe('mediaCueMarkup', () => {
  it('names its kind, says how it is filled, and has one button for the field that fills it', () => {
    const out = mediaCueMarkup({ kind: 'video', label: 'Video', text: 'Choose one.', action: 'Choose a video', prop: 'url' });
    expect(out).toContain('<div data-so-media-cue="video">');
    expect(out).toContain('<strong data-so-media-label>{"Video"}</strong>');
    expect(out).toContain('<span data-so-media-text>{"Choose one."}</span>');
    expect(out).toContain('<button type="button" data-so-media-action="url">{"Choose a video"}</button>');
    expect(out).toContain('Visitors won’t see this box.');
    // The icon is the kind's own, and says nothing to a screen reader.
    expect(out).toMatch(/<svg data-so-media-icon [^>]*aria-hidden="true"/);
    // An untouched placeholder is never marked as a failure.
    expect(out).not.toContain('data-so-media-problem');
  });

  it('takes the field, how it opens, and the failure from the component’s own state', () => {
    const out = mediaCueMarkup({
      kind: 'map',
      label: 'Map',
      text: { expr: "bad ? 'Wrong.' : 'Add it.'" },
      action: { expr: "bad ? 'Fix it' : 'Add it'" },
      prop: { expr: 'field' },
      control: { expr: "bad ? 'replace' : 'open'" },
      problem: 'bad'
    });
    expect(out).toContain('<div data-so-media-cue="map" data-so-media-problem={bad ? \'\' : undefined}>');
    expect(out).toContain(
      "<button type=\"button\" data-so-media-action={field} data-so-media-control={bad ? 'replace' : 'open'}>{bad ? 'Fix it' : 'Add it'}</button>"
    );
    expect(out).toContain("{bad ? 'Visitors see nothing here until it’s fixed.' : 'Visitors won’t see this box.'}");
  });

  it('is one line for code it is written into, with the attributes it is given', () => {
    const out = mediaCueMarkup(
      { kind: 'slides', label: 'Slides', text: 'Choose.', action: 'Choose images', prop: 'slides' },
      null,
      'class="x"'
    );
    expect(out).not.toContain('\n');
    expect(out.startsWith('<div class="x" data-so-media-cue="slides">')).toBe(true);
  });
});

describe('the media sections’ placeholders', () => {
  const PLAYERS = [
    ['video', videoPlayerSvelte, 'url'],
    ['map', mapFrameSvelte, undefined],
    ['embed', embedFrameSvelte, 'url']
  ] as const;

  for (const [kind, svelte, prop] of PLAYERS) {
    it(`shows a ${kind} with nothing to show as the placeholder while editing, and never on the website`, () => {
      const editor = svelte(true);
      expect(editor).toContain(`data-so-media-cue="${kind}"`);
      expect(editor).toContain('data-so-editor-only=""');
      if (prop) expect(editor).toContain(`data-so-media-action="${prop}"`);
      for (const generate of ['client', 'server'] as const)
        expect(() => compile(editor, { filename: `${kind}.svelte`, generate, runes: true })).not.toThrow();
      expect(svelte(false)).not.toMatch(/data-so-media|data-so-editor-only/);
    });
  }

  it('sends a failed video address back to its field to be typed over, and an untouched one to the choice of video', () => {
    const editor = videoPlayerSvelte(true);
    expect(editor).toContain("data-so-media-control={String(url ?? '').trim() ? 'replace' : 'open'}");
    expect(editor).toContain("'Change the address' : 'Choose a video'");
  });

  it('sends a map that names no place to the field that is missing or wrong, by the reader’s own rules', () => {
    const editor = mapFrameSvelte(true);
    expect(editor).toContain('data-so-media-action={fixField}');
    // A coordinate is usable exactly when the place reader takes it.
    expect(editor).toContain("readMap({ provider: 'google', address: 'x', latitude: lat, longitude: lon }) !== null");
    expect(editor).toContain("'Add coordinates'");
  });
});
