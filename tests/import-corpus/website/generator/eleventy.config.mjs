// The Hillside Notes site's Eleventy configuration (#5596): the reference content as a plain blog, the way a small
// Eleventy site is set up. make.mjs copies this folder and the reference posts and pages into one to build.
import footnote from 'markdown-it-footnote';
import { isPublished, slug } from './site.mjs';

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** A post's authors, as a byline: one, or two joined with "and". */
const byline = (data) => {
  const names = data.authors ?? (data.author ? [data.author] : []);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
};

/** A YouTube or Vimeo address alone on a line, as an embed plugin turns it into a player. */
const embeds = (text) =>
  text
    .replace(
      /^https:\/\/www\.youtube\.com\/watch\?v=([\w-]+)[ \t]*$/gm,
      (_, id) =>
        `<div class="embed"><iframe src="https://www.youtube-nocookie.com/embed/${id}" title="YouTube video player" width="560" height="315" frameborder="0" allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>`
    )
    .replace(
      /^https:\/\/vimeo\.com\/(\d+)[ \t]*$/gm,
      (_, id) =>
        `<div class="embed"><iframe src="https://player.vimeo.com/video/${id}" title="Vimeo video player" width="640" height="360" frameborder="0" allow="fullscreen; picture-in-picture" allowfullscreen></iframe></div>`
    );

export default function (eleventyConfig) {
  eleventyConfig.amendLibrary('md', (md) => md.use(footnote));

  // The posts' pictures, beside them in the reference content, are served from one folder.
  eleventyConfig.addPassthroughCopy({ 'src/posts/pictures': 'notes/pictures' });
  eleventyConfig.addPassthroughCopy({ 'src/css': 'css' });
  eleventyConfig.addPreprocessor('pictures', 'md', (data, content) =>
    embeds(content.replace(/\]\((?:\.\.\/posts\/)?pictures\//g, '](/notes/pictures/'))
  );

  eleventyConfig.addFilter('readableDate', (date) => day.format(date));
  eleventyConfig.addFilter('isoDate', (date) => date.toISOString().slice(0, 10));
  eleventyConfig.addFilter('byline', byline);
  eleventyConfig.addFilter('slug', slug);
  eleventyConfig.addFilter('head', (list, n) => list.slice(0, n));

  const posts = (api) =>
    api
      .getFilteredByGlob('./src/posts/*.md')
      .filter((p) => isPublished(p.data))
      .sort((a, b) => b.date - a.date);
  eleventyConfig.addCollection('posts', posts);
  eleventyConfig.addCollection('topPages', (api) =>
    api
      .getFilteredByGlob('./src/pages/*.md')
      .filter((p) => !p.data.parent)
      .sort((a, b) => a.data.order - b.data.order)
  );
  eleventyConfig.addCollection('categories', (api) => {
    const names = [...new Set(posts(api).flatMap((p) => p.data.categories ?? []))].sort();
    return names.map((name) => ({ name, posts: posts(api).filter((p) => (p.data.categories ?? []).includes(name)) }));
  });
}

export const config = {
  dir: { input: 'src', includes: '_includes', output: '_site' },
  markdownTemplateEngine: false,
  htmlTemplateEngine: 'njk'
};
