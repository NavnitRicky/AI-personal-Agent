// Developer Assistant command execution + Git (Phase 6).
//
// Command policy (docs/developer-assistant.md):
// - Commands only ever run inside a registered project root, with a
//   scrubbed environment (allowlist only — no API keys/tokens from
//   the backend process), no TTY/interactive input, a timeout, and
//   capped output. Exit code / timeout / truncation are reported
//   honestly.
// - Allowlist class (npm/pnpm/yarn test|build|lint|..., node --test,
//   git status|diff|log|branch read forms): parsed to argv and run
//   WITHOUT a shell. Still approval-gated with the exact command.
// - Arbitrary commands: run via the shell only after explicit
//   approval of the exact full command text.
// - Destructive patterns (rm -rf <path>, git reset --hard,
//   git clean -fd, DROP TABLE, chmod -R, kill -9, ...) require the
//   approval to carry an explicit destructive acknowledgement and
//   are shown with a clear warning.
// - Refused outright (no approval can run them): sudo/su, force
//   push, mkfs/format/dd to a device, shutdown/reboot, fork bombs,
//   pipe-to-shell (curl|sh), rm -rf of /, ~, home, .., * or the
//   project root itself, reading secret files (.env, .ssh, ...),
//   and dumping the environment (env/printenv).
// - Git writes (add/commit/branch-create/push) are approval-gated
//   with exact files/message/remote/branch. Force push is refused
//   outright — there is no flag to enable it.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { storeError } = require('./localStore');
const approvalGate = require('./approvalGate');
const activity = require('./activityLog');
const devProjects = require('./devProjects');

const DEFAULT_TIMEOUT_MS = 120000;
const MAX_TIMEOUT_MS = 300000;
const MAX_OUTPUT_BYTES = 200 * 1024;

