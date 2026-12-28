"use strict";
const crypto = require("node:crypto");
const { search, CATEGORIES } = require("./knowledge");
const { categorize } = require("./categorize");
const { scan, PRIVACY_NOTICE } = require("./privacy");

class ToolError extends Error {}

const FREQ = ["always", "often", "sometimes", "once", "unknown"];
const RESULTS = ["worked", "did_not_help", "partly_helped", "unknown"];

const reportProps = {
  summary: { type: "string", description: "One-line description of the problem in the customer's terms (max 300 chars)." },
  expected_behavior: { type: "string", description: "What the customer expected to happen." },
  actual_behavior: { type: "string", description: "What actually happens, as reported by the customer." },
  steps_to_reproduce: { type: "array", items: { type: "string" }, description: "Numbered actions in order, one per item. Only steps the customer described. For billing, the actions the customer took before the charge." },
  steps_unknown: { type: "boolean", description: "True only if the customer says they cannot describe the steps. The ticket is then flagged as needing more information." },
  browser: { type: "string", description: "Browser name and version, if the issue is on the web." },
  operating_system: { type: "string", description: "Operating system and version." },
  app_version: { type: "string", description: "App or extension version as shown in the app." },
  error_message: { type: "string", description: "Exact on-screen error text. Never include secrets." },
  frequency: { type: "string", enum: FREQ, description: "How often it happens." },
  pattern_notes: { type: "string", description: "For intermittent issues: what differs between when it works and when it fails." },
  started_when: { type: "string", description: "When it started or what changed beforehand." },
  impact: { type: "string", description: "Who or what is blocked." },
  invoice_reference: { type: "string", description: "Billing only: invoice number as shown on the invoice. Never a card number." },
  amount_and_currency: { type: "string", description: "Billing only: the amount and currency in question, e.g. '29.00 EUR'." },
  charge_date: { type: "string", description: "Billing only: date of each charge as the customer sees it." },
  troubleshooting_tried: { type: "array", description: "Steps the customer says they tried and the result THEY reported. Never invent results.",
    items: { type: "object", properties: { step: { type: "string" }, result: { type: "string", enum: RESULTS } }, required: ["step", "result"] } },
};

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  { name: "search_support_knowledge", title: "Search the support knowledge base",
    description: "Search the support knowledge base. Call this BEFORE recommending any fix. Returns matching articles with safe troubleshooting steps, what information to collect and when to escalate. Returns an empty list when nothing matches; do not invent guidance in that case.",
    inputSchema: { type: "object", properties: {
      query: { type: "string", description: "The customer's problem in plain words, e.g. 'app crashes when opening settings'." },
      category: { type: "string", enum: CATEGORIES, description: "Optional category filter." },
      limit: { type: "integer", minimum: 1, maximum: 5, description: "Maximum articles (default 3)." } }, required: ["query"] },
    annotations: RO },
  { name: "categorize_support_issue", title: "Categorise a support issue",
    description: "Classify a customer's description into a support category with a confidence level and a priority hint, and report whether the category recurs in recent tickets.",
    inputSchema: { type: "object", properties: { description: { type: "string", description: "The customer's description of the problem." } }, required: ["description"] },
    annotations: RO },
  { name: "structure_support_report", title: "Structure an engineering report",
    description: "Turn what the customer has said so far into a structured engineering report. Lists missing information with a follow-up question for each gap and says whether the report is ready for a ticket. Creates nothing. Leave a field out when the customer has not told you; never guess.",
    inputSchema: { type: "object", properties: reportProps, required: ["summary"] },
    annotations: RO },
  { name: "create_support_ticket", title: "Create a support ticket",
    description: "Create a support ticket with a unique reference number. ONLY call this after the customer has explicitly asked you to create a ticket, then set user_confirmed to true. Fails if required report fields are missing or if the text contains secrets.",
    inputSchema: { type: "object", properties: { ...reportProps,
      user_confirmed: { type: "boolean", description: "True only if the customer explicitly asked to create a ticket in this conversation." },
      contact_email: { type: "string", description: "Optional email for follow-up. Only if the customer volunteers it." } },
      required: ["summary", "expected_behavior", "actual_behavior", "user_confirmed"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "list_recurring_issues", title: "List recurring issues",
    description: "Summarise local tickets by category and priority and highlight categories that recur (two or more tickets). Use it when asked what customers report most.",
    inputSchema: { type: "object", properties: {} }, annotations: RO },
];

// Small JSON-Schema subset check (type, enum, min/max, items, required). The AI Connect docs
// say the server must validate arguments against inputSchema itself.
function validateAgainst(schema, value, where, errors) {
  if (!schema) return;
  const t = schema.type;
  const actual = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (t === "integer" ? !Number.isInteger(value) : t && actual !== t) { errors.push(`${where} must be ${t === "integer" ? "an integer" : "a " + t}`); return; }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${where} must be one of: ${schema.enum.join(", ")}`);
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${where} must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${where} must be <= ${schema.maximum}`);
  }
  if (t === "array" && schema.items) value.forEach((v, i) => validateAgainst(schema.items, v, `${where}[${i}]`, errors));
  if (t === "object") {
    for (const k of schema.required || []) if (value[k] === undefined) errors.push(`${where}.${k} is required`);
    for (const [k, s] of Object.entries(schema.properties || {})) if (value[k] !== undefined) validateAgainst(s, value[k], `${where}.${k}`, errors);
  }
}
function validateArgs(tool, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new ToolError("Arguments must be an object.");
  const errors = [];
  validateAgainst(tool.inputSchema, args, "arguments", errors);
  if (errors.length) throw new ToolError("Invalid arguments: " + errors.slice(0, 5).join("; ") + ".");
}

