const historyService = require('../services/historyService');

async function list(req, res, next) {
  try { res.json({ success: true, conversations: await historyService.listConversations() }); }
  catch (err) { next(err); }
}

async function getOne(req, res, next) {
  try {
    const conv = await historyService.getConversation(req.params.id);
    if (!conv) return res.status(404).json({ success: false, message: 'Conversation not found.' });
    res.json({ success: true, conversation: conv });
  } catch (err) { next(err); }
}

async function save(req, res, next) {
  try {
    const saved = await historyService.saveConversation(req.body || {});
    res.json({ success: true, conversation: saved });
  } catch (err) { next(err); }
}

async function remove(req, res, next) {
  try {
    const deleted = await historyService.deleteConversation(req.params.id);
    if (!deleted) return res.status(404).json({ success: false, message: 'Conversation not found.' });
    res.json({ success: true, deleted: true });
  } catch (err) { next(err); }
}

module.exports = { list, getOne, save, remove };
