// YouTube API (Phase 5).
//
//   GET    /api/youtube/status              connection state (honest)
//   GET    /api/youtube/oauth/start|callback, POST /oauth/disconnect
//   GET    /api/youtube/channel             channel info/statistics
//   GET    /api/youtube/videos              uploads list (?limit)
//   GET    /api/youtube/videos/search?q=    search within channel
//   GET    /api/youtube/videos/:id          one video + statistics
//   GET    /api/youtube/analytics           Analytics report (honest unavailable)
//   GET    /api/youtube/performance         analysis from real numbers
//   POST   /api/youtube/generate/metadata   title/description/tags draft
//   CRUD   /api/youtube/drafts              local drafts (never upload)
//   POST   /api/youtube/upload/preview      multipart file+metadata ->
//                                           pending upload + bound approval
//   POST   /api/youtube/upload              {pendingId, metadata,
//                                           approvalToken} -> 202 job
//   GET    /api/youtube/upload/:jobId       progress/result (real %)
//   POST   /api/youtube/videos/:id/metadata/preview  exact before/after
//   PUT    /api/youtube/videos/:id/metadata          (approval token)
//   POST   /api/youtube/videos/:id/thumbnail/preview multipart image
//   POST   /api/youtube/videos/:id/thumbnail         (approval token)
//   GET    /api/youtube/history             upload/update history
//
// Per-account tokens (encrypted). Every write requires a bound
// single-use approval token; upload/thumbnail approvals bind to the
// exact file SHA-256 + size + metadata (pendingUploads).
const express = require('express');
const fs = require('fs');
const os = require('os');
const multer = require('multer');
const oauth = require('../services/youtubeOAuth');
const youtube = require('../services/youtube');
const assistant = require('../services/socialAssistant');
const drafts = require('../services/socialDrafts');
const pendingUploads = require('../services/pendingUploads');
const approvalGate = require('../services/approvalGate');
const activity = require('../services/activityLog');

const router = express.Router();

// Video files go to a temp dir first, then move into the per-account
// pending-uploads store at preview time. 2 GB cap (YouTube allows
// far more; a local personal app should not fill the disk silently).
const upload = multer({
  dest: os.tmpdir(),
  limits: { fileSize: Number(process.env.YOUTUBE_UPLOAD_MAX_BYTES || 2 * 1024 * 1024 * 1024) },
});
const thumbUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 2 * 1024 * 1024 } });

// In-memory upload jobs (progress + verified result). A backend
// restart loses job status — the video itself is on YouTube or not;
// history/activity + YouTube Studio are the record, and the job
// result says so honestly when unknown.
const jobs = new Map();

function handler(fn) {
  return async (req, res, next) => {
    try { await fn(req, res); } catch (err) { next(err); }
  };
}
function cleanupTemp(req) {
  if (req.file?.path) { try { fs.unlinkSync(req.file.path); } catch { /* moved/gone */ } }
}

router.get('/status', (req, res) => {
  res.json({ success: true, youtube: oauth.getStatus(req.user.id) });
});

