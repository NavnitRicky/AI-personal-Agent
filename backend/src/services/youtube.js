// YouTube Data API v3 + Analytics API client (Phase 5) — plain
// fetch, no googleapis dependency (same rationale as
// googleCalendar.js).
//
// Reads: own channel (snippet/statistics), uploads list, search
// within the channel, per-video statistics, Analytics reports
// (views, watch time, subscribers gained/lost, traffic sources).
// Writes (approval required by callers): resumable video upload,
// metadata update, thumbnail set. Success is reported ONLY from
// Google's response (video id / updated resource).
//
// Quota: the Data API default quota is 10,000 units/day per Google
// Cloud project (an upload costs ~1,600 units); quota errors are
// surfaced honestly as 429s, never retried silently. Uploads from
// an unverified API project are locked to private by YouTube until
// the project passes Google's audit — documented in
// docs/youtube.md and in the upload preview text. Every number
// here comes from a real API response; hidden subscriber counts and
// unavailable analytics are reported as such, never estimated.
const fs = require('fs');
const oauth = require('./youtubeOAuth');
const { storeError, cleanText } = require('./localStore');
const activity = require('./activityLog');

const DATA_BASE = 'https://www.googleapis.com/youtube/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/youtube/v3';
const ANALYTICS_BASE = 'https://youtubeanalytics.googleapis.com/v2';
const CHUNK_BYTES = 8 * 1024 * 1024; // multiple of 256 KB, per protocol

let fetchOverride = null;
function doFetch(url, options) {
  return (fetchOverride || fetch)(url, options);
}

async function requireToken(userId) {
  const token = await oauth.getAccessToken(userId);
  if (!token) {
    const err = storeError(
      oauth.isConfigured()
        ? 'YouTube is not connected for this account. Connect it in Settings → YouTube first. Nothing was read or changed.'
        : 'YouTube is not configured (no Google Cloud credentials in backend/.env — see docs/youtube.md). Nothing was read or changed.',
      409
    );
    err.code = 'youtube_not_connected';
    throw err;
  }
  return token;
}

function googleError(data, status, what) {
  const reason = data?.error?.errors?.[0]?.reason || '';
  const message = data?.error?.message || `${what} error (${status}).`;
  const isQuota = status === 429 || /quota|dailyLimit|rateLimit/i.test(reason) || /quota/i.test(message);
  const err = storeError(
    isQuota
      ? `YouTube API quota reached: ${message} The default quota is 10,000 units/day per Google Cloud project (an upload costs ~1,600 units) and resets at midnight Pacific. Nothing was changed.`
      : message,
    isQuota ? 429 : status === 404 ? 404 : 502
  );
  err.code = isQuota ? 'youtube_quota' : 'youtube_api_error';
  err.googleReason = reason;
  return err;
}

