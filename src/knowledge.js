"use strict";
const kb = require("../data/knowledge-base.json");

const CATEGORIES = [...new Set(kb.map((a) => a.category))];
const STOP = new Set(["the", "a", "an", "and", "or", "to", "of", "in", "on", "is", "it", "my", "i", "me", "for", "with", "that", "this", "when", "keeps", "app", "not", "are", "was", "be", "do", "does", "can", "cant", "how", "why", "what"]);

// A single stray word match scores 2; require a real keyword or title hit.
const MIN_SCORE = 3;
function stem(w) { return w.replace(/(ing|ed|es|s)$/, ""); }
function tokens(text) {
  return String(text || "").toLowerCase().split(/[^a-z0-9'-]+/).filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
}

function scoreArticle(article, qTokens, qText) {
  let score = 0; const matched = new Set();
  const kw = article.keywords.map((k) => k.toLowerCase());
  for (const k of kw) if (qText.includes(k)) { score += 4; matched.add(k); }
  const title = new Set(tokens(article.title));
  const body = new Set(tokens(article.summary + " " + article.steps.join(" ")));
  const kwTokens = new Set(kw.flatMap(tokens));
  for (const t of qTokens) {
    if (kwTokens.has(t)) { score += 2; matched.add(t); }
    if (title.has(t)) { score += 2; matched.add(t); }
    if (body.has(t)) { score += 0.5; }
  }
  return { score, matched: [...matched] };
}

function search(query, { category, limit = 3 } = {}) {
  const qText = String(query || "").toLowerCase();
  const qTokens = tokens(qText);
  return kb
    .filter((a) => !category || a.category === category)
    .map((a) => ({ a, ...scoreArticle(a, qTokens, qText) }))
    .filter((r) => r.score >= MIN_SCORE)
    .sort((x, y) => y.score - x.score)
    .slice(0, limit)
    .map((r) => ({ id: r.a.id, category: r.a.category, title: r.a.title, relevance: Math.round(r.score * 10) / 10, match_strength: r.score >= 8 ? "strong" : r.score >= 5 ? "moderate" : "weak",
      matched_terms: r.matched.slice(0, 6), summary: r.a.summary, safe_steps: r.a.steps,
      information_to_collect: r.a.collect, escalate_when: r.a.escalate_when }));
}

module.exports = { kb, CATEGORIES, search, tokens };
