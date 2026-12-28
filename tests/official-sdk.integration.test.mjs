// Integration test with the OFFICIAL MCP TypeScript SDK client (v1.x API).
// It is skipped unless the SDK is installed. To run it:
//   npm install --no-save @modelcontextprotocol/sdk@1
//   npm run test:official
// The AI Connect docs describe their own reference server as built with this SDK's server transport,
// so this exercises the same client-side protocol surface that McpToolSource speaks to.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createApp } = require("../src/server");

let sdk = null;
try {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  sdk = { Client, StreamableHTTPClientTransport };
} catch { /* not installed */ }

test("official MCP SDK client: connect, list, call every tool", { skip: sdk ? false : "@modelcontextprotocol/sdk is not installed (see header comment)" }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-sdk-"));
  const { server } = createApp({ dataDir });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const url = new URL(`http://127.0.0.1:${server.address().port}/api/mcp`);

  const client = new sdk.Client({ name: "relay-official-sdk-test", version: "1.0.0" });
  await client.connect(new sdk.StreamableHTTPClientTransport(url));
  t.after(() => client.close());
  assert.equal(client.getServerVersion().name, "relay-support-desk");

  const { tools } = await client.listTools();
  assert.equal(tools.length, 5);
  const json = (r) => { assert.ok(!r.isError, r.content[0].text); return JSON.parse(r.content[0].text); };

  const search = json(await client.callTool({ name: "search_support_knowledge", arguments: { query: "app keeps crashing" } }));
  assert.equal(search.results[0].id, "KB-PERF-002");
  const cat = json(await client.callTool({ name: "categorize_support_issue", arguments: { description: "app keeps crashing" } }));
  assert.equal(cat.category, "performance");
  const report = { summary: "App closes on Settings", expected_behavior: "Settings opens", actual_behavior: "App closes", steps_to_reproduce: ["Open app", "Open Settings"] };
  assert.equal(json(await client.callTool({ name: "structure_support_report", arguments: report })).ready_for_ticket, true);
  const refused = await client.callTool({ name: "create_support_ticket", arguments: report });
  assert.equal(refused.isError, true);
  const made = json(await client.callTool({ name: "create_support_ticket", arguments: { ...report, user_confirmed: true } }));
  assert.match(made.ref, /^RLY-/);
  assert.equal(json(await client.callTool({ name: "list_recurring_issues", arguments: {} })).total, 1);
});
