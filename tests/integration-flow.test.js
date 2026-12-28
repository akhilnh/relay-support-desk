"use strict";
// End-to-end MCP flow over real HTTP against a running Relay server, using a client that follows the
// official wire sequence. This is NOT the official MCP SDK client: see tests/official-sdk.integration.test.mjs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startServer, request, WireClient } = require("./_helpers");

test("full support flow: initialize, list, search, categorize, structure, ticket, recurring", async (t) => {
  const { port, dataDir } = await startServer(t);
  const c = new WireClient(port);
  await c.connect("2025-06-18");

  const list = (await c.rpc("tools/list")).body.result.tools.map((x) => x.name);
  assert.equal(list.length, 5);

  const complaint = "The app keeps crashing when I open settings";
  const search = await c.tool("search_support_knowledge", { query: complaint });
  assert.ok(search.data.count >= 1);
  assert.equal(search.data.results[0].id, "KB-PERF-002");
  assert.ok(search.data.results[0].safe_steps.length >= 3);
  assert.ok(search.data.results[0].information_to_collect.includes("app version"));

  const cat = await c.tool("categorize_support_issue", { description: complaint });
  assert.equal(cat.data.category, "performance"); assert.equal(cat.data.recurring, false);

  const report = {
    summary: "App closes when opening Settings", expected_behavior: "Settings screen opens", actual_behavior: "App closes without an error message",
    steps_to_reproduce: ["Open the app", "Click the profile icon", "Choose Settings"], operating_system: "macOS 14.5", browser: "Firefox 130", app_version: "2.4.1",
    frequency: "always", troubleshooting_tried: [{ step: "Restarted the app", result: "did_not_help" }],
  };
  const s = await c.tool("structure_support_report", report);
  assert.equal(s.data.ready_for_ticket, true);
  assert.ok(s.data.completeness_percent >= 70);
  assert.match(s.data.engineer_summary, /1\. Open the app/);
  assert.match(s.data.engineer_summary, /not verified by support/);

  // Not created without confirmation
  assert.equal((await c.tool("create_support_ticket", report)).isError, true);
  assert.equal((await c.tool("create_support_ticket", { ...report, user_confirmed: false })).isError, true);
  assert.ok(!fs.existsSync(path.join(dataDir, "tickets.jsonl")));

  const t1 = await c.tool("create_support_ticket", { ...report, user_confirmed: true });
  assert.equal(t1.isError, false); assert.equal(t1.data.created, true);
  assert.match(t1.data.ref, /^RLY-\d{8}-[A-Z0-9]{5}$/);
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "tickets.jsonl"), "utf8").trim());
  assert.equal(stored.ref, t1.data.ref); assert.equal(stored.report.summary, report.summary);

  const t2 = await c.tool("create_support_ticket", { ...report, summary: "Settings crash on a second laptop", user_confirmed: true });
  assert.notEqual(t2.data.ref, t1.data.ref);

  const rec = await c.tool("list_recurring_issues", {});
  assert.equal(rec.data.total, 2);
  assert.deepEqual(rec.data.recurring, [{ category: "performance", count: 2 }]);
  const again = await c.tool("categorize_support_issue", { description: complaint });
  assert.equal(again.data.recurring, true);

  // Dashboard endpoints (local test client is loopback, so allowed)
  const tickets = (await request(port, "GET", "/api/tickets")).json().tickets;
  assert.equal(tickets.length, 2); assert.equal(tickets[0].fingerprint, undefined);
});

test("the served page wires AI Connect exactly as documented", async (t) => {
  const { port } = await startServer(t, { siteKey: "tpk_testkey123" });
  const html = (await request(port, "GET", "/")).text;
  assert.match(html, /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@tensorpass\/aiconnect-elements@0\.1\/dist\/aiconnect-elements\.js" data-site-key="tpk_testkey123" defer>/);
  const el = /<aiconnect-chat([\s\S]*?)>\s*<\/aiconnect-chat>/.exec(html)[1];
  assert.match(el, /variant="popup"/); assert.match(el, /approval="ask"/); assert.match(el, /mcp="\/api\/mcp"/);
  assert.match(el, /system="/); assert.match(el, /suggestions='\[/); assert.match(el, /tool-labels='\{/);
  const labels = JSON.parse(/tool-labels='([^']*)'/.exec(el)[1]);
  assert.deepEqual(Object.keys(labels).sort(), ["categorize_support_issue", "create_support_ticket", "list_recurring_issues", "search_support_knowledge", "structure_support_report"]);
  JSON.parse(/suggestions='([^']*)'/.exec(el)[1]);
  assert.equal((await request(port, "GET", "/.well-known/tensorpass-site.txt")).text, "tensorpass-key=tpk_testkey123\n");
});

test("site key is injected only when well formed; the well-known file is absent without one", async (t) => {
  const { port } = await startServer(t, { siteKey: 'x" onload="evil' });
  const page = (await request(port, "GET", "/")).text;
  assert.ok(!page.includes("evil")); assert.ok(!page.includes("data-site-key"));
  assert.equal((await request(port, "GET", "/.well-known/tensorpass-site.txt")).status, 404);
});
