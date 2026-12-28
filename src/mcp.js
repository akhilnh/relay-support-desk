"use strict";
// MCP server endpoint over Streamable HTTP, "legacy era" (initialize handshake), stateless.
//
// What it implements (checked against the MCP 2025-03-26 .. 2025-11-25 transport spec):
// - POST only. GET and DELETE answer 405 (no server stream, no sessions): the AI Connect docs say this is expected.
// - Requests get one JSON response (Content-Type: application/json). Notifications get 202 with no body.
// - initialize negotiates the protocol version; tools/list, tools/call and ping are served.
// - MCP-Protocol-Version is validated; a missing header is treated as 2025-03-26.
// - Requests of the 2026-07-28 "modern" era (no initialize, per-request _meta) are refused with 400 and a
//   non-modern error body, which is how a legacy server makes a dual-era client fall back to initialize.
// It does NOT implement: SSE streaming, progress notifications, sessions, resources, prompts, tasks,
// or the 2026-07-28 revision. None of those are needed by Relay's fast, read/append tools.
const { TOOLS, callTool, ToolError } = require("./tools");

const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MODERN_META = "io.modelcontextprotocol/protocolVersion";
const SERVER_INFO = { name: "relay-support-desk", version: "1.1.0" };
const MAX_BATCH = 20;

const err = (id, code, message) => ({ jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } });
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const validId = (id) => id === undefined || typeof id === "string" || typeof id === "number";

async function handleMessage(msg, store) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return err(null, -32600, "Invalid JSON-RPC request");
  // A JSON-RPC response sent by a client (no method) is accepted and ignored.
  if (msg.method === undefined && (msg.result !== undefined || msg.error !== undefined)) return null;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !validId(msg.id) || msg.id === null) {
    return err(msg.id, -32600, "Invalid JSON-RPC request");
  }
  if (msg.id === undefined) return null; // notification
  if (msg.params !== undefined && (typeof msg.params !== "object" || msg.params === null)) return err(msg.id, -32602, "params must be an object");
  const p = msg.params || {};
  try {
    switch (msg.method) {
      case "initialize":
        return { jsonrpc: "2.0", id: msg.id, result: {
          protocolVersion: LEGACY_VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : LEGACY_VERSIONS[0],
          capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO,
          instructions: "Relay support tools. Search the knowledge base before recommending fixes. Create tickets only after explicit customer confirmation." } };
      case "ping": return { jsonrpc: "2.0", id: msg.id, result: {} };
      case "tools/list": return { jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } };
      case "tools/call": {
        if (typeof p.name !== "string") return err(msg.id, -32602, "Missing tool name");
        if (!TOOLS.some((t) => t.name === p.name)) return err(msg.id, -32602, `Unknown tool: ${p.name}`);
        try {
          const out = await callTool(p.name, p.arguments === undefined ? {} : p.arguments, store);
          return { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(out) }] } };
        } catch (e) {
          if (!(e instanceof ToolError)) console.error("tool failure:", e && e.message);
          const text = e instanceof ToolError ? e.message : "The tool failed unexpectedly. Tell the customer you could not complete this step.";
          return { jsonrpc: "2.0", id: msg.id, result: { isError: true, content: [{ type: "text", text }] } };
        }
      }
      default: return err(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  } catch (e) {
    console.error("mcp internal error:", e && e.message);
    return err(msg.id, -32603, "Internal error");
  }
}

// Returns { status, body } where body === null means "no body" (202).
async function handleHttpPost(headers, body, store) {
  const version = headers["mcp-protocol-version"];
  const first = Array.isArray(body) ? body[0] : body;
  const firstMeta = first && first.params && first.params._meta;
  const modern = (firstMeta && typeof firstMeta === "object" && firstMeta[MODERN_META] !== undefined)
    || (typeof version === "string" && isDate(version) && version >= "2026-07-28");
  if (modern) {
    return { status: 400, body: err(first && first.id, -32600,
      "This server implements MCP 2025-11-25 and earlier and needs an initialize request first. Retry with the initialize handshake.") };
  }
  const isInit = first && first.method === "initialize";
  if (!isInit && version !== undefined && !LEGACY_VERSIONS.includes(version)) {
    return { status: 400, body: err(null, -32600, `Unsupported MCP-Protocol-Version. Supported: ${LEGACY_VERSIONS.join(", ")}`) };
  }
  if (Array.isArray(body)) {
    if (version !== undefined && version >= "2025-06-18") return { status: 400, body: err(null, -32600, "JSON-RPC batching is not supported from protocol version 2025-06-18.") };
    if (!body.length || body.length > MAX_BATCH) return { status: 400, body: err(null, -32600, `Batch must hold 1 to ${MAX_BATCH} messages.`) };
    const out = (await Promise.all(body.map((m) => handleMessage(m, store)))).filter(Boolean);
    return out.length ? { status: 200, body: out } : { status: 202, body: null };
  }
  const out = await handleMessage(body, store);
  if (out === null) return { status: 202, body: null };
  // A malformed request object is an HTTP 400 as well as a JSON-RPC error.
  return { status: out.error && out.error.code === -32600 ? 400 : 200, body: out };
}

module.exports = { handleHttpPost, handleMessage, SERVER_INFO, LEGACY_VERSIONS };
