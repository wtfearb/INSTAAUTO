/**
 * Opens the app in a real browser (the Chrome or Edge already on this computer, hidden, with its own
 * empty profile) and clicks it like a person would. Needs no extra package.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { APP, sleep } from "./lib";

const PLACES = [
  process.env.E2E_BROWSER,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];

/** Runs in the page. Finds what a person sees: by its words, its label or its placeholder. */
const FINDERS = `
  window.__seen = (el) => el.getClientRects().length > 0;
  window.__words = (el) => (el.innerText || el.getAttribute("aria-label") || el.title || "").replace(/\\s+/g, " ").trim();
  window.__area = (within) => {
    const named = [...document.querySelectorAll('[role="group"]')].filter((e) => __seen(e) && e.getAttribute("aria-label") === within);
    if (named.length) return named;
    const all = [...document.querySelectorAll("section, form, .py-2\\\\.5, .py-3, .rounded-lg, .rounded-md, li, tr")]
      .filter((e) => __seen(e) && e.innerText.includes(within));
    return all.sort((a, b) => a.innerText.length - b.innerText.length);
  };
  window.__in = (within, pick) => {
    const areas = within ? __area(within) : [document.body];
    for (const a of areas) { const hit = pick(a); if (hit) return hit; }
    return null;
  };
  window.__button = (name, within) => __in(within, (a) => {
    const all = [...a.querySelectorAll("button, a")].filter(__seen);
    return all.find((b) => __words(b) === name) ?? all.find((b) => __words(b).startsWith(name));
  });
  window.__field = (name, within) => __in(within, (a) => {
    const label = [...a.querySelectorAll("label")].find((l) => __seen(l) && __words(l).startsWith(name));
    return label?.querySelector("input, select, textarea")
      ?? [...a.querySelectorAll("input, select, textarea")].find((e) => e.placeholder?.startsWith(name) || e.getAttribute("aria-label")?.startsWith(name) || e.name === name);
  });
`;

export class Browser {
  private id = 0;
  private waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  /** Errors the page threw or logged. */
  errors: string[] = [];
  /** What the next "Are you sure?" gets. */
  confirm = true;
  asked: string[] = [];

  private constructor(private chrome: ChildProcess, private ws: WebSocket, private profile: string) {
    ws.onmessage = (m) => {
      const d = JSON.parse(String(m.data));
      if (d.id) {
        const w = this.waiting.get(d.id);
        this.waiting.delete(d.id);
        if (d.error) w?.no(new Error(d.error.message));
        else w?.ok(d.result);
      } else if (d.method === "Runtime.exceptionThrown") {
        this.errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
      } else if (d.method === "Page.javascriptDialogOpening") {
        this.asked.push(d.params.message);
        void this.cdp("Page.handleJavaScriptDialog", { accept: this.confirm });
      }
    };
  }

  static async open(): Promise<Browser> {
    const exe = PLACES.find((p) => p && existsSync(p));
    if (!exe) throw new Error("No Chrome or Edge found. Set E2E_BROWSER to its path.");
    const profile = mkdtempSync(path.join(tmpdir(), "instaauto-browser-"));
    const chrome = spawn(exe, [
      "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
      "--no-default-browser-check", "--disable-extensions", "--window-size=1280,1600", "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"] });
    const port = await new Promise<string>((ok, no) => {
      let out = "";
      chrome.stderr!.on("data", (c) => {
        out += c;
        const m = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(out);
        if (m) ok(m[1]!);
      });
      chrome.on("exit", () => no(new Error(`The browser didn't start: ${out.slice(0, 300)}`)));
      setTimeout(() => no(new Error("The browser didn't start in 20 seconds")), 20_000).unref();
    });
    const pages = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
    const ws = new WebSocket(pages.find((p) => p.type === "page")!.webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    const b = new Browser(chrome, ws, profile);
    await b.cdp("Page.enable");
    await b.cdp("Runtime.enable");
    await b.cdp("Network.enable");
    await b.cdp("Page.addScriptToEvaluateOnNewDocument", { source: FINDERS });
    return b;
  }

