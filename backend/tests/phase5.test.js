// Phase 5 tests — Instagram + YouTube.
// MOCKED-API TESTS: Meta Graph API and Google (YouTube Data /
// Analytics / OAuth) are mocked via fetch overrides; no real
// Meta/Google/network calls happen. Live proof needs the user's
// own Meta app / Google Cloud project and accounts (docs/instagram.md,
// docs/youtube.md). Integration: real Express app on an ephemeral
// port, temp data dir, two accounts. Fictional data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.APP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mypersonalai-phase5-'));
delete process.env.GROQ_API_KEY; // generation must use labelled fallback
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
process.env.META_APP_ID = 'test-meta-app-id';
process.env.META_APP_SECRET = 'test-meta-secret';
process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-google-client-id';
process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-google-secret';

const metaOAuth = require('../src/services/metaOAuth');
const instagram = require('../src/services/instagram');
const youtubeOAuth = require('../src/services/youtubeOAuth');
const youtube = require('../src/services/youtube');
const assistant = require('../src/services/socialAssistant');
const drafts = require('../src/services/socialDrafts');
const permissions = require('../src/services/permissions');
const activity = require('../src/services/activityLog');
const { ruleBasedPlan, repairPlan } = require('../src/services/agentPlanner');
const { runTool, getTool } = require('../src/services/agentTools');
const authService = require('../src/services/authService');
const agentTasks = require('../src/services/agentTasks');
const { executeTask, finishApprovedTask } = require('../src/services/agentExecutor');
const { createApp } = require('../src/app');
const { userDataDir } = require('../src/config/dataDir');

const primary = authService.register({ email: 'primary@example.com', password: 'password-123', name: 'Primary' });
const second = authService.register({ email: 'second@example.com', password: 'password-123', name: 'Second' });
const A = primary.user.id;
const B = second.user.id;

// --- Mocked Meta Graph API -------------------------------------------
const metaCalls = [];
let metaFlags = {};
function jsonRes(data, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    headers: { get: (name) => headers[name.toLowerCase()] || null },
  };
}
async function mockMetaFetch(url, options = {}) {
  const u = new URL(url);
  const method = options.method || 'GET';
  const body = options.body ? JSON.parse(options.body) : null;
  metaCalls.push({ url, method, body, pathname: u.pathname });
  if (u.pathname.endsWith('/oauth/access_token')) {
    if (u.searchParams.get('grant_type') === 'fb_exchange_token') {
      return jsonRes({ access_token: 'long-lived-token', expires_in: 5184000 });
    }
    return jsonRes({ access_token: 'short-lived-token', expires_in: 3600 });
  }
  if (u.pathname.endsWith('/me/accounts')) {
    return jsonRes({
      data: metaFlags.noInstagram
        ? [{ id: 'page-1', name: 'Test Page' }]
        : [{ id: 'page-1', name: 'Test Page', instagram_business_account: { id: 'ig-123', username: 'navnit.test' } }],
    });
  }
  if (u.pathname.endsWith('/me/permissions') && method === 'DELETE') return jsonRes({ success: true });
  if (u.pathname.endsWith('/ig-123/insights')) {
    if (metaFlags.insightsFail) {
      return jsonRes({ error: { message: 'Insights not available for this account', code: 100 } }, 400);
    }
    return jsonRes({
      data: [
        { name: 'reach', period: 'day', total_value: { value: 1234 } },
        { name: 'views', period: 'day', total_value: { value: 5678 } },
        { name: 'profile_views', period: 'day', total_value: { value: 90 } },
      ],
    });
  }
  if (u.pathname.endsWith('/ig-123/content_publishing_limit')) {
    return jsonRes({ data: [{ quota_usage: 3, config: { quota_total: 50 } }] });
  }
  if (u.pathname.endsWith('/ig-123/media') && method === 'GET') {
    return jsonRes({
      data: [
        { id: 'm1', caption: 'First post', media_type: 'IMAGE', media_url: 'https://cdn.example.com/1.jpg', permalink: 'https://instagram.com/p/1/', timestamp: '2026-12-01T00:00:00+0000', like_count: 100, comments_count: 10 },
        { id: 'm2', caption: 'Reel post', media_type: 'VIDEO', media_product_type: 'REELS', thumbnail_url: 'https://cdn.example.com/2.jpg', permalink: 'https://instagram.com/reel/2/', timestamp: '2026-12-02T00:00:00+0000', like_count: 300, comments_count: 30 },
      ],
    });
  }
  if (u.pathname.endsWith('/ig-123/media') && method === 'POST') {
    if (metaFlags.publishQuotaFail) {
      return jsonRes({ error: { message: 'Publishing limit reached', code: 80004 } }, 400);
    }
    return jsonRes({ id: body?.is_carousel_item ? `child-${metaCalls.length}` : 'container-1' });
  }
  if (u.pathname.endsWith('/ig-123/media_publish')) return jsonRes({ id: 'media-new' });
  if (u.pathname.endsWith('/container-1')) return jsonRes({ status_code: 'FINISHED' });
  if (u.pathname.endsWith('/media-new')) return jsonRes({ permalink: 'https://instagram.com/p/ABC/' });
  if (/\/m\d+\/insights$/.test(u.pathname)) {
    return jsonRes({
      data: [
        { name: 'reach', values: [{ value: 900 }] },
        { name: 'views', values: [{ value: 1500 }] },
        { name: 'likes', values: [{ value: 100 }] },
      ],
    });
  }
  if (/\/m\d+\/comments$/.test(u.pathname) && method === 'POST') return jsonRes({ id: 'comment-1' });
  if (u.pathname.endsWith('/ig-123')) {
    return jsonRes({
      id: 'ig-123', username: 'navnit.test', name: 'Navnit Test', biography: 'bio',
      followers_count: 5000, follows_count: 200, media_count: 42,
    });
  }
  return jsonRes({ error: { message: `unmocked Meta path ${u.pathname}`, code: 1 } }, 404);
}
metaOAuth.__setFetchOverride(mockMetaFetch);
instagram.__setFetchOverride(mockMetaFetch);

