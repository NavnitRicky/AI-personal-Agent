// Instagram API (Phase 5).
//
//   GET    /api/instagram/status            connection state (honest)
//   GET    /api/instagram/oauth/start|callback, POST /oauth/disconnect
//   GET    /api/instagram/account           account info (real API data)
//   GET    /api/instagram/media             media list (?limit)
//   GET    /api/instagram/insights          account insights (honest unavailable)
//   GET    /api/instagram/media/:id/insights
//   GET    /api/instagram/performance       analysis from real numbers
//   GET    /api/instagram/quota             publishing quota where returned
//   POST   /api/instagram/generate/caption|hashtags|ideas|comment-draft
//   CRUD   /api/instagram/drafts            local drafts (never publish)
//   POST   /api/instagram/publish/preview   bound approval preview
//   POST   /api/instagram/publish           publish (approval token required)
//   POST   /api/instagram/comment/preview|comment  (approval token)
//   GET    /api/instagram/history           publishing history (activity log)
//
// Per-account: each account connects its own Instagram professional
// account; tokens encrypted per account. Publishing/commenting
// require a bound single-use approval token from a preview showing
// the exact media URL(s) + caption / exact comment.
const express = require('express');
const oauth = require('../services/metaOAuth');
const instagram = require('../services/instagram');
const assistant = require('../services/socialAssistant');
const drafts = require('../services/socialDrafts');
const approvalGate = require('../services/approvalGate');
const activity = require('../services/activityLog');

const router = express.Router();

function handler(fn) {
  return async (req, res, next) => {
    try { await fn(req, res); } catch (err) { next(err); }
  };
}

router.get('/status', (req, res) => {
  res.json({ success: true, instagram: oauth.getStatus(req.user.id) });
});

