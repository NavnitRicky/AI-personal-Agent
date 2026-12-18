// AI generation helpers for Instagram / YouTube (Phase 5):
// captions, hashtags, content ideas, comment/reply DRAFTS, and
// YouTube titles/descriptions/tags/hashtags/pinned-comment drafts.
//
// Everything here is draft text only — nothing is posted, published
// or uploaded from this module. Generation goes through the provider
// architecture (providers/index.js); when the provider is not
// configured or fails, a deterministic template fallback is returned
// and LABELLED as such (degraded:true + providerError) — the same
// honesty pattern as summarize_results / emailAssistant. The fallback
// never invents metrics, links or claims about the account; it only
// rephrases the topic the user supplied.
const { getProvider } = require('../providers');
const { describeError } = require('../providers/groqProvider');
const { storeError, cleanText } = require('./localStore');

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'with', 'my', 'our', 'your', 'this', 'that',
  'how', 'what', 'why', 'when', 'from', 'into', 'about', 'video', 'post', 'reel',
  'instagram', 'youtube', 'new', 'latest', 'best', 'top', 'using', 'use', 'make',
]);

function keywords(text, max = 12) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return [...new Set(words)].slice(0, max);
}

// Deterministic hashtags from the topic words (always available,
// no AI needed). Camel-cased multiword combos included.
function fallbackHashtags(topic, count = 10) {
  const words = keywords(topic, 8);
  const tags = words.map((w) => `#${w}`);
  if (words.length >= 2) tags.push(`#${words[0]}${words[1][0].toUpperCase()}${words[1].slice(1)}`);
  if (words.length >= 3) tags.push(`#${words.slice(0, 3).map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('')}`);
  return [...new Set(tags)].slice(0, Math.min(Math.max(count, 1), 30));
}

async function generate(system, user, maxTokens = 600) {
  const provider = getProvider();
  if (!provider.isConfigured()) {
    const err = new Error('AI provider is not configured (no API key in backend/.env).');
    err.providerKind = 'not_configured';
    throw err;
  }
  const { content, model } = await provider.chat({
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    maxTokens,
    timeoutMs: 45000,
    retries: 1,
  });
  if (!content || !content.trim()) throw new Error('AI returned an empty result.');
  return { text: content.trim(), model };
}

// Wrap a generation: on provider failure return the labelled
// template fallback instead of throwing, so the UI/agent still gets
// usable draft text AND knows it was not AI-generated.
async function withFallback(system, user, fallbackText, maxTokens) {
  try {
    const { text, model } = await generate(system, user, maxTokens);
    return { text, source: 'ai', degraded: false, model, providerError: null };
  } catch (err) {
    return {
      text: fallbackText,
      source: 'template-fallback',
      degraded: true,
      model: null,
      providerError: describeError(err),
    };
  }
}

function requireTopic(topic, label = 'topic') {
  const clean = cleanText(topic || '', 1000, label);
  if (!clean) throw storeError(`Tell me the ${label} first — generation needs something real to work from.`);
  return clean;
}

async function generateCaption({ topic, tone = '', audience = '' } = {}) {
  const t = requireTopic(topic);
  const hashtags = fallbackHashtags(t);
  const fallback = `${t}\n\n${hashtags.join(' ')}`;
  const result = await withFallback(
    'You write Instagram captions. Return ONLY the caption text (hook line, 2-4 short lines, a question or call to action, then hashtags on the last line). Never invent facts, numbers, links, prices or claims that were not given to you.',
    `Topic: ${t}${tone ? `\nTone: ${tone}` : ''}${audience ? `\nAudience: ${audience}` : ''}`,
    fallback,
    400
  );
  return { caption: result.text, hashtags, ...result, text: undefined };
}