function connectInstagram(userId) {
  metaOAuth.__writeTokensForTest(userId, {
    accessToken: 'long-lived-token',
    expiresAt: Date.now() + 50 * 24 * 3600 * 1000,
    instagramId: 'ig-123', username: 'navnit.test', pageId: 'page-1', pageName: 'Test Page',
  });
}

// --- Mocked Google / YouTube APIs -------------------------------------
const googleCalls = [];
let googleFlags = {};
const VIDEO_ITEMS = {
  vidLatest1: {
    id: 'vidLatest1',
    snippet: { title: 'Latest Video', description: 'old description', tags: ['react'], categoryId: '22', channelId: 'chan-1', channelTitle: 'Navnit Test', publishedAt: '2026-12-10T00:00:00Z', thumbnails: { medium: { url: 'https://i.ytimg.example/1.jpg' } } },
    statistics: { viewCount: '10000', likeCount: '500', commentCount: '40' },
    contentDetails: { duration: 'PT10M' },
    status: { privacyStatus: 'public', uploadStatus: 'processed' },
  },
  vidSecond1: {
    id: 'vidSecond1',
    snippet: { title: 'Second Video', description: 'second', tags: [], categoryId: '22', channelId: 'chan-1', channelTitle: 'Navnit Test', publishedAt: '2026-12-01T00:00:00Z', thumbnails: {} },
    statistics: { viewCount: '2000', likeCount: '100', commentCount: '5' },
    contentDetails: { duration: 'PT5M' },
    status: { privacyStatus: 'unlisted', uploadStatus: 'processed' },
  },
};
async function mockGoogleFetch(url, options = {}) {
  const u = new URL(url);
  const method = options.method || 'GET';
  let body = null;
  if (typeof options.body === 'string' && options.headers?.['Content-Type'] === 'application/json') {
    try { body = JSON.parse(options.body); } catch { body = options.body; }
  }
  googleCalls.push({ url, method, body, pathname: u.pathname, headers: options.headers || {} });
  if (u.hostname === 'oauth2.googleapis.com' && u.pathname === '/token') {
    return jsonRes({ access_token: 'yt-access-token', refresh_token: 'yt-refresh-token', expires_in: 3600, scope: youtubeOAuth.SCOPES.join(' ') });
  }
  if (u.hostname === 'oauth2.googleapis.com' && u.pathname === '/revoke') return jsonRes({});
  if (u.hostname === 'openidconnect.googleapis.com') return jsonRes({ email: 'primary@example.com' });
  if (u.hostname === 'upload.example.com') {
    // Resumable upload chunk PUT.
    return jsonRes({
      id: 'uploadedVid1',
      snippet: { title: 'Uploaded Title' },
      status: { privacyStatus: 'private', uploadStatus: 'uploaded' },
    }, 201);
  }
  if (googleFlags.quotaFail && u.pathname.includes('/youtube/v3/')) {
    return jsonRes({ error: { message: 'quota exceeded', errors: [{ reason: 'quotaExceeded' }] } }, 403);
  }
  if (u.pathname.endsWith('/upload/youtube/v3/videos')) {
    return jsonRes({}, 200, { location: 'https://upload.example.com/session-1' });
  }
  if (u.pathname.endsWith('/upload/youtube/v3/thumbnails/set')) {
    return jsonRes({ items: [{ default: { url: 'https://i.ytimg.example/thumb.jpg' } }] });
  }
  if (u.pathname.endsWith('/youtube/v3/channels')) {
    return jsonRes({
      items: [{
        id: 'chan-1',
        snippet: { title: 'Navnit Test', customUrl: '@navnittest', description: 'channel', thumbnails: { default: { url: 'https://i.ytimg.example/c.jpg' } } },
        statistics: { subscriberCount: '12000', viewCount: '500000', videoCount: '87', hiddenSubscriberCount: false },
        contentDetails: { relatedPlaylists: { uploads: 'uploads-playlist' } },
      }],
    });
  }
  if (u.pathname.endsWith('/youtube/v3/playlistItems')) {
    const all = [{ contentDetails: { videoId: 'vidLatest1' } }, { contentDetails: { videoId: 'vidSecond1' } }];
    return jsonRes({ items: all.slice(0, Number(u.searchParams.get('maxResults')) || all.length) });
  }
  if (u.pathname.endsWith('/youtube/v3/search')) {
    return jsonRes({ items: [{ id: { videoId: 'vidLatest1' } }] });
  }
  if (u.pathname.endsWith('/youtube/v3/videos') && method === 'GET') {
    const ids = (u.searchParams.get('id') || '').split(',').filter(Boolean);
    return jsonRes({ items: ids.map((id) => VIDEO_ITEMS[id]).filter(Boolean) });
  }
  if (u.pathname.endsWith('/youtube/v3/videos') && method === 'PUT') {
    return jsonRes({
      id: body.id,
      snippet: { ...body.snippet, channelId: 'chan-1', thumbnails: {} },
      statistics: VIDEO_ITEMS[body.id]?.statistics || {},
      status: body.status,
    });
  }
  if (u.hostname === 'youtubeanalytics.googleapis.com') {
    if (googleFlags.analyticsFail) {
      return jsonRes({ error: { message: 'YouTube Analytics API has not been used in project', errors: [{ reason: 'accessNotConfigured' }] } }, 403);
    }
    if ((u.searchParams.get('dimensions') || '').includes('insightTrafficSourceType')) {
      return jsonRes({
        columnHeaders: [{ name: 'insightTrafficSourceType' }, { name: 'views' }],
        rows: [['YT_SEARCH', 800], ['RELATED_VIDEO', 400]],
      });
    }
    return jsonRes({
      columnHeaders: [
        { name: 'day' }, { name: 'views' }, { name: 'estimatedMinutesWatched' },
        { name: 'subscribersGained' }, { name: 'subscribersLost' },
      ],
      rows: [
        ['2026-12-01', 1000, 5000, 50, 5],
        ['2026-12-02', 1500, 7500, 70, 3],
      ],
    });
  }
  return jsonRes({ error: { message: `unmocked Google path ${u.pathname}` } }, 404);
}
youtubeOAuth.__setFetchOverride(mockGoogleFetch);
youtube.__setFetchOverride(mockGoogleFetch);

