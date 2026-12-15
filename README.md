<p align="center">
  <img src="build/icon.png" width="80" height="80" alt="">
</p>

<h1 align="center">SiteOrigin Studio</h1>

<p align="center">
  <strong>Websites you own, built visually.</strong>
</p>

<p align="center">
  A free, open-source desktop app for designing, writing and publishing websites, from the makers of <a href="https://siteorigin.com/page-builder/">Page Builder by SiteOrigin</a>.<br>
  Every site is a plain SvelteKit project in a folder you own: no account, no lock-in, no SiteOrigin Studio code in the published site.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache--2.0-2f6fde" alt="Licence: Apache-2.0"></a>
  <a href="#try-it"><img src="https://img.shields.io/badge/status-pre--1.0%2C%20run%20from%20source-a84813" alt="Status: pre-1.0, run from source"></a>
  <a href="#try-it"><img src="https://img.shields.io/badge/desktop-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-334155" alt="Desktop app for macOS, Windows and Linux"></a>
  <a href="#your-site-your-code"><img src="https://img.shields.io/badge/sites-SvelteKit-c93302" alt="Builds SvelteKit sites"></a>
</p>

<p align="center">
  <a href="#try-it"><strong>Try it</strong></a> ·
  <a href="#a-tour">Tour</a> ·
  <a href="#your-site-your-code">Your site, your code</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/editor.webp" width="100%" alt="SiteOrigin Studio editing the home page of Ember & Clay, a pottery studio. The hero section is selected on the canvas, highlighted in the Layers tree on the left and open in the Inspector on the right, with its eyebrow, heading and supporting text">
</p>

<p align="center"><em>Layers on the left, the live page in the middle, the Inspector on the right. Every screenshot is the real app, editing Ember &amp; Clay, a fictional pottery studio; the AI request, the publish and the live session are staged examples.</em></p>

## Why SiteOrigin Studio

- **Edit the page itself.** Click anything on the canvas to change it. No code needed.
- **Own the result.** An ordinary SvelteKit project you can open, keep in Git and host anywhere.
- **Publish anywhere.** Cloudflare, Netlify, Vercel, your own web server or a Git repository, then one click for each update.
- **Move from WordPress.** Pages, posts and layouts come over, and the old addresses keep working.
- **An assistant that follows your rules.** Checked edits, one undo step per request, cloud or local models.
- **Room to grow.** Collections, outside data, Shopify, live client sessions and your own Svelte code.

## Try it

