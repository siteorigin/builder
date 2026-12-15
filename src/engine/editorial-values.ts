/**
 * The project's words, links and pictures as a contributor's brief carries them out, and a submission's back (#4337,
 * shared/editorial/content.ts). Out, a link that goes nowhere is no link and a picture is the library's by its ID; back,
 * a picture the writer attached is the library record it became once the proposal was accepted (`resolve`). Nothing is
 * checked here beyond the shapes: what a value may do on a page is the engine's to check when it is applied.
 */
import type { EditorialLink, EditorialRichText, EditorialRun, ImageRef, ImageSource } from '@shared/editorial/content';
import type { ImageValue, LinkValue } from '@shared/types';
import { blockId, type RichBlock, type RichSpan, type RichText } from '@shared/richtext';

/** The library picture a picture of a submission is, by its source: null when it names none the library has. */
export type ResolveImage = (source: ImageSource) => string | null;

/** A link as a brief carries it, or undefined for one that goes nowhere. */
export function toEditorialLink(link: LinkValue | undefined): EditorialLink | undefined {
  // A hosted checkout is a button's (#5508), never words in text, which is all a brief carries.
  if (!link || link.type === 'none' || link.type === 'payment' || !link.target) return undefined;
  return {
    type: link.type,
    target: link.target,
    ...(link.anchor ? { anchor: link.anchor } : {}),
    ...(link.query ? { query: link.query } : {}),
    ...(link.fragment ? { fragment: link.fragment } : {}),
    ...(link.open ? { open: true as const } : {}),
    ...(link.term ? { term: { taxonomy: link.term.taxonomy, id: link.term.id } } : {}),
    ...(link.authorId ? { authorId: link.authorId } : {}),
    ...(link.newTab ? { newTab: true } : {}),
    ...(link.open ? { open: true } : {}),
    ...(link.rel?.length ? { rel: [...link.rel] } : {}),
    ...(link.count ? { count: link.count.event !== undefined ? { event: link.count.event } : {} } : {})
  };
}

/** A submission's link as the project stores one. */
export function fromEditorialLink(link: EditorialLink): LinkValue {
  return {
    type: link.type,
    target: link.target,
    ...(link.anchor ? { anchor: link.anchor } : {}),
    ...(link.query ? { query: link.query } : {}),
    ...(link.fragment ? { fragment: link.fragment } : {}),
    ...(link.open ? { open: true as const } : {}),
    ...(link.term ? { term: { taxonomy: link.term.taxonomy, id: link.term.id } } : {}),
    ...(link.authorId ? { authorId: link.authorId } : {}),
    ...(link.newTab ? { newTab: true } : {}),
    ...(link.open ? { open: true } : {}),
    ...(link.rel?.length ? { rel: [...link.rel] } : {}),
    ...(link.count ? { count: link.count.event !== undefined ? { event: link.count.event } : {} } : {})
  };
}

/** One run of spans, as a brief carries it. */
export function toEditorialRun(spans: readonly RichSpan[]): EditorialRun {
  return spans.map((s) => {
    const link = toEditorialLink(s.link);
    return {
      text: s.text,
      ...(s.strong ? { strong: true } : {}),
      ...(s.em ? { em: true } : {}),
      ...(s.code ? { code: true } : {}),
      ...(s.id ? { id: s.id } : {}),
      ...(link ? { link } : {})
    };
  });
}

/** A submission's run of spans, as the project stores one. */
export function fromEditorialRun(run: EditorialRun): RichSpan[] {
  return run.map((s) => ({
    text: s.text,
    ...(s.strong ? { strong: true } : {}),
    ...(s.em ? { em: true } : {}),
    ...(s.code ? { code: true } : {}),
    ...(s.id ? { id: s.id } : {}),
    ...(s.link ? { link: fromEditorialLink(s.link) } : {})
  }));
}

/** A picture as a brief carries it: the library's, by its ID, or none. */
export function toEditorialImage(image: { assetId: string | null; alt?: string; decorative?: boolean } | null | undefined): ImageRef {
  return {
    source: image?.assetId ? { assetId: image.assetId } : null,
    alt: typeof image?.alt === 'string' ? image.alt : '',
    ...(image?.decorative ? { decorative: true } : {})
  };
}

/** Why a picture of a submission could not be placed: it names one the library does not have. */
export class EditorialImageError extends Error {}

/** A submission's picture as the project stores one, its source the library record `resolve` names. */
export function fromEditorialImage(image: ImageRef, resolve: ResolveImage): ImageValue {
  const assetId = image.source ? resolve(image.source) : null;
  if (image.source && !assetId) throw new EditorialImageError('A picture is not one the library has.');
  return { assetId, alt: image.alt, ...(image.decorative ? { decorative: true } : {}) };
}

/** Rich text as a brief carries it. */
export function toEditorialRichText(blocks: RichText): EditorialRichText {
  return blocks.map((b): EditorialRichText[number] => {
    switch (b.type) {
      case 'image':
        return {
          type: 'image',
          image: toEditorialImage({ assetId: b.assetId, alt: b.alt, decorative: b.decorative }),
          ...(b.caption ? { caption: b.caption } : {})
        };
      case 'hr':
        return { type: 'hr' };
      case 'table':
        return { type: 'table', rows: b.rows.map((r) => r.map(toEditorialRun)), ...(b.head ? { head: true } : {}) };
      case 'ul':
      case 'ol':
      case 'check':
        return {
          type: b.type,
          items: b.items.map(toEditorialRun),
          ...(b.depth ? { depth: b.depth } : {}),
          ...(b.start !== undefined ? { start: b.start } : {})
        };
      default:
        return {
          type: b.type,
          spans: toEditorialRun(b.spans),
          ...(b.lang !== undefined ? { lang: b.lang } : {}),
          ...(blockId(b) ? { id: blockId(b) } : {})
        };
    }
  });
}

/** A submission's rich text as the project stores it, each picture the library record `resolve` names. */
export function fromEditorialRichText(blocks: EditorialRichText, resolve: ResolveImage): RichText {
  return blocks.map((b): RichBlock => {
    switch (b.type) {
      case 'image': {
        const image = fromEditorialImage(b.image, resolve);
        return {
          type: 'image',
          assetId: image.assetId!,
          alt: image.alt,
          ...(b.caption ? { caption: b.caption } : {}),
          ...(image.decorative ? { decorative: true } : {})
        };
      }
      case 'hr':
        return { type: 'hr' };
      case 'table':
        return { type: 'table', rows: b.rows.map((r) => r.map(fromEditorialRun)), ...(b.head ? { head: true } : {}) };
      case 'ul':
      case 'ol':
      case 'check':
        return {
          type: b.type,
          items: b.items.map(fromEditorialRun),
          ...(b.depth ? { depth: b.depth } : {}),
          ...(b.start !== undefined ? { start: b.start } : {})
        };
      default:
        return {
          type: b.type,
          spans: fromEditorialRun(b.spans),
          ...(b.lang !== undefined ? { lang: b.lang } : {}),
          ...(b.id ? { id: b.id } : {})
        };
    }
  });
}

/** Every attached picture (by attachment ID) a piece of a submission places, read by what it is. */
export function attachedImages(sources: readonly ImageSource[]): string[] {
  return [...new Set(sources.flatMap((s) => ('attachmentId' in s ? [s.attachmentId] : [])))];
}