router.get('/oauth/start', handler(async (req, res) => {
  res.json({ success: true, url: oauth.buildAuthUrl(req.user.id) });
}));
router.get('/oauth/callback', handler(async (req, res) => {
  const base = (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
  try {
    const result = await oauth.handleCallback(req.user.id, { code: req.query.code, state: req.query.state });
    activity.record(req.user.id, { action: 'youtube_connected', details: `YouTube connected${result.account ? ` as ${result.account}` : ''}` });
    return res.redirect(`${base}/?youtubeOAuth=connected`);
  } catch {
    return res.redirect(`${base}/?youtubeOAuth=error`);
  }
}));
router.post('/oauth/disconnect', handler(async (req, res) => {
  const result = await oauth.disconnect(req.user.id);
  activity.record(req.user.id, { action: 'youtube_disconnected', details: 'YouTube disconnected (local token deleted, revoke attempted)' });
  res.json({ success: true, ...result, youtube: oauth.getStatus(req.user.id) });
}));

// --- Reads ---
router.get('/channel', handler(async (req, res) => {
  res.json({ success: true, channel: await youtube.getChannel(req.user.id) });
}));
router.get('/videos', handler(async (req, res) => {
  res.json({ success: true, ...(await youtube.listVideos(req.user.id, { limit: req.query.limit })) });
}));
router.get('/videos/search', handler(async (req, res) => {
  res.json({ success: true, ...(await youtube.searchChannelVideos(req.user.id, { query: req.query.q || '', limit: req.query.limit })) });
}));
router.get('/videos/:id', handler(async (req, res) => {
  res.json({ success: true, video: await youtube.getVideo(req.user.id, req.params.id) });
}));
router.get('/analytics', handler(async (req, res) => {
  res.json({
    success: true,
    analytics: await youtube.getAnalytics(req.user.id, { startDate: req.query.startDate, endDate: req.query.endDate }),
  });
}));
router.get('/performance', handler(async (req, res) => {
  res.json({ success: true, performance: await youtube.analyzePerformance(req.user.id, { limit: req.query.limit }) });
}));

// --- Generation (draft only) ---
router.post('/generate/metadata', handler(async (req, res) => {
  const body = req.body || {};
  let video = null;
  if (body.videoId || body.latest) {
    video = body.videoId
      ? await youtube.getVideo(req.user.id, body.videoId)
      : (await youtube.listVideos(req.user.id, { limit: 1 })).videos[0] || null;
    if (!video) {
      return res.status(404).json({ success: false, message: 'No videos were found on the connected channel, so there is no latest video to prepare metadata for.' });
    }
  }
  const result = await assistant.generateYouTubeMetadata({
    topic: body.topic || video?.title || '', video, audience: body.audience || '',
  });
  res.json({ success: true, result, video: video ? { id: video.id, title: video.title, url: video.url } : null });
}));
router.post('/generate/ideas', handler(async (req, res) => {
  res.json({ success: true, result: await assistant.generateContentIdeas({ ...(req.body || {}), platform: 'youtube' }) });
}));
router.post('/generate/comment-draft', handler(async (req, res) => {
  res.json({ success: true, result: await assistant.draftComment(req.body || {}) });
}));

// --- Local drafts ---
router.get('/drafts', (req, res) => {
  res.json({ success: true, drafts: drafts.listDrafts(req.user.id, { platform: 'youtube' }) });
});
router.post('/drafts', handler(async (req, res) => {
  const draft = drafts.createDraft(req.user.id, { ...(req.body || {}), platform: 'youtube' });
  res.status(201).json({ success: true, draft });
}));
router.patch('/drafts/:id', handler(async (req, res) => {
  res.json({ success: true, draft: drafts.updateDraft(req.user.id, req.params.id, req.body || {}) });
}));
router.delete('/drafts/:id', handler(async (req, res) => {
  res.json({ success: true, ...drafts.deleteDraft(req.user.id, req.params.id) });
}));

// --- Upload (bound approval + progress job) ---
function metadataFromBody(body = {}) {
  let tags = body.tags;
  if (typeof tags === 'string') {
    try { tags = JSON.parse(tags); } catch { tags = tags.split(','); }
  }
  return youtube.validateMetadataInput({ ...body, tags });
}

router.post('/upload/preview', upload.single('video'), handler(async (req, res) => {
  try {
    const status = oauth.getStatus(req.user.id);
    if (!status.connected) {
      cleanupTemp(req);
      return res.status(409).json({ success: false, message: `${status.detail} Nothing was uploaded.` });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Choose a video file to upload.' });
    }
    const metadata = metadataFromBody(req.body || {});
    const pending = pendingUploads.store(req.user.id, {
      sourcePath: req.file.path,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype || 'video/mp4',
      purpose: 'youtube-video',
    });
    const payload = {
      pendingId: pending.id,
      fileName: pending.fileName,
      mimeType: pending.mimeType,
      size: pending.size,
      sha256: pending.sha256,
      metadata,
    };
    const approval = approvalGate.issue(req.user.id, 'youtube_upload', payload);
    res.json({
      success: true,
      preview: {
        ...payload,
        account: status.account,
        note: 'Privacy is exactly as shown. If your Google Cloud project has not passed YouTube\'s API audit, YouTube locks API uploads to private regardless — see docs/youtube.md. Upload costs ~1,600 quota units.',
      },
      ...approval,
    });
  } catch (err) {
    cleanupTemp(req);
    throw err;
  }
}));

router.post('/upload', handler(async (req, res) => {
  const body = req.body || {};
  const pending = pendingUploads.get(req.user.id, body.pendingId);
  const metadata = metadataFromBody(body.metadata || body);
  const payload = {
    pendingId: pending.id,
    fileName: pending.fileName,
    mimeType: pending.mimeType,
    size: pending.size,
    sha256: pending.sha256,
    metadata,
  };
  approvalGate.consume(req.user.id, 'youtube_upload', payload, body.approvalToken);
  const jobId = pending.id;
  const job = {
    id: jobId, userId: req.user.id, status: 'uploading',
    percent: 0, uploadedBytes: 0, totalBytes: pending.size,
    result: null, error: null, startedAt: new Date().toISOString(),
  };
  jobs.set(jobId, job);
  // Run in the background; the UI polls GET /upload/:jobId for real
  // progress. The pending file is deleted whatever the outcome.
  (async () => {
    try {
      job.result = await youtube.uploadVideo(req.user.id, {
        filePath: pending.path,
        fileName: pending.fileName,
        mimeType: pending.mimeType,
        metadata,
        onProgress: ({ percent, uploadedBytes, totalBytes }) => {
          job.percent = percent;
          job.uploadedBytes = uploadedBytes;
          job.totalBytes = totalBytes;
        },
      });
      job.status = 'completed';
      job.percent = 100;
    } catch (err) {
      job.status = 'failed';
      job.error = err.message;
    } finally {
      pendingUploads.remove(req.user.id, pending.id);
    }
  })();
  res.status(202).json({ success: true, job: { id: job.id, status: job.status, percent: 0, totalBytes: job.totalBytes } });
}));

router.get('/upload/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || job.userId !== req.user.id) {
    return res.status(404).json({
      success: false,
      message: 'That upload job is not known to this backend (it may have restarted). Check YouTube Studio and the history below before retrying, to avoid a duplicate.',
    });
  }
  const { userId, ...pub } = job;
  void userId;
  res.json({ success: true, job: pub });
});

