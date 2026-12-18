// Instagram Graph API client (Phase 5) — plain fetch, no SDK.
//
// Reads: account (username, followers/following/media count), media
// list, per-media + account insights where Meta permits them.
// Publishing: the official content-publishing flow — create a media
// container (image / reel / carousel), poll container status for
// video, then media_publish. Success is reported ONLY from Meta's
// response (published media id, then permalink fetched back).
// Comment posting uses the comments edge (professional accounts,
// instagram_manage_comments) and is approval-gated by callers.
//
// Honesty rules: every number comes from a real API response;
// metrics Meta does not return are reported as unavailable with the
// reason, never estimated. Rate-limit / publishing-quota errors
// (Meta error codes 4, 17, 32, 613, 80004 etc.) are surfaced as
// quota errors, not retried silently. Callers MUST have approval
// before publish/postComment (approvalGate token in routes, agent
// executor pause) — this module records activity but does not gate,
// mirroring googleCalendar/emailService.
const oauth = require('./metaOAuth');
const { storeError, cleanText } = require('./localStore');
const activity = require('./activityLog');

let fetchOverride = null;
const CONTAINER_POLL_MS = 3000;
const CONTAINER_POLL_MAX = 40; // ~2 minutes for reel processing

function doFetch(url, options) {
  return (fetchOverride || fetch)(url, options);
}

const QUOTA_CODES = new Set([4, 17, 32, 613, 80004, 9007]);

async function requireToken(userId) {
  const token = await oauth.getAccessToken(userId);
  if (!token) {
    const err = storeError(
      oauth.isConfigured()
        ? 'Instagram is not connected for this account. Connect it in Settings → Instagram first. Nothing was read or changed.'
        : 'Instagram is not configured (no Meta app credentials in backend/.env — see docs/instagram.md). Nothing was read or changed.',
      409
    );
    err.code = 'instagram_not_connected';
    throw err;
  }
  return token;
}

async function graph(userId, pathAndQuery, { method = 'GET', body = null } = {}) {
  const token = await requireToken(userId);
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const url = `${oauth.graphBase()}${pathAndQuery}${sep}access_token=${encodeURIComponent(token.accessToken)}`;
  const res = await doFetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const meta = data.error || {};
    const isQuota = QUOTA_CODES.has(meta.code) || /rate limit|quota|too many/i.test(meta.message || '');
    const err = storeError(
      isQuota
        ? `Instagram rate limit / publishing quota reached: ${meta.message || 'Meta refused the request.'} Wait and try again later — nothing was published.`
        : meta.message || `Instagram API error (${res.status}).`,
      isQuota ? 429 : 502
    );
    err.code = isQuota ? 'instagram_quota' : 'instagram_api_error';
    err.metaError = meta;
    throw err;
  }
  return { data, token };
}

// --- Normalisation (pure, unit-tested with mocked API payloads) ------

function normalizeAccount(raw) {
  if (!raw) return null;
  return {
    id: raw.id,
    username: raw.username || null,
    name: raw.name || null,
    biography: raw.biography || '',
    profilePictureUrl: raw.profile_picture_url || null,
    followersCount: typeof raw.followers_count === 'number' ? raw.followers_count : null,
    followsCount: typeof raw.follows_count === 'number' ? raw.follows_count : null,
    mediaCount: typeof raw.media_count === 'number' ? raw.media_count : null,
  };
}

function normalizeMedia(raw) {
  if (!raw) return null;
  return {
    id: raw.id,
    caption: raw.caption || '',
    mediaType: raw.media_type || null,
    mediaProductType: raw.media_product_type || null,
    mediaUrl: raw.media_url || null,
    thumbnailUrl: raw.thumbnail_url || null,
    permalink: raw.permalink || null,
    timestamp: raw.timestamp || null,
    likeCount: typeof raw.like_count === 'number' ? raw.like_count : null,
    commentsCount: typeof raw.comments_count === 'number' ? raw.comments_count : null,
  };
}