function str(args, key, max, { required = false } = {}) {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new ToolError(`'${key}' is required.`);
    return undefined;
  }
  if (typeof v !== "string") throw new ToolError(`'${key}' must be a string.`);
  // Whitespace (including newlines) is collapsed so customer text cannot forge extra lines in a summary.
  const t = v.replace(/\s+/g, " ").trim();
  if (!t) { if (required) throw new ToolError(`'${key}' is required.`); return undefined; }
  if (t.length > max) throw new ToolError(`'${key}' is longer than ${max} characters.`);
  return t;
}

function normalizeReport(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new ToolError("Arguments must be an object.");
  const found = scan(args);
  if (found.length) {
    throw new ToolError(`Privacy safeguard: the text appears to contain a ${found.join(", ")}. Nothing was processed or stored. Ask the customer to remove it and describe the problem without it. ${PRIVACY_NOTICE}`);
  }
  const r = {
    summary: str(args, "summary", 300, { required: true }),
    expected_behavior: str(args, "expected_behavior", 600),
    actual_behavior: str(args, "actual_behavior", 600),
    steps_to_reproduce: undefined,
    browser: str(args, "browser", 100), operating_system: str(args, "operating_system", 100),
    app_version: str(args, "app_version", 100), error_message: str(args, "error_message", 500),
    frequency: undefined, pattern_notes: str(args, "pattern_notes", 400), started_when: str(args, "started_when", 200),
    impact: str(args, "impact", 300), invoice_reference: str(args, "invoice_reference", 60),
    amount_and_currency: str(args, "amount_and_currency", 40), charge_date: str(args, "charge_date", 40),
    troubleshooting_tried: undefined,
  };
  if (args.steps_unknown !== undefined) {
    if (typeof args.steps_unknown !== "boolean") throw new ToolError("'steps_unknown' must be true or false.");
    if (args.steps_unknown) r.steps_unknown = true;
  }
  if (args.steps_to_reproduce !== undefined) {
    if (!Array.isArray(args.steps_to_reproduce)) throw new ToolError("'steps_to_reproduce' must be an array of strings.");
    if (args.steps_to_reproduce.length > 20) throw new ToolError("'steps_to_reproduce' can hold at most 20 steps.");
    r.steps_to_reproduce = args.steps_to_reproduce.map((s, i) => {
      if (typeof s !== "string") throw new ToolError(`Step ${i + 1} must be a string.`);
      const t = s.replace(/^\s*\d+[.)]\s*/, "").replace(/\s+/g, " ").trim();
      if (t.length > 300) throw new ToolError(`Step ${i + 1} is longer than 300 characters.`);
      return t;
    }).filter(Boolean);
  }
  if (args.frequency !== undefined) {
    if (!FREQ.includes(args.frequency)) throw new ToolError(`'frequency' must be one of: ${FREQ.join(", ")}.`);
    r.frequency = args.frequency;
  }
  if (args.troubleshooting_tried !== undefined) {
    if (!Array.isArray(args.troubleshooting_tried) || args.troubleshooting_tried.length > 15) throw new ToolError("'troubleshooting_tried' must be an array of at most 15 items.");
    r.troubleshooting_tried = args.troubleshooting_tried.map((t, i) => {
      if (!t || typeof t.step !== "string" || !t.step.trim() || t.step.length > 300) throw new ToolError(`troubleshooting_tried[${i}].step must be a short string.`);
      if (!RESULTS.includes(t.result)) throw new ToolError(`troubleshooting_tried[${i}].result must be one of: ${RESULTS.join(", ")}.`);
      return { step: t.step.replace(/\s+/g, " ").trim(), result: t.result };
    });
  }
  for (const k of Object.keys(r)) if (r[k] === undefined) delete r[k];
  return r;
}

