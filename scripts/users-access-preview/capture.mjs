#!/usr/bin/env node
// PREVIEW/TEST ONLY. Drives the installed Chrome binary headless with a throwaway
// profile and HOME over CDP (Node's built-in WebSocket; no dependencies). Every request
// that is not the isolated preview origin is failed by the Fetch domain and recorded.
// Animations are paused and seeked to fixed times so before/after frames are comparable.
//
//   node scripts/users-access-preview/capture.mjs capture <outDir> <set>   set: existing | feature
//   node scripts/users-access-preview/capture.mjs compare <beforeDir> <afterDir> <outDir>
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const CHROME = process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ORIGIN = `http://127.0.0.1:${process.env.USERS_ACCESS_PREVIEW_PORT ?? 4517}`;
const ENTRY = `${ORIGIN}/scripts/users-access-preview/index.html`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const profile = mkdtempSync("/private/tmp/zeroos-users-access-chrome-");
  mkdirSync(join(profile, "home"));
  const child = spawn(CHROME, [
    "--headless=new", `--user-data-dir=${join(profile, "data")}`, "--remote-debugging-port=0",
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
    "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
    "--password-store=basic", "--use-mock-keychain", "--hide-scrollbars", "--force-color-profile=srgb",
    "--mute-audio", "about:blank",
  ], { env: { PATH: process.env.PATH, HOME: join(profile, "home"), TMPDIR: profile }, stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = "";
    const t = setTimeout(() => reject(new Error("Chrome did not start")), 20_000);
    child.stderr.on("data", (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
  });
  const port = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message}`));
      else resolve(msg.result);
    } else if (msg.method) listeners.forEach((l) => l(msg));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const blocked = [];
  const allowed = [];
  listeners.push((msg) => {
    if (msg.method !== "Fetch.requestPaused") return;
    const url = msg.params.request.url;
    if (url.startsWith(`${ORIGIN}/`) || url.startsWith("data:")) {
      allowed.push(url);
      void send("Fetch.continueRequest", { requestId: msg.params.requestId });
    } else {
      blocked.push(url);
      void send("Fetch.failRequest", { requestId: msg.params.requestId, errorReason: "BlockedByClient" });
    }
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await send("Page.enable");
  await send("Runtime.enable");
  const close = async () => {
    try { await send("Browser.close"); } catch { /* closing */ }
    child.kill("SIGKILL");
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  };
  return { send, listeners, blocked, allowed, close, profile };
}

function driver(cdp, outDir) {
  const { send } = cdp;
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  const waitFor = async (expression, timeout = 15_000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await evaluate(`Boolean(${expression})`)) return; await sleep(80); }
    throw new Error(`Timed out waiting for ${expression}`);
  };
  const shots = [];
  const api = {
    evaluate, waitFor,
    async viewport(width, height, { mobile = false, scheme = "dark", reduce = false } = {}) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
      await send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
      await send("Emulation.setEmulatedMedia", { features: [
        { name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" },
      ] });
    },
    async open(query = "", ready = "document.querySelector('.zero-shell')", theme = "dark") {
      await send("Page.navigate", { url: "about:blank" });
      await sleep(200);
      await send("Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "all" });
      await send("Page.navigate", { url: `${ENTRY}${query}` });
      await waitFor(ready);
      await evaluate(`window.__zeroPreview?.store?.setState({ theme: ${JSON.stringify(theme)} }); true`);
      await evaluate("document.fonts.ready.then(() => true)");
      await sleep(500);
    },
    async state(js) { await evaluate(`(() => { const s = window.__zeroPreview.store; ${js} })()`); await sleep(350); },
    // Infinite animations (orb/rails) are seeked to t; finite ones finish unless `all`
    // is set, in which case every running animation/transition is sampled at t.
    async freeze(t = 0, all = false) {
      await evaluate(`document.getAnimations().forEach((a) => {
        if (${all} || a.effect?.getComputedTiming().iterations === Infinity) { a.pause(); a.currentTime = ${t}; } else a.finish();
      }); true`);
      await evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
    },
    async rect(selector) {
      const find = selector.startsWith("tab=")
        ? `[...document.querySelectorAll('[role=tab]')].find((n) => n.textContent.trim() === ${JSON.stringify(selector.slice(4))})`
        : selector.startsWith("text=")
        ? `[...document.querySelectorAll('button, a, [role=tab], [role=option]')].find((n) => n.offsetParent && n.textContent.trim() === ${JSON.stringify(selector.slice(5))})`
        : `document.querySelector(${JSON.stringify(selector)})`;
      return evaluate(`(() => { const e = ${find}; if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    },
    async hover(selector) {
      const r = await api.rect(selector);
      if (!r) throw new Error(`No element ${selector}`);
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x + r.width / 2, y: r.y + r.height / 2 });
    },
    async click(selector) {
      const r = await api.rect(selector);
      if (!r) throw new Error(`No element ${selector}`);
      const p = { x: r.x + r.width / 2, y: r.y + r.height / 2, button: "left", clickCount: 1 };
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...p });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p });
    },
    async type(text) { await send("Input.insertText", { text }); },
    async key(key, code = key, keyCode = 0, modifiers = 0) {
      const text = key === "Enter" ? "\r" : key.length === 1 ? key : undefined;
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(text ? { text } : {}) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers });
    },
    async shot(name, clip) {
      const params = { format: "png" };
      if (clip) params.clip = { ...clip, scale: 1 };
      const { data } = await send("Page.captureScreenshot", params);
      writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, "base64"));
      shots.push(name);
    },
    shots,
  };
  return api;
}