// Insights payloads: { data: [{ name, period, values: [{value}] |
// total_value: {value} }] }. Normalise to { metric: value|null }
// plus the list of metrics Meta actually returned.
function normalizeInsights(raw) {
  const metrics = {};
  for (const entry of raw?.data || []) {
    if (!entry?.name) continue;
    let value = null;
    if (typeof entry.total_value?.value === 'number') value = entry.total_value.value;
    else if (Array.isArray(entry.values) && entry.values.length) {
      const last = entry.values[entry.values.length - 1];
      if (typeof last?.value === 'number') value = last.value;
    }
    metrics[entry.name] = value;
  }
  return metrics;
}

// --- Reads ------------------------------------------------------------

async function getAccount(userId) {
  const token = await requireToken(userId);
  const { data } = await graph(
    userId,
    `/${token.instagramId}?fields=id,username,name,biography,profile_picture_url,followers_count,follows_count,media_count`
  );
  return normalizeAccount(data);
}

async function listMedia(userId, { limit = 25 } = {}) {
  const token = await requireToken(userId);
  const capped = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 100);
  const { data } = await graph(
    userId,
    `/${token.instagramId}/media?fields=id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count&limit=${capped}`
  );
  return (data.data || []).map(normalizeMedia);
}

// Account-level insights. Meta restricts these (professional
// account, minimum follower counts for some metrics, metric names
// change between versions) — failures return an honest unavailable
// state per request instead of throwing away the whole dashboard.
const ACCOUNT_METRICS = ['reach', 'views', 'profile_views', 'accounts_engaged', 'total_interactions'];
async function getAccountInsights(userId, { period = 'day' } = {}) {
  const token = await requireToken(userId);
  try {
    const { data } = await graph(
      userId,
      `/${token.instagramId}/insights?metric=${ACCOUNT_METRICS.join(',')}&period=${encodeURIComponent(period)}&metric_type=total_value`
    );
    const metrics = normalizeInsights(data);
    return {
      available: true,
      period,
      metrics,
      unavailable: ACCOUNT_METRICS.filter((m) => metrics[m] === undefined || metrics[m] === null),
    };
  } catch (err) {
    if (err.code === 'instagram_not_connected') throw err;
    return {
      available: false,
      period,
      metrics: {},
      unavailable: ACCOUNT_METRICS,
      reason: `Meta did not return account insights: ${err.message} (insights need a professional account and, for some metrics, a minimum follower count / app review).`,
    };
  }
}

const MEDIA_METRICS = ['reach', 'views', 'likes', 'comments', 'saved', 'shares', 'total_interactions'];
async function getMediaInsights(userId, mediaId) {
  if (!mediaId) throw storeError('Which media? A media id is required.');
  try {
    const { data } = await graph(userId, `/${encodeURIComponent(mediaId)}/insights?metric=${MEDIA_METRICS.join(',')}`);
    const metrics = normalizeInsights(data);
    return {
      available: true,
      mediaId,
      metrics,
      unavailable: MEDIA_METRICS.filter((m) => metrics[m] === undefined || metrics[m] === null),
    };
  } catch (err) {
    if (err.code === 'instagram_not_connected') throw err;
    return {
      available: false,
      mediaId,
      metrics: {},
      unavailable: MEDIA_METRICS,
      reason: `Meta did not return insights for this media: ${err.message}`,
    };
  }
}

