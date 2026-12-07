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
        'trip/index.md': dated(
          'Trip',
          'Before.\n{{<figure src="elephant.jpg" alt="Sunset" title="Evening" caption="Last light">}}\nAfter.\n\n{{< figure src=`elephant.jpg` >}}\n\n{{% figure src="elephant.jpg" alt="Again" %}}'
        ),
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
    expect(source.media).toEqual([
      { key: 'm1', ref: 'elephant.jpg', path: expect.stringMatching(/[/\\]trip[/\\]elephant\.jpg$/), stamp: expect.any(String) }
    ]);
    expect(post.notes).toEqual([]);
  });

  it('turns highlights into code, refs into links to their posts and embeds into links', async () => {
    const body = [
      'See [winter]({{< ref "posts/winter.md" >}}), [spring]({{< relref "spring" >}}), [old]({% post_url 2019-03-01-old %}), [linked]({% link _posts/winter.md %}) and [ref][w].',
      '',
      'Not by name: [plain](../docs/winter.md), [section]({{< ref "/blog/_index.md" >}}), [twin]({{< ref "twin.md" >}}), [same address]({{< ref "docs/spring.md" >}}) [as this](docs/spring.md).',
      '',
      '[w]: {{< ref "/winter" >}}',
      '',
      '{% highlight ruby linenos %}',
      'puts "a" && `b` ```',
      '```',
      'x = 1 &amp; 2',
      '{% endhighlight %} after it.',
      '',
      '{{< highlight go "opts= >}}" >}}fmt.Println("{% endhighlight %}"){{% /highlight %}}{{< /highlight >}}',
      '',
      '{{< youtube dQw4w9WgXcQ >}}',
      '',
      '{{< gist spf13 7896402 >}}'
    ].join('\n');
    const source = await readMarkdownFolder(
      mdFolder({
        'first.md': dated('First', body),
        'winter.md': dated('Winter', 'Cold.'),
        'spring/index.md': dated('Spring', 'Warm.'),
        '2019-03-01-old.md': dated('Old', 'Old.'),
        'a/twin.md': dated('Twin A', 'A.'),
        'b/twin.md': dated('Twin B', 'B.'),
        'blog.md': dated('Blog', 'Blog.')
      }),
      {}
    );
    const first = source.posts.find((p) => p.title === 'First')!;
    const links = first.body.flatMap((b) => ('spans' in b ? b.spans.filter((s) => s.link).map((s) => [s.text, s.link]) : []));
    expect(links).toEqual([
      ['winter', { type: 'entry', target: 'post:md:winter.md' }],
      ['spring', { type: 'entry', target: 'post:md:spring/index.md' }],
      ['old', { type: 'entry', target: 'post:md:2019-03-01-old.md' }],
      ['linked', { type: 'entry', target: 'post:md:winter.md' }],
      ['ref', { type: 'entry', target: 'post:md:winter.md' }],
      ['same address', { type: 'entry', target: 'post:md:spring/index.md' }],
      ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', { type: 'url', target: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }],
      ['https://gist.github.com/spf13/7896402', { type: 'url', target: 'https://gist.github.com/spf13/7896402' }]
    ]);
    expect(first.body.filter((b) => b.type === 'pre')).toEqual([
      { type: 'pre', spans: [{ text: 'puts "a" && `b` ```\n```\nx = 1 &amp; 2' }], lang: 'ruby' },
      { type: 'pre', spans: [{ text: 'fmt.Println("{% endhighlight %}"){{% /highlight %}}' }], lang: 'go' }
    ]);
    expect(first.body).toContainEqual({ type: 'p', spans: [{ text: 'after it.' }] });
    expect(first.body).toContainEqual({
      type: 'p',
      spans: [
        { text: 'Not by name: plain, section, twin, ' },
        { text: 'same address', link: { type: 'entry', target: 'post:md:spring/index.md' } },
        { text: ' as this.' }
      ]
    });
    expect(first.notes).toEqual([
      'Kept 2 embedded videos and posts as a link to them.',
      'Kept the words of 4 links whose address could not be kept.'
    ]);
  });

  it('removes and names the tags it can’t keep, keeping the words a pair wraps', async () => {
    const body = [
      '{{% notice warning %}}',
      'Mind the *gap*.',
      '{{% /notice %}}',
      '',
      '{{<youtube>}} {% include signup.html %} {{< param "x" >}} {{< param "y" >}}',
      '',
      '{% if site.comments %}Comments{% endif %} by {{ page.author }}, {{ name | upcase }} and {{ .Params.x }}.',
      '',
      '![pic]({{ site.baseurl }}/photo.jpg) [first]({{ "/first/" | relative_url }}) [again]({{ \'/first/\' | url }})',
      '',
      '- one {{< figure src="photo.jpg" alt="Map" caption="Our route" link="https://example.org/" >}}'
    ].join('\n');
    const source = await readMarkdownFolder(mdFolder({ 'first.md': dated('First', body), 'photo.jpg': 'jpg' }), {});
    const [post] = source.posts;
    expect(post.body).toEqual([
      { type: 'p', spans: [{ text: 'Mind the ' }, { text: 'gap', em: true }, { text: '.' }] },
      { type: 'p', spans: [{ text: 'Comments by , and {{ .Params.x }}.' }] },
      { type: 'image', assetId: 'm1', alt: 'pic' },
      {
        type: 'p',
        spans: [
          { text: 'first', link: { type: 'entry', target: 'post:md:first.md' } },
          { text: ' ' },
          { text: 'again', link: { type: 'entry', target: 'post:md:first.md' } }
        ]
      },
      { type: 'ul', items: [[{ text: 'one Map — Our route' }]] }
    ]);
    expect(source.media).toEqual([{ key: 'm1', ref: '/photo.jpg', path: expect.stringMatching(/photo\.jpg$/), stamp: expect.any(String) }]);
    expect(post.notes).toEqual([
      'Removed the template tags {{< notice >}}, {{< youtube >}}, {% include %}, {{< param >}}, {% if %}, {{ page.author }}, {{ name | upcase }}: the site’s generator filled them in, and an imported post can’t.',
      'Left out the picture “photo.jpg” of a figure inside a list, a quote, a table or a line of text, keeping its words: a post’s picture is a block of its own.',
      'Left out the link of a figure: a post’s picture links nowhere.'
    ]);
  });
});

