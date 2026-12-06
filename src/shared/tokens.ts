/**
 * Token estimates, shared by the assistant (which keeps a run inside the model's window) and the composer (which says
 * when a message may not fit before it is sent), so both count the same way.
 */

/**
 * About four characters to a token. Chinese, Japanese and Korean characters are often a token each, so they count as
 * one: at a quarter, such text could slip past a window it overflows.
 */
const WIDE = /[⺀-鿿가-힯豈-﫿＀-￯]/g;
export const estimateTokens = (text: string) => {
  const wide = text.match(WIDE)?.length ?? 0;
  return Math.ceil((text.length - wide) / 4) + wide;
};

/**
 * A window smaller than this gets the small tool set and the focused instructions, whatever the model. A whole-site run's
 * general tools and instructions take about 80,000 tokens on their own (79,987 on the business starter's Home, measured
 * after apply_operations took in Matomo #3685 and Google Ads #3687, and the collection tools and code motion #3512 grew),
 * so a smaller window could not hold them beside a reply; from here they leave room for a short conversation and a full
 * reply.
 */
export const FOCUSED_WINDOW_TOKENS = 96_000;

/**
 * A native page run in a window this small (or smaller) gets the page tool's compact form (#3862): every section shares
 * one shape, its componentId named from the catalogue, rather than each section's own closed props, which take about
 * 7,500 tokens on the business starter and left no room for a reply in a 12,288-token window. read_component gives a
 * section's props when the model needs them; the page check still refuses a prop or variant the section does not have.
 */
export const COMPACT_PAGE_TOOL_WINDOW_TOKENS = 16_384;