const pad = (r, n = 8) => ({ x: Math.max(0, r.x - n), y: Math.max(0, r.y - n), width: r.width + 2 * n, height: r.height + 2 * n });

// Existing screens: identical steps before and after product edits.
async function existing(d) {
  for (const scheme of ["dark", "light"]) {
    await d.viewport(1440, 900, { scheme });
    await d.open("", undefined, scheme);
    await d.freeze(0); await d.shot(`existing-chat-1440-${scheme}`);
    await d.state("s.getState().setAccess('admin'); s.setState({ nav: 'users' });");
    await d.freeze(0); await d.shot(`existing-users-1440-${scheme}`);
    await d.state("s.setState({ nav: 'overview' });");
    await d.freeze(0); await d.shot(`existing-admin-overview-1440-${scheme}`);
    await d.viewport(768, 1024, { scheme });
    await d.open("", undefined, scheme);
    await d.freeze(0); await d.shot(`existing-chat-768-${scheme}`);
    await d.viewport(390, 844, { mobile: true, scheme });
    await d.open("", undefined, scheme);
    await d.freeze(0); await d.shot(`existing-chat-390-${scheme}`);
  }
  await d.viewport(1440, 900, { reduce: true });
  await d.open();
  await d.freeze(0); await d.shot("existing-chat-1440-dark-reduced-motion");

  // Motion: orb, nav-row hover, composer controls and theme change, sampled at fixed times.
  await d.viewport(1440, 900);
  await d.open();
  const mark = pad(await d.rect(".zero-mark"), 14);
  for (const t of [0, 1850, 3700, 5550]) { await d.freeze(t); await d.shot(`motion-orb-${t}ms`, mark); }
  const sidebar = await d.rect("aside");
  const sideClip = { x: 0, y: 0, width: sidebar.width, height: Math.min(sidebar.height, 520) };
  await d.hover("text=Projects");
  for (const t of [0, 90, 180, 1150]) { await d.freeze(t); await d.shot(`motion-nav-row-hover-${t}ms`, sideClip); }
  await d.hover(".zero-new-chat");
  for (const t of [0, 1150, 2300]) { await d.freeze(t); await d.shot(`motion-new-chat-rail-hover-${t}ms`, sideClip); }
  const composer = pad(await d.rect(".zero-chat-composer"), 16);
  await d.hover("button[aria-label='Reasoning']");
  for (const t of [0, 120, 240, 1150]) { await d.freeze(t); await d.shot(`motion-composer-hover-${t}ms`, composer); }
  await d.click("textarea");
  for (const t of [0, 160, 600]) { await d.freeze(t); await d.shot(`motion-composer-focus-${t}ms`, composer); }
  await d.hover("main");
  const fromTheme = await d.evaluate("document.documentElement.dataset.theme");
  await d.click(".zero-theme-swap");
  for (const t of [0, 100, 200, 400, 900]) { await d.freeze(t, true); await d.shot(`motion-theme-change-from-${fromTheme}-${t}ms`); }
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "capture") {
    const [outDir, set = "existing"] = args;
    if (existsSync(outDir) && readdirSync(outDir).length) throw new Error(`Refusing to overwrite non-empty ${outDir}`);
    mkdirSync(outDir, { recursive: true });
    const cdp = await launch();
    const d = driver(cdp, outDir);
    let error = null;
    try {
      if (set === "existing") await existing(d);
      else if (set === "feature") await (await import("./featureScenarios.mjs")).feature(d, outDir);
      else throw new Error(`Unknown set ${set}`);
    } catch (e) { error = String(e?.stack ?? e); }
    const apiCalls = await d.evaluate("window.__previewApiCalls ?? []").catch(() => []);
    const result = {
      set, entry: ENTRY, chrome: CHROME, freshProfileDeleted: true, error,
      shots: d.shots, blockedRequests: cdp.blocked, allowedRequestCount: cdp.allowed.length,
      lastPageSyntheticApiCalls: apiCalls,
    };
    await cdp.close();
    writeFileSync(join(outDir, "capture-result.json"), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ set, shots: d.shots.length, blocked: cdp.blocked.length, error }, null, 2));
    if (error) process.exitCode = 1;
  } else if (mode === "compare") {
    const [before, after, outDir] = args;
    mkdirSync(outDir, { recursive: true });
    const cdp = await launch();
    const d = driver(cdp, outDir);
    await cdp.send("Page.navigate", { url: "about:blank" });
    const names = readdirSync(before).filter((f) => f.endsWith(".png"));
    const rows = [];
    for (const name of names) {
      if (!existsSync(join(after, name))) { rows.push({ name, result: "MISSING_AFTER" }); continue; }
      const a = readFileSync(join(before, name)).toString("base64");
      const b = readFileSync(join(after, name)).toString("base64");
      const r = await d.evaluate(`(async () => {
        const load = (s) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'data:image/png;base64,' + s; });
        const [a, b] = await Promise.all([load(${JSON.stringify(a)}), load(${JSON.stringify(b)})]);
        if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: [a.width, a.height, b.width, b.height] };
        const c = (i) => { const k = document.createElement('canvas'); k.width = i.width; k.height = i.height; const x = k.getContext('2d'); x.drawImage(i, 0, 0); return x.getImageData(0, 0, i.width, i.height); };
        const da = c(a).data, db = c(b).data; let diff = 0, max = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
        for (let p = 0; p < da.length; p += 4) {
          const m = Math.max(Math.abs(da[p]-db[p]), Math.abs(da[p+1]-db[p+1]), Math.abs(da[p+2]-db[p+2])); if (m > max) max = m;
          if (m > 2) { diff++; const i = p / 4, x = i % a.width, y = Math.floor(i / a.width); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        }
        return { width: a.width, height: a.height, differingPixels: diff, maxChannelDelta: max, region: diff ? [x0, y0, x1, y1] : null };
      })()`);
      rows.push({ name, ...r, result: r.sizeMismatch ? "SIZE_MISMATCH" : r.differingPixels === 0 ? "IDENTICAL" : "DIFFERS" });
    }
    await cdp.close();
    writeFileSync(join(outDir, "comparison.json"), JSON.stringify(rows, null, 2));
    console.log(JSON.stringify(rows.map((r) => `${r.result} ${r.name} ${r.differingPixels ?? ""} ${r.region ? r.region.join(",") : ""}`), null, 2));
  } else {
    console.error("usage: capture <outDir> <existing|feature> | compare <before> <after> <out>");
    process.exitCode = 2;
  }
}

await main();
