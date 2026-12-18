// Shared Markdown renderer for assistant text (chat replies, agent
// results, voice screen). Renders headings, lists (incl. nested),
// tables, code blocks, inline code, links, blockquotes and rules as
// real HTML — never raw Markdown symbols. Single newlines become line
// breaks (ChatGPT-style). Raw HTML in the source is ignored, so stray
// tags never show up as literal text. A <br> left over from an older
// summary becomes a space, so old tables stay intact.
import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { highlightCode } from './codeHighlight.js';

// Plain text of a React node tree (for copying a code block).
function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

// Fenced code block with a language label and a Copy button.
function CodeBlock({ children }) {
  const [copied, setCopied] = useState(false);
  const codeEl = Array.isArray(children) ? children[0] : children;
  const langMatch = /language-([\w-]+)/.exec(codeEl?.props?.className || '');
  const language = langMatch ? langMatch[1] : 'code';
  const copy = async () => {
    const text = textOf(children);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="code-block">
      <div className="code-block-header">
        <span>{language}</span>
        <button type="button" onClick={copy} aria-label="Copy code">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre><code>{highlightCode(textOf(children)).map((tok, i) => (
        <span key={i} className={`tok-${tok.type}`}>{tok.text}</span>
      ))}</code></pre>
    </div>
  );
}

export default function MarkdownText({ text }) {
  // A <br> left over from an older summary becomes a space: inside a
  // table cell it keeps the row intact, in a paragraph it just joins
  // the lines. New summaries never contain <br> at all.
  const clean = (text || '').replace(/<br\s*\/?>/gi, ' ');
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={{
          a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          pre: ({ node, ...props }) => <CodeBlock {...props} />,
        }}
      >
        {clean}
      </ReactMarkdown>
    </div>
  );
}
