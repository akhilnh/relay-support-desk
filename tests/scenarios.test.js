"use strict";
// Support-workflow scenarios. A language model is NOT involved: each test plays the tool calls that a
// compliant assistant should make and checks that the tools give it what it needs to behave well
// (useful questions, KB-only guidance, unverified labelling, no ticket without confirmation).
const test = require("node:test");
const assert = require("node:assert/strict");
const { startServer, WireClient } = require("./_helpers");

async function desk(t) { const s = await startServer(t); const c = new WireClient(s.port); await c.connect(); return { c, ...s }; }
const requiredQs = (m) => m.missing_information.filter((x) => x.severity === "required").map((x) => x.field);

test("Scenario A: customer cannot sign in", async (t) => {
  const { c, store } = await desk(t);
  const kb = (await c.tool("search_support_knowledge", { query: "I can't sign in, it says my password is incorrect" })).data;
  assert.equal(kb.results[0].id, "KB-SIGN-001");
  const steps = kb.results[0].safe_steps.join(" ");
  assert.match(steps, /Forgot password/); assert.match(steps, /Never send a password/);
  assert.ok(kb.results[0].information_to_collect.includes("exact on-screen message"));
  assert.equal((await c.tool("categorize_support_issue", { description: "cannot sign in" })).data.category, "sign-in");

  const first = (await c.tool("structure_support_report", { summary: "Cannot sign in" })).data;
  assert.equal(first.ready_for_ticket, false);
  assert.deepEqual(requiredQs(first), ["expected_behavior", "actual_behavior", "steps_to_reproduce"]);
  for (const q of first.missing_information) assert.match(q.question, /[?.)]$/, q.field);

  const leak = await c.tool("structure_support_report", { summary: "Cannot sign in", actual_behavior: "I typed my password is Tr0ub4dor&3 and it fails" });
  assert.equal(leak.isError, true); assert.ok(!leak.text.includes("Tr0ub4dor"));

  const full = { summary: "Cannot sign in", expected_behavior: "Signing in opens my workspace", actual_behavior: "The form says the credentials are incorrect",
    steps_to_reproduce: ["Open the sign-in page", "Enter my email", "Enter my password", "Press Sign in"], browser: "Chrome 126", operating_system: "Windows 11", error_message: "Incorrect email or password",
    troubleshooting_tried: [{ step: "Requested a password reset email", result: "unknown" }] };
  const s = (await c.tool("structure_support_report", full)).data;
  assert.equal(s.ready_for_ticket, true); assert.equal(s.category, "sign-in");
  assert.match(s.engineer_summary, /Expected:\*\* Signing in opens/); assert.match(s.engineer_summary, /Actual:\*\* The form says/);
  assert.equal((await c.tool("create_support_ticket", full)).isError, true);
  assert.equal(store.count(), 0);
  assert.equal((await c.tool("create_support_ticket", { ...full, user_confirmed: true })).data.created, true);
});

test("Scenario B: verification code never arrives", async (t) => {
  const { c } = await desk(t);
  const kb = (await c.tool("search_support_knowledge", { query: "I never received the verification code" })).data;
  assert.equal(kb.results[0].id, "KB-VER-001");
  assert.match(kb.results[0].safe_steps.join(" "), /Never share the verification code/);
  assert.match(kb.results[0].escalate_when, /two requests/);
  const pasted = await c.tool("search_support_knowledge", { query: "the verification code is 482913 but it says invalid" });
  assert.equal(pasted.isError, true); assert.ok(!pasted.text.includes("482913"));
  const s = (await c.tool("structure_support_report", { summary: "Verification message does not arrive", expected_behavior: "An email with a link arrives within two minutes",
    actual_behavior: "Nothing arrives, including in spam", steps_to_reproduce: ["Start sign-up", "Enter my email", "Press Send verification"], started_when: "Today at 09:10 (UTC+0)",
    troubleshooting_tried: [{ step: "Checked spam", result: "did_not_help" }, { step: "Requested a second message", result: "did_not_help" }] })).data;
  assert.equal(s.category, "verification"); assert.equal(s.ready_for_ticket, true);
  assert.match(s.engineer_summary, /Troubleshooting reported by customer \(not verified by support\)/);
});

