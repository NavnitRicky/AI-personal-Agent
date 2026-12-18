// Phase 3 tests — authentication, account isolation, security
// hardening. Integration tests run the real Express app on an
// ephemeral port against a temp APP_DATA_DIR seeded with pre-auth
// legacy data (history + send journal), with Supabase stubbed by an
// in-memory fake (no network, no real account). Unit tests cover
// the secret store, permission registry, rate limiter and error
// sanitisation directly.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

// --- Temp data dir + legacy seed, BEFORE requiring the app ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mpa-auth-'));
process.env.APP_DATA_DIR = tmp;
delete process.env.HISTORY_FILE;
delete process.env.SEND_JOURNAL_FILE;
delete process.env.APP_SECRET;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.GROQ_API_KEY;
process.env.AUTH_RATE_LIMIT_MAX = '500'; // the ordered flow makes many auth calls; limiter itself is tested separately
process.env.EMAIL_TRANSPORT = 'stream'; // email "configured", never delivers
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;

fs.writeFileSync(path.join(tmp, 'history.json'), JSON.stringify({
  conversations: [{
    id: 'legacy-conv-1', title: 'Legacy chat',
    messages: [{ role: 'user', content: 'hello from before accounts' }],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  }],
}));
fs.writeFileSync(path.join(tmp, 'send-journal.json'), JSON.stringify({
  entries: [{ taskId: 'legacy-task', channel: 'whatsapp', recipient: 'Nav', status: 'sent', at: '2026-12-01T00:00:00.000Z' }],
}));

// --- In-memory fake Supabase (memories + agent_tasks) ---
const tables = { memories: [], agent_tasks: [] };
let seq = 0;
function makeQuery(table) {
  const filters = [];
  let op = 'select';
  let patch = null;
  const apply = () => tables[table].filter((r) => filters.every(([c, v]) => r[c] === v));
  const query = {
    select: () => query,
    eq: (c, v) => { filters.push([c, v]); return query; },
    or: () => query,
    order: () => query,
    limit: (n) => Promise.resolve({ data: apply().slice(0, n), error: null }),
    insert: (row) => {
      const saved = { id: `row-${++seq}`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...row };
      tables[table].push(saved);
      return { select: () => ({ single: () => Promise.resolve({ data: saved, error: null }) }) };
    },
    update: (p) => { op = 'update'; patch = p; return query; },
    delete: () => { op = 'delete'; return query; },
    upsert: (row) => {
      const i = tables[table].findIndex((r) => r.id === row.id);
      if (i >= 0) tables[table][i] = { ...tables[table][i], ...row };
      else tables[table].push({ ...row });
      return Promise.resolve({ error: null });
    },
    single: () => {
      if (op === 'update') {
        const row = apply()[0];
        if (!row) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'No rows' } });
        Object.assign(row, patch);
        return Promise.resolve({ data: row, error: null });
      }
      const row = apply()[0];
      if (!row) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'No rows' } });
      return Promise.resolve({ data: row, error: null });
    },
    then: (resolve) => {
      if (op === 'delete') {
        const before = tables[table].length;
        tables[table] = tables[table].filter((r) => !filters.every(([c, v]) => r[c] === v));
        return resolve({ error: null, count: before - tables[table].length });
      }
      return resolve({ data: apply(), error: null });
    },
  };
  return query;
}
const supabasePath = require.resolve('../src/config/supabase');
require.cache[supabasePath] = {
  id: supabasePath, filename: supabasePath, loaded: true,
  exports: {
    getSupabase: () => ({ from: (t) => makeQuery(t) }),
    isSupabaseConfigured: () => true,
    OWNER_ID: '00000000-0000-0000-0000-000000000001',
  },
};

const { createApp } = require('../src/app');
const authStore = require('../src/services/authStore');
const secretStore = require('../src/services/secretStore');
const permissions = require('../src/services/permissions');
const journal = require('../src/services/sendJournal');
const agentTasks = require('../src/services/agentTasks');

let server;
let base;
const state = {}; // tokens/users shared across the ordered flow