async function api(userId, base, pathAndQuery, { method = 'GET', body = null, headers = {} } = {}) {
  const token = await requireToken(userId);
  const res = await doFetch(`${base}${pathAndQuery}`, {
    method,
    headers: {
      Authorization: `Bearer ${token.accessToken}`,
      ...(body && typeof body === 'object' ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body && typeof body === 'object' ? JSON.stringify(body) : body || undefined,
  });
  if (res.status === 204) return { data: {}, res };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw googleError(data, res.status, 'YouTube API');
  return { data, res };
}

// --- Normalisation (pure, unit-tested with mocked payloads) ----------

function num(value) {
  const n = Number(value);
  return value === undefined || value === null || Number.isNaN(n) ? null : n;
}

function normalizeChannel(raw) {
  if (!raw) return null;
  const stats = raw.statistics || {};
  const hiddenSubs = Boolean(stats.hiddenSubscriberCount);
  return {
    id: raw.id,
    title: raw.snippet?.title || null,
    description: raw.snippet?.description || '',
    customUrl: raw.snippet?.customUrl || null,
    thumbnailUrl: raw.snippet?.thumbnails?.default?.url || null,
    country: raw.snippet?.country || null,
    publishedAt: raw.snippet?.publishedAt || null,
    subscriberCount: hiddenSubs ? null : num(stats.subscriberCount),
    subscribersHidden: hiddenSubs,
    viewCount: num(stats.viewCount),
    videoCount: num(stats.videoCount),
    uploadsPlaylistId: raw.contentDetails?.relatedPlaylists?.uploads || null,
  };
}

function normalizeVideo(raw) {
  if (!raw) return null;
  const stats = raw.statistics || {};
  return {
    id: raw.id,
    title: raw.snippet?.title || '',
    description: raw.snippet?.description || '',
    tags: Array.isArray(raw.snippet?.tags) ? raw.snippet.tags : [],
    categoryId: raw.snippet?.categoryId || null,
    channelId: raw.snippet?.channelId || null,
    channelTitle: raw.snippet?.channelTitle || null,
    publishedAt: raw.snippet?.publishedAt || null,
    thumbnailUrl: raw.snippet?.thumbnails?.medium?.url || raw.snippet?.thumbnails?.default?.url || null,
    duration: raw.contentDetails?.duration || null,
    privacyStatus: raw.status?.privacyStatus || null,
    uploadStatus: raw.status?.uploadStatus || null,
    viewCount: num(stats.viewCount),
    likeCount: num(stats.likeCount),
    commentCount: num(stats.commentCount),
    favoriteCount: num(stats.favoriteCount),
    url: raw.id ? `https://www.youtube.com/watch?v=${raw.id}` : null,
  };
}

// Analytics report: { columnHeaders: [{name}], rows: [[...]] } ->
// { columns, rows: [{col: value}], totals: {metric: sum} }.
function normalizeAnalyticsReport(raw) {
  const columns = (raw?.columnHeaders || []).map((h) => h.name);
  const rows = (raw?.rows || []).map((row) => {
    const obj = {};
    columns.forEach((col, i) => { obj[col] = row[i]; });
    return obj;
  });
  const totals = {};
  for (const col of columns) {
    if (['day', 'insightTrafficSourceType', 'video'].includes(col)) continue;
    const sum = rows.reduce((s, r) => s + (typeof r[col] === 'number' ? r[col] : 0), 0);
    totals[col] = Math.round(sum * 100) / 100;
  }
  return { columns, rows, totals };
}

// --- Reads ------------------------------------------------------------

async function getChannel(userId) {
  const { data } = await api(userId, DATA_BASE, '/channels?part=snippet,statistics,contentDetails&mine=true');
  const channel = normalizeChannel((data.items || [])[0]);
  if (!channel) {
    throw storeError('No YouTube channel was found for the connected Google account. Create a channel on YouTube first, then reconnect.', 404);
  }
  return channel;
}

async function listVideos(userId, { limit = 25 } = {}) {
  const channel = await getChannel(userId);
  if (!channel.uploadsPlaylistId) return { channel, videos: [] };
  const capped = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 50);
  const { data: playlist } = await api(
    userId, DATA_BASE,
    `/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(channel.uploadsPlaylistId)}&maxResults=${capped}`
  );
  const ids = (playlist.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return { channel, videos: [] };
  const { data } = await api(
    userId, DATA_BASE,
    `/videos?part=snippet,statistics,contentDetails,status&id=${ids.map(encodeURIComponent).join(',')}`
  );
  const byId = new Map((data.items || []).map((v) => [v.id, normalizeVideo(v)]));
  return { channel, videos: ids.map((id) => byId.get(id)).filter(Boolean) };
}

async function searchChannelVideos(userId, { query = '', limit = 25 } = {}) {
  const channel = await getChannel(userId);
  const capped = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 50);
  const params = new URLSearchParams({
    part: 'snippet', channelId: channel.id, type: 'video',
    maxResults: String(capped), order: 'date',
  });
  if (query) params.set('q', String(query));
  const { data } = await api(userId, DATA_BASE, `/search?${params.toString()}`);
  const ids = (data.items || []).map((i) => i.id?.videoId).filter(Boolean);
  if (!ids.length) return { channel, videos: [] };
  const { data: hydrated } = await api(
    userId, DATA_BASE,
    `/videos?part=snippet,statistics,contentDetails,status&id=${ids.map(encodeURIComponent).join(',')}`
  );
  const byId = new Map((hydrated.items || []).map((v) => [v.id, normalizeVideo(v)]));
  return { channel, videos: ids.map((id) => byId.get(id)).filter(Boolean) };
}

async function getVideo(userId, videoId) {
  if (!videoId) throw storeError('Which video? A video id is required.');
  const { data } = await api(
    userId, DATA_BASE,
    `/videos?part=snippet,statistics,contentDetails,status&id=${encodeURIComponent(videoId)}`
  );
  const video = normalizeVideo((data.items || [])[0]);
  if (!video) throw storeError('That video could not be found (it may be deleted or not yours).', 404);
  return video;
}

function defaultRange(days = 28) {
  const end = new Date();
  const start = new Date(end.getTime() - days * 86400000);
  const fmt = (d) => d.toISOString().slice(0, 10);
  return { startDate: fmt(start), endDate: fmt(end) };
}

// Analytics reports. Permission/API-not-enabled failures return an
// honest unavailable state (the Data API numbers still show);
// quota and not-connected still throw so they are never hidden.
async function getAnalytics(userId, { startDate, endDate } = {}) {
  await requireToken(userId);
  const range = { ...defaultRange(28), ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) };
  const report = async (metrics, dimensions) => {
    const params = new URLSearchParams({
      ids: 'channel==MINE',
      startDate: range.startDate,
      endDate: range.endDate,
      metrics,
      ...(dimensions ? { dimensions } : {}),
    });
    const { data } = await api(userId, ANALYTICS_BASE, `/reports?${params.toString()}`);
    return normalizeAnalyticsReport(data);
  };
  try {
    const [daily, traffic] = await Promise.all([
      report('views,estimatedMinutesWatched,subscribersGained,subscribersLost', 'day'),
      report('views', 'insightTrafficSourceType'),
    ]);
    return { available: true, ...range, daily, trafficSources: traffic };
  } catch (err) {
    if (err.code === 'youtube_not_connected' || err.code === 'youtube_quota') throw err;
    return {
      available: false,
      ...range,
      daily: null,
      trafficSources: null,
      reason: `YouTube Analytics did not return a report: ${err.message} (check the YouTube Analytics API is enabled in your Google Cloud project and the channel has analytics data).`,
    };
  }
}