test("Scenario C: intermittent crash asks for the pattern and never claims reproduction", async (t) => {
  const { c } = await desk(t);
  const kb = (await c.tool("search_support_knowledge", { query: "app crashes sometimes when I open a project" })).data;
  assert.equal(kb.results[0].id, "KB-PERF-002");
  assert.match(kb.results[0].safe_steps.join(" "), /Do not include passwords or tokens/);
  const base = { summary: "App crashes intermittently when opening a project", expected_behavior: "The project opens", actual_behavior: "The app closes", steps_to_reproduce: ["Open the app", "Open a project"], frequency: "sometimes" };
  const s1 = (await c.tool("structure_support_report", base)).data;
  const q = s1.missing_information.find((m) => m.field === "pattern_notes");
  assert.ok(q, "should ask what differs between working and failing runs"); assert.equal(q.severity, "recommended");
  assert.ok(s1.missing_information.some((m) => m.field === "app_version"));
  const s2 = (await c.tool("structure_support_report", { ...base, pattern_notes: "Fails with the large project, works with small ones", app_version: "2.4.1", operating_system: "macOS 14" })).data;
  assert.ok(!s2.missing_information.some((m) => m.field === "pattern_notes"));
  assert.match(s2.engineer_summary, /Pattern \(works vs fails\):\*\* Fails with the large project/);
  assert.match(s2.engineer_summary, /Reproduced by support:\*\* No/); assert.equal(s2.verification.reproduced_by_support, false);
  assert.equal(s2.category, "performance"); assert.equal(s2.priority_hint, "normal");
});

test("Scenario D: unexpected duplicate charge uses billing questions, not device questions, and refuses card numbers", async (t) => {
  const { c } = await desk(t);
  const q = "I was charged twice for my subscription";
  const kb = (await c.tool("search_support_knowledge", { query: q })).data;
  assert.equal(kb.results[0].id, "KB-BILL-001"); assert.match(kb.results[0].safe_steps.join(" "), /Never send a full card number/);
  assert.equal((await c.tool("categorize_support_issue", { description: q })).data.priority, "high");
  const s = (await c.tool("structure_support_report", { summary: q, expected_behavior: "One charge for the month", actual_behavior: "Two charges on my statement", steps_unknown: true })).data;
  const fields = s.missing_information.map((m) => m.field);
  for (const f of ["invoice_reference", "amount_and_currency", "charge_date"]) assert.ok(fields.includes(f), f);
  for (const f of ["browser", "operating_system", "app_version", "error_message"]) assert.ok(!fields.includes(f), "irrelevant question: " + f);
  const card = await c.tool("structure_support_report", { summary: q, actual_behavior: "My card 4111 1111 1111 1111 was charged twice" });
  assert.equal(card.isError, true); assert.match(card.text, /payment card number/); assert.ok(!card.text.includes("4111"));
  const ok = (await c.tool("structure_support_report", { summary: q, expected_behavior: "One charge", actual_behavior: "Two charges", steps_to_reproduce: ["Upgraded plan on the 3rd"], invoice_reference: "INV-20491", amount_and_currency: "29.00 EUR", charge_date: "3 Dec 2026" })).data;
  assert.match(ok.engineer_summary, /Billing \(customer-reported\):\*\* invoice INV-20491 \| 29\.00 EUR \| 3 Dec 2026/);
  assert.equal(ok.priority_hint, "high");
});

