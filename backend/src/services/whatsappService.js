// WhatsApp Web provider for MyPersonalAI.
//
// Sends real WhatsApp messages through the user's own WhatsApp
// account, using the same shared Playwright Chromium the Stage 4
// agent already uses — no second browser, no new dependency. The
// user links their phone once by scanning a QR code (manual auth);
// the session is then stored in backend/data/whatsapp-state.json
// (gitignored — never committed, never logged) and restored on the
// next start, like WhatsApp Web in a normal browser.
//
// PROVIDER INTERFACE — everything the agent needs is these methods:
//   getStatus()       -> { status: 'disconnected'|'awaiting_qr'|'connected'|'unknown', error? }
//   startLogin()      -> { status, qr }            // qr: base64 PNG, or null
//   getQr()           -> base64 PNG or null
//   disconnect()      -> { status: 'disconnected' }
//   resolveContact(q) -> { status: 'resolved'|'ambiguous'|'not_found'|'uncertain', name?, phone?, candidates? }
//   sendMessage({name, phone, message}) -> { status: 'sent'|'failed'|'uncertain', to, phone?, sentAt, detail? }
//
// A different provider (e.g. the WhatsApp Business API) can replace
// this module later by implementing the same methods — the agent,
// the executor and the UI never touch Playwright or WhatsApp Web
// selectors directly.
//
// SAFETY — this module never decides whether sending is allowed.
// That is the executor's job (approval gate): sendMessage is only
// ever called from an approved task. This module only performs the
// mechanics and reports honestly what happened. A send whose outcome
// cannot be verified is reported 'uncertain', never 'sent'.
//
// HONEST LIMITS — WhatsApp Web is unofficial automation: its page
// markup changes over time, so every selector here has fallbacks and
// every step degrades to a clear error instead of guessing. The
// phone must stay online for WhatsApp Web to work. Nothing here has
// been tested against a live WhatsApp account in this VM (no QR scan
// is possible headlessly) — the selectors are best-effort and the
// manual Mac steps in docs/whatsapp.md are the real verification.
const fs = require('fs');
const path = require('path');
const { getBrowser } = require('./browserService');
const secretStore = require('./secretStore');
const { createConnectionMachine } = require('./whatsappConnection');

const WHATSAPP_URL = 'https://web.whatsapp.com';
const { getDataDir } = require('../config/dataDir');
// Dynamic so APP_DATA_DIR (tests/probes) is honoured; defaults to
// backend/data/whatsapp-state.json exactly as before.
function stateFile() {
  return path.join(getDataDir(), 'whatsapp-state.json');
}
// Phase 2: the session state is encrypted at rest (AES-256-GCM via
// secretStore) in whatsapp-state.enc. The legacy plaintext file is
// still read for restore; after the first successful encrypted save
// it is renamed to whatsapp-state.json.pre-encryption.bak (never
// silently deleted — docs/whatsapp.md tells the user to remove it
// once reconnect is verified). Disconnect deletes all three.
function encryptedStateFile() {
  return path.join(getDataDir(), 'whatsapp-state.enc');
}
function legacyBackupFile() {
  return `${stateFile()}.pre-encryption.bak`;
}
const PAGE_TIMEOUT_MS = 30000;
const OP_TIMEOUT_MS = 30000;

// --- Pure helpers (exported for unit tests) ---

function normalizePhone(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(cleaned)) return '';
  const digits = cleaned.replace(/^\+/, '');
  if (digits.length < 8 || digits.length > 15) return '';
  return `+${digits}`;
}

function isPhoneLike(raw) {
  return normalizePhone(raw) !== '';
}

