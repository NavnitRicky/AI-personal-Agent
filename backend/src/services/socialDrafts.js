// Per-account local drafts for Instagram / YouTube (Phase 5).
// Drafts are LOCAL only — saving a draft never publishes anything.
// Publishing/uploading always goes through the approval preview in
// the routes (or the agent approval card) with the exact payload.
// Same store pattern as emailDrafts/reminders: JSON per account,
// mode 0600, atomic writes via localStore.
const crypto = require('crypto');
const { readJson, writeJson, storeError, cleanText } = require('./localStore');

const FILE = 'social-drafts.json';
const MAX_DRAFTS = 200;
const PLATFORMS = ['instagram', 'youtube'];

function readAll(userId) {
  const data = readJson(userId, FILE, { drafts: [] });
  return Array.isArray(data.drafts) ? data.drafts : [];
}
function writeAll(userId, drafts) {
  writeJson(userId, FILE, { drafts: drafts.slice(-MAX_DRAFTS) });
}

// Normalise + validate a draft. Unknown fields are dropped so what
// is stored (and later previewed for approval) is exactly this shape.
function validateDraft(input = {}) {
  const platform = String(input.platform || '').toLowerCase();
  if (!PLATFORMS.includes(platform)) {
    throw storeError('A draft needs a platform: "instagram" or "youtube".');
  }
  const kind = cleanText(input.kind || (platform === 'instagram' ? 'post' : 'video'), 40, 'Draft kind') || 'post';
  return {
    platform,
    kind,
    title: cleanText(input.title || '', 300, 'Title'),
    caption: cleanText(input.caption || '', 2200, 'Caption'),
    description: cleanText(input.description || '', 5000, 'Description'),
    hashtags: (Array.isArray(input.hashtags) ? input.hashtags : [])
      .map((h) => String(h || '').trim().replace(/^#+/, ''))
      .filter(Boolean)
      .slice(0, 30),
    tags: (Array.isArray(input.tags) ? input.tags : [])
      .map((t) => String(t || '').trim())
      .filter(Boolean)
      .slice(0, 30),
    mediaUrls: (Array.isArray(input.mediaUrls) ? input.mediaUrls : [])
      .map((u) => String(u || '').trim())
      .filter(Boolean)
      .slice(0, 10),
    mediaType: ['image', 'video', 'reel', 'carousel'].includes(input.mediaType) ? input.mediaType : 'image',
    privacyStatus: ['private', 'unlisted', 'public'].includes(input.privacyStatus) ? input.privacyStatus : 'private',
    notes: cleanText(input.notes || '', 2000, 'Notes'),
  };
}

function listDrafts(userId, { platform = '' } = {}) {
  return readAll(userId)
    .filter((d) => !platform || d.platform === platform)
    .slice()
    .reverse();
}

function getDraft(userId, id) {
  const draft = readAll(userId).find((d) => d.id === id);
  if (!draft) throw storeError('That draft could not be found in this account.', 404);
  return draft;
}

function createDraft(userId, input) {
  const now = new Date().toISOString();
  const draft = { id: crypto.randomUUID(), ...validateDraft(input), createdAt: now, updatedAt: now };
  const drafts = readAll(userId);
  drafts.push(draft);
  writeAll(userId, drafts);
  return draft;
}

function updateDraft(userId, id, patch = {}) {
  const drafts = readAll(userId);
  const idx = drafts.findIndex((d) => d.id === id);
  if (idx < 0) throw storeError('That draft could not be found in this account.', 404);
  const merged = validateDraft({ ...drafts[idx], ...patch, platform: drafts[idx].platform });
  drafts[idx] = { ...drafts[idx], ...merged, updatedAt: new Date().toISOString() };
  writeAll(userId, drafts);
  return drafts[idx];
}

function deleteDraft(userId, id) {
  const drafts = readAll(userId);
  const next = drafts.filter((d) => d.id !== id);
  if (next.length === drafts.length) throw storeError('That draft could not be found in this account.', 404);
  writeAll(userId, next);
  return { deleted: true, id };
}

module.exports = { listDrafts, getDraft, createDraft, updateDraft, deleteDraft, validateDraft, PLATFORMS };
