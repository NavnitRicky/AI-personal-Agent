// Developer Assistant project workspace (Phase 6).
//
// Safety model (docs/developer-assistant.md):
// - Per-account explicit allowlist: the agent/UI can only touch
//   project roots the signed-in user registered. Every path is
//   resolved against the registered root; traversal (..), absolute
//   paths outside the root, and symlink escapes are refused.
// - Secret files (.env*, *.pem, *.key, credentials*, id_rsa*,
//   anything under .ssh/ or .aws/, token files) are never read,
//   searched, edited or sent to the AI provider. Reads are refused
//   with an explanation; search/analysis skip them entirely.
// - Edits are previewed as a unified diff and applied only with a
//   bound single-use approval token (approvalGate) tied to the
//   exact project + path + new-content hash + base-content hash.
//   If the file changed since preview, applying is refused.
//   Overwritten files are backed up under the account data dir.
// - No new dependencies: Node built-ins only (fs, path, crypto).
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { readJson, writeJson, storeError } = require('./localStore');
const { userDataDir } = require('../config/dataDir');
const approvalGate = require('./approvalGate');
const activity = require('./activityLog');

const FILE = 'dev-projects.json';
const MAX_PROJECTS = 50;
const MAX_READ_BYTES = 512 * 1024;
const MAX_EDIT_BYTES = 1024 * 1024;
const MAX_TREE_ENTRIES = 2000;
const MAX_TREE_DEPTH = 8;
const MAX_SEARCH_FILES = 2000;
const MAX_SEARCH_RESULTS = 200;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;

const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'coverage',
  'vendor', '__pycache__', '.venv', 'venv', '.cache', 'target',
  '.idea', '.vscode', 'out', '.turbo',
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip',
  '.gz', '.tar', '.mp3', '.mp4', '.mov', '.wav', '.woff', '.woff2',
  '.ttf', '.eot', '.exe', '.dll', '.so', '.dylib', '.bin', '.class',
  '.jar', '.pyc', '.db', '.sqlite', '.sqlite3',
]);

// --- Secret-file detection -------------------------------------------
// A path is secret if ANY segment is .ssh/.aws/.gnupg, or the file
// name matches a credential pattern. .env.example / .env.sample /
// .env.template are documentation templates (no real values by
// convention) and are readable — but editing them is allowed only
// like any file; real .env* files are fully blocked.
function isSecretPath(relPath) {
  const parts = String(relPath || '').split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return false;
  for (const part of parts.slice(0, -1)) {
    if (['.ssh', '.aws', '.gnupg', '.kube'].includes(part.toLowerCase())) return true;
  }
  const name = parts[parts.length - 1].toLowerCase();
  if (['.ssh', '.aws', '.gnupg', '.kube'].includes(name)) return true;
  if (/^\.env(\..+)?$/.test(name)) {
    return !/\.(example|sample|template|dist)$/.test(name);
  }
  if (/\.(pem|key|p12|pfx|keystore|jks)$/.test(name)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\..+)?$/.test(name)) return true;
  if (/^credentials?(\..+)?$/.test(name)) return true;
  if (/^(secrets?|tokens?|auth|passwords?)(\..+)?\.(json|ya?ml|toml|ini|txt)$/.test(name)) return true;
  if (/\.token$/.test(name)) return true;
  if (name === '.npmrc' || name === '.pypirc' || name === '.netrc') return true;
  if (name === 'service-account.json' || /service[-_]?account.*\.json$/.test(name)) return true;
  return false;
}

