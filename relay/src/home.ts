import { escapeHtml, STATUS_TOKENS } from '../../src/shared/status-page';

/**
 * The relay's home page: what a browser is shown at the root of the relay's own host (siteorigin.link). Nobody is sent
 * here on purpose, so it answers the reasons people arrive: an invite link cut short or typed from memory, the
 * address seen in a browser's history, a DNS, firewall or security log, or as the Origin of requests to someone's own
 * site, a check on whether a link is safe, and a report of one being misused. It says what the relay is and what it
 * keeps, and points to the app.
 *
 * One self-contained document in the relay's own look (the viewer's tokens, src/shared/status-page.ts): an inline
 * stylesheet, the app's mark from the relay's own host, and no script, font or anything else.
 */

const SITEORIGIN = 'https://siteorigin.com/';
const CONTACT = 'https://siteorigin.com/contact/';
const SOURCE = 'https://github.com/siteorigin/builder/tree/develop/relay';


/** A Lucide-style stroke icon at `size` px, as the status pages draw theirs. */
const svg = (paths: string, size = 16) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const LINK = "<path d='M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71'/><path d='M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'/>";
const SHIELD = "<path d='M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'/><path d='m9 12 2 2 4-4'/>";
const SEARCH = "<circle cx='11' cy='11' r='8'/><path d='m21 21-4.3-4.3'/>";

