import { describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, PageDoc, ProjectState, PropSchema } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { groupFields, listFieldText, listItemEmphasis, listItemImage, listPreviewField, listRowTitle } from '@shared/fields';
import { isLocatedDestination, locate, locateField } from '@engine/locate';
import { effectiveTokens } from '@engine/effective-tokens';
import { CRAWLER_PRESET_LABELS } from '@shared/crawler-policy';
import { applyOperations } from '@pipeline/apply';
import { P } from '@catalogue/dsl';
import { installComponent, makeInstance } from '@engine/install';
import { embedHiddenProps } from '@shared/embed';
import { headerHiddenProps } from '@shared/header-logo';
import { videoHiddenProps } from '@shared/video';
import { postsHiddenProps } from '@shared/posts-section';
import { logoStripHiddenProps } from '@shared/logo-strip';
import { productGridHiddenProps } from '@shared/product-grid';

/** Issue #203: answers name the Inspector's own labels, worked out the way the Inspector draws them. */

function business() {
  const state = createStarterState('business', 'Test Studio', false);
  const pageNamed = (title: string) => Object.values(state.pages).find((p) => p.title === title) as PageDoc;
  const instanceOf = (page: PageDoc, componentId: string) => {
    const id = page.rootIds.find((r) => state.components[(page.nodes[r] as InstanceNode).definitionId]?.componentId === componentId)!;
    return page.nodes[id] as InstanceNode;
  };
  const contact = pageNamed('Contact');
  const details = instanceOf(contact, 'contact.details');
  const hours = (details.props.items as ListItem[]).find((i) => i.label === 'Hours')!;
  return { state, pageNamed, instanceOf, contact, details, hours };
}