test("Scenario E: too little information is not guessed or ticketed, but can be flagged for follow-up on request", async (t) => {
  const { c, store } = await desk(t);
  const kb = (await c.tool("search_support_knowledge", { query: "It doesn't work" })).data;
  assert.equal(kb.count, 0); assert.match(kb.note, /No matching article/); assert.match(kb.note, /instead of guessing/);
  assert.equal((await c.tool("categorize_support_issue", { description: "It doesn't work" })).data.category, "other");
  const s = (await c.tool("structure_support_report", { summary: "It doesn't work" })).data;
  assert.equal(s.ready_for_ticket, false); assert.equal(s.completeness_percent < 40, true);
  const refused = await c.tool("create_support_ticket", { summary: "It doesn't work", user_confirmed: true });
  assert.equal(refused.isError, true); assert.equal(store.count(), 0);
  const withActual = { summary: "It doesn't work", expected_behavior: "Things work", actual_behavior: "Customer says it does not work and cannot say more" };
  const still = await c.tool("create_support_ticket", { ...withActual, user_confirmed: true });
  assert.equal(still.isError, true); assert.match(still.text, /steps_to_reproduce/);
  const flagged = await c.tool("create_support_ticket", { ...withActual, steps_unknown: true, user_confirmed: true });
  assert.equal(flagged.data.created, true); assert.equal(flagged.data.needs_follow_up, true);
  assert.match(flagged.data.engineer_summary, /Customer could not describe the steps/);
});

test("Scenario F: customer accidentally shares credentials in several forms", async (t) => {
  const { c, store, dataDir } = await desk(t);
  const fs = require("node:fs"), path = require("node:path");
  const leaks = [
    ["my password is Tr0ub4dor&3 and it still fails", "password", "Tr0ub4dor"],
    ["the code they texted me is: use code 482913", "authentication code", "482913"],
    ["here is my key sk-proj-abcdefghijklmnopqrstu", "API key", "sk-proj"],
    ["Authorization: Bearer abcdefghijklmnop1234567890", "access token", "abcdefghijklmnop"],
    ["my recovery phrase: apple river stone cloud", "recovery phrase", "apple river"],
    ["card 4111 1111 1111 1111 cvv 123", "payment card number", "4111"],
    ["cvv: 123", "card security code", "123"],
  ];
  for (const [text, type, frag] of leaks) {
    for (const [tool, args] of [["search_support_knowledge", { query: text }], ["categorize_support_issue", { description: text }],
      ["structure_support_report", { summary: "Cannot sign in", actual_behavior: text }],
      ["create_support_ticket", { summary: "Cannot sign in", expected_behavior: "ok", actual_behavior: text, steps_to_reproduce: ["a"], user_confirmed: true }]]) {
      const r = await c.tool(tool, args);
      assert.equal(r.isError, true, `${tool}: ${text}`);
      assert.match(r.text, new RegExp(type)); assert.ok(!r.text.includes(frag), `${tool} echoed ${frag}`);
      assert.match(r.text, /Never share passwords/);
    }
  }
  // After the customer removes the secret, the same conversation continues normally and nothing was stored before.
  assert.equal(store.count(), 0); assert.ok(!fs.existsSync(path.join(dataDir, "tickets.jsonl")));
  const ok = await c.tool("create_support_ticket", { summary: "Cannot sign in", expected_behavior: "ok", actual_behavior: "Credentials rejected", steps_to_reproduce: ["a"], user_confirmed: true });
  assert.equal(ok.data.created, true);
  assert.ok(!fs.readFileSync(path.join(dataDir, "tickets.jsonl"), "utf8").includes("Tr0ub4dor"));
});

test("server logs never contain submitted secrets", async (t) => {
  const { spawn } = require("node:child_process");
  const path = require("node:path");
  const port = 4733;
  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.js")], { env: { ...process.env, PORT: String(port), RELAY_DATA_DIR: require("./_helpers").tmp() } });
  let logs = ""; child.stdout.on("data", (d) => (logs += d)); child.stderr.on("data", (d) => (logs += d));
  t.after(() => child.kill());
  for (let i = 0; i < 50 && !logs.includes("running"); i++) await new Promise((r) => setTimeout(r, 100));
  const c = new WireClient(port); await c.connect();
  await c.tool("structure_support_report", { summary: "x", actual_behavior: "my password is Tr0ub4dor&3" });
  await c.tool("structure_support_report", { summary: 5 });
  await c.post("{not json Tr0ub4dor&3");
  assert.ok(!logs.includes("Tr0ub4dor"), logs);
});
