// Extracts a curated subset of Lucide icons (ISC licence), and the brand marks in icon-brands.mjs (Simple Icons, CC0),
// into static website icon data. Run from the repository root: node scripts/extract-icons.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { BRAND_PATHS } from './icon-brands.mjs';
const names = ['arrow-right','arrow-left','arrow-up','arrow-down','arrow-up-right','chevron-right','chevron-left','chevron-up','chevron-down','external-link','link','download','upload','share-2','search','funnel','settings','refresh-cw','log-in','log-out','power','ban','info','circle-question-mark','circle-exclamation-point','triangle-exclamation-point','check','circle-check','square-check','list-checks','badge-check','circle','circle-dot','star','star-half','heart','thumbs-up','thumbs-down','sparkles','sparkle','quote','plus','minus','x','menu','layers','layout-grid','grid-3x3','list','briefcase','chart-line','chart-bar','chart-pie','trending-up','target','lightbulb','rocket','compass','award','trophy','medal','crown','shield-check','shield','lock','lock-open','key','zap','handshake','heart-handshake','presentation','calculator','scale','gavel','landmark','file-text','clipboard-list','clipboard-check','id-card','megaphone','newspaper','percent','badge-percent','shopping-cart','shopping-bag','store','tag','tags','credit-card','wallet','banknote','coins','piggy-bank','receipt','dollar-sign','euro','pound-sterling','ticket','gift','package','package-check','box','warehouse','factory','forklift','truck','phone','phone-call','headset','mail','mail-open','send','at-sign','inbox','message-circle','message-square','messages-square','contact','map-pin','map','navigation','route','globe','earth','clock','alarm-clock','hourglass','timer','history','calendar','calendar-check','calendar-days','users','user','users-round','circle-user','user-check','user-plus','house','building','building-2','hotel','castle','church','school','hospital','flag','bell','bookmark','accessibility','life-buoy','hammer','wrench','drill','hard-hat','shovel','axe','paint-roller','paintbrush','brush','spray-can','brush-cleaning','palette','pen-tool','pencil','ruler','scissors','plug','battery-charging','solar-panel','door-open','lamp','armchair','sofa','bed','bath','shower-head','camera','image','printer','code','laptop','monitor','smartphone','tablet','watch','wifi','cloud','database','server','cpu','bot','keyboard','mouse-pointer-click','mic','video','film','clapperboard','play','headphones','radio','tv','music','guitar','piano','drum','gamepad-2','puzzle','dices','book','book-open','notebook-pen','library','languages','type','coffee','utensils','chef-hat','pizza','cake','cookie','croissant','wine','beer','cup-soda','ice-cream-cone','apple','carrot','soup','sandwich','salad','fish','egg','stethoscope','heart-pulse','activity','pill','syringe','brain','eye','ear','smile','baby','dumbbell','bike','footprints','hand-heart','hand-helping','graduation-cap','car','bus','plane','train-front','ship','sailboat','fuel','ambulance','mountain','waves','tent','flame','snowflake','droplet','umbrella','thermometer','wind','cloud-sun','sun','moon','leaf','sprout','flower','flower-2','trees','tree-pine','tree-deciduous','clover','recycle','dog','cat','paw-print','bird','bone','shirt','glasses','gem','diamond','ribbon','party-popper'];

// Lucide 1.x no longer ships brand icons. The brands' own single-colour marks come from Simple Icons (CC0), filled and
// inset to Lucide's 20px live area so a row of marks sits with the outline icons around it.
const BRANDS = Object.fromEntries(
  Object.entries(BRAND_PATHS).map(([k, d]) => [k, [['path', { d, fill: 'currentColor', stroke: 'none', transform: 'translate(2 2) scale(0.8333)' }]]])
);

function load(n) {
  let src = readFileSync(`node_modules/lucide-react/dist/esm/icons/${n}.mjs`, 'utf8');
  // Renamed icons are re-exports of their new name.
  const alias = src.match(/export \{ default \} from '\.\/([a-z0-9-]+)\.mjs'/);
  if (alias) src = readFileSync(`node_modules/lucide-react/dist/esm/icons/${alias[1]}.mjs`, 'utf8');
  return src;
}

const out = {};
const failed = [];
for (const n of names) {
  let src;
  try { src = load(n); } catch { failed.push(`missing ${n}`); continue; }
  const m = src.match(/const __iconData = (\{[\s\S]*?\});\n/);
  if (!m) { failed.push(`unparsed ${n}`); continue; }
  const node = Function(`return ${m[1]}`)().node;
  out[n] = node.map(([tag, attrs]) => { const { key, ...rest } = attrs; return [tag, rest]; });
}
// Never overwrite the catalogue with a partial set.
if (failed.length) {
  console.error(failed.join('\n'));
  process.exit(1);
}
for (const k of Object.keys(BRANDS)) if (Object.hasOwn(out, k)) failed.push(`brand ${k} shadows an icon`);
if (failed.length) {
  console.error(failed.join('\n'));
  process.exit(1);
}
Object.assign(out, BRANDS);
writeFileSync('src/shared/icons.ts', `/* Icon data from Lucide (https://lucide.dev), ISC licence, Copyright (c) Lucide contributors; brand marks from Simple Icons (https://simpleicons.org), CC0 1.0. */\nexport type IconElement = [string, Record<string, string | number>];\nexport const ICONS: Record<string, IconElement[]> = ${JSON.stringify(out)};\n`);
console.log(Object.keys(out).length, 'icons');