describe('locateField', () => {
  it('names the path to the studio hours exactly as the Inspector shows it', () => {
    const { state, contact, details, hours } = business();
    const r = locateField(state, {
      owner: { kind: 'page', id: contact.id },
      nodeId: details.id,
      prop: 'items',
      itemId: hours.id,
      field: 'value'
    });
    expect(r).toEqual({
      ok: true,
      pageId: contact.id,
      owner: { kind: 'page', id: contact.id },
      path: ['Contact', 'Contact details', 'Content', 'Contact methods', 'Hours', 'Value'],
      value: 'Monday to Friday, 9am – 5pm'
    });
  });

  it('says what a field’s own schema says it does, when it says anything (#2743)', () => {
    const { state, contact, details, hours } = business();
    const properties = state.components[details.definitionId].properties;
    const list = properties.items as Extract<(typeof properties)[string], { type: 'list' }>;
    const owner = { kind: 'page' as const, id: contact.id };
    const described = (prop: string, extra: { itemId?: string; field?: string } = {}) => {
      const r = locateField(state, { owner, nodeId: details.id, prop, ...extra });
      expect(r.ok).toBe(true);
      return r.ok ? r.description : undefined;
    };
    list.description = 'About the list.';
    properties.heading = { ...properties.heading, description: 'About the heading.' };
    list.fields.value = { ...list.fields.value, description: 'About a value.' };
    delete list.fields.label.description;
    expect(described('heading')).toBe('About the heading.');
    expect(described('items', { itemId: hours.id, field: 'value' })).toBe('About a value.');
    // A field that says nothing borrows nothing from the list around it.
    expect(described('items', { itemId: hours.id, field: 'label' })).toBeUndefined();
    expect(locate(state, { kind: 'prop', owner, nodeId: details.id, prop: 'heading' })).toMatchObject({
      ok: true,
      description: 'About the heading.'
    });

    const child = { type: 'string' as const, label: 'Child', default: '' };
    properties.heading = {
      type: 'object',
      label: 'Group',
      description: 'About the group.',
      default: {},
      fields: { told: { ...child, description: 'About the child.' }, untold: child }
    };
    expect(described('heading')).toBe('About the group.');
    expect(described('heading', { field: 'told' })).toBe('About the child.');
    expect(described('heading', { field: 'untold' })).toBeUndefined();

    // A table's columns are the author's own, so its rows, cells and column names go by what the table says.
    const node = makeInstance(state.components[installComponent(state, 'data.table')], {
      table: { columns: [{ id: 'col_a', label: 'A' }], rows: [{ id: 'row_a', cells: {} }] }
    });
    contact.nodes[node.id] = node;
    contact.rootIds.push(node.id);
    state.components[node.definitionId].properties.table.description = 'About the table.';
    for (const at of [{}, { itemId: 'row_a' }, { field: 'col_a' }, { itemId: 'row_a', field: 'col_a' }]) {
      expect(locateField(state, { owner, nodeId: node.id, prop: 'table', ...at })).toMatchObject({
        ok: true,
        description: 'About the table.'
      });
    }
  });

  it('names a Data table cell by its row and column, with the cell text as its value (#2028)', () => {
    const { state, pageNamed } = business();
    const about = pageNamed('About');
    const table = {
      columns: [
        { id: 'col_time', label: 'Time' },
        { id: 'col_host', label: 'Host' },
        { id: 'col_room', label: '' }
      ],
      rows: [
        { id: 'row_nine', cells: { col_time: '9:00 AM', col_host: 'Elena Vance' } },
        { id: 'row_blank', cells: {} }
      ]
    };
    const node = makeInstance(state.components[installComponent(state, 'data.table')], { table });
    about.nodes[node.id] = node;
    about.rootIds.push(node.id);
    const owner = { kind: 'page' as const, id: about.id };
    const at = (itemId?: string, field?: string) =>
      locateField(state, { owner, nodeId: node.id, prop: 'table', ...(itemId ? { itemId } : {}), ...(field ? { field } : {}) });
    const whole = at();
    expect(whole.ok).toBe(true);
    const head = whole.ok ? whole.path : [];
    expect(head.slice(0, 3)).toEqual(['About', 'Data table', 'Content']);
    expect(at('row_nine', 'col_host')).toEqual({
      ok: true,
      pageId: about.id,
      owner,
      path: [...head, 'Rows', '9:00 AM, Elena Vance', 'Host'],
      value: 'Elena Vance'
    });
    // A row with nothing in it goes by its position, and a column without a name by its own; an empty cell is ''.
    expect(at('row_blank', 'col_room')).toMatchObject({ ok: true, path: [...head, 'Rows', 'Row 2', 'Column 3'], value: '' });
    // A whole row, and a column's name alone, in the Columns list.
    expect(at('row_nine')).toMatchObject({
      ok: true,
      path: [...head, 'Rows', '9:00 AM, Elena Vance'],
      value: [
        { column: 'Time', text: '9:00 AM' },
        { column: 'Host', text: 'Elena Vance' },
        { column: 'Column 3', text: '' }
      ]
    });
    expect(at(undefined, 'col_time')).toMatchObject({ ok: true, path: [...head, 'Columns', 'Time'], value: 'Time' });
    // A row or column that has gone is said so, with the IDs and names that are there.
    const goneRow = at('row_gone', 'col_host');
    expect(goneRow).toMatchObject({ ok: false, message: 'Table in Data table no longer has that row.' });
    expect(!goneRow.ok && goneRow.hint).toContain('row_nine (9:00 AM, Elena Vance)');
    expect(!goneRow.ok && goneRow.hint).toContain('col_host (Host)');
    const goneColumn = at('row_nine', 'col_gone');
    expect(goneColumn).toMatchObject({ ok: false, message: 'Table in Data table no longer has that column.' });
    expect(!goneColumn.ok && goneColumn.hint).toContain('col_time (Time)');
    // A long row's name is cut short in the hint, so every ID still fits.
    node.props.table = { ...table, rows: [{ id: 'row_long', cells: { col_time: 'x'.repeat(300) } }] };
    const long = at('row_gone');
    expect(!long.ok && long.hint).toContain(`row_long (${'x'.repeat(39)}…)`);
    node.props.table = structuredClone(table);
    // Found by ID, not position: moved rows and columns are still the same cell.
    table.rows.reverse();
    table.columns.reverse();
    node.props.table = structuredClone(table);
    expect(at('row_nine', 'col_host')).toMatchObject({
      ok: true,
      path: [...head, 'Rows', 'Elena Vance, 9:00 AM', 'Host'],
      value: 'Elena Vance'
    });
  });

  it('names a single field, and a field shown inside a group under its short label', () => {
    const { state, pageNamed, instanceOf } = business();
    const about = pageNamed('About');
    const cta = instanceOf(about, 'cta.banner');
    const owner = { kind: 'page' as const, id: about.id };
    expect(locateField(state, { owner, nodeId: cta.id, prop: 'heading' })).toMatchObject({
      ok: true,
      path: ['About', 'Call to action', 'Content', 'Text', 'Heading']
    });
    // "Button label" and "Button link" are one button: a group with Label and Link, inside the component's own
    // "Actions" group (issue #96).
    expect(locateField(state, { owner, nodeId: cta.id, prop: 'primaryLabel' })).toMatchObject({
      ok: true,
      path: ['About', 'Call to action', 'Content', 'Actions', 'Button', 'Label'],
      value: 'Contact the studio'
    });
  });

  it('uses the name the author gave the component, and the row title the list shows', () => {
    const { state, contact, details, hours } = business();
    details.name = 'Studio contact';
    // A row whose title field is empty is shown by its position instead.
    hours.label = '';
    const r = locateField(state, {
      owner: { kind: 'page', id: contact.id },
      nodeId: details.id,
      prop: 'items',
      itemId: hours.id,
      field: 'value'
    });
    expect(r).toMatchObject({ ok: true, path: ['Contact', 'Studio contact', 'Content', 'Contact methods', 'Contact method 4', 'Value'] });
  });

  it('names a gallery row without a caption by the image it shows (issue #60)', () => {
    const { state, pageNamed, instanceOf } = business();
    const home = pageNamed('Home');
    const gallery = instanceOf(home, 'media.gallery');
    const rows = gallery.props.images as ListItem[];
    state.assets.assets.img_swatch = {
      id: 'img_swatch',
      name: 'swatch-07.png',
      file: 'static/assets/swatch-07.png',
      mime: 'image/png',
      bytes: 1,
      hash: 'h',
      kind: 'image',
      createdAt: '2026-01-01T00:00:00Z'
    };
    rows[1].caption = '';
    rows[1].image = { assetId: 'img_swatch', alt: '' };
    const at = (itemId: string) =>
      locateField(state, { owner: { kind: 'page', id: home.id }, nodeId: gallery.id, prop: 'images', itemId, field: 'caption' });
    expect(at(rows[1].id)).toMatchObject({ ok: true, path: ['Home', 'Gallery', 'Content', 'Images', 'swatch-07.png', 'Caption'] });
    // A caption of its own wins over the image's name; without an image either, the row goes by its position.
    rows[0].image = { assetId: 'img_swatch', alt: '' };
    expect(at(rows[0].id)).toMatchObject({ ok: true, path: ['Home', 'Gallery', 'Content', 'Images', 'Kitchen, Millbrook', 'Caption'] });
    rows[2].caption = '';
    rows[2].image = { assetId: null, alt: '' };
    expect(at(rows[2].id)).toMatchObject({ ok: true, path: ['Home', 'Gallery', 'Content', 'Images', 'Image 3', 'Caption'] });
  });

  it('offers the header logo size only while the header shows a logo (#576)', () => {
    const { state, pageNamed } = business();
    const header = state.site.shell.header;
    const nodeId = header.rootIds[0];
    const node = header.nodes[nodeId] as InstanceNode;
    const about = pageNamed('About');
    const at = () => locateField(state, { owner: { kind: 'shell', id: 'header' }, nodeId, prop: 'logoSize' }, about.id);
    node.props.logo = { assetId: null, alt: '' };
    expect(at()).toMatchObject({ ok: false, message: 'Header has no such field in its Content.' });
    // A logo whose file is gone shows nothing, so neither does its size.
    node.props.logo = { assetId: 'img_mark', alt: 'Test Studio' };
    expect(at().ok).toBe(false);
    state.assets.assets.img_mark = {
      id: 'img_mark',
      name: 'mark.svg',
      file: 'static/assets/mark.svg',
      mime: 'image/svg+xml',
      bytes: 1,
      hash: 'h',
      kind: 'image',
      createdAt: '2026-01-01T00:00:00Z'
    };
    for (const showSiteName of [true, false]) {
      node.props.showSiteName = showSiteName;
      expect(at()).toMatchObject({ ok: true, path: ['Header', 'Header', 'Content', 'Logo size'], shown: 'Medium' });
    }
    // Clearing the logo hides the size again and keeps the one chosen.
    node.props.logoSize = 'large';
    expect(at()).toMatchObject({ ok: true, shown: 'Large' });
    node.props.logo = { assetId: null, alt: '' };
    expect(at().ok).toBe(false);
    expect(node.props.logoSize).toBe('large');
    // A document chosen where the logo goes is no logo either.
    state.assets.assets.doc_menu = {
      id: 'doc_menu',
      name: 'menu.pdf',
      file: 'static/assets/menu.pdf',
      mime: 'application/pdf',
      bytes: 1,
      hash: 'h',
      kind: 'document',
      createdAt: '2026-01-01T00:00:00Z'
    };
    node.props.logo = { assetId: 'doc_menu', alt: '' };
    expect(at().ok).toBe(false);
    // A copy of the header made unique keeps the rule: its provenance still names the shared header.
    const def = state.components[node.definitionId];
    const copy = { ...structuredClone(def), id: 'project.my-header', componentId: 'project.my-header' } as typeof def;
    state.components[copy.id] = copy;
    node.definitionId = copy.id;
    expect(copy.provenance?.componentId).toBe('shell.header');
    expect(at().ok).toBe(false);
    node.props.logo = { assetId: 'img_mark', alt: 'Test Studio' };
    expect(at()).toMatchObject({ ok: true, shown: 'Large' });
    // A logo bound to the design around the header is known only where it renders, so its size stays (#2176).
    expect(headerHiddenProps(state, copy, { logo: { $prop: 'brand' } })).toEqual([]);
    expect(headerHiddenProps(state, copy, { logo: { assetId: null, alt: '' } })).toEqual(['logoSize']);
  });

  it('offers an embed’s height only for a fixed height, and a video’s playback only for a file (#2176)', () => {
    const { state, pageNamed } = business();
    const about = pageNamed('About');
    const owner = { kind: 'page' as const, id: about.id };
    const place = (componentId: string, props: Record<string, unknown> = {}) => {
      const node = makeInstance(state.components[installComponent(state, componentId)], props);
      about.nodes[node.id] = node;
      about.rootIds.push(node.id);
      return node;
    };
    for (const componentId of ['media.embed', 'block.embed']) {
      const embed = place(componentId, { url: 'https://cal.com/studio' });
      const height = () => locateField(state, { owner, nodeId: embed.id, prop: 'height' });
      // The default shape is widescreen, which keeps its own ratio whatever the height says.
      expect(height()).toMatchObject({ ok: false, message: expect.stringContaining('has no such field in its Content') });
      for (const size of ['16:9', '4:3', '1:1']) {
        embed.props.size = size;
        expect(height().ok).toBe(false);
      }
      embed.props.size = 'fixed';
      embed.props.height = 800;
      expect(height()).toMatchObject({ ok: true, path: expect.arrayContaining(['Content', 'Height (px)']) });
      // Back to a ratio: the height is left out again and keeps its value for the next fixed height.
      embed.props.size = '4:3';
      expect(height().ok).toBe(false);
      expect(embed.props.height).toBe(800);
      // A shape bound to data is known only where the page renders, so the height stays.
      const def = state.components[embed.definitionId];
      expect(embedHiddenProps(def, { size: { $prop: 'shape' } })).toEqual([]);
      expect(embedHiddenProps(def, {})).toEqual(['height']);
    }
    state.assets.assets.v_tour = {
      id: 'v_tour',
      name: 'tour.mp4',
      file: 'static/assets/tour.mp4',
      mime: 'video/mp4',
      bytes: 1,
      hash: 'h',
      kind: 'video',
      createdAt: '2026-01-01T00:00:00Z'
    };
    for (const componentId of ['media.video', 'block.video']) {
      const video = place(componentId);
      const playback = () => locateField(state, { owner, nodeId: video.id, prop: 'playback' });
      // No video, a YouTube or Vimeo video, and one it cannot play leave the playback out.
      for (const url of [
        { url: '' },
        { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        { url: 'https://vimeo.com/76979871' },
        { url: 'https://example.com/tour.html' },
        { assetId: 'gone' }
      ]) {
        video.props.url = url;
        expect(playback()).toMatchObject({ ok: false, message: expect.stringContaining('has no such field in its Content') });
      }
      // A file plays in the site’s own player, from Assets or the web, and takes a playback.
      video.props.playback = 'loop';
      for (const url of [{ assetId: 'v_tour' }, { url: 'https://media.example.com/tour.mp4' }]) {
        video.props.url = url;
        expect(playback()).toMatchObject({ ok: true, shown: 'Muted loop' });
      }
      video.props.url = { url: 'https://vimeo.com/76979871' };
      expect(playback().ok).toBe(false);
      expect(video.props.playback).toBe('loop');
      const def = state.components[video.definitionId];
      expect(videoHiddenProps(def, { url: { $prop: 'clip' } }, state.assets.assets)).toEqual([]);
      expect(videoHiddenProps(def, {}, state.assets.assets)).toEqual(['playback']);
    }
    // A copy made unique keeps the rule: its provenance still names the theme's embed or video.
    const copyOf = (componentId: string) => {
      const def = state.components[installComponent(state, componentId)];
      const copy = {
        ...structuredClone(def),
        id: `project.my-${componentId}`,
        componentId: `project.my-${componentId}`,
        provenance: { componentId }
      } as typeof def;
      state.components[copy.id] = copy;
      return copy;
    };
    const embedCopy = copyOf('media.embed');
    expect(embedHiddenProps(embedCopy, { size: '16:9' })).toEqual(['height']);
    expect(embedHiddenProps(embedCopy, { size: 'fixed' })).toEqual([]);
    // A copy whose own default is a fixed height shows the height until a ratio is chosen.
    const fixedCopy = structuredClone(embedCopy);
    fixedCopy.properties.size = { ...fixedCopy.properties.size, default: 'fixed' } as typeof fixedCopy.properties.size;
    expect(embedHiddenProps(fixedCopy, {})).toEqual([]);
    expect(embedHiddenProps(fixedCopy, { size: '1:1' })).toEqual(['height']);
    // A copy whose code sets the frame's shape itself uses the height whatever the Shape says, so it keeps the field.
    const rewritten = structuredClone(embedCopy);
    expect(rewritten.source).toContain('{size} {height}');
    rewritten.source = rewritten.source!.replace('{size} {height}', 'size="fixed" {height}');
    expect(embedHiddenProps(rewritten, { size: '16:9' })).toEqual([]);
    // So does a copy that no longer draws the frame at all.
    expect(embedHiddenProps({ ...structuredClone(embedCopy), source: '<div>{height}</div>' }, { size: '16:9' })).toEqual([]);
    const videoCopy = copyOf('media.video');
    expect(videoHiddenProps(videoCopy, { url: { url: 'https://vimeo.com/76979871' } }, state.assets.assets)).toEqual(['playback']);
    expect(
      videoHiddenProps(
        { ...structuredClone(videoCopy), source: videoCopy.source!.replace('{playback}', 'playback="loop"') },
        { url: { url: 'https://vimeo.com/76979871' } },
        state.assets.assets
      )
    ).toEqual([]);
    const copied = makeInstance(videoCopy, { url: { url: 'https://vimeo.com/76979871' } });
    about.nodes[copied.id] = copied;
    about.rootIds.push(copied.id);
    expect(locateField(state, { owner, nodeId: copied.id, prop: 'playback' }).ok).toBe(false);
    // A copy rewritten so the props no longer have the shapes the player reads keeps every field.
    videoCopy.properties.playback = { type: 'string', label: 'Caption', default: '' } as typeof videoCopy.properties.playback;
    expect(videoHiddenProps(videoCopy, { url: { url: 'https://vimeo.com/76979871' } }, state.assets.assets)).toEqual([]);
    expect(embedHiddenProps(undefined, {})).toEqual([]);
  });

  it('offers the Logo strip’s ticker speed and direction only while it is a ticker (#3496)', () => {
    const { state, pageNamed } = business();
    const about = pageNamed('About');
    const owner = { kind: 'page' as const, id: about.id };
    const def = state.components[installComponent(state, 'logos.strip')];
    const strip = makeInstance(def, {});
    about.nodes[strip.id] = strip;
    about.rootIds.push(strip.id);
    const offered = () => ({
      speed: locateField(state, { owner, nodeId: strip.id, prop: 'speed' }).ok,
      direction: locateField(state, { owner, nodeId: strip.id, prop: 'direction' }).ok
    });
    // The wrapping row, by default or chosen, or a choice the axis no longer offers: neither changes anything.
    expect(offered()).toEqual({ speed: false, direction: false });
    strip.variants = { layout: 'wrap' };
    expect(offered()).toEqual({ speed: false, direction: false });
    strip.variants = { layout: 'marquee' };
    expect(offered()).toEqual({ speed: false, direction: false });
    // The ticker, or a layout bound to data that could be it, offers both; each keeps its value across a switch.
    strip.props.speed = 'slow';
    strip.variants = { layout: 'ticker' };
    expect(offered()).toEqual({ speed: true, direction: true });
    strip.variants = { layout: { $prop: 'layout' } };
    expect(offered()).toEqual({ speed: true, direction: true });
    expect(strip.props.speed).toBe('slow');
    // So does one that follows UI state of the design around it.
    expect(logoStripHiddenProps(def, { layout: { $state: 'view' } })).toEqual([]);
    // Another component, or none, hides nothing.
    expect(logoStripHiddenProps(state.components[installComponent(state, 'blog.posts')], { layout: 'grid' })).toEqual([]);
    expect(logoStripHiddenProps(undefined, undefined)).toEqual([]);
  });

  it('offers the Posts section’s columns, image shape and Read more wording only where its layout and settings use them (#2626)', () => {
    const { state, pageNamed } = business();
    const about = pageNamed('About');
    const owner = { kind: 'page' as const, id: about.id };
    const def = state.components[installComponent(state, 'blog.posts')];
    const posts = makeInstance(def, {});
    about.nodes[posts.id] = posts;
    about.rootIds.push(posts.id);
    const shown = (prop: string) => locateField(state, { owner, nodeId: posts.id, prop }).ok;
    const offered = () => ({ columns: shown('columns'), imageShape: shown('imageShape') });
    // Grid, the default: in columns, its pictures cropped to one shape.
    expect(offered()).toEqual({ columns: true, imageShape: true });
    const each: Record<string, { columns: boolean; imageShape: boolean }> = {
      standard: { columns: false, imageShape: true },
      'image-left': { columns: false, imageShape: true },
      'image-right': { columns: false, imageShape: true },
      alternating: { columns: false, imageShape: true },
      grid: { columns: true, imageShape: true },
      // Each picture keeps its own shape.
      masonry: { columns: true, imageShape: false },
      featured: { columns: true, imageShape: true },
      // No pictures, one column.
      text: { columns: false, imageShape: false }
    };
    for (const [layout, expected] of Object.entries(each)) {
      posts.variants = { layout };
      expect(offered(), layout).toEqual(expected);
    }
    // A layout bound to data is known only where the page renders: both stay.
    posts.variants = { layout: { $prop: 'layout' } };
    expect(offered()).toEqual({ columns: true, imageShape: true });
    // So is one that follows UI state of the design around it.
    expect(postsHiddenProps(def, {}, { layout: { $state: 'view' } })).toEqual(['readMoreLabel']);
    // The wording of Read more, while the cue shows; the switch keeps its words for when it is on again.
    expect(shown('readMoreLabel')).toBe(false);
    posts.props.showReadMore = true;
    posts.props.readMoreLabel = 'Keep reading';
    expect(shown('readMoreLabel')).toBe(true);
    posts.props.showReadMore = false;
    expect(shown('readMoreLabel')).toBe(false);
    expect(posts.props.readMoreLabel).toBe('Keep reading');
    // A layout left unchosen is the design's default, whichever that is.
    const textFirst = structuredClone(def);
    textFirst.variantAxes!.layout.default = 'text';
    expect(postsHiddenProps(textFirst, {}, undefined)).toEqual(['columns', 'imageShape', 'readMoreLabel']);
    expect(postsHiddenProps(textFirst, {}, { layout: 'grid' })).toEqual(['readMoreLabel']);
    // Only for Foundation's Posts: another section's settings of those names stay, even with the same contract.
    expect(postsHiddenProps({ ...structuredClone(def), componentId: 'studio.posts' }, {}, { layout: 'text' })).toEqual([]);
    expect(postsHiddenProps(state.components[installComponent(state, 'blog.featured')], {}, { layout: 'text' })).toEqual([]);
    expect(postsHiddenProps(undefined, {}, undefined)).toEqual([]);
  });

  it('offers the Product grid’s Collection or its chosen Products, whichever its From reads (#4225)', () => {
    const { state, pageNamed } = business();
    const about = pageNamed('About');
    const owner = { kind: 'page' as const, id: about.id };
    const def = state.components[installComponent(state, 'shop.product-grid')];
    const grid = makeInstance(def, {});
    about.nodes[grid.id] = grid;
    about.rootIds.push(grid.id);
    const chosen = [{ id: 'row-1', product: { kind: 'product', connectionId: 'c', id: 'gid://shopify/Product/1', handle: 'candle' } }];
    grid.props.products = chosen;
    grid.props.collection = { kind: 'collection', connectionId: 'c', id: 'gid://shopify/Collection/1', handle: 'all' };
    const offered = () => ({
      collection: locateField(state, { owner, nodeId: grid.id, prop: 'collection' }).ok,
      products: locateField(state, { owner, nodeId: grid.id, prop: 'products', itemId: 'row-1', field: 'product' }).ok
    });
    // A collection, by default: the chosen products change nothing.
    expect(offered()).toEqual({ collection: true, products: false });
    // Products chosen here: the collection changes nothing, and each keeps its value for a switch back.
    grid.props.source = 'manual';
    expect(offered()).toEqual({ collection: false, products: true });
    grid.props.source = 'collection';
    expect(offered()).toEqual({ collection: true, products: false });
    const collection = locateField(state, { owner, nodeId: grid.id, prop: 'collection' });
    expect(collection.ok && collection.value).toEqual({
      kind: 'collection',
      connectionId: 'c',
      id: 'gid://shopify/Collection/1',
      handle: 'all'
    });
    grid.props.source = 'manual';
    const product = locateField(state, { owner, nodeId: grid.id, prop: 'products', itemId: 'row-1', field: 'product' });
    expect(product.ok && product.value).toEqual({ kind: 'product', connectionId: 'c', id: 'gid://shopify/Product/1', handle: 'candle' });
    grid.props.source = 'collection';
    // A value the grid doesn't know shows a collection, as the grid reads it.
    grid.props.source = 'everything';
    expect(offered()).toEqual({ collection: true, products: false });
    // A source bound to data is known only where the page renders: both stay.
    grid.props.source = { $prop: 'source' };
    expect(offered()).toEqual({ collection: true, products: true });
    // An unset source is the design's default, whichever that is.
    const manualFirst = structuredClone(def);
    (manualFirst.properties.source as { default: string }).default = 'manual';
    expect(productGridHiddenProps(manualFirst, {})).toEqual(['collection']);
    expect(productGridHiddenProps(manualFirst, { source: 'collection' })).toEqual(['products']);
    // Only for Foundation's Product grid: another section's settings of those names stay.
    expect(productGridHiddenProps({ ...structuredClone(def), componentId: 'studio.grid' }, { source: 'manual' })).toEqual([]);
    expect(productGridHiddenProps(state.components[installComponent(state, 'blog.posts')], {})).toEqual([]);
    expect(productGridHiddenProps(undefined, {})).toEqual([]);
  });

  it('finds a field in the shared header from a page that shows it', () => {
    const { state, pageNamed } = business();
    const header = state.site.shell.header;
    const nodeId = header.rootIds[0];
    const about = pageNamed('About');
    const r = locateField(state, { owner: { kind: 'shell', id: 'header' }, nodeId, prop: 'ctaStyle' }, about.id);
    expect(r).toMatchObject({ ok: true, pageId: about.id, path: ['Header', 'Header', 'Content', 'Action', 'Style'] });
    // A choice is reported with the label the Inspector shows for it.
    const schema = state.components[(header.nodes[nodeId] as InstanceNode).definitionId].properties.ctaStyle as {
      options: Array<{ value: string; label: string }>;
      default: string;
    };
    const option = schema.options.find((o) => o.value === ((header.nodes[nodeId] as InstanceNode).props.ctaStyle ?? schema.default))!;
    expect(r.ok && (r.shown ?? r.value)).toBe(option.label);
    // From a page without the header, it opens on the first page that has one.
    // A page without the footer still shows the header, so it opens there.
    about.showFooter = false;
    expect(locateField(state, { owner: { kind: 'shell', id: 'header' }, nodeId, prop: 'ctaStyle' }, about.id)).toMatchObject({
      ok: true,
      pageId: about.id
    });
    about.showHeader = false;
    expect(locateField(state, { owner: { kind: 'shell', id: 'header' }, nodeId, prop: 'ctaStyle' }, about.id)).toMatchObject({
      ok: true,
      pageId: state.site.pageOrder.find((id) => state.pages[id].showHeader)
    });
    for (const p of Object.values(state.pages)) p.showHeader = false;
    expect(locateField(state, { owner: { kind: 'shell', id: 'header' }, nodeId, prop: 'ctaStyle' }, about.id)).toEqual({
      ok: false,
      message: 'No page shows the shared header.'
    });
    // The footer goes by its own setting: About hides it, the pages without the header still show it.
    const footerNode = state.site.shell.footer.rootIds[0];
    const footerAt = (pageId: string) =>
      locateField(state, { owner: { kind: 'shell', id: 'footer' }, nodeId: footerNode, prop: 'tagline' }, pageId);
    expect(footerAt(about.id)).toMatchObject({ ok: true, pageId: state.site.pageOrder.find((id) => state.pages[id].showFooter) });
    const other = state.site.pageOrder.find((id) => id !== about.id)!;
    expect(footerAt(other)).toMatchObject({ ok: true, pageId: other });
  });

  it('still finds the field after its row and its section move, and says when it has gone', () => {
    const { state, contact, details, hours } = business();
    const owner = { kind: 'page' as const, id: contact.id };
    const target = { owner, nodeId: details.id, prop: 'items', itemId: hours.id, field: 'value' };
    let s: ProjectState = applyOperations(state, [
      { type: 'instance.listMove', owner, nodeId: details.id, prop: 'items', itemId: hours.id, index: 0 },
      { type: 'node.move', owner, nodeId: details.id, parentId: null, index: 0 }
    ]).state;
    expect(s.pages[contact.id].rootIds[0]).toBe(details.id);
    expect(((s.pages[contact.id].nodes[details.id] as InstanceNode).props.items as ListItem[])[0].id).toBe(hours.id);
    expect(locateField(s, target)).toMatchObject({
      ok: true,
      path: ['Contact', 'Contact details', 'Content', 'Contact methods', 'Hours', 'Value']
    });
    // Another row with the same title is not the one that was found.
    s = applyOperations(s, [
      { type: 'instance.listRemove', owner, nodeId: details.id, prop: 'items', itemId: hours.id },
      {
        type: 'instance.listInsert',
        owner,
        nodeId: details.id,
        prop: 'items',
        item: { icon: 'clock', label: 'Hours', value: 'Weekends only', link: { type: 'none', target: '' } }
      }
    ]).state;
    expect(locateField(s, target)).toMatchObject({
      ok: false,
      message: 'Contact methods in Contact details no longer has that contact method.'
    });
    s = applyOperations(s, [{ type: 'node.remove', owner, nodeId: details.id }]).state;
    expect(locateField(s, target)).toMatchObject({ ok: false, message: 'That component is no longer on Contact.' });
  });

  it('names a page list card and its field as the card shows them, from the page it follows', () => {
    const r = applyOperations(createStarterState('business', 'Test Studio', false), [
      { type: 'page.create', pageId: 'pg_kitchens', title: 'Kitchens', route: '/projects/kitchens/' },
      { type: 'page.update', pageId: 'pg_kitchens', description: 'Three kitchens built around how families cook.' },
      { type: 'page.create', pageId: 'pg_projects', title: 'Projects', route: '/projects/' }
    ]);
    const added = applyOperations(r.state, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: 'pg_projects' },
        componentId: 'content.pages',
        props: { heading: 'Our projects', items: [{ pageLink: { type: 'page', target: 'pg_kitchens' } }] }
      }
    ]);
    const state = added.state;
    const nodeId = added.results[0].nodeId as string;
    const card = ((state.pages.pg_projects.nodes[nodeId] as InstanceNode).props.items as ListItem[])[0];
    const found = locateField(state, {
      owner: { kind: 'page', id: 'pg_projects' },
      nodeId,
      prop: 'items',
      itemId: card.id,
      field: 'description'
    });
    expect(found).toMatchObject({ ok: true, value: 'Three kitchens built around how families cook.' });
    expect(found.ok && found.path.slice(4, 5)).toEqual(['Kitchens']);
  });

  it('never opens a component on another page that happens to share the ID', () => {
    const { state, pageNamed, contact, details } = business();
    const about = pageNamed('About');
    // Copied documents can share node IDs: the one on About is not the one found on Contact.
    about.nodes[details.id] = structuredClone(details);
    about.rootIds.push(details.id);
    contact.rootIds = contact.rootIds.filter((id) => id !== details.id);
    delete contact.nodes[details.id];
    expect(locateField(state, { owner: { kind: 'page', id: contact.id }, nodeId: details.id, prop: 'heading' })).toEqual({
      ok: false,
      message: 'That component is no longer on Contact.'
    });
  });

  it('refuses what the Inspector has no Content field for, with what could be named instead', () => {
    const { state, contact, details, hours } = business();
    const owner = { kind: 'page' as const, id: contact.id };
    expect(locateField(state, { owner, nodeId: details.id, prop: 'items' })).toMatchObject({
      ok: false,
      hint: expect.stringContaining(`${hours.id} (Hours)`)
    });
    expect(locateField(state, { owner, nodeId: details.id, prop: 'colour' })).toMatchObject({
      ok: false,
      hint: expect.stringContaining('eyebrow, heading, headingLevel, lead, items')
    });
    expect(locateField(state, { owner, nodeId: details.id, prop: 'heading', itemId: hours.id, field: 'value' })).toMatchObject({
      ok: false
    });
    expect(locateField(state, { owner, nodeId: details.id, prop: 'items', itemId: hours.id, field: 'colour' })).toMatchObject({
      ok: false
    });
    expect(locateField(state, { owner: { kind: 'component', id: details.definitionId }, nodeId: 'root', prop: 'heading' })).toMatchObject({
      ok: false
    });
    expect(locateField(state, { owner: { kind: 'page', id: 'pg_gone' }, nodeId: details.id, prop: 'heading' })).toEqual({
      ok: false,
      message: 'That page is no longer in the site.'
    });
    expect(locateField(state, { owner, nodeId: details.id, prop: 'items', itemId: hours.id })).toMatchObject({ ok: false });
    expect(locateField(state, { owner, nodeId: details.id, prop: 'items', field: 'value' })).toMatchObject({ ok: false });
    expect(locateField(state, { owner, nodeId: details.id, prop: 'heading', field: 'value' })).toMatchObject({ ok: false });
  });
});

