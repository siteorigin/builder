# Live session relay

The Cloudflare Worker that SiteOrigin Builder's live sessions go through. A host's Builder opens a room here; guests
join it from an invite link; the relay passes their frames between them and tunnels the host's preview to admitted
guests. It also holds contributor mailboxes: the sealed briefs, submissions and replies that pass between a site's owner
and the writers and Editors the owner invites. It is this one Worker and two Durable Object classes, kept in this
repository so anyone can read exactly what the relay does.

It stores no project files or accounts. Each room lives in its `SessionRoom` object's memory and, so it survives the
object being evicted, hibernating or restarted by a deployment, in that object's Durable Object storage: the room's ID,
its host's public key, the project's name, its times and lock, the page and preview path the host is on, and each
guest's display name, place, grant, unused preview ticket and resume token. When the session ends, expires, or its host stays away past the reconnect grace, every socket is closed
and the stored room is deleted with its alarm.

The wire protocol, its limits and its Ed25519 helpers are shared with the app in `src/shared/live/`.

## Routes

The relay answers on three kinds of host, and each serves only its own routes.

On the relay's own host, where the guest's viewer lives:

| Route | What it does |
| --- | --- |
| `GET /` | The home page (`src/home.ts`): what the address is, how a live session works, and what to do with an invite link, for anyone who lands on the bare domain or finds it in their logs. One screen, no script. |
| `GET /ws/host` (WebSocket) | Opens a new room. The first frame is `room:create` with the host's public key; the relay answers `room:ready` with the room ID. Limited per client IP. |
| `GET /s/:roomId/ws` (WebSocket) | A host taking its room back (`host:reconnect`, then signing the relay's single-use nonce), or a guest asking to join (`guest:join`). |
| `GET /s/:roomId` | The invite link: the guest's viewer (see below). The same page for every well-formed room ID, open or not. |
| `GET /_viewer/*` | The viewer's script and styles, from the Worker's static assets (`relay/viewer/`). |

On each room's own preview origin, `p-<label>.<relay host>` (`roomPreviewOrigin` in `src/shared/live/relay-url.ts`), where
the host's site sits at the root:

| Route | What it does |
| --- | --- |
| `POST /__siteorigin/admission` | An admitted guest's viewer redeems its single-use preview ticket (`{"ticket": "…"}`) for the preview cookie. CORS, credentialed, for the viewer's origin only. |
| `GET /__siteorigin/live.js` | The reload bridge the relay adds to the preview's HTML pages in the viewer's frame. |
| `GET`/`HEAD /*` | The host's preview, for admitted guests holding the cookie, tunnelled over the host's socket and streamed back. |

On the mailbox origin, `w.<relay host>` (`mailboxOrigin` in `src/shared/editorial/mailbox.ts`), the browser writer
and the contributor mailbox API:

| Route | What it does |
| --- | --- |
| `GET /m/:mailboxId` | A contributor link (`formatWriterLink`): the browser writer's page (see The browser writer). The same page for every well-formed mailbox ID; the link's secret is in the fragment, which never reaches the relay. |
| `GET /_writer/*` | The writer's script, styles and mark, from the Worker's static assets (`relay/viewer/`). |

The API, under `/__siteorigin/editorial/v1/mailboxes/:mailboxId` (see Contributor mailboxes):

| Route | What it does |
| --- | --- |
| `PUT /` | Creates the mailbox, signed by its owner's key for this origin. Repeating it changes nothing. Roughly 4 attempts a minute from one client address. |
| `POST /challenges` | A single-use challenge, two minutes long, naming the one request (its origin, path and body) it authorizes. Asked for with the owner's or the bound device's own key, so no one else can use up its few open challenges; each attempt at a request names itself, and the same attempt sent again is answered with the challenge it was given. |
| `POST /invites/open`, `/invites/challenge`, `/invites/claim` | A link's holder fetches its sealed invitation, and binds its grant to a device. |
| `POST /grants/register`, `/grants/revoke`, `/grants/status`, `/inbox/*`, `/lease/*`, `/decisions` | The owner's: register and revoke links, see which links were claimed, collect messages under the consumer lease, and decide. |
| `POST /submissions`, `/decisions`, `/review/*`, `/replies/*` | A bound device's: send a submission, review what it is named to review, and read its replies. |
| `POST /submissions/status` | A bound device's: where its own submissions are, by ID: queued (with the receipt), received once the owner's Builder acknowledged it, or unknown to it. |

Every API route answers JSON with `Cache-Control: no-store`, no CORS, and only to its own origin's pages or to a client
that sends no `Origin` (the owner's Builder). The viewer's host and every preview answer these paths with 404, and a
preview never tunnels them to its host.

### The guest's viewer

Opening an invite link needs no account and no install: the Worker serves a small static page (`relay/viewer/`,
plain JavaScript and CSS, no build) that asks for a name, sends `guest:join` on the room's socket and shows each
state the relay reports: waiting, the host reconnecting (`host:availability`), locked, declined, removed, expired and
ended. Its Content Security Policy allows exactly its room's socket and preview origin. Once the host admits the
guest, the page redeems the preview ticket on the preview origin and only then makes the preview frame; when the
guest's access ends for any reason the frame is removed at once. The page keeps no cookies; the guest's place (its
name and resume token) is in the tab's `sessionStorage`, so a reload or a dropped connection takes it back.

The viewer follows the host's page and width from the host's presence (`previewPath`, `viewportWidth`), or lets the
guest browse on their own at Desktop, Tablet or Mobile width. The relay keeps the host's latest page, without its
selection, in its copy of the room and sends it to each guest it lets in or back. On `preview:reload` the viewer asks the
reload bridge in its frame to reload the page the guest is on and put its scroll back: the viewer cannot read or
reload a frame on another origin itself. The relay adds the bridge (a same-origin `<script src>`) only to UTF-8 HTML
pages, error pages included, requested as the viewer's frame (`Sec-Fetch-Dest: iframe`); it asks the host for those
pages whole and drops their validators and length, which describe the host's bytes. A collaborator is shown the invite link to open in SiteOrigin Builder.

### Why every room has its own preview origin

The preview runs the host's site code. If every room's preview shared one origin, a page in one room could read
another room's preview (for a guest admitted to both) and script the viewer's own pages. A path-scoped cookie does
not stop that: the same-origin policy is the only browser boundary. So each room's preview is its own origin, and
the viewer is another, all on one registrable domain used for nothing else:

- The label is `p-` and 32 letters of a SHA-256 digest of the room ID, never the room ID itself. A host name is not
  private (DNS, TLS SNI, and the `Origin` header on every font and CDN request the site makes), and the room ID is the
  invite. Each room's Durable Object is named by its label, so a preview request finds its room by host alone.
- The viewer and the previews are the same site, so the `SameSite=Lax` cookie goes with the viewer's iframe in every
  browser, Safari included, with no third-party cookies involved.
- That registrable domain must not be the company's main site: a preview may set cookies for the parent domain, and
  only relay cookies may live there. It is not on the Public Suffix List, and must not be: that would make the
  viewer and its previews cross-site.
- The site is served at its origin's root, so Vite's and SvelteKit's root-absolute URLs (`/@vite/client`, `/_app/…`)
  and the host's redirects work as they are.

An opaque-origin sandbox was the alternative and was rejected: module scripts from an opaque origin need CORS, Lax
cookies are not sent on its subresources, and storage and `history.pushState` throw, so a SvelteKit site cannot run.

### The browser writer

A writer opens a contributor link in any up-to-date browser, with no account and nothing to install
(`relay/writer/`, served by `src/writer-page.ts`). The page takes the link's secret out of the address bar before
anything else runs, claims the link for this browser with a P-256 key Web Crypto makes non-extractable, and keeps
that key, the opened brief, the drafts and their photos in the origin's IndexedDB. Drafts save as they are typed; the
writer can remove everything of a link from the browser on a shared computer. Sending seals the saved draft and its
photos (JPEG, PNG or WebP, at most 8, checked from their headers as Builder checks them) for the owner and the
assignment's Editors, and stores the sealed message before any of it is sent, so a closed tab or a lost connection
resumes the upload with the same bytes; the writer can download that encrypted copy too, which the page urges in the
mailbox's last week. The page then shows each submission as queued for the owner (with the day the mailbox lets it
go), received in Builder, or decided on (changes requested, approved, declined), from signed decisions it opens
itself. Brief kinds other than an entry show a card saying this version cannot write them.

An Editor's link opens its review queue. Each sync lists the submissions waiting in the mailbox that name this
Editor's grant among their reviewers, and opens one only after checking the writer's registration against the owner's
key, that the Editor reviews its brief (the assignment and its base digest, from the Editor's own sealed invitation),
that the writer's assignment names this Editor, and that the envelope, its frames and its photos are the ones
received. Each verified revision is kept in this browser, so it stays readable after the owner collects it and the
mailbox drops its ciphertext. A revision is compared with the brief's starting content, or with an earlier revision
the Editor decided on, across an entry's fields, a prose page's regions and a page's copy fields, its attached photos
shown before and after. The Editor can request changes (with feedback), reject, or approve: each decision is signed
by the Editor's device for the revision's exact submission ID and envelope digest, sealed for the owner and the
writer, saved before it is sent, and resent with the same bytes until the mailbox takes it. A revision with a newer one
after it in the same thread cannot be decided. The owner names the writers in the Editor's invitation, so the queue
says whose work it is.

Its page runs under a policy that allows only its own script, styles and API, `blob:` pictures and Trusted Types with
no policy, so nothing a brief or draft holds can become markup. The script is TypeScript bundled with esbuild into
`relay/viewer/writer.js` (`scripts/build-writer.mjs`, not committed): Wrangler's `[build]` runs it before
`wrangler dev`, `wrangler deploy` and the relay tests' simulator, so the page always matches the code beside it.
`relay/writer/tsconfig.json` type-checks it against the DOM, as part of `npm run typecheck`. Locally, a link opens at
`http://w.relay.localhost:8787/m/<mailbox ID>#v1.<secret>`.

### Contributor mailboxes

A site's owner invites writers and Editors with links whose secret lives in the URL's fragment, which never reaches
the relay. Each mailbox is one `EditorialMailbox` object, named by its origin and ID, with its state in the object's
SQLite storage (`src/mailbox-store.ts`), made only when the owner creates it; the protocol, its schemas and its limits are shared with the app in
`src/shared/editorial/`. The relay holds only ciphertext and signatures: briefs inside sealed invitations, submission
envelopes and their encrypted frames, attached photos' encrypted chunks, and decisions.

- **The mailbox.** Its ID is the first 16 bytes of a SHA-256 over its owner's signing and encryption keys, so no one
  else can create it, and the creation is signed for one relay's origin.
- **Links.** The owner registers each link's grant, signed. Whoever holds the fragment may open the sealed invitation
  until a device claims it: the first device to sign the relay's challenge with the link's key and its own P-256 key
  is bound to the grant for good, and every later request from the grant is that device signing a challenge. A link
  no one claims lapses after 24 hours; a claimed grant lasts 30 days from its claim, never past the owner's own
  deadline. Revoking a grant ends it at once, through the latest generation the owner names, so a reissue still on its
  way cannot bring it back, nor a first registration that has not arrived yet; a later generation replaces it.
- **Messages.** A bound device's submission is checked against its grant and assignment, envelope, signature and
  frames before it is stored. The same submission ID with the same digest is answered with its first receipt; with
  other bytes, it is refused. Decisions come from the owner or an Editor the submission names as its reviewer, and
  are kept for the writer after the owner collects them.
- **Attachments.** A submission's photos (at most 8, 24 MiB together) are kept in a private R2 bucket,
  `MAILBOX_BLOBS`, that only the mailbox's object reads and writes (`src/blob-store.ts`, `src/mailbox-attachments.ts`):
  no client ever reaches the bucket, and every chunk goes up and comes down through the mailbox's own operations. The
  submission's envelope opens an upload that reserves its whole room in the mailbox and its place in the hour before
  any chunk is written; its chunks follow one request each (`submissions/chunk`) under `staging/`, each under a key
  of its own that the mailbox journals before writing it; and `submissions/commit` reads every chunk back, checks its
  size and digest and each photo's digest as the writer's device signed it, writes each photo as one object under
  `committed/`, and only then queues the submission for the owner. One request at a time commits an upload or
  writes any one of its chunks; another meanwhile is refused with `upload_busy`, to try again shortly. An upload not
  committed within an hour is let go and its room freed. The owner (`inbox/chunk`) and the Editors a submission names (`review/chunk`) fetch its
  chunks one at a time. Whatever the mailbox lets go of (an acknowledged or expired submission, an abandoned upload, a
  commit's leftovers) it queues for deletion in the same transaction and deletes at once, or by its alarm, retrying,
  if the bucket fails; it refuses to serve a submission's chunks past its 30 days whether or not the bucket still
  holds them. A mailbox without the binding takes submissions with no attachments and refuses the rest.
- **Limits.** Per mailbox: 128 MiB of ciphertext, 100 submissions waiting for the owner, and 32 active grants; an
  open upload counts as the submission it will be. Per rolling hour: 10 new messages a grant, 40 a mailbox, the
  owner's decisions included, an upload counted from when it opened however it ends.
- **The owner's intake.** The owner collects messages under a 60-second consumer lease whose generation goes up with
  every renewal and takeover; an acknowledgement under any lease but the current one is refused.
- **Retention.** Every request first expires what is due, and the object's alarm, set in the same commit as each
  change, does it for a mailbox no one is using: lapsed links, ended grants' challenges, messages after 30 days, and
  the compact receipts that answer retries after 35. An ended grant's record (its ID and last generation, nothing
  secret) stays for a year, as long as a registration of it could still be accepted.
- **Not yet in production.** A relay without the `MAILBOXES` binding answers the mailbox origin with 503 and serves
  live sessions as before; the production environment binds it, and the `MAILBOX_BLOBS` bucket, when contributor
  links are provisioned there. The bucket is private (no public access, no custom domain, no CORS rule) and has two
  lifecycle rules, the backstop for anything the mailbox fails to delete itself:

  ```sh
  npx wrangler r2 bucket create siteorigin-builder-mailbox-blobs
  npx wrangler r2 bucket lifecycle add siteorigin-builder-mailbox-blobs staging staging/ --expire-days 1
  npx wrangler r2 bucket lifecycle add siteorigin-builder-mailbox-blobs committed committed/ --expire-days 30
  ```

## Access

- **Host.** The room is bound to the Ed25519 public key it was created with. Only the socket that created the room, or
  one that has since signed a fresh challenge with the matching private key, may admit, decline, kick, change roles or
  access, lock, or end. A newly proven host connection replaces the old one. A host whose connection drops has the
  room's reconnect grace (`HOST_RECONNECT_GRACE_MS`, fixed when the room opens) to prove itself again; `room:ready`
  tells the host that grace, and Builder tries to take the room back for exactly as long.
- **Guests** wait as `pending` until the host admits them as a `viewer`, `copy-editor` or `collaborator`. Pending guests
  see nothing of the room and cannot call anything. A guest keeps its place for a short grace after its socket drops and
  takes it back with its resume token.
- **Preview cookie.** On admission, on resuming its place, and whenever its role or end of access changes, an admitted
  guest is sent a single-use ticket valid for at most a minute. The viewer redeems it on the room's preview origin, which sets
  `__Host-so_preview` (plain `so_preview` over local HTTP), an HMAC-SHA256-signed (`SESSION_SIGNING_KEY`) cookie
  naming the room, the guest, its role, when its access ends and its grant version: host-only, `Path=/`, `HttpOnly`,
  `SameSite=Lax`, `Secure` over HTTPS, and expiring with the guest's access. Over HTTPS only the `__Host-` name is read,
  so copies another host set for the parent domain are ignored. Each preview request is checked against the guest's
  grant as it is now: a missing, tampered, expired or other room's cookie gets `401`; a guest that was removed, or
  whose grant has changed since, gets `403`.
- **Fetch Metadata.** A browser request for the preview that is not from its own pages (`Sec-Fetch-Site` other than
  `same-origin`) is refused unless it is a navigation, so another room's preview cannot load this one's files as
  scripts, images or fetches. Service worker registrations are refused: one would keep answering after access ends.
- **Time.** The alarm ends the session at its `expiresAt` (never more than 24 hours after it started), removes guests
  whose own access ends, gives up the places of guests that did not come back, and closes the room when the host has
  been away for longer than its reconnect grace.
- **Limits.** At most 8 guests, waiting or admitted; frames up to the protocol's size limit; at most 16 preview requests
  in flight per guest; preview bodies paced by the guest's reading, the host sending only as far as the credit the relay
  gives it, so unread body stays within a window per response and a budget per room; room creation limited per IP.

## Running it locally

```sh
cp relay/.dev.vars.example relay/.dev.vars   # a local SESSION_SIGNING_KEY
npm run relay:dev                            # listens on 127.0.0.1:8787
```

`npm run relay:smoke` then drives one room through it end to end: the host opens it, a guest joins and is admitted,
a preview request is tunnelled, the host drops and re-proves itself, and the room ends (`scripts/relay-smoke.ts`; pass
another relay's URL to test that one).

Point the app at it with `SITEORIGIN_LIVE_RELAY_URL=http://relay.localhost:8787`. Not `127.0.0.1`, which has no
subdomains, and not bare `localhost`: previews are served on `http://p-<label>.relay.localhost:8787`, and only under a
host with a dot are the viewer and its previews the same site, which the preview cookie needs. Chrome, Firefox and
Electron resolve `*.localhost` to loopback themselves; Safari on macOS does not, so test Safari against a deployed
relay.

## Tests

`tests/unit/relay-*.test.ts` run the relay in Cloudflare's local simulator (workerd, through wrangler) as part of
`npm test`, its R2 bucket simulated too; `relay-mailbox-store.test.ts` runs the mailbox's state machine and its
attachments on Node's own SQLite and an in-memory blob store, with the clock in the test's hands;
`relay-writer-browser.test.ts` drives the browser writer in headless Chromium against the simulator, a writer and an
Editor each in a browser of their own, playing the owner from Node. They need no Cloudflare account and no network. `relay/tsconfig.json` type-checks the Worker with the
Workers types, as part of `npm run typecheck`.

## Configuration

`wrangler.toml` holds the bindings and the tunables (reconnect graces, handshake and preview timeouts). Its default
environment is the local one; `[env.production]` is the deployed relay, below. The only secret is
`SESSION_SIGNING_KEY`, at least 32 characters; without it the relay refuses to open rooms or serve previews.

## Deploying and operating

`example.live` stands for your domain throughout. You need a checkout of this repository, Node (24.15 or newer in the
24 line, as [CONTRIBUTING.md](../CONTRIBUTING.md) recommends) with npm, and OpenSSL. With those ready, dependencies
installed, and the domain already **active** on Cloudflare with its Universal SSL certificate issued, the steps below
take under five minutes. Registering a domain, moving its nameservers and waiting for the first certificate take
longer, so do those beforehand.

### Before you start: the domain

- **Use a registrable domain for the relay and nothing else.** Never `siteorigin.com` or any subdomain of it, or any
  domain that serves another site. A preview runs its host's site code, and that code can set cookies for the parent
  domain. The only cookies that belong there are the relay's. (Do not add the domain to the Public Suffix List: the
  viewer and its previews must stay [the same site](#why-every-room-has-its-own-preview-origin).)
- **Put the viewer at the apex**, `https://example.live`. Each room's preview is then one level below it,
  `https://p-<label>.example.live`. Cloudflare's free Universal SSL covers a zone's apex and one wildcard level
  (`*.example.live`). A viewer on `live.example.live` would put previews two levels down, which needs a paid or custom
  certificate.

In the zone's DNS settings, add two **proxied** records. `100::` is a placeholder address for a name that only a Worker
answers:

| Type | Name | Content | Proxy status |
| --- | --- | --- | --- |
| `AAAA` | `@` | `100::` | Proxied |
| `AAAA` | `*` | `100::` | Proxied |

### 1. Point the production environment at your domain

`relay/wrangler.toml` already has the deployed relay's environment, `[env.production]`: the Worker
`siteorigin-builder-relay`, with its bindings and tunables repeated (Wrangler does not pass them down to a named
environment; the assets, the Durable Object migration, the entry point and the compatibility date are inherited) and
observability off, because stored request logs would hold request addresses, and an invite link's address holds its
room ID. SiteOrigin's relay is served on `siteorigin.link`. Without a domain of its own a relay can only be served on
`workers.dev`, where everything but previews works: a room's preview is `p-<label>.<relay host>`, and `workers.dev` has
no names below a Worker's own.

To move it onto your domain, edit `[env.production]`: set `workers_dev = false`, and set `routes` and `RELAY_ORIGIN`
with your domain in place of `siteorigin.link`. Make that change through a pull request: whatever is
on `develop` is what the next deploy ships.

- **`RELAY_ORIGIN`** is the viewer's origin: scheme and host, no path. The viewer's routes are then served only there,
  and preview origins only directly under it. Unset, as locally, any host serves them. Set to something that is not an
  origin, the relay answers everything with `503`.
- **Both routes are needed**: `*.example.live/*` does not match the apex. They are Workers Routes, which work with the
  two DNS records above.
- **`routes` stays out of the default environment** (the top of the file). With routes set there, `wrangler dev`
  rewrites each request's host to the route's, and the relay finds a preview's room by its host, so local previews
  stop working.

### 2. Deploy the Worker

From the repository root:

```sh
npm ci
npx wrangler login
npm run relay:deploy        # wrangler deploy --config relay/wrangler.toml --env production
```

This provisions everything: one Worker, `siteorigin-builder-relay`, with the viewer's files as its assets, its two rate
limiters, and one SQLite-backed Durable Object class, `SessionRoom`, created by the `v1` migration. Each live session
gets its own object of that class. There is no database, bucket or queue to create. WebSocket Hibernation needs no
setting: the object accepts its sockets with `ctx.acceptWebSocket()`, so it can sleep between frames and restore the
room back from the object's own storage when it wakes. The `release-relay` skill (`.agents/skills/release-relay/`) runs
this whole sequence, with a local check first and a smoke test after.

### 3. Set the signing key

```sh
openssl rand -base64 32 | npx wrangler secret put SESSION_SIGNING_KEY --config relay/wrangler.toml --env production
```

This sends 32 random bytes straight to Cloudflare, so the key is never written to a file. Give each relay you set up its
own key, never the one in `.dev.vars.example`. Later deploys keep the secret, so run this again only to rotate it. Pass `--env production`: without it the secret goes to a different
Worker, and the deployed relay still refuses to open rooms.

### 4. Check it

```sh
curl -i https://example.live/_viewer/viewer.js                      # 200: the apex route and the viewer's files
curl -i https://p-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.example.live/    # 401: the wildcard route and certificate
```

Neither needs a live session, and neither checks the key. `npm run relay:smoke -- https://example.live` does: it
opens a real room, admits a guest, tunnels a preview request through the host, drops and re-proves the host, and ends
the room. Against the `workers.dev` address it skips the preview steps. For that, [point Builder at the
relay](#pointing-the-app-at-a-deployed-relay), start a live session, open its invite link in a browser, admit the guest
and see that the preview appears. This covers both kinds of host, the WebSockets and the preview cookie.

### Rotating the signing key

Run the command in step 3 again. Each room checks cookies against one key at a time, so no room accepts both the old
and the new. **Rotate when no sessions are running if you can.**

`wrangler secret put` deploys a new version of the Worker at once, and running rooms then change over as on any other
deployment. By default Cloudflare [defers a Durable Object's code
update](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/) for up to five
minutes, on a best-effort basis, so there is no single moment of cutover: each room can go on using the old key for a
while. What happens next differs from room to room:

- **The room hibernates first and then picks up the new version.** Its sockets stay open and the room is restored. The
  signing key signs only preview cookies, so the host's connection, waiting guests, guests' places and resume tokens
  carry on, and an unused, unexpired ticket is redeemed with the new key. An admitted guest's old cookie stops
  verifying, so its next preview request gets `401`. In a browser, **Try again**, where the viewer shows it, takes the
  guest's place back and gets a new cookie. If part of the preview just stops loading and there is no button, reload the
  invite page in the same tab. A guest in Builder leaves the session, joins again and is admitted again; if the room is locked, the host must
  unlock it first.
- **The room is reset before it hibernates.** Its sockets are disconnected, but the room is kept in storage. When the
  room next wakes, the host and every guest count as having just dropped: the host's Builder reconnects and proves
  itself again, and guests take their places back with their resume tokens, as after any lost connection. Each admitted
  guest that comes back is sent a fresh preview ticket, and so gets a cookie signed with the new key. A host that does
  not come back within the room's reconnect grace loses the room, as after any drop.

Any `wrangler deploy` can reset rooms in the same way, and they carry on as above once their host and guests reconnect.

**If the key may have leaked**, rotate it without waiting for sessions to finish. Until a room picks up the new key,
someone holding the old one who also knows an admitted guest's current grant (the room and guest IDs, role, end of
access and grant version) can sign a cookie and fetch the preview as that guest while the host is connected, even if the
guest's own connection has dropped. To ask Cloudflare to apply the new key without the deferral, upload it as a version
and deploy that version in immediate mode, in place of `secret put`. The new version is built on the latest *uploaded*
one, so deploying it also ships any code uploaded but not serving (after a rollback, say). First check with
`wrangler deployments status` and `wrangler versions list` (same `--config` and `--env` flags) that the latest upload
is the version serving; if it is not, deploy the code you want live before these:

```sh
openssl rand -base64 32 | npx wrangler versions secret put SESSION_SIGNING_KEY --config relay/wrangler.toml --env production
npx wrangler versions deploy --config relay/wrangler.toml --env production --durable-objects-code-update-mode immediate
```

The second command asks which version to deploy: choose the one just uploaded, at 100%. Do not treat this as proof that
every room has ended or changed over. Where that matters, have the hosts end their sessions; no session lasts more than
24 hours.

### Pointing the app at a deployed relay

Only the **host's** Builder needs configuring. Guests use the relay named in the invite link, in a browser or in
Builder. The app takes the first of these that is set:

1. The `SITEORIGIN_LIVE_RELAY_URL` environment variable. From a source checkout:
   `SITEORIGIN_LIVE_RELAY_URL=https://example.live npm run dev`.
2. `settings.liveRelayUrl` in `settings.json` in the app's user data folder (on macOS,
   `~/Library/Application Support/SiteOrigin Builder/settings.json` by default; `SITEORIGIN_USER_DATA` moves the
   folder). Settings has no field for it yet, so quit Builder, set `"liveRelayUrl": "https://example.live"` inside the
   `settings` object (replacing any value there), and open Builder again. If the file does not exist yet, create it
   containing `{"settings":{"liveRelayUrl":"https://example.live"}}`.
3. The built-in default, `DEFAULT_RELAY_URL` in `src/shared/live/relay-url.ts`.

Give the origin only, with no path. A value that is set but unusable stops a session from starting, with a message
saying where it was set. Builder never falls back to the next one.

### Self-hosting on another domain

Anyone can run their own relay on their own Cloudflare account. Follow the steps above with your own dedicated domain
in the DNS records, both route patterns, their `zone_name` and `RELAY_ORIGIN`, generate your own signing key, and point
the hosting Builder at your origin. No source change is needed. If your account already uses the rate limiter
`namespace_id`s `7610` or `7611`, choose others: limiters with the same ID share their counts.

### Security and privacy

- **No accounts.** A host is the holder of the room's Ed25519 key, made for that session. A guest gives a name and
  waits for the host to let them in.
- **The relay keeps no record of a session once it is over.** While a session runs, its room is kept in its object's
  Durable Object storage, so it survives restarts: the host's public key, the project's name, the session's times, the
  page and preview path (with its query) the host is on, and each guest's display name, place, grant, unused preview
  ticket and resume token, but no project content. Ending the session, its expiry, or its host staying away past the
  grace deletes the stored room and its alarm. Cloudflare can restore a Durable Object's storage to any point in the
  last 30 days (SQLite point-in-time recovery), so a deleted room is gone from the relay but not at once from that
  history. A host or guest that drops without the relay hearing of it (a restart that drops every socket) is counted
  as away from when the room next wakes. Other things can outlast a session outside the relay: the host's
  Builder saves guests' notes, with their names, alongside the project; a guest's tab can hold the name and resume token
  in `sessionStorage` (for instance after a lost connection); and a guest's browser can hold the preview cookie, which
  no longer opens an ended room, until its original expiry.
- **Not end-to-end encrypted.** TLS protects traffic to and from the relay, but the Worker handles frames and preview
  responses in readable form while it passes them on. Whoever operates a relay is trusted with them, and Cloudflare
  carries them. The rate limiters count by client IP address.
- **Capabilities are enforced by the host.** The host decides who gets in, with which role and for how long, and the
  relay applies that decision: it refuses calls a role does not allow. For editor calls (reading the project, editing,
  notes, AI requests), the host's Builder checks the guest's grant again before acting, so the relay's check is not the
  only one. Preview requests are different: the relay alone checks the guest's grant for them, and the host answers what
  it forwards, within limits on what a preview can reach.
- **Previews are isolated by origin**, one per room, on a domain with nothing else on it. See
  [why](#why-every-room-has-its-own-preview-origin), and [Access](#access) for the cookie and request rules.
