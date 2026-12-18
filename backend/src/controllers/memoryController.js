// Memory API handlers — thin wrappers over memoryService.
// The frontend reaches Supabase only through these routes; the
// service-role key never leaves the server.
const { isSupabaseConfigured } = require('../config/supabase');
const memoryService = require('../services/memoryService');

function configured(req, res) {
  res.json({ success: true, configured: isSupabaseConfigured() });
}

async function list(req, res, next) {
  try {
    const memories = await memoryService.listMemories({
      ownerId: req.user.supabaseOwnerId,
      category: req.query.category || undefined,
      status: req.query.status || undefined,
      search: req.query.search || undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    });
    res.json({ success: true, memories });
  } catch (err) {
    next(err);
  }
}

async function getOne(req, res, next) {
  try {
    const memory = await memoryService.getMemory(req.params.id, req.user.supabaseOwnerId);
    res.json({ success: true, memory });
  } catch (err) {
    next(err);
  }
}

async function create(req, res, next) {
  try {
    const body = req.body || {};
    // Duplicate detection on save: the same memory twice helps no
    // one. 409 with the existing memory; the UI confirms and can
    // re-send with force:true. A contradiction is NOT blocked here
    // (the user adding it manually is the decision), it is reported.
    if (!body.force && body.memory_key && body.memory_value) {
      try {
        const { classifyCandidate } = require('../services/memoryConflicts');
        const existing = await memoryService.listMemories({ limit: 200, ownerId: req.user.supabaseOwnerId });
        const verdict = classifyCandidate(body, existing);
        if (verdict.type === 'duplicate') {
          return res.status(409).json({
            success: false,
            message: 'A very similar memory already exists.',
            duplicate: verdict.existing,
          });
        }
      } catch {
        /* duplicate check is best-effort; creation validates itself */
      }
    }
    const { force, ...rest } = body;
    const memory = await memoryService.createMemory({ ...rest, ownerId: req.user.supabaseOwnerId });
    res.status(201).json({ success: true, memory });
  } catch (err) {
    next(err);
  }
}

async function update(req, res, next) {
  try {
    const memory = await memoryService.updateMemory(req.params.id, req.body || {}, req.user.supabaseOwnerId);
    res.json({ success: true, memory });
  } catch (err) {
    next(err);
  }
}

async function remove(req, res, next) {
  try {
    const deleted = await memoryService.deleteMemory(req.params.id, req.user.supabaseOwnerId);
    if (!deleted) {
      const err = new Error('Memory not found.');
      err.status = 404;
      throw err;
    }
    res.json({ success: true, deleted: true });
  } catch (err) {
    next(err);
  }
}

module.exports = { configured, list, getOne, create, update, remove };
