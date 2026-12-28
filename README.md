# Relay: Global Support Desk

Relay turns an unclear customer complaint ("the app keeps crashing") into a **structured, reproducible engineering report**, and creates a ticket only when the customer explicitly asks for one.

It is a portfolio prototype built on the open-source [TensorPass AI Connect](https://github.com/tensorpass/aiconnect) SDK: the chat is the `<aiconnect-chat>` Web Component, and the support tools run on Relay's own MCP server.

> **Not an official product.** Relay is an independent prototype by [akhilnh](https://github.com/akhilnh). It is not a TensorPass product, not affiliated with TensorPass, and not a contribution to the AI Connect repository. The product ("Relay Workspace"), knowledge base and tickets are fictional sample data, and nothing connects to any real company's support system.

## Contents
[What it does](#what-it-does) · [Quick start](#quick-start) · [Architecture](#architecture) · [AI Connect and MCP](#ai-connect-and-mcp-integration) · [Configuration](#configuration) · [Testing](#testing) · [Privacy and security](#privacy-and-security) · [Known limitations](#known-limitations) · [Deployment](#deployment) · [AI assistance](#ai-assistance-disclosure)

## What it does

1. Understands a customer's problem in plain language and asks at most two focused questions at a time.
2. **Searches the knowledge base before suggesting anything** (`search_support_knowledge`).
3. Gives one safe, reversible troubleshooting step at a time and never assumes its result.
4. Collects only the relevant environment details: browser, operating system, app version, exact error text, frequency, start time. Billing questions ask for invoice, amount and dates instead of device details.
5. Separates **expected** from **actual** behaviour and records numbered reproduction steps. If the customer cannot describe the steps, the ticket is flagged `needs_follow_up` instead of inventing steps.
6. Produces a concise engineer summary (`structure_support_report`) that labels everything as customer-reported and unverified and states "Reproduced by support: No".
7. Categorises issues and tracks recurring ones (`categorize_support_issue`, `list_recurring_issues`, dashboard).
8. Creates a ticket with a unique reference such as `RLY-20261228-7K3QH` only after explicit confirmation (`create_support_ticket`).

The web page also has a **report builder** (works without any AI account, calls the same MCP tools), a **ticket dashboard** and a searchable **knowledge base**.

## Quick start

Requirements: Node.js 20 or newer. Relay has **no npm dependencies**, so there is nothing to install.

```bash
unzip relay-support-desk.zip && cd relay-support-desk
npm test                       # unit, protocol, scenario, privacy, security tests
npm start                      # http://localhost:4700  (health: /health)
```

`npm start` does not read `.env` by itself; use `node --env-file=.env src/server.js` or export the variables.

### Try the live chat (manual step, needs your own AI account)

1. Install AI Wallet: [Chrome Web Store](https://github.com/tensorpass/aiconnect#try-it-in-one-minute) / Firefox Add-ons, or the TensorPass app on iPhone, iPad or Android (links in the AI Connect README).
2. In the wallet, connect an AI account you already have (ChatGPT, Claude, Gemini, OpenRouter, an API key, or TensorPass's plan).
3. Optional but recommended: create a site key with `npx @tensorpass/aiconnect site-key localhost` (works on `http://localhost` at any port) and start Relay with `TENSORPASS_SITE_KEY=tpk_...`.
4. Open http://localhost:4700, click the chat button, and approve the site in the wallet when asked.
5. Try the scripted conversations in [docs/MANUAL_TEST_PLAN.md](docs/MANUAL_TEST_PLAN.md). The assistant should ask follow-ups, call the tools (shown with friendly labels), and only create a ticket when you ask. Open DevTools, Network, and confirm POSTs to `/api/mcp` return 200.

This live path has **not** been run by the author of this code, because it needs a user-authorised AI account and the CDN script. See [Known limitations](#known-limitations).

## Architecture

```
Browser page ──<aiconnect-chat mcp="/api/mcp">──▶ AI Wallet ──▶ visitor's own AI provider
      │                                               ▲
      └── SDK calls tools over HTTP from the page ────┘ (tool loop runs in the page)
                     │
                     ▼
   POST /api/mcp  (src/mcp.js: JSON-RPC, MCP legacy-era Streamable HTTP, stateless)
                     │
        src/tools.js ── knowledge.js (search) · categorize.js · privacy.js (secret scan)
                     │                          store.js (append-only tickets.jsonl)
                     ▼
   GET /api/tickets, /api/insights (private) · /api/knowledge · /health
```

| File | Role |
|---|---|
| `src/server.js` | HTTP server, routing, Host/Origin checks, rate limits, dashboard access control, static files |
| `src/mcp.js` | MCP endpoint: initialize, ping, tools/list, tools/call, version header handling |
| `src/tools.js` | Tool definitions, JSON-schema argument validation, report structuring, ticket creation |
| `src/privacy.js` | Best-effort secret detection |
| `src/knowledge.js`, `knowledge-base.json` | 14 sample articles across 8 categories and keyword search |
| `src/categorize.js` | Category, confidence and priority hint |
| `src/store.js` | JSONL storage, unique references, cap |
| `src/system-prompt.js` | Behaviour rules given to the chat |
| `public/` | Interface (plain HTML, CSS, JS; no build step) |

Stack: Node.js `http` module, plain JavaScript, `node:test`, Playwright (Python) for browser checks, AI Connect Web Components from jsDelivr.

## AI Connect and MCP integration

**Web Component.** `public/index.html` loads `@tensorpass/aiconnect-elements@0.1` from jsDelivr and renders `<aiconnect-chat variant="popup" approval="ask" mcp="/api/mcp" system="..." suggestions="..." tool-labels="...">`, with `data-site-key` on the script tag when a valid `tpk_` key is configured. These are the attributes shown in the AI Connect README. If the script cannot load, the page shows a notice instead of failing silently.

**MCP endpoint.** AI Connect's `McpToolSource` connects over Streamable HTTP. The AI Connect docs describe a stateless server that answers GET with 405 and expects tool arguments to be validated by the server. Relay follows that:

| Requirement (MCP spec / AI Connect docs) | Relay |
|---|---|
| POST only; GET and DELETE answer 405 | Yes, with `Allow: POST, OPTIONS` |
| `initialize` negotiates version; `notifications/initialized` returns 202 with no body | Yes (2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05) |
| `MCP-Protocol-Version`: invalid gives 400, missing assumed 2025-03-26 | Yes |
| Requests return JSON or SSE | JSON only (`application/json`) |
| Tool failures are `isError` results the model can read; unknown tool is -32602 | Yes |
| Validate arguments against `inputSchema` | Yes (type, enum, range, required, items) |
| Validate `Origin`; 403 if invalid; preflight 204 with reflected request headers | Yes, against an explicit allow-list |
| Tool annotations (`readOnlyHint` etc.) and titles | Yes; `create_support_ticket` is not read-only |
| 2026-07-28 "modern" revision (no initialize, `Mcp-Method` headers) | **Not implemented.** Such requests get 400 with a non-modern error so a dual-era client falls back to `initialize`, as the spec describes for legacy servers |

Not implemented: SSE streaming, progress notifications, sessions, tasks, resources, prompts. The tools are fast, so none are needed. AI Connect's docs note that a JSON-only transport drops progress notifications, which only matters for tools running longer than about a minute.

**Why not the official SDK server?** The official TypeScript SDK is the usual choice, and AI Connect's own bookshop example uses it. The environment this project was built in had no access to the npm registry, so the SDK could not be installed or tested, and replacing a tested implementation with untested code would have lowered reliability. The hand-written endpoint is about 100 lines (`src/mcp.js`), is covered by wire-level tests that follow the official client's request sequence, and can be swapped for the SDK later because the tools are plain functions in `src/tools.js`. A test that drives the **official SDK client** is included (`npm run test:official`) but was **not executed**; see below.

**What is verified, and what is not**

| Claim | Status |
|---|---|
| Wire-level MCP behaviour above | Verified by automated tests that were run |
| Page markup uses the documented AI Connect element and script tag | Verified by tests that were run (markup only) |
| Official MCP SDK client works against `/api/mcp` | Test written, **not run** (SDK not installable in the build environment) |
| `<aiconnect-chat>` loads and calls the tools in a real browser with AI Wallet | **Not run.** Needs the CDN, a wallet and your AI account |
| The model follows the system prompt | **Not testable offline.** Tests check what the tools return, not model behaviour |

Note on confirmation: `create_support_ticket` requires `user_confirmed: true`; the model supplies that flag, so it is not proof of consent by itself. The page now sets `approval="ask"` on `<aiconnect-chat>` so AI Connect asks the visitor to approve tool calls. The markup and attribute are covered by an automated test, but the approval UI and its behaviour have **not yet been verified in a live browser**. Treat the approval prompt as an additional safeguard, not a substitute for the assistant asking clearly and receiving an explicit yes.

## Configuration

Copy `.env.example`. All variables are optional locally.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4700` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address; suitable for local and hosted deployments |
| `TENSORPASS_SITE_KEY` | empty | Public `tpk_` key. Also served at `/.well-known/tensorpass-site.txt` (the documented domain proof) |
| `RELAY_DATA_DIR` | `./data` | Where `tickets.jsonl` is written (file mode 0600) |
| `RELAY_ALLOWED_ORIGINS` | empty | **Required on a real domain.** Public origins for Host/Origin validation and CORS |
| `RELAY_ADMIN_TOKEN` | empty | Enables remote dashboard access with a bearer token |
| `RELAY_TRUST_PROXY` | empty | `1` to use `X-Forwarded-For` for rate limiting behind your own proxy |
| `RELAY_MAX_TICKETS` | `2000` | Prototype storage cap |

No secrets are embedded. The site key is public by design.

## Testing

```bash
npm test                  # all node:test suites (46 tests; 1 skipped without the official SDK)
npm run test:official     # needs: npm install --no-save @modelcontextprotocol/sdk@1
npm run test:browser      # needs: pip install playwright && playwright install chromium
```

The recorded results, including what could not be run, are in [docs/TEST_RESULTS.txt](docs/TEST_RESULTS.txt), with browser checks in `docs/BROWSER_RESULTS.json` and screenshots in `docs/screenshots/`.

| Suite | Covers |
|---|---|
| `unit.test.js` | Knowledge base, search, categorisation, schema validation, report structuring, tickets, store |
| `mcp-protocol.test.js` | Handshake, versions, tools/list, tools/call, errors, 405, batching, headers, CORS |
| `integration-flow.test.js` | Full flow over HTTP; page markup for AI Connect |
| `scenarios.test.js` | Scenarios A to F (sign-in, verification, intermittent crash, duplicate charge, insufficient information, accidentally shared credentials) and a log-leak test |
| `privacy.test.js` | 27 secrets that must be caught, 12 ordinary phrases that must not be, documented misses, no echo, nothing written |
| `security.test.js` | Host/Origin checks, dashboard access, rate limits, traversal, injection, headers, file permissions |
| `official-sdk.integration.test.mjs` | Official SDK client against the server (skipped unless installed) |
| `browser/ui_check.py` | Desktop, mobile and dark layouts, keyboard, labels, contrast, builder, ticket flow, KB search, error and empty states, locked dashboard |

The scenario tests simulate a compliant assistant calling the tools. **No language model is involved**, so they prove the tools give the model what it needs, not that a given model behaves well.

## Privacy and security

- **Secrets.** Passwords, one-time codes, recovery phrases, API keys, access tokens, card numbers and card security codes are detected in every tool input (including unexpected fields) before any processing. A match returns an error naming the type only; the value is never echoed, logged or stored. The system prompt also forbids asking for them.
- **Pattern-based detection is not complete protection.** It misses spaced-out or paraphrased secrets (for example "p a s s w o r d"), unlabelled passwords, secrets split across fields or messages, and unusual key formats; it can also flag harmless text such as "code 482913" for a promo. It lowers risk; it cannot guarantee that no secret is ever typed. Real deployments should add data-retention rules and treat the model provider's side separately, since the chat text goes to the visitor's AI provider before it reaches any tool.
- **Dashboard.** `/api/tickets` and `/api/insights` are private: reachable only from the same machine (not proxied) unless `RELAY_ADMIN_TOKEN` is set. The aggregate tool `list_recurring_issues` and the recurrence flag in `categorize_support_issue` are public by design and return counts only. Contact emails are never returned by any endpoint.
- **Transport.** Host and Origin allow-lists block DNS-rebinding and cross-origin calls (comparing Origin to Host is deliberately not trusted), 64 KB body limit, request timeouts, per-client rate limits (120 requests per minute; 10 ticket creations per 10 minutes), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and no stack traces in responses.
- **Injection.** The UI renders data with `textContent`; customer text is whitespace-collapsed so it cannot forge summary lines; storage is JSON Lines via `JSON.stringify`; static file serving rejects traversal.
- **Not done:** no Content-Security-Policy (the AI Connect bundle could not be tested under one), no HSTS (set it at your TLS proxy), no authentication for the public MCP endpoint (anyone who can reach it can create tickets within the rate limit), no encryption at rest, no data-retention job.

## Known limitations

- Prototype storage: one process, local JSONL file, 2000-ticket cap, no database, no email, no real ticketing integration.
- Keyword search over 14 sample articles; no semantic search. English only.
- The MCP server is hand-written and currently implements the legacy initialize-based MCP transport; the official-SDK test has not been run. The current AI Connect release also sends headers introduced by the 2026-07-28 MCP revision, so full compatibility with that transport revision remains unverified.
- Live AI Connect and AI Wallet behaviour is untested by the author. The Docker image is untested (no Docker in the build environment). The browser checks ran in headless Chromium with the CDN unreachable, so the real chat component was not loaded.
- Visual quality was checked with programmatic assertions and screenshots, not by human review.
- Ticket duplicate detection compares the summary, expected, actual and steps; a re-worded duplicate creates a new ticket.

## Deployment

The prototype is deployed at https://relay-support-desk.onrender.com. Its public health endpoint and configuration endpoint have been checked; the site key is configured. The live AI Connect conversation and tool-approval flow have not yet been verified in a real browser. The current Render free deployment reports `local-jsonl` storage: ticket data is not durable across service restarts, and the dashboard remains local-only unless an admin token is configured. Do not use this deployment for real customer data. For another Node 20 host, set `RELAY_ALLOWED_ORIGINS` to your public origin, terminate TLS in front, set `HOST`, `RELAY_ADMIN_TOKEN` and, behind a proxy, `RELAY_TRUST_PROXY=1`. Docker: `docker build -t relay . && docker run -p 4700:4700 -v relay-data:/data -e RELAY_ADMIN_TOKEN=... relay` (untested here; inside Docker the dashboard needs the admin token because requests are not loopback). To appear in AI Connect's Explore, publish the `tensorpass-key` line from `/.well-known/tensorpass-site.txt` on your own domain.

## AI assistance disclosure

This project was designed, written and tested with the help of **Perplexity**, an AI assistant, working from the official AI Connect and MCP documentation. The author is responsible for reviewing the code before submitting it. Sections of this README describing what was tested reflect commands that were actually run in the build environment.

## License

MIT. AI Connect is Apache-2.0 and is loaded from jsDelivr; none of its source is copied here.