function connectYouTube(userId) {
  youtubeOAuth.__writeTokensForTest(userId, {
    refreshToken: 'yt-refresh-token', accessToken: 'yt-access-token',
    expiresAt: Date.now() + 3600 * 1000, account: 'primary@example.com',
  });
}

// --- Permissions + planner ---------------------------------------------
test('permissions: phase 5 reads read-only, publish/upload/update consequential; classifier agrees', () => {
  for (const name of ['instagram_account', 'instagram_media', 'instagram_insights', 'instagram_performance', 'generate_caption', 'generate_hashtags', 'generate_content_ideas', 'draft_comment', 'youtube_channel', 'youtube_videos', 'youtube_analytics', 'youtube_performance', 'generate_youtube_metadata']) {
    assert.equal(permissions.classifyTool(name).classification, 'read-only', name);
    assert.equal(getTool(name).readOnly, true, name);
  }
  for (const name of ['publish_instagram', 'post_instagram_comment', 'upload_youtube_video', 'update_youtube_metadata', 'set_youtube_thumbnail']) {
    assert.equal(permissions.classifyTool(name).classification, 'consequential', name);
    assert.equal(getTool(name).needsApproval, true, name);
  }
  assert.equal(permissions.classifySensitivity('Prepare a YouTube title and description for my latest video').sensitive, false);
  assert.equal(permissions.classifySensitivity('How is my Instagram performing?').sensitive, false);
  assert.equal(permissions.classifySensitivity('Write a caption for my reel').sensitive, false);
  assert.equal(permissions.classifySensitivity('Upload this video to YouTube').sensitive, true);
  assert.equal(permissions.classifySensitivity('Publish this photo to Instagram').sensitive, true);
  assert.equal(permissions.classifySensitivity('Update the title of my YouTube video').sensitive, true);
});

test('planner: social read/generate plans are read-only; publish/upload gated; missing exacts clarify', () => {
  const meta = ruleBasedPlan('Prepare a YouTube title and description for my latest video');
  assert.equal(meta.kind, 'generate_youtube_metadata');
  assert.equal(meta.needsApproval, false);
  assert.equal(meta.steps[0].args.latest, true);

  const perf = ruleBasedPlan('How is my Instagram performing?');
  assert.equal(perf.kind, 'instagram_performance');
  assert.equal(perf.needsApproval, false);

  const pub = ruleBasedPlan('Publish https://example.com/photo.jpg to Instagram with caption "Hello world"');
  assert.equal(pub.kind, 'publish_instagram');
  assert.equal(pub.needsApproval, true);
  assert.deepEqual(pub.steps[0].args.mediaUrls, ['https://example.com/photo.jpg']);
  assert.equal(pub.steps[0].args.caption, 'Hello world');

  const noUrl = ruleBasedPlan('Publish my photo to Instagram');
  assert.equal(noUrl.kind, 'clarify');
  assert.match(noUrl.clarification, /public https URL/);

  const upload = ruleBasedPlan('Upload /tmp/video.mp4 to YouTube titled "My Video" public');
  assert.equal(upload.kind, 'upload_youtube_video');
  assert.equal(upload.needsApproval, true);
  assert.equal(upload.steps[0].args.metadata.privacyStatus, 'public');

  const noPath = ruleBasedPlan('Upload my video to YouTube');
  assert.equal(noPath.kind, 'clarify');

  const update = ruleBasedPlan('Update the title of my latest video to "New Title"');
  assert.equal(update.kind, 'update_youtube_metadata');
  assert.equal(update.needsApproval, true);
  assert.equal(update.steps[1].args.changes.title, 'New Title');

  // A model plan proposing a social mutation is rejected.
  const modelPlan = { kind: 'answer', steps: [{ tool: 'publish_instagram', args: { mediaUrls: ['https://example.com/x.jpg'] } }], needsApproval: false };
  assert.equal(repairPlan(modelPlan, 'publish something'), null);
});

