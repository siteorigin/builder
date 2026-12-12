import { isPublished, slug } from '../site.mjs';

export default {
  layout: 'post.njk',
  eleventyComputed: {
    // A draft, private or scheduled post is not written at all.
    permalink: (data) => (isPublished(data) ? `/notes/${slug(data.slug)}/` : false)
  }
};