// Content performance analysis from REAL numbers only: ranks the
// account's own recent media by the like/comment counts Meta
// returned, and (when insights are permitted) by reach. Anything
// Meta did not return is named unavailable — never estimated.
async function analyzePerformance(userId, { limit = 25 } = {}) {
  const [account, media, insights] = await Promise.all([
    getAccount(userId),
    listMedia(userId, { limit }),
    getAccountInsights(userId),
  ]);
  const withEngagement = media.map((m) => ({
    ...m,
    engagement: (m.likeCount ?? 0) + (m.commentsCount ?? 0),
    engagementKnown: m.likeCount !== null || m.commentsCount !== null,
  }));
  const ranked = [...withEngagement].sort((a, b) => b.engagement - a.engagement);
  const known = withEngagement.filter((m) => m.engagementKnown);
  const avgEngagement = known.length
    ? Math.round((known.reduce((s, m) => s + m.engagement, 0) / known.length) * 100) / 100
    : null;
  const engagementRate = avgEngagement !== null && account.followersCount
    ? Math.round((avgEngagement / account.followersCount) * 10000) / 100
    : null;
  return {
    account,
    mediaCount: media.length,
    topMedia: ranked.slice(0, 5),
    averageEngagementPerPost: avgEngagement,
    engagementRatePercent: engagementRate,
    accountInsights: insights,
    notes: [
      'Engagement = likes + comments as returned by Meta for each media item.',
      insights.available
        ? 'Account insights above are Meta\'s own numbers for the period shown.'
        : `Account insights unavailable: ${insights.reason}`,
      account.followersCount === null ? 'Follower count was not returned by Meta, so no engagement rate is shown.' : null,
    ].filter(Boolean),
  };
}

// --- Publishing (approval required by callers) ------------------------

// Validate + normalise a publish payload into the exact object that
// is previewed for approval and then sent. Media must be at a
// PUBLIC https URL Meta can fetch (the Graph API does not accept
// local file uploads for Instagram publishing).
function validatePublishInput(input = {}) {
  const mediaType = ['image', 'reel', 'carousel'].includes(input.mediaType) ? input.mediaType : 'image';
  const caption = cleanText(input.caption || '', 2200, 'Caption');
  const urls = (Array.isArray(input.mediaUrls) ? input.mediaUrls : input.mediaUrl ? [input.mediaUrl] : [])
    .map((u) => String(u || '').trim())
    .filter(Boolean);
  if (!urls.length) {
    throw storeError('Publishing needs the public https URL of the media (Meta fetches it — local files cannot be uploaded through the Instagram API).');
  }
  for (const u of urls) {
    let parsed;
    try { parsed = new URL(u); } catch { throw storeError(`"${u}" is not a valid URL.`); }
    if (parsed.protocol !== 'https:') throw storeError('Media URLs must be public https URLs that Meta can fetch.');
  }
  if (mediaType !== 'carousel' && urls.length !== 1) {
    throw storeError(`A single ${mediaType} publish takes exactly one media URL (use carousel for several).`);
  }
  if (mediaType === 'carousel' && (urls.length < 2 || urls.length > 10)) {
    throw storeError('A carousel takes between 2 and 10 media URLs.');
  }
  return { mediaType, caption, mediaUrls: urls };
}

async function waitForContainer(userId, containerId) {
  for (let i = 0; i < CONTAINER_POLL_MAX; i += 1) {
    const { data } = await graph(userId, `/${encodeURIComponent(containerId)}?fields=status_code,status`);
    if (data.status_code === 'FINISHED') return data;
    if (data.status_code === 'ERROR' || data.status_code === 'EXPIRED') {
      throw storeError(`Meta could not process the media container (${data.status || data.status_code}). Nothing was published.`, 502);
    }
    await new Promise((r) => setTimeout(r, CONTAINER_POLL_MS));
  }
  throw storeError('Meta is still processing the media after ~2 minutes, so publishing was not confirmed. Check Instagram before retrying to avoid a duplicate.', 504);
}

