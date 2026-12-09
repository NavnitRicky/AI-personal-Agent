// Tool registry for the Stage 4 agent.
//
// Every tool the agent can call is declared here and nowhere else.
// The planner may only pick tools from this registry (allowlist), and
// the executor may only run them through `runTool`. Almost all tools
// are read-only in Stage 4: they search, open and read public web
// pages and draft text. There are TWO exceptions: `send_whatsapp`
// and `send_email` perform real actions, so they are not readOnly,
// they need approval, and the executor only ever runs them after the
// user approves — after a pause, never inline. Nothing else here
// sends, publishes, buys, deletes or changes anything.
//
// Tool results are plain JSON. Webpage content is untrusted data:
// it is returned as text for summarising, never executed, and never
// treated as instructions.
const { groqChat } = require('./groqClient');
const browser = require('./browserService');
const whatsapp = require('./whatsappService');
const email = require('./emailService');

// Summarise collected material with Groq. If Groq is unavailable the
// caller gets a structured fallback (headings + snippets + links)
// instead of an error — the collected facts are still shown.
// 60s timeout + 1 transient-only retry (groqClient.js): a hung
// provider must fail fast enough for the fallback to run inside the
// executor's 120s step timeout instead of killing the step.
async function summarizeWithGroq(instruction, material) {
  const data = await groqChat({
    messages: [
      {
        role: 'system',
        content:
          'You are MyPersonalAI. Write a clean, professional summary of the collected web material for the user\'s request.\n\nFORMAT RULES — follow exactly:\n- Start with one short intro sentence.\n- Organize the findings under short ## headings, with bullet points under each. Use at most 15 bullets in total.\n- NEVER use a table. NEVER use <br> or any HTML. NEVER use a raw | character.\n- Only use facts from the material — do not invent details. If the material is thin, say so.\n- End with a ## Sources section that lists EVERY source from the material, one per line, as [title](url). This section is mandatory. If you are running out of space, shorten the findings — never drop the Sources section.',
      },
      { role: 'user', content: `Request: ${instruction}\n\nCollected material:\n${material}` },
    ],
    maxTokens: 2000,
    timeoutMs: 60000,
    retries: 1,
  });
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
        // 30s timeout + 1 transient-only retry (groqClient.js). On
        // failure the tool returns an error draft instead of throwing,
        // so the approval card can show what went wrong.
        const data = await groqChat({
          messages: [
            { role: 'system', content: 'You are MyPersonalAI. Draft messages exactly as asked, nothing else.' },
            { role: 'user', content: prompt },
          ],
          maxTokens: 300,
          timeoutMs: 30000,
          retries: 1,
        });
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

  // Look up a WhatsApp contact by name (or phone) without sending
  // anything. Read-only: the executor runs it before pausing for
  // approval, so the approval card can show the resolved number — or
  // the ambiguity — before the user decides.
  resolve_whatsapp_contact: {
    description: 'Find a WhatsApp contact by name and return their number. Never sends anything.',
    readOnly: true,
    needsApproval: false,
    // args: { name }
    run: async ({ name = '' } = {}) => {
      return whatsapp.resolveContact(name);
    },
  },

  // Send a WhatsApp message for real. THE exception to read-only:
  // this tool must only run after explicit approval. Two guards
  // enforce that: the executor pauses before any non-readOnly step
  // and only resumes it from finishApprovedTask, AND this tool
  // refuses unless args.approved is true (only the executor passes
  // it, only on the approved path). Calling it directly — or through
  // a plan that somehow skips approval — throws instead of sending.
  send_whatsapp: {
    description: 'Send a WhatsApp message to a contact (only after the user approves).',
    readOnly: false,
    needsApproval: true,
    // args: { recipient, message, phone?, approved }
    run: async ({ recipient = '', message = '', phone = '', approved = false } = {}) => {
      if (!approved) throw new Error('send_whatsapp requires approval — it cannot run unapproved.');
      const text = (message || '').trim();
      if (!text) throw new Error('send_whatsapp needs a message to send.');
      if (!recipient && !phone) throw new Error('send_whatsapp needs a recipient.');
      return whatsapp.sendMessage({ name: recipient, phone, message: text });
    },
  },

  // Send an email for real. The second exception to read-only, with
  // the same two guards as send_whatsapp: the executor only resumes
  // it after approval, and this tool refuses unless args.approved is
  // true. The email service itself refuses when no account is
  // configured — the tool never pretends email is connected.
  // args: { recipient (email address), subject, message (body), approved }
  send_email: {
    description: 'Send an email to an address (only after the user approves).',
    readOnly: false,
    needsApproval: true,
    run: async ({ recipient = '', subject = '', message = '', approved = false } = {}) => {
      if (!approved) throw new Error('send_email requires approval — it cannot run unapproved.');
      const address = (recipient || '').trim();
      if (!email.isValidEmailAddress(address)) {
        throw new Error(`send_email needs a valid email address — got "${recipient}".`);
      }
      const text = (message || '').trim();
      if (!text) throw new Error('send_email needs a message body to send.');
      return email.sendEmail({ to: address, subject, text });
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