describe('shared field grouping', () => {
  it('lists rows by their title field, or without one their first text, else by position', () => {
    const schema = { titleField: 'label', itemLabel: 'Contact method' };
    expect(listRowTitle(schema, { id: 'a', label: 'Hours', value: 'x' }, 0)).toBe('Hours');
    expect(listRowTitle(schema, { id: 'a', label: '', value: 'x' }, 2)).toBe('Contact method 3');
    expect(listRowTitle({ itemLabel: 'Item' }, { id: 'a', value: 'x' }, 0)).toBe('x');
    expect(listRowTitle({ itemLabel: 'Item' }, { id: 'a' }, 1)).toBe('Item 2');
  });

  it('names a row without a title by the image it shows, then by position (issue #60)', () => {
    const schema = {
      titleField: 'caption',
      itemLabel: 'Image',
      fields: {
        image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } },
        caption: { type: 'string', label: 'Caption', default: '' }
      }
    } as const;
    const assets = { img_a: { kind: 'image', name: 'swatch-01.png' }, font_a: { kind: 'font', name: 'Inter.woff2' } };
    const row = (assetId: string | null, caption: string) => ({ id: 'r', image: { assetId, alt: '' }, caption });
    expect(listItemImage(schema, row('img_a', ''), assets)?.name).toBe('swatch-01.png');
    expect(listItemImage(schema, row('img_gone', ''), assets)).toBeUndefined();
    expect(listItemImage(schema, row('font_a', ''), assets)).toBeUndefined();
    expect(listItemImage(schema, row(null, ''), assets)).toBeUndefined();
    expect(listRowTitle(schema, row('img_a', 'Kitchen'), 6, 'swatch-01.png')).toBe('Kitchen');
    expect(listRowTitle(schema, row('img_a', '  '), 6, 'swatch-01.png')).toBe('swatch-01.png');
    expect(listRowTitle(schema, row(null, ''), 6, undefined)).toBe('Image 7');
    expect(listRowTitle(schema, row(null, ''), 6, '  ')).toBe('Image 7');
  });

  describe('groups declared by the catalogue (issue #96)', () => {
    const str = (label: string, group?: string) => ({ type: 'string' as const, label, default: '', ...(group ? { group } : {}) });
    const link = (label: string, group?: string) => ({
      type: 'link' as const,
      label,
      default: { type: 'none' as const, target: '' },
      ...(group ? { group } : {})
    });
    const shape = (groups: ReturnType<typeof groupFields>): unknown =>
      groups.map((g) =>
        g.title
          ? { title: g.title, items: g.items.map((i) => i.label ?? i.schema.label), ...(g.groups ? { groups: shape(g.groups) } : {}) }
          : (g.items[0].label ?? g.items[0].schema.label)
      );

    it('shows the split hero as Text, Actions and Media, with each button a group inside Actions', () => {
      const def = createStarterState('business', 'Test Studio', false).components;
      const split = Object.values(def).find((d) => d.componentId === 'hero.split')!;
      const groups = groupFields(Object.entries(split.properties).map(([key, schema]) => ({ key, schema, data: null })));
      expect(shape(groups)).toEqual([
        { title: 'Text', items: ['Eyebrow', 'Heading', 'Heading level', 'Heading entrance', 'Supporting text'] },
        {
          title: 'Actions',
          items: ['Label', 'Link', 'Label', 'Link'],
          groups: [
            { title: 'Primary button', items: ['Label', 'Link'] },
            { title: 'Secondary button', items: ['Label', 'Link'] }
          ]
        },
        { title: 'Media', items: ['Image'] }
      ]);
    });

    it('does not run a declared group into a button of the same name just before it', () => {
      const groups = groupFields([
        { key: 'ctaLabel', schema: str('Action label'), data: null },
        { key: 'ctaLink', schema: link('Action link'), data: null },
        { key: 'style', schema: str('Action style', 'Action'), data: null }
      ]);
      expect(shape(groups)).toEqual([
        { title: 'Action', items: ['Label', 'Link'] },
        { title: 'Action', items: ['Style'] }
      ]);
    });

    it('shortens a button named after its own group instead of nesting it, as the header does', () => {
      const header = Object.values(createStarterState('business', 'Test Studio', false).components).find(
        (d) => d.componentId === 'shell.header'
      )!;
      const groups = groupFields(Object.entries(header.properties).map(([key, schema]) => ({ key, schema, data: null })));
      expect((shape(groups) as unknown[]).filter((g) => typeof g === 'object')).toEqual([
        { title: 'Action', items: ['Label', 'Link', 'Style'] },
        { title: 'Notice', items: ['Text', 'Link label', 'Link', 'End date'] }
      ]);
    });

    it('splits a declared group that another field interrupts, and still pairs buttons outside every group', () => {
      const groups = groupFields([
        { key: 'a', schema: str('Heading', 'Text'), data: null },
        { key: 'b', schema: str('Note'), data: null },
        { key: 'c', schema: str('Lead', 'Text'), data: null },
        { key: 'd', schema: str('More label'), data: null },
        { key: 'e', schema: link('More link'), data: null }
      ]);
      expect(shape(groups)).toEqual([
        { title: 'Text', items: ['Heading'] },
        'Note',
        { title: 'Text', items: ['Lead'] },
        { title: 'More', items: ['Label', 'Link'] }
      ]);
    });

    it('stamps a group on every property P.group declares, keeping their names and order', () => {
      const props = P.group('Actions', { primaryLabel: P.str('Primary button label', 'Go'), primaryLink: P.link('Primary button link') });
      expect(Object.keys(props)).toEqual(['primaryLabel', 'primaryLink']);
      expect(Object.values(props).map((p) => p.group)).toEqual(['Actions', 'Actions']);
      expect(props.primaryLabel).toMatchObject({ type: 'string', label: 'Primary button label', default: 'Go' });
    });
  });

  it('keeps grouping a lone link labelled "Link" under Destination', () => {
    const groups = groupFields([
      { key: 'linkLabel', schema: { type: 'string', label: 'Link label', default: '' }, data: null },
      { key: 'link', schema: { type: 'link', label: 'Link', default: { type: 'none', target: '' } }, data: null }
    ]);
    expect(groups.map((g) => [g.title, g.items.map((i) => i.label)])).toEqual([['Link', ['Label', 'Destination']]]);
  });
});

