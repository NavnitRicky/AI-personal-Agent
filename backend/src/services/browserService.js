// Browser automation for the Stage 4 agent (Playwright + Chromium).
//
// One shared browser instance, launched lazily and reused across
// tasks; every task gets its own page, closed when the step finishes.
// Pages are never left running after a task ends.
//
// Proxy: if HTTPS_PROXY / HTTP_PROXY is set (some networks need one),
// the browser uses it, including its username/password when the URL
// carries them. On a normal machine (the user's Mac) no proxy is set
// and the browser connects directly.
// TLS: certificate errors are only ignored when
// PLAYWRIGHT_IGNORE_HTTPS_ERRORS=1 is set in the environment. That
// flag exists for networks with a TLS-intercepting proxy; it is off
// by default and must stay off on the user's machine.
//
// Every navigation goes through urlSafety.validateUrl first — no
// private addresses, no file:// or other schemes, no credentials in
// the URL. Page content is untrusted data: it is returned as text for
// the AI to summarize, never executed, and instructions found inside
// a page are ignored by the planner (see agentPlanner.js).
const { chromium } = require('playwright');
const { validateUrl } = require('./urlSafety');

const NAV_TIMEOUT_MS = 45000;
const SEARCH_TIMEOUT_MS = 45000;
const MAX_TEXT_CHARS = 12000; // cap what one page contributes, keeps prompts small

let browserPromise = null;

function getProxyConfig() {
  const raw = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '';
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const proxy = { server: `${u.protocol}//${u.host}` };
    if (u.username) proxy.username = decodeURIComponent(u.username);
    if (u.password) proxy.password = decodeURIComponent(u.password);
    return proxy;
  } catch {
    return null;
  }
}

async function getBrowser() {
  // Self-healing: if the browser crashed or was closed, drop the dead
  // handle and launch a fresh one instead of failing every later task.
  if (browserPromise) {
    try {
      const existing = await browserPromise;
      if (existing.isConnected()) return existing;
    } catch {
      /* fall through to relaunch */
    }
    browserPromise = null;
  }
  browserPromise = chromium
    .launch({ args: getLaunchArgs() })
    .then((browser) => {
      browser.on('disconnected', () => {
        console.warn('Agent browser disconnected — next task will relaunch it.');
        if (browserPromise) browserPromise = null;
      });
      return browser;
    })
    .catch((err) => {
      browserPromise = null;
      throw new Error(`Could not launch the browser: ${err.message}`);
    });
  return browserPromise;
}

async function newPage() {
  const proxy = getProxyConfig();
  const makeContext = async () => {
    const browser = await getBrowser();
    return browser.newContext({
      ignoreHTTPSErrors: process.env.PLAYWRIGHT_IGNORE_HTTPS_ERRORS === '1',
      ...(proxy ? { proxy } : {}),
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    });
  };
  let context;
  try {
    context = await makeContext();
  } catch (err) {
    // The browser died between the connection check and the context
    // creation — drop the dead handle and try once with a fresh one.
    if (/closed|disconnected/i.test(err.message)) {
      browserPromise = null;
      context = await makeContext();
    } else {
      throw err;
    }
  }
  return { context, page: await context.newPage() };
}

async function closePage(context) {
  try {
    await context.close();
  } catch {
    /* already closed */
  }
}

// Readable text from a loaded page: main content first, whole body as
// a fallback, with scripts, styles, navigation and forms removed.
// Returns plain text, capped in length.
async function extractReadableText(page) {
  const text = await page.evaluate(() => {
    const drop = (root) => {
      root.querySelectorAll('script, style, noscript, nav, header, footer, form, iframe, svg').forEach((el) => el.remove());
    };
    const main = document.querySelector('main, article, [role="main"]');
    if (main) {
      const clone = main.cloneNode(true);
      drop(clone);
      const t = clone.innerText || '';
      if (t.trim().length > 200) return t;
    }
    drop(document.body);
    return document.body.innerText || '';
  });
  return (text || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT_CHARS);
}

