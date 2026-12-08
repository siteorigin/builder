import { memo, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactNode } from 'react';
import { streamedBlocks, textSpans, type StreamedText, type TextBlock, type TextSpan } from '../../lib/model-text';
import { perfCount } from '../../lib/perf';
import { externalLink } from '@shared/links';
import { confirmOpenExternal } from '../../lib/open-external';
import { Tooltip } from '../../components/Tooltip';
import { CopyText } from '../../components/CopyText';

/**
 * A link in model text: its words, with the address it goes to on hover. It never navigates the editor and can't be
 * dragged out; a click (also a middle click) shows the address in the confirmation, and the page opens from there.
 */
function MdLink({ href, children }: { href: string; children: ReactNode }) {
  const open = (e: MouseEvent) => {
    e.preventDefault();
    const link = externalLink(href);
    if (link) confirmOpenExternal(link);
  };
  return (
    // Not draggable: a link dropped on a browser would open there without the confirmation.
    <Tooltip label={children === href ? undefined : href}>
      <a
        className="md-link"
        href={href}
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onClick={open}
        onAuxClick={(e) => e.button === 1 && open(e)}
      >
        {children}
      </a>
    </Tooltip>
  );
}

/** The spans of a line of model text: bold, italic, struck through, code, line breaks and links, all as plain React elements. */
function Spans({ spans }: { spans: TextSpan[] }) {
  return (
    <>
      {spans.map((s, i) => {
        if (typeof s === 'string') return s;
        if (s.kind === 'br') return <br key={i} />;
        // A short name (a file, a class, a value) never breaks inside itself: it moves to the next line whole, with the
        // punctuation that touches it. Only a token too long for the column wraps.
        if (s.kind === 'code')
          return (
            <code key={i} className={s.text.length <= 28 ? 'whole' : undefined}>
              {s.text}
            </code>
          );
        if (s.kind === 'link')
          return (
            <MdLink key={i} href={s.href}>
              <Spans spans={s.spans} />
            </MdLink>
          );
        const Tag = s.kind;
        return (
          <Tag key={i}>
            <Spans spans={s.spans} />
          </Tag>
        );
      })}
    </>
  );
}

/** Minimal, safe inline formatting for model text (textSpans): never HTML, and only web pages as links. */
function Inline({ text }: { text: string }) {
  return <Spans spans={textSpans(text)} />;
}

/**
 * One block of model text. Blocks a streaming reply has finished keep their object from one read to the next
 * (streamedBlocks), so only the block still coming in renders again.
 */
const Block = memo(function MdBlock({ block: b }: { block: TextBlock }) {
  perfCount('chat.textBlockRenders');
  switch (b.kind) {
    case 'code': {
      const code = b.lines.join('\n');
      return (
        <div className="md-code-block">
          {/* A fence still opening has nothing to copy yet. */}
          {code && <CopyText text={code} what="code block" className="md-copy" />}
          <pre className="md-code">
            <code>{code}</code>
          </pre>
        </div>
      );
    }
    case 'ul':
    case 'ol': {
      const List = b.kind;
      return (
        <List start={b.kind === 'ol' ? b.start : undefined}>
          {b.items.map((item, i) => (
            <li key={i}>
              <Inline text={item.lines.join('\n')} />
              {item.blocks.map((inner, j) => (
                <Block key={j} block={inner} />
              ))}
            </li>
          ))}
        </List>
      );
    }
    case 'quote':
      return (
        <blockquote>
          {b.blocks.map((inner, i) => (
            <Block key={i} block={inner} />
          ))}
        </blockquote>
      );
    case 'table':
      return (
        <div className="md-table">
          <table>
            <thead>
              <tr>
                {b.head.map((cell, i) => (
                  <th key={i}>
                    <Inline text={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>
                      <Inline text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'hr':
      return <hr />;
    default:
      return (
        <p className={b.kind === 'lead' ? 'md-lead' : undefined}>
          <Inline text={b.lines.join('\n')} />
        </p>
      );
  }
});

/**
 * Model text as the reader expects it (textBlocks). One paragraph stays inline, so a short reply is a plain line of text.
 * While a reply streams in, the blocks it has finished are kept and only the text after them is read again.
 */
export function Md({ text }: { text: string }) {
  // The last read the screen shows. It is kept only once React commits it, so a render React drops never moves it on.
  const read = useRef<StreamedText | undefined>(undefined);
  const now = useMemo(() => {
    const next = streamedBlocks(text, read.current);
    // Counted only when the text is read from its start: a streaming reply reads its finished blocks once.
    if (!next.readFrom) perfCount('chat.textParses');
    perfCount('chat.textParsedChars', text.length - next.readFrom);
    return next;
  }, [text]);
  useLayoutEffect(() => {
    read.current = now;
  }, [now]);
  const shown = now.blocks;
  const [first] = shown;
  if (shown.length <= 1 && (!first || first.kind === 'p'))
    return (
      <span className="md">
        <Inline text={first?.lines.join('\n') ?? ''} />
      </span>
    );
  return (
    <div className="md">
      {shown.map((b, i) => (
        <Block key={i} block={b} />
      ))}
    </div>
  );
}