/** Issue #1949: any place an answer can point to, by the labels the editor shows on the way to it. */
describe('locate', () => {
  const withBlog = () => {
    const { state, pageNamed } = business();
    const s = applyOperations(state, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_first', title: 'First post', draft: false, excerpt: 'A short one.' },
      {
        type: 'collection.create',
        collectionId: 'team',
        kind: 'structured',
        singularName: 'Team member',
        hasBody: false,
        pages: { detail: false, archive: false },
        fields: { role: { type: 'string', label: 'Role' } }
      },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_ruiz', title: 'Ana Ruiz', draft: false, values: { role: 'Architect' } }
    ]).state;
    return { state: s, pageNamed: (title: string) => Object.values(s.pages).find((p) => p.title === title) as PageDoc, unused: pageNamed };
  };

  it('names a site setting by where it is in Site settings, its group, section and label', () => {
    const { state } = business();
    expect(locate(state, { kind: 'site', field: 'favicon' })).toEqual({
      ok: true,
      path: ['Site settings', 'Site details', 'Images', 'Favicon'],
      value: null
    });
    state.site.baseUrl = 'https://studio.example';
    expect(locate(state, { kind: 'site', field: 'baseUrl' })).toEqual({
      ok: true,
      path: ['Site settings', 'Site details', 'Website', 'Public URL'],
      value: 'https://studio.example'
    });
    expect(locate(state, { kind: 'site', field: 'crawlerPolicy' })).toMatchObject({
      ok: true,
      path: ['Site settings', 'Visibility', 'Crawlers', 'Crawler policy']
    });
    expect(locate(state, { kind: 'site', field: 'llmsTxt' })).toMatchObject({
      ok: true,
      path: ['Site settings', 'Visibility', 'AI agents', 'Page index for AI tools']
    });
    state.site.headCode = '<meta name="x" content="y">';
    expect(locate(state, { kind: 'site', field: 'headCode' })).toEqual({
      ok: true,
      path: ['Site settings', 'Integrations and code', 'Custom code', 'Head code'],
      value: '<meta name="x" content="y">'
    });
    // A person's publisher has a photo where an organization has a logo.
    expect(locate(state, { kind: 'site', field: 'logo' })).toMatchObject({
      ok: true,
      path: ['Site settings', 'Site details', 'Publisher', 'Publisher logo']
    });
    state.site.identity = { kind: 'Person' };
    expect(locate(state, { kind: 'site', field: 'logo' })).toMatchObject({
      ok: true,
      path: ['Site settings', 'Site details', 'Publisher', 'Publisher photo']
    });
    expect(locate(state, { kind: 'site', field: 'robots' as never })).toMatchObject({
      ok: false,
      message: 'Site settings have no such setting.'
    });
    // A setting left alone reports the choice the control shows, not nothing.
    expect(locate(state, { kind: 'site', field: 'llmsTxt' })).toMatchObject({ value: true });
    expect(locate(state, { kind: 'site', field: 'webmcp' })).toMatchObject({ value: false });
    expect(locate(state, { kind: 'site', field: 'search' })).toEqual({
      ok: true,
      path: ['Site settings', 'Site search'],
      value: 'This site’s own index'
    });
    expect(locate(state, { kind: 'site', field: 'crawlerPolicy' })).toMatchObject({ value: CRAWLER_PRESET_LABELS['allow-all'] });
    expect(locate(state, { kind: 'site', field: 'identity' })).toMatchObject({ value: 'Person' });
    delete state.site.identity;
    expect(locate(state, { kind: 'site', field: 'identity' })).toMatchObject({ value: 'Not chosen' });
    state.assets.assets.img_fav = {
      id: 'img_fav',
      name: 'fav.png',
      file: 'static/assets/fav.png',
      mime: 'image/png',
      bytes: 1,
      hash: 'h',
      kind: 'image',
      createdAt: '2026-01-01T00:00:00Z'
    };
    state.site.favicon = 'img_fav';
    expect(locate(state, { kind: 'site', field: 'favicon' })).toMatchObject({ value: 'fav.png' });
  });

  it('names a color by its label, and its palette only where the site has two', () => {
    const { state } = business();
    const color = effectiveTokens(state).find((t) => t.group === 'color')!;
    expect(locate(state, { kind: 'colors', scheme: 'light', token: color.id })).toEqual({
      ok: true,
      path: ['Site styles', 'Colors', color.label],
      value: color.value
    });
    expect(locate(state, { kind: 'colors', scheme: 'light' })).toMatchObject({ ok: true, path: ['Site styles', 'Colors'] });
    expect(locate(state, { kind: 'colors', scheme: 'dark', token: color.id })).toMatchObject({ ok: false });
    expect(locate(state, { kind: 'colors', scheme: 'light', token: 'space.lg' })).toMatchObject({
      ok: false,
      message: 'Colors has no such color.'
    });
    state.tokens.colorSchemeMode = 'system';
    expect(locate(state, { kind: 'colors', scheme: 'dark', token: color.id })).toMatchObject({
      ok: true,
      path: ['Site styles', 'Colors', 'Dark colors', color.label]
    });
  });

  it("names a page's own settings under the page, and refuses the ones Home does not have", () => {
    const { state, pageNamed } = business();
    const about = pageNamed('About');
    const home = state.pages[state.site.homePageId];
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'socialImage' })).toEqual({
      ok: true,
      path: ['About', 'Search & sharing', 'Sharing image'],
      value: null
    });
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'title' })).toMatchObject({
      ok: true,
      path: ['About', 'Search & sharing', 'Search title']
    });
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'pageTitle' })).toMatchObject({
      ok: true,
      path: ['About', 'Page', 'Title'],
      value: 'About'
    });
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'route' })).toMatchObject({
      ok: true,
      path: ['About', 'Page', 'Address'],
      value: about.route
    });
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'showFooter' })).toMatchObject({
      ok: true,
      path: ['About', 'Header & footer', 'Show shared footer'],
      value: true
    });
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'structuredData' })).toMatchObject({
      ok: true,
      path: ['About', 'Structured data', 'Page type']
    });
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'draft' })).toMatchObject({
      ok: true,
      path: ['About', 'Page', 'Keep as draft'],
      value: false
    });
    about.draft = true;
    about.showFooter = false;
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'draft' })).toMatchObject({ value: true });
    expect(locate(state, { kind: 'pageSeo', pageId: about.id, field: 'showFooter' })).toMatchObject({ value: false });
    expect(locate(state, { kind: 'pageSeo', pageId: home.id, field: 'draft' })).toMatchObject({ ok: false });
    expect(locate(state, { kind: 'pageSeo', pageId: home.id, field: 'route' })).toMatchObject({ ok: true, value: '/' });
    expect(locate(state, { kind: 'pageSeo', pageId: 'pg_gone', field: 'title' })).toEqual({
      ok: false,
      message: 'That page is no longer in the site.'
    });
  });

  it("names an entry's fields as its writer shows them, and refuses the ones its collection has none of", () => {
    const { state } = withBlog();
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'title' })).toEqual({
      ok: true,
      path: ['Content', 'Posts', 'First post', 'Post title'],
      value: 'First post'
    });
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'excerpt' })).toEqual({
      ok: true,
      path: ['Content', 'Posts', 'First post', 'Post details', 'Excerpt'],
      value: 'A short one.'
    });
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'seoTitle' })).toMatchObject({
      ok: true,
      path: ['Content', 'Posts', 'First post', 'Search & sharing', 'Search title']
    });
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'body' })).toMatchObject({
      ok: true,
      path: ['Content', 'Posts', 'First post', 'Post text']
    });
    // What search engines read it as: its own choice, or what its collection says.
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'structuredType' })).toMatchObject({
      ok: true,
      path: ['Content', 'Posts', 'First post', 'Search & sharing', 'Search engines read it as']
    });
    state.collections.posts.entries.en_first.seo = { ...state.collections.posts.entries.en_first.seo, structuredType: 'Product' };
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'structuredType' })).toMatchObject({
      ok: true,
      value: 'Product'
    });
    expect(locate(state, { kind: 'entry', collectionId: 'team', entryId: 'en_ruiz', field: 'structuredType' }).ok).toBe(false);
    // Records without pages or text of their own have neither search settings nor text.
    expect(locate(state, { kind: 'entry', collectionId: 'team', entryId: 'en_ruiz', field: 'excerpt' })).toMatchObject({
      ok: true,
      path: ['Content', state.collections.team.settings.name, 'Ana Ruiz', 'Excerpt']
    });
    expect(locate(state, { kind: 'entry', collectionId: 'team', entryId: 'en_ruiz', field: 'seoTitle' }).ok).toBe(false);
    expect(locate(state, { kind: 'entry', collectionId: 'team', entryId: 'en_ruiz', field: 'body' }).ok).toBe(false);
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_gone', field: 'title' })).toEqual({
      ok: false,
      message: 'That entry is no longer in Posts.'
    });
    // The text is given as it reads, a long one cut short; text the writer cannot read is refused, and never stops
    // the entry's other fields from being found.
    const post = state.collections.posts.entries.en_first;
    post.body = [{ type: 'p', spans: [{ text: 'Hello there.' }] }] as never;
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'body' })).toMatchObject({
      ok: true,
      value: 'Hello there.'
    });
    post.body = [{ type: 'p', spans: [{ text: 'x'.repeat(500) }] }] as never;
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'body' })).toMatchObject({
      ok: true,
      value: `${'x'.repeat(400)}…`
    });
    post.body = [{ type: 'p', spans: [{ text: '🙂'.repeat(400) }] }] as never;
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'body' })).toMatchObject({
      ok: true,
      value: '🙂'.repeat(400)
    });
    post.body = [{ type: 'p' }] as never;
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'body' }).ok).toBe(false);
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'title' })).toMatchObject({
      ok: true,
      value: 'First post'
    });
    // An entry without a title is listed as Untitled; a synced collection's entries are changed at their source.
    post.title = '';
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'excerpt' })).toMatchObject({
      ok: true,
      path: ['Content', 'Posts', 'Untitled', 'Post details', 'Excerpt']
    });
    (state.collections.posts.settings as { sourceId?: string }).sourceId = 'src_feed';
    expect(locate(state, { kind: 'entry', collectionId: 'posts', entryId: 'en_first', field: 'excerpt' })).toEqual({
      ok: false,
      message: 'Posts is synced from an external source: its entries are changed there, not in the editor.'
    });
  });

  it("finds a field in a collection's layout, named as the Inspector heads the layout", () => {
    const { state, pageNamed } = withBlog();
    // The call to action from About, placed in the post layout too.
    const about = pageNamed('About');
    const cta = Object.values(about.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'cta.banner'
    )!;
    state.collections.posts.settings.template!.nodes[cta.id] = structuredClone(cta);
    const owner = { kind: 'template' as const, id: 'posts' };
    expect(locate(state, { kind: 'prop', owner, nodeId: cta.id, prop: 'heading' })).toMatchObject({
      ok: true,
      path: ['Posts layout', 'Call to action', 'Content', 'Text', 'Heading']
    });
    expect(locate(state, { kind: 'prop', owner, nodeId: 'n_gone', prop: 'heading' })).toEqual({
      ok: false,
      message: 'That component is no longer in the Posts layout.'
    });
    // A field filled in from each entry has no control of its own in the layout.
    (state.collections.posts.settings.template!.nodes[cta.id] as InstanceNode).props.heading = { $entry: 'title' } as never;
    expect(locate(state, { kind: 'prop', owner, nodeId: cta.id, prop: 'heading' })).toEqual({
      ok: false,
      message: 'Heading in Call to action is filled in by the Posts layout, not set here.'
    });
    // A collection without an index layout has nowhere to put one; one with an index layout opens it on the index.
    const archive = { kind: 'archive' as const, id: 'posts' };
    expect(locate(state, { kind: 'prop', owner: archive, nodeId: cta.id, prop: 'heading' })).toEqual({
      ok: false,
      message: 'The Posts collection has no index layout.'
    });
    const placedAtIndex = structuredClone(cta);
    state.collections.posts.settings.archiveTemplate = { rootIds: [placedAtIndex.id], nodes: { [placedAtIndex.id]: placedAtIndex } };
    state.collections.posts.settings.pages = { detail: true, archive: true };
    expect(locate(state, { kind: 'prop', owner: archive, nodeId: cta.id, prop: 'heading' })).toMatchObject({
      ok: true,
      path: ['Posts index layout', 'Call to action', 'Content', 'Text', 'Heading']
    });
    state.collections.posts.settings.pages = { detail: true, archive: false };
    expect(locate(state, { kind: 'prop', owner: archive, nodeId: cta.id, prop: 'heading' })).toEqual({
      ok: false,
      message: 'The Posts collection has no index page, so its index layout cannot be opened.'
    });
  });

  it("finds a field of a component placed in another component's design, and not one the design passes on", () => {
    const { state, pageNamed } = business();
    const about = pageNamed('About');
    const cta = Object.values(about.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'cta.banner'
    )!;
    const placed = structuredClone(cta);
    placed.props.primaryLabel = { $prop: 'label' };
    const host = {
      ...structuredClone(state.components[cta.definitionId]),
      id: 'project.promo',
      componentId: 'project.promo',
      name: 'Promo',
      kind: 'managed' as const,
      owner: 'project' as const,
      tree: { rootIds: [placed.id], nodes: { [placed.id]: placed } }
    };
    state.components[host.id] = host;
    const owner = { kind: 'component' as const, id: host.id };
    expect(locate(state, { kind: 'prop', owner, nodeId: placed.id, prop: 'heading' })).toMatchObject({
      ok: true,
      path: [host.name, 'Call to action', 'Content', 'Text', 'Heading']
    });
    expect(locate(state, { kind: 'prop', owner, nodeId: placed.id, prop: 'primaryLabel' })).toEqual({
      ok: false,
      message: 'Label in Call to action is filled in by the Promo design, not set here.'
    });
    // Component Studio edits only the project's own components.
    host.owner = 'theme' as never;
    expect(locate(state, { kind: 'prop', owner, nodeId: placed.id, prop: 'heading' })).toEqual({
      ok: false,
      message: 'Promo is a theme component: its design is not edited here.'
    });
    expect(locate(state, { kind: 'prop', owner: { kind: 'component', id: 'project.gone' }, nodeId: placed.id, prop: 'heading' })).toEqual({
      ok: false,
      message: 'That component design is no longer in the project.'
    });
  });

  it('reads back only the places the chat can still open', () => {
    expect(isLocatedDestination({ kind: 'site', field: 'favicon' })).toBe(true);
    expect(isLocatedDestination({ kind: 'site', field: 'nothing' })).toBe(false);
    expect(isLocatedDestination({ kind: 'colors', scheme: 'dark', token: 'color.primary' })).toBe(true);
    expect(isLocatedDestination({ kind: 'colors', scheme: 'sepia' })).toBe(false);
    expect(isLocatedDestination({ kind: 'pageSeo', pageId: 'pg_1', field: 'showHeader' })).toBe(true);
    expect(isLocatedDestination({ kind: 'entry', collectionId: 'posts', entryId: 'en_1', field: 'body' })).toBe(true);
    expect(isLocatedDestination({ kind: 'entry', collectionId: 'posts', entryId: 'en_1', field: 'body', picture: 2 })).toBe(false);
    expect(
      isLocatedDestination({
        kind: 'prop',
        owner: { kind: 'page', id: 'pg_1' },
        nodeId: 'n_1',
        prop: 'items',
        itemId: 'i_1',
        field: 'value'
      })
    ).toBe(true);
    expect(isLocatedDestination({ kind: 'prop', owner: { kind: 'archive', id: 'posts' }, nodeId: 'n_1', prop: 'heading' })).toBe(true);
    // An object's field or a table's column names only the field, a table's row only the item (#2028); a list item's field names both.
    expect(isLocatedDestination({ kind: 'prop', owner: { kind: 'page', id: 'pg_1' }, nodeId: 'n_1', prop: 'primary', field: 'link' })).toBe(
      true
    );
    expect(isLocatedDestination({ kind: 'prop', owner: { kind: 'page', id: 'pg_1' }, nodeId: 'n_1', prop: 'table', itemId: 'row_1' })).toBe(
      true
    );
    expect(isLocatedDestination({ kind: 'prop', owner: { kind: 'page', id: 'pg_1' }, nodeId: 'n_1', prop: 'table', itemId: 7 })).toBe(
      false
    );
    expect(
      isLocatedDestination({
        kind: 'prop',
        owner: { kind: 'page', id: 'pg_1' },
        nodeId: 'n_1',
        prop: 'table',
        itemId: 'row_1',
        field: null
      })
    ).toBe(false);
    expect(isLocatedDestination({ kind: 'prop', owner: { kind: 'shell', id: 'sidebar' }, nodeId: 'n_1', prop: 'x' })).toBe(false);
    // The flat shape results had before (#1949) is left out.
    expect(isLocatedDestination({ owner: { kind: 'page', id: 'pg_1' }, nodeId: 'n_1', prop: 'heading' })).toBe(false);
    expect(isLocatedDestination({ kind: 'form', owner: { kind: 'page', id: 'pg_1' }, nodeId: 'n_1', setting: 'connection' })).toBe(false);
  });
});

