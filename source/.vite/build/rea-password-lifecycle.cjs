"use strict";
const path = require("node:path"), { randomInt } = require("node:crypto");
const { credentialOrigin } = require("./rea-password-fill.cjs");
const { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const PARTITION = "persist:codex-browser-app", CHANNEL = "chatnpd:browser:password-lifecycle";
function generatePassword(length = 20) {
  if (!Number.isInteger(length) || length < 12 || length > 128) throw Error("密码长度无效");
  const groups = ["abcdefghijkmnopqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789", "!@#$%_-"], alphabet = groups.join("");
  const chars = groups.map(group => group[randomInt(group.length)]);
  while (chars.length < length) chars.push(alphabet[randomInt(alphabet.length)]);
  for (let n = chars.length - 1; n > 0; n--) { const j = randomInt(n + 1); [chars[n], chars[j]] = [chars[j], chars[n]]; }
  return chars.join("");
}
function install(electron, { getStore }) {
  const browserSessions = new Set(); const contents = new Set(), proposals = new Map(), listeners = new Map();
  function cancel(c) { const state = proposals.get(c); if (!state) return; state.allowed = false; state.password = ""; clearTimeout(state.timer); state.controller.abort(); proposals.delete(c); }
  function current(state) {
    return !isClosing() && state.allowed && proposals.get(state.c) === state && !state.c.isDestroyed() &&
      credentialOrigin(state.c.mainFrame?.url) === state.origin &&
      require("./rea-browser-webcontents.cjs").browserState(state.c)?.agentActive !== true;
  }
  function patch(s) {
    if (!require("./rea-browser-profiles.cjs").isBrowserSession(s) || browserSessions.has(s)) return;
    browserSessions.add(s); s.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-password-lifecycle-preload.cjs") });
    require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(s, () => {
      browserSessions.delete(s);
      for (const c of [...contents]) if (c.session === s) { cancel(c); listeners.get(c)?.(); listeners.delete(c); contents.delete(c); }
    });
  }
  function watch(c) {
    patch(c.session); if (!browserSessions.has(c.session) || contents.has(c)) return; contents.add(c);
    const nav = (_event, url, _inPlace, mainFrame) => { if (mainFrame && credentialOrigin(url) !== proposals.get(c)?.origin) cancel(c); };
    const destroy = () => { cancel(c); contents.delete(c); listeners.delete(c); };
    c.on("did-start-navigation", nav); c.once("destroyed", destroy);
    listeners.set(c, () => { c.off("did-start-navigation", nav); c.off("destroyed", destroy); });
  }
  function bind(event, request) {
    const c = event.sender, frame = event.senderFrame, origin = credentialOrigin(frame?.url);
    if (isClosing() || c.isDestroyed() || !contents.has(c) || !browserSessions.has(c.session) || !frame || frame.parent != null || frame !== c.mainFrame ||
        !origin || request.url !== frame.url || credentialOrigin(request.formAction) !== origin ||
        require("./rea-browser-webcontents.cjs").browserState(c)?.agentActive === true) throw Error("网页或表单已变化，无法处理密码");
    return { c, origin, url: frame.url };
  }
  electron.ipcMain.handle(CHANNEL, async (event, request) => {
    if (!request || !["generate", "submitted"].includes(request.type)) throw Error("操作无效");
    const bound = bind(event, request);
    if (request.type === "generate") return { password: generatePassword(request.length), origin: bound.origin, url: bound.url };
    if (typeof request.username !== "string" || request.username.length > 1024 || typeof request.password !== "string" || !request.password || request.password.length > 4096) throw Error("密码记录无效");
    cancel(bound.c);
    const state = { ...bound, username: request.username, password: request.password, allowed: true, controller: new AbortController() };
    proposals.set(bound.c, state); state.timer = setTimeout(() => cancel(bound.c), 120000); state.timer.unref?.();
    try {
      const proposal = await getStore(bound.c).passwordProposal(state);
      if (!current(state)) return { saved: false, cancelled: true };
      if (proposal.unchanged) return { saved: false, unchanged: true };
      const parent = electron.BrowserWindow.fromWebContents(bound.c.hostWebContents ?? bound.c);
      if (!parent || parent.isDestroyed()) return { saved: false, cancelled: true };
      const update = proposal.operation === "update", zh = electron.app.getLocale().toLowerCase().startsWith("zh");
      const answer = await electron.dialog.showMessageBox(parent, { type: "question",
        title: zh ? update ? "更新密码" : "保存密码" : update ? "Update password" : "Save password",
        message: zh ? update ? "更新此网站已保存的密码？" : "保存此次输入的密码？" : update ? "Update the saved password for this website?" : "Save the password you entered?",
        detail: bound.origin + "\n" + (state.username || (zh ? "无用户名" : "No username")) + "\n" + (zh ? "密码：••••••••\n记录在此设备加密保存。" : "Password: ••••••••\nThe record is encrypted on this device."),
        buttons: zh ? ["暂不", update ? "更新" : "保存"] : ["Not now", update ? "Update" : "Save"],
        defaultId: 1, cancelId: 0, noLink: true, signal: state.controller.signal });
      if (answer.response !== 1 || !current(state)) return { saved: false, cancelled: true };
      return await getStore(bound.c).savePasswordProposal({ ...proposal, origin: state.origin, username: state.username, password: state.password }, () => current(state));
    } catch {
      if (current(state)) {
        const parent = electron.BrowserWindow.fromWebContents(bound.c.hostWebContents ?? bound.c);
        if (parent && !parent.isDestroyed()) {
          const zh = electron.app.getLocale().toLowerCase().startsWith("zh");
          await electron.dialog.showMessageBox(parent, { type: "error", title: zh ? "无法保存密码" : "Could not save password",
            message: zh ? "密码尚未保存，请在密码管理器检查记录后重试。" : "The password was not saved. Check your records in the password manager and try again.",
            buttons: [zh ? "好" : "OK"], signal: state.controller.signal }).catch(() => {});
        }
      }
      return { saved: false, failed: true };
    } finally { if (proposals.get(bound.c) === state) cancel(bound.c); }
  });
  electron.app.on("session-created", patch); electron.app.on("web-contents-created", (_e, c) => watch(c));
  electron.app.whenReady().then(() => { patch(electron.session.fromPartition(PARTITION)); for (const c of electron.webContents.getAllWebContents()) watch(c); });
  ownCleanup(() => { for (const c of contents) { cancel(c); listeners.get(c)?.(); } listeners.clear(); contents.clear(); electron.ipcMain.removeHandler(CHANNEL); });
}
module.exports = { install, generatePassword };