// Some search results link through a redirector (Bing's /ck/a,
// Google's /url, DuckDuckGo's /l/) that forwards to the real page
// with JavaScript after the first document loads. Wait for the URL
// to settle on the real address (up to 5s) so sources cite the real
// page, not the redirect link.
const REDIRECTOR_HOSTS = new Set(['www.bing.com', 'bing.com', 'www.google.com', 'google.com', 'duckduckgo.com', 'l.facebook.com']);
function isRedirectorUrl(url) {
  try {
    const u = new URL(url);
    if (!REDIRECTOR_HOSTS.has(u.hostname)) return false;
    return /^\/(ck\/a|url|l\.php|l\/)/.test(u.pathname) || u.pathname === '/url' || u.pathname === '/l/';
  } catch {
    return false;
  }
}

async function settleRedirects(page, timeoutMs = 10000) {
  if (!isRedirectorUrl(page.url())) return page.url();
  // The redirector page forwards with JavaScript after a delay — wait
  // for the URL to actually leave the redirector instead of polling.
  try {
    await page.waitForURL((url) => !isRedirectorUrl(url.toString()), { timeout: timeoutMs });
  } catch {
    // Redirect never fired — keep the current URL.
  }
  return page.url();
}

// Open a URL in the browser. Follows redirects; the returned url is
// the final address after redirecting. Validates the URL first.
function isTransientNavError(err) {
  return /timeout|net::ERR_|Navigation failed|Target closed/i.test((err && err.message) || '');
}

async function openPage(rawUrl) {
  const url = await validateUrl(rawUrl);
  const { context, page } = await newPage();
  try {
    try {
      await page.goto(url, { timeout: NAV_TIMEOUT_MS, waitUntil: 'domcontentloaded' });
    } catch (err) {
      // Navigation-error recovery: one retry with the lighter
      // 'commit' wait for transient failures (slow/heavy pages).
      // SSRF validation already ran; the retry goes to the same URL.
      if (!isTransientNavError(err)) throw err;
      await page.goto(url, { timeout: NAV_TIMEOUT_MS, waitUntil: 'commit' });
    }
    const finalUrl = await settleRedirects(page);
    // The redirect may have started a fresh navigation — wait until
    // that page's DOM is ready before reading it.
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    const title = await page.title().catch(() => '');
    const text = await extractReadableText(page);
    return { url: finalUrl, requestedUrl: url, title: title || '', text };
  } catch (err) {
    throw new Error(`Could not open ${url}: ${err.message.split('\n')[0]}`);
  } finally {
    await closePage(context);
  }
}