// Score how well a contact name matches the query. Exact match wins;
// a first-name query matching several "Raushan …" contacts must NOT
// resolve to one of them by luck — ties at the top stay ambiguous.
function scoreName(query, name) {
  const q = (query || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const n = (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!q || !n) return 0;
  if (n === q) return 100;
  if (n.split(' ')[0] === q && !q.includes(' ')) return 90;
  if (n.startsWith(q)) return 80;
  if (n.includes(q)) return 50;
  return 0;
}

// Pure contact matching: given search results, decide resolved /
// ambiguous / not_found. A single top scorer that strictly beats the
// runner-up resolves; a tie at the top is ambiguous — never guessed.
function matchContacts(query, candidates) {
  const list = (candidates || [])
    .map((c) => ({ name: c.name || '', detail: c.detail || '', score: scoreName(query, c.name) }))
    .filter((c) => c.name && c.score >= 50)
    .sort((a, b) => b.score - a.score);
  if (!list.length) return { status: 'not_found', candidates: [] };
  const best = list[0];
  const second = list[1];
  // Auto-resolve only on a strong match: the exact name, the first
  // name, or the name starting with the query (score >= 80), with a
  // clear margin over the runner-up. A substring match ("Nav"
  // inside "Abhinav Bhaiya Prayagraj 4th Year", score 55) is only a
  // POSSIBLE match — never auto-send to it. It pauses as ambiguous
  // with the full name shown, so the user can confirm it by editing
  // the recipient to the exact name.
  const STRONG = 80;
  // An exact name wins outright — unless another contact has the
  // identical name (then it is genuinely ambiguous).
  if (best.score === 100 && (!second || second.score < 100)) {
    return { status: 'resolved', name: best.name, phone: null, candidates: list };
  }
  if (best.score >= STRONG && (!second || best.score - second.score >= 20)) {
    return { status: 'resolved', name: best.name, phone: null, candidates: list };
  }
  if (best.score < STRONG) {
    return {
      status: 'ambiguous',
      candidates: list.slice(0, 5).map((c) => c.name),
      detail: `"${query}" only partly matches "${best.name}". If that is the right person, edit the recipient to the full name "${best.name}" and approve again.`,
    };
  }
  return { status: 'ambiguous', candidates: list.slice(0, 5).map((c) => c.name) };
}

// --- Browser plumbing (private) ---

let contextPromise = null;
let pagePromise = null;
let opQueue = Promise.resolve();
let clientOverride = null;
let browserOverride = null;

// Write the current browser context's session to disk so a QR login
// survives a backend restart. Best-effort: a failed write just means
// the user scans again. This is the fix for "I connect, then it
// disconnects by itself when I give a task": the session used to live
// only in the in-memory browser context, because the only save paths
// ran when the page was freshly loaded — after a QR scan the page was
// already on WhatsApp Web, so the status poll saw "connected" but
// never wrote the state file, and the next backend restart silently
// logged the user out.
//
// Throttled to at most once a minute: the status poll runs every 3s
// while the panel is open, and rewriting the file on every poll was
// itself the second half of the auto-disconnect loop — each write
// used to trip the file watcher (nodemon) and restart the backend,
// which destroyed the in-memory session. backend/nodemon.json now
// ignores data/, and this throttle keeps the write churn down even
// for any other watcher. The first save after a fresh login always
// runs (no recent save); a disconnect resets the timer so a
// re-scan saves immediately.
let lastPersistAt = 0;
const PERSIST_MIN_INTERVAL_MS = 60000;
async function persistSession() {
  if (Date.now() - lastPersistAt < PERSIST_MIN_INTERVAL_MS) return;
  try {
    const context = await contextPromise;
    if (context) {
      await saveState(context);
      lastPersistAt = Date.now();
    }
  } catch {
    /* session persistence is best-effort */
  }
}

// Serialize WhatsApp operations: one page, one user — a connect and
// a send must never interleave and click over each other.
function serialize(fn) {
  const run = opQueue.then(fn, fn);
  opQueue = run.catch(() => {});
  return run;
}

function stateFileExists() {
  try {
    return fs.existsSync(encryptedStateFile()) || fs.existsSync(stateFile());
  } catch {
    return false;
  }
}

// Connection state machine: turns page probes into an honest status
// (reconnecting with bounded backoff, session_expired, no stale
// Connected). A reconnect attempt reloads WhatsApp Web and observes
// the result; it never fabricates a connection.
const connection = createConnectionMachine({
  onReconnectAttempt: async () => {
    await serialize(async () => {
      try {
        const page = await ensurePage();
        const state = await loadWhatsApp(page);
        connection.observe(state);
        if (state === 'connected') await persistSession();
      } catch {
        connection.observe('unknown');
      }
    });
  },
});

function loadStoredState() {
  try {
    if (fs.existsSync(encryptedStateFile())) {
      return JSON.parse(secretStore.decrypt(fs.readFileSync(encryptedStateFile(), 'utf8').trim()));
    }
  } catch {
    // Corrupt/undecryptable encrypted state must not crash startup;
    // fall through to legacy, else the user simply re-scans.
  }
  try {
    if (fs.existsSync(stateFile())) return JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch { /* ignore */ }
  return null;
}

async function saveState(context) {
  try {
    fs.mkdirSync(path.dirname(encryptedStateFile()), { recursive: true });
    const state = await context.storageState();
    if (!state || typeof state !== 'object') throw new Error('No storage state returned.');
    const tmp = `${encryptedStateFile()}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, secretStore.encrypt(JSON.stringify(state)), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, encryptedStateFile());
    // Encrypted copy verified written: retire the legacy plaintext
    // to a backup name (not deleted) so it stops being the live
    // session file. The user deletes the backup after verifying
    // reconnect works (docs/whatsapp.md).
    try {
      if (fs.existsSync(stateFile()) && !fs.existsSync(legacyBackupFile())) {
        fs.renameSync(stateFile(), legacyBackupFile());
      }
    } catch { /* backup rename is best-effort */ }
  } catch {
    /* session persistence is best-effort — the user just re-scans */
  }
}

function deleteStateFile() {
  for (const file of [stateFile(), encryptedStateFile(), legacyBackupFile()]) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      /* already gone */
    }
  }
}

function diagDir() { return path.join(getDataDir(), 'whatsapp-diagnostics'); }

// On a selection failure, save what the page actually looked like
// so the next diagnosis is evidence, not guesswork: a screenshot
// plus a JSON summary (URL, auth state, editable fields, chat-list
// presence). Kept to the latest 5 pairs per kind; never committed
// (under backend/data/). Returns the file paths, or nulls on failure.
async function captureDiagnostics(page, kind = 'search-box') {
  try {
    fs.mkdirSync(diagDir(), { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const pngPath = path.join(diagDir(), `${kind}-${stamp}.png`);
    const jsonPath = path.join(diagDir(), `${kind}-${stamp}.json`);
    await page.screenshot({ path: pngPath }).catch(() => {});
    const summary = await page
      .evaluate(() => {
        const editables = [...document.querySelectorAll('[contenteditable="true"]')].slice(0, 10).map((el) => ({
          dataTab: el.getAttribute('data-tab'),
          ariaLabel: el.getAttribute('aria-label'),
          role: el.getAttribute('role'),
          testId: el.getAttribute('data-testid'),
        }));
        return {
          url: location.href,
          title: document.title,
          hasChatList: !!document.querySelector('#pane-main, [data-testid="chat-list"]'),
          editables,
          bodyText: (document.body?.innerText || '').slice(0, 500),
        };
      })
      .catch(() => ({}));
    try {
      summary.state = await detectState(page);
    } catch {
      summary.state = 'unknown';
    }
    summary.at = new Date().toISOString();
    fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2));
    // Keep only the latest 5 diagnostic pairs per kind.
    const files = fs.readdirSync(diagDir()).filter((f) => f.startsWith(`${kind}-`)).sort();
    while (files.length > 10) {
      try {
        fs.unlinkSync(path.join(diagDir(), files.shift()));
      } catch {
        break;
      }
    }
    return { pngPath, jsonPath, summary };
  } catch {
    return { pngPath: null, jsonPath: null, summary: {} };
  }
}

// A dedicated context (own cookies/storage) so the WhatsApp session
// never touches the agent's research browsing, and vice versa.
async function ensurePage() {
  if (pagePromise) {
    try {
      const page = await pagePromise;
      if (!page.isClosed()) return page;
    } catch {
      /* fall through and rebuild */
    }
    pagePromise = null;
    contextPromise = null;
  }
  contextPromise = (async () => {
    const browser = browserOverride || (await getBrowser());
    const context = await browser.newContext({
      ignoreHTTPSErrors: process.env.PLAYWRIGHT_IGNORE_HTTPS_ERRORS === '1',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      ...(() => { const stored = loadStoredState(); return stored ? { storageState: stored } : {}; })(),
    });
    return context;
  })();
  pagePromise = contextPromise.then((context) => context.newPage());
  const page = await pagePromise;
  return page;
}

async function closePage() {
  const ctxP = contextPromise;
  const pgP = pagePromise;
  pagePromise = null;
  contextPromise = null;
  try {
    const page = await pgP;
    if (page && !page.isClosed()) await page.close().catch(() => {});
  } catch {
    /* already closed */
  }
  try {
    const ctx = await ctxP;
    if (ctx) await ctx.close().catch(() => {});
  } catch {
    /* already closed */
  }
}

// WhatsApp Web markup drifts over time, so every check tries several
// selectors and treats "nothing matched" as unknown, not as a state.
async function detectState(page) {
  const found = await page
    .evaluate(() => {
      const has = (sel) => !!document.querySelector(sel);
      const qr =
        has('canvas[aria-label*="Scan"]') ||
        has('[data-testid="qrcode"]') ||
        has('div[data-testid="qrcode"] canvas') ||
        [...document.querySelectorAll('canvas')].some((c) => (c.getAttribute('aria-label') || '').includes('Scan'));
      const loggedIn =
        has('#pane-main') ||
        has('[data-testid="chat-list"]') ||
        has('div[aria-label="Chat list"]') ||
        has('#main') ||
        has('[data-testid="conversation-header"]');
      return { qr, loggedIn };
    })
    .catch(() => ({ qr: false, loggedIn: false }));
  if (found.loggedIn) return 'connected';
  if (found.qr) return 'awaiting_qr';
  return 'unknown';
}

async function loadWhatsApp(page) {
  await page.goto(WHATSAPP_URL, { timeout: PAGE_TIMEOUT_MS, waitUntil: 'domcontentloaded' });
  // The app shell renders after load; give the QR / chat list a
  // moment to appear before judging the state.
  await page.waitForTimeout(4000);
  return detectState(page);
}

async function readQrPng(page) {
  const canvas = page.locator('canvas[aria-label*="Scan"], [data-testid="qrcode"] canvas').first();
  try {
    if (await canvas.count()) {
      const buf = await canvas.screenshot({ timeout: 5000 });
      return buf.toString('base64');
    }
  } catch {
    /* fall through to the container shot */
  }
  const container = page.locator('[data-testid="qrcode"]').first();
  try {
    if (await container.count()) {
      const buf = await container.screenshot({ timeout: 5000 });
      return buf.toString('base64');
    }
  } catch {
    return null;
  }
  return null;
}

// Try each locator in turn; if none matches, pause once (the page
// may still be rendering) and try them all again. Returns the first
// locator with count > 0, or null. `makers` are thunks returning a
// Locator — this keeps accessibility-role, label and CSS candidates
// in one mechanism instead of three separate lookups. Every maker
// is used with .first(), so a role that matches several elements
// still clicks the first one instead of tripping strict mode.
async function findFirst(page, makers) {
  const attempt = async () => {
    for (const make of makers) {
      try {
        const loc = make().first();
        if (await loc.count()) return loc;
      } catch {
        /* try the next candidate */
      }
    }
    return null;
  };
  const found = await attempt();
  if (found) return found;
  // Nothing matched yet — the page may still be rendering (this is
  // the "the contact is there but the lookup failed" case: the state
  // check already saw the chat list, but the box had not appeared
  // at the exact moment the lookup ran). locator.count() does not
  // wait, so give the page one short pause and look once more
  // instead of failing on a transient render.
  await page.waitForTimeout(3000).catch(() => {});
  return attempt();
}

// CSS-selector lookup, kept for elements that have no useful role
// or label (the conversation header, the contact-info panel).
async function findInPage(page, selectors) {
  return findFirst(
    page,
    selectors.map((sel) => () => page.locator(sel))
  );
}

const SEARCH_BOX_SELECTORS = [
  'div[contenteditable="true"][data-tab="3"]',
  'div[aria-label="Search input"]',
  '#pane-main div[contenteditable="true"]',
  // Fallbacks for WhatsApp Web markup drift: the search container
  // and the left-pane container, scoped so they can never match the
  // message box (which lives in #main, not in the side pane).
  'div[data-testid="chat-list-search"] div[contenteditable="true"]',
  '#side div[contenteditable="true"]',
];
const MESSAGE_BOX_SELECTORS = [
  'div[contenteditable="true"][data-tab="10"]',
  '#main footer div[contenteditable="true"]',
  'footer div[contenteditable="true"]',
];

// Search-box candidates, most robust first: the accessibility role
// and label (independent of WhatsApp's CSS classes and data-tab
// values, which drift between releases), then the CSS fallbacks.
function searchBoxCandidates(page) {
  return [
    () => page.getByRole('textbox', { name: /search/i }),
    () => page.getByLabel(/search/i),
    ...SEARCH_BOX_SELECTORS.map((sel) => () => page.locator(sel)),
  ];
}
async function findSearchBox(page) {
  return findFirst(page, searchBoxCandidates(page));
}

// Message-box candidates: the "Type a message" textbox by its
// accessible name first, then the CSS fallbacks.
function messageBoxCandidates(page) {
  return [
    () => page.getByRole('textbox', { name: /type a message/i }),
    ...MESSAGE_BOX_SELECTORS.map((sel) => () => page.locator(sel)),
  ];
}
async function findMessageBox(page) {
  return findFirst(page, messageBoxCandidates(page));
}

// Wait until WhatsApp Web reports a definite state instead of
// judging a single instant: the app shell can take seconds to render
// after navigation, and a lone detectState() during that window
// returns 'unknown'. Polls until 'connected' or 'awaiting_qr' (the
// QR state is definite — no point waiting), or the timeout, then
// returns the last state seen. Never used by the status poll
// (getStatus must stay instant); only by send/resolve, where a few
// extra seconds beat a false "not connected".
async function waitForConnected(page, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let state = await detectState(page);
  while (state === 'unknown' && Date.now() < deadline) {
    await page.waitForTimeout(1000).catch(() => {});
    state = await detectState(page);
  }
  return state;
}

// Bring the page to WhatsApp Web if needed, then wait for it to
// finish loading. Returns 'connected', 'awaiting_qr' or 'unknown'.
async function ensureConnectedState(page) {
  if (!page.url().startsWith(WHATSAPP_URL)) {
    await loadWhatsApp(page);
  }
  return waitForConnected(page);
}

// Read the chat list after a search: name + subtitle per row.
async function readSearchResults(page) {
  return page
    .evaluate(() => {
      const rows = [...document.querySelectorAll('div[role="listitem"], div[data-testid="cell-frame-container"]')];
      const out = [];
      for (const row of rows.slice(0, 10)) {
        const titleEl = row.querySelector('span[title]') || row.querySelector('[dir="auto"][title]');
        const name = (titleEl?.getAttribute('title') || titleEl?.textContent || '').trim();
        if (!name) continue;
        const spans = [...row.querySelectorAll('span')].map((s) => (s.textContent || '').trim()).filter(Boolean);
        const detail = spans.find((s) => s !== name) || '';
        out.push({ name, detail });
      }
      return out;
    })
    .catch(() => []);
}

// Search results render after typing; poll until rows appear
// instead of trusting a fixed sleep (too short on a slow load, and
// a needless wait on a fast one).
async function waitForSearchResults(page, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let results = await readSearchResults(page);
  while (!results.length && Date.now() < deadline) {
    await page.waitForTimeout(1000).catch(() => {});
    results = await readSearchResults(page);
  }
  return results;
}

async function openChatByName(page, name) {
  const box = await findSearchBox(page);
  if (!box) {
    // Do not claim the contact is missing: the search never ran.
    // Capture what the page actually looked like so the next
    // diagnosis is evidence, not guesswork, and report the real
    // state (connected means the session is fine and this is a
    // markup/timing problem, not an authentication one).
    const diag = await captureDiagnostics(page, 'search-box');
    const state = (diag.summary && diag.summary.state) || 'unknown';
    throw new Error(
      `Could not find the WhatsApp search box (WhatsApp state: ${state}). ` +
        `The contact was not searched — this does not mean the contact is missing.` +
        (diag.jsonPath ? ` Diagnostics saved to ${diag.jsonPath}.` : ' Diagnostics could not be saved.')
    );
  }
  await box.click({ timeout: 5000 });
  await page.keyboard.type(name, { delay: 30 });
  const results = await waitForSearchResults(page);
  const matched = matchContacts(name, results);
  if (matched.status !== 'resolved') return matched;
  // Click the exact row for the resolved contact: a real click on
  // the row element itself (a supported interaction, with
  // Playwright's actionability checks), never a header control such
  // as "Contact info". Falls back to a dispatched click when the
  // handle API is unavailable.
  const clicked = await clickSearchRow(page, matched.name);
  if (!clicked) return { status: 'uncertain', detail: 'Found the contact but could not open the chat.' };
  await page.waitForTimeout(1500);
  return { ...matched, opened: true };
}

// Click the search-result row whose name exactly equals the target.
async function clickSearchRow(page, targetName) {
  try {
    if (typeof page.evaluateHandle === 'function') {
      const handle = await page.evaluateHandle((target) => {
        const rows = [...document.querySelectorAll('div[role="listitem"], div[data-testid="cell-frame-container"]')];
        return (
          rows.find((r) => {
            const t = r.querySelector('span[title]');
            return t && t.getAttribute('title').trim().toLowerCase() === target.toLowerCase();
          }) || null
        );
      }, targetName);
      const el = handle && typeof handle.asElement === 'function' ? handle.asElement() : null;
      if (el) {
        await el.click({ timeout: 5000 });
        if (typeof handle.dispose === 'function') await handle.dispose().catch(() => {});
        return true;
      }
      if (handle && typeof handle.dispose === 'function') await handle.dispose().catch(() => {});
    }
  } catch {
    /* fall through to the dispatched click */
  }
  return page
    .evaluate((target) => {
      const rows = [...document.querySelectorAll('div[role="listitem"], div[data-testid="cell-frame-container"]')];
      const row = rows.find((r) => {
        const t = r.querySelector('span[title]');
        return t && t.getAttribute('title').trim().toLowerCase() === target.toLowerCase();
      });
      if (!row) return false;
      row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return true;
    }, targetName)
    .catch(() => false);
}

// Labels of header controls that are NOT the contact's name. In
// current WhatsApp Web the conversation header's clickable area
// carries title="Contact info" (the control that opens the
// contact-info drawer) — taking the first [title] element in the
// header therefore reads "Contact info" instead of the name, which
// is exactly the live failure reported for NAV. Exported for tests.
const HEADER_CONTROL_LABELS = new Set([
  'contact info',
  'group info',
  'community info',
  'search',
  'video call',
  'voice call',
  'call',
  'more options',
  'menu',
]);
function pickHeaderName(titles, fallbackText) {
  for (const t of titles || []) {
    const name = (t || '').trim();
    if (name && !HEADER_CONTROL_LABELS.has(name.toLowerCase())) return name;
  }
  return (fallbackText || '').trim() || null;
}

// Read the open conversation's title from its header. Returns the
// title, or null when it cannot be read (markup drift — never a
// reason to block a send on its own).
async function readOpenChatName(page) {
  return page
    .evaluate(() => {
      const header =
        document.querySelector('[data-testid="conversation-header"]') || document.querySelector('#main header');
      if (!header) return null;
      const titles = [...header.querySelectorAll('[title]')].map((el) => el.getAttribute('title'));
      const named = header.querySelector('span[dir="auto"]');
      return { titles, fallbackText: named?.textContent || '' };
    })
    .then((found) => (found ? pickHeaderName(found.titles, found.fallbackText) : null))
    .catch(() => null);
}

// Fail only on a definite mismatch: the header names a different
// conversation than the one we meant to open. An unreadable header
// passes (the row click already exact-matched the name), and a
// phone-path check only fires when the header shows digits that are
// clearly a different number. This is the last gate before a send:
// it catches a wrong-chat click instead of messaging the wrong
// person. Exported for unit tests.
async function verifyOpenChat(page, expected) {
  const open = await readOpenChatName(page);
  if (!open) return null;
  if (expected.name) {
    if (open.trim().toLowerCase() !== expected.name.trim().toLowerCase()) {
      throw new Error(`Opened the wrong conversation ("${open}" instead of "${expected.name}"). Not sending.`);
    }
  } else if (expected.phone) {
    const digits = open.replace(/\D/g, '');
    const want = expected.phone.replace(/\D/g, '');
    if (digits.length >= 8 && digits !== want) {
      throw new Error(`Opened the wrong conversation ("${open}") instead of ${expected.phone}. Not sending.`);
    }
  }
  return open;
}

// Verify the open conversation; on a definite mismatch, save a
// screenshot + page summary first, so the failure shows what
// actually opened instead of only naming it.
async function verifyOpenChatOrDiagnose(page, expected) {
  try {
    return await verifyOpenChat(page, expected);
  } catch (err) {
    const diag = await captureDiagnostics(page, 'wrong-chat');
    if (diag.jsonPath) err.message += ` Diagnostics saved to ${diag.jsonPath}.`;
    throw err;
  }
}

// Read the phone number from the open chat's contact-info panel.
// The panel shows the number for saved and unsaved contacts alike;
// if it cannot be read, the number stays unknown — never guessed.
async function readPhoneFromChat(page) {
  try {
    const header = await findInPage(page, ['#main header', '[data-testid="conversation-header"]']);
    if (!header) return null;
    await header.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const text = await page
      .evaluate(() => {
        const panel =
          document.querySelector('[data-testid="contact-info"]') ||
          document.querySelector('div[data-testid="drawer-right"]') ||
          document.body;
        return panel ? panel.innerText || '' : '';
      })
      .catch(() => '');
    await page.keyboard.press('Escape').catch(() => {});
    const m = text.match(/\+?\d[\d\s\-()]{7,}\d/g) || [];
    for (const candidate of m) {
      const normalized = normalizePhone(candidate);
      if (normalized) return normalized;
    }
    return null;
  } catch {
    return null;
  }
}

async function typeAndSend(page, message) {
  const box = await findMessageBox(page);
  if (!box) throw new Error('Could not find the WhatsApp message box.');
  await box.click({ timeout: 5000 });
  await page.keyboard.type(message, { delay: 10 });
  await page.keyboard.press('Enter');
}

// Did our message actually appear as the last outgoing bubble?
// Returns { appeared, ticks } — ticks: 'sent' | 'delivered' |
// 'read' | null (ticks unreadable). Bubble presence is the proof of
// sending; ticks are extra detail when readable.
async function verifySent(page, message) {
  const tail = message.trim().slice(-80);
  return page
    .evaluate((needle) => {
      const bubbles = [...document.querySelectorAll('div.message-out')];
      if (!bubbles.length) return { appeared: false, ticks: null };
      const last = bubbles[bubbles.length - 1];
      const text = (last.innerText || '').replace(/\s+/g, ' ').trim();
      const appeared = needle.length ? text.includes(needle.slice(-60)) : text.length > 0;
      let ticks = null;
      if (last.querySelector('[data-testid="msg-dblcheck-ack"]')) ticks = 'read';
      else if (last.querySelector('[data-testid="msg-dblcheck"]')) ticks = 'delivered';
      else if (last.querySelector('[data-testid="msg-check"]')) ticks = 'sent';
      return { appeared, ticks };
    }, tail)
    .catch(() => ({ appeared: false, ticks: null }));
}

// --- The real provider (Playwright / WhatsApp Web) ---

const realClient = {
  async getStatus() {
    return serialize(async () => {
      // Never started and no saved session: disconnected, without
      // launching a browser just to ask.
      if (!pagePromise && !stateFileExists()) {
        return connection.observe('disconnected');
      }
      try {
        const page = await ensurePage();
        let state;
        if (!page.url().startsWith('https://web.whatsapp.com')) {
          state = await loadWhatsApp(page);
        } else {
          state = await detectState(page);
        }
        // Persist whenever a login is observed, not only on a fresh
        // load: after a QR scan the page is already here, so this is
        // the branch that runs — and it used to skip saving entirely.
        if (state === 'connected') await persistSession();
        return connection.observe(state);
      } catch (err) {
        const snap = connection.observe('unknown');
        return { ...snap, error: err.message.split('\n')[0] };
      }
    });
  },

  // Phase 9 shell polling: report the last verified state WITHOUT
  // launching a browser just to paint a status dot. A saved session
  // that has not been probed in this process is honestly 'unknown'
  // (not connected) until the WhatsApp panel verifies it.
  async peekStatus() {
    if (!pagePromise && !stateFileExists()) {
      return { status: 'disconnected', detail: 'Not connected.' };
    }
    if (!pagePromise) {
      return { status: 'unknown', detail: 'A saved WhatsApp session exists but has not been verified since the backend started. Open WhatsApp to verify it.' };
    }
    return connection.snapshot();
  },

  // Manual reconnect: fresh attempt budget, reload WhatsApp Web,
  // report the real resulting state (connected / QR / expired).
  async reconnect() {
    return serialize(async () => {
      connection.manualReconnect();
      const page = await ensurePage();
      const state = await loadWhatsApp(page);
      if (state === 'connected') await persistSession();
      const snap = connection.observe(state);
      const qr = state === 'awaiting_qr' ? await readQrPng(page) : null;
      return { ...snap, qr };
    });
  },

  async startLogin() {
    return serialize(async () => {
      connection.manualReconnect();
      const page = await ensurePage();
      const state = await loadWhatsApp(page);
      if (state === 'connected') {
        await saveState(await contextPromise);
        return { ...connection.observe(state), qr: null };
      }
      const qr = state === 'awaiting_qr' ? await readQrPng(page) : null;
      return { ...connection.observe(state), qr };
    });
  },

  async getQr() {
    return serialize(async () => {
      if (!pagePromise && !stateFileExists()) return null;
      const page = await ensurePage();
      if (await detectState(page) !== 'awaiting_qr') return null;
      return readQrPng(page);
    });
  },

  async disconnect() {
    return serialize(async () => {
      await closePage();
      deleteStateFile();
      connection.reset();
      // A re-scan right after a disconnect must save immediately,
      // not wait out the persist throttle from the old session.
      lastPersistAt = 0;
      return { status: 'disconnected' };
    });
  },

  async resolveContact(query) {
    return serialize(async () => {
      const q = (query || '').trim();
      if (!q) return { status: 'not_found', candidates: [], detail: 'No contact name or number given.' };
      if (isPhoneLike(q)) {
        return { status: 'resolved', name: q, phone: normalizePhone(q), candidates: [] };
      }
      const page = await ensurePage();
      // Wait for WhatsApp Web to finish loading instead of judging
      // a single instant: the shell can take seconds to render.
      const state = await ensureConnectedState(page);
      connection.observe(state);
      if (state !== 'connected') {
        return { status: 'uncertain', candidates: [], detail: state === 'awaiting_qr' ? 'WhatsApp session expired or not linked — scan the QR code in Settings → WhatsApp.' : 'WhatsApp is not connected.' };
      }
      await persistSession();
      const opened = await openChatByName(page, q);
      if (opened.status === 'ambiguous') return { status: 'ambiguous', candidates: opened.candidates };
      if (opened.status === 'not_found') return { status: 'not_found', candidates: [] };
      if (opened.status === 'uncertain') return { status: 'uncertain', candidates: [], detail: opened.detail };
      // Confirm the chat that opened is the contact we matched —
      // its phone number must come from the right conversation.
      await verifyOpenChatOrDiagnose(page, { name: opened.name });
      const phone = await readPhoneFromChat(page);
      return {
        status: phone ? 'resolved' : 'uncertain',
        name: opened.name,
        phone,
        candidates: opened.candidates || [],
        detail: phone ? undefined : 'Opened the chat but the phone number could not be read — send by number instead.',
      };
    });
  },

  async sendMessage({ name, phone, message }) {
    return serialize(async () => {
      const text = (message || '').trim();
      if (!text) throw new Error('Cannot send an empty WhatsApp message.');
      const page = await ensurePage();
      const state = await ensureConnectedState(page);
      connection.observe(state);
      if (state !== 'connected') {
        throw new Error(state === 'awaiting_qr'
          ? 'WhatsApp session expired or not linked. Scan the QR code in Settings → WhatsApp, then try again. Nothing was sent.'
          : 'WhatsApp is not connected. Connect it in Settings first.');
      }
      await persistSession();
      const targetPhone = phone ? normalizePhone(phone) : '';
      if (targetPhone) {
        await page.goto(`${WHATSAPP_URL}/send?phone=${targetPhone.replace('+', '')}`, {
          timeout: PAGE_TIMEOUT_MS,
          waitUntil: 'domcontentloaded',
        });
        if ((await waitForConnected(page)) !== 'connected') {
          throw new Error('Could not open WhatsApp — the number may not be on WhatsApp.');
        }
        await verifyOpenChatOrDiagnose(page, { phone: targetPhone });
      } else {
        if (!name) throw new Error('No recipient given for the WhatsApp message.');
        const opened = await openChatByName(page, name);
        if (opened.status !== 'resolved') {
          throw new Error(
            opened.status === 'ambiguous'
              ? `More than one contact matches "${name}" — pick one and try again.`
              : `No WhatsApp contact named "${name}" was found.`
          );
        }
        // Last gate before typing: the open conversation must be the
        // one we meant. A definite mismatch fails instead of sending
        // to the wrong person.
        await verifyOpenChatOrDiagnose(page, { name: opened.name });
      }
      await typeAndSend(page, text);
      await page.waitForTimeout(2500);
      const check = await verifySent(page, text);
      const to = targetPhone || name;
      if (!check.appeared) {
        return {
          status: 'uncertain',
          to,
          phone: targetPhone || undefined,
          sentAt: new Date().toISOString(),
          detail: 'The message was entered but its delivery could not be confirmed — check WhatsApp before retrying, to avoid sending twice.',
        };
      }
      return {
        status: 'sent',
        to,
        phone: targetPhone || undefined,
        sentAt: new Date().toISOString(),
        detail: check.ticks ? `Delivered to WhatsApp (${check.ticks}).` : 'Message appeared in the chat.',
      };
    });
  },
};

// The provider the agent uses: the real WhatsApp Web client, unless
// a test has injected a mock. No provider-specific code lives outside
// this module and the tool registration in agentTools.js.
function getClient() {
  return clientOverride || realClient;
}

module.exports = {
  getStatus: (...a) => getClient().getStatus(...a),
  peekStatus: (...a) => (getClient().peekStatus ? getClient().peekStatus(...a) : getClient().getStatus(...a)),
  startLogin: (...a) => getClient().startLogin(...a),
  reconnect: (...a) => (getClient().reconnect ? getClient().reconnect(...a) : getClient().startLogin(...a)),
  getQr: (...a) => getClient().getQr(...a),
  disconnect: (...a) => getClient().disconnect(...a),
  resolveContact: (...a) => getClient().resolveContact(...a),
  sendMessage: (...a) => getClient().sendMessage(...a),
  // Pure helpers (unit-tested).
  matchContacts,
  normalizePhone,
  isPhoneLike,
  scoreName,
  verifyOpenChat,
  readOpenChatName,
  pickHeaderName,
  // Test seam: replace the whole provider with a mock, then restore.
  __setClientOverride: (mock) => {
    clientOverride = mock || null;
  },
  __clearClientOverride: () => {
    clientOverride = null;
  },
  // Test seam: replace the browser with a fake, then restore. Lets
  // tests exercise the real client (login persistence) without
  // launching Chromium. Swapping the browser also resets the persist
  // throttle, so each test's first connected observation saves.
  __setBrowserOverride: (browser) => {
    browserOverride = browser || null;
    lastPersistAt = 0;
    connection.reset();
  },
  __clearBrowserOverride: () => {
    browserOverride = null;
    lastPersistAt = 0;
    connection.reset();
  },
  __connection: connection,
};
