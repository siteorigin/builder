import { describe, expect, it } from 'vitest';
import { figmaNodesUrl, parseFigmaLink } from '@shared/figma-link';

// A Figma frame's link, read for Insert's Import from Figma (#5378): the file key and node ID from every shape of link
// Figma gives, and a plain refusal for anything else.
const KEY = 'AbCdEf1234567890xyzQRS';
const read = (text: string) => {
  const r = parseFigmaLink(text);
  return r.ok ? r.link : r.message;
};

describe('parseFigmaLink', () => {
  it.each([
    [`https://www.figma.com/design/${KEY}/Landing-page?node-id=12-345&t=abc-0`, '12:345'],
    [`https://www.figma.com/file/${KEY}/Landing-page?node-id=12%3A345`, '12:345'],
    [`https://figma.com/design/${KEY}/Landing?node-id=1-2`, '1:2'],
    [`https://www.figma.com/proto/${KEY}/Landing?node-id=1-2&starting-point-node-id=1%3A2&scaling=min-zoom`, '1:2'],
    [`https://www.figma.com/board/${KEY}/Ideas?node-id=0-1`, '0:1'],
    [`https://www.figma.com/slides/${KEY}/Deck?node-id=3-4`, '3:4'],
    [`https://www.figma.com/design/${KEY}?node-id=1-2`, '1:2'],
    [`www.figma.com/design/${KEY}/Landing?node-id=1-2`, '1:2'],
    [`  figma.com/design/${KEY}/Landing?node-id=1-2  `, '1:2'],
    [`https://embed.figma.com/design/${KEY}/Landing?node-id=5-6&embed-host=share`, '5:6'],
    [`https://www.figma.com/design/${KEY}/Landing?node-id=I1-2%3B3-4`, 'I1:2;3:4']
  ])('reads %s', (link, nodeId) => {
    expect(read(link)).toEqual({ fileKey: KEY, nodeId });
  });

  it('reads a branch with its own key', () => {
    expect(read(`https://www.figma.com/design/${KEY}/branch/BrAnCh1234567890/Landing?node-id=7-8`)).toEqual({
      fileKey: 'BrAnCh1234567890',
      nodeId: '7:8'
    });
  });

  it('reads the link an older embed holds, once', () => {
    const inner = `https://www.figma.com/file/${KEY}/Landing?node-id=9%3A10`;
    expect(read(`https://www.figma.com/embed?embed_host=share&url=${encodeURIComponent(inner)}`)).toEqual({ fileKey: KEY, nodeId: '9:10' });
    const nested = `https://www.figma.com/embed?url=${encodeURIComponent(inner)}`;
    expect(read(`https://www.figma.com/embed?url=${encodeURIComponent(nested)}`)).toMatch(/isn’t a link to a Figma frame/);
  });

  it('says to copy a frame’s link when the link is to the whole file', () => {
    expect(read(`https://www.figma.com/design/${KEY}/Landing`)).toMatch(
      /^That link is to the whole file, not a frame\. In Figma, right-click/
    );
    expect(read(`https://www.figma.com/design/${KEY}/Landing?node-id=`)).toMatch(/whole file/);
  });

  it.each([
    '',
    '   ',
    'not a link',
    'https://example.com/design/AbCdEf1234567890/x?node-id=1-2',
    'https://figma.com.example.com/design/AbCdEf1234567890/x?node-id=1-2',
    `https://www.figma.com/community/file/${KEY}/x?node-id=1-2`,
    `https://www.figma.com/design/bad_key!/x?node-id=1-2`,
    `ftp://www.figma.com/design/${KEY}/x?node-id=1-2`,
    `http://www.figma.com/design/${KEY}/x?node-id=1-2`,
    `https://www.figma.com:8443/design/${KEY}/x?node-id=1-2`,
    `https://user:pass@www.figma.com/design/${KEY}/x?node-id=1-2`,
    `https://www.figma.com/design/${KEY}/x?node-id=${'1'.repeat(3000)}-2`
  ])('refuses %j', (link) => {
    expect(parseFigmaLink(link).ok).toBe(false);
  });

  it.each(['abc', '1-2-3', '1:2;3', 'I1-2;x-4', '-1-2'])('refuses the node ID %j', (id) => {
    expect(read(`https://www.figma.com/design/${KEY}/x?node-id=${encodeURIComponent(id)}`)).toMatch(/doesn’t name a frame Figma can find/);
  });

  it('refuses a link naming more than one frame', () => {
    expect(read(`https://www.figma.com/design/${KEY}/x?node-id=1-2&node-id=3-4`)).toMatch(/more than one frame/);
    expect(read(`https://www.figma.com/design/${KEY}/x?node-id=1-2,3-4`)).toMatch(/doesn’t name a frame/);
  });

  it('asks for the link when the field is empty', () => {
    expect(read('')).toMatch(/^Paste the link to a frame\./);
  });
});

describe('figmaNodesUrl', () => {
  it('asks the API for the one node, its ID encoded', () => {
    expect(figmaNodesUrl({ fileKey: KEY, nodeId: 'I1:2;3:4' })).toBe(`https://api.figma.com/v1/files/${KEY}/nodes?ids=I1%3A2%3B3%3A4`);
  });
});