function scrubbedEnv() {
  const env = {};
  for (const key of ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SHELL', 'TMPDIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.TERM = 'dumb';
  env.CI = 'true';
  env.GIT_TERMINAL_PROMPT = '0';
  env.NO_COLOR = '1';
  env.FORCE_COLOR = '0';
  return env;
}

// Tokenise a command line respecting single/double quotes. Returns
// null when shell metacharacters are present (then it is not an
// allowlist-class command).
function tokenize(command) {
  if (/[|;&<>`$\n\r]/.test(command) || command.includes('$(') || command.includes('&&') || command.includes('||')) return null;
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(command)) !== null) tokens.push(m[1] ?? m[2] ?? m[3]);
  return tokens;
}

const ALLOWLIST = [
  /^(npm|pnpm|yarn)\s+(test|run\s+(test|build|lint|typecheck|check|start|dev)|--version|-v)$/,
  /^node\s+(--test(\s+[\w./*-]+)*|--version|-v)$/,
  /^git\s+(status|diff|log|branch|show|remote)(\s+.*)?$/,
  /^(ls|pwd|whoami|node\s+-e\s+.*)$/,
];

const REFUSED = [
  { re: /(^|\s)(sudo|su|doas)(\s|$)/, reason: 'privilege escalation (sudo/su) is refused outright' },
  { re: /git\s+push\b[^|;&]*(\s--force\b|\s-f\b|--force-with-lease)/, reason: 'force push is refused outright — it can overwrite shared history' },
  { re: /\b(mkfs|fdisk|parted)\b/, reason: 'disk formatting/partitioning is refused outright' },
  { re: /\bdd\b[^|;&]*\bof=\/dev\//, reason: 'writing raw to a device (dd of=/dev/...) is refused outright' },
  { re: /\b(shutdown|reboot|halt|poweroff)\b/, reason: 'shutting down or rebooting the machine is refused outright' },
  { re: /:\(\)\s*\{/, reason: 'fork bombs are refused outright' },
  { re: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/, reason: 'pipe-to-shell (curl | sh) is refused outright — download, inspect, then run a file you have read' },
  { re: /(^|\s)(env|printenv|export\s+-p)(\s|$)/, reason: 'dumping the environment is refused (it could expose secrets)' },
  { re: /(?<![\w.])\.env(\.[\w-]+)?(?=[\s\"';|&]|$)|\.ssh\/|\.aws\/|\bid_rsa\b|\bid_ed25519\b|\.pem\b|\.key\b|\bcredentials\b/, reason: 'commands referencing secret/credential files are refused outright' },
  { re: /\brm\s+(-[a-z]*r[a-z]*f?|-[a-z]*f[a-z]*r)\s+(\/|~|\$HOME|\.\.|\*|\.)(\s|$|\/)/, reason: 'recursive delete of /, ~, home, .., * or the project root is refused outright' },
  { re: />\s*\/dev\/(sd|nvme|disk)/, reason: 'writing to a raw disk device is refused outright' },
];

const DESTRUCTIVE = [
  { re: /\brm\s+-[a-z]*r/, label: 'recursive delete (rm -r) — files are removed permanently, no trash' },
  { re: /\brm\s+-[a-z]*f/, label: 'forced delete (rm -f)' },
  { re: /git\s+reset\s+--hard/, label: 'git reset --hard — uncommitted changes are discarded' },
  { re: /git\s+clean\s+-[a-z]*f/, label: 'git clean -f — untracked files are deleted' },
  { re: /git\s+checkout\s+--\s/, label: 'git checkout -- — local changes to those files are discarded' },
  { re: /git\s+branch\s+-D/, label: 'git branch -D — force-deletes a branch' },
  { re: /\b(drop\s+(table|database|schema)|truncate\s+table|delete\s+from)\b/i, label: 'destructive database statement' },
  { re: /\bchmod\s+-R\b/, label: 'recursive permission change (chmod -R)' },
  { re: /\bchown\s+-R\b/, label: 'recursive ownership change (chown -R)' },
  { re: /\bkill\s+-9\b/, label: 'force kill (kill -9)' },
  { re: /\btruncate\b/, label: 'truncate — file contents are destroyed' },
  { re: /\b(npm|pnpm|yarn)\s+(install|add|remove|uninstall|update)\b/, label: 'dependency change — installs/removes packages and rewrites lockfiles' },
  { re: /\bgit\s+(push|commit|merge|rebase|pull)\b/, label: 'git history/remote change' },
  { re: /(^|[;&|]\s*)cd\s+(\.\.|\/|~)/, label: 'leaves the registered project folder (cd .. / absolute cd)' },
];

// Classify a command: { class: 'allowlist'|'arbitrary'|'destructive'|'refused',
// argv (allowlist only), warnings[], refusal }
function classifyCommand(command) {
  const text = String(command || '').trim();
  if (!text) return { class: 'refused', refusal: 'The command is empty.', warnings: [] };
  if (text.length > 2000) return { class: 'refused', refusal: 'The command is too long (max 2000 characters).', warnings: [] };
  for (const { re, reason } of REFUSED) {
    if (re.test(text)) return { class: 'refused', refusal: `Refused: ${reason}. This class of command cannot be approved.`, warnings: [] };
  }
  const warnings = DESTRUCTIVE.filter(({ re }) => re.test(text)).map(({ label }) => label);
  const tokens = tokenize(text);
  const isAllowlist = tokens && ALLOWLIST.some((re) => re.test(text)) && !warnings.length;
  if (warnings.length) return { class: 'destructive', argv: null, warnings };
  if (isAllowlist) return { class: 'allowlist', argv: tokens, warnings: [] };
  return { class: 'arbitrary', argv: null, warnings: [] };
}

// Low-level runner: argv (no shell) or shell string. Timeout kills
// the whole process group. Output capped per stream.
function runProcess({ argv = null, shellCommand = null, cwd, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const timeout = Math.min(Math.max(parseInt(timeoutMs, 10) || DEFAULT_TIMEOUT_MS, 100), MAX_TIMEOUT_MS);
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      child = shellCommand
        ? spawn('/bin/sh', ['-c', shellCommand], { cwd, env: scrubbedEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn(argv[0], argv.slice(1), { cwd, env: scrubbedEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ exitCode: null, signal: null, stdout: '', stderr: err.message, timedOut: false, truncated: false, durationMs: 0, spawnError: err.message });
      return;
    }
    // Collect chunks (never concat per chunk — that is O(n^2) and
    // a chatty command would burn CPU); cap by total bytes.
    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    const collect = (chunks, total, chunk) => {
      if (total >= MAX_OUTPUT_BYTES) { truncated = true; return total; }
      if (total + chunk.length > MAX_OUTPUT_BYTES) {
        chunks.push(chunk.subarray(0, MAX_OUTPUT_BYTES - total));
        truncated = true;
        return MAX_OUTPUT_BYTES;
      }
      chunks.push(chunk);
      return total + chunk.length;
    };
    child.stdout.on('data', (c) => { outBytes = collect(outChunks, outBytes, c); });
    child.stderr.on('data', (c) => { errBytes = collect(errChunks, errBytes, c); });
    const stdoutText = () => Buffer.concat(outChunks).toString('utf8');
    const stderrText = () => Buffer.concat(errChunks).toString('utf8');
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 2000).unref();
    }, timeout);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: null, signal: null, timedOut, truncated,
        stdout: stdoutText(), stderr: stderrText() || err.message,
        durationMs: Date.now() - started, spawnError: err.message,
      });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        exitCode: code, signal, timedOut, truncated,
        stdout: devProjects.redactSecrets(stdoutText()),
        stderr: devProjects.redactSecrets(stderrText()),
        durationMs: Date.now() - started, spawnError: null,
      });
    });
  });
}

// Parse real pass/fail counts from test output (node:test, jest,
// vitest, mocha-ish). Returns null when nothing recognisable — the
// exit code is then the honest signal, counts are never invented.
function parseTestCounts(output) {
  const text = String(output || '');
  let m = text.match(/ℹ tests (\d+)[\s\S]*?ℹ pass (\d+)[\s\S]*?ℹ fail (\d+)/);
  if (m) return { total: +m[1], passed: +m[2], failed: +m[3], framework: 'node:test' };
  m = text.match(/# tests (\d+)[\s\S]*?# pass (\d+)[\s\S]*?# fail (\d+)/);
  if (m) return { total: +m[1], passed: +m[2], failed: +m[3], framework: 'node:test (TAP)' };
  m = text.match(/Tests:\s+(?:(\d+) failed,\s*)?(?:(\d+) passed,\s*)?(\d+) total/);
  if (m) return { total: +m[3], passed: +(m[2] || 0), failed: +(m[1] || 0), framework: 'jest' };
  m = text.match(/Test Files\s+.*?(\d+) passed/);
  const testsLine = text.match(/Tests\s+(?:(\d+) failed\s*\|\s*)?(\d+) passed(?:\s*\((\d+)\))?/);
  if (testsLine) return { total: +(testsLine[3] || (+testsLine[2] + +(testsLine[1] || 0))), passed: +testsLine[2], failed: +(testsLine[1] || 0), framework: 'vitest' };
  m = text.match(/(\d+) passing/);
  if (m) {
    const failing = text.match(/(\d+) failing/);
    return { total: +m[1] + (failing ? +failing[1] : 0), passed: +m[1], failed: failing ? +failing[1] : 0, framework: 'mocha' };
  }
  return null;
}

function previewCommand(userId, projectId, { command = '', timeoutMs } = {}) {
  const project = devProjects.getProject(userId, projectId);
  const text = String(command || '').trim();
  const classification = classifyCommand(text);
  if (classification.class === 'refused') throw storeError(classification.refusal, 403);
  const timeout = Math.min(Math.max(parseInt(timeoutMs, 10) || DEFAULT_TIMEOUT_MS, 100), MAX_TIMEOUT_MS);
  const payload = { projectId: project.id, command: text, class: classification.class, timeoutMs: timeout };
  const { approvalToken, expiresAt } = approvalGate.issue(userId, 'dev_run_command', payload);
  return {
    project: devProjects.publicProject(project), command: text,
    class: classification.class, warnings: classification.warnings,
    destructive: classification.class === 'destructive',
    timeoutMs: timeout, approvalToken, expiresAt,
    note: classification.class === 'allowlist'
      ? 'Allowlist-class command: runs without a shell inside the project folder, environment scrubbed of secrets.'
      : classification.class === 'destructive'
        ? 'DESTRUCTIVE command: review the warning. Approving requires explicitly acknowledging the destructive warning; the exact command text is bound to the approval.'
        : 'Arbitrary command: runs in a shell inside the project folder only after you approve this exact text. Environment is scrubbed of secrets; no interactive input.',
  };
}

async function runApprovedCommand(userId, projectId, { command = '', timeoutMs, approvalToken = '', acknowledgedDestructive = false } = {}) {
  const project = devProjects.getProject(userId, projectId);
  const text = String(command || '').trim();
  const classification = classifyCommand(text);
  if (classification.class === 'refused') throw storeError(classification.refusal, 403);
  const timeout = Math.min(Math.max(parseInt(timeoutMs, 10) || DEFAULT_TIMEOUT_MS, 100), MAX_TIMEOUT_MS);
  const payload = { projectId: project.id, command: text, class: classification.class, timeoutMs: timeout };
  if (classification.class === 'destructive' && acknowledgedDestructive !== true) {
    throw storeError('This is a destructive command. Preview it, read the warning, and explicitly acknowledge it before approving — nothing was run.', 403);
  }
  approvalGate.consume(userId, 'dev_run_command', payload, approvalToken);
  const result = classification.class === 'allowlist'
    ? await runProcess({ argv: classification.argv, cwd: project.rootPath, timeoutMs: timeout })
    : await runProcess({ shellCommand: text, cwd: project.rootPath, timeoutMs: timeout });
  const counts = parseTestCounts(`${result.stdout}\n${result.stderr}`);
  activity.record(userId, {
    action: 'dev_command_run',
    status: result.exitCode === 0 && !result.timedOut ? 'success' : 'failed',
    details: `Ran "${text.slice(0, 200)}" in "${project.name}" — exit ${result.timedOut ? 'timeout' : result.exitCode}${counts ? `, tests ${counts.passed}/${counts.total} passed` : ''}`,
    source: 'developer',
  });
  return {
    project: devProjects.publicProject(project), command: text,
    class: classification.class, warnings: classification.warnings,
    ...result, testCounts: counts,
    success: result.exitCode === 0 && !result.timedOut,
  };
}

// --- Git ---------------------------------------------------------------
async function runGit(project, args, { timeoutMs = 60000 } = {}) {
  const result = await runProcess({ argv: ['git', '-C', project.rootPath, ...args], cwd: project.rootPath, timeoutMs });
  return result;
}
function assertGitRepo(project) {
  if (!fs.existsSync(path.join(project.rootPath, '.git'))) {
    throw storeError(`"${project.name}" is not a Git repository (no .git folder), so Git actions are unavailable there. Nothing was changed.`, 400);
  }
}
// Plain-language explanation of real git stderr (deterministic).
function explainGitError(stderr) {
  const text = String(stderr || '');
  const rules = [
    [/not a git repository/i, 'This folder is not a Git repository. Run git init there yourself, or register the repository root folder.'],
    [/nothing to commit/i, 'There is nothing to commit — the working tree matches the last commit. Edit a file first, or check git status.'],
    [/Please tell me who you are|unable to auto-detect email/i, 'Git does not know your name/email yet. Set them once: git config --global user.name "Your Name" and git config --global user.email "you@example.com".'],
    [/failed to push some refs|non-fast-forward|fetch first/i, 'The remote has commits you do not have locally, so the push was rejected to protect them. Pull (and resolve any conflicts) first, then push again. Force push is refused here by design.'],
    [/Authentication failed|Permission denied \(publickey\)|could not read Username/i, 'Git could not authenticate to the remote. Check your SSH key / credential helper on this machine; this app never asks for or stores git credentials.'],
    [/Could not resolve host|unable to access|Connection timed out/i, 'The remote could not be reached (network/DNS). Check your connection and the remote URL.'],
    [/pathspec .* did not match/i, 'One of the named files/branches does not exist. Check the spelling and git status.'],
    [/CONFLICT|Automatic merge failed/i, 'A merge conflict needs manual resolution in your editor, then git add the resolved files and commit.'],
    [/already exists/i, 'That branch/file already exists. Pick a different name or check git branch.'],
    [/detached HEAD/i, 'You are in detached HEAD state (not on a branch). Create/switch to a branch before committing so work is not lost.'],
    [/index\.lock|Unable to create .*\.lock/i, 'Another git process is running (or crashed) and left a lock. Wait for it to finish; only remove .git/index.lock yourself if you are sure nothing is running.'],
  ];
  for (const [re, explanation] of rules) if (re.test(text)) return explanation;
  return 'Git reported an error (shown verbatim above). The usual causes are authentication, a diverged remote, or a missing file/branch — git status and git remote -v narrow it down.';
}

async function gitStatus(userId, projectId) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const [status, branch, remotes] = await Promise.all([
    runGit(project, ['status', '--porcelain=v1', '-b']),
    runGit(project, ['branch', '--show-current']),
    runGit(project, ['remote', '-v']),
  ]);
  if (status.exitCode !== 0) throw storeError(`git status failed: ${status.stderr.trim()}\n${explainGitError(status.stderr)}`, 400);
  const lines = status.stdout.split('\n').filter(Boolean);
  const header = lines.find((l) => l.startsWith('##')) || '';
  const files = lines.filter((l) => !l.startsWith('##')).map((l) => ({
    status: l.slice(0, 2),
    // Renames report "old -> new"; the committable path is the new one.
    path: l.slice(3).includes(' -> ') ? l.slice(3).split(' -> ')[1] : l.slice(3),
    staged: l[0] !== ' ' && l[0] !== '?', untracked: l.startsWith('??'),
  }));
  const remoteList = [...new Map(remotes.stdout.split('\n').filter(Boolean).map((l) => {
    const [name, url] = l.split(/\s+/);
    return [name, { name, url }];
  })).values()];
  return {
    project: devProjects.publicProject(project),
    branch: branch.stdout.trim() || null,
    tracking: header.replace(/^##\s*/, ''),
    clean: files.length === 0, files, remotes: remoteList,
  };
}

async function gitDiff(userId, projectId, { staged = false, path: relPath = '' } = {}) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const args = ['diff'];
  if (staged) args.push('--cached');
  if (relPath) {
    const { rel } = devProjects.resolveInside(project, relPath);
    if (devProjects.isSecretPath(rel)) throw storeError('Diffs of secret files are never shown.', 403);
    args.push('--', rel);
  }
  const result = await runGit(project, args);
  if (result.exitCode !== 0) throw storeError(`git diff failed: ${result.stderr.trim()}\n${explainGitError(result.stderr)}`, 400);
  // Strip any secret-file hunks git might include in a full diff.
  const diff = result.stdout.replace(/^diff --git a\/(\S+) b\/\S+\n(?:[^\n]*\n)*?(?=^diff --git |\s*$)/gm,
    (hunk, file) => (devProjects.isSecretPath(file) ? `diff --git a/${file} b/${file}\n(secret file — diff hidden)\n` : hunk));
  return { project: devProjects.publicProject(project), staged: Boolean(staged), diff, truncated: result.truncated };
}

async function gitLog(userId, projectId, { limit = 20 } = {}) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const n = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const result = await runGit(project, ['log', `-${n}`, '--pretty=format:%H%x1f%h%x1f%an%x1f%ad%x1f%s', '--date=iso']);
  if (result.exitCode !== 0) {
    if (/does not have any commits|unknown revision/i.test(result.stderr)) {
      return { project: devProjects.publicProject(project), commits: [], note: 'This repository has no commits yet.' };
    }
    throw storeError(`git log failed: ${result.stderr.trim()}\n${explainGitError(result.stderr)}`, 400);
  }
  const commits = result.stdout.split('\n').filter(Boolean).map((l) => {
    const [hash, shortHash, author, date, subject] = l.split('\x1f');
    return { hash, shortHash, author, date, subject };
  });
  return { project: devProjects.publicProject(project), commits };
}

async function gitBranches(userId, projectId) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const result = await runGit(project, ['branch', '--list', '--format=%(refname:short)\x1f%(HEAD)']);
  if (result.exitCode !== 0) throw storeError(`git branch failed: ${result.stderr.trim()}\n${explainGitError(result.stderr)}`, 400);
  const branches = result.stdout.split('\n').filter(Boolean).map((l) => {
    const [name, head] = l.split('\x1f');
    return { name, current: head === '*' };
  });
  return { project: devProjects.publicProject(project), branches };
}

const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
function validateFiles(project, files) {
  const list = Array.isArray(files) ? files.map((f) => String(f).trim()).filter(Boolean) : [];
  if (!list.length) throw storeError('Name at least one file to include (exact paths from git status).');
  if (list.length > 200) throw storeError('Too many files (max 200 per commit).');
  return list.map((f) => {
    const { rel } = devProjects.resolveInside(project, f, { mustExist: false });
    if (devProjects.isSecretPath(rel)) throw storeError(`"${rel}" is a secret/credential file and will never be staged or committed by this app.`, 403);
    return rel;
  });
}

async function previewGitCommit(userId, projectId, { message = '', files = [] } = {}) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const msg = String(message || '').trim();
  if (!msg) throw storeError('Give the exact commit message.');
  if (msg.length > 500) throw storeError('Commit message is too long (max 500 characters).');
  const cleanFiles = validateFiles(project, files);
  const status = await gitStatus(userId, projectId);
  const payload = { projectId: project.id, message: msg, files: cleanFiles, branch: status.branch };
  const { approvalToken, expiresAt } = approvalGate.issue(userId, 'dev_git_commit', payload);
  return {
    project: devProjects.publicProject(project), ...payload,
    approvalToken, expiresAt,
    warning: `This stages exactly these ${cleanFiles.length} file(s) and commits them on branch "${status.branch || '(detached HEAD)'}" with the message shown. Nothing is pushed.`,
  };
}
async function gitCommit(userId, projectId, { message = '', files = [], approvalToken = '' } = {}) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const msg = String(message || '').trim();
  const cleanFiles = validateFiles(project, files);
  const status = await gitStatus(userId, projectId);
  const payload = { projectId: project.id, message: msg, files: cleanFiles, branch: status.branch };
  approvalGate.consume(userId, 'dev_git_commit', payload, approvalToken);
  const add = await runGit(project, ['add', '--', ...cleanFiles]);
  if (add.exitCode !== 0) throw storeError(`git add failed: ${add.stderr.trim()}\n${explainGitError(add.stderr)} Nothing was committed.`, 400);
  const commit = await runGit(project, ['commit', '-m', msg, '--', ...cleanFiles]);
  if (commit.exitCode !== 0) {
    throw storeError(`git commit failed: ${(commit.stderr || commit.stdout).trim()}\n${explainGitError(commit.stderr || commit.stdout)}`, 400);
  }
  const head = await runGit(project, ['rev-parse', '--short', 'HEAD']);
  activity.record(userId, { action: 'dev_git_commit', details: `Committed ${cleanFiles.length} file(s) in "${project.name}" (${head.stdout.trim()}): ${msg.slice(0, 160)}`, source: 'developer' });
  return { committed: true, project: devProjects.publicProject(project), branch: status.branch, commit: head.stdout.trim(), message: msg, files: cleanFiles, output: commit.stdout.trim() };
}

async function previewGitBranch(userId, projectId, { name = '' } = {}) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const branch = String(name || '').trim();
  if (!SAFE_REF.test(branch) || branch.includes('..')) throw storeError('Give a valid branch name (letters, numbers, dots, dashes, underscores, slashes).');
  const payload = { projectId: project.id, name: branch };
  const { approvalToken, expiresAt } = approvalGate.issue(userId, 'dev_git_branch', payload);
  return { project: devProjects.publicProject(project), name: branch, approvalToken, expiresAt, warning: `Creates branch "${branch}" at the current commit. It does not switch branches.` };
}
async function gitCreateBranch(userId, projectId, { name = '', approvalToken = '' } = {}) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const branch = String(name || '').trim();
  if (!SAFE_REF.test(branch) || branch.includes('..')) throw storeError('Give a valid branch name.');
  approvalGate.consume(userId, 'dev_git_branch', { projectId: project.id, name: branch }, approvalToken);
  const result = await runGit(project, ['branch', branch]);
  if (result.exitCode !== 0) throw storeError(`git branch failed: ${result.stderr.trim()}\n${explainGitError(result.stderr)}`, 400);
  activity.record(userId, { action: 'dev_git_branch', details: `Created branch "${branch}" in "${project.name}"`, source: 'developer' });
  return { created: true, project: devProjects.publicProject(project), name: branch };
}

async function previewGitPush(userId, projectId, { remote = 'origin', branch = '' } = {}) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const status = await gitStatus(userId, projectId);
  const targetBranch = String(branch || status.branch || '').trim();
  const targetRemote = String(remote || 'origin').trim();
  if (!SAFE_REF.test(targetRemote) || !SAFE_REF.test(targetBranch)) throw storeError('Give a valid remote and branch name.');
  const remoteInfo = status.remotes.find((r) => r.name === targetRemote);
  if (!remoteInfo) throw storeError(`No git remote named "${targetRemote}" in this project. Remotes: ${status.remotes.map((r) => r.name).join(', ') || '(none)'}. Nothing was pushed.`, 404);
  const payload = { projectId: project.id, remote: targetRemote, branch: targetBranch, remoteUrl: remoteInfo.url };
  const { approvalToken, expiresAt } = approvalGate.issue(userId, 'dev_git_push', payload);
  return {
    project: devProjects.publicProject(project), ...payload, approvalToken, expiresAt,
    warning: `Pushes branch "${targetBranch}" to ${targetRemote} (${remoteInfo.url}). This publishes your commits to that remote. Force push is never used.`,
  };
}
async function gitPush(userId, projectId, { remote = 'origin', branch = '', approvalToken = '' } = {}) {
  const project = devProjects.getProject(userId, projectId);
  assertGitRepo(project);
  const status = await gitStatus(userId, projectId);
  const targetBranch = String(branch || status.branch || '').trim();
  const targetRemote = String(remote || 'origin').trim();
  const remoteInfo = status.remotes.find((r) => r.name === targetRemote);
  if (!remoteInfo) throw storeError(`No git remote named "${targetRemote}". Nothing was pushed.`, 404);
  const payload = { projectId: project.id, remote: targetRemote, branch: targetBranch, remoteUrl: remoteInfo.url };
  approvalGate.consume(userId, 'dev_git_push', payload, approvalToken);
  const result = await runGit(project, ['push', targetRemote, targetBranch], { timeoutMs: 180000 });
  if (result.exitCode !== 0) {
    activity.record(userId, { action: 'dev_git_push', status: 'failed', details: `Push ${targetBranch} → ${targetRemote} in "${project.name}" failed`, error: result.stderr.slice(0, 500), source: 'developer' });
    throw storeError(`git push failed: ${result.stderr.trim()}\n${explainGitError(result.stderr)}`, 400);
  }
  activity.record(userId, { action: 'dev_git_push', details: `Pushed "${targetBranch}" to ${targetRemote} (${remoteInfo.url}) in "${project.name}"`, source: 'developer' });
  return { pushed: true, project: devProjects.publicProject(project), remote: targetRemote, branch: targetBranch, remoteUrl: remoteInfo.url, output: (result.stderr || result.stdout).trim() };
}

module.exports = {
  classifyCommand, tokenize, scrubbedEnv, runProcess, parseTestCounts,
  previewCommand, runApprovedCommand,
  gitStatus, gitDiff, gitLog, gitBranches, explainGitError,
  previewGitCommit, gitCommit, previewGitBranch, gitCreateBranch,
  previewGitPush, gitPush,
  DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, MAX_OUTPUT_BYTES,
};
