/**
 * Whether a request asks for distinct design directions to choose between (#5179): "three visual directions for this
 * architecture studio", "some design ideas for the homepage", "a few different looks", "what could the site look
 * like?". Only then is propose_design_directions offered, so an ordinary request keeps its room and a small model never
 * meets its schema. A word that only might mean it offers it too: the tool changes nothing, and its description says
 * when to use it. "Ideas" or "options" alone are not enough ("ideas for blog posts", "the menu's options").
 */
const KINDS =
  '(?:directions?|ideas?|options?|concepts?|routes?|approaches|alternatives|treatments?|explorations?|takes|looks|styles|moods?|vibes?)';
const ASKS: readonly RegExp[] = [
  // "three visual directions", "design ideas", "style options", "a few creative concepts", "look and feel options"
  new RegExp(
    `\\b(?:design|visual|style|stylistic|creative|art|aesthetic|branding|brand|look[\\s-]+and[\\s-]+feel|colou?r\\s+and\\s+type|typographic)\\s+${KINDS}\\b`,
    'i'
  ),
  // "directions for the look of the site", "ideas for the homepage's design", "options for a redesign"
  /\b(?:directions?|ideas?|options?|concepts?|alternatives|approaches)\s+(?:for|on)\s+(?:(?:the|a|an|its|my|our|this|their|how)\s+)?(?:(?:site|website|homepage|home\s+page|page)(?:['’]s)?\s+)?(?:look|looks|design|style|styling|aesthetic|visuals?|visual\s+identity|branding|brand|feel|redesign|art\s+direction)\b/i,
  // "a moodboard", "art direction"
  /\b(?:mood\s?boards?|art\s+direction)\b/i,
  // "three homepage redesign options", "a few redesign ideas", "redesign concepts for the site"
  /\bre-?designs?\s+(?:directions?|ideas?|options?|concepts?|proposals?|alternatives|approaches)\b/i,
  // "What could the homepage look like?"
  /\bwhat\s+(?:could|might|would|should|can)\b.{0,60}\blook\s+like\b/i,
  // "two different looks", "a few distinct styles", "contrasting aesthetics"
  /\b(?:different|distinct|alternative|contrasting|several|a\s+few|two|three|2|3)\s+(?:(?:visual|design|creative)\s+)?(?:looks|styles|directions|aesthetics|vibes|moods|concepts)\b/i
];

export function asksForDirections(text: unknown): boolean {
  return typeof text === 'string' && ASKS.some((r) => r.test(text));
}
