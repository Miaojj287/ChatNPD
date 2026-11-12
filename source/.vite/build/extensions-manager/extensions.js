"use strict";
let snapshot = { extensions: [] }, pending = false, mutationVersion = 0;
const byId = id => document.getElementById(id);
function element(tag, text, cls) {
  const node = document.createElement(tag); if (text != null) node.textContent = text;
  if (cls) node.className = cls; return node;
}
const importPins = element("button", "迁入旧固定项"), importStatus = element("p");
importPins.type = "button"; importPins.hidden = true; importPins.onclick = () => request({ type: "import-legacy-pins" });
importStatus.setAttribute("role", "status"); importStatus.hidden = true;
byId("load").after(importPins); byId("error").before(importStatus);
function render() {
  const query = byId("search").value.trim().toLocaleLowerCase();
  const extensions = snapshot.extensions.filter(e => (e.name + " " + e.description).toLocaleLowerCase().includes(query));
  byId("extensions").replaceChildren(); byId("load").disabled = pending;
  importPins.hidden = snapshot.nativePinSupported !== true || !snapshot.legacyPinCandidates?.length; importPins.disabled = pending;
  for (const extension of extensions) {
    const card = element("article", null, "card"); card.dataset.extensionId = extension.id;
    const identity = element("div", null, "identity");
    if (extension.iconDataUrl) { const icon = element("img", null, "icon"); icon.src = extension.iconDataUrl; icon.alt = ""; identity.append(icon); }
    else identity.append(element("span", "◈", "icon fallback"));
    const title = element("div"); title.append(element("h2", extension.name), element("span", extension.version, "version"));
    identity.append(title); card.append(identity, element("p", extension.description));
    if (extension.error) card.append(element("p", extension.error, "load-error"));
    const details = element("details"), permissions = element("ul"); details.append(element("summary", "访问权限"));
    for (const permission of extension.permissions) permissions.append(element("li", permission));
    if (!extension.permissions.length) permissions.append(element("li", "未声明额外权限"));
    details.append(permissions); card.append(details);
    const controls = element("div", null, "controls");
    const remove = element("button", "移除"); remove.disabled = pending; remove.onclick = () => request({ type: "remove", id: extension.id });
    const pin = element("button", extension.forcePinned ? "已强制固定" : extension.pinned ? "取消固定" : "固定"); pin.disabled = pending || !extension.enabled || extension.forcePinned;
    pin.onclick = () => request({ type: "pin", id: extension.id, pinned: !extension.pinned });
    const toggle = element("label", null, "toggle"), enabled = element("input");
    enabled.type = "checkbox"; enabled.checked = extension.enabled; enabled.disabled = pending;
    enabled.setAttribute("aria-label", `启用 ${extension.name}`);
    enabled.onchange = () => request({ type: "enable", id: extension.id, enabled: enabled.checked });
    toggle.append(element("span", "启用"), enabled); controls.append(remove, pin, toggle); card.append(controls);
    byId("extensions").append(card);
  }
  byId("empty").textContent = query ? "没有匹配的扩展" : "尚未加载扩展";
  byId("empty").hidden = extensions.length > 0;
}
async function request(operation) {
  if (operation.type === "list") {
    const version = mutationVersion;
    try {
      const next = await window.extensionManager.request(operation);
      // A focus refresh must leave the pressed control in place. A list response
      // started before a user change must also never replace the new state.
      if (!pending && version === mutationVersion && JSON.stringify(next) !== JSON.stringify(snapshot)) {
        snapshot = next; render();
      }
    } catch (error) {
      if (!pending && version === mutationVersion) {
        byId("error").textContent = error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
        byId("error").hidden = false;
      }
    } finally { byId("loading").hidden = true; }
    return;
  }
  if (pending) return;
  mutationVersion++;
  pending = true; byId("error").hidden = true; render();
  if (operation.type === "import-legacy-pins") { importStatus.hidden = false; importStatus.textContent = "等待确认并迁入旧固定项…"; }
  try {
    snapshot = await window.extensionManager.request(operation);
    if (snapshot.pinMigration) {
      const result = snapshot.pinMigration; importStatus.hidden = result.cancelled;
      importStatus.textContent = result.warning ?? `已迁入 ${result.imported} 个旧固定项，保存 ${result.marked} 个迁入标记；${result.failed} 个未完成。之后以原生固定操作为准。`;
    }
  }
  catch (error) { byId("error").textContent = error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ""); byId("error").hidden = false; }
  finally { pending = false; byId("loading").hidden = true; render(); }
}
byId("load").onclick = () => request({ type: "load" });
byId("search").oninput = render;
window.addEventListener("focus", () => request({ type: "list" }));
request({ type: "list" });