async function analyzePerformance(userId, { limit = 25 } = {}) {
  const [{ channel, videos }, analytics] = await Promise.all([
    listVideos(userId, { limit }),
    getAnalytics(userId),
  ]);
  const withViews = videos.filter((v) => v.viewCount !== null);
  const ranked = [...videos].sort((a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0));
  const avgViews = withViews.length
    ? Math.round((withViews.reduce((s, v) => s + v.viewCount, 0) / withViews.length) * 100) / 100
    : null;
  const engagement = videos
    .filter((v) => v.likeCount !== null || v.commentCount !== null)
    .map((v) => ({ id: v.id, title: v.title, engagement: (v.likeCount ?? 0) + (v.commentCount ?? 0) }))
    .sort((a, b) => b.engagement - a.engagement);
  return {
    channel,
    videoCount: videos.length,
    topVideos: ranked.slice(0, 5),
    averageViewsPerVideo: avgViews,
    topByEngagement: engagement.slice(0, 5),
    analytics,
    notes: [
      'Views/likes/comments are the Data API statistics for each video; analytics totals are YouTube Analytics\' own numbers for the period shown.',
      channel.subscribersHidden ? 'Subscriber count is hidden on the channel, so it is not shown.' : null,
      analytics.available ? null : `Analytics unavailable: ${analytics.reason}`,
    ].filter(Boolean),
  };
}