// Container -> (poll) -> publish -> fetch permalink. Returns only
// what Meta confirmed. Records publishing history in the activity
// log either way (success with media id/permalink, failure with the
// real error).
async function publish(userId, input, { source = 'app' } = {}) {
  const payload = validatePublishInput(input);
  const token = await requireToken(userId);
  const igId = token.instagramId;
  try {
    let containerId;
    if (payload.mediaType === 'carousel') {
      const childIds = [];
      for (const url of payload.mediaUrls) {
        const isVideo = /\.(mp4|mov)(\?|$)/i.test(url);
        const { data } = await graph(userId, `/${igId}/media`, {
          method: 'POST',
          body: isVideo
            ? { media_type: 'VIDEO', video_url: url, is_carousel_item: true }
            : { image_url: url, is_carousel_item: true },
        });
        if (!data.id) throw storeError('Meta did not return a carousel item container id. Nothing was published.', 502);
        childIds.push(data.id);
      }
      const { data } = await graph(userId, `/${igId}/media`, {
        method: 'POST',
        body: { media_type: 'CAROUSEL', children: childIds, caption: payload.caption || undefined },
      });
      containerId = data.id;
    } else if (payload.mediaType === 'reel') {
      const { data } = await graph(userId, `/${igId}/media`, {
        method: 'POST',
        body: { media_type: 'REELS', video_url: payload.mediaUrls[0], caption: payload.caption || undefined },
      });
      containerId = data.id;
    } else {
      const { data } = await graph(userId, `/${igId}/media`, {
        method: 'POST',
        body: { image_url: payload.mediaUrls[0], caption: payload.caption || undefined },
      });
      containerId = data.id;
    }
    if (!containerId) throw storeError('Meta did not return a media container id. Nothing was published.', 502);
    if (payload.mediaType !== 'image') await waitForContainer(userId, containerId);
    const { data: published } = await graph(userId, `/${igId}/media_publish`, {
      method: 'POST',
      body: { creation_id: containerId },
    });
    if (!published.id) throw storeError('Meta did not confirm publishing (no media id returned). Check Instagram before retrying.', 502);
    let permalink = null;
    try {
      const { data } = await graph(userId, `/${published.id}?fields=permalink`);
      permalink = data.permalink || null;
    } catch { /* published id is the confirmation; permalink is extra */ }
    const result = { published: true, mediaId: published.id, permalink, mediaType: payload.mediaType, caption: payload.caption };
    activity.record(userId, {
      action: 'instagram_published',
      details: `${payload.mediaType} published, media ${published.id}${permalink ? ` — ${permalink}` : ''}`,
      source,
    });
    return result;
  } catch (err) {
    activity.record(userId, {
      action: 'instagram_publish_failed',
      status: 'failed',
      details: `${payload.mediaType} publish failed`,
      error: err.message,
      source,
    });
    throw err;
  }
}

// Remaining publishing quota, when Meta returns it (honest null
// otherwise). Publishing limit is typically 50 API posts / 24h.
async function publishingQuota(userId) {
  const token = await requireToken(userId);
  try {
    const { data } = await graph(userId, `/${token.instagramId}/content_publishing_limit?fields=quota_usage,config`);
    const entry = (data.data || [])[0] || {};
    return {
      available: true,
      quotaUsage: typeof entry.quota_usage === 'number' ? entry.quota_usage : null,
      quotaTotal: typeof entry.config?.quota_total === 'number' ? entry.config.quota_total : null,
    };
  } catch (err) {
    if (err.code === 'instagram_not_connected') throw err;
    return { available: false, quotaUsage: null, quotaTotal: null, reason: err.message };
  }
}

// Post a comment on own media (professional account +
// instagram_manage_comments). Approval-gated by callers. DMs are
// NOT supported for personal accounts and are not implemented —
// see docs/instagram.md.
async function postComment(userId, { mediaId, message } = {}, { source = 'app' } = {}) {
  if (!mediaId) throw storeError('Which media? A media id is required to comment.');
  const text = cleanText(message || '', 2200, 'Comment');
  if (!text) throw storeError('The comment is empty.');
  const { data } = await graph(userId, `/${encodeURIComponent(mediaId)}/comments`, {
    method: 'POST',
    body: { message: text },
  });
  if (!data.id) throw storeError('Meta did not confirm the comment (no comment id returned).', 502);
  activity.record(userId, { action: 'instagram_comment_posted', details: `Comment ${data.id} on media ${mediaId}`, source });
  return { posted: true, commentId: data.id, mediaId, message: text };
}

module.exports = {
  getAccount, listMedia, getAccountInsights, getMediaInsights,
  analyzePerformance, validatePublishInput, publish, publishingQuota, postComment,
  normalizeAccount, normalizeMedia, normalizeInsights,
  __setFetchOverride(fn) { fetchOverride = fn || null; },
};