describe('list row previews (#6756)', () => {
  const quotes = {
    titleField: 'name',
    fields: {
      quote: { type: 'string', label: 'Quote', default: '' },
      name: { type: 'string', label: 'Name', default: '' },
      role: { type: 'string', label: 'Role', default: '' },
      source: { type: 'string', label: 'Source', default: '' },
      featured: { type: 'boolean', label: 'Set large', default: false }
    }
  } as const;
  const item = (fields: Record<string, unknown>): ListItem => ({ id: 'q', ...fields });

  it('previews a field named for the copy whatever its length, never the title', () => {
    const items = [item({ quote: 'Hire them.', name: 'Amelia Hart', role: 'Homeowner in a very long suburb name, Ashford' })];
    expect(listPreviewField(quotes, items)).toBe('quote');
    expect(listPreviewField(quotes, [item({ quote: '', name: 'Amelia Hart' })])).toBeUndefined();
  });

  it('falls back to the field with the most copy, skipping short labels and the fields it is told to', () => {
    const cards = {
      titleField: 'title',
      fields: {
        title: { type: 'string', label: 'Title', default: '' },
        linkLabel: { type: 'string', label: 'Link label', default: '' },
        blurb: { type: 'string', label: 'Blurb', default: '' },
        notes: { type: 'string', label: 'Notes', default: '' }
      }
    } as const;
    const items = [
      item({ title: 'Planning', linkLabel: 'Read more', blurb: 'Room-by-room plans for light, flow and storage.', notes: '' }),
      item({ title: 'Delivery', linkLabel: 'Read more', blurb: 'Trades we trust, kept to the schedule we agreed.', notes: 'x' })
    ];
    expect(listPreviewField(cards, items)).toBe('blurb');
    expect(listPreviewField(cards, items, ['blurb'])).toBeUndefined();
  });

  it('never previews what sets an item apart, and says that as a badge', () => {
    expect(listItemEmphasis(quotes, item({ featured: true }))).toBe('Large');
    expect(listItemEmphasis(quotes, item({ featured: false }))).toBeUndefined();
    const plans = { fields: { badge: { type: 'string', label: 'Badge', default: '' } } } as const;
    expect(listItemEmphasis(plans, item({ badge: ' Recommended ' }))).toBe('Recommended');
    expect(listPreviewField({ fields: plans.fields }, [item({ badge: 'Recommended for most studios and practices' })])).toBeUndefined();
  });

  it('reads rich text as its words', () => {
    const answer: PropSchema = { type: 'richtext', label: 'Answer', default: [] };
    expect(listFieldText(answer, 'Two  weeks,\n\nusually.')).toBe('Two weeks, usually.');
    expect(listFieldText(answer, undefined)).toBe('');
  });
});
