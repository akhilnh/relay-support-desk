"use strict";
(function () {
  const $ = (s) => document.querySelector(s);
  const h = (tag, props, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) { if (k === "class") el.className = v; else if (v !== undefined && v !== false) el.setAttribute(k, v); }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  let rid = 0;
  const toast = (m) => { const t = $("#toast"); t.textContent = m; t.classList.add("show"); setTimeout(() => t.classList.remove("show"), 3200); };

  async function rpc(method, params) {
    const res = await fetch("/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method, params }) });
    if (!res.ok) throw new Error(res.status === 429 ? "Too many requests. Please wait a moment." : `Server returned ${res.status}.`);
    const j = await res.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  }
  async function tool(name, args) {
    const r = await rpc("tools/call", { name, arguments: args });
    const text = r.content && r.content[0] ? r.content[0].text : "";
    if (r.isError) { const e = new Error(text); e.tool = true; throw e; }
    return JSON.parse(text);
  }
  const adminHeaders = () => { const t = sessionStorage.getItem("relay-admin-token"); return t ? { authorization: "Bearer " + t } : {}; };
  const getJSON = async (u, headers) => {
    const r = await fetch(u, { headers });
    if (!r.ok) { const e = new Error(`Request failed (${r.status})`); e.status = r.status; try { e.body = await r.json(); } catch { /* not JSON */ } throw e; }
    return r.json();
  };

  // status pills
  const setPill = (id, state, label) => { const p = $(id); p.dataset.state = state; p.querySelector("b").textContent = label; };
  getJSON("/health").then((d) => setPill("#pill-server", "ok", "Server ok · " + d.knowledge_articles + " articles")).catch(() => setPill("#pill-server", "bad", "Server unreachable"));
  const checkWallet = () => {
    const found = Boolean(window.aiwallet);
    setPill("#pill-wallet", found ? "ok" : "warn", found ? "AI Wallet detected" : "AI Wallet not detected");
    $("#wallet-help").hidden = found;
  };
  checkWallet(); setTimeout(checkWallet, 1500);
  window.addEventListener("load", () => setTimeout(() => { if (!customElements.get("aiconnect-chat")) $("#chat-help").hidden = false; }, 3000));

  // report builder
  const form = $("#report-form");
  function collect() {
    const f = new FormData(form); const o = {};
    for (const [k, v] of f.entries()) { const t = String(v).trim(); if (t && k !== "steps") o[k] = t; }
    if ($("#f-stepsunknown").checked) o.steps_unknown = true;
    const steps = String(f.get("steps") || "").split("\n").map((s) => s.trim()).filter(Boolean);
    if (steps.length) o.steps_to_reproduce = steps;
    return o;
  }
  const out = $("#out-body");
  function show(...nodes) { $("#out-empty").hidden = true; out.hidden = false; out.setAttribute("tabindex", "-1"); out.replaceChildren(...nodes.flat().filter(Boolean)); }
  const focusOut = () => out.focus({ preventScroll: false });
  const err = (e) => h("div", { class: "alert", role: "alert" }, e.tool ? e.message : "Something went wrong: " + e.message);
  const busy = () => show(h("div", { class: "skeleton" }), h("div", { class: "skeleton" }), h("div", { class: "skeleton" }));
  const sevClass = { high: "bad", normal: "warn", low: "ok" };

  function renderStructured(s) {
    const nodes = [
      h("div", {}, h("span", { class: "badge" }, s.category), h("span", { class: "badge " + (sevClass[s.priority_hint] || "") }, "priority: " + s.priority_hint), h("span", { class: "badge " + (s.ready_for_ticket ? "ok" : "warn") }, s.ready_for_ticket ? "Ready for ticket" : "Needs more information"), s.needs_follow_up ? h("span", { class: "badge warn" }, "needs follow-up") : null),
      h("div", { class: "meter", role: "img", "aria-label": "Completeness " + s.completeness_percent + " percent" }, h("div", { style: "width:" + s.completeness_percent + "%" })),
      h("p", { class: "muted small" }, "Completeness " + s.completeness_percent + "%. " + s.next_step),
    ];
    if (s.missing_information.length) {
      nodes.push(h("h3", {}, "Ask next"));
      s.missing_information.forEach((m) => nodes.push(h("div", { class: "gap " + (m.severity === "required" ? "req" : "rec") }, h("b", {}, m.severity + " · " + m.field.replace(/_/g, " ")), m.question)));
    }
    nodes.push(h("h3", {}, "Engineer summary"), h("pre", { class: "sum" }, s.engineer_summary.replace(/\*\*/g, "")));
    return nodes;
  }

  $("#btn-check").onclick = async () => {
    const a = collect();
    if (!a.summary) { show(h("div", { class: "alert", role: "alert" }, "Add a one-line problem summary first.")); return; }
    busy();
    try { show(...renderStructured(await tool("structure_support_report", a))); } catch (e) { show(err(e)); } focusOut();
  };

  const articleNode = (a) => h("div", { class: "art" }, h("span", { class: "badge" }, a.category), h("h4", {}, a.title), h("p", { class: "muted small" }, a.summary),
    a.safe_steps ? h("ol", {}, a.safe_steps.map((s) => h("li", {}, s))) : null,
    a.information_to_collect ? h("p", { class: "small" }, h("b", {}, "Collect: "), a.information_to_collect.join(", ")) : null,
    a.escalate_when ? h("p", { class: "small" }, h("b", {}, "Escalate when: "), a.escalate_when) : null);

  $("#btn-search").onclick = async () => {
    const a = collect(); const q = [a.summary, a.actual_behavior, a.error_message].filter(Boolean).join(". ");
    if (!q) { show(h("div", { class: "alert", role: "alert" }, "Describe the problem first.")); return; }
    busy();
    try {
      const [r, c] = await Promise.all([tool("search_support_knowledge", { query: q }), tool("categorize_support_issue", { description: q })]);
      show(h("div", {}, h("span", { class: "badge" }, c.category), h("span", { class: "badge" }, c.confidence + " confidence"), c.recurring ? h("span", { class: "badge warn" }, "recurring · " + c.recent_tickets_in_category + " tickets") : null),
        h("h3", {}, r.count ? "Matching guidance" : "No matching article"),
        r.count ? r.results.map(articleNode) : h("p", { class: "muted" }, r.note));
    } catch (e) { show(err(e)); }
    focusOut();
  };

  const confirmBox = $("#f-confirm"), ticketBtn = $("#btn-ticket");
  confirmBox.onchange = () => { ticketBtn.disabled = !confirmBox.checked; };
  ticketBtn.onclick = async () => {
    const a = collect(); a.user_confirmed = confirmBox.checked; busy();
    try {
      const t = await tool("create_support_ticket", a);
      show(h("div", { class: "okbox" }, h("div", {}, t.created ? "Ticket created" : "Already exists"), h("div", { class: "ref" }, t.ref), h("p", { class: "small" }, t.message)),
        t.engineer_summary ? h("pre", { class: "sum" }, t.engineer_summary.replace(/\*\*/g, "")) : null);
      confirmBox.checked = false; ticketBtn.disabled = true; toast("Saved " + t.ref); loadDashboard();
    } catch (e) { show(err(e)); }
    focusOut();
  };

  // dashboard
  async function loadDashboard() {
    try {
      const [ins, tk] = await Promise.all([getJSON("/api/insights", adminHeaders()), getJSON("/api/tickets", adminHeaders())]);
      $("#locked").hidden = true;
      const stats = $("#stats"); stats.replaceChildren(
        ...[["Total tickets", ins.total], ["Last 7 days", ins.last_7_days], ["High priority", ins.by_priority.high || 0], ["Recurring categories", ins.recurring.length]].map(([l, v]) => h("div", { class: "stat" }, h("b", {}, v), h("span", {}, l))));
      const cats = Object.entries(ins.by_category).sort((a, b) => b[1] - a[1]); const max = Math.max(1, ...cats.map((c) => c[1]));
      $("#cats").replaceChildren(...(cats.length ? cats.map(([c, n]) => h("div", { class: "bar-row" }, h("span", {}, c), h("div", {}, h("i", { style: "width:" + (n / max) * 100 + "%" })), h("b", {}, n))) : [h("p", { class: "muted" }, "No tickets yet. Create one from the report builder or the assistant.")]));
      $("#recurring").replaceChildren(...(ins.recurring.length ? ins.recurring.map((r) => h("div", { class: "gap rec" }, h("b", {}, "recurring"), r.category + ": " + r.count + " tickets. Consider a help-page update or a fix at the cause.")) : [h("p", { class: "muted" }, "Nothing recurring yet. A category appears here once it has two or more tickets.")]));
      $("#tickets").replaceChildren(tk.tickets.length ? h("table", {}, h("thead", {}, h("tr", {}, ["Reference", "Created", "Category", "Priority", "Summary"].map((x) => h("th", {}, x)))),
        h("tbody", {}, tk.tickets.map((t) => h("tr", {}, h("td", { class: "mono" }, t.ref), h("td", {}, new Date(t.created_at).toLocaleString()), h("td", {}, t.category), h("td", {}, h("span", { class: "badge " + (sevClass[t.priority] || "") }, t.priority)), h("td", {}, t.report.summary))))) : h("p", { class: "muted" }, "No tickets yet."));
    } catch (e) {
      if (e.status === 401) {
        $("#locked").hidden = false; $("#locked-msg").textContent = (e.body && e.body.error) || "The dashboard is locked.";
        $("#unlock").hidden = !(e.body && e.body.mode === "token");
        for (const id of ["#stats", "#cats", "#recurring", "#tickets"]) $(id).replaceChildren();
      } else $("#tickets").replaceChildren(h("div", { class: "alert", role: "alert" }, "Could not load the dashboard: " + e.message));
    }
  }
  $("#unlock").addEventListener("submit", (ev) => { ev.preventDefault(); sessionStorage.setItem("relay-admin-token", $("#admin-token").value); $("#admin-token").value = ""; loadDashboard(); });
  $("#btn-refresh").onclick = () => { loadDashboard(); toast("Dashboard refreshed"); };
  loadDashboard();

  // knowledge base
  let articles = [], cat = "all";
  const chips = $("#kb-chips"), list = $("#kb-list");
  function renderKb() {
    const q = $("#kb-q").value.trim().toLowerCase();
    const rows = articles.filter((a) => (cat === "all" || a.category === cat) && (!q || (a.title + " " + a.summary + " " + a.category).toLowerCase().includes(q)));
    list.replaceChildren(...(rows.length ? rows.map((a) => h("div", { class: "art" }, h("span", { class: "badge" }, a.category), h("h4", {}, a.title), h("p", { class: "muted small" }, a.summary), h("p", { class: "mono small muted" }, a.id))) : [h("p", { class: "muted" }, "No articles match. Try fewer words or another category.")]));
  }
  getJSON("/api/knowledge").then((d) => {
    articles = d.articles; const cats = ["all", ...new Set(articles.map((a) => a.category))];
    chips.replaceChildren(...cats.map((c) => { const b = h("button", { class: "chip", type: "button", "aria-pressed": String(c === cat) }, c); b.onclick = () => { cat = c; chips.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x.textContent === c))); renderKb(); }; return b; }));
    renderKb();
  }).catch((e) => list.replaceChildren(h("div", { class: "alert", role: "alert" }, "Could not load the knowledge base: " + e.message)));
  $("#kb-q").addEventListener("input", renderKb);
})();