// --- Instagram OAuth (mocked Meta) --------------------------------------
test('instagram oauth (mocked Meta): auth URL scopes/state, code->long-lived exchange, encrypted at rest', async () => {
  const url = metaOAuth.buildAuthUrl(A);
  const u = new URL(url);
  assert.equal(u.hostname, 'www.facebook.com');
  assert.equal(u.searchParams.get('client_id'), 'test-meta-app-id');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:5001/api/instagram/oauth/callback');
  assert.match(u.searchParams.get('scope'), /instagram_content_publish/);
  const state = u.searchParams.get('state');
  assert.ok(state);

  metaCalls.length = 0;
  const result = await metaOAuth.handleCallback(A, { code: 'auth-code', state });
  assert.equal(result.connected, true);
  assert.equal(result.account, 'navnit.test');
  // Short-lived then long-lived exchange, then Page/IG resolution.
  assert.ok(metaCalls.some((c) => c.pathname.endsWith('/oauth/access_token') && !c.url.includes('fb_exchange_token')));
  assert.ok(metaCalls.some((c) => c.url.includes('grant_type=fb_exchange_token')));
  assert.ok(metaCalls.some((c) => c.pathname.endsWith('/me/accounts')));
  const status = metaOAuth.getStatus(A);
  assert.equal(status.connected, true);
  assert.equal(status.account, 'navnit.test');
  // Token encrypted at rest: the file never contains the plaintext.
  const raw = fs.readFileSync(path.join(userDataDir(A), 'instagram-oauth.enc'), 'utf8');
  assert.ok(!raw.includes('long-lived-token'));
  assert.ok(raw.startsWith('v1.'));
});

test('instagram oauth (mocked Meta): bad state rejected; no linked professional account is honest ineligible', async () => {
  await assert.rejects(metaOAuth.handleCallback(B, { code: 'x', state: 'bogus' }), /invalid or has expired/);
  metaFlags = { noInstagram: true };
  const url = metaOAuth.buildAuthUrl(B);
  const state = new URL(url).searchParams.get('state');
  await assert.rejects(
    metaOAuth.handleCallback(B, { code: 'auth-code', state }),
    /No Instagram professional account linked to a Facebook Page/
  );
  metaFlags = {};
  assert.equal(metaOAuth.getStatus(B).connected, false);
  assert.equal(fs.existsSync(path.join(userDataDir(B), 'instagram-oauth.enc')), false);
});

test('instagram reads (mocked Meta): account/media/insights/performance parsing, real numbers only', async () => {
  connectInstagram(A);
  const account = await instagram.getAccount(A);
  assert.equal(account.username, 'navnit.test');
  assert.equal(account.followersCount, 5000);
  assert.equal(account.mediaCount, 42);

  const media = await instagram.listMedia(A, { limit: 10 });
  assert.equal(media.length, 2);
  assert.equal(media[1].likeCount, 300);

  const insights = await instagram.getAccountInsights(A);
  assert.equal(insights.available, true);
  assert.equal(insights.metrics.reach, 1234);
  assert.ok(insights.unavailable.includes('accounts_engaged'));

  const mediaInsights = await instagram.getMediaInsights(A, 'm1');
  assert.equal(mediaInsights.metrics.views, 1500);

  const perf = await instagram.analyzePerformance(A);
  assert.equal(perf.topMedia[0].id, 'm2'); // 330 engagement > 110
  assert.equal(perf.averageEngagementPerPost, 220);
  assert.equal(perf.engagementRatePercent, 4.4);

  const quota = await instagram.publishingQuota(A);
  assert.deepEqual(quota, { available: true, quotaUsage: 3, quotaTotal: 50 });
});

test('instagram insights unavailable is honest, not invented (mocked Meta failure)', async () => {
  connectInstagram(A);
  metaFlags = { insightsFail: true };
  const insights = await instagram.getAccountInsights(A);
  assert.equal(insights.available, false);
  assert.deepEqual(insights.metrics, {});
  assert.match(insights.reason, /did not return account insights/);
  metaFlags = {};
});

test('instagram publish (mocked Meta): container -> publish -> permalink; activity recorded', async () => {
  connectInstagram(A);
  metaCalls.length = 0;
  const result = await instagram.publish(A, {
    mediaType: 'image', mediaUrls: ['https://example.com/photo.jpg'], caption: 'Hello',
  });
  assert.equal(result.published, true);
  assert.equal(result.mediaId, 'media-new');
  assert.equal(result.permalink, 'https://instagram.com/p/ABC/');
  const container = metaCalls.find((c) => c.pathname.endsWith('/ig-123/media') && c.method === 'POST');
  assert.equal(container.body.image_url, 'https://example.com/photo.jpg');
  assert.equal(container.body.caption, 'Hello');
  const publishCall = metaCalls.find((c) => c.pathname.endsWith('/media_publish'));
  assert.equal(publishCall.body.creation_id, 'container-1');
  assert.ok(activity.list(A).some((e) => e.action === 'instagram_published' && /media-new/.test(e.details)));
});