router.get('/oauth/start', handler(async (req, res) => {
  res.json({ success: true, url: oauth.buildAuthUrl(req.user.id) });
}));
router.get('/oauth/callback', handler(async (req, res) => {
  const base = (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
  try {
    const result = await oauth.handleCallback(req.user.id, { code: req.query.code, state: req.query.state });
    activity.record(req.user.id, { action: 'instagram_connected', details: `Instagram connected${result.account ? ` as @${result.account}` : ''}` });
    return res.redirect(`${base}/?instagramOAuth=connected`);
  } catch {
    return res.redirect(`${base}/?instagramOAuth=error`);
  }
}));
router.post('/oauth/disconnect', handler(async (req, res) => {
  const result = await oauth.disconnect(req.user.id);
  activity.record(req.user.id, { action: 'instagram_disconnected', details: 'Instagram disconnected (local token deleted, revoke attempted)' });
  res.json({ success: true, ...result, instagram: oauth.getStatus(req.user.id) });
}));

// --- Reads ---
router.get('/account', handler(async (req, res) => {
  res.json({ success: true, account: await instagram.getAccount(req.user.id) });
}));
router.get('/media', handler(async (req, res) => {
  res.json({ success: true, media: await instagram.listMedia(req.user.id, { limit: req.query.limit }) });
}));
router.get('/insights', handler(async (req, res) => {
  res.json({ success: true, insights: await instagram.getAccountInsights(req.user.id, { period: req.query.period || 'day' }) });
}));
router.get('/media/:id/insights', handler(async (req, res) => {
  res.json({ success: true, insights: await instagram.getMediaInsights(req.user.id, req.params.id) });
}));
router.get('/performance', handler(async (req, res) => {
  res.json({ success: true, performance: await instagram.analyzePerformance(req.user.id, { limit: req.query.limit }) });
}));
router.get('/quota', handler(async (req, res) => {
  res.json({ success: true, quota: await instagram.publishingQuota(req.user.id) });
}));

// --- Generation (drafts only, never posts) ---
router.post('/generate/caption', handler(async (req, res) => {
  res.json({ success: true, result: await assistant.generateCaption(req.body || {}) });
}));
router.post('/generate/hashtags', handler(async (req, res) => {
  res.json({ success: true, result: await assistant.generateHashtags(req.body || {}) });
}));
router.post('/generate/ideas', handler(async (req, res) => {
  res.json({ success: true, result: await assistant.generateContentIdeas({ ...(req.body || {}), platform: 'instagram' }) });
}));
router.post('/generate/comment-draft', handler(async (req, res) => {
  res.json({ success: true, result: await assistant.draftComment(req.body || {}) });
}));

// --- Local drafts ---
router.get('/drafts', (req, res) => {
  res.json({ success: true, drafts: drafts.listDrafts(req.user.id, { platform: 'instagram' }) });
});
router.post('/drafts', handler(async (req, res) => {
  const draft = drafts.createDraft(req.user.id, { ...(req.body || {}), platform: 'instagram' });
  res.status(201).json({ success: true, draft });
}));
router.patch('/drafts/:id', handler(async (req, res) => {
  res.json({ success: true, draft: drafts.updateDraft(req.user.id, req.params.id, req.body || {}) });
}));
router.delete('/drafts/:id', handler(async (req, res) => {
  res.json({ success: true, ...drafts.deleteDraft(req.user.id, req.params.id) });
}));

// --- Publishing (bound approval) ---
function publishPayload(body = {}) {
  return instagram.validatePublishInput(body);
}
router.post('/publish/preview', handler(async (req, res) => {
  const payload = publishPayload(req.body || {});
  // Fail before approval when not connected — never ask the user to
  // approve something that cannot run.
  const status = oauth.getStatus(req.user.id);
  if (!status.connected) {
    return res.status(409).json({ success: false, message: `${status.detail} Nothing was published.` });
  }
  const quota = await instagram.publishingQuota(req.user.id).catch(() => null);
  const approval = approvalGate.issue(req.user.id, 'instagram_publish', payload);
  res.json({
    success: true,
    preview: {
      ...payload,
      account: status.account,
      quota,
      note: 'Meta fetches the media from the public https URL(s) above. Publishing is confirmed only by Meta\'s response (media id/permalink).',
    },
    ...approval,
  });
}));
router.post('/publish', handler(async (req, res) => {
  const payload = publishPayload(req.body || {});
  approvalGate.consume(req.user.id, 'instagram_publish', payload, req.body?.approvalToken);
  const result = await instagram.publish(req.user.id, payload);
  res.status(201).json({ success: true, result });
}));

// --- Comment posting (bound approval; drafts above never post) ---
function commentPayload(body = {}) {
  const mediaId = String(body.mediaId || '').trim();
  const message = String(body.message || '').trim();
  if (!mediaId) { const e = new Error('Which media? A media id is required.'); e.status = 400; e.expose = true; throw e; }
  if (!message) { const e = new Error('The comment is empty.'); e.status = 400; e.expose = true; throw e; }
  if (message.length > 2200) { const e = new Error('Comment is too long (max 2200 characters).'); e.status = 400; e.expose = true; throw e; }
  return { mediaId, message };
}
router.post('/comment/preview', handler(async (req, res) => {
  const payload = commentPayload(req.body || {});
  const status = oauth.getStatus(req.user.id);
  if (!status.connected) {
    return res.status(409).json({ success: false, message: `${status.detail} Nothing was posted.` });
  }
  const approval = approvalGate.issue(req.user.id, 'instagram_comment', payload);
  res.json({ success: true, preview: { ...payload, account: status.account }, ...approval });
}));
router.post('/comment', handler(async (req, res) => {
  const payload = commentPayload(req.body || {});
  approvalGate.consume(req.user.id, 'instagram_comment', payload, req.body?.approvalToken);
  const result = await instagram.postComment(req.user.id, payload);
  res.status(201).json({ success: true, result });
}));

// Publishing history from the activity log (real outcomes only).
router.get('/history', (req, res) => {
  const entries = activity.list(req.user.id, { limit: 200 })
    .filter((e) => e.action.startsWith('instagram_'));
  res.json({ success: true, history: entries });
});

module.exports = router;
