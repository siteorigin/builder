/** Hugo shortcodes and Liquid tags in imported Markdown posts (#2182). */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMarkdownFolder } from '../../src/main/posts-import/folder';
import { readTemplates } from '../../src/main/posts-import/templates';

const scratch = mkdtempSync(join(tmpdir(), 'so-templates-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function mdFolder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratch, 'mdf-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const dated = (title: string, body: string) => `---\ntitle: ${title}\ndate: 2024-01-01\n---\n${body}`;

describe('reading a Markdown post’s template tags', () => {
  it('turns a Hugo figure written without a space into its picture, never leaving braces behind', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'trip/index.md': dated('Trip', 'Before.\n{{<figure src="elephant.jpg" alt="Sunset" title="Evening" caption="Last light">}}\nAfter.\n\n{{< figure src="elephant.jpg" >}}\n\n{{% figure src="elephant.jpg" alt="Again" %}}'),
        'trip/elephant.jpg': 'jpg'
      }),
      {}
    );
    const [post] = source.posts;
    expect(post.body).toEqual([
      { type: 'p', spans: [{ text: 'Before.' }] },
      { type: 'image', assetId: 'm1', alt: 'Sunset', caption: 'Evening — Last light' },
      { type: 'p', spans: [{ text: 'After.' }] },
      { type: 'image', assetId: 'm1', alt: '' },
      { type: 'image', assetId: 'm1', alt: 'Again' }
    ]);
    expect(source.media).toEqual([expect.objectContaining({ key: 'm1', ref: 'elephant.jpg' })]);
    expect(post.notes).toEqual([]);
  });

  it('turns highlights into code, refs into links to their posts and embeds into links', async () => {
    const body = [
      'See [winter]({{< ref "posts/winter.md" >}}), [spring]({{< relref "spring" >}}), [old]({% post_url 2019-03-01-old %}) and [ref][w].',
      '',
      '[w]: {{< ref "/winter" >}}',
      '',
      '{% highlight ruby linenos %}',
      'puts "a" && `b` ```',
      '',
      'x = 1 &amp; 2',
      '{% endhighlight %}',
      '',
      '{{< highlight go "linenos=table" >}}fmt.Println(1){{< /highlight >}}',
      '',
      '{{< youtube dQw4w9WgXcQ >}}',
      '',
      '{{< gist spf13 7896402 >}}'
    ].join('\n');
    const source = await readMarkdownFolder(
      mdFolder({ 'first.md': dated('First', body), 'winter.md': dated('Winter', 'Cold.'), 'spring/index.md': dated('Spring', 'Warm.'), '2019-03-01-old.md': dated('Old', 'Old.') }),
      {}
    );
    const first = source.posts.find((p) => p.title === 'First')!;
    const links = first.body.flatMap((b) => ('spans' in b ? b.spans.filter((s) => s.link).map((s) => [s.text, s.link]) : []));
    expect(links).toEqual([
      ['winter', { type: 'entry', target: 'post:md:winter.md' }],
      ['spring', { type: 'entry', target: 'post:md:spring/index.md' }],
      ['old', { type: 'entry', target: 'post:md:2019-03-01-old.md' }],
      ['ref', { type: 'entry', target: 'post:md:winter.md' }],
      ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', { type: 'url', target: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }],
      ['https://gist.github.com/spf13/7896402', { type: 'url', target: 'https://gist.github.com/spf13/7896402' }]
    ]);
    expect(first.body.filter((b) => b.type === 'pre')).toEqual([
      { type: 'pre', spans: [{ text: 'puts "a" && `b` ```\n\nx = 1 &amp; 2' }], lang: 'ruby' },
      { type: 'pre', spans: [{ text: 'fmt.Println(1)' }], lang: 'go' }
    ]);
    expect(first.notes).toEqual(['Kept 2 embedded videos and posts as a link to them.']);
  });

  it('removes and names the tags it can’t keep, keeping the words a pair wraps', async () => {
    const body = [
      '{{% notice warning %}}',
      'Mind the *gap*.',
      '{{% /notice %}}',
      '',
      '{{<youtube>}} {% include signup.html %} {{< param "x" >}} {{< param "y" >}}',
      '',
      '{% if site.comments %}Comments{% endif %} by {{ page.author }}, {{ name }} and {{ .Params.x }}.',
      '',
      '![pic]({{ site.baseurl }}/photo.jpg) [home]({{ "/" | relative_url }})',
      '',
      '- one {{< figure src="photo.jpg" alt="Map" caption="Our route" link="https://example.org/" >}}'
    ].join('\n');
    const source = await readMarkdownFolder(mdFolder({ 'first.md': dated('First', body), 'photo.jpg': 'jpg' }), {});
    const [post] = source.posts;
    expect(post.body).toEqual([
      { type: 'p', spans: [{ text: 'Mind the ' }, { text: 'gap', em: true }, { text: '.' }] },
      { type: 'p', spans: [{ text: 'Comments by , {{ name }} and {{ .Params.x }}.' }] },
      expect.objectContaining({ type: 'image', alt: 'pic' }),
      { type: 'p', spans: [{ text: 'home' }] },
      { type: 'ul', items: [[{ text: 'one Map — Our route' }]] }
    ]);
    expect(post.notes.slice(0, 3)).toEqual([
      'Removed the template tags {{< notice >}}, {{< youtube >}}, {% include %}, {{< param >}}, {% if %}, {{ page.author }}: the site’s generator filled them in, and an imported post can’t.',
      'Left out the picture “photo.jpg” of a figure inside a list, a quote, a table or a line of text, keeping its words: a post’s picture is a block of its own.',
      'Left out the link of a figure: a post’s picture links nowhere.'
    ]);
  });
});