async function generateHashtags({ topic, count = 15 } = {}) {
  const t = requireTopic(topic);
  const fallback = fallbackHashtags(t, count);
  const result = await withFallback(
    'You suggest Instagram/YouTube hashtags. Return ONLY space-separated hashtags, no explanations, no numbering. Never invent brand names or claims.',
    `Topic: ${t}\nCount: ${Math.min(Math.max(parseInt(count, 10) || 15, 1), 30)}`,
    fallback.join(' '),
    300
  );
  const found = [...new Set((result.text.match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.toLowerCase()))];
  return {
    hashtags: (found.length ? found : fallback).slice(0, 30),
    source: found.length ? result.source : 'template-fallback',
    degraded: result.degraded || !found.length,
    providerError: result.providerError,
  };
}

async function generateContentIdeas({ topic, platform = 'instagram', count = 5 } = {}) {
  const t = requireTopic(topic, 'niche or topic');
  const n = Math.min(Math.max(parseInt(count, 10) || 5, 1), 10);
  const fallback = Array.from({ length: n }, (_, i) =>
    `${i + 1}. ${['A quick how-to', 'A common mistake to avoid', 'Behind the scenes', 'A before/after or comparison', 'Answering a frequent question'][i % 5]} about ${t} — hook in the first line, one clear takeaway, end with a question.`
  ).join('\n');
  const result = await withFallback(
    `You brainstorm ${platform === 'youtube' ? 'YouTube video' : 'Instagram post/reel'} ideas. Return a numbered list; each idea: a hook title plus one line on what to show/say. Never invent statistics or promise results.`,
    `Niche/topic: ${t}\nIdeas wanted: ${n}`,
    fallback,
    700
  );
  return { ideas: result.text, ...result, text: undefined };
}

// Draft a comment or a reply to a comment. DRAFT ONLY: posting a
// comment needs the API + approval path (instagram.postComment);
// this function never posts.
async function draftComment({ context, tone = 'friendly' } = {}) {
  const c = requireTopic(context, 'comment or post context');
  const fallback = 'Thanks for sharing this — really helpful. Appreciate you posting it!';
  const result = await withFallback(
    'You draft short, genuine social-media comments/replies. Return ONLY the comment text, 1-3 sentences. No spam, no links, no self-promotion, no invented facts.',
    `Context: ${c}\nTone: ${tone}`,
    fallback,
    200
  );
  return { draft: result.text, ...result, text: undefined };
}

// YouTube metadata pack: titles, description, tags, hashtags and a
// pinned-comment draft. When `video` (real API data) is supplied it
// grounds the generation in that video's actual title/description.
async function generateYouTubeMetadata({ topic, video = null, audience = '' } = {}) {
  const t = requireTopic(topic || video?.title || '', 'video topic');
  const hashtags = fallbackHashtags(t, 8);
  const tags = keywords(t, 12);
  const fallback = [
    `TITLE OPTIONS:\n1. ${t}\n2. ${t} — Explained Simply\n3. Everything You Need to Know: ${t}`,
    `DESCRIPTION:\n${t}\n\nIn this video we cover ${t} step by step.\n\n${hashtags.join(' ')}`,
    `TAGS: ${tags.join(', ')}`,
    `HASHTAGS: ${hashtags.join(' ')}`,
    `PINNED COMMENT: Thanks for watching! What part of ${t} should I cover next?`,
  ].join('\n\n');
  const videoContext = video
    ? `\nExisting video title: ${video.title || ''}\nExisting description: ${(video.description || '').slice(0, 800)}`
    : '';
  const result = await withFallback(
    'You write YouTube metadata. Return exactly these sections: "TITLE OPTIONS:" (3 numbered titles, max 100 chars each), "DESCRIPTION:" (hook, what the video covers, chapters placeholder only if asked, hashtags last line), "TAGS:" (comma-separated), "HASHTAGS:" (space-separated), "PINNED COMMENT:" (one engaging question). Never invent facts, timestamps, links or results not given to you.',
    `Video topic: ${t}${audience ? `\nAudience: ${audience}` : ''}${videoContext}`,
    fallback,
    900
  );
  return { metadata: result.text, hashtags, tags, ...result, text: undefined };
}

module.exports = {
  generateCaption,
  generateHashtags,
  generateContentIdeas,
  draftComment,
  generateYouTubeMetadata,
  fallbackHashtags,
  keywords,
};
