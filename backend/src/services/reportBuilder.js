// Structured research reports from collected sources.
//
// Pure functions (no network, no provider) so they are unit-testable.
// The AI summary remains the primary narrative; this builder provides
// the deterministic structure around it — multi-source comparison
// facts that must not depend on the model remembering them: how many
// sources, which domains, what failed to load, and the source list.

function domainOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// Dedupe by URL (first wins), drop entries without a URL.
function dedupeSources(sources) {
  const seen = new Set();
  const out = [];
  for (const s of sources || []) {
    if (!s || !s.url || seen.has(s.url)) continue;
    seen.add(s.url);
    out.push(s);
  }
  return out;
}

// Comparison facts across sources: domains covered, sources with
// full text vs snippet only, failures. Honest counts from the actual
// collected material — no invented agreement/disagreement claims.
function compareSources(sources) {
  const list = dedupeSources(sources);
  const domains = [...new Set(list.map((s) => domainOf(s.url)).filter(Boolean))];
  return {
    total: list.length,
    domains,
    withText: list.filter((s) => s.text && s.text.trim()).length,
    snippetOnly: list.filter((s) => !(s.text && s.text.trim()) && !s.error).length,
    failed: list.filter((s) => s.error),
  };
}

// Fallback report when the AI summary is unavailable: structured
// markdown with per-source sections, a comparison header and a
// Sources list. Used instead of a raw dump.
function buildFallbackReport(instruction, sources, reason = '') {
  const list = dedupeSources(sources);
  const cmp = compareSources(list);
  const lines = [`## Research report: ${instruction}`, ''];
  lines.push(
    `Collected ${cmp.total} source${cmp.total === 1 ? '' : 's'} from ${cmp.domains.length} site${cmp.domains.length === 1 ? '' : 's'}` +
      (cmp.domains.length ? ` (${cmp.domains.join(', ')})` : '') +
      `. ${cmp.withText} opened in full, ${cmp.snippetOnly} snippet only` +
      (cmp.failed.length ? `, ${cmp.failed.length} could not be opened` : '') +
      '.',
    ''
  );
  for (const s of list) {
    lines.push(`### ${s.title || s.url}`);
    if (s.error) lines.push(`Could not open this page: ${s.error}`);
    if (s.snippet) lines.push(s.snippet);
    if (s.text) lines.push(s.text.slice(0, 600));
    lines.push('');
  }
  lines.push('## Sources');
  for (const s of list) lines.push(`- [${s.title || s.url}](${s.url})`);
  lines.push('');
  lines.push(
    `(AI summary was unavailable${reason ? ` — ${reason}` : ''}, so this is the collected material organized by source.)`
  );
  return lines.join('\n');
}

module.exports = { domainOf, dedupeSources, compareSources, buildFallbackReport };
