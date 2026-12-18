// Text-mode end-to-end test — run with:
//   node frontend/tests/e2e-text-mode.mjs
// from the project root. Spawns the backend (port 5001) and a vite
// preview of the production frontend build (port 4173), drives the
// real UI in headless Chromium, then kills both servers. Exits
// non-zero when any check fails.
//
// Environment here (this VM): no Groq key, no Supabase. Chat replies
// therefore fail honestly with the "GROQ_API_KEY is not set" message
// and the agent runs on its rule planner + structured fallback —
// both are the correct behaviours for a keyless environment. With a
// Groq key on the Mac, the same script exercises the AI planner and
// AI summaries instead.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = 'http://localhost:5001';
const UI = 'http://localhost:4173';
const SHOTS = path.join(ROOT, '..', '.scratch', 'mpa-e2e-shots');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${url}`);
    await sleep(1000);
  }
}

function startServer(name, cmd, args, cwd, env = {}) {
  // detached: own process group, so cleanup can kill the whole tree.
  // Killing only the `npm` wrapper left the vite preview child
  // listening on 4173 and poisoned the next run (Phase 10 finding).
  const child = spawn(cmd, args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  child.on('error', (err) => console.error(`${name} failed to start:`, err.message));
  return child;
}

async function sendChat(page, text) {
  await page.getByLabel('Type a message').fill(text);
  await page.getByLabel('Send message').click();
}

// The AgentPanel root: the rounded card that holds plan, progress,
// approval card and results.
function agentPanel(page) {
  return page.locator('div.rounded-2xl.border', { hasText: 'Agent task' }).first();
}

(async () => {
  if (!fs.existsSync(path.join(ROOT, 'frontend', 'dist', 'index.html'))) {
    console.error('FAIL: frontend/dist is missing — run "npm --prefix frontend run build" first.');
    process.exit(1);
  }
  // Fail fast if a previous run left servers behind: testing against
  // a stale backend/preview would silently prove nothing.
  for (const [name, url] of [['backend', `${API}/api/health`], ['preview', UI]]) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        console.error(`FAIL: ${name} is already listening on ${url} — kill the leftover process and re-run.`);
        process.exit(1);
      }
    } catch {
      /* free — good */
    }
  }
  fs.mkdirSync(SHOTS, { recursive: true });

  // The backend runs with the email test transport (stream): it
  // composes the message and buffers it instead of delivering it, so
  // the full plan → approve → send flow can run here without
  // credentials or network. WhatsApp stays disconnected in this VM.
  // Phase 3: the app is behind an account. Run the backend against a
  // throwaway data dir (never the real backend/data) and register
  // the first-run account through the real UI below.
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpa-e2e-data-'));
  const backend = startServer('backend', 'node', ['backend/src/server.js'], ROOT, {
    EMAIL_TRANSPORT: 'stream',
    APP_DATA_DIR: dataDir,
  });
  const preview = startServer('preview', 'npm', ['--prefix', 'frontend', 'run', 'preview', '--', '--port', '4173', '--strictPort'], ROOT);
  let browser;
  try {
    await waitForHttp(`${API}/api/health`);
    await waitForHttp(UI);
    browser = await chromium.launch();
    const page = await browser.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const dialogs = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    // Chat failures are reported with an in-app toast and an honest
    // assistant message in the conversation (no native alert()).
    // Record and accept any native dialog anyway (delete
    // confirmations still use window.confirm) instead of letting
    // one block the run.
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.accept();
    });
    // Text replies (no spoken replies in headless Chromium).
    await page.addInitScript(() => {
      localStorage.setItem('mypersonalai-reply-mode', JSON.stringify('text'));
    });
    await page.goto(UI, { waitUntil: 'domcontentloaded' });
    // First-run registration (Phase 3): create the account, save the
    // recovery code screen, then the app loads.
    await page.getByLabel('Email').waitFor({ timeout: 15000 });
    await page.getByLabel('Name').fill('E2E User');
    await page.getByLabel('Email').fill('e2e@example.com');
    await page.getByLabel('Password').fill('e2e-password-1');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('button', { name: /I saved it/ }).waitFor({ timeout: 15000 });
    check('first-run registration shows recovery code', (await page.textContent('body')).includes('Save your recovery code'));
    await page.getByRole('button', { name: /I saved it/ }).click();
    // Phase 9: the app now lands on the Home dashboard, not chat.
    // Open a new chat from there, then the composer appears.
    await page.getByRole('button', { name: 'New chat', exact: true }).first().waitFor({ timeout: 15000 });
    check('app loads on Home dashboard after registration', true);
    await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
    await page.getByLabel('Type a message').waitFor({ timeout: 15000 });
    check('app loads with composer after registration', true);

    // 1. Typed chat round-trips (no usable Groq key here: the
    //    assistant says so honestly in the conversation, and a toast
    //    shows it too).
    await sendChat(page, 'Hello, who are you?');
    // Wait for the reply or the honest failure message to appear.
    let chatAnswered = false;
    let chatFailureSurfaced = false;
    for (let i = 0; i < 30; i++) {
      const body = await page.textContent('body');
      if (body.includes('helpful personal')) { chatAnswered = true; break; }
      if (body.includes('GROQ_API_KEY') || body.includes('Invalid API Key')) {
        chatAnswered = true;
        chatFailureSurfaced = true;
        break;
      }
      await sleep(2000);
    }
    const chatText = await page.textContent('body');
    check('typed chat: user message shown', chatText.includes('Hello, who are you?'));
    check(
      'typed chat: assistant answers honestly without a key',
      chatAnswered,
      dialogs.slice(0, 1).join(' | ')
    );

    // 2. Test 6: React interview-questions research, end to end.
    await sendChat(page, 'Search the latest React interview questions, find the best resources, and give me a summary.');
    await page.waitForFunction(
      () => document.body.innerText.includes('Sources') && document.body.innerText.includes('Completed'),
      null,
      { timeout: 420000 }
    );
    const links = await page.locator('a[href^="http"]').count();
    const bodyText = await page.textContent('body');
    check('test 6: task completes with a Sources section', bodyText.includes('Sources'));
    check('test 6: result renders real links', links >= 3, `${links} http links on the page`);
    check('test 6: no raw table pipes in the rendered result', !bodyText.includes('| ---') && !bodyText.includes('|---'));
    await page.screenshot({ path: path.join(SHOTS, 'test6-completed.png') });

    // 3. Approval card: the draft, recipient and details must be
    //    visible BEFORE any decision. Without a Groq key the draft
    //    cannot be written, so the card must show the failure
    //    honestly instead of an empty approval.
    //    (This used to be a WhatsApp instruction; since WhatsApp
    //    sending exists, that instruction now plans a real send and
    //    fails fast while WhatsApp is disconnected in this VM — see
    //    check 6. An email note keeps the draft-only approval path.)
    await sendChat(page, 'Prepare a note for Raushan and send it by email');
    await page.waitForFunction(() => document.body.innerText.includes('Approval needed'), null, { timeout: 180000 });
    const panel = agentPanel(page);
    const panelText = (await panel.textContent()) || '';
    check('approval card: shows the recipient', panelText.includes('Raushan'), panelText.slice(0, 200));
    check(
      'approval card: shows the draft or the honest draft failure',
      panelText.includes('Draft message') || panelText.includes('Could not draft'),
      panelText.slice(0, 300)
    );
    await page.screenshot({ path: path.join(SHOTS, 'approval-card.png') });

    // 4. Reject cancels the task and performs nothing.
    await page.getByRole('button', { name: 'Reject' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('Cancelled'), null, { timeout: 30000 });
    check('reject: task ends as cancelled', (await panel.textContent()).includes('Cancelled'));

    // 5. Email send, end to end, with the test transport: the
    //    approval card shows the address and subject, and approving
    //    really sends (into the stream buffer) and completes.
    await sendChat(page, 'Send an email to test@example.com saying the meeting moved to 3 PM');
    await page.waitForFunction(() => document.body.innerText.includes('Approval needed'), null, { timeout: 180000 });
    const emailPanelText = (await panel.textContent()) || '';
    check('email send: approval card shows the address', emailPanelText.includes('test@example.com'), emailPanelText.slice(0, 300));
    check('email send: approval card shows the subject', emailPanelText.includes('Message from MyPersonalAI'), emailPanelText.slice(0, 300));
    check('email send: approval card names the platform', emailPanelText.includes('Email'), emailPanelText.slice(0, 300));
    await page.getByRole('button', { name: 'Approve and Send' }).click();
    await page.waitForFunction(
      () => document.body.innerText.includes('Completed') && document.body.innerText.includes('Sent an email to test@example.com'),
      null,
      { timeout: 60000 }
    );
    check('email send: task completes with a sent confirmation', true);

    // 6. WhatsApp send with WhatsApp disconnected fails honestly:
    //    no approval card (there is nothing to approve — the send
    //    cannot run), no message sent, and the panel says why.
    await sendChat(page, 'Send Raushan a WhatsApp message saying Hi');
    // Wait for the panel itself to show the failure — the failure
    // text also reaches the chat, so waiting on body text alone can
    // read the panel before it re-renders (flaky).
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('div.rounded-2xl.border')].some(
          (el) => el.innerText.includes('Agent task') && el.innerText.includes('Failed')
        ),
      null,
      { timeout: 120000 }
    );
    const failedPanelText = (await panel.textContent()) || '';
    check('whatsapp disconnected: task fails with a clear reason', failedPanelText.includes('Failed'), failedPanelText.slice(0, 300));
    check(
      'whatsapp disconnected: no approval card appears for a send that cannot run',
      !failedPanelText.includes('Approval needed'),
      failedPanelText.slice(0, 200)
    );

    // 7. Routing regression: "Tell Rahul I will call him tomorrow"
    //    (a brief example) must reach the agent, not plain chat.
    //    Before the fix the frontend fast-path had no "tell"/"text"
    //    verb, so it went to normal chat and the chat brain answered
    //    with a copy-paste fallback instead of sending. It must now
    //    fail fast the same way as scenario 6 (WhatsApp disconnected).
    await sendChat(page, 'Tell Rahul I will call him tomorrow');
    // Same panel-based wait as scenario 6 (see the note there).
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('div.rounded-2xl.border')].some(
          (el) => el.innerText.includes('Agent task') && el.innerText.includes('Failed')
        ),
      null,
      { timeout: 120000 }
    );
    const tellPanelText = (await panel.textContent()) || '';
    const pageBodyText = (await page.textContent('body')) || '';
    check(
      'tell routing: reaches the agent and fails fast while disconnected',
      tellPanelText.includes('Failed') && tellPanelText.includes('WhatsApp is not connected'),
      tellPanelText.slice(0, 300)
    );
    check(
      'tell routing: no copy-paste chat reply, no approval card for a send that cannot run',
      !tellPanelText.includes('Approval needed') && !pageBodyText.includes('not hooked up'),
      tellPanelText.slice(0, 200)
    );

    // Console errors: two are known and environmental in this VM,
    // not regressions — (1) Google Fonts fails to load through the
    // VM's egress proxy (ERR_TUNNEL_CONNECTION_FAILED, pre-existing),
    // (2) the no-key chat call returns HTTP 500 (the backend reports
    // the missing key that way — audit issue 7, not fixed here), which
    // is expected when the failure was honestly surfaced in the chat.
    // Anything else is a real failure.
    const unexpectedConsoleErrors = consoleErrors.filter((m) => {
      if (/ERR_TUNNEL_CONNECTION_FAILED/.test(m)) return false;
      if (/status of 500/.test(m) && chatFailureSurfaced) return false;
      return true;
    });
    check(
      'no unexpected console errors during the run',
      unexpectedConsoleErrors.length === 0,
      `filtered ${consoleErrors.length - unexpectedConsoleErrors.length} known-environmental; unexpected: ${unexpectedConsoleErrors.slice(0, 2).join(' | ')}`
    );
    check('no page errors during the run', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  } catch (err) {
    console.error('E2E ERROR:', err.message);
    results.push({ name: 'e2e script completed without crashing', ok: false });
  } finally {
    // browser.close() can hang forever when Chromium has already
    // died (seen twice: the run wedges after the last check with no
    // browser process left and the summary never prints). Bound it
    // so the script always exits and reports its checks.
    if (browser) {
      await Promise.race([
        browser.close().catch(() => {}),
        new Promise((r) => setTimeout(r, 10000)),
      ]);
    }
    // Stop both servers and WAIT for them: a surviving backend
    // keeps this script's event loop alive through its stdio pipes
    // (the run wedges after printing the summary) and poisons the
    // next run's port check. SIGTERM the process group, escalate
    // to SIGKILL, and bound the wait either way.
    for (const child of [backend, preview]) {
      const exited = new Promise((r) => child.once('exit', r));
      try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
      const gone = await Promise.race([
        exited.then(() => true),
        new Promise((r) => setTimeout(() => r(false), 3000)),
      ]);
      if (!gone) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} e2e checks passed.`);
  if (failed.length) {
    console.log('Failed:', failed.map((f) => f.name).join('; '));
    process.exit(1);
  }
  process.exit(0);
})().catch((err) => {
  console.error('E2E FATAL:', err.message);
  process.exit(1);
});
