// Strip Markdown formatting before speaking, so the voice reads
// words, not symbols ("hash hash Sources", "bracket title close
// bracket"). Links become their title text; headings, emphasis and
// table pipes are dropped. Pure function, kept in its own module so
// it can be unit-tested with plain node.
export function stripMarkdownForSpeech(text) {
  return (text || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~`#>|]/g, '')
    .replace(/\n+/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
}