  cdp(method: string, params: object = {}): Promise<any> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, no) => this.waiting.set(id, { ok, no }));
  }

  async js<T = any>(code: string): Promise<T> {
    const r = await this.cdp("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value as T;
  }

  /** Waits until the code is true in the page; false after the time is up. */
  async until(code: string, ms = 8000): Promise<boolean> {
    const end = Date.now() + ms;
    for (;;) {
      if (await this.js<boolean>(`Boolean(${code})`).catch(() => false)) return true;
      if (Date.now() > end) return false;
      await sleep(50);
    }
  }

  async goto(url: string): Promise<void> {
    await this.cdp("Page.navigate", { url: "about:blank" });
    await this.cdp("Page.navigate", { url: url.startsWith("http") ? url : `${APP}${url}` });
    // React has to be listening before a click means anything.
    if (!(await this.until(`document.readyState === "complete" && [...document.querySelectorAll("button, form, main, body > *")].some((e) => Object.keys(e).some((k) => k.startsWith("__react")))`, 30_000))) {
      throw new Error(`${url} did not load`);
    }
  }

  text = () => this.js<string>(`document.body.innerText`);
  sees = (words: string, ms = 8000) => this.until(`document.body.innerText.includes(${JSON.stringify(words)})`, ms);
  gone = (words: string, ms = 8000) => this.until(`!document.body.innerText.includes(${JSON.stringify(words)})`, ms);

  /** A real mouse click on a button or link, found by its words. */
  async click(name: string, within?: string): Promise<void> {
    const find = `__button(${JSON.stringify(name)}, ${JSON.stringify(within ?? null)})`;
    if (!(await this.until(`(() => { const b = ${find}; return b && !b.disabled; })()`))) {
      throw new Error(`No button "${name}"${within ? ` near "${within}"` : ""} that can be clicked. The page says:\n${(await this.text()).slice(0, 900)}`);
    }
    await this.mouse(find);
  }

  async mouse(find: string): Promise<void> {
    const at = await this.js<{ x: number; y: number }>(`(() => { const e = ${find}; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const ev = { x: at.x, y: at.y, button: "left", clickCount: 1 };
    await this.cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...ev });
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...ev });
  }

  /** Two clicks faster than any answer can come back. */
  async clickTwice(name: string, within?: string): Promise<void> {
    await this.click(name, within);
    const find = `__button(${JSON.stringify(name)}, ${JSON.stringify(within ?? null)})`;
    if (await this.js<boolean>(`Boolean(${find})`)) await this.mouse(find);
  }

  /** Makes the page's next answer from this address come late, or fail. Lasts until the page is opened again. */
  async nextAnswer(path: string, what: { late?: number; fail?: string }): Promise<void> {
    await this.js(`(() => {
      const real = window.fetch; let used = false;
      window.fetch = async (...a) => {
        if (used || !String(a[0]).includes(${JSON.stringify(path)})) return real(...a);
        used = true;
        if (${JSON.stringify(what.fail ?? null)}) return new Response(JSON.stringify({ ok: false, error: ${JSON.stringify(what.fail ?? "")} }), { status: 500 });
        const res = await real(...a);
        await new Promise((r) => setTimeout(r, ${what.late ?? 0}));
        return res;
      };
    })()`);
  }

  /** Looks only in the closest area around those words, so a neighbour's button doesn't count. */
  canClick = (name: string, within?: string) =>
    this.js<boolean>(`(() => {
      const area = ${within ? `__area(${JSON.stringify(within)})[0]` : "document.body"};
      const b = area && [...area.querySelectorAll("button, a")].find((x) => __seen(x) && __words(x).startsWith(${JSON.stringify(name)}));
      return Boolean(b && !b.disabled);
    })()`);

  /** Types into a field, or picks an option by its words, or ticks a box. */
  async fill(name: string, value: string | boolean, within?: string): Promise<void> {
    const find = `__field(${JSON.stringify(name)}, ${JSON.stringify(within ?? null)})`;
    if (!(await this.until(find))) throw new Error(`No field "${name}"${within ? ` near "${within}"` : ""}`);
    if (typeof value === "boolean") {
      if ((await this.js<boolean>(`${find}.checked`)) !== value) await this.mouse(find);
      return;
    }
    // A list that is still loading has no options to pick yet.
    await this.until(`${find}.tagName !== "SELECT" || [...${find}.options].some((o) => o.text.trim().startsWith(${JSON.stringify(value)}))`);
    await this.js(`(() => {
      const e = ${find}, v = ${JSON.stringify(value)};
      const to = e.tagName === "SELECT" ? ([...e.options].find((o) => o.text.trim() === v) ?? [...e.options].find((o) => o.text.trim().startsWith(v)))?.value : v;
      if (to === undefined) throw new Error("No option " + v + " in: " + [...e.options].map((o) => o.text).join(" | "));
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value").set.call(e, to);
      e.dispatchEvent(new Event(e.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    })()`);
  }

  value = (name: string, within?: string) =>
    this.js<string>(`(() => { const e = __field(${JSON.stringify(name)}, ${JSON.stringify(within ?? null)}); return e?.tagName === "SELECT" ? e.selectedOptions[0]?.text : e?.type === "checkbox" ? String(e.checked) : e?.value; })()`);

  async signIn(password = process.env.ADMIN_PASSWORD ?? "admin_pw"): Promise<void> {
    await this.goto("/admin/login");
    await this.fill("Password", password);
    await this.click("Sign in");
    if (!(await this.sees("Sign out", 30_000))) throw new Error(`Couldn't sign in: ${await this.text()}`);
  }

  async close(): Promise<void> {
    const ended = new Promise((r) => this.chrome.once("exit", r));
    await this.cdp("Browser.close").catch(() => null);
    await Promise.race([ended, sleep(3000)]);
    this.chrome.kill();
    try { rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still in use: the system clears its temp folder */ }
  }
}