const NOT_BILLING = (cat) => cat !== "billing";
const IS_BILLING = (cat) => cat === "billing";
const GAPS = [
  // [field, severity, isMissing(report), question, appliesTo(category)]
  ["expected_behavior", "required", (r) => !r.expected_behavior, "What did you expect to happen?", () => true],
  ["actual_behavior", "required", (r) => !r.actual_behavior, "What happens instead? Please describe exactly what you see.", () => true],
  ["steps_to_reproduce", "required", (r) => (!r.steps_to_reproduce || !r.steps_to_reproduce.length) && !r.steps_unknown,
    "Walk me through the steps from a fresh start, one action at a time. What do you do first? (If you are not sure, tell me and I will note that.)", () => true],
  ["invoice_reference", "recommended", (r) => !r.invoice_reference, "What is the invoice number on each charge? Please do not send card numbers.", IS_BILLING],
  ["amount_and_currency", "recommended", (r) => !r.amount_and_currency, "What amount and currency was charged?", IS_BILLING],
  ["charge_date", "recommended", (r) => !r.charge_date, "On which dates do you see the charges?", IS_BILLING],
  ["app_version", "recommended", (r) => !r.app_version, "Which app or extension version are you on? You can usually find it in Settings > About.", NOT_BILLING],
  ["operating_system", "recommended", (r) => !r.operating_system, "Which operating system and version are you using?", NOT_BILLING],
  ["browser", "recommended", (r) => !r.browser, "If this is on the web, which browser and version?", NOT_BILLING],
  ["error_message", "recommended", (r) => !r.error_message, "Is there an error message? If so, please type the exact wording (leave out any codes you were sent or any secrets).", NOT_BILLING],
  ["frequency", "recommended", (r) => !r.frequency, "Does it happen every time, sometimes, or only once?", () => true],
  ["pattern_notes", "recommended", (r) => (r.frequency === "sometimes" || r.frequency === "often") && !r.pattern_notes,
    "Is there anything different about the times it works and the times it fails (a specific project, file, network, device or action)?", () => true],
  ["started_when", "recommended", (r) => !r.started_when, "When did it start, and did anything change just before (an update, a new device, a new network)?", () => true],
  ["impact", "recommended", (r) => !r.impact, "How is this affecting your work?", () => true],
];