test('instagram publish validation + quota error surfacing (mocked Meta)', async () => {
  connectInstagram(A);
  assert.throws(
    () => instagram.validatePublishInput({ mediaType: 'image', mediaUrls: ['http://example.com/x.jpg'] }),
    /public https/
  );
  assert.throws(
    () => instagram.validatePublishInput({ mediaType: 'carousel', mediaUrls: ['https://example.com/x.jpg'] }),
    /between 2 and 10/
  );
  metaFlags = { publishQuotaFail: true };
  await assert.rejects(
    instagram.publish(A, { mediaType: 'image', mediaUrls: ['https://example.com/x.jpg'], caption: '' }),
    (err) => err.code === 'instagram_quota' && /quota/i.test(err.message)
  );
  metaFlags = {};
  assert.ok(activity.list(A).some((e) => e.action === 'instagram_publish_failed'));
});

test('instagram comment posting (mocked Meta) + not-connected honesty', async () => {
  connectInstagram(A);
  const result = await instagram.postComment(A, { mediaId: 'm1', message: 'Great post!' });
  assert.equal(result.commentId, 'comment-1');
  await assert.rejects(instagram.getAccount(B), /not connected/);
});

// --- YouTube OAuth (mocked Google) ---------------------------------------
test('youtube oauth (mocked Google): auth URL scopes/state, token exchange, encrypted at rest', async () => {
  const url = youtubeOAuth.buildAuthUrl(A);
  const u = new URL(url);
  assert.equal(u.hostname, 'accounts.google.com');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:5001/api/youtube/oauth/callback');
  const scope = u.searchParams.get('scope');
  for (const s of ['youtube.readonly', 'youtube.upload', 'auth/youtube', 'yt-analytics.readonly']) {
    assert.ok(scope.includes(s), s);
  }
  const state = u.searchParams.get('state');
  const result = await youtubeOAuth.handleCallback(A, { code: 'auth-code', state });
  assert.equal(result.connected, true);
  assert.equal(result.account, 'primary@example.com');
  const raw = fs.readFileSync(path.join(userDataDir(A), 'youtube-oauth.enc'), 'utf8');
  assert.ok(!raw.includes('yt-refresh-token'));
  await assert.rejects(youtubeOAuth.handleCallback(B, { code: 'x', state: 'bogus' }), /invalid or has expired/);
});

test('youtube reads (mocked Google): channel/videos/search/video parsing', async () => {
  connectYouTube(A);
  const channel = await youtube.getChannel(A);
  assert.equal(channel.title, 'Navnit Test');
  assert.equal(channel.subscriberCount, 12000);
  assert.equal(channel.viewCount, 500000);

  const { videos } = await youtube.listVideos(A, { limit: 10 });
  assert.equal(videos.length, 2);
  assert.equal(videos[0].title, 'Latest Video');
  assert.equal(videos[0].viewCount, 10000);
  assert.equal(videos[0].url, 'https://www.youtube.com/watch?v=vidLatest1');

  const found = await youtube.searchChannelVideos(A, { query: 'Latest' });
  assert.equal(found.videos.length, 1);

  const video = await youtube.getVideo(A, 'vidSecond1');
  assert.equal(video.privacyStatus, 'unlisted');
  await assert.rejects(youtube.getChannel(B), /not connected/);
});

test('youtube analytics (mocked Google): totals + traffic sources; unavailable honest', async () => {
  connectYouTube(A);
  const analytics = await youtube.getAnalytics(A);
  assert.equal(analytics.available, true);
  assert.equal(analytics.daily.totals.views, 2500);
  assert.equal(analytics.daily.totals.estimatedMinutesWatched, 12500);
  assert.equal(analytics.daily.totals.subscribersGained, 120);
  assert.equal(analytics.trafficSources.rows[0].insightTrafficSourceType, 'YT_SEARCH');

  googleFlags = { analyticsFail: true };
  const unavailable = await youtube.getAnalytics(A);
  assert.equal(unavailable.available, false);
  assert.match(unavailable.reason, /did not return a report/);
  googleFlags = {};

  const perf = await youtube.analyzePerformance(A);
  assert.equal(perf.topVideos[0].id, 'vidLatest1');
  assert.equal(perf.averageViewsPerVideo, 6000);
});

test('youtube quota errors surface honestly (mocked Google)', async () => {
  connectYouTube(A);
  googleFlags = { quotaFail: true };
  await assert.rejects(
    youtube.getChannel(A),
    (err) => err.code === 'youtube_quota' && /10,000 units\/day/.test(err.message)
  );
  googleFlags = {};
});

// --- Generation fallback (no AI key in this process) ----------------------
test('generation fallback is labelled degraded, never passed off as AI', async () => {
  const caption = await assistant.generateCaption({ topic: 'launching my college discovery app' });
  assert.equal(caption.degraded, true);
  assert.equal(caption.source, 'template-fallback');
  assert.ok(caption.caption.includes('launching my college discovery app'));
  assert.ok(caption.hashtags.length > 0);

  const tags = await assistant.generateHashtags({ topic: 'React hooks tutorial' });
  assert.ok(tags.hashtags.includes('#react'));

  const meta = await assistant.generateYouTubeMetadata({ topic: 'React hooks explained' });
  assert.equal(meta.degraded, true);
  assert.match(meta.metadata, /TITLE OPTIONS:/);
  assert.match(meta.metadata, /PINNED COMMENT:/);

  const ideas = await assistant.generateContentIdeas({ topic: 'student productivity', platform: 'youtube' });
  assert.match(ideas.ideas, /student productivity/);

  const comment = await assistant.draftComment({ context: 'Great tutorial!' });
  assert.ok(comment.draft.length > 0);
});

