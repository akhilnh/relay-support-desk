"use strict";
// Privacy safeguard: best-effort detection of secrets before anything is structured or stored.
// It is pattern based. It reduces risk; it is NOT complete protection (see README "Limitations").
// Values are never echoed back; only the category of the finding is reported.

const BENIGN_WORDS = new Set(["incorrect", "wrong", "invalid", "rejected", "not", "correct", "expired", "required",
  "too", "accepted", "reset", "failed", "empty", "missing", "error", "doesn't", "does", "won't", "is", "was", "field",
  "page", "link", "email", "form", "screen", "change", "changed", "manager", "prompt", "box", "input", "never", "keeps",
  "and", "but", "so", "to", "for", "on", "in", "the", "a", "my", "it", "that", "which", "has", "have", "had", "when", "after", "before"]);

// Remove characters used to hide digits or words, and fold look-alike forms (e.g. full-width digits).
function normalize(text) {
  return String(text).normalize("NFKC").replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, "");
}

function luhn(digits) {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

// Known card brand prefixes and lengths. Requiring a brand AND a valid Luhn sum keeps
// ordinary long numbers such as invoice or order numbers from being flagged.
function looksLikeCard(d) {
  const n = d.length;
  if (!luhn(d)) return false;
  if (/^4/.test(d)) return n === 13 || n === 16 || n === 19;
  if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(d)) return n === 16;
  if (/^3[47]/.test(d)) return n === 15;
  if (/^(6011|65|64[4-9])/.test(d)) return n >= 16 && n <= 19;
  if (/^35(2[89]|[3-8])/.test(d)) return n >= 16 && n <= 19;
  if (/^(30[0-5]|36|38|39)/.test(d)) return n >= 14 && n <= 19;
  if (/^62/.test(d)) return n >= 16 && n <= 19;
  return false;
}

const RULES = [
  { type: "password", re: /\b(?:password|passwd|passphrase|pwd|pw)\s*(?:is|was|=|:)\s*["']?([^\s"']+)/gi,
    ok: (m) => BENIGN_WORDS.has(m[1].toLowerCase().replace(/[.,;!]+$/, "")) },
  // "password hunter2 ..." with no "is": only when the value looks like a secret (has a digit or symbol)
  { type: "password", re: /\b(?:password|passwd|passphrase|pwd|pw)\s+["']?(?=[^\s"']*[\d!@#$%^&*])([^\s"']{4,})/gi },
  { type: "authentication code", re: /\b(?:otp|2fa|mfa|verification code|authentication code|auth code|security code|one[- ]time (?:code|password)|sign[- ]in code|login code|my code)\s*(?:is|was|=|:)?\s*(\d{4,8})\b/gi },
  { type: "authentication code", re: /(?<!error )(?<!status )(?<!http )(?<!exit )\b(?:code|passcode|pin|otp)\s*(?:is|was|=|:)?\s*(\d{4,8})\b/gi },
  { type: "card security code", re: /\b(?:cvv2?|cvc2?|cid|card verification (?:value|code)|card security code)\s*(?:is|was|=|:)?\s*\d{3,4}\b/gi },
  { type: "recovery phrase", re: /\b(?:recovery|seed|secret|backup)\s*(?:phrase|words)\s*(?:is|are|was|=|:)\s*(\S+(?:\s+\S+){2,})/gi },
  { type: "API key", re: /\b(?:sk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/g },
  { type: "API key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { type: "API key", re: /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/g },
  { type: "API key", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { type: "API key", re: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { type: "API key", re: /\bapi[_ -]?key\s*(?:is|was|=|:)\s*["']?(?=\S*\d)([A-Za-z0-9._~+\/-]{8,})/gi },
  { type: "access token", re: /\bbearer\s+[A-Za-z0-9._~+\/-]{16,}=*/gi },
  { type: "access token", re: /\bauthorization\s*[:=]\s*\S+\s+[A-Za-z0-9._~+\/=-]{8,}/gi },
  { type: "access token", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g },
  { type: "access token", re: /\b(?:(?:access|refresh|auth|session|id|api|bearer)[_ -]?)?token\s*(?:is|was|=|:)\s*["']?(?=\S*\d)([A-Za-z0-9._~+\/-]{8,})/gi },
];

function scanText(raw) {
  const found = new Set();
  if (typeof raw !== "string" || !raw) return [];
  const text = normalize(raw);
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text))) {
      if (rule.ok && rule.ok(m)) continue;
      found.add(rule.type);
    }
  }
  for (const c of text.match(/\b\d(?:[ .-]?\d){12,18}\b/g) || []) {
    if (looksLikeCard(c.replace(/\D/g, ""))) found.add("payment card number");
  }
  return [...found];
}

function scanValue(value, found, depth) {
  if (depth > 6) return;
  if (typeof value === "string") scanText(value).forEach((t) => found.add(t));
  else if (Array.isArray(value)) value.forEach((v) => scanValue(v, found, depth + 1));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => scanValue(v, found, depth + 1));
}

function scan(value) { const f = new Set(); scanValue(value, f, 0); return [...f]; }

const PRIVACY_NOTICE = "Never share passwords, authentication codes, recovery phrases, API keys, access tokens or full payment card numbers. Relay does not need them.";

module.exports = { scan, scanText, luhn, looksLikeCard, normalize, PRIVACY_NOTICE };