// Rank search results by how well they match the query: a search
// engine's order is not always topical (it can surface news or
// localized pages first), so score each result by query-word overlap
// in its title (worth more) and snippet, and sort best-first. This
// decides which pages browser_search opens and collects.
const RANK_STOPWORDS = new Set(['the', 'a', 'an', 'for', 'and', 'or', 'of', 'to', 'in', 'on', 'is', 'are', 'what', 'how', 'best', 'top', 'latest', 'new']);
function rankResults(query, results) {
  const words = (query.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 1 && !RANK_STOPWORDS.has(w));
  if (!words.length) return results;
  const scored = results.map((r, i) => {
    const title = (r.title || '').toLowerCase();
    const snippet = (r.snippet || '').toLowerCase();
    let score = 0;
    for (const w of words) {
      if (title.includes(w)) score += 2;
      if (snippet.includes(w)) score += 1;
    }
    return { r, score, i };
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.map((s) => s.r);
}

// Search the web. Primary: Bing's RSS feed (plain fetch — fast, and
// its links are direct URLs, not redirect links). Fallback: the real
// browser on Bing's HTML results, then DuckDuckGo's HTML endpoint.
// Every provider's results are ranked by query relevance before
// being returned. Returns { provider, query, results }.
async function searchWeb(query, { maxResults = 8 } = {}) {
  if (!query || !query.trim()) throw new Error('A search query is required.');
  const q = query.trim();
  const errors = [];
  try {
    const rss = await searchWebViaRss(q, maxResults);
    if (rss.length) return { provider: 'Bing RSS', query: q, results: rss };
    errors.push('Bing RSS: no results');
  } catch (err) {
    errors.push(`Bing RSS: ${err.message.split('\n')[0]}`);
  }
  const encoded = encodeURIComponent(q);
  const attempts = [
    {
      name: 'Bing',
      url: `https://www.bing.com/search?q=${encoded}&count=10`,
      extract: () =>
        [...document.querySelectorAll('li.b_algo')].map((li) => {
          const a = li.querySelector('h2 a');
          const p = li.querySelector('p');
          if (!a) return null;
          return {
            title: (a.textContent || '').trim(),
            url: a.href,
            snippet: p ? p.textContent.trim().slice(0, 200) : '',
          };
        }),
    },
    {
      name: 'DuckDuckGo',
      url: `https://html.duckduckgo.com/html/?q=${encoded}`,
      extract: () =>
        [...document.querySelectorAll('a.result__a')].map((a) => {
          const block = a.closest('.result');
          const snippet = block ? block.querySelector('.result__snippet') : null;
          return {
            title: (a.textContent || '').trim(),
            url: a.href,
            snippet: snippet ? snippet.textContent.trim().slice(0, 200) : '',
          };
        }),
    },
  ];
  for (const attempt of attempts) {
    const { context, page } = await newPage();
    try {
      await page.goto(attempt.url, { timeout: SEARCH_TIMEOUT_MS, waitUntil: 'commit' });
      // Results render after the first paint; wait until they are
      // actually in the DOM (a fixed sleep is too short on a slow
      // connection and wasteful on a fast one), then read them.
      await page.waitForSelector('li.b_algo h2 a, a.result__a', { timeout: 15000 }).catch(() => {});
      const raw = await page.evaluate(attempt.extract);
      const results = rankResults(q, (raw || []).filter((r) => r && r.title && r.url)).slice(0, maxResults);
      if (results.length) return { provider: attempt.name, query: q, results };
      errors.push(`${attempt.name}: no results`);
    } catch (err) {
      errors.push(`${attempt.name}: ${err.message.split('\n')[0]}`);
    } finally {
      await closePage(context);
    }
  }
  throw new Error(`Web search found nothing (${errors.join('; ')})`);
}

// Bing RSS feed: <item><title>…</title><link>…</link><description>…</description></item>.
// Plain fetch, no browser needed. Titles carry HTML entities.
function decodeEntities(s) {
  return (s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/<[^>]+>/g, '')
    .trim();
}

async function searchWebViaRss(query, maxResults = 8) {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
  });
  if (!res.ok) throw new Error(`Bing RSS returned ${res.status}`);
  const xml = await res.text();
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml)) !== null && items.length < maxResults * 2) {
    const block = m[1];
    const title = decodeEntities((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const link = decodeEntities((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '');
    const desc = decodeEntities((block.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || '');
    if (title && link) items.push({ title, url: link, snippet: desc.slice(0, 200) });
  }
  return rankResults(query, items).slice(0, maxResults);
}

// Search, then open the top results and extract their text — the
// "search and collect" step. Each page is opened through openPage
// (validated + extracted); failures on one page do not fail the
// whole step, they are recorded per source.
async function searchAndCollect(query, { maxResults = 5, maxPages = 3 } = {}) {
  const { provider, results } = await searchWeb(query, { maxResults });
  const sources = [];
  // Recovery: a page that fails to open does not waste its slot —
  // keep trying further results until maxPages pages opened (capped
  // attempts so a dead result set cannot loop forever). Failures are
  // still recorded per source for the report.
  let openedCount = 0;
  let attempts = 0;
  for (const r of results) {
    if (openedCount >= maxPages || attempts >= maxPages + 3) break;
    attempts += 1;
    try {
      const opened = await openPage(r.url);
      sources.push({ title: opened.title || r.title, url: opened.url, snippet: r.snippet, text: opened.text });
      openedCount += 1;
    } catch (err) {
      sources.push({ title: r.title, url: r.url, snippet: r.snippet, text: '', error: err.message });
    }
  }
  return { provider, query: query.trim(), results, sources };
}

async function closeBrowser() {
  if (!browserPromise) return;
  try {
    const browser = await browserPromise;
    await browser.close();
  } catch {
    /* already closed */
  }
  browserPromise = null;
}

module.exports = { openPage, searchWeb, searchAndCollect, closeBrowser, getProxyConfig, rankResults, getLaunchArgs, getBrowser, isTransientNavError };

// Chromium's sandbox only needs --no-sandbox when the process runs
// as root (containers/CI), where the sandbox cannot start at all.
// On a normal user account — including the user's Mac — the sandbox
// stays on. Previously the flag was always passed, which weakened
// the browser sandbox for every agent task for no reason.
function getLaunchArgs() {
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  return process.platform === 'linux' && isRoot ? ['--no-sandbox'] : [];
}