// Redact secret-looking values from text before it is shown in logs
// or sent to the AI provider. Defence in depth: secret FILES are
// never read at all; this catches keys pasted into normal code/text.
function redactSecrets(text) {
  let out = String(text || '');
  out = out.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted private key]');
  out = out.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]');
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[A-Za-z0-9_-]{8,}|AKIA[A-Z0-9]{12,})/g, '[redacted]');
  out = out.replace(/((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|private[_-]?key)\s*[:=]\s*)(["']?)[^\s"']{4,}\2/gi, '$1$2[redacted]$2');
  out = out.replace(/([a-z][a-z0-9+.-]{0,31}:\/\/[^:\s/@]{1,64}:)[^@\s/]{1,128}(@)/gi, '$1[redacted]$2');
  return out;
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

// --- Registry ---------------------------------------------------------
function readProjects(userId) {
  const data = readJson(userId, FILE, { projects: [] });
  return Array.isArray(data.projects) ? data.projects : [];
}
function writeProjects(userId, projects) {
  writeJson(userId, FILE, { projects });
}
function publicProject(p) {
  let exists = false;
  try { exists = fs.statSync(p.rootPath).isDirectory(); } catch { exists = false; }
  return { id: p.id, name: p.name, rootPath: p.rootPath, createdAt: p.createdAt, exists };
}
function listProjects(userId) {
  return readProjects(userId).map(publicProject);
}
function getProject(userId, projectId) {
  const project = readProjects(userId).find((p) => p.id === projectId);
  if (!project) throw storeError('That project is not registered on this account. Register it in the Developer workspace first — nothing was touched.', 404);
  return project;
}
// Resolve a project by id OR by (case-insensitive) name, for the
// agent. Ambiguity / absence is an honest error naming the options,
// never a guess.
function resolveProject(userId, ref) {
  const projects = readProjects(userId);
  if (!projects.length) {
    throw storeError('No project folders are registered on this account yet. Open the Developer workspace and register a project folder first — nothing was touched.', 404);
  }
  const wanted = String(ref || '').trim();
  if (!wanted) {
    if (projects.length === 1) return projects[0];
    throw storeError(`Which project? You have ${projects.length} registered: ${projects.map((p) => p.name).join(', ')}. Name one (for example "in ${projects[0].name}") — nothing was touched.`, 400);
  }
  const byId = projects.find((p) => p.id === wanted);
  if (byId) return byId;
  const byName = projects.filter((p) => p.name.toLowerCase() === wanted.toLowerCase());
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) throw storeError(`More than one registered project is named "${wanted}". Use the Developer workspace to pick the exact one — nothing was touched.`, 400);
  const partial = projects.filter((p) => p.name.toLowerCase().includes(wanted.toLowerCase()));
  if (partial.length === 1) return partial[0];
  throw storeError(`No registered project matches "${wanted}". Registered: ${projects.map((p) => p.name).join(', ')}. Nothing was touched.`, 404);
}

function addProject(userId, { name = '', rootPath = '' } = {}) {
  const raw = String(rootPath || '').trim();
  if (!raw) throw storeError('Give the absolute path of the project folder (for example /Users/you/Projects/my-app).');
  if (!path.isAbsolute(raw)) throw storeError('The project path must be absolute (starting with /), so there is no ambiguity about which folder is allowed.');
  let real;
  try {
    real = fs.realpathSync(raw);
  } catch {
    throw storeError(`That folder does not exist on this machine: ${raw}. Check the path and try again — nothing was registered.`, 404);
  }
  if (!fs.statSync(real).isDirectory()) throw storeError(`That path is a file, not a folder: ${raw}. Register the project folder itself.`);
  const home = os.homedir();
  const systemRoots = ['/', '/etc', '/usr', '/var', '/bin', '/sbin', '/System', '/Library', '/private', '/opt'];
  if (systemRoots.includes(real) || real === home) {
    throw storeError('That folder is too broad to register (system folder or your whole home folder). Register the specific project folder inside it instead.');
  }
  const projects = readProjects(userId);
  if (projects.some((p) => p.rootPath === real)) {
    throw storeError('That folder is already registered on this account.');
  }
  if (projects.length >= MAX_PROJECTS) throw storeError(`At most ${MAX_PROJECTS} projects can be registered. Remove one first.`);
  const cleanName = String(name || '').trim().slice(0, 80) || path.basename(real);
  const project = { id: crypto.randomUUID(), name: cleanName, rootPath: real, createdAt: new Date().toISOString() };
  projects.push(project);
  writeProjects(userId, projects);
  activity.record(userId, { action: 'dev_project_registered', details: `Registered project "${cleanName}" (${real})`, source: 'developer' });
  return publicProject(project);
}

function removeProject(userId, projectId) {
  const projects = readProjects(userId);
  const project = projects.find((p) => p.id === projectId);
  if (!project) throw storeError('That project is not registered on this account.', 404);
  writeProjects(userId, projects.filter((p) => p.id !== projectId));
  activity.record(userId, { action: 'dev_project_removed', details: `Unregistered project "${project.name}" (files untouched)`, source: 'developer' });
  return { removed: true, name: project.name, note: 'Only the registration was removed — no files were deleted or changed.' };
}

// --- Path containment -------------------------------------------------
// Resolve relPath inside the project root. Refuses absolute paths,
// traversal, and symlink escapes (the real path of the target — or
// of its nearest existing ancestor for new files — must stay inside
// the real root).
function resolveInside(project, relPath, { mustExist = true } = {}) {
  const rel = String(relPath || '').trim();
  if (!rel || rel === '.') return { abs: project.rootPath, rel: '' };
  if (path.isAbsolute(rel)) throw storeError('Use a path relative to the project root (absolute paths outside the registered project are refused).', 403);
  const abs = path.resolve(project.rootPath, rel);
  const relToRoot = path.relative(project.rootPath, abs);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    throw storeError('That path escapes the registered project folder, so it was refused. Nothing was read or changed.', 403);
  }
  // Symlink check: walk up to the nearest existing ancestor and
  // verify its real path is still inside the root.
  let probe = abs;
  while (true) {
    try {
      const real = fs.realpathSync(probe);
      const realRel = path.relative(project.rootPath, real);
      if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw storeError('That path leads outside the registered project folder through a symbolic link, so it was refused. Nothing was read or changed.', 403);
      }
      break;
    } catch (err) {
      if (err.expose) throw err;
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }
  if (mustExist && !fs.existsSync(abs)) {
    throw storeError(`No such file or folder in this project: ${rel}`, 404);
  }
  return { abs, rel: relToRoot.split(path.sep).join('/') };
}

function assertNotSecret(rel) {
  if (isSecretPath(rel)) {
    throw storeError(`"${rel}" looks like a secret/credential file, so it is never read, searched, edited or sent to the AI. Open it yourself in your editor if you need it.`, 403);
  }
}

// --- File tree / read / search ---------------------------------------
function fileTree(userId, projectId, { maxDepth = MAX_TREE_DEPTH } = {}) {
  const project = getProject(userId, projectId);
  let count = 0;
  let truncated = false;
  function walk(absDir, relDir, depth) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return [];
    }
    entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    const out = [];
    for (const entry of entries) {
      if (count >= MAX_TREE_ENTRIES) { truncated = true; break; }
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      count += 1;
      if (entry.isDirectory()) {
        const ignored = IGNORED_DIRS.has(entry.name);
        out.push({
          name: entry.name, path: rel, type: 'dir', ignored,
          secret: isSecretPath(rel),
          children: ignored || depth >= maxDepth ? [] : walk(path.join(absDir, entry.name), rel, depth + 1),
          ...(ignored ? { note: 'Contents hidden (dependency/build folder)' } : {}),
        });
      } else {
        let size = null;
        try { size = fs.statSync(path.join(absDir, entry.name)).size; } catch { size = null; }
        out.push({ name: entry.name, path: rel, type: 'file', size, secret: isSecretPath(rel), symlink: entry.isSymbolicLink() });
      }
    }
    return out;
  }
  const tree = walk(project.rootPath, '', 0);
  return { project: publicProject(project), tree, entryCount: count, truncated };
}