// --- YouTube writes (mocked Google) ---------------------------------------
test('youtube upload (mocked Google): resumable initiation payload, chunk PUT, progress, verified id', async () => {
  connectYouTube(A);
  const file = path.join(os.tmpdir(), `phase5-video-${Date.now()}.mp4`);
  fs.writeFileSync(file, Buffer.alloc(1024, 7));
  googleCalls.length = 0;
  const progress = [];
  const result = await youtube.uploadVideo(A, {
    filePath: file, fileName: 'video.mp4', mimeType: 'video/mp4',
    metadata: { title: 'Uploaded Title', description: 'desc', tags: ['react'], privacyStatus: 'unlisted', categoryId: '22' },
    onProgress: (p) => progress.push(p),
  });
  assert.equal(result.uploaded, true);
  assert.equal(result.videoId, 'uploadedVid1');
  assert.equal(result.url, 'https://www.youtube.com/watch?v=uploadedVid1');
  assert.match(result.note, /audit/);
  const init = googleCalls.find((c) => c.pathname.endsWith('/upload/youtube/v3/videos'));
  assert.equal(init.headers['X-Upload-Content-Length'], '1024');
  assert.equal(init.body.snippet.title, 'Uploaded Title');
  assert.equal(init.body.status.privacyStatus, 'unlisted');
  const put = googleCalls.find((c) => c.method === 'PUT' && c.url.includes('upload.example.com'));
  assert.equal(put.headers['Content-Range'], 'bytes 0-1023/1024');
  assert.equal(progress[progress.length - 1].percent, 100);
  assert.ok(activity.list(A).some((e) => e.action === 'youtube_uploaded'));
  fs.unlinkSync(file);
});

test('youtube metadata update preview before/after + update body (mocked Google)', async () => {
  connectYouTube(A);
  const preview = await youtube.previewMetadataUpdate(A, 'vidLatest1', { title: 'New Title' });
  assert.equal(preview.before.title, 'Latest Video');
  assert.equal(preview.after.title, 'New Title');
  assert.equal(preview.after.description, 'old description'); // merged, not wiped
  assert.equal(preview.after.privacyStatus, 'public');

  googleCalls.length = 0;
  const result = await youtube.updateMetadata(A, { videoId: 'vidLatest1', metadata: preview.after });
  assert.equal(result.updated, true);
  assert.equal(result.video.title, 'New Title');
  const put = googleCalls.find((c) => c.method === 'PUT' && c.pathname.endsWith('/youtube/v3/videos'));
  assert.equal(put.body.id, 'vidLatest1');
  assert.equal(put.body.snippet.categoryId, '22');
});

test('youtube thumbnail set + 2MB limit (mocked Google)', async () => {
  connectYouTube(A);
  const file = path.join(os.tmpdir(), `phase5-thumb-${Date.now()}.jpg`);
  fs.writeFileSync(file, Buffer.alloc(2048, 3));
  const result = await youtube.setThumbnail(A, { videoId: 'vidLatest1', filePath: file });
  assert.equal(result.updated, true);
  fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024 + 1, 3));
  await assert.rejects(youtube.setThumbnail(A, { videoId: 'vidLatest1', filePath: file }), /under 2 MB/);
  fs.unlinkSync(file);
});

// --- Drafts + tools --------------------------------------------------------
test('social drafts: CRUD + per-account isolation', () => {
  const draft = drafts.createDraft(A, { platform: 'instagram', caption: 'hello', hashtags: ['#React'] });
  assert.deepEqual(draft.hashtags, ['React']);
  assert.equal(drafts.listDrafts(B, { platform: 'instagram' }).length, 0);
  assert.throws(() => drafts.getDraft(B, draft.id), /could not be found/);
  const updated = drafts.updateDraft(A, draft.id, { caption: 'hello again' });
  assert.equal(updated.caption, 'hello again');
  drafts.deleteDraft(A, draft.id);
  assert.equal(drafts.listDrafts(A).filter((d) => d.id === draft.id).length, 0);
});

test('tools: phase 5 mutations refuse without approval; reads work (mocked APIs)', async () => {
  connectInstagram(A);
  connectYouTube(A);
  await assert.rejects(runTool('publish_instagram', { mediaUrls: ['https://example.com/x.jpg'], userId: A }), /requires approval/);
  await assert.rejects(runTool('upload_youtube_video', { filePath: '/tmp/x.mp4', metadata: { title: 'x' }, userId: A }), /requires approval/);
  await assert.rejects(runTool('update_youtube_metadata', { videoId: 'vidLatest1', metadata: { title: 'x' }, userId: A }), /requires approval/);
  const account = await runTool('instagram_account', { userId: A });
  assert.equal(account.account.username, 'navnit.test');
  const channel = await runTool('youtube_channel', { userId: A });
  assert.equal(channel.channel.subscriberCount, 12000);
});

