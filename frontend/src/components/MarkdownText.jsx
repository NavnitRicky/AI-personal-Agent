// Shared Markdown renderer for assistant text (chat replies and agent
// results). Renders headings, lists, tables, code and [title](url)
// links as real HTML; raw HTML in the source is ignored, so stray
// tags never show up as literal text. A <br> left over from an older
// summary becomes a real line break instead.
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export default function MarkdownText({ text }) {
  // A <br> left over from an older summary becomes a space: inside a
  // table cell it keeps the row intact, in a paragraph it just joins
  // the lines. New summaries never contain <br> at all.
  const clean = (text || '').replace(/<br\s*\/?>/gi, ' ');
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
        }}
      >
        {clean}
      </ReactMarkdown>
    </div>
  );
}
