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
    const memory = await memoryService.getMemory(req.params.id);
    res.json({ success: true, memory });
  } catch (err) {
    next(err);
  }
}

async function create(req, res, next) {
  try {
    const memory = await memoryService.createMemory(req.body || {});
    res.status(201).json({ success: true, memory });
  } catch (err) {
    next(err);
  }
}

async function update(req, res, next) {
  try {
    const memory = await memoryService.updateMemory(req.params.id, req.body || {});
    res.json({ success: true, memory });
  } catch (err) {
    next(err);
  }
}

async function remove(req, res, next) {
  try {
    const deleted = await memoryService.deleteMemory(req.params.id);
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