// --- Agent end-to-end -------------------------------------------------------
async function runAgent(instruction, userId) {
  const task = agentTasks.createTask(instruction, { userId, supabaseOwnerId: null });
  await executeTask(task.id);
  return agentTasks.getTask(task.id, userId);
}

test('agent: "prepare a YouTube title and description for my latest video" is read+generate, no approval (mocked Google)', async () => {
  connectYouTube(A);
  const task = await runAgent('Prepare a YouTube title and description for my latest video', A);
  assert.equal(task.status, 'completed');
  assert.match(task.summary, /Latest Video/);
  assert.match(task.summary, /draft only/);
});

test('agent: instagram publish pauses with exact preview; approve publishes (mocked Meta)', async () => {
  connectInstagram(A);
  metaCalls.length = 0;
  const task = await runAgent('Publish https://example.com/photo.jpg to Instagram with caption "Agent hello"', A);
  assert.equal(task.status, 'awaiting_approval', task.errorMessage || '');
  assert.equal(task.toolResults.social_preview.kind, 'instagram_publish');
  assert.equal(task.toolResults.social_preview.caption, 'Agent hello');
  assert.equal(metaCalls.filter((c) => c.pathname.endsWith('/media_publish')).length, 0);
  agentTasks.approveTask(task.id, A);
  const finished = await finishApprovedTask(task.id);
  assert.equal(finished.status, 'completed');
  assert.match(finished.summary, /Published to Instagram/);
  assert.equal(metaCalls.filter((c) => c.pathname.endsWith('/media_publish')).length, 1);
});

test('agent: youtube metadata update pauses with before/after; approve updates exactly it (mocked Google)', async () => {
  connectYouTube(A);
  googleCalls.length = 0;
  const task = await runAgent('Update the title of my latest video to "Agent New Title"', A);
  assert.equal(task.status, 'awaiting_approval', task.errorMessage || '');
  assert.equal(task.toolResults.social_preview.kind, 'youtube_metadata_update');
  assert.equal(task.toolResults.social_preview.before.title, 'Latest Video');
  assert.equal(task.toolResults.social_preview.after.title, 'Agent New Title');
  assert.equal(googleCalls.filter((c) => c.method === 'PUT').length, 0);
  agentTasks.approveTask(task.id, A);
  const finished = await finishApprovedTask(task.id);
  assert.equal(finished.status, 'completed');
  assert.match(finished.summary, /Agent New Title/);
  assert.equal(googleCalls.filter((c) => c.method === 'PUT' && c.pathname.endsWith('/youtube/v3/videos')).length, 1);
});

test('agent: publish without connection fails honestly before approval', async () => {
  await metaOAuth.disconnect(B);
  const task = await runAgent('Publish https://example.com/photo.jpg to Instagram with caption "Hi"', B);
  assert.equal(task.status, 'failed');
  assert.match(task.errorMessage, /not connected|not configured/);
  assert.match(task.errorMessage, /Nothing was published/);
});

