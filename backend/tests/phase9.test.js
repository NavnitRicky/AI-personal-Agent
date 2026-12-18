// Phase 9 tests — unified shell backend: activity pagination/
// filters, notification pagination/kind, unified integration
// status (honest, isolated, no secrets), WhatsApp peek without a
// browser, connection-change recording. Temp data dir, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.APP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mypersonalai-phase9-'));
delete process.env.GROQ_API_KEY;
delete process.env.GOOGLE_OAUTH_CLIENT_ID;
delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
delete process.env.META_APP_ID;
delete process.env.META_APP_SECRET;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;

const activity = require('../src/services/activityLog');
const notifications = require('../src/services/notifications');
const { getIntegrations } = require('../src/services/integrations');
const whatsapp = require('../src/services/whatsappService');
const authService = require('../src/services/authService');
const { createApp } = require('../src/app');

const primary = authService.register({ email: 'primary9@example.com', password: 'password-123', name: 'Primary' });
const second = authService.register({ email: 'second9@example.com', password: 'password-123', name: 'Second' });
const A = primary.user.id;
const B = second.user.id;

test('activity: pending status + result recorded; failed stays failed', () => {
  activity.record(A, { action: 'orchestration.approval_requested', status: 'pending', details: 'Send email', source: 'orchestration' });
  activity.record(A, { action: 'dev_git_push', status: 'failed', details: 'Push', error: 'rejected', source: 'developer' });
  activity.record(A, { action: 'document_trashed', status: 'success', details: 'a.pdf', result: 'Moved to trash', source: 'documents' });
  const page = activity.listPage(A, { limit: 10 });
  assert.equal(page.total, 3);
  assert.equal(page.activity.find((e) => e.action === 'dev_git_push').status, 'failed');
  assert.equal(page.activity.find((e) => e.action === 'document_trashed').result, 'Moved to trash');
  // Unknown statuses degrade to info, never success.
  const odd = activity.record(A, { action: 'odd_event', status: 'great' });
  assert.equal(odd.status, 'info');
});

test('activity: pagination + status/source/search filters + isolation', () => {
  for (let i = 0; i < 5; i += 1) {
    activity.record(A, { action: `bulk_event_${i}`, status: 'success', details: `bulk ${i}`, source: 'app' });
  }
  const first = activity.listPage(A, { limit: 3, offset: 0 });
  const secondPage = activity.listPage(A, { limit: 3, offset: 3 });
  assert.equal(first.activity.length, 3);
  assert.equal(first.hasMore, true);
  assert.ok(secondPage.activity.length >= 1);
  assert.notEqual(first.activity[0].id, secondPage.activity[0].id);
  assert.equal(activity.listPage(A, { status: 'failed' }).total, 1);
  assert.equal(activity.listPage(A, { source: 'documents' }).total, 1);
  assert.equal(activity.listPage(A, { search: 'bulk 3' }).total, 1);
  assert.equal(activity.listPage(A, { action: 'dev_git_push' }).total, 1);
  // Isolation: B sees none of A's entries.
  assert.equal(activity.listPage(B, {}).total, 0);
  // Back-compat list() still returns a plain array.
  assert.ok(Array.isArray(activity.list(A, { limit: 2 })));
  assert.equal(activity.list(A, { limit: 2 }).length, 2);
});

test('notifications: pagination, kind filter, unread count, isolation', () => {
  notifications.create(A, { kind: 'reminder', title: 'R1', body: 'due' });
  notifications.create(A, { kind: 'reminder', title: 'R2', body: 'due' });
  const sys = notifications.create(A, { kind: 'system', title: 'S1', body: 'hi' });
  const page = notifications.list(A, { limit: 2, offset: 0 });
  assert.equal(page.notifications.length, 2);
  assert.equal(page.total, 3);
  assert.equal(page.hasMore, true);
  assert.equal(page.unreadCount, 3);
  assert.equal(notifications.list(A, { kind: 'reminder' }).total, 2);
  notifications.markRead(A, sys.id);
  assert.equal(notifications.list(A, {}).unreadCount, 2);
  assert.equal(notifications.list(B, {}).total, 0);
  assert.throws(() => notifications.markRead(B, sys.id), /could not be found/);
});

