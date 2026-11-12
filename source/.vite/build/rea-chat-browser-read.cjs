"use strict";
// Chat read_webpage browser rendering (2026-11-12).
// The original desktop agent reads script-rendered or signed-in pages (for
// example Feishu/Lark docs) through a real browser session. Plain HTTP reads
// only see the app shell or a login redirect. This module renders a link the
// user pasted in the current turn inside ChatNPD's own in-app browser profile
// (its existing login state), scrolls virtualized documents, and returns the
// visible text. Links chosen by the model alone never use the browser session.

const URL_PATTERN = /https?:\/\/[^\s<>"'`，。；、！？）)】\]]+/giu;
const SCRIPT_APP_HOSTS = /(^|\.)(feishu\.cn|feishu\.net|larksuite\.com|larkoffice\.com|docs\.qq\.com|yuque\.com|notion\.so|notion\.site|docs\.google\.com|shimo\.im|kdocs\.cn|dingtalk\.com|atlassian\.net)$/i;
const LOGIN_URL = /(^|[./])(accounts|passport|login|signin|sso)[./]|\/(login|signin|sso|passport)(\/|\?|$)|\/accounts\/page\/login/i;
const RENDER_BUDGET_MS = 65000, LOAD_BUDGET_MS = 25000, MAX_STEPS = 160, MAX_COLLECT = 400000;

function normalizedLink(value) {
  try { const url = new URL(value); if (!/^https?:$/.test(url.protocol)) return null; url.hash = ""; return (url.origin + url.pathname).replace(/\/+$/, "").toLowerCase(); }
  catch { return null; }
}
function linksInText(text) {
  const links = new Set();
  for (const match of String(text ?? "").matchAll(URL_PATTERN)) { const link = normalizedLink(match[0].replace(/[.,;:!?]+$/, "")); if (link) links.add(link); }
  return links;
}
function userProvidedLink(url, userText) { const link = normalizedLink(url); return !!link && linksInText(userText).has(link); }
function prefersBrowser(url) { try { return SCRIPT_APP_HOSTS.test(new URL(url).hostname); } catch { return false; } }
function looksLikeLogin(url, snapshot) {
  if (LOGIN_URL.test(String(url ?? ""))) return true;
  return !!snapshot?.password && (snapshot.textLength ?? 0) < 2500;
}

// Runs inside the page. Returns leaf blocks (virtualized editors such as
// Feishu keep stable data-block-id values) or the main container text, and
// scrolls the largest scrollable container by most of one viewport.
const SNAPSHOT_SCRIPT = `(() => {
  const candidates = [...document.querySelectorAll("main,article,section,div")].filter(e => {
    if (e.clientHeight < 300 || e.scrollHeight <= e.clientHeight + 120) return false;
    const s = getComputedStyle(e); return /(auto|scroll|overlay)/.test(s.overflowY);
  }).sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth);
  const root = document.scrollingElement || document.documentElement;
  const scroller = candidates[0] && candidates[0].scrollHeight > root.scrollHeight * 0.5 ? candidates[0] : root;
  // Use the shallowest block level with at least three blocks as the unit, so
  // nested content such as tables and lists is kept whole inside its block.
  const all = [...document.querySelectorAll("[data-block-id]")];
  const depth = new Map(); for (const e of all) { let d = 0, a = e.parentElement && e.parentElement.closest("[data-block-id]"); while (a) { d++; a = a.parentElement && a.parentElement.closest("[data-block-id]"); } depth.set(e, d); }
  const levels = new Map(); for (const [e, d] of depth) { if (!levels.has(d)) levels.set(d, []); levels.get(d).push(e); }
  const level = [...levels.keys()].sort((a, b) => a - b).find(d => levels.get(d).length >= 3);
  const units = level == null ? all.filter(e => !e.querySelector("[data-block-id]")) : levels.get(level);
  const clean = t => (t || "").replace(/[\\u200b-\\u200f\\u2060-\\u2064\\ufeff\\u202a-\\u202e]/g, "").replace(/\\n{3,}/g, "\\n\\n").trim();
  const rowsOf = t => [...t.rows].map(r => [...r.cells].map(c => clean(c.innerText).replace(/\\s*\\n\\s*/g, " ")).join(" | ")).join("\\n");
  const textOf = e => { const tables = [...e.querySelectorAll("table")]; return tables.length ? tables.map(rowsOf).join("\\n") : clean(e.innerText); };
  const blocks = units.map(e => [e.getAttribute("data-block-id"), textOf(e)]);
  const pendingBlocks = blocks.filter(b => !b[1]).length;
  // Embedded sheets, bitables, whiteboards and mind maps draw on canvas; their text is not in the DOM.
  const canvasBlocks = all.filter(e => /^(sheet|bitable|mindnote|whiteboard|board|diagram|synced_source)$/i.test(e.getAttribute("data-block-type") || "")).map(e => [e.getAttribute("data-block-id"), e.getAttribute("data-block-type")]);
  const container = scroller === root ? document.body : scroller;
  const text = blocks.length ? null : (container && container.innerText || "").slice(0, 200000);
  const before = scroller.scrollTop;
  if (window.__chatnpdReadRewind) { window.__chatnpdReadRewind = false; window.__chatnpdHeldAt = -1; scroller.scrollTop = 0; }
  else if (pendingBlocks > 0 && window.__chatnpdHeldAt !== before) window.__chatnpdHeldAt = before; // let lazy blocks (tables) render once before moving on
  else scroller.scrollTop = before + Math.max(200, Math.floor(scroller.clientHeight * 0.6));
  return { title: clean(document.title), url: location.href, blocks, pendingBlocks, canvasBlocks, text: text == null ? null : clean(text),
    textLength: (document.body && document.body.innerText || "").length,
    password: !!document.querySelector("input[type=password]"),
    atBottom: before + scroller.clientHeight >= scroller.scrollHeight - 4 };
})()`;

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener?.("abort", () => { clearTimeout(timer); reject(signal.reason ?? Error("已停止")); }, { once: true });
});

