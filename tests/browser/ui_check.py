#!/usr/bin/env python3
"""Browser checks for the Relay UI with Playwright (Chromium). Run: python3 tests/browser/ui_check.py
Needs: pip install playwright && playwright install chromium. Exit code 1 if any check fails.
The AI Connect script comes from a CDN. If it is unreachable, the chat itself is NOT exercised
and the page's fallback notice is checked instead."""
import json, os, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SHOTS = os.path.join(ROOT, "docs", "screenshots")
os.makedirs(SHOTS, exist_ok=True)
results = []

def check(name, ok, detail=""):
    results.append({"check": name, "pass": bool(ok), "detail": str(detail)[:300]})
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail and not ok else ""))

def start(port, env_extra=None):
    env = dict(os.environ, PORT=str(port), RELAY_DATA_DIR=tempfile.mkdtemp(), **(env_extra or {}))
    p = subprocess.Popen(["node", "src/server.js"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1); return p
        except Exception: time.sleep(0.1)
    p.kill(); raise RuntimeError("server did not start")

LUM = """(sel) => { const el = document.querySelector(sel); if (!el) return null;
  const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d', {willReadFrequently:true});
  const rgb = (css) => { g.clearRect(0,0,1,1); g.fillStyle = '#000'; g.fillStyle = css; g.fillRect(0,0,1,1); const d = g.getImageData(0,0,1,1).data; return [d[0],d[1],d[2],d[3]/255]; };
  const fg = rgb(getComputedStyle(el).color);
  let bg = [255,255,255,0], n = el;
  while (n && bg[3] < 1) { const b = rgb(getComputedStyle(n).backgroundColor); if (b[3] > 0) bg = b[3] >= 1 ? b : bg; n = n.parentElement; }
  if (bg[3] < 1) bg = rgb(getComputedStyle(document.body).backgroundColor);
  const L = (c) => { const f = (v) => { v/=255; return v<=0.03928? v/12.92 : Math.pow((v+0.055)/1.055,2.4); }; return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]); };
  const a = L(fg), b = L(bg); return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05); }"""

def run():
    port = 4721
    srv = start(port)
    base = f"http://127.0.0.1:{port}"
    try:
        with sync_playwright() as pw:
            exe = os.environ.get("CHROMIUM_PATH")
            browser = pw.chromium.launch(executable_path=exe) if exe else pw.chromium.launch()
            for label, vp, scheme in [("desktop", {"width": 1280, "height": 800}, "light"), ("mobile", {"width": 390, "height": 844}, "light"), ("desktop-dark", {"width": 1280, "height": 800}, "dark")]:
                ctx = browser.new_context(viewport=vp, color_scheme=scheme, is_mobile=(label == "mobile"), has_touch=(label == "mobile"))
                page = ctx.new_page()
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and "Failed to load resource" not in m.text and errors.append(m.text))
                page.goto(base, wait_until="load")
                page.wait_for_timeout(3500)
                check(f"[{label}] no uncaught script errors", not errors, errors)
                check(f"[{label}] no horizontal overflow", page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), page.evaluate("[document.documentElement.scrollWidth, window.innerWidth]"))
                check(f"[{label}] aiconnect-chat element present with documented attributes", page.evaluate("""() => { const e = document.querySelector('aiconnect-chat'); return !!e && e.getAttribute('variant')==='popup' && e.getAttribute('mcp')==='/api/mcp' && e.hasAttribute('system'); }"""))
                loaded = page.evaluate("!!customElements.get('aiconnect-chat')")
                if not loaded:
                    check(f"[{label}] chat-load fallback notice is shown when the CDN script cannot load", page.is_visible("#chat-help"))
                for sel in (".lede", ".muted", "h1", ".btn.primary", ".badge"):
                    ratio = page.evaluate(LUM, sel)
                    if ratio is not None: check(f"[{label}] contrast {sel} >= 4.5", ratio >= 4.5, round(ratio, 2))
                check(f"[{label}] header status pills have text for assistive tech", page.evaluate("[...document.querySelectorAll('.pill')].every(p => p.textContent.trim().length > 3)"))
                if label == "mobile":
                    check("[mobile] navigation stays reachable", page.is_visible("nav a[href='#builder']"))
                    small = page.evaluate("[...document.querySelectorAll('button, a.btn, nav a, .chip, summary')].filter(e => e.offsetParent && (e.getBoundingClientRect().height < 36)).map(e => e.textContent.trim().slice(0,20))")
                    check("[mobile] tap targets at least 36px tall", not small, small)
                page.screenshot(path=os.path.join(SHOTS, f"{label}-top.png"), full_page=False)
                if label == "desktop":
                    # keyboard: skip link first, then every tabbable control has a name and a visible focus ring
                    page.keyboard.press("Tab")
                    check("[desktop] first Tab stop is the skip link", page.evaluate("document.activeElement.className") == "skip")
                    unnamed, noring, seen = [], [], set()
                    for _ in range(60):
                        info = page.evaluate("""() => { const e = document.activeElement; if (!e || e === document.body) return null;
                          const name = (e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].textContent) || e.textContent || e.getAttribute('placeholder') || '').trim();
                          const cs = getComputedStyle(e); const vis = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 || cs.boxShadow !== 'none';
                          return { tag: e.tagName, id: e.id || e.className, name, vis, visible: !!(e.offsetParent || e.getClientRects().length) }; }""")
                        if not info: break
                        key = info["tag"] + info["id"]
                        if key in seen: break
                        seen.add(key)
                        if info["visible"]:
                            if not info["name"]: unnamed.append(key)
                            if not info["vis"]: noring.append(key)
                        page.keyboard.press("Tab")
                    check("[desktop] tabbable controls all have an accessible name", not unnamed, unnamed)
                    check("[desktop] tabbable controls all show a focus indicator", not noring, noring)
                    check("[desktop] exactly one h1", page.evaluate("document.querySelectorAll('h1').length") == 1)
                    check("[desktop] every input has a label", page.evaluate("[...document.querySelectorAll('input, textarea, select')].every(i => i.type==='hidden' || (i.labels && i.labels.length) || i.getAttribute('aria-label'))"))
                    # ---- report builder flow
                    check("[desktop] builder empty state visible first", page.is_visible("#out-empty"))
                    page.click("#btn-check")
                    check("[desktop] checking with no summary shows an error", "summary" in page.inner_text("#out-body").lower())
                    page.fill("#f-summary", "The app keeps crashing")
                    page.click("#btn-check"); page.wait_for_selector("text=Needs more information")
                    body = page.inner_text("#out-body")
                    check("[desktop] vague report lists required follow-up questions", "expected behavior" in body.lower() and "steps to reproduce" in body.lower())
                    check("[desktop] focus moves to the results", page.evaluate("document.activeElement.id") == "out-body")
                    check("[desktop] ticket button disabled until confirmed", page.is_disabled("#btn-ticket"))
                    page.click("#btn-search"); page.wait_for_selector("#out-body .art")
                    check("[desktop] guidance search shows KB article for a crash", "crash" in page.inner_text("#out-body").lower())
                    page.fill("#f-expected", "Settings opens"); page.fill("#f-actual", "App closes without a message")
                    page.fill("#f-steps", "Open the app\nClick the profile icon\nChoose Settings")
                    page.fill("#f-os", "macOS 14"); page.fill("#f-ver", "2.4.1"); page.select_option("#f-freq", "sometimes")
                    page.click("#btn-check"); page.wait_for_selector("text=Ready for ticket")
                    check("[desktop] complete report becomes ready and asks about the intermittent pattern", "works vs fails" in page.inner_text("#out-body").lower() or "different about the times" in page.inner_text("#out-body").lower())
                    page.check("#f-confirm")
                    check("[desktop] ticket button enabled after confirmation", page.is_enabled("#btn-ticket"))
                    page.click("#btn-ticket"); page.wait_for_selector(".ref")
                    ref = page.inner_text(".ref")
                    import re
                    check("[desktop] ticket reference shown with the expected format", re.match(r"^RLY-\d{8}-[A-Z0-9]{5}$", ref))
                    page.wait_for_timeout(500)
                    check("[desktop] dashboard shows the new ticket", ref in page.inner_text("#tickets"))
                    check("[desktop] dashboard counts update", page.inner_text("#stats .stat b >> nth=0") == "1")
                    # duplicate
                    page.check("#f-confirm"); page.click("#btn-ticket"); page.wait_for_selector("text=Already exists")
                    page.wait_for_timeout(400)
                    check("[desktop] duplicate report is not re-created (same ref, still 1 ticket)", ref in page.inner_text("#out-body") and page.inner_text("#stats .stat b >> nth=0") == "1")
                    # secret handling in UI
                    page.fill("#f-actual", "I typed my password is Tr0ub4dor&3"); page.click("#btn-check"); page.wait_for_selector(".alert")
                    txt = page.inner_text("#out-body")
                    check("[desktop] secret is rejected in the UI and not echoed", "Privacy safeguard" in txt and "Tr0ub4dor" not in txt)
                    # steps unknown
                    page.fill("#f-actual", "It does not work"); page.fill("#f-steps", ""); page.check("#f-stepsunknown")
                    page.click("#btn-check"); page.wait_for_selector("text=needs follow-up")
                    check("[desktop] 'cannot describe steps' flags follow-up and is ready for a ticket", "Customer could not describe the steps" in page.inner_text("#out-body"))
                    # error state: MCP failure
                    page.route("**/api/mcp", lambda r: r.abort())
                    page.click("#btn-check"); page.wait_for_selector(".alert")
                    check("[desktop] network failure shows an error state", "went wrong" in page.inner_text("#out-body").lower())
                    page.unroute("**/api/mcp")
                    # KB search
                    page.wait_for_selector("#kb-list .art")
                    n_all = page.locator("#kb-list .art").count()
                    page.fill("#kb-q", "sync"); n_sync = page.locator("#kb-list .art").count()
                    check("[desktop] knowledge-base search filters articles", 0 < n_sync < n_all, (n_sync, n_all))
                    page.fill("#kb-q", "zzzzqq"); check("[desktop] knowledge-base empty state", "No articles match" in page.inner_text("#kb-list"))
                    page.fill("#kb-q", ""); page.click("#kb-chips button:has-text('billing')")
                    check("[desktop] category chip filters", page.locator("#kb-list .art").count() == 2)
                    page.screenshot(path=os.path.join(SHOTS, "desktop-builder-ticket.png"), clip=None, full_page=True)
                if label == "mobile":
                    page.fill("#f-summary", "Upload stalls at 40 percent"); page.click("#btn-check"); page.wait_for_selector("#out-body .badge")
                    check("[mobile] builder works at phone width", True)
                    check("[mobile] no overflow after results", page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"))
                    page.screenshot(path=os.path.join(SHOTS, "mobile-builder.png"), full_page=True)
                ctx.close()
            # empty dashboard state in a fresh server
            browser.close()
    finally:
        srv.kill()

    # locked dashboard (token mode) in a second server
    srv2 = start(4722, {"RELAY_ADMIN_TOKEN": "test-token-123"})
    try:
        with sync_playwright() as pw:
            exe = os.environ.get("CHROMIUM_PATH")
            browser = pw.chromium.launch(executable_path=exe) if exe else pw.chromium.launch()
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.goto("http://127.0.0.1:4722", wait_until="load"); page.wait_for_selector("#locked:not([hidden])")
            check("[token mode] dashboard shows locked state", "locked" in page.inner_text("#locked").lower())
            page.fill("#admin-token", "wrong"); page.click("#unlock button"); page.wait_for_timeout(600)
            check("[token mode] wrong token stays locked", page.is_visible("#locked"))
            page.fill("#admin-token", "test-token-123"); page.click("#unlock button"); page.wait_for_selector("#locked", state="hidden")
            check("[token mode] correct token unlocks and shows the empty state", "No tickets yet" in page.inner_text("#tickets"))
            page.screenshot(path=os.path.join(SHOTS, "dashboard-empty.png"), full_page=False)
            browser.close()
    finally:
        srv2.kill()
    failed = [r for r in results if not r["pass"]]
    json.dump(results, open(os.path.join(ROOT, "docs", "BROWSER_RESULTS.json"), "w"), indent=1)
    print(f"\n{len(results) - len(failed)}/{len(results)} browser checks passed")
    sys.exit(1 if failed else 0)

run()