// --- HTTP integration --------------------------------------------------------
let server;
let base;
function req(method, p, { token, body, rawBody, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const data = rawBody || (body ? JSON.stringify(body) : null);
    const r = http.request(`${base}${p}`, {
      method,
      headers: {
        'X-MyPersonalAI-Client': 'web',
        ...(data ? { 'Content-Type': contentType || 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* plain */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
function multipart(fields, fileField, fileName, fileBytes, mime) {
  const boundary = `----phase5${Date.now()}`;
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName}"\r\nContent-Type: ${mime}\r\n\r\n`));
  parts.push(fileBytes);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
test.before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('http: phase 5 endpoints are 401 unauthenticated; statuses honest', async () => {
  for (const p of ['/api/instagram/status', '/api/instagram/account', '/api/instagram/drafts', '/api/youtube/status', '/api/youtube/channel', '/api/youtube/videos', '/api/youtube/analytics']) {
    assert.equal((await req('GET', p)).status, 401, p);
  }
  const ig = await req('GET', '/api/instagram/status', { token: second.token });
  assert.equal(ig.status, 200);
  assert.equal(ig.json.instagram.connected, false);
  assert.equal(ig.json.instagram.configured, true); // test env credentials
  assert.match(ig.json.instagram.detail, /professional/);
  const yt = await req('GET', '/api/youtube/status', { token: second.token });
  assert.equal(yt.json.youtube.connected, false);
  // Not-connected reads fail honestly, never with invented data.
  assert.equal((await req('GET', '/api/instagram/account', { token: second.token })).status, 409);
  assert.equal((await req('GET', '/api/youtube/channel', { token: second.token })).status, 409);
});

test('http: instagram publish requires bound approval token; tampered payload rejected (mocked Meta)', async () => {
  connectInstagram(A);
  const payload = { mediaType: 'image', mediaUrls: ['https://example.com/photo.jpg'], caption: 'HTTP hello' };
  const unapproved = await req('POST', '/api/instagram/publish', { token: primary.token, body: payload });
  assert.equal(unapproved.status, 403);

  const preview = await req('POST', '/api/instagram/publish/preview', { token: primary.token, body: payload });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.preview.caption, 'HTTP hello');
  const tampered = await req('POST', '/api/instagram/publish', {
    token: primary.token,
    body: { ...payload, caption: 'Sneaky change', approvalToken: preview.json.approvalToken },
  });
  assert.equal(tampered.status, 403);

  const preview2 = await req('POST', '/api/instagram/publish/preview', { token: primary.token, body: payload });
  const published = await req('POST', '/api/instagram/publish', {
    token: primary.token,
    body: { ...payload, approvalToken: preview2.json.approvalToken },
  });
  assert.equal(published.status, 201);
  assert.equal(published.json.result.permalink, 'https://instagram.com/p/ABC/');

  const history = await req('GET', '/api/instagram/history', { token: primary.token });
  assert.ok(history.json.history.some((e) => e.action === 'instagram_published'));
  const historyB = await req('GET', '/api/instagram/history', { token: second.token });
  assert.equal(historyB.json.history.filter((e) => e.action === 'instagram_published').length, 0);
});

test('http: youtube upload preview binds exact file+metadata; tamper rejected; job completes (mocked Google)', async () => {
  connectYouTube(A);
  const fileBytes = Buffer.alloc(2048, 9);
  const { body, contentType } = multipart(
    { title: 'HTTP Upload', description: 'desc', tags: '["react"]', privacyStatus: 'private', categoryId: '22' },
    'video', 'clip.mp4', fileBytes, 'video/mp4'
  );
  const preview = await req('POST', '/api/youtube/upload/preview', {
    token: primary.token, rawBody: body, contentType,
  });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.preview.size, 2048);
  assert.ok(preview.json.preview.sha256);
  assert.equal(preview.json.preview.metadata.privacyStatus, 'private');

  const metadata = { title: 'HTTP Upload', description: 'desc', tags: ['react'], privacyStatus: 'private', categoryId: '22' };
  const tampered = await req('POST', '/api/youtube/upload', {
    token: primary.token,
    body: {
      pendingId: preview.json.preview.pendingId,
      metadata: { ...metadata, privacyStatus: 'public' },
      approvalToken: preview.json.approvalToken,
    },
  });
  assert.equal(tampered.status, 403);

  // Fresh preview (token was consumed by the tamper attempt).
  const again = multipart(
    { title: 'HTTP Upload', description: 'desc', tags: '["react"]', privacyStatus: 'private', categoryId: '22' },
    'video', 'clip.mp4', fileBytes, 'video/mp4'
  );
  const preview2 = await req('POST', '/api/youtube/upload/preview', {
    token: primary.token, rawBody: again.body, contentType: again.contentType,
  });
  const started = await req('POST', '/api/youtube/upload', {
    token: primary.token,
    body: { pendingId: preview2.json.preview.pendingId, metadata, approvalToken: preview2.json.approvalToken },
  });
  assert.equal(started.status, 202, started.text);
  // Poll the job to completion (mocked upload is instant).
  let job = null;
  for (let i = 0; i < 50; i += 1) {
    const res = await req('GET', `/api/youtube/upload/${started.json.job.id}`, { token: primary.token });
    job = res.json.job;
    if (job.status !== 'uploading') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(job.status, 'completed');
  assert.equal(job.percent, 100);
  assert.equal(job.result.videoId, 'uploadedVid1');
  // Another account cannot see the job.
  assert.equal((await req('GET', `/api/youtube/upload/${started.json.job.id}`, { token: second.token })).status, 404);
});

test('http: youtube metadata update preview/tamper/exact + drafts isolation (mocked Google)', async () => {
  connectYouTube(A);
  const preview = await req('POST', '/api/youtube/videos/vidLatest1/metadata/preview', {
    token: primary.token, body: { title: 'HTTP New Title' },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.preview.before.title, 'Latest Video');
  assert.equal(preview.json.preview.after.title, 'HTTP New Title');

  const tampered = await req('PUT', '/api/youtube/videos/vidLatest1/metadata', {
    token: primary.token,
    body: { metadata: { ...preview.json.preview.after, title: 'Sneaky' }, approvalToken: preview.json.approvalToken },
  });
  assert.equal(tampered.status, 403);

  const preview2 = await req('POST', '/api/youtube/videos/vidLatest1/metadata/preview', {
    token: primary.token, body: { title: 'HTTP New Title' },
  });
  const updated = await req('PUT', '/api/youtube/videos/vidLatest1/metadata', {
    token: primary.token,
    body: { metadata: preview2.json.preview.after, approvalToken: preview2.json.approvalToken },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.result.video.title, 'HTTP New Title');

  const draft = await req('POST', '/api/youtube/drafts', {
    token: primary.token, body: { title: 'Draft title', description: 'draft desc' },
  });
  assert.equal(draft.status, 201);
  const draftsB = await req('GET', '/api/youtube/drafts', { token: second.token });
  assert.ok(!draftsB.json.drafts.some((d) => d.id === draft.json.draft.id));
});

test('disconnect deletes local tokens (mocked revoke)', async () => {
  connectInstagram(A);
  connectYouTube(A);
  await metaOAuth.disconnect(A);
  await youtubeOAuth.disconnect(A);
  assert.equal(metaOAuth.getStatus(A).connected, false);
  assert.equal(youtubeOAuth.getStatus(A).connected, false);
  assert.equal(fs.existsSync(path.join(userDataDir(A), 'instagram-oauth.enc')), false);
  assert.equal(fs.existsSync(path.join(userDataDir(A), 'youtube-oauth.enc')), false);
});
