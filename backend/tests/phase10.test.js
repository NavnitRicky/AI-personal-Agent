// Phase 10 (Production Readiness) regression guards.
//
// These are repository-hygiene invariants that are cheap to check
// and expensive to rediscover by hand:
//   1. Every env var the backend/desktop code reads is documented
//      in backend/.env.example (a new var without documentation is
//      a setup trap on the user's Mac).
//   2. No key-shaped secret strings in frontend/desktop source
//      (the frontend bundle is public to anyone with the app).
//   3. The Electron shell keeps its lockdown (context isolation,
//      no node integration, sandbox, navigation/window guards).
//   4. .gitignore keeps secrets and personal data out of git.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function walk(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, exts));
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

test('phase10: every process.env var read in backend/desktop is in .env.example', () => {
  const example = fs.readFileSync(path.join(ROOT, 'backend', '.env.example'), 'utf8');
  const files = [
    ...walk(path.join(ROOT, 'backend', 'src'), ['.js']),
    path.join(ROOT, 'desktop', 'main.js'),
  ];
  const vars = new Set();
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/process\.env\.([A-Z_][A-Z0-9_]*)/g)) vars.add(m[1]);
  }
  assert.ok(vars.size >= 40, `expected many env vars, found ${vars.size}`);
  const undocumented = [...vars].filter((v) => !new RegExp(`(^|\\n)#?\\s*${v}=`).test(example) && !example.includes(v));
  assert.deepEqual(undocumented, [], `undocumented env vars: ${undocumented.join(', ')}`);
});

test('phase10: no key-shaped secrets in frontend or desktop source', () => {
  const files = [
    ...walk(path.join(ROOT, 'frontend', 'src'), ['.js', '.jsx']),
    path.join(ROOT, 'desktop', 'main.js'),
    path.join(ROOT, 'desktop', 'preload.js'),
  ];
  const patterns = [/gsk_[A-Za-z0-9]{10,}/, /sk-[A-Za-z0-9]{20,}/, /AIza[A-Za-z0-9_-]{20,}/, /eyJ[A-Za-z0-9_-]{30,}/];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const re of patterns) {
      assert.ok(!re.test(src), `${path.relative(ROOT, file)} contains a key-shaped string (${re})`);
    }
  }
});

test('phase10: electron shell stays locked down', () => {
  const main = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /will-navigate/);
});

test('phase10: .gitignore excludes env files and backend data', () => {
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  for (const entry of ['.env', 'backend/data/', 'node_modules/', 'dist/']) {
    assert.ok(ignore.includes(entry), `.gitignore is missing ${entry}`);
  }
});
