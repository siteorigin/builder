import { describe, expect, it } from 'vitest';
import { EMPTY_SHA256, canonicalQuery, encodeKeyPath, signS3Request } from '../../src/main/media-hosts/sigv4';

// AWS's published examples for header-signed S3 requests (Signature Version 4, "Examples: Signature Calculations").
const credentials = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const now = new Date('2013-05-24T00:00:00Z');

describe('S3 Signature Version 4', () => {
  it('signs AWS’s GET Object example', () => {
    const { headers } = signS3Request({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      headers: { Range: 'bytes=0-9' },
      payloadHash: EMPTY_SHA256,
      region: 'us-east-1',
      credentials,
      now
    });
    expect(headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
    );
    expect(headers['x-amz-date']).toBe('20130524T000000Z');
  });

  it('signs AWS’s GET Bucket (List Objects) example, with its query sorted', () => {
    const { headers, query } = signS3Request({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/',
      query: [
        ['prefix', 'J'],
        ['max-keys', '2']
      ],
      payloadHash: EMPTY_SHA256,
      region: 'us-east-1',
      credentials,
      now
    });
    expect(query).toBe('max-keys=2&prefix=J');
    expect(headers.authorization).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
  });

  it('encodes keys segment by segment, and query values fully', () => {
    expect(encodeKeyPath('photos/summer trip/a+b(1).jpg')).toBe('photos/summer%20trip/a%2Bb%281%29.jpg');
    expect(encodeKeyPath('ünï/x')).toBe('%C3%BCn%C3%AF/x');
    expect(
      canonicalQuery([
        ['prefix', 'a b/c'],
        ['delimiter', '/']
      ])
    ).toBe('delimiter=%2F&prefix=a%20b%2Fc');
  });
});