Run SiteOrigin Studio from source. You need Git and [Node.js](https://nodejs.org/) 24.15 or newer in the 24 line (22.22.2+ and 26+ also work):

```sh
git clone https://github.com/siteorigin/studio.git
cd studio
npm ci
npm run dev
```

Choose **New project**, pick a starter (**Business**, **Studio**, **Journal** or **Blank site**) and click anything to change it. Coming from WordPress? Choose **Start from a WordPress site** instead. When you're ready, **Publish** puts the site online. The AI assistant is optional: connect a provider or a local model in **App settings › AI assistant**.

> [!NOTE]
> SiteOrigin Studio is pre-1.0. It builds and publishes complete sites today, but the project format still changes between versions, and a project made now may need recreating in a later one. Sites you've published or exported are plain SvelteKit and aren't affected. Installers for macOS, Windows and Linux, with automatic updates, arrive with the first release: choose **Watch › Custom › Releases** at the top of this page, or check [Releases](https://github.com/siteorigin/studio/releases), to hear when.

Found a bug or have an idea? [Open an issue](https://github.com/siteorigin/studio/issues/new).

### Working offline

Before a trip, open **App settings › Downloads**. Check the website tools and download the themes you want. Each installation includes the designs you need to start a site. **Save previews** also keeps the extra page pictures for browsing while the signed catalogue lists them. **Choose fonts** saves additional font families with their licences.

Open existing projects and let each preview load, especially after changing packages. Keep cloud folders downloaded, import any stock photos and sync linked data before leaving.

When the connection drops, SiteOrigin Studio shows installed designs first. On a slow connection, choose **On this computer** in the gallery. Find your saved fonts in **Assets › Fonts › Font library › Downloaded**. You can keep editing, previewing and exporting files locally. Reconnect to get more downloads, publish to a web host or join a live session.

## A tour

[Design](#design-on-the-canvas) · [Publish](#publish-anywhere) · [WordPress](#bring-your-wordpress-site) · [Content](#posts-collections-and-outside-data) · [AI](#an-ai-assistant-that-works-like-you-do) · [SEO and health](#seo-and-project-health) · [Live sessions](#live-sessions-with-clients) · [Also included](#also-included)

### Design on the canvas

Click an element to select it, and double-click text to type straight onto the page. The **Inspector** shows the controls for whatever you picked, from text, links and images to layout, spacing, typography, motion and appearance. **Layers** shows the page as a tree, and **Insert** and **Components** hold everything you can add.

- **A theme to start from.** SiteOrigin Studio downloads its themes from SiteOrigin's theme catalogue when you choose one, starting with Foundation: around 50 sections and blocks, from heroes, galleries and pricing tables to FAQs, forms and blog layouts, plus page layouts, patterns and four style variations. New project shows the catalogue's designs before you download a theme.
- **Site styles.** Colours, fonts, text styles, buttons, spacing and motion are site-wide tokens. Change the brand colour once and everything that uses it follows, with contrast checked as you go.
- **Reusable components.** Save a section as a component and edit it everywhere at once, or make one copy unique. Component Studio lays every variant out side by side.
- **Responsive by default.** One page and one set of styles, with tablet and phone overrides only where you need them.
- **Undo that lasts.** Undo survives a restart, and named versions, optionally kept as Git snapshots, can be restored at any time.

<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/site-styles.webp" width="100%" alt="Site styles beside the canvas, on its Colors tab: the palette is marked Readable, with the terracotta brand colour, a darker brand shade for hover, white text on brand and an amber accent">
</p>
<p align="center"><em>Site styles. The palette is checked for readable contrast, and the page follows the brand colour.</em></p>

### Publish anywhere

**Publish** in the toolbar builds the site and puts it online. Sign in to **Cloudflare** or **Netlify** from your browser, connect **Vercel** with an access token, upload to your own **web server** over SFTP or FTPS (or set it up as a cPanel Node.js app), or push to a **Git repository**. Once a host is set up, the toolbar button becomes **Publish changes** and sends each update in one click.

- **Preview first.** On Cloudflare, Netlify and Vercel, publish to a preview address before anything goes live, and keep earlier deployments to roll back to.
- **Check it on your phone.** A QR code opens the live site on your phone.
- **Your own domain.** Connect it from the same dialog, with the DNS records set up for you where the host allows.
- **Static or full site.** A static site works on any host. A full site runs as a Node.js server for API endpoints and other server features, with its pages still prerendered.
- **Or export the files.** **Export files** saves the finished website, or the editable project, as a folder or a ZIP file.

<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/publish.webp" width="600" alt="The Publish your website dialog after a publish: the website is live on Netlify at its address, with Open live site and Copy address, next steps to check it on a phone and connect a domain, and Publish again">
</p>
<p align="center"><em>An example publish to Netlify: the live address, next steps and <strong>Publish again</strong>.</em></p>

### Bring your WordPress site

**Start from a WordPress site** brings an existing site's pages, posts, layouts and media into a SiteOrigin Studio project.

- **Exports and backups.** A WordPress export (zipped with its uploads or not), a database dump, or a Duplicator or All-in-One WP Migration backup, including encrypted ones and single sites from a multisite.
- **Layouts become sections.** Page Builder by SiteOrigin, Elementor and block editor layouts turn into sections you can edit.
- **Pictures and addresses.** Media comes into your Assets, and the old addresses redirect to the new ones.
- **Markdown too.** Archives from Jekyll, Hugo, Eleventy and Astro come in the same way.

### Posts, collections and outside data

SiteOrigin Studio includes an optional flat-file CMS. A site that doesn't need it stays simple.

- **Posts.** Categories, tags, archives and an RSS feed, with drafts and a writing view of their own.
- **Collections.** Structured content like classes, team members or projects, each with its own fields and an optional page per entry. Visitors can search, filter and sort them, with no server.
- **Loops and queries.** Any section can repeat over a collection, with filters, sorting and limits, all resolved to plain Svelte when the site builds.
- **Outside data.** Pull content from WordPress, Ghost, Contentful, Sanity, Strapi, Directus, a GraphQL endpoint, your own REST API, a shared Google Sheet, a CSV file on the web, or a blog or news feed (RSS or Atom, found from the website's address). Tokens stay in your user folder, never in the project.
- **Shopify.** Connect a store for product and collection pages, shop sections and a cart, with checkout through Shopify.

<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/content.webp" width="100%" alt="The Content workspace with the Classes collection listed on the left and the Wheel basics class open: its start date, sessions, level, price, places and photo with its description">
</p>
<p align="center"><em>A class in the Classes collection. Its fields are the collection's own, and each class gets a page under /classes/.</em></p>

### An AI assistant that works like you do

Ask for something and the assistant reads the page, makes its changes, checks them at desktop and phone widths and tells you what it did. It edits through the same validated operations as the visual editor, so each request lands as one undo step, and **Stop and undo** takes back one that's still running.

- **You set the scope.** A request works on the selected element or the current page, and it asks before changing anything wider.
- **SiteOrigin Studio's tools only.** No shell and no access to your files. It reads a public web page only when you name it.
- **Your choice of model.** OpenAI, Anthropic, or a local model through an OpenAI-compatible server, with presets for llama.cpp, Ollama, LM Studio and MLX. With a cloud provider, your request and the page context it needs go to that provider; with a model on your own computer, they stay there.
- **Ask, don't change.** Switch the composer to **Ask** for answers that change nothing.

<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/ai.webp" width="100%" alt="The AI panel partway through a request. An earlier request finished with a summary; the current one has added a winter studio sale section, already on the canvas, and is checking the page at phone width, with Stop and undo beside it">
</p>
<p align="center"><em>An example request in progress. The new section is already on the page, and <strong>Stop and undo</strong> is one click away.</em></p>

### SEO and Project health

The **SEO** workspace lists every page, post and entry and flags those missing a search title, description or sharing image. Choose one to see your result among sample search results, and each platform's link preview, as you type. Every published site also gets a sitemap, canonical links, structured data, `robots.txt` with a crawler policy, redirects for your host, and `llms.txt` for AI agents.

<details>
<summary><strong>See the search preview</strong></summary>
<br>
<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/seo.webp" width="100%" alt="The SEO workspace for the home page: a note that its search title is short, then the search result preview with Ember & Clay marked Your page among sample results">
</p>
<p align="center"><em>The home page among sample search results, with a note about its short title.</em></p>
</details>

**Project health** keeps watch while you work: broken links and links to drafts, missing alt text, unreadable colours, sample copy left from the starter, and each page's weight. A problem holds back publishing until it's fixed, and many warnings can be fixed from the list.

<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/health.webp" width="760" alt="Project health with one problem, a journal post linking to a draft that stops the website export, then warnings for an image with no alternative text and a site that does not say who publishes it">
</p>
<p align="center"><em>A link to a draft post stops publishing; a photo with no description is a warning.</em></p>

### Live sessions with clients

Click **Share**, start a live session and send the invite link. It's made for walking a client or a colleague through the site while you talk.

- **Viewers** watch in any browser, with nothing to install and no account.
- **Copy editors** change the words and pictures, and **collaborators** can change layout and styles too, from their own copy of SiteOrigin Studio.
- **Your computer stays in charge.** It's the only place the project is written, and guests never see your files, settings or keys.
- **Notes.** Guests pin short notes that land on your list in **Notes &amp; tasks**.
- **An open relay.** The relay is a Cloudflare Worker [in this repository](relay/). It stores no project files and no accounts.

<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/share.webp" width="380" alt="The Live session popover: its invite link, Martha Lund waiting to join with Admit as viewer, Nell Ashby in the session as a copy editor and Tom Ellery as a viewer">
</p>
<p align="center"><em>An example session: one guest waiting, two in the session, each with their own role.</em></p>

### Also included

| Area                 | What you get                                                                                                                             |
| :------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| **Forms**            | Contact and signup forms through five form services, including Netlify Forms, with Cloudflare Turnstile against spam. No server needed.  |
| **Motion**           | Entrances, headings revealed word by word, gentle parallax and cross-fades between pages, all respecting reduced motion.                 |
| **Images and fonts** | AVIF and WebP copies on import, crop and rotate, replace everywhere, a font library, and your own fonts converted to WOFF2.              |
| **Languages**        | Pages and collections linked to their translations, right-to-left text, a language switcher and `hreflang`.                              |
| **Analytics**        | Twenty-five services, from Plausible and Fathom to Google Analytics and the Meta Pixel, with an optional consent banner.                 |
| **Site settings**    | Business details for contact sections and structured data, site search, redirects, password-protected sites, and your own `<head>` code. |
| **Client review**    | Chosen pages captured at desktop and phone widths into one HTML file a client can open without SiteOrigin Studio.                        |
| **Everyday tools**   | A command menu (Cmd/Ctrl+K), find and replace across the site, spelling suggestions, and Notes & tasks with a queue for the AI.          |

## Your site, your code

Your site is an ordinary SvelteKit 3 and Svelte 5 project, and the published site has no SiteOrigin Studio runtime in it.

```text
ember-and-clay/
├── package.json              # plain SvelteKit scripts and dependencies
├── siteorigin.project.json   # marks a SiteOrigin Studio project
├── siteorigin/               # pages, components, styles, collections (JSON)
├── src/routes/               # generated pages, plus your own routes and endpoints
├── src/lib/siteorigin/       # generated and custom components
├── static/                   # images, sitemap, robots.txt, llms.txt
└── .siteorigin/              # private editor state, never published
```

The project builds with plain `npm ci && npm run build` and opens in any code editor. SiteOrigin Studio regenerates its pages from `siteorigin/` and leaves the code you write yourself alone.

Turn on **Developer mode** in App settings and the **Code workspace** opens the project's code beside a live preview: your own Svelte components and their properties, helpers in `src/lib/`, and pages and API endpoints in `src/routes/`. Every save is checked to compile for browser and server, and the project's own checks and tests run from the same window.

<p align="center">
  <img src="https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-07/readme/code.webp" width="100%" alt="The Code workspace with the site's own Kiln countdown Svelte component open, reporting no problems, beside a live preview counting down the days, hours and minutes to the next kiln opening">
</p>
<p align="center"><em>The Code workspace. A Svelte 5 component of the site's own, checked as you type and previewed beside it.</em></p>

## How it works

Your edits, the assistant's and your collaborators' all go through one edit engine, which validates them and writes the project's JSON documents under `siteorigin/`. A generator turns those into plain Svelte 5 and CSS, which the project's own dev server shows on the canvas and the build publishes.

```mermaid
flowchart LR
  accTitle: How an edit becomes a website
  accDescr: Edits from you, the AI assistant and collaborators go through the edit engine, which validates them and keeps undo. It writes JSON documents under siteorigin/, which generate the SvelteKit code in src/. That code drives the live preview and is what gets published or exported.
  Edits["You, the assistant<br/>and collaborators"] --> Engine["Edit engine<br/>(validation, undo)"]
  Engine --> Docs[("siteorigin/<br/>(JSON)")]
  Docs -->|generates| Src["src/<br/>(SvelteKit)"]
  Src --> Preview["Live preview"]
  Src --> Publish["Publish or export"]
```

- **One edit pipeline.** Every change is an `EditOperation`, checked against the same schemas and scope rules before anything is written.
- **A real preview.** The site's own Vite and SvelteKit dev server runs in an isolated process on loopback, so the canvas shows the actual site.
- **A bundled toolchain.** SiteOrigin Studio carries its own Node.js runtime and website tools for the sites it makes, shared by every project, so a new project downloads none of them.
- **Your keys stay yours.** API keys and host sign-ins live in files in the app's data folder that only your user account can read. Encrypting them with the OS keychain is an opt-in in App settings.

## Roadmap

- **1.0 and installers.** Installers for macOS (signed and notarised), Windows and Linux, with automatic updates. The release pipeline is built ([release checklist](docs/releasing.md)) and waits on the first tag.
- **A bundled local model.** A small model fine-tuned for SiteOrigin Studio's edits, so the assistant can work privately out of the box. It's trained only on synthetic or explicitly contributed examples, never on your projects or chats. Cloud providers and the local models you can connect today stay available.
- **More themes** in the theme catalogue, and **SiteOrigin Hosting** for one-click publishing, with every other host and export still there.

## Contributing

SiteOrigin Studio is built in the open, and contributions are welcome. The app is Electron, React and TypeScript, and the sites it makes are SvelteKit 3 and Svelte 5. The [contributor guide](CONTRIBUTING.md) covers setup, the checks every change needs and the house rules.

| Folder                                                           | What's in it                                                        |
| :--------------------------------------------------------------- | :------------------------------------------------------------------ |
| [`src/main/`](src/main/)                                         | The Electron main process: projects, preview, publishing, imports   |
| [`src/renderer/`](src/renderer/)                                 | The editor's interface, in React                                    |
| [`src/engine/`](src/engine/), [`src/generator/`](src/generator/) | Edit operations and validation; JSON to Svelte                      |
| [`src/agent/`](src/agent/)                                       | The AI assistant's tools and providers                              |
| [`relay/`](relay/)                                               | The live session relay, a Cloudflare Worker                         |
| [`tests/`](tests/)                                               | Unit tests (Vitest) and end-to-end scripts that drive the built app |

After the setup in [Try it](#try-it):

```sh
npx playwright install chromium   # once; some unit tests run in Chromium (add --with-deps on Linux)
npm run typecheck
npm test                          # unit and integration tests
npm run build
node tests/e2e/smoke.mjs          # or whichever end-to-end script covers your change; all run headless
```

`npm run test:e2e` runs the whole end-to-end chain. The README's screenshots come from `tests/e2e/design/readme.mjs`.

## Licence

SiteOrigin Studio is released under the [Apache License 2.0](LICENSE). The Foundation theme is MIT-0, so the code it generates in your site is yours to do whatever you like with. Icons are from Lucide (ISC), and bundled fonts are under the SIL Open Font License 1.1. The sample pictures in SiteOrigin's themes are original, fictional, AI-generated images in the public domain (CC0-1.0); a project export that includes any carries a `SAMPLE-PICTURES-NOTICE.md` that says so.
