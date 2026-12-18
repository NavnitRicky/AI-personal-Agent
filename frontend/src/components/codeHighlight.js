// Lightweight syntax highlighting (Phase 6) — no new dependency.
// A small regex tokenizer for JS/TS/Python/Java/C-like/SQL/shell/
// JSON/YAML-ish code. Returns [{ text, type }] tokens; rendering is
// React text nodes (never innerHTML), so code can never inject HTML.
// Types: keyword, string, comment, number, function, plain.
const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'new', 'class', 'extends', 'import', 'from',
  'export', 'default', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'typeof',
  'instanceof', 'in', 'of', 'this', 'null', 'undefined', 'true', 'false', 'void',
  'def', 'print', 'None', 'True', 'False', 'lambda', 'pass', 'with', 'as', 'raise',
  'public', 'private', 'protected', 'static', 'final', 'int', 'long', 'double',
  'boolean', 'char', 'float', 'interface', 'enum', 'package', 'implements',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'JOIN', 'GROUP', 'ORDER',
  'BY', 'LIMIT', 'CREATE', 'TABLE', 'DROP', 'INTO', 'VALUES', 'SET',
  'echo', 'cd', 'git', 'npm', 'node',
]);

const TOKEN_RE = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)(\s*\()?/g;

export function highlightCode(code) {
  const text = String(code || '');
  const tokens = [];
  let last = 0;
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(text)) !== null) {
    if (m.index > last) tokens.push({ text: text.slice(last, m.index), type: 'plain' });
    if (m[1]) tokens.push({ text: m[1], type: 'comment' });
    else if (m[2]) tokens.push({ text: m[2], type: 'string' });
    else if (m[3]) tokens.push({ text: m[3], type: 'number' });
    else if (m[4]) {
      const type = KEYWORDS.has(m[4]) ? 'keyword' : m[5] ? 'function' : 'plain';
      tokens.push({ text: m[4], type });
      if (m[5]) tokens.push({ text: m[5], type: 'plain' });
    }
    last = m.index + m[0].length;
    if (m[0].length === 0) TOKEN_RE.lastIndex += 1;
  }
  if (last < text.length) tokens.push({ text: text.slice(last), type: 'plain' });
  return tokens;
}

// Classify one unified-diff line for the diff viewer.
export function diffLineType(line) {
  if (line.startsWith('+++') || line.startsWith('---')) return 'header';
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'remove';
  return 'context';
}
