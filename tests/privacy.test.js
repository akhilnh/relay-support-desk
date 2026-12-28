"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { scan } = require("../src/privacy");
const { startServer, WireClient } = require("./_helpers");

// [text, expected finding or null]. Pattern matching is best effort; see README limitations.
const MUST_FLAG = [
  ["my password is Tr0ub4dor&3", "password"], ["password:hunter2", "password"], ["pw is hunter2", "password"], ["the password hunter2 doesn't work", "password"],
  ["verification code is 482913", "authentication code"], ["use code 482913 to verify", "authentication code"], ["my otp: 118204", "authentication code"], ["passcode 482913", "authentication code"], ["my pin is 4821", "authentication code"],
  ["sk-proj-abcdefghijklmnopqrstu", "API key"], ["AKIAABCDEFGHIJKLMNOP", "API key"], ["ghp_abcdefghijklmnopqrstuvwx1234", "API key"], ["api key: abcd1234efgh5678", "API key"],
  ["Authorization: Bearer abcdefghijklmnop1234567890", "access token"], ["Authorization: Basic dXNlcjpwYXNzd29yZA==", "access token"],
  ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def", "access token"], ["session token = a1b2c3d4e5f6g7h8", "access token"],
  ["recovery phrase: apple river stone cloud", "recovery phrase"], ["my seed phrase is witch collapse practice feed shame open", "recovery phrase"],
  ["4111 1111 1111 1111", "payment card number"], ["card 4111-1111-1111-1111 exp 12/29", "payment card number"], ["5555555555554444", "payment card number"], ["378282246310005", "payment card number"],
  ["４１１１ １１１１ １１１１ １１１１", "payment card number"], ["4111\u200b1111\u200b1111\u200b1111", "payment card number"],
  ["cvv: 123", "card security code"], ["CVC 4421", "card security code"],
];
const MUST_NOT_FLAG = [
  "the password is incorrect", "password reset email never arrives", "I forgot my password", "error code 502 on the dashboard", "http code 403",
  "invoice 1234567890123456 was charged twice", "order number 4111111111111112", "last four digits 4242", "app version 2.4.1 on macOS 14",
  "I tried 3 times at 10:45", "the page shows a 6 digit box but nothing arrives", "token expired message appears",
];

test("detects the secret types Relay says it blocks", () => {
  for (const [text, type] of MUST_FLAG) assert.ok(scan(text).includes(type), `${JSON.stringify(text)} should flag ${type}, got ${JSON.stringify(scan(text))}`);
});

test("does not flag ordinary support language", () => {
  for (const text of MUST_NOT_FLAG) assert.deepEqual(scan(text), [], text);
});

test("known limitations stay documented: these are NOT detected", () => {
  // If one of these starts being detected, update the README limitations list.
  for (const t of ["p a s s w o r d is hunter2", "my pass-word hunter", "the secret is the name of my dog Rex", "four one one one"]) assert.deepEqual(scan(t), [], t);
});

test("secrets sent over MCP are rejected, never echoed, and never written to disk", async (t) => {
  const { port, dataDir, store } = await startServer(t);
  const c = new WireClient(port); await c.connect();
  const secrets = ["Tr0ub4dor&3", "482913", "sk-proj-abcdefghijklmnopqrstu", "4111111111111111", "witch collapse practice feed shame open", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def"];
  const carriers = (s) => [
    ["search_support_knowledge", { query: `login fails ${/\s/.test(s) ? "recovery phrase: " : /^\d{6}$/.test(s) ? "verification code is " : /^4111/.test(s) ? "card " : /^sk-/.test(s) ? "api key: " : /^eyJ/.test(s) ? "bearer " : "my password is "}${s}` }],
  ];
  for (const s of secrets) {
    for (const [name, args] of carriers(s)) {
      const r = await c.tool(name, args);
      assert.equal(r.isError, true, s); assert.match(r.text, /Privacy safeguard/); assert.ok(!r.text.includes(s), "echoed " + s);
    }
  }
  const base = { summary: "Cannot sign in", expected_behavior: "Sign in works", actual_behavior: "", steps_to_reproduce: ["Open sign-in"], user_confirmed: true };
  for (const field of ["summary", "actual_behavior", "error_message", "impact", "started_when"]) {
    const r = await c.tool("create_support_ticket", { ...base, actual_behavior: "fails", [field]: "it says wrong. my password is Tr0ub4dor&3" });
    assert.equal(r.isError, true, field); assert.ok(!r.text.includes("Tr0ub4dor"), "echo in " + field);
  }
  const r2 = await c.tool("create_support_ticket", { ...base, actual_behavior: "fails", troubleshooting_tried: [{ step: "typed password: Tr0ub4dor&3", result: "did_not_help" }] });
  assert.equal(r2.isError, true);
  const r3 = await c.tool("structure_support_report", { summary: "x", unknown_extra_field: "api key: abcd1234efgh5678" });
  assert.equal(r3.isError, true, "secrets in unexpected fields are scanned too");
  assert.equal(store.count(), 0);
  assert.ok(!fs.existsSync(path.join(dataDir, "tickets.jsonl")), "nothing written");
});