function buildSummary(r, cat) {
  const L = [];
  L.push("**All details below are customer-reported and unverified.**");
  L.push(`**Title:** ${r.summary}`);
  L.push(`**Category:** ${cat.category} (${cat.confidence} confidence) | **Priority hint:** ${cat.priority}`);
  L.push(`**Expected:** ${r.expected_behavior || "Not provided"}`);
  L.push(`**Actual:** ${r.actual_behavior || "Not provided"}`);
  L.push(`**Environment:** ${[r.operating_system, r.browser, r.app_version && "app " + r.app_version].filter(Boolean).join(" | ") || "Not provided"}`);
  if (r.error_message) L.push(`**Error text (verbatim from customer):** ${r.error_message}`);
  if (r.invoice_reference || r.amount_and_currency || r.charge_date) {
    L.push(`**Billing (customer-reported):** ${[r.invoice_reference && "invoice " + r.invoice_reference, r.amount_and_currency, r.charge_date].filter(Boolean).join(" | ")}`);
  }
  L.push("**Steps to reproduce (as described by the customer):**");
  if (r.steps_to_reproduce && r.steps_to_reproduce.length) r.steps_to_reproduce.forEach((s, i) => L.push(`${i + 1}. ${s}`));
  else if (r.steps_unknown) L.push("Customer could not describe the steps. Needs follow-up.");
  else L.push("Not provided");
  if (r.frequency) L.push(`**Frequency:** ${r.frequency}`);
  if (r.pattern_notes) L.push(`**Pattern (works vs fails):** ${r.pattern_notes}`);
  if (r.started_when) L.push(`**Started:** ${r.started_when}`);
  if (r.impact) L.push(`**Impact:** ${r.impact}`);
  if (r.troubleshooting_tried && r.troubleshooting_tried.length) {
    L.push("**Troubleshooting reported by customer (not verified by support):**");
    r.troubleshooting_tried.forEach((t) => L.push(`- ${t.step} -> ${t.result.replace(/_/g, " ")}`));
  }
  L.push("**Reproduced by support:** No. Not yet reproduced; all details are customer-reported.");
  return L.join("\n");
}

function structureReport(args) {
  const report = normalizeReport(args);
  const cat = categorize([report.summary, report.actual_behavior, report.error_message].filter(Boolean).join(" "));
  const missing = GAPS.filter((g) => g[4](cat.category) && g[2](report)).map((g) => ({ field: g[0], severity: g[1], question: g[3] }));
  const applicable = GAPS.filter((g) => g[4](cat.category)).length;
  const required = missing.filter((m) => m.severity === "required").length;
  const completeness = Math.round(((applicable - missing.length) / applicable) * 100);
  const ready = required === 0;
  return {
    report, category: cat.category, category_confidence: cat.confidence, priority_hint: cat.priority,
    verification: { source: "customer-reported", reproduced_by_support: false },
    missing_information: missing, completeness_percent: completeness, ready_for_ticket: ready,
    needs_follow_up: Boolean(report.steps_unknown),
    engineer_summary: buildSummary(report, cat),
    next_step: ready
      ? "The report has the required fields. Show it to the customer, then ask whether they want a ticket created. Do not create it until they say yes."
      : "Ask the customer the required missing question first (one or two questions at a time) before offering a ticket.",
  };
}

function hash(r) {
  return crypto.createHash("sha256").update(JSON.stringify([r.summary, r.expected_behavior, r.actual_behavior, r.steps_to_reproduce, r.steps_unknown])).digest("hex");
}

