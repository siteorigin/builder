# Storyblok seed

The reference posts (`../reference/`) in a Storyblok space, the source the Storyblok seed's replies are recorded from (#5597). A script fills a new space, so anyone with a Storyblok account can make it again. A new space's free trial is enough, and needs no card.

## Making the space

1. Make a space (**My Spaces › Add Space › New Space**). Leave the sample home page and blocks it comes with: the recording reads only `blog/`.
2. Make a personal access token in **My account › Personal Access Tokens**, and save it to `.tmp/storyblok-seed/token` (mode 0600). Never paste it anywhere else. Storyblok shows it once, in the dialog after you make it.
3. Fill the space. This adds the `post`, `author` and `category` blocks, uploads the pictures, and creates the authors and categories (with a parent) in folders of their own and the posts in `blog/`, in the reference manifest's order:

   ```sh
   npx tsx scripts/import-corpus/storyblok-seed.ts fill --space <space ID>
   ```

   | Block | Fields |
   | --- | --- |
   | `post` | title, excerpt, published_date, featured_image (asset), body (Richtext), authors, categories, and the story's tags |
   | `author` | name |
   | `category` | title, parent |

4. Make a public access token in the space's **Settings › Access Tokens**, and save it to `.tmp/storyblok-seed/cda` (mode 0600). A personal access token can't make one.
5. Record with `scripts/import-corpus/record.ts` (#5607), as `../README.md` says:

   ```sh
   STORYBLOK_CDA=$(cat .tmp/storyblok-seed/cda) npx tsx --tsconfig tsconfig.node.json scripts/import-corpus/record.ts --adapter storyblok --set blog \
     --config '{"contentType":"post","startsWith":"blog/","credentials":{"token":{"$secret":"storyblok-token"}}}' \
     --secret storyblok-token=STORYBLOK_CDA --replace <space ID>=100000000000001 \
     --mapping '{"excerpt":"content.excerpt","publishedAt":"content.published_date","featuredImageUrl":"content.featured_image","body":"content.body"}' \
     --captures baseline,changed,deleted
   ```

   When it asks for the `changed` capture, run `storyblok-seed.ts change`, which adds "(updated)" to `compost-heap`'s title and publishes it. When it asks for the `deleted` capture, run `storyblok-seed.ts delete`, which unpublishes `harvest-supper`. Afterwards, `storyblok-seed.ts restore` puts both back. The delivery API reads every page at the space's current version, so a change shows straight away.

6. Delete both tokens, and delete `.tmp/storyblok-seed/`.

## The recording

`blog/` is the space's published posts, with its entry `storyblok/blog` in `../manifest.json`'s replays. The space's ID is written as `100000000000001`.

- `baseline`, `changed` and `deleted` are what Storyblok answered: the 12 published posts, newest first, with their bodies as rich text, and the pictures, each a two-pixel placeholder. Then `compost-heap` retitled, then `harvest-supper` unpublished, which a sync unpublishes too.
- The SVG logo and the HEIC seed packet are files a sync can't take. The polytunnel picture is an asset uploaded and then deleted, which Storyblok's asset CDN answers with 403. Each is left out of its post (#5636).
- `repeat`, `empty` and `field-type` were made by hand from the baseline:
  - `repeat`: `compost-heap` in place of the story before it, the count still 12. It's refused as the stories changing while they were read.
  - `empty`: a page with no stories where the space counts 12. It's refused as Storyblok stopping before its last story.
  - `field-type`: `compost-heap`'s name as an object. It's refused as having no title.

The authors and categories are references to their stories, which the delivery API gives as IDs unless a request asks it to resolve them. A source asks when its settings name the relations (`"resolveRelations":"post.authors,post.categories"`, #5682), and then `content.authors.0.content.name` reads the byline and `content.categories` the categories. This recording was made without it, so its mapping reads neither: recording it again with the setting in `--config` lets the mapping cover both.

## What Storyblok can't hold

- **Private and scheduled posts:** Storyblok schedules a publication on paid plans only, and has no private story. Each is saved and never published, which the delivery API's published version leaves out, so 12 of the 15 posts reach a sync.
- **Tables and embeds:** the Richtext field's editor makes neither. The spacing and volunteering tables are a paragraph a row, cells joined with commas and the header row bold. The YouTube and Vimeo videos and the map are links.
- **Footnotes:** Storyblok has none, so each is its number in brackets, and the notes are a numbered list at the end.
- **Code languages:** a code block keeps its code, and the seed gives no language.
- **Pages:** the recording reads posts only, so the space holds no pages.