function mergeLines(collected, text) {
  const seen = new Set(collected);
  for (const line of String(text ?? "").split(/\n+/).map(value => value.trim()).filter(Boolean)) if (!seen.has(line)) { collected.push(line); seen.add(line); }
}

function createBrowserReader({ electron = () => require("electron"), profiles = () => require("./rea-browser-profiles.cjs") } = {}) {
  async function read(url, { signal, maximum = 16000 } = {}) {
    const { BrowserWindow } = electron(), registry = profiles();
    const profileId = registry.getActiveProfileId(), profile = (() => { try { return registry.getProfile(profileId); } catch { return null; } })();
    const session = registry.resolveProfileSession(profileId);
    const started = Date.now();
    const win = new BrowserWindow({ show: false, width: 1280, height: 1800, webPreferences: { session, offscreen: true, sandbox: true,
      contextIsolation: true, nodeIntegration: false, javascript: true, backgroundThrottling: false, spellcheck: false } });
    try {
      const contents = win.webContents;
      contents.__chatnpdReader = true; contents.setAudioMuted(true); contents.setFrameRate?.(15);
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      const abort = () => { try { contents.stop(); } catch {} };
      signal?.addEventListener?.("abort", abort, { once: true });
      await Promise.race([
        contents.loadURL(url).catch(error => { if (!/ERR_ABORTED|\(-3\)/.test(String(error?.message))) throw Object.assign(Error("内置浏览器无法打开该链接：" + (error?.message ?? error)), { code: "BROWSER_LOAD" }); }),
        sleep(LOAD_BUDGET_MS, signal)]);
      await sleep(1500, signal);
      const blocks = new Map(), lines = [];
      let title = "", finalUrl = url, quiet = 0, last = -1, snapshot = null, pass = 0;
      const canvas = new Map();
      for (let step = 0; step < MAX_STEPS && Date.now() - started < RENDER_BUDGET_MS; step++) {
        snapshot = await contents.executeJavaScript(SNAPSHOT_SCRIPT, true);
        title = snapshot.title || title; finalUrl = snapshot.url || finalUrl;
        if (step < 3 && looksLikeLogin(finalUrl, snapshot)) {
          await sleep(1200, signal); const again = await contents.executeJavaScript(SNAPSHOT_SCRIPT, true);
          if (looksLikeLogin(again.url, again)) return { loginRequired: true, finalUrl: again.url, title: again.title, profileName: profile?.name ?? null };
        }
        for (const [id, text] of snapshot.blocks) if (!blocks.has(id) || blocks.get(id).length < text.length) blocks.set(id, text);
        for (const [id, type] of snapshot.canvasBlocks ?? []) canvas.set(id, type);
        if (snapshot.pendingBlocks > 0 && step < MAX_STEPS - 1) { await sleep(900, signal); }
        if (snapshot.text != null) mergeLines(lines, snapshot.text);
        const size = blocks.size ? [...blocks.values()].reduce((sum, text) => sum + text.length + 1, 0) : lines.reduce((sum, line) => sum + line.length + 1, 0);
        quiet = size === last ? quiet + 1 : 0; last = size;
        if (size > Math.min(MAX_COLLECT, maximum * 4)) break;
        if (snapshot.atBottom && quiet >= 2) {
          if (pass === 0 && blocks.size) { pass = 1; quiet = 0; await contents.executeJavaScript("window.__chatnpdReadRewind=true", true); await sleep(900, signal); continue; }
          break;
        }
        await sleep(step < 2 ? 900 : 550, signal);
      }
      const content = (blocks.size ? [...blocks.values()].filter(Boolean) : lines).join("\n").trim();
      const unreadable = {}; for (const type of canvas.values()) unreadable[type] = (unreadable[type] ?? 0) + 1;
      return { loginRequired: false, finalUrl, title, content, unreadableBlocks: unreadable, profileName: profile?.name ?? null, elapsedMs: Date.now() - started };
    } finally { try { win.destroy(); } catch {} }
  }
  return { read };
}

module.exports = { createBrowserReader, userProvidedLink, prefersBrowser, looksLikeLogin, linksInText, normalizedLink, SNAPSHOT_SCRIPT };
