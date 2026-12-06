/** A fenced code block in an AI reply offers Copy (#2009): the button names the block and the code is shown without its fences. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const CHAT_PATH = '../../src/renderer/src/panels/Chat';
let Md: (props: { text: string }) => ReturnType<typeof createElement>;
beforeAll(async () => {
  ({ Md } = (await import(/* @vite-ignore */ CHAT_PATH)) as { Md: typeof Md });
});

const html = (text: string) => renderToStaticMarkup(createElement(Md, { text }));

describe('Md code blocks', () => {
  it('gives every fenced block its own Copy button, with the status region for screen readers', () => {
    const out = html('Add this record:\n\n```\nA 192.0.2.1\n```\n\nThen this:\n\n```txt\nTXT hello\n```');
    expect(out.match(/aria-label="Copy code block"/g)).toHaveLength(2);
    expect(out.match(/role="status"/g)).toHaveLength(2);
    expect(out).toContain('A 192.0.2.1');
    expect(out).not.toContain('```');
  });

  it('leaves text with no code block without a Copy button', () => {
    expect(html('Just words.\n\n- one\n- two')).not.toContain('Copy');
  });
});

describe('Md line breaks (#2849)', () => {
  it('renders <br> variants in Markdown table cells as line breaks while keeping code, escapes and other HTML literal', () => {
    const reply = [
      '| Column<br>One | Notes |',
      '| --- | --- |',
      '| Hours | Saturday by appointment.<br>School visits need booking. |',
      '| Banner | en-hero.png<br/>“Studio banner.”<br />Updated<BR />today |',
      '| Spaced | First <br> Second |',
      '| Code & HTML | Use `<br>` or \\<br>, never <b>raw</b> or <br title="A<br>B"> or <img alt="<br>"> or <!-- <br> --> |'
    ].join('\n');
    const out = html(reply);
    expect(out).toContain('<th>Column<br/>One</th>');
    expect(out).toContain('<td>Saturday by appointment.<br/>School visits need booking.</td>');
    expect(out).toContain('<td>en-hero.png<br/>“Studio banner.”<br/>Updated<br/>today</td>');
    expect(out).toContain('<td>First <br/> Second</td>');
    expect(out).toContain(
      '<td>Use <code class="whole">&lt;br&gt;</code> or &lt;br&gt;, never &lt;b&gt;raw&lt;/b&gt; or &lt;br title=&quot;A&lt;br&gt;B&quot;&gt; or &lt;img alt=&quot;&lt;br&gt;&quot;&gt; or &lt;!-- &lt;br&gt; --&gt;</td>'
    );
    expect(out).not.toContain('<b>');
  });

  it('renders nested breaks inside links, emphasis, single paragraphs, headings, lists and quotes', () => {
    const single = html('**[Line 1<br>Line 2](https://example.com)**');
    expect(single).toContain(
      '<span class="md"><strong><a class="md-link" href="https://example.com/" draggable="false">Line 1<br/>Line 2</a></strong></span>'
    );
    const blocks = html('## Lead<br>Title\n\n- Item<br>one\n\n> Quoted<br>line');
    expect(blocks).toContain('<p class="md-lead">Lead<br/>Title</p>');
    expect(blocks).toContain('<li>Item<br/>one</li>');
    expect(blocks).toContain('<blockquote><p>Quoted<br/>line</p></blockquote>');
  });

  it('keeps <br> literal inside fenced code and folds a single following newline in paragraphs', () => {
    const out = html('First<br>\nSecond\n\n```html\n<br>\n```');
    expect(out).toContain('<p>First<br/>Second</p>');
    expect(out).toContain('<pre class="md-code"><code>&lt;br&gt;</code></pre>');
  });
});
