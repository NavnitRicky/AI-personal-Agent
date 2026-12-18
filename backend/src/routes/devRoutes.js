// Developer Assistant API (Phase 6).
//
//   GET    /api/dev/projects                     registered projects (honest empty state)
//   POST   /api/dev/projects                     register a folder (allowlist)
//   DELETE /api/dev/projects/:id                 unregister (files untouched)
//   GET    /api/dev/projects/:id/tree            file tree (ignored/secret marked)
//   GET    /api/dev/projects/:id/file?path=      read one file (secret refused)
//   GET    /api/dev/projects/:id/search?q=&regex=1
//   GET    /api/dev/projects/:id/analyse         deps/architecture from real files
//   GET    /api/dev/projects/:id/commands        detected test/build/lint commands
//   POST   /api/dev/projects/:id/edit/preview    diff + bound approval token
//   POST   /api/dev/projects/:id/edit            apply (approval token, backup)
//   POST   /api/dev/projects/:id/suggest-edit    AI edit -> same preview flow
//   POST   /api/dev/projects/:id/command/preview exact command + classification
//   POST   /api/dev/projects/:id/command         run (approval token)
//   GET    /api/dev/projects/:id/git/status|diff|log|branches
//   POST   /api/dev/projects/:id/git/commit/preview | /commit
//   POST   /api/dev/projects/:id/git/branch/preview | /branch
//   POST   /api/dev/projects/:id/git/push/preview   | /push
//   POST   /api/dev/assist                       code assistance (honest degraded fallback)
//
// Per-account allowlist; every write/command/git mutation requires a
// bound single-use approval token previewed with the exact payload.
const express = require('express');
const devProjects = require('../services/devProjects');
const devCommands = require('../services/devCommands');
const devAssistant = require('../services/devAssistant');

const router = express.Router();
// Edit payloads can carry a whole file; own parser (app.js skips its
// 1 MB parser for /api/dev).
router.use(express.json({ limit: '2mb' }));

function handler(fn) {
  return async (req, res, next) => {
    try { await fn(req, res); } catch (err) { next(err); }
  };
}
const pid = (req) => req.params.id;

router.get('/projects', (req, res) => {
  const projects = devProjects.listProjects(req.user.id);
  res.json({
    success: true, projects,
    empty: projects.length === 0,
    note: projects.length === 0
      ? 'No project folders registered yet. Register a folder to browse, search, edit (with approval), run commands and use Git — the assistant can only touch registered folders.'
      : undefined,
  });
});
router.post('/projects', handler(async (req, res) => {
  res.status(201).json({ success: true, project: devProjects.addProject(req.user.id, req.body || {}) });
}));
router.delete('/projects/:id', handler(async (req, res) => {
  res.json({ success: true, ...devProjects.removeProject(req.user.id, pid(req)) });
}));
router.get('/projects/:id/tree', handler(async (req, res) => {
  res.json({ success: true, ...devProjects.fileTree(req.user.id, pid(req)) });
}));
router.get('/projects/:id/file', handler(async (req, res) => {
  res.json({ success: true, file: devProjects.readProjectFile(req.user.id, pid(req), req.query.path || '') });
}));
router.get('/projects/:id/search', handler(async (req, res) => {
  res.json({
    success: true,
    ...devProjects.searchCode(req.user.id, pid(req), {
      query: req.query.q || '', regex: req.query.regex === '1',
      caseSensitive: req.query.case === '1',
    }),
  });
}));
router.get('/projects/:id/analyse', handler(async (req, res) => {
  res.json({ success: true, analysis: devProjects.analyseProject(req.user.id, pid(req)) });
}));
router.get('/projects/:id/commands', handler(async (req, res) => {
  res.json({ success: true, ...devProjects.detectedCommands(req.user.id, pid(req)) });
}));
router.post('/projects/:id/edit/preview', handler(async (req, res) => {
  res.json({ success: true, preview: devProjects.previewEdit(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/edit', handler(async (req, res) => {
  res.json({ success: true, result: devProjects.applyEdit(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/suggest-edit', handler(async (req, res) => {
  res.json({ success: true, preview: await devAssistant.suggestEdit(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/command/preview', handler(async (req, res) => {
  res.json({ success: true, preview: devCommands.previewCommand(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/command', handler(async (req, res) => {
  res.json({ success: true, result: await devCommands.runApprovedCommand(req.user.id, pid(req), req.body || {}) });
}));
router.get('/projects/:id/git/status', handler(async (req, res) => {
  res.json({ success: true, status: await devCommands.gitStatus(req.user.id, pid(req)) });
}));
router.get('/projects/:id/git/diff', handler(async (req, res) => {
  res.json({ success: true, ...(await devCommands.gitDiff(req.user.id, pid(req), { staged: req.query.staged === '1', path: req.query.path || '' })) });
}));
router.get('/projects/:id/git/log', handler(async (req, res) => {
  res.json({ success: true, ...(await devCommands.gitLog(req.user.id, pid(req), { limit: req.query.limit })) });
}));
router.get('/projects/:id/git/branches', handler(async (req, res) => {
  res.json({ success: true, ...(await devCommands.gitBranches(req.user.id, pid(req))) });
}));
router.post('/projects/:id/git/commit/preview', handler(async (req, res) => {
  res.json({ success: true, preview: await devCommands.previewGitCommit(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/git/commit', handler(async (req, res) => {
  res.json({ success: true, result: await devCommands.gitCommit(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/git/branch/preview', handler(async (req, res) => {
  res.json({ success: true, preview: await devCommands.previewGitBranch(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/git/branch', handler(async (req, res) => {
  res.json({ success: true, result: await devCommands.gitCreateBranch(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/git/push/preview', handler(async (req, res) => {
  res.json({ success: true, preview: await devCommands.previewGitPush(req.user.id, pid(req), req.body || {}) });
}));
router.post('/projects/:id/git/push', handler(async (req, res) => {
  res.json({ success: true, result: await devCommands.gitPush(req.user.id, pid(req), req.body || {}) });
}));
router.post('/assist', handler(async (req, res) => {
  res.json({ success: true, result: await devAssistant.codeAssist(req.user.id, req.body || {}) });
}));

module.exports = router;
