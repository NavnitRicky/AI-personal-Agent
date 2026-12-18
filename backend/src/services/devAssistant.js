// Developer Assistant code assistance (Phase 6).
//
// Explain / generate / debug / review / improve / architecture /
// documentation / test cases / Git errors / deployment / database
// queries — through the provider architecture. When no provider is
// configured (or it fails), a structured, deterministic guidance
// fallback is returned and LABELLED degraded — it never presents
// fabricated code as verified. Deterministic parts (stack-trace
// parsing, git-error explanation, project analysis from real files)
// work with or without a provider.
//
// Secret safety: input is redacted (devProjects.redactSecrets)
// before it reaches the provider, and project file context is read
// through the allowlist (secret files refused there).
const { getProvider } = require('../providers');
const { describeError } = require('../providers/groqProvider');
const { storeError, cleanText } = require('./localStore');
const devProjects = require('./devProjects');
const devCommands = require('./devCommands');

const KINDS = {
  explain: 'Explain code',
  generate: 'Generate code',
  debug: 'Debug an error / stack trace',
  review: 'Review code',
  improve: 'Suggest improvements',
  architecture: 'Explain architecture',
  docs: 'Generate documentation',
  tests: 'Create test cases',
  git: 'Explain a Git error',
  deployment: 'Deployment help',
  database: 'Database query help',
  general: 'Developer help',
};

const SYSTEM = `You are the Developer Assistant inside MyPersonalAI, helping a working developer.
Rules:
- Be concrete and practical. Use fenced code blocks with a language tag for code.
- Never claim code was run, tested or verified — you cannot execute anything here. Say what the user should run to verify.
- If the input is an error/stack trace, identify the root cause first, then the fix, then how to confirm.
- If reviewing code, list real issues by severity (bug, security, performance, readability); do not invent issues that are not in the code shown.
- Keep answers focused; headings and short bullets over walls of text.
- Never ask for or repeat secrets (API keys, passwords, tokens). If the input contains one, tell the user to rotate it and use environment variables.
- File/project context, when provided, is real content from the user's registered project — ground answers in it and name files.`;

function parseStackTrace(text) {
  const lines = String(text || '').split('\n');
  const errorLine = lines.find((l) => /\b(Error|Exception|Traceback|panic|fatal)\b/.test(l)) || lines[0] || '';
  const frames = [];
  for (const line of lines) {
    const js = line.match(/at\s+(?:(.+?)\s+\()?([^()\s]+):(\d+):(\d+)\)?/);
    const py = line.match(/File "([^"]+)", line (\d+)(?:, in (\S+))?/);
    if (js) frames.push({ fn: (js[1] || '(anonymous)').trim(), file: js[2], line: +js[3] });
    else if (py) frames.push({ fn: py[3] || '', file: py[1], line: +py[2] });
    if (frames.length >= 10) break;
  }
  return { errorLine: errorLine.trim().slice(0, 500), frames };
}

const FALLBACK_GUIDANCE = {
  explain: ['Read the code top-down: inputs → transformations → outputs/side effects.', 'Name each function\'s job in one sentence; unclear names are usually where confusion lives.', 'Trace one concrete example value through the code by hand.', 'Check the imports/dependencies to see which library behaviour the code relies on.'],
  generate: ['Write the function signature and 2-3 example input/output pairs first.', 'Implement the smallest version that passes those examples, then handle edge cases (empty, null, duplicates).', 'Run it against the examples before wiring it into the app.', 'Note: no AI provider is configured, so no code was generated here — this is guidance, not generated code.'],
  debug: ['Read the FIRST line of the error: it names the failure type and message.', 'Find the topmost stack frame in YOUR code (not node_modules/library code) — that is where to look first.', 'Reproduce with the smallest input, add a log/breakpoint at that frame, and check the values of variables in the failing expression.', 'Fix the root cause, not the symptom; re-run the failing case plus nearby tests.'],
  review: ['Correctness: edge cases, null/empty handling, off-by-one, async error paths.', 'Security: input validation, injection, secrets in code, auth checks on every route.', 'Performance: N+1 queries, unbounded loops/allocations, missing pagination.', 'Readability: naming, function size, duplicated logic, dead code.'],
  improve: ['Profile/measure before optimising; fix the measured bottleneck.', 'Extract duplicated logic, name magic numbers, add types/tests around the changed area.', 'Prefer small, verified steps: change → run tests → commit.'],
  architecture: ['Map the layers: entry points → routes/controllers → services → data stores.', 'Follow one request end-to-end and note every boundary it crosses.', 'List external dependencies (APIs, DB, queues) and what happens when each is down.'],
  docs: ['Document: purpose, setup, how to run, configuration (env vars by NAME only), architecture, API surface, testing.', 'Keep examples copy-pasteable and verified; stale docs are worse than none.'],
  tests: ['Cover: happy path, empty/null input, boundary values, error paths, and one regression test per past bug.', 'Name tests by behaviour ("rejects expired token"), assert outcomes not implementation details.'],
  git: ['Run git status first — it usually names the state and the next step.', 'Never force-push shared branches; pull/rebase to integrate remote work.'],
  deployment: ['Check in order: build succeeds locally → env vars set on the host (names only in docs) → start command/port → logs of the first failing boot → health endpoint.', 'Deploy the smallest change, verify live, keep the previous version ready to roll back.'],
  database: ['Write the query against the real schema; check indexes for WHERE/JOIN columns with EXPLAIN.', 'Use parameterised queries (never string-concatenate user input), paginate list queries, and test on a copy — never experiment on production data.'],
  general: ['Break the problem into the smallest verifiable step, run it, and iterate.', 'Paste the exact error/code for a grounded answer once an AI provider is configured (GROQ_API_KEY in backend/.env).'],
};

