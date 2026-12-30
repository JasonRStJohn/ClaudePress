# ClaudePress

A reusable Nuxt 3 + PocketBase layer for small client-editable sites. The goal:
spin up a WordPress-style content site — pages, posts, nav, media, documents,
forms — in an afternoon, self-hosted, with no PHP and no plugin sprawl.

## Stack

- **Nuxt 3** — server-rendered frontend with configurable route caching
- **PocketBase** v0.36.8 (pinned) — SQLite + admin UI + REST + auth
- **Tailwind CSS** — styling
- **Docker Compose** — one command to run the whole stack

## How it works

This repo is a Nuxt **layer**. Sites consume it by declaring:

```ts
// your-site/nuxt.config.ts
export default defineNuxtConfig({
  extends: ['../ClaudePress'],
  // site-specific overrides here
})
```

Everything in this layer — composables, components (`Cp*`), layouts, catch-all
page router, blog pages, and the base PocketBase migration — is inherited.
Sites override by shadowing files.

## What's in the base migration

`backend/pb_migrations/0001_base.js` creates the standard collections every
small site needs:

- `settings` — singleton: site name, tagline, logo, favicon, `og_image`, socials, contact info
- `navigation` — hierarchical nav items (parent/child, label, href, order)
- `pages` — slug, title, body (rich text), SEO fields, published flag
- `posts` — blog posts with category relation, cover image, excerpt, and a `pinned` "Pin to top" flag (`1710000007`; `usePosts` sorts pinned first, then newest)
- `post_categories` — post taxonomy
- `documents` — PDFs / files with category relation
- `document_categories` — document taxonomy
- `forms` — form definitions (schema JSON)
- `form_submissions` — inbound submissions

## Dual-URL model

The layer handles the two-URL problem that bit us on Argyle:

- `runtimeConfig.pbUrl` — server-side (e.g. `http://backend:8090` inside Docker)
- `runtimeConfig.public.pbUrl` — client-side (e.g. `https://cms.example.com`)

`composables/usePb.ts` picks the right one based on `import.meta.server`.

## Cache revalidation

After a successful create, update or delete in a collection listed in
`backend/pb_hooks/revalidate.pb.js`, PocketBase sends a POST to the site's
`/api/revalidate` endpoint. A rejected webhook is logged. It does not roll back
the content change.

- Give each site its own non-default secret. Set `NUXT_REVALIDATE_URL` on
  PocketBase to the internal frontend endpoint and `NUXT_REVALIDATE_SECRET`
  to the shared value.
- To include site-specific collections, set `NUXT_REVALIDATE_COLLECTIONS`
  on PocketBase to a comma-separated list of exact collection names, for
  example `home_content,services,work`. Each triggers site-wide route
  revalidation. Omitting this variable keeps the built-in list unchanged.
- Set the same secret at runtime on the frontend. `NUXT_REVALIDATE_SECRET`
  takes precedence over the existing Compose variable `REVALIDATE_SECRET`.
  Keep it out of public runtime config and build arguments.
- Rebuild both the backend hook image and frontend when adopting this change.
  There is no database migration.

A valid nonempty path list clears the site's Nitro route responses. Nitro
hashes route keys, and one edit can affect several pages and the sitemap.
The returned `revalidated` count measures entries removed. Function caches,
external proxies and other processes with separate storage are outside this
purge. Sites sharing a storage service need distinct cache namespaces.

The layer's `isr` rules depend on the deployment platform. The local
`node-server` builds tested on Nuxt 3 and 4 did not populate a sitemap cache
from `isr` alone. A 200 response with zero removals proves the webhook ran,
but does not demonstrate eviction. To verify eviction in an isolated build,
temporarily use `{ swr: 3600 }` for `/sitemap.xml`, warm the sitemap, then
create, rename and delete a published page. Check for a positive removal
count and the correct sitemap on the first read after each change.

Keep account, admin, form submission and personalized routes uncached.
Before adding public route caches in a consumer, check that all collections
rendered there trigger revalidation, including any site-specific collections.
Use a fresh response for availability data until that coverage is verified.

## SEO & social share cards

`components/Cp/SeoHead.vue` emits the `<title>`, description, Open Graph and
Twitter-card tags. `app.vue` renders it once with no props so **every route**
gets a baseline card from the `settings` singleton (site name, tagline, share
image); a page that renders its own `<CpSeoHead :title :description :image>`
overrides per-key.

The share image (`og:image` / `twitter:image`) resolves in order:

1. an explicit `:image` prop on `<CpSeoHead>`
2. `settings.og_image` — uploaded in the admin (Settings → Branding), no deploy
3. `/og.png` in the consuming site's `public/` — the committed default
4. nothing

Social scrapers fetch from their own servers, so `og:image` and `og:url` must be
absolute. Each site sets **`NUXT_PUBLIC_SITE_URL`** (scheme + host, no trailing
slash) via compose + `.env`, same pattern as `NUXT_PUBLIC_PB_URL`. If it's
unset, only an already-absolute image (a PocketBase file URL) is emitted and
`og:url` is skipped — so a site with no `SITE_URL` and only a bundled `/og.png`
gets a text-only card, not a broken image.

## Image framing (focal point + zoom)

A fixed-aspect frame with `object-cover` centre-crops whatever it is given, so
an off-centre or distant subject gets cut badly. Framing lets an editor pick
the focal point and zoom in. It is **non-destructive**: the upload is never
touched; three numbers are stored beside the image and applied in CSS.

