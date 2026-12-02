"""
Browser run: the real React app (Vite dev server) against the isolated backend, in three engines.
Chrome is the installed Google Chrome; Firefox and WebKit are Playwright's builds (WebKit is the engine
behind Safari, not Safari itself). Every page load is checked for JavaScript errors, failed API calls and
a blank screen; mobile width is checked for horizontal scrolling.

  PLAYWRIGHT_BROWSERS_PATH=<dir> e2e-venv/bin/python backend/e2e/browser.py
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).parent))

import flows  # noqa: E402
from harness import ROOT, Db, Results, Server, free_port  # noqa: E402

OUT = Path(__file__).parent / "results"
PAGES = ["/dashboard", "/workspace", "/overview", "/projects", "/issues", "/bugs", "/calendar", "/workload", "/employees",
         "/departments", "/leave", "/time", "/reports", "/notifications", "/settings/notifications", "/profile"]
ROLE_KEYS = ["sa", "hr", "pa", "mgr", "qa", "dev", "viewer"]
LANDING = {"sa": "/overview", "dev": "/workspace"}
# "closed before the connection is established": React StrictMode (dev server only) mounts the live-notification
# provider twice, so the first socket is closed while connecting. Not ignored blindly: every role run asserts that
# exactly one notification socket is open at the end.
SOCKET_SPY = ("const W = window.WebSocket; window.__ws = []; window.WebSocket = function (...a) { const w = new W(...a); "
              "window.__ws.push(w); return w; }; window.WebSocket.prototype = W.prototype; "
              "Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });")
IGNORED_CONSOLE = ("WebSocket is closed before the connection is established", "Failed to load resource", "Download the React DevTools", "[vite]", "React Router Future Flag", "favicon")


def start_vite(backend: str):
    port = free_port()
    env = {**os.environ, "VITE_BACKEND_URL": backend}
    proc = subprocess.Popen(["npx", "vite", "--port", str(port), "--strictPort"], cwd=ROOT / "frontend", env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://localhost:{port}"
    for _ in range(120):
        try:
            if requests.get(base + "/login", timeout=1).status_code == 200:
                return proc, base
        except requests.RequestException:
            time.sleep(0.25)
    raise RuntimeError("vite did not start")


def main():
    from playwright.sync_api import sync_playwright

    results = Results()
    server = Server()
    server.start()
    ctx = flows.Ctx(server, results)
    ctx.db = Db(server.db_path)
    print("Building data through the API…", flush=True)
    for fn in (flows.onboarding, flows.projects_and_tasks, flows.bugs, flows.leave, flows.timesheets):
        fn(ctx)
    vite, web = start_vite(server.base)
    shots = OUT / "screens"
    shots.mkdir(parents=True, exist_ok=True)
    matrix, blocked = {}, {}
    try:
        with sync_playwright() as pw:
            engines = {
                "Chrome (installed)": lambda: pw.chromium.launch(channel="chrome", headless=True),
                "Firefox (Playwright)": lambda: pw.firefox.launch(headless=True),
                "WebKit / Safari engine (Playwright)": lambda: pw.webkit.launch(headless=True),
            }
            for engine, launch in engines.items():
                print(f"\n{engine}", flush=True)
                try:
                    browser = launch()
                except Exception as e:  # noqa: BLE001 - an engine that can't start on this machine is not an app result
                    blocked[engine] = str(e).splitlines()[0]
                    print(f"  – not run: {blocked[engine]}", flush=True)
                    continue
                roles = ROLE_KEYS if engine.startswith("Chrome") else ["sa", "dev", "qa"]
                for key in roles:
                    with results.case(f"B-{engine.split()[0]}-{key}", "Browser", f"{engine}: {key} signs in and opens every page"):
                        matrix[(engine, key)] = run_role(results, browser, web, key, shots if engine.startswith("Chrome") else None, ctx)
                if engine.startswith("Chrome"):
                    mobile(results, browser, web)
                    session_expiry(results, browser, web)
                capabilities(results, browser, web, engine, server)
                browser.close()
    finally:
        vite.terminate()
        server.stop()
    OUT.mkdir(exist_ok=True)
    (OUT / "browser-latest.json").write_text(json.dumps({"cases": results.cases, "blocked_engines": blocked, "pages": {f"{e}|{k}": v for (e, k), v in matrix.items()}}, indent=2, default=str))
    failed = [c for c in results.cases if c["status"] != "PASS"]
    print(f"\n{len(results.cases) - len(failed)}/{len(results.cases)} passed")
    return 1 if failed else 0


def login(page, web, key):
    page.goto(web + "/login")
    page.fill("#email", flows.email_of(key) if key != "sa" else "e2e.superadmin@example.com")
    page.fill("#password", flows.PASSWORD if key != "sa" else page.context._sa_password)
    page.click("button.btn-primary")
    page.wait_for_url(lambda u: "/login" not in u and not u.rstrip("/").endswith(web.split("//")[1]), timeout=15000)
    page.wait_for_load_state("networkidle")


def watch(page, sink):
    page.on("pageerror", lambda e: sink.append(f"JS error: {e}"))
    page.on("console", lambda m: m.type == "error" and not any(x in m.text for x in IGNORED_CONSOLE) and sink.append(f"console: {m.text[:90]} … {m.text[-160:]}"))
    page.on("response", lambda r: "/api/" in r.url and r.status >= 400 and sink.append(f"HTTP {r.status} {r.request.method} /api/{r.url.split('/api/')[1][:90]} (page {page.url.split('//')[1].split('/', 1)[-1]})"))


def run_role(r, browser, web, key, shots, ctx):
    context = browser.new_context(viewport={"width": 1366, "height": 860})
    context._sa_password = ctx.server.admin_password
    context.add_init_script(SOCKET_SPY)
    page = context.new_page()
    problems = []
    watch(page, problems)
    login(page, web, key)
    landed = page.url.replace(web, "")
    r.check(landed.split("?")[0] == LANDING.get(key, "/dashboard"), f"lands on {LANDING.get(key, '/dashboard')}", landed)
    visited = {}
    for path in PAGES:
        page.goto(web + path)
        page.wait_for_load_state("networkidle")
        text = page.locator("#root").inner_text(timeout=5000)
        final = page.url.replace(web, "").split("?")[0]
        visited[path] = final
        if len(text.strip()) < 40:
            problems.append(f"blank screen on {path}")
        if shots and key in ("sa", "dev", "hr"):
            page.screenshot(path=str(shots / f"{key}{path.replace('/', '_')}.png"))
    page.wait_for_timeout(1500)
    live = page.evaluate("window.__ws.filter(w => w.url.includes('/ws/notifications/') && w.readyState === 1).length")
    r.check(live == 1, "exactly one live notification connection in the tab", live)
    # Restricted pages must not open for people without access.
    if key in ("dev", "viewer", "qa"):
        r.check(visited["/overview"] != "/overview", f"{key} is redirected away from the company overview", visited["/overview"])
    if key == "viewer":
        r.check(visited["/reports"] != "/reports", "viewer has no reports", visited["/reports"])
    r.check(not problems, f"{len(PAGES)} pages with no JS errors, no failed API calls and no blank screen", problems[:8])
    context.close()
    return visited


def mobile(r, browser, web):
    with r.case("B-mobile", "Browser", "Phone width (390 px): no sideways scrolling on main pages"):
        context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        context._sa_password = None
        page = context.new_page()
        page.goto(web + "/login")
        page.fill("#email", flows.email_of("mgr"))
        page.fill("#password", flows.PASSWORD)
        page.click("button.btn-primary")
        page.wait_for_url(lambda u: "/login" not in u, timeout=15000)
        wide = {}
        for path in ["/dashboard", "/issues", "/bugs", "/leave", "/time", "/reports", "/notifications"]:
            page.goto(web + path)
            page.wait_for_load_state("networkidle")
            over = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            if over > 1:
                wide[path] = over
        context.close()
        r.check(not wide, "no page wider than the screen", wide)


def session_expiry(r, browser, web):
    with r.case("B-session", "Browser", "Expired session: the app signs the person out instead of breaking"):
        context = browser.new_context()
        page = context.new_page()
        page.goto(web + "/login")
        expired = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ0b2tlbl90eXBlIjoiYWNjZXNzIiwiZXhwIjoxLCJ1c2VyX2lkIjoxfQ.x"
        page.evaluate(f"localStorage.setItem('tracker.access', '{expired}'); localStorage.setItem('tracker.refresh', 'expired')")
        page.goto(web + "/dashboard")
        page.wait_for_url(lambda u: "/login" in u, timeout=10000)
        r.check("/login" in page.url, "back on the sign-in page", page.url)
        r.check(page.evaluate("localStorage.getItem('tracker.access')") is None, "stale tokens cleared")
        context.close()


def capabilities(r, browser, web, engine, server):
    name = engine.split()[0]
    with r.case(f"B-{name}-push", "Browser", f"{engine}: service worker and Web Push support"):
        context = browser.new_context()
        try:
            context.grant_permissions(["notifications"], origin=web)
            granted = True
        except Exception as e:  # noqa: BLE001
            granted = f"not grantable in automation: {str(e)[:80]}"
        page = context.new_page()
        page.goto(web + "/login")
        info = page.evaluate("""async (key) => {
            const out = { sw: 'serviceWorker' in navigator, push: 'PushManager' in window, notification: 'Notification' in window,
                          permission: window.Notification ? Notification.permission : 'n/a' };
            if (!out.sw) return out;
            try {
                const reg = await navigator.serviceWorker.register('/sw.js');
                await navigator.serviceWorker.ready;
                out.registered = !!reg.active || !!reg.installing || !!reg.waiting;
                if (out.push) {
                    const pad = '='.repeat((4 - key.length % 4) % 4);
                    const raw = atob((key + pad).replace(/-/g, '+').replace(/_/g, '/'));
                    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, c => c.charCodeAt(0)) });
                    out.endpointHost = new URL(sub.endpoint).host;
                    await sub.unsubscribe();
                }
            } catch (e) { out.error = String(e).slice(0, 160); }
            return out;
        }""", server.vapid_public)
        context.close()
        r.current["detail"] = {"permission_grant": granted, **info}
        r.check(info["sw"], "service workers supported", info)
        r.check(info.get("registered"), "our service worker (/sw.js) installs", info)
        # Subscribing needs the browser vendor's push service, which headless automation usually lacks.
        if info.get("endpointHost"):
            r.current["detail"]["push_subscription"] = f"real subscription created at {info['endpointHost']}"
        else:
            r.current["detail"]["push_subscription"] = f"not available in headless automation: {info.get('error') or 'PushManager missing'}"


if __name__ == "__main__":
    sys.exit(main())