function languageFor(rel) {
  const ext = path.extname(rel).toLowerCase();
  const map = {
    '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
    '.ts': 'typescript', '.tsx': 'typescript', '.json': 'json', '.py': 'python',
    '.java': 'java', '.c': 'c', '.cpp': 'cpp', '.h': 'c', '.cs': 'csharp',
    '.go': 'go', '.rs': 'rust', '.rb': 'ruby', '.php': 'php', '.html': 'html',
    '.css': 'css', '.scss': 'scss', '.md': 'markdown', '.yml': 'yaml', '.yaml': 'yaml',
    '.toml': 'toml', '.sh': 'bash', '.sql': 'sql', '.xml': 'xml',
  };
  return map[ext] || 'text';
}

function readProjectFile(userId, projectId, relPath) {
  const project = getProject(userId, projectId);
  const { abs, rel } = resolveInside(project, relPath);
  assertNotSecret(rel);
  const stat = fs.statSync(abs);
  if (!stat.isFile()) throw storeError(`"${rel}" is a folder, not a file.`);
  if (BINARY_EXTS.has(path.extname(rel).toLowerCase())) {
    throw storeError(`"${rel}" is a binary file, so it cannot be shown as text.`);
  }
  if (stat.size > MAX_READ_BYTES) {
    throw storeError(`"${rel}" is ${stat.size} bytes — larger than the ${MAX_READ_BYTES}-byte read limit. Open it in your editor instead.`);
  }
  const buffer = fs.readFileSync(abs);
  if (buffer.includes(0)) throw storeError(`"${rel}" appears to be binary, so it cannot be shown as text.`);
  const content = buffer.toString('utf8');
  return {
    project: publicProject(project), path: rel, size: stat.size,
    language: languageFor(rel), content, lines: content.split('\n').length,
    sha256: sha256(content),
  };
}

