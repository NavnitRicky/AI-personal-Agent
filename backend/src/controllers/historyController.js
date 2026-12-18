const historyService = require('../services/historyService');

async function list(req, res, next) {
  try { res.json({ success: true, conversations: await historyService.listConversations({ query: req.query.q || req.query.search, userId: req.user.id }) }); }
  catch (err) { next(err); }
}

async function getOne(req, res, next) {
  try {
    const conv = await historyService.getConversation(req.params.id, req.user.id);
    if (!conv) return res.status(404).json({ success: false, message: 'Conversation not found.' });
    res.json({ success: true, conversation: conv });
  } catch (err) { next(err); }
}

async function save(req, res, next) {
  try {
    const saved = await historyService.saveConversation({ ...(req.body || {}), userId: req.user.id });
    res.json({ success: true, conversation: saved });
  } catch (err) { next(err); }
}

async function remove(req, res, next) {
  try {
    const deleted = await historyService.deleteConversation(req.params.id, req.user.id);
    if (!deleted) return res.status(404).json({ success: false, message: 'Conversation not found.' });
    res.json({ success: true, deleted: true });
  } catch (err) { next(err); }
}

async function rename(req, res, next) {
  try {
    const renamed = await historyService.renameConversation(req.params.id, (req.body || {}).title, req.user.id);
    if (!renamed) return res.status(404).json({ success: false, message: 'Conversation not found.' });
    res.json({ success: true, conversation: renamed });
  } catch (err) { next(err); }
}

module.exports = { list, getOne, save, remove, rename };
