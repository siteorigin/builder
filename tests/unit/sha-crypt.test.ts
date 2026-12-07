/**
 * SHA-512 crypt (#3711), as a password-protected DupArchive's header keeps its password: checked against the spec's own
 * test vectors, and held to a number of rounds that can't stall the reader.
 */
import { describe, expect, it } from 'vitest';
import { MAX_ROUNDS, isShaCrypt, shaCrypt, shaCryptMatches } from '../../src/main/sha-crypt';

/** From Ulrich Drepper's "Unix crypt using SHA-256 and SHA-512", the SHA-512 vectors. */
const VECTORS: Array<[salt: string, password: string, hash: string]> = [
  ['saltstring', 'Hello world!', '$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1'],
  [
    'rounds=10000$saltstringsaltstring',
    'Hello world!',
    '$6$rounds=10000$saltstringsaltst$OW1/O6BYHV6BcXZu8QVeXbDWra3Oeqh0sbHbbMCVNSnCM/UrjmM0Dp8vOuZeHBy/YTBmSK6H9qs/y3RnOaw5v.'
  ],
  [
    'rounds=5000$toolongsaltstring',
    'This is just a test',
    '$6$rounds=5000$toolongsaltstrin$lQ8jolhgVRVhY4b5pZKaysCLi0QBxGoNeKQzQ3glMhwllF7oGDZxUhx1yxdYcz/e1JSbq3y6JMxxl8audkUEm0'
  ],
  [
    'rounds=1400$anotherlongsaltstring',
    'a very much longer text to encrypt.  This one even stretches over morethan one line.',
    '$6$rounds=1400$anotherlongsalts$POfYwTEok97VWcjxIiSOjiykti.o/pQs.wPvMxQ6Fm7I6IoYN3CmLs66x9t0oSwbtEW7o7UmJEiDwGqd8p4ur1'
  ],
  [
    'rounds=10$roundstoolow',
    'the minimum number is still observed',
    '$6$rounds=1000$roundstoolow$kUMsbe306n21p9R.FRkW3IGn.S9NPN0x50YhH1xhLsPuWGsUSklZt58jaTfF4ZEQpyUNGc0dqbpBYYBaHHrsX.'
  ]
];

describe('SHA-512 crypt', () => {
  it('matches the spec’s vectors, and no other password', async () => {
    for (const [, password, hash] of VECTORS) {
      expect(await shaCryptMatches(password, hash)).toBe(true);
      expect(await shaCryptMatches(`${password}x`, hash)).toBe(false);
      expect(await shaCryptMatches('', hash)).toBe(false);
    }
  });

  it('makes the hash crypt() makes, as Duplicator asks for one', async () => {
    expect(shaCrypt('Hello world!', 'saltstringsaltstring', 10000)).toBe(VECTORS[1][2]);
    // Fewer rounds than the least are the least.
    expect(shaCrypt('the minimum number is still observed', 'roundstoolow', 10)).toBe(VECTORS[4][2]);
    const made = shaCrypt('pässwörd ✓', 'abcdefghijklmnop', 50000);
    expect(made).toMatch(/^\$6\$rounds=50000\$abcdefghijklmnop\$[./0-9A-Za-z]{86}$/);
    expect(await shaCryptMatches('pässwörd ✓', made)).toBe(true);
    expect(await shaCryptMatches('passwort ✓', made)).toBe(false);
  });

  it('checks no hash of another scheme, a damaged one, or one naming too many rounds', async () => {
    const good = VECTORS[0][2];
    expect(MAX_ROUNDS).toBe(5_000_000);
    for (const bad of [
      good.replace('$6$', '$5$'),
      good.slice(0, -1),
      `${good}x`,
      '$1$salt$hash',
      '',
      `$6$rounds=5000001$salt$${good.slice(-86)}`,
      '$6$rounds=99999999999$salt$' + good.slice(-86)
    ]) {
      expect(isShaCrypt(bad)).toBe(false);
      expect(await shaCryptMatches('Hello world!', bad)).toBe(false);
    }
    expect(isShaCrypt(good)).toBe(true);
  });

  it('gives way to other work while it checks a password, rather than holding the process for every round', async () => {
    const hash = shaCrypt('correct horse', 'abcdefghijklmnop', 50000);
    let turns = 0;
    const ticking = setInterval(() => turns++, 0);
    try {
      expect(await shaCryptMatches('correct horse', hash)).toBe(true);
    } finally {
      clearInterval(ticking);
    }
    // It gave way at every few thousand rounds of its 50,000, not once.
    expect(turns).toBeGreaterThanOrEqual(3);
  });
});
