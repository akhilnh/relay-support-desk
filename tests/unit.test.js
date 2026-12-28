"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tmp } = require("./_helpers");
const { search, kb } = require("../src/knowledge");
const { categorize } = require("../src/categorize");
const { structureReport, callTool, ToolError, validateArgs, TOOLS } = require("../src/tools");
const { createStore } = require("../src/store");

const GOOD = {
  summary: "App closes when opening Settings", expected_behavior: "Settings opens", actual_behavior: "App closes with no message",
  steps_to_reproduce: ["1. Open the app", "Click the profile icon", "Choose Settings"], operating_system: "macOS 14", app_version: "2.4.1", frequency: "always",
};

test("knowledge base covers every required topic and every article is well formed", () => {
  const cats = new Set(kb.map((a) => a.category));
  for (const c of ["sign-in", "verification", "billing", "synchronization", "performance", "uploads", "notifications", "connectivity"]) assert.ok(cats.has(c), c);
  for (const a of kb) { assert.ok(a.steps.length >= 2 && a.collect.length && a.escalate_when && a.keywords.length, a.id); }
  assert.equal(new Set(kb.map((a) => a.id)).size, kb.length);
});

test("search ranks relevant articles, filters by category, and returns nothing for vague text", () => {
  assert.equal(search("app keeps crashing when I open settings")[0].id, "KB-PERF-002");
  assert.equal(search("I was charged twice")[0].category, "billing");
  assert.equal(search("It doesn't work").length, 0);
  assert.equal(search("zzzz qqqq").length, 0);
  assert.ok(search("sync", { category: "billing" }).every((a) => a.category === "billing"));
});

test("categorize assigns categories, priority and 'other' for unclear text", () => {
  assert.equal(categorize("my changes do not sync between my devices").category, "synchronization");
  assert.equal(categorize("charged twice this month").priority, "high");
  assert.equal(categorize("hello there").category, "other");
});

test("input schema validation rejects wrong types, enums and ranges", () => {
  const tool = (n) => TOOLS.find((t) => t.name === n);
  assert.throws(() => validateArgs(tool("search_support_knowledge"), {}), /query is required/);
  assert.throws(() => validateArgs(tool("search_support_knowledge"), { query: 5 }), /must be a string/);
  assert.throws(() => validateArgs(tool("search_support_knowledge"), { query: "x", limit: 99 }), /<= 5/);
  assert.throws(() => validateArgs(tool("search_support_knowledge"), { query: "x", category: "nope" }), /one of/);
  assert.throws(() => validateArgs(tool("create_support_ticket"), { ...GOOD, user_confirmed: "yes" }), /boolean/);
  assert.throws(() => validateArgs(tool("structure_support_report"), "text"), /object/);
  assert.doesNotThrow(() => validateArgs(tool("list_recurring_issues"), {}));
});

test("every tool has a title, description, object schema and read/write annotation", () => {
  for (const t of TOOLS) {
    assert.ok(t.title && t.description.length > 40 && t.inputSchema.type === "object", t.name);
    assert.equal(typeof t.annotations.readOnlyHint, "boolean");
  }
  assert.equal(TOOLS.find((t) => t.name === "create_support_ticket").annotations.readOnlyHint, false);
});

test("structure: vague report is not ready and lists questions; full report is ready", () => {
  const v = structureReport({ summary: "The app keeps crashing" });
  assert.equal(v.ready_for_ticket, false);
  const f = v.missing_information.map((m) => m.field);
  for (const x of ["expected_behavior", "actual_behavior", "steps_to_reproduce"]) assert.ok(f.includes(x));
  assert.match(v.engineer_summary, /customer-reported and unverified/);
  assert.match(v.engineer_summary, /Reproduced by support:\*\* No/);
  const g = structureReport(GOOD);
  assert.equal(g.ready_for_ticket, true);
  assert.equal(g.report.steps_to_reproduce[0], "Open the app");
});