function* walkFiles(project, { maxFiles = MAX_SEARCH_FILES } = {}) {
  let scanned = 0;
  const stack = [''];
  while (stack.length) {
    const relDir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(project.rootPath, relDir), { withFileTypes: true });
    } catch { continue; }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !isSecretPath(rel)) stack.push(rel);
      } else if (entry.isFile()) {
        scanned += 1;
        if (scanned > maxFiles) return;
        yield rel;
      }
    }
  }
}

function searchCode(userId, projectId, { query = '', regex = false, caseSensitive = false } = {}) {
  const project = getProject(userId, projectId);
  const q = String(query || '').trim();
  if (!q) throw storeError('Give a search text (for example a function name).');
  if (q.length > 200) throw storeError('Search text is too long (max 200 characters).');
  let matcher;
  if (regex) {
    try { matcher = new RegExp(q, caseSensitive ? '' : 'i'); }
    catch { throw storeError('That is not a valid regular expression.'); }
  }
  const needle = caseSensitive ? q : q.toLowerCase();
  const results = [];
  let filesScanned = 0;
  let secretSkipped = 0;
  let truncated = false;
  for (const rel of walkFiles(project)) {
    if (results.length >= MAX_SEARCH_RESULTS) { truncated = true; break; }
    if (isSecretPath(rel)) { secretSkipped += 1; continue; }
    if (BINARY_EXTS.has(path.extname(rel).toLowerCase())) continue;
    const abs = path.join(project.rootPath, rel);
    let stat;
    try { stat = fs.statSync(abs); } catch { continue; }
    if (stat.size > MAX_SEARCH_FILE_BYTES) continue;
    // Symlink escape guard for searched files.
    try { resolveInside(project, rel); } catch { continue; }
    filesScanned += 1;
    let content;
    try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (content.includes('\0')) continue;
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      // Regex on very long lines risks catastrophic backtracking;
      // skip those lines for regex search (literal search is safe).
      if (regex && lines[i].length > 2000) continue;
      const hit = regex ? matcher.test(lines[i]) : (caseSensitive ? lines[i] : lines[i].toLowerCase()).includes(needle);
      if (hit) {
        results.push({ path: rel, line: i + 1, text: redactSecrets(lines[i].trim()).slice(0, 300) });
        if (results.length >= MAX_SEARCH_RESULTS) { truncated = true; break; }
      }
    }
  }
  return {
    project: publicProject(project), query: q, results,
    matchCount: results.length, filesScanned, secretFilesSkipped: secretSkipped,
    truncated,
    note: 'node_modules/.git/build folders and secret files are never searched.',
  };
}

