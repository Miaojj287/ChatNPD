"use strict";
const path = require("node:path"), { randomUUID } = require("node:crypto");
const { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const PARTITION = "persist:codex-browser-app", CHANNEL = "chatnpd:browser:password-fill";
function credentialOrigin(value) {
  try {
    const u = new URL(value);
    if (u.username || u.password) return null;
    const loopback = u.hostname === "localhost" || u.hostname.endsWith(".localhost") || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    return u.protocol === "https:" || u.protocol === "http:" && loopback ? u.origin : null;
  } catch { return null; }
}
function install(electron, { getStore, authentication }) {
  const browserSessions = new Set(); const contents = new Set(), tickets = new Map(), listeners = new Map();
  function cancel(c) { const state = tickets.get(c); state?.controller?.abort(); tickets.delete(c); }
  function patch(s) {
    if (!require("./rea-browser-profiles.cjs").isBrowserSession(s) || browserSessions.has(s)) return;
    browserSessions.add(s);
    s.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-password-fill-preload.cjs") });
    require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(s, () => {
      browserSessions.delete(s);
      for (const c of [...contents]) if (c.session === s) { cancel(c); listeners.get(c)?.(); listeners.delete(c); contents.delete(c); }
    });
  }
  function watch(c) {
    patch(c.session); if (!browserSessions.has(c.session) || contents.has(c)) return;
    contents.add(c);
    const navigation = (_event, _url, _inPlace, mainFrame) => { if (mainFrame) cancel(c); };
    const destroyed = () => { cancel(c); contents.delete(c); listeners.delete(c); };
    c.on("did-start-navigation", navigation); c.once("destroyed", destroyed);
    listeners.set(c, () => { c.off("did-start-navigation", navigation); c.off("destroyed", destroyed); });
  }
  function bind(event, request) {
    const c = event.sender, frame = event.senderFrame;
    if (isClosing() || c.isDestroyed() || !contents.has(c) || !browserSessions.has(c.session) || !frame || frame.parent != null || frame !== c.mainFrame) throw Error("网页已变化，请重新选择密码");
    const origin = credentialOrigin(frame.url);
    if (!origin || request.url !== frame.url || credentialOrigin(request.formAction) !== origin) throw Error("当前网页或表单地址不匹配，未填写密码");
    if (require("./rea-browser-webcontents.cjs").browserState(c)?.agentActive === true) throw Error("请在手动浏览时选择密码");
    return { c, frame, url: frame.url, formAction: request.formAction, origin };
  }
  function current(state) {
    return !isClosing() && !state.c.isDestroyed() && state.c.mainFrame === state.frame && state.frame.url === state.url &&
      tickets.get(state.c) === state && require("./rea-browser-webcontents.cjs").browserState(state.c)?.agentActive !== true;
  }
  electron.ipcMain.handle(CHANNEL, async (event, request) => {
    if (!request || !["list", "fill", "cancel"].includes(request.type)) throw Error("操作无效");
    if (request.type === "cancel") {
      const c = event.sender, state = tickets.get(c);
      if (state && event.senderFrame === state.frame && request.ticket === state.ticket) cancel(c);
      return { cancelled: true };
    }
    const bound = bind(event, request);
    if (request.type === "list") {
      cancel(bound.c); const state = { ...bound, ticket: randomUUID(), at: Date.now(), controller: new AbortController() };
      tickets.set(bound.c, state);
      try {
        const result = await getStore(bound.c).passwordChoices({ origin: bound.origin });
        if (!current(state)) throw Error("网页已变化，请重新选择密码");
        state.revision = result.revision; state.ids = new Set(result.accounts.map(r => r.id));
        return { ...result, ticket: state.ticket, origin: bound.origin };
      } catch (error) { if (tickets.get(bound.c) === state) cancel(bound.c); throw error; }
    }
    const state = tickets.get(bound.c);
    if (!state || state.ticket !== request.ticket || state.formAction !== request.formAction || !current(state) ||
        state.used || Date.now() - state.at > 120000 || state.revision !== request.revision || !state.ids?.has(request.id)) throw Error("密码选择已失效，请重新打开");
    state.used = true;
    try {
      if (!await authentication.available()) throw Error("系统身份验证暂不可用，未填写密码");
      if (!current(state)) throw Error("网页已变化，未填写密码");
      await authentication.authenticate(bound.c, state.controller.signal);
      if (!current(state) || state.controller.signal.aborted) throw Error("网页已变化，未填写密码");
      const result = await getStore(bound.c).credential({ id: request.id, revision: request.revision, origin: bound.origin });
      if (!current(state)) throw Error("网页已变化，未填写密码");
      return { ...result, origin: bound.origin, formAction: bound.formAction };
    } finally { if (tickets.get(bound.c) === state) cancel(bound.c); }
  });
  electron.app.on("session-created", patch); electron.app.on("web-contents-created", (_e, c) => watch(c));
  electron.app.whenReady().then(() => { patch(electron.session.fromPartition(PARTITION)); for (const c of electron.webContents.getAllWebContents()) watch(c); });
  ownCleanup(() => { for (const c of contents) { cancel(c); listeners.get(c)?.(); } listeners.clear(); contents.clear(); electron.ipcMain.removeHandler(CHANNEL); });
}
module.exports = { install, credentialOrigin };
