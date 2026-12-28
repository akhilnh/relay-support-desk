"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { handleHttpPost, SERVER_INFO } = require("./mcp");
const { createStore } = require("./store");
const { insights } = require("./tools");
const { kb, CATEGORIES } = require("./knowledge");
const SYSTEM_PROMPT = require("./system-prompt");

const PUBLIC_DIR = path.join(__dirname, "..", "public");
const MAX_BODY = 64 * 1024;
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json" };
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function createLimiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const rec = hits.get(key);
    if (!rec || now - rec.t > windowMs) { hits.set(key, { n: 1, t: now }); if (hits.size > 5000) hits.clear(); return false; }
    rec.n++;
    return rec.n > max;
  };
}

function createApp(opts = {}) {
  const env = process.env;
  const dataDir = path.resolve(opts.dataDir || env.RELAY_DATA_DIR || path.join(__dirname, "..", "data"));
  const siteKey = (opts.siteKey ?? env.TENSORPASS_SITE_KEY ?? "").trim();
  const keyValid = /^tpk_[A-Za-z0-9_-]+$/.test(siteKey);
  const adminToken = (opts.adminToken ?? env.RELAY_ADMIN_TOKEN ?? "").trim();
  const trustProxy = (opts.trustProxy ?? env.RELAY_TRUST_PROXY) === true || env.RELAY_TRUST_PROXY === "1";
  const renderOrigin = env.RENDER_EXTERNAL_HOSTNAME ? `https://${env.RENDER_EXTERNAL_HOSTNAME}` : "";\n  const extraOrigins = [...(opts.allowedOrigins ?? env.RELAY_ALLOWED_ORIGINS ?? "").split(","), renderOrigin].map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
  const store = createStore(dataDir, { maxTickets: Number(opts.maxTickets ?? env.RELAY_MAX_TICKETS) || 2000 });
  const generalLimit = createLimiter(120, 60000);
  const ticketLimit = createLimiter(Number(opts.ticketsPer10Min) || 10, 10 * 60000);
  const startedAt = Date.now();

  const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8")
    .replace("%%SITE_KEY_ATTR%%", () => (keyValid ? `data-site-key="${siteKey}"` : ""))
    .replace("%%SYSTEM%%", () => esc(SYSTEM_PROMPT));

  // Origins and hosts this server accepts. Comparing Origin with the Host header is NOT enough
  // (a DNS rebinding page controls both), so the list is explicit.
  const server = http.createServer((req, res) => {
    route(req, res).catch((e) => {
      console.error("request failed:", e && e.message);
      if (!res.headersSent) send(res, 500, { error: "Internal server error" });
    });
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000; server.keepAliveTimeout = 5000;

  function allowed() {
    const addr = server.address();
    const port = addr && addr.port;
    const origins = new Set(extraOrigins);
    const hosts = new Set();
    for (const h of ["localhost", "127.0.0.1", "[::1]"]) { if (port) { origins.add(`http://${h}:${port}`); hosts.add(`${h}:${port}`); } }
    for (const o of extraOrigins) { try { hosts.add(new URL(o).host); } catch { /* ignore a malformed entry */ } }
    return { origins, hosts };
  }

  function clientIp(req) {
    if (trustProxy && req.headers["x-forwarded-for"]) return String(req.headers["x-forwarded-for"]).split(",")[0].trim();
    return req.socket.remoteAddress || "unknown";
  }

  function send(res, status, body, headers = {}) {
    const isObj = typeof body === "object" && body !== null && !Buffer.isBuffer(body);
    res.writeHead(status, {
      "Content-Type": isObj ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()", "Cache-Control": "no-store", ...headers,
    });
    res.end(isObj ? JSON.stringify(body) : body);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0, failed = false; const chunks = [];
      req.on("data", (c) => {
        if (failed) return;
        size += c.length;
        if (size > MAX_BODY) { failed = true; chunks.length = 0; reject(Object.assign(new Error("Request body too large"), { status: 413 })); }
        else chunks.push(c);
      });
      req.on("end", () => { if (!failed) resolve(Buffer.concat(chunks).toString("utf8")); });
      req.on("error", reject);
    });
  }

  // Dashboard data is private: bearer token when RELAY_ADMIN_TOKEN is set, otherwise direct loopback access only.
  function adminAllowed(req) {
    if (adminToken) {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
      if (!m) return false;
      const a = crypto.createHash("sha256").update(m[1]).digest(), b = crypto.createHash("sha256").update(adminToken).digest();
      return crypto.timingSafeEqual(a, b);
    }
    const proxied = req.headers["x-forwarded-for"] || req.headers.forwarded || req.headers["x-real-ip"];
    return LOOPBACK.has(req.socket.remoteAddress) && !proxied;
  }
  const denyAdmin = (res) => send(res, 401, { error: adminToken ? "Dashboard locked: send the admin token." : "Dashboard is available from this machine only. Set RELAY_ADMIN_TOKEN to enable remote access.", locked: true, mode: adminToken ? "token" : "local-only" }, adminToken ? { "WWW-Authenticate": "Bearer" } : {});

  function mcpCountsTicketCreation(body) {
    const msgs = Array.isArray(body) ? body : [body];
    return msgs.filter((m) => m && m.method === "tools/call" && m.params && m.params.name === "create_support_ticket").length;
  }

  async function route(req, res) {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;
    const ip = clientIp(req);

    if (p === "/health" || p === "/api/health") {
      return send(res, 200, { status: "ok", service: SERVER_INFO.name, version: SERVER_INFO.version,
        uptime_seconds: Math.round((Date.now() - startedAt) / 1000), knowledge_articles: kb.length,
        tickets: store.count(), site_key_configured: keyValid, storage: "local-jsonl" });
    }

    const { origins, hosts } = allowed();
    const origin = req.headers.origin;
    if (!hosts.has(String(req.headers.host || "").toLowerCase())) {
      return send(res, 403, { error: "Host not allowed. Set RELAY_ALLOWED_ORIGINS to the public origin of this deployment." });
    }

    if (p === "/api/mcp") {
      const h = { Vary: "Origin" };
      if (origin !== undefined) {
        if (!origins.has(origin)) return send(res, 403, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Origin not allowed" } }, h);
        Object.assign(h, { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] || "content-type, accept, mcp-protocol-version",
          "Access-Control-Expose-Headers": "mcp-session-id", "Access-Control-Max-Age": "600" });
      }
      if (req.method === "OPTIONS") return send(res, 204, "", h);
      if (req.method !== "POST") return send(res, 405, { error: "Use POST for the MCP endpoint." }, { ...h, Allow: "POST, OPTIONS" });
      if (generalLimit(ip)) return send(res, 429, { error: "Too many requests. Please slow down." }, { ...h, "Retry-After": "60" });
      if (!/json/i.test(req.headers["content-type"] || "")) return send(res, 415, { error: "Content-Type must be application/json." }, h);
      let body;
      try { body = JSON.parse(await readBody(req)); }
      catch (e) {
        if (e.status === 413) return send(res, 413, { error: "Request body too large." }, { ...h, Connection: "close" });
        return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, h);
      }
      const creates = mcpCountsTicketCreation(body);
      for (let i = 0; i < creates; i++) {
        if (ticketLimit(ip)) return send(res, 429, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Too many ticket requests. Please try again later." } }, { ...h, "Retry-After": "600" });
      }
      const out = await handleHttpPost(req.headers, body, store);
      return out.body === null ? send(res, out.status, "", h) : send(res, out.status, out.body, h);
    }

    if (req.method === "GET" && p === "/api/config") return send(res, 200, { site_key_configured: keyValid, categories: CATEGORIES, knowledge_articles: kb.length, dashboard_mode: adminToken ? "token" : "local-only" });
    if (req.method === "GET" && p === "/api/knowledge") return send(res, 200, { articles: kb.map(({ id, category, title, summary }) => ({ id, category, title, summary })) });
    if (req.method === "GET" && p === "/api/insights") return adminAllowed(req) ? send(res, 200, insights(store)) : denyAdmin(res);
    if (req.method === "GET" && p === "/api/tickets") {
      if (!adminAllowed(req)) return denyAdmin(res);
      const list = store.readAll().reverse().slice(0, 50).map(({ fingerprint, contact_email, ...t }) => ({ ...t, has_contact: Boolean(contact_email) }));
      return send(res, 200, { tickets: list });
    }
    if (req.method === "GET" && p === "/.well-known/tensorpass-site.txt") {
      // AI Connect's documented domain proof for Explore. Only meaningful once deployed on your own domain.
      return keyValid ? send(res, 200, `tensorpass-key=${siteKey}\n`) : send(res, 404, { error: "No site key configured" });
    }
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Method not allowed" });

    if (p === "/" || p === "/index.html") return send(res, 200, indexHtml, { "Content-Type": MIME[".html"] });
    let rel; try { rel = decodeURIComponent(p); } catch { return send(res, 400, { error: "Bad request" }); }
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!rel.includes("\0") && file.startsWith(PUBLIC_DIR + path.sep) && file !== path.join(PUBLIC_DIR, "index.html") && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return send(res, 200, fs.readFileSync(file), { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    }
    return send(res, 404, { error: "Not found" });
  }

  return { server, store };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 4700;
  const host = process.env.HOST || "127.0.0.1";
  const { server } = createApp();
  server.listen(port, host, () => {
    console.log(`Relay Support Desk running at http://localhost:${port} (bound to ${host}; health: /health)`);
    if (!process.env.TENSORPASS_SITE_KEY) console.log("No TENSORPASS_SITE_KEY set: the AI Connect chat will load without a site key.");
  });
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}

module.exports = { createApp };
