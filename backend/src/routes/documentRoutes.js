// Documents API (Phase 7).
//
//   GET    /api/documents                      library + folders/tags/usage (honest empty state)
//   POST   /api/documents/upload               multipart file (+folderId, tags) — validated
//   GET    /api/documents/search?q=            full-text search with snippets
//   GET    /api/documents/:id                  metadata + extracted sections (viewer)
//   GET    /api/documents/:id/download         original file
//   GET    /api/documents/:id/export?format=   extracted text as md/txt/docx/pdf
//   POST   /api/documents/:id/summarise        AI summary (labelled extractive fallback)
//   POST   /api/documents/:id/key-info         dates/amounts/emails/names
//   POST   /api/documents/ask                  Q&A with citations {question, documentIds?}
//   POST   /api/documents/compare              {documentIds:[a,b]}
//   POST   /api/documents/generate             create MD/TXT/DOCX/PDF into the library
//   POST   /api/documents/folders              create folder
//   DELETE /api/documents/folders/:id          delete folder (docs move to root)
//   PUT    /api/documents/:id/tags             set tags
//   POST   /api/documents/:id/restore          undo trash
//   POST   /api/documents/action/preview       rename/move/delete/purge/overwrite/create
//                                              -> exact payload + bound approval token
//   POST   /api/documents/action/execute       execute with the approval token
//                                              (overwrite: multipart with replacement file)
//
// Per-account isolation via req.user.id; consequential actions need
// the bound token from preview (see documents.js / approvalGate).
const express = require('express');
const multer = require('multer');
const documents = require('../services/documents');

const router = express.Router();
router.use(express.json({ limit: '2mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: documents.limits().maxFileBytes, files: 1 },
});

function handler(fn) {
  return async (req, res, next) => {
    try { await fn(req, res); } catch (err) { next(err); }
  };
}

function uploadMiddleware(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? `File is too large. The limit is ${Math.round(documents.limits().maxFileBytes / 1048576)} MB per file. Nothing was uploaded.`
        : `Upload failed: ${err.message}`;
      const wrapped = new Error(message);
      wrapped.status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      wrapped.expose = true;
      return next(wrapped);
    }
    return next();
  });
}

function parseTags(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) return parsed; } catch { /* comma list */ }
    return raw.split(',').map((t) => t.trim()).filter(Boolean);
  }
  return [];
}

router.get('/', (req, res) => {
  const result = documents.listDocuments(req.user.id, {
    folderId: req.query.folderId,
    tag: req.query.tag,
    trashedOnly: req.query.trash === '1',
  });
  res.json({
    success: true,
    ...result,
    note: result.empty && req.query.trash !== '1'
      ? 'No documents yet. Upload a PDF, DOCX, TXT, MD, CSV, XLSX or JSON file to summarise, search and ask questions about it.'
      : undefined,
  });
});

router.post('/upload', uploadMiddleware, handler(async (req, res) => {
  if (!req.file) {
    const err = new Error('No file was uploaded (form field "file").');
    err.status = 400; err.expose = true;
    throw err;
  }
  const document = await documents.uploadDocument(req.user.id, {
    originalName: req.file.originalname,
    mimetype: req.file.mimetype,
    buffer: req.file.buffer,
    folderId: req.body?.folderId || null,
    tags: parseTags(req.body?.tags),
  });
  res.status(201).json({ success: true, document });
}));

router.get('/search', handler(async (req, res) => {
  res.json({ success: true, ...documents.searchDocuments(req.user.id, req.query.q || '') });
}));

router.post('/ask', handler(async (req, res) => {
  const { question, documentIds } = req.body || {};
  res.json({ success: true, result: await documents.askDocuments(req.user.id, { question, documentIds: Array.isArray(documentIds) ? documentIds : [] }) });
}));

router.post('/compare', handler(async (req, res) => {
  res.json({ success: true, result: await documents.compareDocuments(req.user.id, req.body?.documentIds || []) });
}));

router.post('/generate', handler(async (req, res) => {
  const document = await documents.generateIntoLibrary(req.user.id, req.body || {});
  res.status(201).json({ success: true, document });
}));

router.post('/folders', handler(async (req, res) => {
  res.status(201).json({ success: true, folder: documents.createFolder(req.user.id, req.body || {}) });
}));
router.delete('/folders/:id', handler(async (req, res) => {
  res.json({ success: true, result: documents.deleteFolder(req.user.id, req.params.id) });
}));

// Consequential actions: preview (exact payload + bound token) then
// execute. Overwrite execute is multipart (replacement file + fields);
// other actions are JSON.
router.post('/action/preview', handler(async (req, res) => {
  const { action, ...input } = req.body || {};
  res.json({ success: true, preview: documents.previewAction(req.user.id, action, input) });
}));
router.post('/action/execute', (req, res, next) => {
  if ((req.headers['content-type'] || '').startsWith('multipart/form-data')) {
    return uploadMiddleware(req, res, next);
  }
  return next();
}, handler(async (req, res) => {
  const body = req.body || {};
  const { action, approvalToken, ...input } = body;
  // Multipart numeric fields arrive as strings.
  if (input.newSize !== undefined) input.newSize = Number(input.newSize);
  const result = await documents.executeAction(
    req.user.id, action, input, approvalToken, req.file ? req.file.buffer : null
  );
  res.json({ success: true, result });
}));

router.get('/:id', handler(async (req, res) => {
  res.json({ success: true, ...documents.getDocument(req.user.id, req.params.id) });
}));

router.get('/:id/download', handler(async (req, res) => {
  const file = documents.downloadDocument(req.user.id, req.params.id);
  res.setHeader('Content-Type', file.mime);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  res.sendFile(file.path);
}));

router.get('/:id/export', handler(async (req, res) => {
  const exported = documents.exportDocument(req.user.id, req.params.id, req.query.format || 'md');
  res.setHeader('Content-Type', exported.mime);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(exported.name)}`);
  res.send(exported.buffer);
}));

router.post('/:id/summarise', handler(async (req, res) => {
  res.json({ success: true, result: await documents.summariseDocument(req.user.id, req.params.id) });
}));
router.post('/:id/key-info', handler(async (req, res) => {
  res.json({ success: true, result: await documents.extractKeyInfo(req.user.id, req.params.id) });
}));
router.put('/:id/tags', handler(async (req, res) => {
  res.json({ success: true, document: documents.setTags(req.user.id, req.params.id, req.body?.tags || []) });
}));
router.post('/:id/restore', handler(async (req, res) => {
  res.json({ success: true, document: documents.restoreDocument(req.user.id, req.params.id) });
}));

module.exports = router;