function fallbackAnswer(kind, prompt, extra = {}) {
  const lines = [
    `**${KINDS[kind] || KINDS.general} — structured guidance (AI provider unavailable)**`,
    '',
    '_No AI provider answered, so this is deterministic guidance, not AI-generated code or a verified fix. Configure GROQ_API_KEY in backend/.env for full code assistance._',
    '',
  ];
  if (extra.stack) {
    lines.push(`Error line: \`${extra.stack.errorLine}\``);
    if (extra.stack.frames.length) {
      lines.push('', 'Top stack frames (your code first):');
      for (const f of extra.stack.frames.slice(0, 5)) lines.push(`- ${f.fn ? `${f.fn} — ` : ''}${f.file}:${f.line}`);
    }
    lines.push('');
  }
  if (extra.gitExplanation) lines.push(`Git explanation: ${extra.gitExplanation}`, '');
  if (extra.projectSummary) lines.push('From your registered project (real files):', '', extra.projectSummary, '');
  lines.push('Checklist:');
  for (const item of FALLBACK_GUIDANCE[kind] || FALLBACK_GUIDANCE.general) lines.push(`- ${item}`);
  return lines.join('\n');
}

// kind, prompt, optional project context {projectId, path}
async function codeAssist(userId, { kind = 'general', prompt = '', projectId = '', path: relPath = '', language = '' } = {}) {
  const cleanKind = KINDS[kind] ? kind : 'general';
  const text = cleanText(prompt || '', 20000, 'prompt');
  if (!text && !relPath) throw storeError('Paste the code, error, or question first.');
  let contextBlock = '';
  let projectSummary = '';
  if (projectId) {
    const analysis = devProjects.analyseProject(userId, projectId);
    projectSummary = analysis.summary;
    contextBlock += `\n\nRegistered project analysis (real files):\n${projectSummary}`;
    if (relPath) {
      const file = devProjects.readProjectFile(userId, projectId, relPath);
      contextBlock += `\n\nFile ${file.path} (${file.language}, ${file.lines} lines):\n\`\`\`${file.language}\n${devProjects.redactSecrets(file.content).slice(0, 12000)}\n\`\`\``;
    }
  }
  const stack = cleanKind === 'debug' ? parseStackTrace(text) : null;
  const gitExplanation = cleanKind === 'git' ? devCommands.explainGitError(text) : '';
  const safePrompt = devProjects.redactSecrets(text);
  const provider = getProvider();
  if (!provider.isConfigured()) {
    return {
      kind: cleanKind, degraded: true, source: 'structured-fallback',
      providerError: { kind: 'not_configured', message: 'AI provider is not configured (no API key in backend/.env).' },
      answer: fallbackAnswer(cleanKind, text, { stack, gitExplanation, projectSummary }),
      stack, gitExplanation: gitExplanation || null,
    };
  }
  try {
    const { content, model } = await provider.chat({
      messages: [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: `Task: ${KINDS[cleanKind]}${language ? ` (language: ${language})` : ''}\n\n${safePrompt}${contextBlock}${gitExplanation ? `\n\nDeterministic git-error note: ${gitExplanation}` : ''}`,
        },
      ],
      maxTokens: 1800, timeoutMs: 60000, retries: 1,
    });
    if (!content || !content.trim()) throw new Error('AI returned an empty answer.');
    return {
      kind: cleanKind, degraded: false, source: 'ai', model,
      answer: content.trim(), stack, gitExplanation: gitExplanation || null,
    };
  } catch (err) {
    return {
      kind: cleanKind, degraded: true, source: 'structured-fallback',
      providerError: describeError(err),
      answer: fallbackAnswer(cleanKind, text, { stack, gitExplanation, projectSummary }),
      stack, gitExplanation: gitExplanation || null,
    };
  }
}

// AI-proposed edit for one file: returns the proposed full content +
// the standard preview (diff + bound approval token). Without a
// provider this honestly refuses to fabricate an edit — the user can
// edit manually in the workspace, which uses the same preview flow.
async function suggestEdit(userId, projectId, { path: relPath = '', instruction = '' } = {}) {
  const text = cleanText(instruction || '', 4000, 'instruction');
  if (!text) throw storeError('Describe the change you want (for example "add input validation to the login handler").');
  const file = devProjects.readProjectFile(userId, projectId, relPath);
  const provider = getProvider();
  if (!provider.isConfigured()) {
    throw storeError('No AI provider is configured (GROQ_API_KEY in backend/.env), so no edit was generated. You can edit the file manually in the Developer workspace — the same diff + approval flow applies. Nothing was changed.', 400);
  }
  let content;
  try {
    const result = await provider.chat({
      messages: [
        {
          role: 'system',
          content: 'You edit one source file. Return ONLY the complete new file content — no explanations, no markdown fences. Preserve everything not related to the requested change. Never include secrets.',
        },
        {
          role: 'user',
          content: `File: ${file.path}\nRequested change: ${devProjects.redactSecrets(text)}\n\nCurrent content:\n${devProjects.redactSecrets(file.content)}`,
        },
      ],
      maxTokens: 4000, timeoutMs: 60000, retries: 1,
    });
    content = (result.content || '').replace(/^```[\w-]*\n?/, '').replace(/\n?```$/, '');
  } catch (err) {
    throw storeError(`The AI provider could not generate an edit (${describeError(err).message}). Nothing was changed.`, 502);
  }
  if (!content.trim()) throw storeError('The AI returned an empty edit, so nothing was proposed. Nothing was changed.', 502);
  const preview = devProjects.previewEdit(userId, projectId, { path: file.path, newContent: content });
  return { ...preview, proposedContent: content, source: 'ai', instruction: text };
}

module.exports = { codeAssist, suggestEdit, parseStackTrace, KINDS };
