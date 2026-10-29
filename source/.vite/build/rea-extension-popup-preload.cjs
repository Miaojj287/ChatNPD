"use strict";
const { ipcRenderer, webFrame } = require("electron");
// Extension render hosts do not consistently emit native preferred-size events.
// Observe only this popup's document in its isolated preload world.
let observer, mutations, frame = 0, stopped = false, previous = "";
function number(value) { const n = Number.parseFloat(value); return Number.isFinite(n) ? n : 0; }
function natural(property, element) {
  try { const value = element.computedStyleMap().get(property); return value?.toString() === "auto" || value?.unit === "percent" || value?.toString().includes("%"); }
  catch { return getComputedStyle(element)[property] === "auto"; }
}
function measure() {
  frame = 0;
  if (stopped || !document.body) return;
  const body = document.body, root = document.documentElement, bodyStyle = body.getAttribute("style"), rootStyle = root.getAttribute("style");
  const css = getComputedStyle(body), marginX = number(css.marginLeft) + number(css.marginRight), marginY = number(css.marginTop) + number(css.marginBottom);
  const zoom = webFrame.getZoomFactor();
  let size;
  try {
    // Measure intrinsic document layout in one synchronous cycle, restoring
    // the authored styles before the next paint. No viewport floor remains.
    if (natural("width", body)) {
      body.style.setProperty("width", "max-content", "important");
      body.style.setProperty("max-width", Math.max(1, 800 / zoom - marginX) + "px", "important");
    }
    if (natural("height", body)) body.style.setProperty("height", "max-content", "important");
    if (natural("min-height", body)) body.style.setProperty("min-height", "0px", "important");
    root.style.setProperty("width", "max-content", "important");
    root.style.setProperty("height", "max-content", "important");
    if (natural("min-width", root)) root.style.setProperty("min-width", "0px", "important");
    if (natural("min-height", root)) root.style.setProperty("min-height", "0px", "important");
    const rect = body.getBoundingClientRect();
    size = { width: Math.ceil(Math.max(rect.width, body.scrollWidth) + marginX), height: Math.ceil(Math.max(rect.height, body.scrollHeight) + marginY), zoom };
  } finally {
    if (bodyStyle === null) body.removeAttribute("style"); else body.setAttribute("style", bodyStyle);
    if (rootStyle === null) root.removeAttribute("style"); else root.setAttribute("style", rootStyle);
    mutations?.takeRecords();
  }
  const key = JSON.stringify(size);
  if (size?.width > 0 && size?.height > 0 && previous !== key) { previous = key; ipcRenderer.send("chatnpd:extension:popup-layout", size); }
}
function schedule() { if (!stopped && !frame) frame = requestAnimationFrame(measure); }
function start() {
  if (!document.body || stopped) return;
  observer = new ResizeObserver(schedule); observer.observe(document.body); observer.observe(document.documentElement);
  mutations = new MutationObserver(schedule); mutations.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  document.addEventListener("load", schedule, true); window.addEventListener("resize", schedule);
  document.fonts?.addEventListener("loadingdone", schedule); document.fonts?.ready.then(schedule).catch(() => {});
  schedule();
}
function stop() {
  if (stopped) return; stopped = true; observer?.disconnect(); mutations?.disconnect();
  if (frame) cancelAnimationFrame(frame); frame = 0;
  document.removeEventListener("load", schedule, true); window.removeEventListener("resize", schedule); document.fonts?.removeEventListener("loadingdone", schedule);
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true }); else start();
window.addEventListener("pagehide", stop, { once: true });
