"use strict";
const path = require("node:path"), { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const PARTITION = "persist:codex-browser-app", CHANNEL = "chatnpd:browser:contact-fill";
function httpOrigin(raw) { try { const u = new URL(raw); return ["http:", "https:"].includes(u.protocol) && !u.username && !u.password ? u.origin : null; } catch { return null; } }
function install(electron, { getStore }) {
  const observed = new Set(), browserSessions = new Set();
  function patch(s) {
    if (!require("./rea-browser-profiles.cjs").isBrowserSession(s) || browserSessions.has(s)) return;
    browserSessions.add(s); s.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-autofill-form-preload.cjs") });
    require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(s, () => {
      browserSessions.delete(s); for (const c of observed) if (c.session === s) observed.delete(c);
    });
  }
  function watch(c) {
    patch(c.session); if (!browserSessions.has(c.session) || observed.has(c)) return;
    observed.add(c); c.once("destroyed", () => observed.delete(c));
  }
  function bind(event) {
    const c = event.sender, frame = event.senderFrame;
    if (isClosing() || c.isDestroyed() || !observed.has(c) || !browserSessions.has(c.session) || !frame || frame !== c.mainFrame || frame.parent != null || !httpOrigin(frame.url)) throw Error("网页已变化，请重新选择填写信息");
    if (require("./rea-browser-webcontents.cjs").browserState(c)?.agentActive === true) throw Error("请在手动浏览时选择联系信息");
    return { c, frame, url: frame.url };
  }
  const current = bound => !isClosing() && observed.has(bound.c) && browserSessions.has(bound.c.session) && !bound.c.isDestroyed() && bound.c.mainFrame === bound.frame && bound.frame.url === bound.url &&
    require("./rea-browser-webcontents.cjs").browserState(bound.c)?.agentActive !== true;
  electron.ipcMain.handle(CHANNEL, async (event, request) => {
    const owner = bind(event);
    if (request?.type !== "list" && request?.type !== "fill") throw Error("操作无效");
    const store = getStore(owner.c);
    if (request.type === "list") {
      const snapshot = await store.list(); if (!current(owner)) throw Error("网页已变化，请重新选择填写信息");
      return { revision: snapshot.revision, contacts: snapshot.records.filter(r => r.kind === "contact").map(r => ({ id: r.id, label: r.fullName || r.company || r.email || r.phone || r.street, detail: [r.city, r.country].filter(Boolean).join(" · ") })) };
    }
    const record = await store.contact({ id: request.id, revision: request.revision });
    if (!current(owner)) throw Error("网页已变化，未填写联系信息");
    return { contact: record };
  });
  electron.app.on("session-created", patch); electron.app.on("web-contents-created", (_e, c) => watch(c));
  electron.app.whenReady().then(() => { patch(electron.session.fromPartition(PARTITION)); for (const c of electron.webContents.getAllWebContents()) watch(c); });
  ownCleanup(() => { observed.clear(); electron.ipcMain.removeHandler(CHANNEL); });
}
module.exports = { install, httpOrigin };
