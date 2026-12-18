# Instagram (Phase 5)

MyPersonalAI connects to Instagram through Meta's **official Instagram
Graph API** (Facebook Login). There is no scraping, no password
login, and no unofficial automation.

## Eligibility — read this first

The Graph API only works for an **Instagram professional account
(Business or Creator) linked to a Facebook Page you manage**.

- **Personal Instagram accounts cannot connect.** Meta provides no
  supported API to read or publish to a personal account. The app
  says so honestly instead of pretending.
- To convert: Instagram app → Settings → Account type and tools →
  Switch to professional account (Creator is fine).
- To link a Page: Meta Business Suite (business.facebook.com) →
  Settings → Business assets → Instagram accounts → add your account
  and link it to your Facebook Page. Create a Page first if you do
  not have one (facebook.com/pages/create).
- **Direct messages:** personal-account DM automation is **not
  supported** by Meta and is **not implemented or promised** here.
  (Meta's messaging APIs exist for business accounts in specific
  reviewed use cases; they are out of scope.)
- **App review:** while your Meta app is in *development mode*, only
  people with a role on the app (you, as admin/developer/tester) can
  grant its permissions. That is enough for your own account. To let
  other people's accounts connect, Meta requires App Review for
  `instagram_basic`, `instagram_manage_insights`,
  `instagram_content_publish`, `instagram_manage_comments`,
  `pages_show_list`, `pages_read_engagement` and
  `business_management`, plus business verification. Expect review to
  take days and to require a screencast showing each permission's use.

### Instagram Login API (documented, not implemented)

Meta also offers the newer **Instagram API with Instagram Login**,
which lets professional accounts connect without a Facebook Page
(OAuth at instagram.com, scopes such as `instagram_business_basic`,
`instagram_business_content_publish`). This app implements the
**Graph API / Facebook Login path only**; the Instagram Login path
is noted here so the choice is explicit, not hidden.

## Setup (your own Meta app)

1. Go to developers.facebook.com → My Apps → Create App.
   Choose a type that allows Facebook Login + Instagram Graph API
   (e.g. "Business").
2. In the app dashboard, add the **Facebook Login** product and the
   **Instagram Graph API** product.
3. Facebook Login → Settings → **Valid OAuth Redirect URIs**: add
   exactly
   `http://localhost:5001/api/instagram/oauth/callback`
4. App Settings → Basic: copy the **App ID** and **App Secret**.
5. In `backend/.env` add (never in frontend code, never in git):

   ```
   META_APP_ID=your-app-id
   META_APP_SECRET=your-app-secret
   # Optional overrides:
   # META_OAUTH_REDIRECT_URI=http://localhost:5001/api/instagram/oauth/callback
   # META_GRAPH_VERSION=v21.0
   ```

6. Restart the backend, open MyPersonalAI → Settings → Instagram (or
   the Instagram dashboard) → **Connect Instagram**, and grant access
   with the Facebook account that manages the Page linked to your
   professional Instagram account.

Until steps 1–6 are done the app honestly reports *not configured*
or *not connected*, and nothing is read or published.

## What it does

- **Account**: username, followers / following / media count.
- **Media**: recent posts/reels with likes and comments.
- **Insights**: account reach/views/profile views and per-media
  reach/views/likes/comments/saved/shares **where Meta permits**.
  Some metrics need a minimum follower count or app review; when
  Meta does not return a metric it is shown as *unavailable* with
  the reason — never estimated.
- **Performance analysis**: ranking and averages computed only from
  the real numbers Meta returned.
- **Create assistance** (drafts only): caption generation, hashtag
  generation, content ideas, comment/reply drafts. Generation uses
  the configured AI provider; without one it returns a clearly
  labelled template fallback.
- **Publishing** (approval-gated): single image, reel, or carousel
  (2–10 items) via the official content-publishing flow
  (media container → publish). Media must be at a **public https
  URL** Meta can fetch — the API does not accept local file uploads.
  The approval preview shows the exact URL(s) and caption; success
  is reported only from Meta's response (media id + permalink).
  Meta's publishing limit (typically 50 API posts per 24 hours) and
  rate limits are surfaced as quota errors, not hidden.
- **Comment posting** (approval-gated): post a comment on your own
  media where the API permits (`instagram_manage_comments`).
- **Drafts** are stored locally per account and never publish by
  themselves. Publishing history is in the activity log.

## Tokens & privacy

- The long-lived user token (~60 days) is stored AES-256-GCM
  encrypted per account (`backend/data/users/<id>/instagram-oauth.enc`,
  mode 0600), refreshed by re-exchange when near expiry, and never
  logged or sent to the frontend.
- Disconnect deletes the local token and attempts to revoke the
  app's permissions via the Graph API. You can also remove access
  any time in Facebook → Settings → Business integrations.

## Agent commands

- "How is my Instagram performing?" — read-only analysis.
- "Write a caption for a reel about React hooks" — draft only.
- "Publish https://…/photo.jpg to Instagram with caption "…"" —
  pauses for approval of the exact media + caption.
- "Post a comment on my Instagram post saying "…"" — approval-gated.