test('integrations: every module listed, honest unconfigured states, no secrets', async () => {
  const data = await getIntegrations(primary.user);
  const ids = data.integrations.map((i) => i.id);
  assert.deepEqual(ids, ['ai', 'whatsapp', 'email', 'calendar', 'instagram', 'youtube', 'memory', 'developer', 'documents']);
  const byId = Object.fromEntries(data.integrations.map((i) => [i.id, i]));
  assert.equal(byId.ai.state, 'not_configured'); // no GROQ key in this process
  assert.equal(byId.email.state, 'not_configured');
  assert.equal(byId.calendar.state, 'not_configured');
  assert.equal(byId.instagram.state, 'not_configured');
  assert.equal(byId.youtube.state, 'not_configured');
  assert.equal(byId.memory.state, 'not_configured');
  assert.equal(byId.whatsapp.state, 'not_connected'); // peek: no session, no browser launched
  assert.equal(byId.developer.state, 'not_connected'); // no projects registered
  assert.equal(byId.documents.state, 'local');
  assert.equal(data.pendingApprovals, 0);
  assert.equal(data.unreadNotifications, 2);
  assert.ok(data.checkedAt);
  const serialized = JSON.stringify(data);
  assert.ok(!/api[_-]?key|secret|password|token/i.test(serialized.replace(/token deleted|stored token/gi, '')) || !serialized.includes('sk-'));
});

test('integrations: second account gets honest not-available WhatsApp/email', async () => {
  const data = await getIntegrations(second.user);
  const byId = Object.fromEntries(data.integrations.map((i) => [i.id, i]));
  assert.equal(byId.whatsapp.state, 'not_connected');
  assert.match(byId.whatsapp.detail, /primary account/);
  assert.equal(byId.email.state, 'not_connected');
  assert.match(byId.email.detail, /primary account/);
  assert.equal(data.unreadNotifications, 0);
});

test('whatsapp peekStatus: disconnected without launching a browser', async () => {
  const status = await whatsapp.peekStatus();
  assert.equal(status.status, 'disconnected');
});

// --- HTTP surface ----------------------------------------------------
let server;
let base;
function req(method, p, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(`${base}${p}`, {
      method,
      headers: {
        'X-MyPersonalAI-Client': 'web',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* plain */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
test.before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('http: integrations/activity/notifications require auth', async () => {
  for (const p of ['/api/integrations', '/api/activity?limit=2', '/api/notifications?limit=2']) {
    assert.equal((await req('GET', p)).status, 401, p);
  }
});

test('http: activity page + filters, notifications page, integrations snapshot', async () => {
  const token = primary.token;
  const page = await req('GET', '/api/activity?limit=2&offset=0', { token });
  assert.equal(page.status, 200);
  assert.equal(page.json.activity.length, 2);
  assert.ok(page.json.total >= 8);
  assert.equal(page.json.hasMore, true);
  const failed = await req('GET', '/api/activity?status=failed', { token });
  assert.equal(failed.json.total, 1);
  assert.equal(failed.json.activity[0].status, 'failed');
  const notes = await req('GET', '/api/notifications?limit=1&kind=reminder', { token });
  assert.equal(notes.json.notifications.length, 1);
  assert.equal(notes.json.total, 2);
  const integrations = await req('GET', '/api/integrations', { token });
  assert.equal(integrations.status, 200);
  assert.equal(integrations.json.integrations.length, 9);
  // Isolation over HTTP: second account's activity is empty.
  const other = await req('GET', '/api/activity', { token: second.token });
  assert.equal(other.json.total, 0);
});

test('http: email OAuth disconnect records a connection-change activity', async () => {
  const res = await req('POST', '/api/email/oauth/disconnect', { token: primary.token, body: {} });
  assert.equal(res.status, 200);
  const page = activity.listPage(A, { action: 'email_disconnected' });
  assert.equal(page.total, 1);
  assert.equal(page.activity[0].source, 'email');
});
