// Duplicate / contradiction detection for memory candidates.
//
// Pure functions over plain memory objects — no Supabase, no provider,
// fully unit-testable. Used before a candidate is proposed so that:
// - a DUPLICATE (same thing, same value) is never proposed again;
// - a CONTRADICTION (same thing, different value — "meeting at 10"
//   vs "meeting at 11") is surfaced to the user to decide, never
//   silently dropped and never silently overwriting the approved one.
const { tokenize, tokensMatch } = require('./memoryRetrieval');

const GENERIC_KEY_WORDS = new Set([
  'preferred', 'favourite', 'favorite', 'usual', 'usually', 'normal', 'regular', 'general', 'personal',
]);

function overlapCount(aTokens, bTokens, ignoreGeneric = false) {
  let n = 0;
  for (const t of new Set(aTokens)) {
    if (ignoreGeneric && GENERIC_KEY_WORDS.has(t)) continue;
    if (bTokens.some((b) => tokensMatch(t, b))) n += 1;
  }
  return n;
}

// How similar two values are: 0..1 token overlap (Jaccard-ish).
function valueSimilarity(a, b) {
  const at = new Set(tokenize(a));
  const bt = new Set(tokenize(b));
  if (!at.size || !bt.size) return 0;
  const shared = overlapCount([...at], [...bt]);
  return shared / Math.max(at.size, bt.size);
}

function numbersIn(text) {
  return (String(text || '').match(/\d+(?:[.:]\d+)?/g) || []).sort();
}

// Same subject? Same key, or strong key-word overlap.
function sameSubject(candidate, existing) {
  if (candidate.memory_key.toLowerCase() === existing.memory_key.toLowerCase()) return true;
  const ck = tokenize(candidate.memory_key);
  const ek = tokenize(existing.memory_key);
  const keyOverlap = overlapCount(ck, ek, true);
  return keyOverlap >= 2 || (keyOverlap >= 1 && ck.length <= 2 && ek.length <= 2);
}

// Classify a candidate against existing memories (rejected ignored).
// Returns { type: 'duplicate'|'contradiction'|'new', existing, reason }
function classifyCandidate(candidate, existingList) {
  let contradiction = null;
  for (const m of existingList || []) {
    if (m.status === 'rejected') continue;
    if (!sameSubject(candidate, m)) continue;
    const sim = valueSimilarity(candidate.memory_value, m.memory_value);
    const candNums = numbersIn(candidate.memory_value);
    const existNums = numbersIn(m.memory_value);
    const numbersDiffer =
      candNums.length > 0 && existNums.length > 0 && candNums.join(',') !== existNums.join(',');
    if (sim >= 0.6 && !numbersDiffer) {
      return { type: 'duplicate', existing: m, reason: 'Same subject and same value as an existing memory.' };
    }
    // Same subject, clearly different value (low similarity, or the
    // numbers/times changed) — a contradiction only counts against
    // an APPROVED memory; a pending one is just another proposal.
    if (m.status === 'approved' && (sim < 0.6 || numbersDiffer)) {
      contradiction = {
        type: 'contradiction',
        existing: m,
        reason: numbersDiffer
          ? 'Same subject, but the number/time changed.'
          : 'Same subject, but a different value than the approved memory.',
      };
    } else if (sim >= 0.4 && !numbersDiffer) {
      return { type: 'duplicate', existing: m, reason: 'Very similar to an existing memory.' };
    }
  }
  return contradiction || { type: 'new', existing: null, reason: '' };
}

module.exports = { classifyCandidate, valueSimilarity, sameSubject, numbersIn };