function req(method, urlPath, { body, token, cookie, headers = {}, rawBody } = {}) {
  return new Promise((resolve, reject) => {
    const data = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : null;
    const r = http.request(`${base}${urlPath}`, {
      method,
      headers: {
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* plain text */ }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const clientHeader = { 'X-MyPersonalAI-Client': 'web' };

test.before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('health + auth status are public; everything else is 401 unauthenticated', async () => {
  const health = await req('GET', '/api/health');
  assert.equal(health.status, 200);
  const status = await req('GET', '/api/auth/status');
  assert.equal(status.status, 200);
  assert.equal(status.json.firstRun, true);
  assert.equal(status.json.authenticated, false);
  for (const [method, p] of [
    ['GET', '/api/history'], ['GET', '/api/memory'], ['GET', '/api/agent/tasks'],
    ['GET', '/api/whatsapp/status'], ['GET', '/api/email/status'],
    ['GET', '/api/providers/status'], ['POST', '/api/voice/chat'],
    ['GET', '/api/auth/me'], ['GET', '/api/auth/sessions'],
  ]) {
    const r = await req(method, p, { body: method === 'POST' ? { message: 'hi' } : undefined });
    assert.equal(r.status, 401, `${method} ${p}`);
  }
});

test('security headers are set and x-powered-by is gone', async () => {
  const r = await req('GET', '/api/health');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
  assert.match(r.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(r.headers['x-powered-by'], undefined);
});

test('register validation: bad email and short password are 400s', async () => {
  assert.equal((await req('POST', '/api/auth/register', { body: { email: 'nope', password: 'longenough1' } })).status, 400);
  assert.equal((await req('POST', '/api/auth/register', { body: { email: 'a@example.com', password: 'short' } })).status, 400);
});

test('first registration claims legacy history + journal, sets httpOnly cookie, returns recovery code once', async () => {
  const r = await req('POST', '/api/auth/register', {
    body: { email: 'First@Example.com', password: 'first-password-1', name: 'First User' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.firstRun, true);
  assert.equal(r.json.claimed.history, true);
  assert.match(r.json.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  const cookie = (r.headers['set-cookie'] || []).join(';');
  assert.match(cookie, /mpa_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  state.userA = r.json.user;
  state.tokenA = r.json.token;
  state.recoveryA = r.json.recoveryCode;
  state.cookieA = cookie.split(';')[0];

  // Legacy file renamed to a backup (never deleted), copy namespaced.
  const files = fs.readdirSync(tmp);
  assert.ok(files.some((f) => f.startsWith('history.json.claimed-') && f.endsWith('.bak')), files.join(','));
  assert.ok(!files.includes('history.json'));
  const claimed = JSON.parse(fs.readFileSync(path.join(tmp, 'users', state.userA.id, 'history.json'), 'utf8'));
  assert.equal(claimed.conversations[0].id, 'legacy-conv-1');
  // Journal entries stamped + backup kept.
  assert.ok(files.includes('send-journal.json.pre-auth-backup'));
  assert.equal(journal.lookup('legacy-task', 'whatsapp', state.userA.id).status, 'sent');
  // No plaintext password anywhere in the auth store; scrypt hash; 0600.
  const raw = fs.readFileSync(path.join(tmp, 'auth.json'), 'utf8');
  assert.ok(!raw.includes('first-password-1'));
  assert.ok(!raw.includes(state.recoveryA));
  assert.match(raw, /scrypt\$16384\$8\$1\$/);
  assert.equal(fs.statSync(path.join(tmp, 'auth.json')).mode & 0o777, 0o600);
});

test('duplicate email is rejected (case-insensitive)', async () => {
  const r = await req('POST', '/api/auth/register', { body: { email: 'first@example.COM', password: 'whatever-123' } });
  assert.equal(r.status, 409);
});

test('login errors are generic (no user enumeration)', async () => {
  const wrong = await req('POST', '/api/auth/login', { body: { email: 'first@example.com', password: 'wrong-password' } });
  const unknown = await req('POST', '/api/auth/login', { body: { email: 'ghost@example.com', password: 'wrong-password' } });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.json.message, unknown.json.message);
});

test('login works; claimed legacy chat is listed for the first account', async () => {
  const r = await req('POST', '/api/auth/login', { body: { email: 'first@example.com', password: 'first-password-1' } });
  assert.equal(r.status, 200);
  state.tokenA2 = r.json.token;
  const me = await req('GET', '/api/auth/me', { token: state.tokenA2 });
  assert.equal(me.json.user.email, 'first@example.com');
  const history = await req('GET', '/api/history', { token: state.tokenA2 });
  assert.deepEqual(history.json.conversations.map((c) => c.id), ['legacy-conv-1']);
  const status = await req('GET', '/api/auth/status', { token: state.tokenA2 });
  assert.equal(status.json.firstRun, false);
  assert.equal(status.json.authenticated, true);
});

test('CSRF: cookie mutations need the client header; Bearer does not', async () => {
  const body = { id: 'conv-a', messages: [{ role: 'user', content: 'from A' }] };
  const blocked = await req('POST', '/api/history', { body, cookie: state.cookieA });
  assert.equal(blocked.status, 403);
  const okCookie = await req('POST', '/api/history', { body, cookie: state.cookieA, headers: clientHeader });
  assert.equal(okCookie.status, 200);
  const okBearer = await req('POST', '/api/history', { body: { ...body, id: 'conv-a2' }, token: state.tokenA });
  assert.equal(okBearer.status, 200);
});

test('second account is isolated: history, memory, tasks, journal, integrations', async () => {
  const reg = await req('POST', '/api/auth/register', { body: { email: 'second@example.com', password: 'second-password-1', name: 'Second' } });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.firstRun, false);
  state.userB = reg.json.user;
  state.tokenB = reg.json.token;

  // History: B sees nothing of A's, cannot read/rename/delete A's.
  assert.deepEqual((await req('GET', '/api/history', { token: state.tokenB })).json.conversations, []);
  assert.equal((await req('GET', '/api/history/legacy-conv-1', { token: state.tokenB })).status, 404);
  assert.equal((await req('PATCH', '/api/history/legacy-conv-1', { token: state.tokenB, body: { title: 'hijack' } })).status, 404);
  assert.equal((await req('DELETE', '/api/history/legacy-conv-1', { token: state.tokenB })).status, 404);
  await req('POST', '/api/history', { token: state.tokenB, body: { id: 'conv-b', messages: [{ role: 'user', content: 'from B' }] } });
  const aList = (await req('GET', '/api/history', { token: state.tokenA })).json.conversations.map((c) => c.id);
  assert.ok(!aList.includes('conv-b'));

  // Memory (fake Supabase): A creates, B cannot see/touch it.
  const created = await req('POST', '/api/memory', {
    token: state.tokenA,
    body: { category: 'preference', memory_key: 'tea', memory_value: 'masala chai', status: 'approved', source: 'user' },
  });
  assert.equal(created.status, 201);
  const memId = created.json.memory.id;
  assert.equal(tables.memories[0].user_id, '00000000-0000-0000-0000-000000000001', 'first account keeps legacy owner id');
  assert.deepEqual((await req('GET', '/api/memory', { token: state.tokenB })).json.memories, []);
  assert.equal((await req('GET', `/api/memory/${memId}`, { token: state.tokenB })).status, 404);
  assert.equal((await req('PATCH', `/api/memory/${memId}`, { token: state.tokenB, body: { memory_value: 'hijack' } })).status, 404);
  assert.equal((await req('DELETE', `/api/memory/${memId}`, { token: state.tokenB })).status, 404);
  assert.equal((await req('GET', '/api/memory', { token: state.tokenA })).json.memories.length, 1);

  // Agent tasks: A's task is invisible + unactionable for B.
  const task = agentTasks.createTask('Delete my account', { userId: state.userA.id, supabaseOwnerId: '00000000-0000-0000-0000-000000000001' });
  agentTasks.updateTask(task.id, { status: 'awaiting_approval', approvalRequired: true });
  assert.equal((await req('GET', `/api/agent/tasks/${task.id}`, { token: state.tokenB })).status, 404);
  assert.equal((await req('POST', `/api/agent/tasks/${task.id}/approve`, { token: state.tokenB })).status, 404);
  assert.equal((await req('POST', `/api/agent/tasks/${task.id}/cancel`, { token: state.tokenB })).status, 404);
  assert.deepEqual((await req('GET', '/api/agent/tasks', { token: state.tokenB })).json.tasks, []);
  assert.equal((await req('GET', `/api/agent/tasks/${task.id}`, { token: state.tokenA })).status, 200);

  // Send journal: B cannot see A's entries.
  journal.recordAttempt({ taskId: 'task-a', channel: 'email', recipient: 'x@example.com', message: 'hi', userId: state.userA.id });
  assert.equal(journal.lookup('task-a', 'email', state.userB.id), null);
  assert.ok(journal.lookup('task-a', 'email', state.userA.id));

  // Integrations belong to the primary account.
  const emailB = await req('GET', '/api/email/status', { token: state.tokenB });
  assert.equal(emailB.json.configured, false);
  assert.equal(emailB.json.account, null);
  const waB = await req('GET', '/api/whatsapp/status', { token: state.tokenB });
  assert.equal(waB.json.whatsapp.status, 'disconnected');
  assert.match(waB.json.whatsapp.detail, /primary account/);
  assert.equal((await req('POST', '/api/whatsapp/connect', { token: state.tokenB })).status, 403);
  const emailA = await req('GET', '/api/email/status', { token: state.tokenA });
  assert.equal(emailA.json.configured, true); // stream test transport
});

test('logout revokes the session', async () => {
  const login = await req('POST', '/api/auth/login', { body: { email: 'second@example.com', password: 'second-password-1' } });
  const token = login.json.token;
  assert.equal((await req('GET', '/api/auth/me', { token })).status, 200);
  await req('POST', '/api/auth/logout', { token });
  assert.equal((await req('GET', '/api/auth/me', { token })).status, 401);
});

test('expired sessions are rejected; sessions list + revoke-all work', async () => {
  const login = await req('POST', '/api/auth/login', { body: { email: 'first@example.com', password: 'first-password-1' } });
  const token = login.json.token;
  // Force expiry in the store file.
  const file = path.join(tmp, 'auth.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const hash = require('node:crypto').createHash('sha256').update(token).digest('hex');
  data.sessions.find((s) => s.tokenHash === hash).expiresAt = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(file, JSON.stringify(data));
  assert.equal((await req('GET', '/api/auth/me', { token })).status, 401);

  const list = await req('GET', '/api/auth/sessions', { token: state.tokenA });
  assert.ok(list.json.sessions.length >= 1);
  assert.ok(list.json.sessions.some((s) => s.current));
  const revoked = await req('POST', '/api/auth/sessions/revoke-all', { token: state.tokenA });
  assert.equal(revoked.status, 200);
  assert.equal((await req('GET', '/api/auth/me', { token: state.tokenA2 })).status, 401, 'other session revoked');
  assert.equal((await req('GET', '/api/auth/me', { token: state.tokenA })).status, 200, 'current session kept');
});

test('change password requires current password and revokes other sessions', async () => {
  const other = await req('POST', '/api/auth/login', { body: { email: 'first@example.com', password: 'first-password-1' } });
  const wrong = await req('POST', '/api/auth/change-password', {
    token: state.tokenA, body: { currentPassword: 'nope-nope', newPassword: 'first-password-2' },
  });
  assert.equal(wrong.status, 401);
  const ok = await req('POST', '/api/auth/change-password', {
    token: state.tokenA, body: { currentPassword: 'first-password-1', newPassword: 'first-password-2' },
  });
  assert.equal(ok.status, 200);
  assert.equal((await req('GET', '/api/auth/me', { token: other.json.token })).status, 401);
  assert.equal((await req('POST', '/api/auth/login', { body: { email: 'first@example.com', password: 'first-password-1' } })).status, 401);
  assert.equal((await req('POST', '/api/auth/login', { body: { email: 'first@example.com', password: 'first-password-2' } })).status, 200);
});

test('recovery-code reset: wrong code generic 401, right code rotates and revokes sessions', async () => {
  const wrong = await req('POST', '/api/auth/reset/recovery', {
    body: { email: 'first@example.com', recoveryCode: 'AAAA-AAAA-AAAA-AAAA', newPassword: 'first-password-3' },
  });
  assert.equal(wrong.status, 401);
  const ok = await req('POST', '/api/auth/reset/recovery', {
    body: { email: 'first@example.com', recoveryCode: state.recoveryA, newPassword: 'first-password-3' },
  });
  assert.equal(ok.status, 200);
  assert.match(ok.json.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  assert.notEqual(ok.json.recoveryCode, state.recoveryA);
  assert.equal((await req('GET', '/api/auth/me', { token: state.tokenA })).status, 401, 'all sessions revoked');
  // Old code cannot be reused.
  const reuse = await req('POST', '/api/auth/reset/recovery', {
    body: { email: 'first@example.com', recoveryCode: state.recoveryA, newPassword: 'first-password-4' },
  });
  assert.equal(reuse.status, 401);
  assert.equal((await req('POST', '/api/auth/login', { body: { email: 'first@example.com', password: 'first-password-3' } })).status, 200);
});

test('email reset: same response for unknown email; token is single-use and expires', async () => {
  const known = await req('POST', '/api/auth/reset/request', { body: { email: 'second@example.com' } });
  const unknown = await req('POST', '/api/auth/reset/request', { body: { email: 'ghost@example.com' } });
  assert.equal(known.status, 200);
  assert.equal(known.json.message, unknown.json.message);
  assert.equal(known.json.emailConfigured, true); // stream transport in tests

  const token = authStore.createResetToken(state.userB.id);
  const ok = await req('POST', '/api/auth/reset/email', { body: { token, newPassword: 'second-password-2' } });
  assert.equal(ok.status, 200);
  const reuse = await req('POST', '/api/auth/reset/email', { body: { token, newPassword: 'second-password-3' } });
  assert.equal(reuse.status, 401);
  assert.equal((await req('POST', '/api/auth/login', { body: { email: 'second@example.com', password: 'second-password-2' } })).status, 200);

  const expired = authStore.createResetToken(state.userB.id);
  const file = path.join(tmp, 'auth.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.resetTokens.forEach((t) => { t.expiresAt = new Date(Date.now() - 1000).toISOString(); });
  fs.writeFileSync(file, JSON.stringify(data));
  assert.equal((await req('POST', '/api/auth/reset/email', { body: { token: expired, newPassword: 'second-password-9' } })).status, 401);
});

test('rate limiting: auth limiter returns honest 429 with Retry-After', async () => {
  const { createRateLimiter } = require('../src/middleware/security');
  const limiter = createRateLimiter({ windowMs: 60000, max: 2, bucket: 'test' });
  const run = () => new Promise((resolve) => {
    const res = {
      headers: {}, statusCode: 200,
      set(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; resolve(this); },
    };
    limiter({ ip: '127.0.0.1' }, res, () => resolve(res));
  });
  assert.equal((await run()).statusCode, 200);
  assert.equal((await run()).statusCode, 200);
  const third = await run();
  assert.equal(third.statusCode, 429);
  assert.ok(Number(third.headers['Retry-After']) >= 1);

  // Integration: a fresh app with a tiny auth limit 429s real logins.
  process.env.AUTH_RATE_LIMIT_MAX = '3';
  const limited = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => limited.once('listening', r));
  const savedBase = base;
  base = `http://127.0.0.1:${limited.address().port}`;
  let last;
  for (let i = 0; i < 4; i++) {
    last = await req('POST', '/api/auth/login', { body: { email: 'first@example.com', password: 'wrong-password' } });
  }
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers['retry-after']) >= 1);
  base = savedBase;
  process.env.AUTH_RATE_LIMIT_MAX = '500';
  limited.close();
});

test('body size limit and CORS allow-list', async () => {
  const big = await req('POST', '/api/auth/login', { rawBody: JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(1100000) }) });
  assert.equal(big.status, 413);
  const badOrigin = await req('GET', '/api/health', { headers: { Origin: 'https://evil.example.com' } });
  assert.equal(badOrigin.status, 403);
  assert.ok(!badOrigin.text.includes('evil.example.com'), 'origin not echoed');
  const goodOrigin = await req('GET', '/api/health', { headers: { Origin: 'http://localhost:5173' } });
  assert.equal(goodOrigin.status, 200);
  assert.equal(goodOrigin.headers['access-control-allow-origin'], 'http://localhost:5173');
  assert.equal(goodOrigin.headers['access-control-allow-credentials'], 'true');
});

test('error handler never leaks upstream/internal messages', () => {
  const handler = require('../src/middleware/errorHandler');
  const run = (err) => {
    const res = { statusCode: null, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; } };
    handler(err, {}, res, () => {});
    return res;
  };
  const upstream = run(new Error('relation "memories" does not exist at /home/user/secret/path'));
  assert.equal(upstream.statusCode, 500);
  assert.ok(!upstream.body.message.includes('memories'));
  assert.ok(!upstream.body.message.includes('/home'));
  const client = run(Object.assign(new Error('A title is required.'), { status: 400 }));
  assert.equal(client.body.message, 'A title is required.');
  const exposed = run(Object.assign(new Error('Supabase is not configured. Add X to backend/.env'), { status: 503, expose: true }));
  assert.match(exposed.body.message, /not configured/);
});

test('secret store: round-trip, tamper detection, wrong key, key file 0600', () => {
  secretStore.__resetKeyCache();
  const payload = secretStore.encrypt('oauth-token-abc123');
  assert.ok(!payload.includes('oauth-token'));
  assert.equal(secretStore.decrypt(payload), 'oauth-token-abc123');
  // Key file was generated in the temp data dir with 0600.
  assert.equal(fs.statSync(path.join(tmp, '.secret-key')).mode & 0o777, 0o600);
  // Tamper with ciphertext and tag.
  const parts = payload.split('.');
  const tampered = [...parts.slice(0, 3), Buffer.from('forged-ciphertext').toString('base64')].join('.');
  assert.throws(() => secretStore.decrypt(tampered));
  assert.throws(() => secretStore.decrypt('not-a-payload'));
  // Wrong key (APP_SECRET) cannot decrypt.
  process.env.APP_SECRET = 'a-different-secret';
  secretStore.__resetKeyCache();
  assert.throws(() => secretStore.decrypt(payload));
  const envPayload = secretStore.encrypt('env-key-secret');
  assert.equal(secretStore.decrypt(envPayload), 'env-key-secret');
  delete process.env.APP_SECRET;
  secretStore.__resetKeyCache();
  assert.equal(secretStore.decrypt(payload), 'oauth-token-abc123');
});

test('permission registry: classification, fail-closed unknown, plan gate', async () => {
  assert.equal(permissions.classifyTool('web_search').classification, 'read-only');
  assert.equal(permissions.classifyTool('send_whatsapp').classification, 'consequential');
  assert.equal(permissions.classifyTool('send_email').classification, 'consequential');
  assert.equal(permissions.classifyTool('some_future_tool').classification, 'consequential');
  assert.equal(permissions.classifyAction('publish').classification, 'consequential');
  assert.equal(permissions.classifyAction('read_email').classification, 'read-only');
  assert.equal(permissions.planNeedsApproval({ steps: [{ tool: 'web_search' }] }), false);
  assert.equal(permissions.planNeedsApproval({ steps: [{ tool: 'prepare_message' }, { tool: 'send_email' }] }), true);
  // Classifier wording/behaviour unchanged from the planner era.
  assert.deepEqual(permissions.classifySensitivity('Send an email to the team'), { sensitive: true, action: 'Send an email' });
  assert.equal(permissions.classifySensitivity('Search for React jobs').sensitive, false);
  // Tool flags derive from the registry; runTool gate refuses unapproved sends.
  const { TOOLS, runTool } = require('../src/services/agentTools');
  for (const [name, tool] of Object.entries(TOOLS)) {
    assert.equal(tool.readOnly, !permissions.isConsequentialTool(name), name);
    assert.equal(tool.needsApproval, permissions.isConsequentialTool(name), name);
  }
  await assert.rejects(runTool('send_email', { recipient: 'a@example.com', message: 'hi' }), /requires approval/);
});

test('password hashing: scrypt format, per-user salt, timing-safe verify', () => {
  const h1 = authStore.hashPassword('same-password');
  const h2 = authStore.hashPassword('same-password');
  assert.notEqual(h1, h2, 'different salts');
  assert.ok(authStore.verifyPassword('same-password', h1));
  assert.ok(!authStore.verifyPassword('wrong-password', h1));
  assert.ok(!authStore.verifyPassword('same-password', 'garbage'));
});