// --- Writes (approval required by callers) ----------------------------

// Validate + normalise upload/update metadata into the exact shape
// previewed for approval and then sent to Google.
function validateMetadataInput(input = {}, { requireTitle = true } = {}) {
  const title = cleanText(input.title || '', 100, 'Title');
  if (requireTitle && !title) throw storeError('A video needs a title (max 100 characters).');
  const description = cleanText(input.description || '', 5000, 'Description');
  const tags = (Array.isArray(input.tags) ? input.tags : String(input.tags || '').split(','))
    .map((t) => String(t || '').trim())
    .filter(Boolean)
    .slice(0, 30);
  if (tags.join(',').length > 500) throw storeError('Tags are too long in total (YouTube allows ~500 characters).');
  const privacyStatus = ['private', 'unlisted', 'public'].includes(input.privacyStatus)
    ? input.privacyStatus
    : 'private';
  const categoryId = String(input.categoryId || '22').trim(); // 22 = People & Blogs
  if (!/^\d+$/.test(categoryId)) throw storeError('categoryId must be a numeric YouTube category id (22 = People & Blogs).');
  return { title, description, tags, privacyStatus, categoryId };
}

function toVideoResource(metadata) {
  return {
    snippet: {
      title: metadata.title,
      description: metadata.description || undefined,
      tags: metadata.tags.length ? metadata.tags : undefined,
      categoryId: metadata.categoryId,
    },
    status: { privacyStatus: metadata.privacyStatus, selfDeclaredMadeForKids: false },
  };
}

// Resumable upload: initiation (metadata + content length/type)
// returns a session URI; the file is then PUT in chunks with
// Content-Range, honouring 308 Resume Incomplete. onProgress gets
// { uploadedBytes, totalBytes, percent }. Success only from the
// final video resource Google returns.
async function uploadVideo(userId, { filePath, fileName = 'video.mp4', mimeType = 'video/mp4', metadata, onProgress = null } = {}, { source = 'app' } = {}) {
  const clean = validateMetadataInput(metadata);
  const stat = fs.statSync(filePath);
  if (!stat.size) throw storeError('That video file is empty.');
  const token = await requireToken(userId);
  try {
    const initRes = await doFetch(`${UPLOAD_BASE}/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.accessToken}`,
        'Content-Type': 'application/json',
        'X-Upload-Content-Length': String(stat.size),
        'X-Upload-Content-Type': mimeType,
      },
      body: JSON.stringify(toVideoResource(clean)),
    });
    if (!initRes.ok) {
      const data = await initRes.json().catch(() => ({}));
      throw googleError(data, initRes.status, 'YouTube upload initiation');
    }
    const sessionUri = initRes.headers.get('location');
    if (!sessionUri) throw storeError('YouTube did not return an upload session. Nothing was uploaded.', 502);

    const fd = fs.openSync(filePath, 'r');
    let offset = 0;
    let video = null;
    try {
      while (offset < stat.size) {
        const length = Math.min(CHUNK_BYTES, stat.size - offset);
        const buffer = Buffer.alloc(length);
        fs.readSync(fd, buffer, 0, length, offset);
        const res = await doFetch(sessionUri, {
          method: 'PUT',
          headers: {
            'Content-Length': String(length),
            'Content-Type': mimeType,
            'Content-Range': `bytes ${offset}-${offset + length - 1}/${stat.size}`,
          },
          body: buffer,
        });
        if (res.status === 308) {
          // Resume Incomplete: trust Google's Range header for the
          // next offset when present.
          const range = res.headers.get('range');
          const match = range && range.match(/bytes=0-(\d+)/);
          offset = match ? Number(match[1]) + 1 : offset + length;
        } else if (res.ok) {
          video = await res.json().catch(() => ({}));
          offset = stat.size;
        } else {
          const data = await res.json().catch(() => ({}));
          throw googleError(data, res.status, 'YouTube upload');
        }
        if (onProgress) {
          onProgress({
            uploadedBytes: Math.min(offset, stat.size),
            totalBytes: stat.size,
            percent: Math.round((Math.min(offset, stat.size) / stat.size) * 100),
          });
        }
      }
    } finally {
      fs.closeSync(fd);
    }
    if (!video?.id) {
      throw storeError('YouTube did not confirm the upload (no video id returned). Check YouTube Studio before retrying to avoid a duplicate.', 502);
    }
    const result = {
      uploaded: true,
      videoId: video.id,
      url: `https://www.youtube.com/watch?v=${video.id}`,
      title: video.snippet?.title || clean.title,
      privacyStatus: video.status?.privacyStatus || clean.privacyStatus,
      fileName,
      note: 'If your Google Cloud project has not passed YouTube\'s API audit, YouTube locks API uploads to private regardless of the requested privacy — check the video in YouTube Studio.',
    };
    activity.record(userId, {
      action: 'youtube_uploaded',
      details: `"${result.title}" uploaded as ${result.privacyStatus} — ${result.url}`,
      source,
    });
    return result;
  } catch (err) {
    activity.record(userId, {
      action: 'youtube_upload_failed', status: 'failed',
      details: `Upload of "${clean.title}" failed`, error: err.message, source,
    });
    throw err;
  }
}