/** The page for the relay at `origin` (`https://siteorigin.link`), its mark loaded from `mark` on that host. */
export function homePageHtml(origin: string, mark: string): string {
  const host = escapeHtml(new URL(origin).host);
  const markImg = (size: number) => `<img src="${escapeHtml(mark)}" alt="" width="${size}" height="${size}">`;
  // How a session goes, drawn as the four things a person sees: each step's picture is a small, simplified piece of
  // the real screen, made from the page's own tokens so it follows the theme.
  const steps = [
    {
      title: 'Start a session',
      text: 'A designer working on a website in SiteOrigin Builder goes live.',
      art: `<div class="art-app">${markImg(18)}<span class="art-bar"></span><span class="art-chip"><span class="dot"></span>Go live</span></div>`
    },
    {
      title: 'Share the link',
      text: 'The app makes a private invite link, and they send it to you.',
      art: `<div class="art-link">${svg(LINK, 14)}<span><span class="art-host">${host}</span>/s/7Gk2…</span></div>`
    },
    {
      title: 'Ask to join',
      text: 'You open it and give your name. The designer chooses who to let in.',
      art: `<div class="art-join"><span class="art-field">Ann Lee</span><span class="art-btn">Ask to join</span></div>`
    },
    {
      title: 'Watch it live',
      text: 'You see the site change as they work, until the session ends.',
      art: `<div class="art-site"><span class="art-live"><span class="dot"></span>Live</span><span class="art-hero"></span><span class="art-lines"><i></i><i></i></span></div>`
    }
  ];
  const flow = steps
    .map(
      (step, i) =>
        `<li class="step"><div class="art" aria-hidden="true">${step.art}</div><h3><span class="num"><span class="sr">Step </span>${i + 1}<span class="sr">: </span></span>${escapeHtml(step.title)}</h3><p>${escapeHtml(step.text)}</p></li>`
    )
    .join('');
  const facts = [
    {
      icon: LINK,
      title: 'Got an invite link?',
      text: `Open the whole link exactly as sent: <code>${host}/s/</code> and a long code. If it’s cut short or has expired, ask the sender for a new one.`
    },
    {
      icon: SHIELD,
      title: 'Is it safe?',
      text: `To join, SiteOrigin asks only for your name: no password, payment, download or account. A session’s data is cleared when it ends.`
    },
    {
      icon: SEARCH,
      title: 'Seen it in your logs?',
      text: `Each session’s preview has its own <code>p-….${host}</code> address. It can show up as the Origin of requests for a site’s fonts, images or scripts.`
    }
  ]
    .map((f) => `<li class="fact"><span class="glyph" aria-hidden="true">${svg(f.icon, 16)}</span><div><h2>${escapeHtml(f.title)}</h2><p>${f.text}</p></div></li>`)
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="description" content="${host} is where SiteOrigin Builder’s live sessions run: private invite links to watch a website being designed, live.">
<title>${host} · SiteOrigin Builder live sessions</title>
<link rel="icon" href="${escapeHtml(mark)}" type="image/svg+xml">
<style>${STYLE}</style>
</head>
<body>
<main class="page">
<header class="brand">${markImg(28)}<span>SiteOrigin Builder <span class="brand-sep" aria-hidden="true">·</span> <span class="brand-label">Live sessions</span></span></header>
<h1>${host}</h1>
<p class="lead">SiteOrigin runs this address for SiteOrigin Builder’s live sessions. A designer shares a private link, and the people they invite watch the website being built, live, in their browser. The site you see is the designer’s own.</p>
<section class="card" aria-labelledby="how">
<h2 id="how">How a live session works</h2>
<ol class="flow" role="list">${flow}</ol>
</section>
<ul class="facts" role="list">${facts}</ul>
<footer class="foot"><p>To report a link that’s being misused, <a href="${CONTACT}">contact SiteOrigin</a> with the whole link. <a href="${SOURCE}">This service’s source code</a> is public. SiteOrigin Builder is a desktop app for building websites, from <a href="${SITEORIGIN}">SiteOrigin</a>.</p></footer>
</main>
</body>
</html>
`;
}

const STYLE = `
${STATUS_TOKENS}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0}
body{background:var(--bg);color:var(--text);font:14px/1.5 var(--font);-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
h1,h2,h3,p,ol,ul{margin:0;padding:0}
ol,ul{list-style:none}
h1,h2,h3{text-wrap:balance}
p{text-wrap:pretty}
code{font:0.9em var(--mono);padding:1px 4px;border-radius:4px;background:var(--active);overflow-wrap:anywhere}
a{color:var(--focus);text-decoration:underline;text-underline-offset:2px;text-decoration-thickness:1px}
@media (hover:hover){a:hover{text-decoration-thickness:2px}}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:2px}
.page{width:100%;max-width:64rem;margin:0 auto;padding:clamp(16px,5vh,56px) 24px calc(20px + env(safe-area-inset-bottom))}
.brand{display:flex;align-items:center;gap:8px;color:var(--text-2);font-size:13px;font-weight:600}
.brand img{display:block;flex:none}
.brand-sep{margin:0 2px;font-weight:400}
.brand-label{font-weight:400}
h1{margin-top:16px;font-size:32px;line-height:1.15;font-weight:700;letter-spacing:-0.02em}
.lead{margin-top:6px;max-width:48rem;color:var(--text-2);font-size:16px;line-height:1.5}
.card{margin-top:20px;padding:22px 24px 24px;background:var(--raised);border-radius:var(--r-md);box-shadow:var(--card-ring),var(--shadow-md)}
.card h2{font-size:13px;font-weight:600;color:var(--text-2)}
.flow{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0 34px;margin-top:14px}
.step{position:relative;min-width:0}
.step+.step::before{content:'';position:absolute;top:45px;left:-24px;width:14px;height:2px;border-radius:1px;background:var(--border-control)}
.step+.step::after{content:'';position:absolute;top:42px;left:-17px;width:6px;height:6px;border:solid var(--border-control);border-width:2px 2px 0 0;transform:rotate(45deg)}
.step h3{display:flex;align-items:center;gap:8px;margin-top:12px;font-size:14px;font-weight:600}
.step p{margin-top:4px;color:var(--text-2);font-size:13px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.num{display:inline-grid;place-items:center;flex:none;width:20px;height:20px;border-radius:50%;background:var(--active);color:var(--text);font-size:11px;font-weight:650}
.art{display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;align-items:center;height:92px;padding:0 10px;border-radius:var(--r-md);background:var(--panel-2);box-shadow:inset 0 0 0 1px var(--border);overflow:hidden}
.art img{display:block}
.dot{width:7px;height:7px;border-radius:50%;background:var(--green)}
.art-app{display:flex;align-items:center;gap:8px;width:100%;max-width:170px;padding:8px;border-radius:8px;background:var(--raised);box-shadow:var(--card-ring)}
.art-bar{flex:1;height:6px;border-radius:3px;background:var(--active)}
.art-chip{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:6px;border:1px solid var(--border-control);font-size:11px;font-weight:600;white-space:nowrap}
.art-link{display:flex;align-items:center;gap:6px;max-width:100%;padding:7px 10px;border-radius:8px;background:var(--raised);box-shadow:var(--card-ring);color:var(--text-2);font:11px var(--mono);white-space:nowrap}
.art-link>span{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--text)}
.art-link svg{flex:none;color:var(--focus)}
.art-join{display:grid;gap:6px;width:100%;max-width:150px;padding:8px;border-radius:8px;background:var(--raised);box-shadow:var(--card-ring)}
.art-field{padding:3px 7px;border-radius:5px;border:1px solid var(--border-control);font-size:11px}
.art-btn{padding:4px 7px;border-radius:5px;background:var(--focus);color:var(--raised);font-size:11px;font-weight:600;text-align:center}
.art-site{position:relative;display:grid;gap:6px;width:100%;max-width:150px;padding:8px;border-radius:8px;background:var(--raised);box-shadow:var(--card-ring)}
.art-live{position:absolute;top:6px;right:6px;display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:999px;background:linear-gradient(var(--green-soft),var(--green-soft)),var(--raised);color:var(--green);font-size:10px;font-weight:650}
.art-hero{height:26px;border-radius:4px;background:linear-gradient(135deg,var(--active),var(--border))}
.art-lines{display:grid;gap:4px}
.art-lines i{display:block;height:5px;border-radius:3px;background:var(--active)}
.art-lines i+i{width:60%}
.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:16px}
.fact{display:flex;gap:12px;padding:16px;border-radius:var(--r-md);background:var(--raised);box-shadow:var(--card-ring)}
.fact h2{font-size:14px;line-height:1.4;font-weight:600}
.fact p{margin-top:3px;color:var(--text-2);font-size:13px;overflow-wrap:anywhere}
.glyph{display:grid;place-items:center;flex:none;width:30px;height:30px;border-radius:8px;background:var(--active);color:var(--text-2)}
.foot{margin-top:14px;color:var(--text-2);font-size:12.5px}
@media (max-width:860px){.flow{grid-template-columns:repeat(2,minmax(0,1fr));gap:18px 16px}.step+.step::before,.step+.step::after{display:none}.art{height:84px}.facts{grid-template-columns:minmax(0,1fr);gap:10px;margin-top:14px}.fact{padding:14px 16px}}
@media (max-width:520px){.page{padding:20px 16px 28px}body{font-size:15px}h1{font-size:26px}.lead{font-size:15px}.card{padding:18px 16px}.flow{grid-template-columns:minmax(0,1fr)}.step{display:grid;grid-template-columns:104px minmax(0,1fr);gap:0 14px}.step .art{grid-row:span 2;height:84px;padding:0 8px}.art-bar,.art-host,.art-app img{display:none}.art-app{justify-content:center}.art-app{gap:6px;padding:6px}.art-chip{padding:3px 6px}.step h3{margin-top:4px}.art-app,.art-join,.art-site{max-width:none}.art-link{font-size:11px;padding:6px 8px}.step p,.fact p{font-size:14px}.foot{font-size:13px}}
`.trim();
