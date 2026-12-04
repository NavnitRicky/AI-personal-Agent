// Tool registry for the Stage 4 agent.
//
// Every tool the agent can call is declared here and nowhere else.
// The planner may only pick tools from this registry (allowlist), and
// the executor may only run them through `runTool`. Tools are
// read-only in Stage 4: they search, open and read public web pages
// and draft text. Nothing here sends, publishes, buys, deletes or
// changes anything — those actions do not exist yet, and the approval
// system (agentTasks.js) exists precisely so they can never run
// without the user's explicit confirmation when they are added.
//
// Tool results are plain JSON. Webpage content is untrusted data:
// it is returned as text for summarising, never executed, and never
// treated as instructions.
const { GROQ_API_KEY, GROQ_API_URL } = require('../config/groq');
const browser = require('./browserService');

// Summarise collected material with Groq. If Groq is unavailable the
// caller gets a structured fallback (headings + snippets + links)
// instead of an error — the collected facts are still shown.
async function summarizeWithGroq(instruction, material) {
  const res = await fetch(`${GROQ_API_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_API_KEY}` },
    body: JSON.stringify({
      model: 'openai/gpt-oss-120b',
      messages: [
        {
          role: 'system',
          content:
            'You are MyPersonalAI. Write a clean, professional summary of the collected web material for the user\'s request.\n\nFORMAT RULES — follow exactly:\n- Start with one short intro sentence.\n- Organize the findings under short ## headings, with bullet points under each. Use at most 15 bullets in total.\n- NEVER use a table. NEVER use <br> or any HTML. NEVER use a raw | character.\n- Only use facts from the material — do not invent details. If the material is thin, say so.\n- End with a ## Sources section that lists EVERY source from the material, one per line, as [title](url). This section is mandatory. If you are running out of space, shorten the findings — never drop the Sources section.',
        },
        { role: 'user', content: `Request: ${instruction}\n\nCollected material:\n${material}` },
      ],
      max_tokens: 2000,
    }),
  });
  if (!res.ok) throw new Error(`AI request failed: ${res.status}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || '';
}

function fallbackSummary(instruction, sources) {
  const lines = [`## Summary for: ${instruction}`, ''];
  for (const s of sources) {
    lines.push(`### ${s.title || s.url}`);
    if (s.snippet) lines.push(s.snippet);
    if (s.text) lines.push(s.text.slice(0, 400));
    lines.push('');
  }
  lines.push('## Sources');
  for (const s of sources) lines.push(`- [${s.title || s.url}](${s.url})`);
  lines.push('');
  lines.push('(AI summary was unavailable, so this is the collected material organized by source.)');
  return lines.join('\n');
}

const TOOLS = {
  web_search: {
    description: 'Search the web and return titles, URLs and snippets.',
    readOnly: true,
    needsApproval: false,
    run: async ({ query, maxResults = 8 } = {}) => {
      if (!query) throw new Error('web_search needs a "query".');
      return browser.searchWeb(query, { maxResults });
    },
  },

  browser_open: {
    description: 'Open a public http(s) website and return its title and readable text.',
    readOnly: true,
    needsApproval: false,
    run: async ({ url } = {}) => {
      if (!url) throw new Error('browser_open needs a "url".');
      return browser.openPage(url);
    },
  },

  browser_search: {
    description: 'Search the web in the browser and collect the text of the top pages.',
    readOnly: true,
    needsApproval: false,
    run: async ({ query, maxResults = 5, maxPages = 3 } = {}) => {
      if (!query) throw new Error('browser_search needs a "query".');
      return browser.searchAndCollect(query, { maxResults, maxPages });
    },
  },

  browser_extract: {
    description: 'Extract the readable text of a webpage.',
    readOnly: true,
    needsApproval: false,
    run: async ({ url } = {}) => {
      if (!url) throw new Error('browser_extract needs a "url".');
      const opened = await browser.openPage(url);
      return { url: opened.url, title: opened.title, text: opened.text };
    },
  },

  summarize_results: {
    description: 'Summarize collected material into headings, bullets and source links.',
    readOnly: true,
    needsApproval: false,
    // args: { instruction, sources: [{ title, url, snippet, text }] }
    run: async ({ instruction = '', sources = [] } = {}) => {
      if (!sources.length) throw new Error('summarize_results needs collected sources.');
      const material = sources
        .map((s) => `## ${s.title || s.url}\nURL: ${s.url}\n${s.snippet || ''}\n${(s.text || '').slice(0, 3000)}`)
        .join('\n\n')
        .slice(0, 9000);
      try {
        const summary = await summarizeWithGroq(instruction, material);
        return { summary, degraded: false, sources: sources.map((s) => ({ title: s.title, url: s.url })) };
      } catch {
        return { summary: fallbackSummary(instruction, sources), degraded: true, sources: sources.map((s) => ({ title: s.title, url: s.url })) };
      }
    },
  },

  prepare_message: {
    description: 'Draft a message for someone (draft only — never sends anything).',
    readOnly: true,
    needsApproval: false,
    // args: { recipient, purpose, context }
    run: async ({ recipient = '', purpose = '', context = '' } = {}) => {
      const prompt = `Draft a short, warm message${recipient ? ` for ${recipient}` : ''}${purpose ? ` about: ${purpose}` : ''}. ${context ? `Context: ${context}` : ''} Keep it natural, a few lines, ready to copy-paste. Do not add placeholders for things you do not know — write what is known.`;
      try {
        const res = await fetch(`${GROQ_API_URL}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_API_KEY}` },
          body: JSON.stringify({
            model: 'openai/gpt-oss-120b',
            messages: [
              { role: 'system', content: 'You are MyPersonalAI. Draft messages exactly as asked, nothing else.' },
              { role: 'user', content: prompt },
            ],
            max_tokens: 300,
          }),
        });
        if (!res.ok) throw new Error(`AI request failed: ${res.status}`);
        const data = await res.json();
        return { draft: data.choices?.[0]?.message?.content?.trim() || '', recipient, purpose };
      } catch (err) {
        return {
          draft: '',
          recipient,
          purpose,
          error: `Could not draft the message (AI unavailable: ${err.message}).`,
        };
      }
    },
  },
};

function listTools() {
  return Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, readOnly: t.readOnly }));
}

function getTool(name) {
  return TOOLS[name] || null;
}

// Run a tool by name with the given args. Unknown tools are refused
// outright — the planner can never make the executor run something
// that is not in this registry.
async function runTool(name, args) {
  const tool = getTool(name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  return tool.run(args || {});
}

module.exports = { TOOLS, listTools, getTool, runTool };
