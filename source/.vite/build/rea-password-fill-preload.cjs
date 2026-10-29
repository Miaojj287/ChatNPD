"use strict";
const { ipcRenderer } = require("electron");
if (process.isMainFrame && /^https?:$/.test(location.protocol) && isSecureContext) {
  const CHANNEL = "chatnpd:browser:password-fill";
  const zh = navigator.language.toLowerCase().startsWith("zh"), text = (cn, en) => zh ? cn : en;
  let target, shell, menu, trigger, ticket, generation = 0, pending = false;
  function tokens(e) {
    const items = (e.getAttribute("autocomplete") ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (items.at(-1) === "webauthn") items.pop();
    return { token: items.at(-1) ?? "", prefix: items.slice(0, -1).join(" ") };
  }
  function usable(e) {
    if (!(e instanceof HTMLInputElement) || !e.isConnected || e.disabled || e.readOnly || e.closest("[inert]")) return false;
    const style = getComputedStyle(e), r = e.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && r.width > 0 && r.height > 0 &&
      !["hidden", "file", "submit", "button", "checkbox", "radio"].includes(e.type);
  }
  function login(e) {
    if (!usable(e) || e.form?.getAttribute("autocomplete")?.toLowerCase() === "off") return null;
    const d = tokens(e), isPassword = e.type === "password" && ["", "on", "current-password"].includes(d.token);
    const isUsername = ["text", "email"].includes(e.type) && d.token === "username";
    if (!isPassword && !isUsername) return null;
    const form = e.form, root = form ?? document, prefix = ["", "on"].includes(d.token) ? "" : d.prefix;
    const fields = [...root.querySelectorAll("input")].filter(f => f.form === form && usable(f));
    const passwordFields = fields.filter(f => {
      const t = tokens(f);
      return f.type === "password" && ["", "on", "current-password"].includes(t.token) &&
        (["", "on"].includes(t.token) ? "" : t.prefix) === prefix;
    });
    if (passwordFields.length !== 1) return null;
    const usernames = fields.filter(f => tokens(f).token === "username" && tokens(f).prefix === prefix && ["text", "email"].includes(f.type));
    if (usernames.length > 1) return null;
    const action = form?.action || location.href;
    try { if (new URL(action).origin !== location.origin) return null; } catch { return null; }
    return { e, form, prefix, passwordField: passwordFields[0], usernameField: usernames[0] ?? null,
      action, url: location.href, passwordValue: passwordFields[0].value, usernameValue: usernames[0]?.value ?? "" };
  }
  function valid() {
    if (!target || target.url !== location.href || !usable(target.e)) return false;
    const next = login(target.e);
    return next && next.form === target.form && next.action === target.action && next.prefix === target.prefix &&
      next.passwordField === target.passwordField && next.usernameField === target.usernameField &&
      next.passwordValue === target.passwordValue && next.usernameValue === target.usernameValue;
  }
  function cancelTicket() {
    if (ticket) ipcRenderer.invoke(CHANNEL, { type: "cancel", ticket }).catch(() => {});
    ticket = null;
  }
  function close() { generation++; cancelTicket(); pending = false; target = null; shell?.remove(); shell = null; menu = null; trigger = null; }
  function node(tag, value) { const e = document.createElement(tag); if (value != null) e.textContent = value; return e; }
  function message(value) { if (menu) { menu.replaceChildren(node("p", value)); menu.hidden = false; position(); } }
  function position() {
    if (!valid()) { close(); return; }
    const r = target.e.getBoundingClientRect(), width = menu.hidden ? 180 : Math.min(320, innerWidth - 16);
    shell.style.width = width + "px"; shell.style.left = Math.max(8, Math.min(innerWidth - width - 8, r.right - width)) + "px";
    const h = Math.min(shell.offsetHeight || 42, innerHeight - 16);
    shell.style.top = Math.max(8, Math.min(innerHeight - h - 8, r.bottom + 4)) + "px";
  }
  function show(e) {
    const current = login(e); if (!current) { close(); return; }
    if (target?.e === e && shell && valid()) return;
    close(); target = current;
    shell = node("div"); shell.id = "chatnpd-password-fill";
    Object.assign(shell.style, { position: "fixed", zIndex: "2147483647", font: "13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif", padding: "6px", color: "#222", background: "white", border: "1px solid #d6d6d6", borderRadius: "10px", boxShadow: "0 4px 20px #0003", maxHeight: "min(400px,calc(100vh - 16px))", overflowY: "auto" });
    trigger = node("button", text("选择已保存的密码", "Choose saved password")); trigger.id = "chatnpd-password-trigger"; trigger.type = "button";
    Object.assign(trigger.style, { font: "inherit", width: "100%", background: "transparent", border: "0", padding: "7px 6px", color: "inherit", cursor: "pointer", borderRadius: "6px" });
    menu = node("div"); menu.id = "chatnpd-password-choices"; menu.hidden = true;
    trigger.addEventListener("click", async event => {
      if (!event.isTrusted || pending || !valid()) return;
      event.preventDefault(); event.stopPropagation(); cancelTicket(); pending = true; trigger.disabled = true; const own = ++generation;
      try {
        const result = await ipcRenderer.invoke(CHANNEL, { type: "list", url: target.url, formAction: target.action });
        if (own !== generation || !valid()) {
          if (result.ticket) ipcRenderer.invoke(CHANNEL, { type: "cancel", ticket: result.ticket }).catch(() => {});
          return;
        }
        if (result.origin !== location.origin) { close(); return; }
        ticket = result.ticket; menu.replaceChildren(); menu.hidden = false;
        menu.append(node("p", location.origin));
        if (!result.accounts.length) menu.append(node("p", text("此网站没有已保存的密码。", "No saved passwords for this website.")));
        for (const row of result.accounts) {
          const choice = node("button", row.username || text("无用户名", "No username")); choice.type = "button"; choice.dataset.passwordId = row.id;
          Object.assign(choice.style, { display: "block", width: "100%", font: "inherit", whiteSpace: "normal", textAlign: "left", color: "inherit", padding: "9px", background: "transparent", border: "0", borderRadius: "6px", cursor: "pointer" });
          choice.addEventListener("click", event => choose(event, row, result.revision)); menu.append(choice);
        }
        menu.append(node("p", text("填写前需要系统身份验证。", "System authentication is required before filling."))); position();
      } catch { if (own === generation && valid()) message(text("无法加载密码，请重新选择。", "Could not load passwords. Select again.")); }
      finally { if (own === generation) { pending = false; trigger.disabled = false; } }
    });
    shell.append(trigger, menu); document.documentElement.append(shell); position();
  }
  async function choose(event, account, revision) {
    if (!event.isTrusted || pending || !ticket || !valid()) return;
    event.preventDefault(); event.stopPropagation();
    if (target.passwordValue || target.usernameValue && target.usernameValue !== account.username) {
      message(text("已有输入与所选账号不同，请先确认或清空输入。", "Existing input differs from this account. Review or clear it first.")); return;
    }
    const chosen = target, issued = ticket, own = ++generation;
    pending = true; trigger.disabled = true;
    message(text("请完成系统身份验证…", "Complete system authentication…"));
    try {
      const result = await ipcRenderer.invoke(CHANNEL, { type: "fill", ticket: issued, id: account.id, revision, url: chosen.url, formAction: chosen.action });
      ticket = null;
      if (own !== generation || target !== chosen || !valid() || document.hidden || result.origin !== location.origin || result.formAction !== chosen.action || result.username !== account.username) return;
      const password = chosen.passwordField, username = chosen.usernameField, set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      // Set the password before firing page events; if they navigate or replace
      // fields, no subsequent field receives the credential.
      set.call(password, result.password); password.dispatchEvent(new Event("input", { bubbles: true }));
      if (location.href === chosen.url && password.isConnected) password.dispatchEvent(new Event("change", { bubbles: true }));
      const again = login(chosen.e);
      if (location.href === chosen.url && again?.form === chosen.form && again.action === chosen.action && again.passwordField === password &&
          again.usernameField === username && username && usable(username) && !username.value) {
        set.call(username, result.username); username.dispatchEvent(new Event("input", { bubbles: true }));
        if (location.href === chosen.url && username.isConnected) username.dispatchEvent(new Event("change", { bubbles: true }));
      }
      result.password = ""; close();
    } catch { if (own === generation && valid()) { cancelTicket(); message(text("验证已取消，或网页／记录已变化。请重新选择。", "Authentication was cancelled, or the page or record changed. Select again.")); } }
    finally { if (own === generation) { pending = false; trigger.disabled = false; } }
  }
  document.addEventListener("focusin", event => { if (event.isTrusted && !shell?.contains(event.target)) show(event.target); }, true);
  document.addEventListener("pointerdown", event => { if (event.isTrusted && target && event.target !== target.e && !shell?.contains(event.target)) close(); }, true);
  document.addEventListener("input", event => { if (target && event.isTrusted && [target.passwordField, target.usernameField].includes(event.target)) close(); }, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape" && shell) { event.stopPropagation(); close(); } }, true);
  window.addEventListener("blur", () => { if (!pending) close(); });
  window.addEventListener("pagehide", close); window.addEventListener("popstate", close); window.addEventListener("hashchange", close);
  document.addEventListener("visibilitychange", () => { if (document.hidden) close(); });
  window.addEventListener("scroll", position, true); window.addEventListener("resize", position);
}