// --- Metadata update (bound approval, exact before/after) ---
router.post('/videos/:id/metadata/preview', handler(async (req, res) => {
  const { videoId, before, after } = await youtube.previewMetadataUpdate(req.user.id, req.params.id, req.body || {});
  const payload = { videoId, metadata: after };
  const approval = approvalGate.issue(req.user.id, 'youtube_metadata_update', payload);
  res.json({ success: true, preview: { videoId, before, after }, ...approval });
}));
router.put('/videos/:id/metadata', handler(async (req, res) => {
  const metadata = metadataFromBody(req.body?.metadata || req.body || {});
  const payload = { videoId: req.params.id, metadata };
  approvalGate.consume(req.user.id, 'youtube_metadata_update', payload, req.body?.approvalToken);
  const result = await youtube.updateMetadata(req.user.id, payload);
  res.json({ success: true, result });
}));

// --- Thumbnail (bound approval to exact image bytes) ---
router.post('/videos/:id/thumbnail/preview', thumbUpload.single('thumbnail'), handler(async (req, res) => {
  try {
    const status = oauth.getStatus(req.user.id);
    if (!status.connected) {
      cleanupTemp(req);
      return res.status(409).json({ success: false, message: `${status.detail} Nothing was changed.` });
    }
    if (!req.file) return res.status(400).json({ success: false, message: 'Choose a thumbnail image (JPG/PNG, under 2 MB).' });
    const pending = pendingUploads.store(req.user.id, {
      sourcePath: req.file.path,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype || 'image/jpeg',
      purpose: 'youtube-thumbnail',
    });
    const payload = {
      videoId: req.params.id, pendingId: pending.id,
      fileName: pending.fileName, mimeType: pending.mimeType,
      size: pending.size, sha256: pending.sha256,
    };
    const approval = approvalGate.issue(req.user.id, 'youtube_thumbnail', payload);
    res.json({ success: true, preview: payload, ...approval });
  } catch (err) {
    cleanupTemp(req);
    throw err;
  }
}));
router.post('/videos/:id/thumbnail', handler(async (req, res) => {
  const pending = pendingUploads.get(req.user.id, req.body?.pendingId);
  const payload = {
    videoId: req.params.id, pendingId: pending.id,
    fileName: pending.fileName, mimeType: pending.mimeType,
    size: pending.size, sha256: pending.sha256,
  };
  try {
    approvalGate.consume(req.user.id, 'youtube_thumbnail', payload, req.body?.approvalToken);
    const result = await youtube.setThumbnail(req.user.id, {
      videoId: req.params.id, filePath: pending.path, mimeType: pending.mimeType,
    });
    res.json({ success: true, result });
  } finally {
    pendingUploads.remove(req.user.id, pending.id);
  }
}));

router.get('/history', (req, res) => {
  const entries = activity.list(req.user.id, { limit: 200 })
    .filter((e) => e.action.startsWith('youtube_'));
  res.json({ success: true, history: entries });
});

module.exports = router;
