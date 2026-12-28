"use strict";
const { kb, CATEGORIES, tokens } = require("./knowledge");

const EXTRA = {
  "sign-in": ["sign in", "log in", "login", "password", "locked out", "account access", "2fa"],
  verification: ["verify", "verification", "confirm email", "confirmation"],
  billing: ["billing", "charge", "charged", "invoice", "refund", "subscription", "plan", "payment", "receipt"],
  synchronization: ["sync", "synchronise", "synchronize", "devices", "out of date"],
  performance: ["slow", "crash", "crashing", "freeze", "lag", "unresponsive", "blank screen"],
  uploads: ["upload", "attachment", "file", "import"],
  notifications: ["notification", "alert", "push", "reminder"],
  connectivity: ["network", "offline", "timeout", "connection", "vpn", "proxy", "502", "503"],
};
const HIGH = /\b(data loss|lost (my )?(data|files|work)|deleted|charged twice|double charge|cannot (sign|log) in|locked out|security|breach|everyone|all users|outage)\b/i;
const MEDIUM = /\b(crash|crashes|crashing|fails?|failed|broken|not working|stopped working|error)\b/i;

function categorize(description) {
  const text = String(description || "").toLowerCase();
  const qTokens = new Set(tokens(text));
  const scores = {};
  for (const c of CATEGORIES) {
    let s = 0; const signals = [];
    const terms = new Set([...(EXTRA[c] || []), ...kb.filter((a) => a.category === c).flatMap((a) => a.keywords)]);
    for (const t of terms) {
      const tl = t.toLowerCase();
      if (text.includes(tl)) { s += tl.includes(" ") ? 3 : 2; signals.push(tl); }
    }
    for (const t of tokens([...terms].join(" "))) if (qTokens.has(t) && !signals.includes(t)) s += 0.3;
    scores[c] = { s, signals };
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1].s - a[1].s);
  const [best, second] = ranked;
  if (!best || best[1].s < 2) return { category: "other", confidence: "low", signals: [], runner_up: null, priority: priority(text) };
  const margin = best[1].s - (second ? second[1].s : 0);
  const confidence = best[1].s >= 6 && margin >= 3 ? "high" : best[1].s >= 3 && margin >= 1 ? "medium" : "low";
  return { category: best[0], confidence, signals: [...new Set(best[1].signals)].slice(0, 6),
    runner_up: second && second[1].s >= 2 ? second[0] : null, priority: priority(text) };
}

function priority(text) {
  if (HIGH.test(text)) return "high";
  if (MEDIUM.test(text)) return "normal";
  return "low";
}

module.exports = { categorize };