// Exact before/after for a metadata update preview: current video
// from the API + the validated new metadata merged over it.
async function previewMetadataUpdate(userId, videoId, input) {
  const current = await getVideo(userId, videoId);
  const merged = validateMetadataInput({
    title: input?.title !== undefined ? input.title : current.title,
    description: input?.description !== undefined ? input.description : current.description,
    tags: input?.tags !== undefined ? input.tags : current.tags,
    privacyStatus: input?.privacyStatus !== undefined ? input.privacyStatus : current.privacyStatus || 'private',
    categoryId: input?.categoryId !== undefined ? input.categoryId : current.categoryId || '22',
  });
  return { videoId, before: current, after: merged };
}

async function updateMetadata(userId, { videoId, metadata } = {}, { source = 'app' } = {}) {
  const clean = validateMetadataInput(metadata);
  const { data } = await api(userId, DATA_BASE, '/videos?part=snippet,status', {
    method: 'PUT',
    body: { id: videoId, ...toVideoResource(clean) },
  });
  const video = normalizeVideo(data);
  if (!video?.id) throw storeError('YouTube did not confirm the metadata update.', 502);
  activity.record(userId, {
    action: 'youtube_metadata_updated',
    details: `"${video.title}" (${video.id}) metadata updated, privacy ${video.privacyStatus || clean.privacyStatus}`,
    source,
  });
  return { updated: true, video };
}

async function setThumbnail(userId, { videoId, filePath, mimeType = 'image/jpeg' } = {}, { source = 'app' } = {}) {
  if (!videoId) throw storeError('Which video? A video id is required.');
  const image = fs.readFileSync(filePath);
  if (!image.length) throw storeError('That thumbnail image is empty.');
  if (image.length > 2 * 1024 * 1024) throw storeError('Thumbnail images must be under 2 MB (YouTube limit).');
  const token = await requireToken(userId);
  const res = await doFetch(
    `${UPLOAD_BASE}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.accessToken}`, 'Content-Type': mimeType },
      body: image,
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw googleError(data, res.status, 'YouTube thumbnail');
  activity.record(userId, { action: 'youtube_thumbnail_set', details: `Thumbnail set for video ${videoId}`, source });
  return { updated: true, videoId, thumbnails: data.items?.[0] || null };
}

module.exports = {
  getChannel, listVideos, searchChannelVideos, getVideo,
  getAnalytics, analyzePerformance,
  validateMetadataInput, toVideoResource, uploadVideo,
  previewMetadataUpdate, updateMetadata, setThumbnail,
  normalizeChannel, normalizeVideo, normalizeAnalyticsReport,
  __setFetchOverride(fn) { fetchOverride = fn || null; },
};