async function createTicket(args, store) {
  if (!args || args.user_confirmed !== true) {
    throw new ToolError("Ticket not created: the customer has not explicitly asked for a ticket. Ask them, and only call again with user_confirmed=true after they say yes.");
  }
  const s = structureReport(args);
  if (!s.ready_for_ticket) {
    throw new ToolError("Ticket not created: required information is missing: " + s.missing_information.filter((m) => m.severity === "required").map((m) => m.field).join(", ") + ". Ask the customer for it first.");
  }
  let email = null;
  if (args.contact_email !== undefined && args.contact_email !== "") {
    if (typeof args.contact_email !== "string" || args.contact_email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(args.contact_email.trim())) {
      throw new ToolError("'contact_email' is not a valid email address.");
    }
    email = args.contact_email.trim().toLowerCase();
  }
  const fp = hash(s.report);
  const existing = store.readAll().find((t) => t.fingerprint === fp);
  if (existing) {
    return { created: false, duplicate_of_existing: true, ref: existing.ref, message: `An identical report already exists as ${existing.ref}. No new ticket was created.` };
  }
  let ticket;
  try {
    ticket = await store.append((ref) => ({
      ref, created_at: new Date().toISOString(), status: "open", prototype_storage: "local-jsonl",
      category: s.category, category_confidence: s.category_confidence, priority: s.priority_hint,
      needs_follow_up: s.needs_follow_up, fingerprint: fp, report: s.report,
      missing_information: s.missing_information.map((m) => m.field), engineer_summary: s.engineer_summary, contact_email: email,
    }));
  } catch (e) {
    if (e.code === "STORE_FULL") throw new ToolError("Ticket not created: " + e.message + " This is a prototype limit.");
    throw e;
  }
  return { created: true, ref: ticket.ref, status: ticket.status, category: ticket.category, priority: ticket.priority,
    needs_follow_up: ticket.needs_follow_up, created_at: ticket.created_at, engineer_summary: ticket.engineer_summary,
    message: `Ticket ${ticket.ref} was saved to this prototype's local store. It is not connected to any real company's support system.` };
}

function insights(store) {
  const tickets = store.readAll();
  const by = (k) => tickets.reduce((a, t) => ((a[t[k]] = (a[t[k]] || 0) + 1), a), {});
  const byCategory = by("category");
  const cutoff = Date.now() - 7 * 864e5;
  return {
    total: tickets.length,
    last_7_days: tickets.filter((t) => Date.parse(t.created_at) >= cutoff).length,
    by_category: byCategory, by_priority: by("priority"), by_status: by("status"),
    recurring: Object.entries(byCategory).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([category, count]) => ({ category, count })),
  };
}

function guardText(label, text) {
  const found = scan(text);
  if (found.length) throw new ToolError(`Privacy safeguard: the ${label} appears to contain a ${found.join(", ")}. Nothing was processed. ${PRIVACY_NOTICE}`);
}

async function callTool(name, args, store) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new ToolError(`Unknown tool: ${name}`);
  validateArgs(tool, args);
  switch (name) {
    case "search_support_knowledge": {
      if (!args.query.trim()) throw new ToolError("'query' is required.");
      if (args.query.length > 500) throw new ToolError("'query' is longer than 500 characters.");
      guardText("query", args.query);
      const results = search(args.query, { category: args.category, limit: args.limit === undefined ? 3 : args.limit });
      return { count: results.length, results,
        note: results.length ? "Guidance comes from the knowledge base. The result of any step must come from the customer; do not assume it. Do not claim an issue is fixed unless the customer confirms."
          : "No matching article. Say so plainly, keep collecting details (what, where, when, exact error) and offer a ticket instead of guessing." };
    }
    case "categorize_support_issue": {
      if (!args.description.trim()) throw new ToolError("'description' is required.");
      if (args.description.length > 1500) throw new ToolError("'description' is longer than 1500 characters.");
      guardText("description", args.description);
      const c = categorize(args.description);
      const n = insights(store).by_category[c.category] || 0;
      return { ...c, recent_tickets_in_category: n, recurring: n >= 2 };
    }
    case "structure_support_report": return structureReport(args);
    case "create_support_ticket": return createTicket(args, store);
    case "list_recurring_issues": return insights(store);
    default: throw new ToolError(`Unknown tool: ${name}`);
  }
}

module.exports = { TOOLS, callTool, ToolError, insights, structureReport, validateArgs };