// --- Dependency / architecture analysis (from real files) -------------
function readJsonFile(abs) {
  try { return JSON.parse(fs.readFileSync(abs, 'utf8')); } catch { return null; }
}
function analyseProject(userId, projectId) {
  const project = getProject(userId, projectId);
  const root = project.rootPath;
  const extCounts = {};
  let fileCount = 0;
  let totalLines = 0;
  const topLevel = [];
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      topLevel.push({ name: e.name, type: e.isDirectory() ? 'dir' : 'file', secret: isSecretPath(e.name) });
    }
  } catch { /* unreadable root reported via exists flag */ }
  topLevel.sort((a, b) => a.name.localeCompare(b.name));
  for (const rel of walkFiles(project, { maxFiles: 5000 })) {
    if (isSecretPath(rel)) continue;
    fileCount += 1;
    const ext = path.extname(rel).toLowerCase() || '(none)';
    extCounts[ext] = (extCounts[ext] || 0) + 1;
    const abs = path.join(root, rel);
    try {
      const stat = fs.statSync(abs);
      if (stat.size <= MAX_SEARCH_FILE_BYTES && !BINARY_EXTS.has(ext)) {
        totalLines += fs.readFileSync(abs, 'utf8').split('\n').length;
      }
    } catch { /* skip unreadable */ }
  }
  const pkg = readJsonFile(path.join(root, 'package.json'));
  const manifests = ['package.json', 'requirements.txt', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'Gemfile', 'composer.json', 'Dockerfile', 'docker-compose.yml']
    .filter((m) => fs.existsSync(path.join(root, m)));
  const lockfiles = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb']
    .filter((m) => fs.existsSync(path.join(root, m)));
  const deps = pkg ? Object.entries({ ...(pkg.dependencies || {}) }).map(([name, version]) => ({ name, version: String(version) })) : [];
  const devDeps = pkg ? Object.entries({ ...(pkg.devDependencies || {}) }).map(([name, version]) => ({ name, version: String(version) })) : [];
  const frameworkHints = [];
  const allDepNames = [...deps, ...devDeps].map((d) => d.name);
  const FRAMEWORKS = { react: 'React', next: 'Next.js', vue: 'Vue', '@angular/core': 'Angular', express: 'Express', '@nestjs/core': 'NestJS', vite: 'Vite', typescript: 'TypeScript', tailwindcss: 'Tailwind CSS', mongoose: 'Mongoose/MongoDB', '@supabase/supabase-js': 'Supabase', prisma: 'Prisma', jest: 'Jest', vitest: 'Vitest', playwright: 'Playwright' };
  for (const [dep, label] of Object.entries(FRAMEWORKS)) if (allDepNames.includes(dep)) frameworkHints.push(label);
  const entryPoints = ['src/index.js', 'src/index.jsx', 'src/index.ts', 'src/index.tsx', 'src/main.jsx', 'src/main.ts', 'src/App.jsx', 'src/App.tsx', 'index.js', 'server.js', 'src/server.js', 'app.js', 'main.py', 'app.py', 'manage.py', 'main.go']
    .filter((f) => fs.existsSync(path.join(root, f)));
  if (pkg?.main) entryPoints.unshift(`package.json main: ${pkg.main}`);
  const testDirs = ['tests', 'test', '__tests__', 'spec', 'backend/tests', 'frontend/tests']
    .filter((d) => { try { return fs.statSync(path.join(root, d)).isDirectory(); } catch { return false; } });
  const isGitRepo = fs.existsSync(path.join(root, '.git'));
  const summaryLines = [
    `Project "${project.name}" at ${root}: ${fileCount} source files (dependency/build folders excluded), about ${totalLines} lines.`,
    manifests.length ? `Manifests: ${manifests.join(', ')}${lockfiles.length ? ` (lockfiles: ${lockfiles.join(', ')})` : ''}.` : 'No recognised package manifest at the root.',
    frameworkHints.length ? `Detected from dependencies: ${frameworkHints.join(', ')}.` : '',
    pkg?.scripts ? `npm scripts: ${Object.keys(pkg.scripts).join(', ')}.` : '',
    entryPoints.length ? `Likely entry points: ${entryPoints.join(', ')}.` : '',
    testDirs.length ? `Test folders: ${testDirs.join(', ')}.` : 'No test folder found at the usual locations.',
    isGitRepo ? 'This folder is a Git repository.' : 'This folder is not a Git repository (no .git).',
  ].filter(Boolean);
  return {
    project: publicProject(project),
    fileCount, totalLines,
    extensions: Object.entries(extCounts).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([ext, count]) => ({ ext, count })),
    topLevel, manifests, lockfiles,
    packageJson: pkg ? {
      name: pkg.name || null, version: pkg.version || null, description: pkg.description || null,
      scripts: pkg.scripts || {}, dependencies: deps, devDependencies: devDeps,
      engines: pkg.engines || null,
    } : null,
    frameworks: frameworkHints, entryPoints, testDirs, isGitRepo,
    summary: summaryLines.join('\n'),
  };
}

