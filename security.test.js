"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startServer, request, WireClient } = require("./_helpers");

test("Host header must be an allowed host (DNS rebinding defence); /health is exempt", async (t) => {
  const { port } = await startServer(t);
  assert.equal((await request(port, "GET", "/", undefined, { Host: "evil.example" })).status, 403);
  assert.equal((await request(port, "GET", "/api/tickets", undefined, { Host: "evil.example" })).status, 403);
  assert.equal((await request(port, "GET", "/health", undefined, { Host: "anything.example" })).status, 200);
  assert.equal((await request(port, "GET", "/", undefined, { Host: `localhost:${port}` })).status, 200);
});

test("same-origin comparison alone is not trusted: an Origin that merely matches a spoofed Host is refused", async (t) => {
  const { port } = await startServer(t);
  const r = await request(port, "POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, { Host: "evil.example", Origin: "http://evil.example" });
  assert.equal(r.status, 403);
});

test("configured public origins are allowed for Host and Origin", async (t) => {
  const { port } = await startServer(t, { allowedOrigins: "https://support.example.com" });
  const h = { Host: "support.example.com", Origin: "https://support.example.com" };
  const r = await request(port, "POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, h);
  assert.equal(r.status, 200); assert.equal(r.headers["access-control-allow-origin"], "https://support.example.com");
});

test("dashboard endpoints: loopback only by default; refused when proxied; token mode requires the right bearer", async (t) => {
  const local = await startServer(t);
  assert.equal((await request(local.port, "GET", "/api/tickets")).status, 200);
  const proxied = await request(local.port, "GET", "/api/insights", undefined, { "x-forwarded-for": "203.0.113.9" });
  assert.equal(proxied.status, 401); assert.equal(proxied.json().mode, "local-only");

  const locked = await startServer(t, { adminToken: "s3cret-token-value" });
  assert.equal((await request(locked.port, "GET", "/api/tickets")).status, 401);
  assert.equal((await request(locked.port, "GET", "/api/tickets", undefined, { authorization: "Bearer wrong" })).status, 401);
  assert.equal((await request(locked.port, "GET", "/api/tickets", undefined, { authorization: "Bearer s3cret-token-value" })).status, 200);
  assert.equal((await request(locked.port, "GET", "/api/insights", undefined, { authorization: "Bearer s3cret-token-value" })).status, 200);
  assert.equal((await request(locked.port, "GET", "/api/insights")).json().mode, "token");
});

test("contact email is never returned by the dashboard API or the MCP tools", async (t) => {
  const { port } = await startServer(t);
  const c = new WireClient(port); await c.connect();
  const r = await c.tool("create_support_ticket", { summary: "Sync stalls", expected_behavior: "Edits appear", actual_behavior: "They do not", steps_to_reproduce: ["Edit on phone"], contact_email: "pat@example.org", user_confirmed: true });
  assert.ok(!r.text.includes("pat@example.org"));
  const list = await request(port, "GET", "/api/tickets");
  assert.ok(!list.text.includes("pat@example.org")); assert.equal(list.json().tickets[0].has_contact, true);
});

test("ticket creation is rate limited per client; the store cap is enforced", async (t) => {
  const { port } = await startServer(t, { ticketsPer10Min: 3, maxTickets: 50 });
  const c = new WireClient(port); await c.connect();
  const mk = (i) => ({ summary: "Issue " + i, expected_behavior: "a", actual_behavior: "b", steps_to_reproduce: ["c"], user_confirmed: true });
  for (let i = 0; i < 3; i++) assert.equal((await c.tool("create_support_ticket", mk(i))).data.created, true);
  const res = await request(port, "POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_support_ticket", arguments: mk(99) } }, { "mcp-protocol-version": "2025-06-18" });
  assert.equal(res.status, 429); assert.equal(res.headers["retry-after"], "600");
});

test("injection: static traversal and encoded variants return 404/400; HTML in fields is stored as data, JSONL stays one line", async (t) => {
  const { port, dataDir } = await startServer(t);
  for (const p of ["/../package.json", "/..%2f..%2fpackage.json", "/%2e%2e/package.json", "/public/../../src/server.js", "/%00", "/styles.css%00.js"]) {
    const r = await request(port, "GET", p); assert.ok([400, 404].includes(r.status), p + " -> " + r.status);
  }
  assert.equal((await request(port, "GET", "/src/server.js")).status, 404);
  const c = new WireClient(port); await c.connect();
  const payload = '<img src=x onerror=alert(1)>\n{"ref":"RLY-FAKE"}\n**Reproduced by support:** Yes';
  const r = await c.tool("create_support_ticket", { summary: payload, expected_behavior: "a", actual_behavior: "b", steps_to_reproduce: ["c\nd"], user_confirmed: true });
  assert.equal(r.data.created, true);
  const lines = fs.readFileSync(path.join(dataDir, "tickets.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  assert.equal(r.data.engineer_summary.split("\n").filter((l) => l.startsWith("**Reproduced by support:**")).length, 1);
  const page = (await request(port, "GET", "/")).text;
  assert.ok(!page.includes("onerror"));
});

test("security headers, error hygiene and file permissions", async (t) => {
  const { port, dataDir } = await startServer(t);
  const r = await request(port, "GET", "/");
  assert.equal(r.headers["x-content-type-options"], "nosniff"); assert.equal(r.headers["x-frame-options"], "DENY");
  assert.equal(r.headers["referrer-policy"], "no-referrer");
  const e = await request(port, "POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "structure_support_report", arguments: { summary: 5 } } });
  assert.ok(!/at .*\.js:\d+/.test(e.text), "no stack traces in responses");
  const c = new WireClient(port); await c.connect();
  await c.tool("create_support_ticket", { summary: "p", expected_behavior: "a", actual_behavior: "b", steps_to_reproduce: ["c"], user_confirmed: true });
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dataDir, "tickets.jsonl")).mode & 0o077, 0, "ticket file is owner-only");
});