describe('a Markdown post titled by its first heading', () => {
  it('reads the heading’s tags too', async () => {
    const source = await readMarkdownFolder(
      mdFolder({ 'trip.md': '# Trip {{<figure src="a.jpg">}} {% include credit.html %}\n\nText.' }),
      {}
    );
    const [post] = source.posts;
    expect(post.title).toBe('Trip');
    expect(post.notes[0]).toBe('Removed the template tag {% include %}: the site’s generator filled it in, and an imported post can’t.');
    expect(post.notes[1]).toContain('“a.jpg”');
    expect(post.body).toEqual([{ type: 'p', spans: [{ text: 'Text.' }] }]);
  });

  it('reads a heading of many spaces at once', async () => {
    const started = performance.now();
    const source = await readMarkdownFolder(mdFolder({ 'long.md': `# Title${' '.repeat(7000)}continued ##\n\nText.` }), {});
    expect(performance.now() - started).toBeLessThan(2000);
    expect(source.posts[0].title).toMatch(/^Title\s+continued$/);
    // An empty heading before a long run of blank lines is no heading, read once; a heading ends at any line break.
    const blank = await readMarkdownFolder(
      mdFolder({ 'blank.md': `#  ${'\n'.repeat(200_000)}Text.`, 'sep.md': '# Title\u2028Body words.' }),
      {}
    );
    expect(performance.now() - started).toBeLessThan(4000);
    expect(blank.posts.map((p) => p.title)).toEqual(['blank', 'Title']);
  });

  it('is titled by its name when its heading is only tags, and keeps its first paragraph', async () => {
    const source = await readMarkdownFolder(mdFolder({ 'trip-notes.md': '# {% include title.html %}\n\nThe opening paragraph.' }), {});
    expect([source.posts[0].title, source.posts[0].body]).toEqual([
      'trip notes',
      [{ type: 'p', spans: [{ text: 'The opening paragraph.' }] }]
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
      '- ~~~',
      '  {% include x %}',
      '  ~~~',
      '> ```',
      '> {{< ref "a.md" >}}',
      '> ```',
      'Use `{{< figure src="b.jpg" >}}` or {% raw %}`{{ page.title }}`{% endraw %}{% comment %}gone {% include y %}{% endcomment %}.',
      'Write {{</* figure src="c.jpg" */>}}, {{%/* note */%}} and \\{% include z %}.{{/* a comment */}}',
      '',
      'A paragraph ends the list.',
      '',
      '    {{< youtube abc >}}',
      '',
      '    {% include indented %}'
    ].join('\n');
    const read = readTemplates(md);
    expect(read.text.split('\n')).toEqual([
      ...md.split('\n').slice(0, 10),
      'Use `{{< figure src="b.jpg" >}}` or `{{ page.title }}`.',
      'Write {{\\< figure src="c.jpg" >}}, {{% note %}} and \\{% include z %}.',
      ...md.split('\n').slice(12)
    ]);
    expect(read.removed).toEqual([]);
    expect(read.embedLinks).toBe(0);
  });

  it('reads on past a fence in a quote once the quote ends, and in a list item’s indented lines', () => {
    const read = readTemplates('> ~~~\n> {% include kept %}\n\n{% include gone %}\n\n- item\n\n    {% include nested %}');
    expect(read.text).toBe('> ~~~\n> {% include kept %}\n\n\n\n- item\n\n    ');
    expect(read.removed).toEqual(['{% include %}']);
  });

  it('keeps braces that are no tag of the site’s in a post without Liquid', () => {
    const md = 'By {{ name }}, {{ .Params.x }} and {{ "a" | upcase }}; JSON {"a": {"b": 1}} and {{}}.';
    expect(readTemplates(md)).toMatchObject({ text: md, removed: [] });
    // Hugo's `{{%` is no Liquid, nor is Liquid shown in code; a site variable is the generator's either way.
    expect(
      readTemplates('{{% notice %}}\nBy {{ name }} for {{ site.title }}.\n{{% /notice %}}\n\n```\n{% include x %}\n```')
    ).toMatchObject({
      text: '\nBy {{ name }} for .\n\n\n```\n{% include x %}\n```',
      removed: ['{{< notice >}}', '{{ site.title }}']
    });
  });

  it('reads a post as Liquid by its tags outside code, a highlight read as code among them', () => {
    expect(readTemplates('Use `{% include x %}` literally. Keep {{ name }}.').text).toBe(
      'Use `{% include x %}` literally. Keep {{ name }}.'
    );
    expect(readTemplates('{`sample`% include menu %} and {{ name }}.').text).toBe('{`sample`% include menu %} and {{ name }}.');
    expect(readTemplates('{% highlight js %}\nx\n{% endhighlight %}\n\nBy {{ name }}.')).toMatchObject({
      text: '```js\nx\n```\n\nBy .',
      removed: ['{{ name }}']
    });
  });

  it('keeps reading one kind of highlight when another never closes', () => {
    expect(readTemplates('{{< highlight go >}}\n\n{{% highlight js %}}\nconst v = "<hr>";\n{{% /highlight %}}').text).toBe(
      '\n\n```js\nconst v = "<hr>";\n```'
    );
  });

  it('looks for a post’s file among the posts, never a page’s, and reads a path address filter', () => {
    const ref = (path: string) =>
      ({ 'winter.md': '../winter.md', 'release.v2.md': 'release.v2.md' })[path] ?? (path.endsWith('.html.md') ? null : 'wrong.md');
    expect(
      readTemplates(
        '[Help]({% link /help.html %}) [W]({{< ref "winter" >}}) [R]({{< ref "release.v2" >}}) [A]({{ "/a/" | absolute_url }})',
        ref
      ).text
    ).toBe('[Help](/help.html) [W](../winter.md) [R](release.v2.md) [A](/a/)');
  });

  it('takes a figure with words after it on its line, however far, for one in a line of text', () => {
    const read = readTemplates(`{{<figure src="a.jpg" alt="Diagram">}}${' '.repeat(300)}continues here`);
    expect(read.text).toBe(`Diagram${' '.repeat(300)}continues here`);
    expect(read.figuresLeftOut).toEqual(['a.jpg']);
  });

  it('leaves a list whole around a figure indented in it, and reads tags in a list item’s indented lines', () => {
    const read = readTemplates(
      '1. Start\n   {{< figure src="photo.jpg" alt="Diagram" >}}\n2. Next\n\n  - Item\n\n    {% include nested %}\n\n- Item\nlazy words\n\n    {% include lazy %}\n\n> ~~~liquid\n{% include menu %}\n> ~~~'
    );
    expect(read.text).toBe(
      '1. Start\n   Diagram\n2. Next\n\n  - Item\n\n    \n\n- Item\nlazy words\n\n    \n\n> ~~~liquid\n{% include menu %}\n> ~~~'
    );
    expect(read.figuresLeftOut).toEqual(['photo.jpg']);
    expect(read.removed).toEqual(['{% include %}']);
  });

  it('reads a post of many unclosed tags at once', () => {
    const started = performance.now();
    for (const md of [
      '{% highlight js %}\n'.repeat(16000),
      `{{< highlight${' '.repeat(100_000)}X`,
      '{{< '.repeat(100_000),
      '{{<"'.repeat(50_000),
      '`'.repeat(1) + ' x `` '.repeat(50_000),
      '{% raw %}'.repeat(50_000),
      `${'{{< figure src="a.jpg" >}}'.repeat(20_000)}`,
      `${'{% highlight js %}x{% endhighlight %}'.repeat(29_000)}${' '.repeat(1_000_000)}`,
      '{{< highlight go >}}\n'.repeat(16000),
      `{{<${' '.repeat(200)}\n`.repeat(5000)
    ])
      readTemplates(md);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('reads a tag over several lines, with its closing marks inside quotes, and leaves an unclosed one as written', () => {
    const read = readTemplates(
      '{{< figure\n  src="a.jpg"\n  caption="x >}} y"\n>}}\n\n{{< notice\n\nKeep this.\n\n{{<figure src="b.jpg">}}\n\nText {% endraw {{< \n\nKeep me. >}}'
    );
    expect(read.text).toBe(
      '\n<figure><img src="a.jpg" alt=""><figcaption>x &gt;}} y</figcaption></figure>\n\n\n{{< notice\n\nKeep this.\n\n\n<figure><img src="b.jpg" alt=""></figure>\n\n\nText {% endraw {{< \n\nKeep me. >}}'
    );
  });

  it('names an unclosed highlight and reads on', () => {
    const read = readTemplates('{% highlight js %}\nconst a = 1;\n\nMore {{< figure src="a.jpg" >}} text.');
    expect(read.text).toBe('\nconst a = 1;\n\nMore  text.');
    expect(read.removed).toEqual(['{% highlight %}']);
    expect(read.figuresLeftOut).toEqual(['a.jpg']);
  });
});
