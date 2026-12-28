"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createApp } = require("../src/server");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "relay-"));

function request(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const h = { Host: `127.0.0.1:${port}`, ...(data !== undefined ? { "content-type": "application/json" } : {}), ...headers };
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers: h }, (res) => {
      let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: t, json: () => JSON.parse(t) }));
    });
    req.on("error", reject); if (data !== undefined) req.write(data); req.end();
  });
}

async function startServer(t, opts = {}) {
  const dataDir = opts.dataDir || tmp();
  const { server, store } = createApp({ dataDir, ...opts });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(r); }));
  return { port: server.address().port, store, dataDir, server };
}

// A minimal MCP client that follows the same wire sequence as official clients:
// initialize -> notifications/initialized -> requests with MCP-Protocol-Version.
class WireClient {
  constructor(port, extraHeaders = {}) { this.port = port; this.id = 0; this.version = undefined; this.extra = extraHeaders; }
  headers() { return { accept: "application/json, text/event-stream", ...(this.version ? { "mcp-protocol-version": this.version } : {}), ...this.extra }; }
  async post(body) { return request(this.port, "POST", "/api/mcp", body, this.headers()); }
  async rpc(method, params) {
    const res = await this.post({ jsonrpc: "2.0", id: ++this.id, method, params });
    return { status: res.status, ct: res.headers["content-type"], body: res.json() };
  }
  async connect(requested = "2025-06-18") {
    const init = await this.rpc("initialize", { protocolVersion: requested, capabilities: {}, clientInfo: { name: "wire-test", version: "1" } });
    this.version = init.body.result.protocolVersion;
    const n = await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
    return { init, notifyStatus: n.status };
  }
  async tool(name, args) {
    const r = await this.rpc("tools/call", { name, arguments: args });
    if (r.body.error) return { protocolError: r.body.error };
    const text = r.body.result.content[0].text;
    return { isError: Boolean(r.body.result.isError), text, data: r.body.result.isError ? null : JSON.parse(text) };
  }
}

module.exports = { tmp, request, startServer, WireClient };
