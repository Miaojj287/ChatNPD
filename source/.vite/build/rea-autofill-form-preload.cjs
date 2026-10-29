"use strict";
const { ipcRenderer } = require("electron");
if (process.isMainFrame && /^https?:$/.test(location.protocol)) {
  const CHANNEL = "chatnpd:browser:contact-fill", FIELD = new Map([
    ["name", "fullName"], ["organization", "company"], ["street-address", "street"],
    ["address-line1", "street"], ["address-line2", "street"], ["address-level2", "city"],
    ["address-level1", "region"], ["postal-code", "postalCode"], ["country", "country"],
    ["country-name", "country"], ["tel", "phone"], ["email", "email"],
  ]);
  let target, menu, shell, anchor, generation = 0, pending = false;
  const zh = navigator.language.toLowerCase().startsWith("zh"), text = (cn, en) => zh ? cn : en;
  function descriptor(e) {
    if (!(e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement)) return null;
    if (e.form?.getAttribute("autocomplete")?.toLowerCase() === "off") return null;
    const tokens = (e.getAttribute("autocomplete") ?? "").trim().toLowerCase().split(/\s+/);
    const token = tokens.at(-1);
    if (!FIELD.has(token)) return null;
    const prefix = tokens.slice(0, -1).join(" ");
    return { token, prefix, field: FIELD.get(token) };
  }
  function usable(e) {
    const style = getComputedStyle(e), rect = e.getBoundingClientRect();
    return e.isConnected && !e.disabled && !e.readOnly && !e.closest("[inert]") && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0 &&
      !(e instanceof HTMLInputElement && ["hidden", "password", "checkbox", "radio", "file", "submit", "button"].includes(e.type));
  }
  function valid() { const d = target && descriptor(target.e); return target && location.href === target.url && usable(target.e) && target.e.form === target.form &&
    d?.prefix === target.prefix && d.token === target.token; }
  function close() { generation++; pending = false; target = null; shell?.remove(); shell = null; menu = null; anchor = null; }
  function position() {
    if (!valid()) { close(); return; }
    const r = target.e.getBoundingClientRect(), width = menu?.hidden === false ? 300 : 152;
    shell.style.left = Math.max(8, Math.min(innerWidth - width - 8, r.right - width)) + "px";
    shell.style.top = Math.max(8, Math.min(innerHeight - Math.min(shell.offsetHeight || 40, innerHeight - 16) - 8, r.bottom + 4)) + "px";
  }
  function node(tag, value) { const e = document.createElement(tag); if (value != null) e.textContent = value; return e; }
  function show(e) {
    const d = descriptor(e); if (!d || !usable(e)) return;
    if (target?.e === e && shell) return;
    close(); target = { e, form: e.form, prefix: d.prefix, token: d.token, url: location.href };
    shell = node("div"); shell.id = "chatnpd-contact-fill";
    Object.assign(shell.style, { position: "fixed", zIndex: "2147483647", font: "13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif", color: "#222", background: "#fff", border: "1px solid #d6d6d6", borderRadius: "10px", padding: "5px", boxShadow: "0 4px 20px #0003", maxHeight: "min(400px,calc(100vh - 16px))", overflowY: "auto" });
    anchor = node("button", text("填写联系信息", "Fill contact info")); anchor.id = "chatnpd-contact-trigger"; anchor.type = "button";
    Object.assign(anchor.style, { font: "inherit", padding: "7px 10px", border: "0", background: "transparent", color: "inherit", cursor: "pointer", borderRadius: "6px" });
    menu = node("div"); menu.id = "chatnpd-contact-choices"; menu.hidden = true;
    anchor.addEventListener("click", async event => {
      if (!event.isTrusted || pending || !valid()) return;
      event.preventDefault(); event.stopPropagation(); pending = true; anchor.disabled = true; const own = ++generation;
      try {
        const result = await ipcRenderer.invoke(CHANNEL, { type: "list" });
        if (own !== generation || !valid()) return;
        menu.replaceChildren(); menu.hidden = false;
        if (!result.contacts.length) menu.append(node("p", text("尚未保存联系信息，请在浏览器设置中添加。", "No saved contact info. Add a contact in browser settings.")));
        for (const row of result.contacts) {
          const choice = node("button", row.label + (row.detail ? " · " + row.detail : "")); choice.type = "button"; choice.dataset.contactId = row.id;
          Object.assign(choice.style, { display: "block", width: "288px", textAlign: "left", whiteSpace: "normal", font: "inherit", background: "transparent", border: "0", borderRadius: "6px", padding: "10px", cursor: "pointer", color: "inherit" });
          choice.addEventListener("click", ev => select(ev, row.id, result.revision)); menu.append(choice);
        }
        position();
      } catch { if (own === generation && valid()) { menu.hidden = false; menu.replaceChildren(node("p", text("无法加载联系信息，请稍后重试。", "Could not load contacts. Try again."))); } }
      finally { if (own === generation) { pending = false; anchor.disabled = false; } }
    });
    shell.append(anchor, menu); document.documentElement.append(shell); position();
  }
  function valueFor(d, contact) {
    if (d.token === "address-line1") return contact.street.split(/\r?\n/)[0];
    if (d.token === "address-line2") return contact.street.split(/\r?\n/).slice(1).join("\n");
    return contact[d.field] ?? "";
  }
  async function select(event, id, revision) {
    if (!event.isTrusted || pending || !valid()) return;
    event.preventDefault(); event.stopPropagation(); pending = true; const own = ++generation;
    const chosen = target;
    try {
      const result = await ipcRenderer.invoke(CHANNEL, { type: "fill", id, revision });
      if (own !== generation || !valid() || target !== chosen) return;
      const root = chosen.form ?? document, controls = [...root.querySelectorAll("input,textarea,select")].filter(e => {
        const d = descriptor(e); return d && d.prefix === chosen.prefix && e.form === chosen.form && usable(e) && !e.value;
      });
      let count = 0;
      for (const e of controls) {
        if (own !== generation || !valid()) break;
        const d = descriptor(e), value = valueFor(d, result.contact);
        if (!value || !usable(e) || e.value) continue;
        if (e instanceof HTMLSelectElement) {
          const option = [...e.options].find(o => !o.disabled && (o.value.toLocaleLowerCase() === value.toLocaleLowerCase() || o.text.trim().toLocaleLowerCase() === value.toLocaleLowerCase()));
          if (!option) continue;
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(e, option.value);
        } else {
          const prototype = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, "value").set.call(e, value);
        }
        e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); count++;
      }
      if (own === generation && valid()) { menu.hidden = false; menu.replaceChildren(node("p", text(`已填写 ${count} 项，保留已有内容。`, `Filled ${count} fields. Existing values were kept.`))); }
    } catch { if (own === generation && valid()) { menu.hidden = false; menu.replaceChildren(node("p", text("记录或页面已变化，请重新选择。", "The record or page changed. Select again."))); } }
    finally { if (own === generation) pending = false; }
  }
  document.addEventListener("focusin", event => {
    if (!event.isTrusted || shell?.contains(event.target)) return;
    if (descriptor(event.target)) show(event.target); else close();
  }, true);
  document.addEventListener("pointerdown", event => { if (event.isTrusted && target && event.target !== target.e && !shell?.contains(event.target)) close(); }, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape" && shell) { event.stopPropagation(); close(); } }, true);
  window.addEventListener("scroll", position, true); window.addEventListener("resize", position); window.addEventListener("pagehide", close); window.addEventListener("blur", close);
  window.addEventListener("popstate", close); window.addEventListener("hashchange", close);
}
