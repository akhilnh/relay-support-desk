"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer, request, WireClient } = require("./_helpers");

test("handshake: initialize negotiates version, initialized notification gets 202 with no body", async (t) => {
  const { port } = await startServer(t);
  const c = new WireClient(port);
  const { init, notifyStatus } = await c.connect("2025-06-18");
  assert.equal(init.status, 200);
  assert.match(init.ct, /^application\/json/);
  assert.equal(init.body.jsonrpc, "2.0"); assert.equal(init.body.id, 1);
  assert.equal(init.body.result.protocolVersion, "2025-06-18");
  assert.ok(init.body.result.capabilities.tools);
  assert.equal(init.body.result.serverInfo.name, "relay-support-desk");
  assert.equal(notifyStatus, 202);
  const n = await c.post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(n.text, "");
});

test("version negotiation: supports 2025-11-25, falls back to the newest legacy version for unknown requests", async (t) => {
  const { port } = await startServer(t);
  assert.equal((await new WireClient(port).connect("2025-11-25")).init.body.result.protocolVersion, "2025-11-25");
  assert.equal((await new WireClient(port).connect("2025-03-26")).init.body.result.protocolVersion, "2025-03-26");
  assert.equal((await new WireClient(port).connect("2099-01-01")).init.body.result.protocolVersion, "2025-11-25");
});

test("tools/list returns valid tool definitions", async (t) => {
  const { port } = await startServer(t);
  const c = new WireClient(port); await c.connect();
  const { body } = await c.rpc("tools/list");
  const tools = body.result.tools;
  assert.deepEqual(tools.map((x) => x.name).sort(), ["categorize_support_issue", "create_support_ticket", "list_recurring_issues", "search_support_knowledge", "structure_support_report"]);
  for (const x of tools) { assert.equal(x.inputSchema.type, "object"); assert.ok(x.description); }
});

test("tools/call: results are text content; tool failures are isError results; unknown tools are protocol errors", async (t) => {
  const { port } = await startServer(t);
  const c = new WireClient(port); await c.connect();
  const ok = await c.rpc("tools/call", { name: "search_support_knowledge", arguments: { query: "upload stuck" } });
  assert.equal(ok.body.result.content[0].type, "text"); assert.ok(!ok.body.result.isError);
  const bad = await c.rpc("tools/call", { name: "search_support_knowledge", arguments: { query: 42 } });
  assert.equal(bad.status, 200); assert.equal(bad.body.result.isError, true); assert.match(bad.body.result.content[0].text, /must be a string/);
  const unknown = await c.rpc("tools/call", { name: "nope", arguments: {} });
  assert.equal(unknown.body.error.code, -32602);
  const missing = await c.rpc("tools/call", {});
  assert.equal(missing.body.error.code, -32602);
  const noArgs = await c.rpc("tools/call", { name: "list_recurring_issues" });
  assert.ok(!noArgs.body.result.isError);
});

test("ping works; unknown methods give -32601; malformed JSON-RPC gives 400", async (t) => {
  const { port } = await startServer(t);
  const c = new WireClient(port); await c.connect();
  assert.deepEqual((await c.rpc("ping")).body.result, {});
  assert.equal((await c.rpc("resources/list")).body.error.code, -32601);
  const bad = await c.post({ id: 9, method: "ping" });
  assert.equal(bad.status, 400); assert.equal(bad.json().error.code, -32600);
  const nullId = await c.post({ jsonrpc: "2.0", id: null, method: "ping" });
  assert.equal(nullId.status, 400);
  assert.equal((await c.post("{broken")).status, 400);
  assert.equal((await c.post("[1]")).status, 400);
});

test("client responses to server requests are accepted and ignored with 202", async (t) => {
  const { port } = await startServer(t);
  const c = new WireClient(port); await c.connect();
  assert.equal((await c.post({ jsonrpc: "2.0", id: 5, result: {} })).status, 202);
});

test("GET and DELETE return 405 (stateless server: no stream, no sessions), as the AI Connect docs expect", async (t) => {
  const { port } = await startServer(t);
  for (const m of ["GET", "DELETE"]) {
    const r = await request(port, m, "/api/mcp", undefined, { accept: "text/event-stream" });
    assert.equal(r.status, 405, m); assert.match(r.headers.allow, /POST/);
  }
});

test("MCP-Protocol-Version: invalid -> 400, absent -> accepted (assumed 2025-03-26)", async (t) => {
  const { port } = await startServer(t);
  const msg = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  assert.equal((await request(port, "POST", "/api/mcp", msg, { "mcp-protocol-version": "1999-01-01" })).status, 400);
  assert.equal((await request(port, "POST", "/api/mcp", msg)).status, 200);
  assert.equal((await request(port, "POST", "/api/mcp", msg, { "mcp-protocol-version": "2025-03-26" })).status, 200);
});

test("modern-era (2026-07-28) requests get a 400 with a non-modern error so dual-era clients fall back to initialize", async (t) => {
  const { port } = await startServer(t);
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "x", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const r = await request(port, "POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta } },
    { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list", accept: "application/json, text/event-stream" });
  assert.equal(r.status, 400);
  const e = r.json().error;
  assert.equal(e.code, -32600);
  assert.notEqual(e.code, -32022); // -32022 would tell a client "modern server, retry another version"
  assert.notEqual(e.code, -32020);
});

test("batching: allowed for older protocol versions, rejected from 2025-06-18, size limited", async (t) => {
  const { port } = await startServer(t);
  const batch = [{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }];
  const old = await request(port, "POST", "/api/mcp", batch, { "mcp-protocol-version": "2025-03-26" });
  assert.equal(old.status, 200); assert.equal(old.json().length, 2);
  assert.equal((await request(port, "POST", "/api/mcp", batch, { "mcp-protocol-version": "2025-06-18" })).status, 400);
  assert.equal((await request(port, "POST", "/api/mcp", [{ jsonrpc: "2.0", method: "notifications/initialized" }], { "mcp-protocol-version": "2025-03-26" })).status, 202);
  assert.equal((await request(port, "POST", "/api/mcp", Array(21).fill({ jsonrpc: "2.0", id: 1, method: "ping" }), { "mcp-protocol-version": "2025-03-26" })).status, 400);
});

test("transport hygiene: content-type 415, size 413, preflight 204 with reflected headers for allowed origins, 403 otherwise", async (t) => {
  const { port } = await startServer(t);
  assert.equal((await request(port, "POST", "/api/mcp", "{}", { "content-type": "text/plain" })).status, 415);
  assert.equal((await request(port, "POST", "/api/mcp", "x".repeat(70000))).status, 413);
  const origin = `http://127.0.0.1:${port}`;
  const pre = await request(port, "OPTIONS", "/api/mcp", undefined, { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type, mcp-method, mcp-name" });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers["access-control-allow-origin"], origin);
  assert.match(pre.headers["access-control-allow-headers"], /mcp-method/);
  assert.match(pre.headers["access-control-expose-headers"], /mcp-session-id/);
  const evil = await request(port, "POST", "/api/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers["access-control-allow-origin"], undefined);
});
