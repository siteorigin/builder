/**
 * The copy each of Foundation's sections declares for a live session's Copy Editor (`copyFields`, docs/themes.md),
 * written out here as it stood when the Builder listed it by hand (#1344, #2191), before the release declared it
 * (#3805). tests/unit/shipped-copy.test.ts holds both of Foundation's releases to exactly this, so a release that
 * grants a copy editor more or less is a decision someone makes here too.
 */
const INTRO = ['eyebrow', 'heading', 'lead'] as const;
const BUTTONS = ['primaryLabel', 'secondaryLabel'] as const;

/** By component ID, the properties, and `list.field` fields of list items, each section shows as copy. The footer is the shared one's. */
export const FOUNDATION_COPY: Readonly<Record<string, readonly string[]>> = {
  'hero.centered': [...INTRO, ...BUTTONS, 'note'],
  'hero.split': [...INTRO, ...BUTTONS, 'image'],
  'hero.screenshot': [...INTRO, ...BUTTONS, 'frameTitle', 'caption', 'image'],
  'intro.page': INTRO,
  'logos.strip': ['heading', 'logos.logo'],
  'features.grid': [...INTRO, 'items.image', 'items.title', 'items.description', 'items.linkLabel'],
  'features.bento': [...INTRO, 'items.title', 'items.description', 'items.image', 'items.linkLabel'],
  'features.alternating': [...INTRO, 'items.eyebrow', 'items.title', 'items.text', 'items.image', 'items.linkLabel'],
  'content.media': ['eyebrow', 'heading', 'body', 'image', 'points.text', 'actionLabel', 'linkLabel'],
  'content.text': ['eyebrow', 'heading', 'body'],
  // Its heading also names the tabs for screen readers, as each tab's label names its panel.
  'tabs.showcase': [...INTRO, 'tabs.label', 'tabs.heading', 'tabs.copy', 'tabs.actionLabel', 'tabs.image'],
  // Its heading also names the slides for screen readers.
  'media.carousel': ['eyebrow', 'lead'],
  'content.steps-media': [...INTRO, 'steps.title', 'steps.description', 'steps.image'],
  'content.steps': [...INTRO, 'steps.title', 'steps.description', 'actionLabel'],
  // An item's day is read by its code, which starts a heading wherever it changes from the item before.
  'content.schedule': [...INTRO, 'items.time', 'items.title', 'items.details', 'items.place', 'actionLabel'],
  'stats.row': [...INTRO, 'note', 'items.value', 'items.unit', 'items.label', 'items.context'],
  'testimonials.grid': [...INTRO, 'items.quote', 'items.name', 'items.role', 'items.source', 'items.portrait'],
  'team.grid': [...INTRO, 'people.name', 'people.role', 'people.bio', 'people.portrait'],
  'pricing.plans': [...INTRO, 'plans.name', 'plans.pricePrefix', 'plans.price', 'plans.period', 'plans.priceNote', 'plans.description', 'plans.features', 'plans.actionLabel'],
  'pricing.toggle': [...INTRO, 'plans.name', 'plans.description', 'plans.features', 'plans.actionLabel'],
  'pricing.compare': [...INTRO, 'note'],
  // An item's category and badges are read by its code, which groups the items by one and cuts the other at its commas.
  'pricing.menu': [...INTRO, 'note', 'items.name', 'items.price', 'items.description'],
  'faq.list': [...INTRO, 'items.question', 'items.answer'],
  'content.pages': INTRO,
  'blog.featured': INTRO,
  // Its Read more cue is a word for every card, hidden from screen readers (the title is the card's link).
  'blog.posts': [...INTRO, 'readMoreLabel'],
  'media.gallery': INTRO,
  'media.video': INTRO,
  // A recording's title also names its player, so only who made it is plain copy (#1945).
  'media.audio': [...INTRO, 'artist', 'transcript'],
  'media.map': INTRO,
  'media.embed': INTRO,
  'cta.banner': [...INTRO, ...BUTTONS],
  'contact.details': [...INTRO, 'actionLabel', 'items.label', 'items.value'],
  // Its heading names the form for screen readers (`aria-labelledby`), which rewording it renames and nothing more.
  // The search's heading names the search the same way, but nothing asks for it yet.
  'contact.form': INTRO,
  'site.search': ['eyebrow', 'lead'],
  'shop.product-grid': ['heading', 'lead'],
  'shop.collection-grid': ['heading', 'lead'],
  'shop.search': ['heading', 'lead'],
  'block.feature': ['title', 'badge', 'description', 'image', 'linkLabel'],
  'block.stat': ['value', 'unit', 'label', 'footnote'],
  'block.testimonial': ['quote', 'name', 'role', 'initials', 'sourceLabel', 'disclosure', 'portrait'],
  'block.callout': ['eyebrow', 'heading', 'text', 'actionLabel'],
  'block.video': ['caption'],
  'block.audio': ['artist', 'transcript'],
  'block.map': ['caption'],
  'block.embed': ['caption'],
  'block.download': ['heading', 'files.title', 'files.format', 'files.size', 'files.description'],
  'block.facts': ['heading', 'items.label', 'items.value'],
  // The shared footer's own words (#2340), and its links' labels; the header shows none as plain copy.
  'shell.footer': ['siteName', 'tagline', 'copyright', 'contactHeading', 'links.label', 'contact.label', 'legal.label']
};
