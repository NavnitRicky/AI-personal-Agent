# YouTube (Phase 5)

MyPersonalAI connects to YouTube through Google's **official YouTube
Data API v3** and **YouTube Analytics API**, using your own Google
Cloud project and OAuth client (the same client as Gmail/Calendar
OAuth, with its own consent and token file).

## Setup (your own Google Cloud project)

1. Go to console.cloud.google.com → create or select a project.
2. APIs & Services → Library → enable **both**:
   - **YouTube Data API v3**
   - **YouTube Analytics API**
3. APIs & Services → OAuth consent screen: configure it (External is
   fine). While the app is in *Testing* mode, add your own Google
   account under **Test users** — only test users can connect until
   Google verifies the app.
4. APIs & Services → Credentials → your OAuth 2.0 Web client →
   **Authorised redirect URIs**: add exactly
   `http://localhost:5001/api/youtube/oauth/callback`
   (in addition to the Gmail/Calendar URIs if you use those).
5. In `backend/.env` (never in frontend code, never in git):

   ```
   GOOGLE_OAUTH_CLIENT_ID=your-client-id.apps.googleusercontent.com
   GOOGLE_OAUTH_CLIENT_SECRET=your-client-secret
   # Optional override:
   # GOOGLE_YOUTUBE_OAUTH_REDIRECT_URI=http://localhost:5001/api/youtube/oauth/callback
   ```

6. Restart the backend, open MyPersonalAI → Settings → YouTube (or
   the YouTube dashboard) → **Connect YouTube**, and grant access
   with the Google account that owns your channel.

### Scopes requested

| Scope | Why |
|---|---|
| `youtube.readonly` | channel + video reads |
| `youtube.upload` | video uploads |
| `youtube` | manage your videos (metadata, thumbnails) |
| `yt-analytics.readonly` | analytics reports |
| `openid`, `email` | show which account is connected |

Until setup is done the app honestly reports *not configured* or
*not connected*, and nothing is read, uploaded or changed.

## Quota and the upload audit — read this

- **Quota:** the Data API default quota is **10,000 units/day per
  Google Cloud project**, resetting at midnight Pacific. An upload
  costs ~1,600 units, a search ~100, most reads 1–3. Quota errors
  are surfaced honestly in the app; requesting more quota is a
  Google Cloud form, not something the app can bypass.
- **Uploads locked to private:** videos uploaded through the API
  from a project that has **not passed YouTube's API audit** are
  locked to **private**, whatever privacy you request. To publish
  public/unlisted uploads via the API, the project must pass
  Google's audit (YouTube API Services → audit form; expect it to
  require a working demo and policy compliance). Until then: upload
  here, then flip privacy in YouTube Studio. The app states this in
  every upload preview and result.

## What it does

- **Channel**: title, subscribers (or *hidden*, when the channel
  hides the count), total views, video count.
- **Videos**: uploads list, search within your channel, per-video
  views/likes/comments/privacy.
- **Analytics** (last 28 days by default): views, watch minutes,
  subscribers gained/lost, traffic sources — where the Analytics API
  returns them. If the Analytics API is not enabled or the channel
  has no data, that is shown as *unavailable* with the reason.
- **Performance analysis**: rankings/averages from real API numbers
  only.
- **Metadata generation** (draft only): title options, description,
  tags, hashtags, pinned-comment draft — optionally grounded in your
  latest video's real title/description. Uses the configured AI
  provider; without one, a clearly labelled template fallback.
- **Upload** (approval-gated): resumable upload protocol with real
  progress (bytes sent). The approval preview binds to the exact
  file (name, size, SHA-256) + title/description/tags + **privacy**;
  changing anything after the preview invalidates the approval.
  Success is reported only from Google's response (video id/URL).
- **Metadata update** (approval-gated): exact before/after preview
  for title/description/tags/privacy.
- **Thumbnail set** (approval-gated): JPG/PNG under 2 MB, bound to
  the exact image bytes. (Custom thumbnails require a verified
  channel on YouTube's side.)
- **Drafts** are stored locally per account; upload/update history
  is in the activity log.

## Tokens & privacy

- OAuth tokens are stored AES-256-GCM encrypted per account
  (`backend/data/users/<id>/youtube-oauth.enc`, mode 0600), refreshed
  automatically, never logged, never sent to the frontend.
- Disconnect deletes the local token and attempts Google revoke.
  You can also remove access at myaccount.google.com → Third-party
  access.

## Agent commands

- "Prepare a YouTube title and description for my latest video" —
  read + generate + preview draft; nothing is changed.
- "Show my YouTube analytics" — read-only.
- "Upload /path/to/video.mp4 to YouTube titled "…" public" — pauses
  for approval of the exact file + metadata + privacy.
- "Update the title of my latest video to "…"" — pauses with the
  exact before/after.