describe('readTemplates', () => {
  it('leaves code as written: fences in lists and quotes, code spans, raw text and escaped shortcodes', () => {
    const md = [
      '```md',
      '> ```',
      '{{<figure src="a.jpg">}}',
      '```',
      '- item',
      '  ~~~',
      '  {% include x %}',
      '  ~~~',
      '> ```',
      '> {{< ref "a.md" >}}',
      '> ```',
      'Use `{{< figure src="b.jpg" >}}` or {% raw %}{{ page.title }}{% endraw %}{% comment %}gone {% include y %}{% endcomment %}.',
      'Write {{</* figure src="c.jpg" */>}} and {{%/* note */%}}.{{/* a comment */}}'
    ].join('\n');
    const read = readTemplates(md);
    expect(read.text.split('\n')).toEqual([...md.split('\n').slice(0, 11), 'Use `{{< figure src="b.jpg" >}}` or {{ page.title }}.', 'Write {{&lt; figure src="c.jpg" &gt;}} and {{% note %}}.']);
    expect(read.removed).toEqual([]);
  });

  it('reads a tag over several lines, with its closing marks inside quotes, and leaves an unclosed one as written', () => {
    const read = readTemplates('{{< figure\n  src="a.jpg"\n  caption="x >}} y"\n>}}\n\n{{< figure src="b.jpg"\n\nText {% endraw');
    expect(read.text).toBe('\n<figure><img src="a.jpg" alt=""><figcaption>x &gt;}} y</figcaption></figure>\n\n\n{{< figure src="b.jpg"\n\nText {% endraw');
  });

  it('names an unclosed highlight and reads on', () => {
    const read = readTemplates('{% highlight js %}\nconst a = 1;\n\nMore {{< figure src="a.jpg" >}} text.');
    expect(read.text).toBe('\nconst a = 1;\n\nMore  text.');
    expect(read.removed).toEqual(['{% highlight %}']);
    expect(read.figuresLeftOut).toEqual(['a.jpg']);
  });
});