// Detected run commands from package.json scripts (exact command
// lines shown on the approval card; package manager from lockfile).
function detectedCommands(userId, projectId) {
  const project = getProject(userId, projectId);
  const pkg = readJsonFile(path.join(project.rootPath, 'package.json'));
  const pm = fs.existsSync(path.join(project.rootPath, 'pnpm-lock.yaml')) ? 'pnpm'
    : fs.existsSync(path.join(project.rootPath, 'yarn.lock')) ? 'yarn' : 'npm';
  const scripts = pkg?.scripts || {};
  const out = {};
  for (const kind of ['test', 'build', 'lint', 'typecheck', 'start', 'dev']) {
    if (scripts[kind]) {
      out[kind] = {
        command: kind === 'test' && pm === 'npm' ? 'npm test' : `${pm} run ${kind}`,
        script: scripts[kind],
      };
    }
  }
  return { project: publicProject(project), packageManager: pm, commands: out, hasPackageJson: Boolean(pkg) };
}

// --- Unified diff (LCS, bounded) --------------------------------------
function unifiedDiff(oldText, newText, relPath) {
  const a = String(oldText ?? '').split('\n');
  const b = String(newText ?? '').split('\n');
  // LCS table; bounded so a huge file cannot hang the backend.
  if (a.length * b.length > 4_000_000) {
    return `--- a/${relPath}\n+++ b/${relPath}\n(diff too large to render line-by-line: ${a.length} → ${b.length} lines; the full new content is bound to the approval by hash)`;
  }
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { ops.push({ t: ' ', text: a[i], a: i + 1, b: j + 1 }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: '-', text: a[i], a: i + 1 }); i++; }
    else { ops.push({ t: '+', text: b[j], b: j + 1 }); j++; }
  }
  while (i < a.length) { ops.push({ t: '-', text: a[i], a: i + 1 }); i++; }
  while (j < b.length) { ops.push({ t: '+', text: b[j], b: j + 1 }); j++; }
  const changed = ops.map((o, idx) => (o.t !== ' ' ? idx : -1)).filter((x) => x >= 0);
  if (!changed.length) return '';
  const CONTEXT = 3;
  const hunks = [];
  let start = Math.max(0, changed[0] - CONTEXT);
  let prev = changed[0];
  for (const idx of changed.slice(1)) {
    if (idx - prev > CONTEXT * 2 + 1) {
      hunks.push([start, Math.min(ops.length, prev + CONTEXT + 1)]);
      start = Math.max(0, idx - CONTEXT);
    }
    prev = idx;
  }
  hunks.push([start, Math.min(ops.length, prev + CONTEXT + 1)]);
  const lines = [`--- a/${relPath}`, `+++ b/${relPath}`];
  for (const [s, e] of hunks) {
    const slice = ops.slice(s, e);
    const aStart = slice.find((o) => o.a)?.a ?? 0;
    const bStart = slice.find((o) => o.b)?.b ?? 0;
    const aCount = slice.filter((o) => o.t !== '+').length;
    const bCount = slice.filter((o) => o.t !== '-').length;
    lines.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
    for (const o of slice) lines.push(`${o.t}${o.text}`);
  }
  return lines.join('\n');
}