**Convention.** For a single-file image field `X`, the same record carries
number fields `X_focal_x`, `X_focal_y` (0–100) and `X_zoom` (1–3, see
`FRAMING_MAX_ZOOM` in `utils/focalPoint.ts`). The site adds those three fields
in its own migration. Missing or empty values mean centre, no zoom — an
un-framed image renders exactly as before. PocketBase reads an empty number as
`0`, so **zoom below 1 is what marks a record as never framed**; an editor must
always save all three numbers together.

- **Admin:** `<CpFocalPicker :src v-model:focal-x v-model:focal-y v-model:zoom v-model:fit aspect="4/3" />`.
  Pass the **original** file URL (no `?thumb=`) and the `aspect` of the frame
  the image displays in. The picker is that one frame, showing the real crop;
  the editor drags the photo inside it to pan (`panFocal`) and zooms with the
  slider. `aspect="auto"` is for an image the site shows at its own shape (no
  fixed frame): zoom then crops within the photo's proportions. Render those
  with the framing style on a plain `w-full` `<img>` inside an
  `overflow-hidden` wrapper.
- **Editor state:** `useFramingForm('X')` gives `{ framing, load, reset, appendTo }`
  for a single-file field, so every sibling is saved together.
- **Render:** `<CpFramedImage :record :field class="aspect-[4/3]" />`, or on an
  existing `<img>`: `:style="useImageFraming(record, 'X').style.value"`. The
  `<img>` must be `w-full h-full object-cover` inside an `overflow-hidden`
  frame, or the zoom spills out.

**Show whole photo.** A fourth sibling, `X_fit` (bool), is for a photo the
wrong shape for its frame: it is shown uncropped, pan and zoom are ignored, and
`CpFramedImage` fills the leftover space with a blurred copy of the same file.
A bare `<img :style>` gets the uncropped photo but no backdrop — use
`CpFramedImage` (it also takes an explicit `:src` + `:framing`).

**Post covers.** The layer's post editor (`/admin/posts/[id]`) shows a `CpFocalPicker`
for the cover when the site's `posts` collection has `cover_focal_x`, `cover_focal_y`
and `cover_zoom` (add them in the site's migration); without them the editor is
unchanged. A brand-new post has no record to read, so it is framed after the first save.

**Multi-file fields** (`maxSelect > 1`) cannot use three numbers, so they carry
one JSON sibling `X_framing` — `{ "<filename>": { x, y, zoom } }` — read with
`readFileFraming(record, 'X', filename)`. PocketBase renames uploads, so a new
file's framing can only be keyed after the save: `buildFramingMap` matches new
uploads to their saved names by order, and the editor writes the map in a
second update.

## Account & password management

The layer ships self-service password flows on top of PocketBase's `users`
auth collection. All of it is inherited — consuming sites get it with no code:

- **Change password** — `/admin/account` (authed). Requires the current
  password. PocketBase invalidates all tokens on a password change, so
  `useAuth().changePassword()` silently re-authenticates afterward; the user
  stays signed in. Needs no configuration.
- **Forgot / reset password** — `/forgot-password` sends a reset email via
  PocketBase's `requestPasswordReset`; `/reset-password?token=…` is our own
  branded confirm page that calls `confirmPasswordReset`. The forgot page
  always shows the same "check your email" message so it can't be used to probe
  which addresses have accounts.

The forgot/reset flow is **off by default** and gated on a per-site flag,
`NUXT_PUBLIC_PASSWORD_RESET_ENABLED`. While it's off, the "Forgot password?"
link is hidden and `/forgot-password` redirects to `/login`, so a site never
advertises a flow it can't complete. The flag is read at runtime, so flipping it
is an env change + frontend recreate — no rebuild.

### Enabling forgot-password on a site

Run the setup script once per site — it does the PocketBase-side wiring for you
and is safe to re-run:

```bash
node scripts/setup-password-reset.mjs      # or: npm run setup:password-reset
```

It authenticates to the site's PocketBase as a superuser (over `/api`, so it
works even with the `/_/` admin UI behind Cloudflare Access) and:

1. **Retargets the reset email.** PocketBase's default template links to its own
   admin UI (`{APP_URL}/_/#/auth/confirm-password-reset/{TOKEN}`). The script
   rewrites the `users` collection's `resetPasswordTemplate` link to the site's
   **frontend** page — `https://your-site/reset-password?token={TOKEN}`. It must
   be the frontend origin, not `{APP_URL}` (PocketBase's own URL): the page is a
   Nuxt route, and keeping the link off `/_/` is what lets you gate the admin UI
   with Cloudflare Access without breaking reset.
2. **Optionally configures SMTP** (host/port/credentials/sender). Without SMTP no
   reset email is ever sent — the request just silently succeeds.
3. **Sends a test email** so you can confirm delivery before trusting it.
4. **Optionally sets `NUXT_PUBLIC_PASSWORD_RESET_ENABLED=true`** in a `.env` you
   point it at. Redeploy/recreate the **frontend** afterward for the flag to
   take effect (it lives in the Nuxt runtime, not PocketBase).

**Cloudflare Access note:** if you gate the PocketBase admin, scope the policy to
`/_/*` only — never the whole host. The reset flow (and the entire public site)
calls PocketBase under `/api/*`; gating that blackholes everything.

Change-password needs none of this — it works out of the box for any authed user.

## Phase status

- **Phase 1 (in progress)**: Layer extraction, base migration, core components
- **Phase 2**: Custom auth, client login, minimal admin panel (settings
  admin page done — `/admin/settings`; sites needing settings fields beyond
  the base schema shadow this page into their own `pages/admin/settings/`,
  same as any other override)
- **Phase 3**: Production hardening (Caddy, restic backups, monitoring)
- **Phase 4**: Template CLI + docs

See `G:/My Drive/DriveSyncFiles/Vault1910/Agent/Scratch/ClaudePress.md` for the
full proposal and rationale.
