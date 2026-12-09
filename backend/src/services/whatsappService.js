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

const WHATSAPP_URL = 'https://web.whatsapp.com';
const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'whatsapp-state.json');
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
  if (list.length === 1) return { status: 'resolved', name: list[0].name, phone: null, candidates: list };
  if (list[0].score > list[1].score) {
    return { status: 'resolved', name: list[0].name, phone: null, candidates: list };
  }
  return { status: 'ambiguous', candidates: list.slice(0, 5) };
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
    return fs.existsSync(STATE_FILE);
  } catch {
    return false;
  }
}

async function saveState(context) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    await context.storageState({ path: STATE_FILE });
  } catch {
    /* session persistence is best-effort — the user just re-scans */
  }
}

function deleteStateFile() {
  try {
    if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE);
  } catch {
    /* already gone */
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
      ...(stateFileExists() ? { storageState: STATE_FILE } : {}),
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

async function findInPage(page, selectors) {
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    try {
      if (await loc.count()) return loc;
    } catch {
      /* try the next selector */
    }
  }
  // Nothing matched yet — the page may still be rendering (this is
  // the "the contact is there but the lookup failed" case: the state
  // check already saw the chat list, but the search box had not
  // appeared at the exact moment the lookup ran). locator.count()
  // does not wait, so give the page one short pause and look once
  // more instead of failing on a transient render.
  await page.waitForTimeout(3000).catch(() => {});
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    try {
      if (await loc.count()) return loc;
    } catch {
      /* try the next selector */
    }
  }
  return null;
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

async function openChatByName(page, name) {
  const box = await findInPage(page, SEARCH_BOX_SELECTORS);
  if (!box) throw new Error('Could not find the WhatsApp search box.');
  await box.click({ timeout: 5000 });
  await page.keyboard.type(name, { delay: 30 });
  await page.waitForTimeout(2000);
  const results = await readSearchResults(page);
  const matched = matchContacts(name, results);
  if (matched.status !== 'resolved') return matched;
  // Click the exact row for the resolved contact.
  const clicked = await page
    .evaluate((target) => {
      const rows = [...document.querySelectorAll('div[role="listitem"], div[data-testid="cell-frame-container"]')];
      const row = rows.find((r) => {
        const t = r.querySelector('span[title]');
        return t && t.getAttribute('title').trim().toLowerCase() === target.toLowerCase();
      });
      if (!row) return false;
      row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return true;
    }, matched.name)
    .catch(() => false);
  if (!clicked) return { status: 'uncertain', detail: 'Found the contact but could not open the chat.' };
  await page.waitForTimeout(1500);
  return { ...matched, opened: true };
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
  const box = await findInPage(page, MESSAGE_BOX_SELECTORS);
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
      if (!pagePromise && !stateFileExists()) return { status: 'disconnected' };
      try {
        const page = await ensurePage();
        if (!page.url().startsWith('https://web.whatsapp.com')) {
          const state = await loadWhatsApp(page);
          if (state === 'connected') await persistSession();
          return { status: state };
        }
        const state = await detectState(page);
        // Persist whenever a login is observed, not only on a fresh
        // load: after a QR scan the page is already here, so this is
        // the branch that runs — and it used to skip saving entirely.
        if (state === 'connected') await persistSession();
        return { status: state };
      } catch (err) {
        return { status: 'unknown', error: err.message.split('\n')[0] };
      }
    });
  },

  async startLogin() {
    return serialize(async () => {
      const page = await ensurePage();
      const state = await loadWhatsApp(page);
      if (state === 'connected') {
        await saveState(await contextPromise);
        return { status: 'connected', qr: null };
      }
      const qr = state === 'awaiting_qr' ? await readQrPng(page) : null;
      return { status: state, qr };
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
      const state = page.url().startsWith('https://web.whatsapp.com') ? await detectState(page) : await loadWhatsApp(page);
      if (state !== 'connected') {
        return { status: 'uncertain', candidates: [], detail: 'WhatsApp is not connected.' };
      }
      await persistSession();
      const opened = await openChatByName(page, q);
      if (opened.status === 'ambiguous') return { status: 'ambiguous', candidates: opened.candidates };
      if (opened.status === 'not_found') return { status: 'not_found', candidates: [] };
      if (opened.status === 'uncertain') return { status: 'uncertain', candidates: [], detail: opened.detail };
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
      const state = page.url().startsWith('https://web.whatsapp.com') ? await detectState(page) : await loadWhatsApp(page);
      if (state !== 'connected') {
        throw new Error('WhatsApp is not connected. Connect it in Settings first.');
      }
      await persistSession();
      const targetPhone = phone ? normalizePhone(phone) : '';
      if (targetPhone) {
        await page.goto(`${WHATSAPP_URL}/send?phone=${targetPhone.replace('+', '')}`, {
          timeout: PAGE_TIMEOUT_MS,
          waitUntil: 'domcontentloaded',
        });
        await page.waitForTimeout(2500);
        if (await detectState(page) !== 'connected') {
          throw new Error('Could not open WhatsApp — the number may not be on WhatsApp.');
        }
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
  startLogin: (...a) => getClient().startLogin(...a),
  getQr: (...a) => getClient().getQr(...a),
  disconnect: (...a) => getClient().disconnect(...a),
  resolveContact: (...a) => getClient().resolveContact(...a),
  sendMessage: (...a) => getClient().sendMessage(...a),
  // Pure helpers (unit-tested).
  matchContacts,
  normalizePhone,
  isPhoneLike,
  scoreName,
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
  },
  __clearBrowserOverride: () => {
    browserOverride = null;
    lastPersistAt = 0;
  },
};