// --- Suggested edits: preview (diff + bound token) → apply ------------
function previewEdit(userId, projectId, { path: relPath = '', newContent = '' } = {}) {
  const project = getProject(userId, projectId);
  const { abs, rel } = resolveInside(project, relPath, { mustExist: false });
  if (!rel) throw storeError('Give the file path inside the project (for example src/app.js).');
  assertNotSecret(rel);
  const content = typeof newContent === 'string' ? newContent : '';
  if (Buffer.byteLength(content, 'utf8') > MAX_EDIT_BYTES) {
    throw storeError(`The new content is larger than the ${MAX_EDIT_BYTES}-byte edit limit.`);
  }
  const exists = fs.existsSync(abs);
  if (exists && !fs.statSync(abs).isFile()) throw storeError(`"${rel}" is a folder, not a file.`);
  if (exists && fs.statSync(abs).size > MAX_EDIT_BYTES) {
    throw storeError(`"${rel}" is larger than the ${MAX_EDIT_BYTES}-byte edit limit. Edit it in your editor instead.`);
  }
  const oldContent = exists ? fs.readFileSync(abs, 'utf8') : '';
  if (exists && oldContent === content) {
    throw storeError('The new content is identical to the current file, so there is nothing to apply.');
  }
  const diff = unifiedDiff(oldContent, content, rel);
  const payload = {
    projectId: project.id, path: rel,
    newContentHash: sha256(content),
    baseHash: exists ? sha256(oldContent) : null,
    diffHash: sha256(diff),
  };
  const { approvalToken, expiresAt } = approvalGate.issue(userId, 'dev_apply_edit', payload);
  return {
    project: publicProject(project), path: rel, isNewFile: !exists,
    diff, ...payload, approvalToken, expiresAt,
    warning: exists
      ? 'Applying overwrites this file. A backup of the current version is kept in your account data folder, and the edit is recorded in the activity log.'
      : 'Applying creates this new file (parent folders are created if needed).',
  };
}

function applyEdit(userId, projectId, { path: relPath = '', newContent = '', approvalToken = '' } = {}) {
  const project = getProject(userId, projectId);
  const { abs, rel } = resolveInside(project, relPath, { mustExist: false });
  assertNotSecret(rel);
  const content = typeof newContent === 'string' ? newContent : '';
  const exists = fs.existsSync(abs);
  const oldContent = exists ? fs.readFileSync(abs, 'utf8') : '';
  const diff = unifiedDiff(oldContent, content, rel);
  const payload = {
    projectId: project.id, path: rel,
    newContentHash: sha256(content),
    baseHash: exists ? sha256(oldContent) : null,
    diffHash: sha256(diff),
  };
  // Bound single-use approval: exact project+path+content+base+diff.
  // Tampering with any of them (or the file changing since preview)
  // makes the hash differ and the token is refused.
  approvalGate.consume(userId, 'dev_apply_edit', payload, approvalToken);
  let backupPath = null;
  if (exists) {
    const backupDir = path.join(userDataDir(userId), 'dev-backups', project.id);
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = path.join(backupDir, `${stamp}-${rel.replace(/[\\/]/g, '__')}`);
    fs.writeFileSync(backupPath, oldContent, { encoding: 'utf8', mode: 0o600 });
  } else {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    // Re-check containment after creating parents (symlink race).
    resolveInside(project, rel, { mustExist: false });
  }
  const mode = exists ? fs.statSync(abs).mode : 0o644;
  const tmp = `${abs}.mypersonalai-tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode });
  fs.renameSync(tmp, abs);
  activity.record(userId, {
    action: exists ? 'dev_file_edited' : 'dev_file_created',
    details: `${exists ? 'Edited' : 'Created'} ${rel} in "${project.name}" (diff sha256 ${payload.diffHash.slice(0, 12)}…${backupPath ? ', backup kept' : ''})`,
    source: 'developer',
  });
  return {
    applied: true, project: publicProject(project), path: rel,
    isNewFile: !exists, backupPath, diffHash: payload.diffHash,
    newContentHash: payload.newContentHash,
  };
}

module.exports = {
  listProjects, getProject, resolveProject, addProject, removeProject, publicProject,
  resolveInside, isSecretPath, redactSecrets, sha256,
  fileTree, readProjectFile, searchCode, analyseProject, detectedCommands,
  unifiedDiff, previewEdit, applyEdit, languageFor,
  MAX_READ_BYTES, MAX_EDIT_BYTES,
};