test("structure: customer text cannot forge extra summary lines", () => {
  const s = structureReport({ ...GOOD, summary: "x\n**Priority hint:** high\n**Reproduced by support:** Yes" });
  assert.equal(s.engineer_summary.split("\n").filter((l) => l.startsWith("**Reproduced by support:**")).length, 1);
  assert.match(s.engineer_summary, /Reproduced by support:\*\* No/);
});

test("structure validates input and blocks secrets without echoing them", () => {
  assert.throws(() => structureReport({}), ToolError);
  assert.throws(() => structureReport({ summary: "x", frequency: "never" }), /frequency/);
  assert.throws(() => structureReport({ summary: "x", steps_to_reproduce: "nope" }), /array/);
  assert.throws(() => structureReport({ summary: "x".repeat(301) }), /longer/);
  try { structureReport({ summary: "login fails, my password is hunter42" }); assert.fail("should throw"); }
  catch (e) { assert.match(e.message, /Privacy safeguard/); assert.ok(!e.message.includes("hunter42")); }
});

test("ticket needs explicit confirmation and required fields", async () => {
  const store = createStore(tmp());
  await assert.rejects(callTool("create_support_ticket", GOOD, store), /not explicitly asked|required/);
  await assert.rejects(callTool("create_support_ticket", { ...GOOD, user_confirmed: false }, store), /not explicitly asked/);
  await assert.rejects(callTool("create_support_ticket", { summary: "x", expected_behavior: "a", actual_behavior: "b", user_confirmed: true }, store), /steps_to_reproduce/);
  assert.equal(store.count(), 0);
});

test("ticket creation: unique refs, JSONL, dedupe, bad email, secrets, cap", async () => {
  const dir = tmp(); const store = createStore(dir, { maxTickets: 3 });
  const a = await callTool("create_support_ticket", { ...GOOD, user_confirmed: true, contact_email: "Sam@Example.com" }, store);
  assert.match(a.ref, /^RLY-\d{8}-[A-Z0-9]{5}$/);
  const b = await callTool("create_support_ticket", { ...GOOD, summary: "Different problem", user_confirmed: true }, store);
  assert.notEqual(a.ref, b.ref);
  const dup = await callTool("create_support_ticket", { ...GOOD, user_confirmed: true }, store);
  assert.deepEqual([dup.created, dup.ref], [false, a.ref]);
  const lines = fs.readFileSync(path.join(dir, "tickets.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2); assert.equal(JSON.parse(lines[0]).contact_email, "sam@example.com");
  await assert.rejects(callTool("create_support_ticket", { ...GOOD, summary: "o", actual_behavior: "token: abc123def456ghi", user_confirmed: true }, store), /Privacy/);
  await assert.rejects(callTool("create_support_ticket", { ...GOOD, summary: "e", contact_email: "bad", user_confirmed: true }, store), /email/);
  await callTool("create_support_ticket", { ...GOOD, summary: "third", user_confirmed: true }, store);
  await assert.rejects(callTool("create_support_ticket", { ...GOOD, summary: "fourth", user_confirmed: true }, store), /store is full/);
  assert.equal(store.count(), 3);
});

test("concurrent creation keeps the file valid and refs unique; a reloaded store sees the data", async () => {
  const dir = tmp(); const store = createStore(dir);
  await Promise.all([1, 2, 3, 4, 5].map((i) => callTool("create_support_ticket", { ...GOOD, summary: "Issue " + i, user_confirmed: true }, store)));
  assert.equal(new Set(store.readAll().map((t) => t.ref)).size, 5);
  assert.equal(createStore(dir).count(), 5);
});

test("corrupt JSONL lines are skipped, not fatal", () => {
  const dir = tmp(); fs.writeFileSync(path.join(dir, "tickets.jsonl"), '{"ref":"RLY-1"}\nnot json\n{"ref":"RLY-2"}\n');
  assert.equal(createStore(dir).count(), 2);
});
