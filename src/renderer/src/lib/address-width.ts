/** A full-width character (CJK, Hangul, full-width forms): about two `ch` wide, where most of an address's are one. */
const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}]/u;

/** About how many `ch` an address takes: the most room the bar keeps for it (SeoView.css), never more than it needs. */
export const addressCh = (address: string) => [...address].reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0);
