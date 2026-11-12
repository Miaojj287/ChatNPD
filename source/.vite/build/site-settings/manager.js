"use strict";
let url = new URL(location.href), site = url.searchParams.get("site");
const compact = url.searchParams.get("compact") === "1";
let snapshot, pending = false, revision = 0, listSequence = 0, interactionRevision = 0, pendingChange = null;
const byId = id => document.getElementById(id), node = (tag, text) => { const e = document.createElement(tag); if (text != null) e.textContent = text; return e; };
const permissionRows = new Map(), siteLinks = new Map();
document.addEventListener("pointerdown", () => { interactionRevision++; }, true);
document.addEventListener("focusin", () => { interactionRevision++; }, true);
if (compact) document.body.classList.add("compact");
function applyRoute() {
  url = new URL(location.href); site = url.searchParams.get("site");
  byId("title").textContent = site ?? "网站设置";
  byId("back").style.display = site ? "block" : "none"; byId("reset").hidden = !site;
  byId("clear-data").hidden = !site || (url.searchParams.get("embedding") ?? site) !== site;
}
applyRoute();
const systemLabels = { granted: "系统已授权", denied: "系统未允许", restricted: "系统限制", "not-determined": "首次使用需系统授权" };
function reconcile(parent, children) {
  const keep = new Set(children);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  children.forEach((child, index) => { if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null); });
}
function render() {
  if (!snapshot) return;
  if (snapshot.legacyOnly) {
    byId("title").textContent = site ? "旧网站权限记录 · " + site : "旧网站权限记录";
    byId("reset").hidden = false; byId("reset").textContent = site ? "删除此网站旧权限" : "删除全部旧权限记录";
    byId("clear-data").hidden = true;
    byId("description").textContent = snapshot.notice; document.title = byId("title").textContent;
  }
  const category = { camera: "camera", microphone: "microphone", location: "geolocation", clipboard: "clipboard-read", notifications: "notifications" }[url.pathname.split("/").at(-1)];
  const rows = [];
  for (const permission of snapshot.permissions.filter(p => !category || p.type === category)) {
    let entry = permissionRows.get(permission.type);
    if (!entry) {
      const row = node("div"), label = node("div"), title = node("span"), system = node("span"), select = node("select");
      row.className = "row"; label.className = "label"; system.className = "system";
      label.append(title, system); row.append(label, select);
      select.dataset.permission = permission.type;
      select.onchange = () => request({ type: "set", permission: select.dataset.permission, decision: select.value });
      entry = { row, title, system, select, siteOptions: null }; permissionRows.set(permission.type, entry);
    }
    const { row, title, system, select } = entry;
    title.textContent = permission.label;
    system.textContent = permission.system ? systemLabels[permission.system] ?? permission.system : ""; system.hidden = !permission.system;
    select.setAttribute("aria-label", permission.label); select.dataset.permission = permission.type;
    if (entry.siteOptions !== !!site) {
      select.replaceChildren();
      for (const [value, text] of [["ask", "询问（默认）"], ...(site ? [["allow", "允许"]] : []), ["deny", "不允许"]]) {
        const option = node("option", text); option.value = value; select.append(option);
      }
      entry.siteOptions = !!site;
    }
    select.value = pendingChange?.permission === permission.type ? pendingChange.decision : permission.decision; select.disabled = pending || snapshot.legacyOnly === true;
    rows.push(row);
  }
  reconcile(byId("permissions"), rows); byId("reset").disabled = pending;
  byId("clear-data").disabled = pending;
  const query = byId("search").value.toLocaleLowerCase();
  const groups = new Map();
  for (const entry of snapshot.sites) {
    const key = JSON.stringify([entry.requestingOrigin, entry.embeddingOrigin]);
    if (!groups.has(key)) groups.set(key, { ...entry, permissions: [] });
    groups.get(key).permissions.push(entry.permission);
  }
  const links = [];
  for (const entry of groups.values()) {
    if (!entry.requestingOrigin.toLocaleLowerCase().includes(query)) continue;
    const key = JSON.stringify([entry.requestingOrigin, entry.embeddingOrigin]);
    let item = siteLinks.get(key);
    if (!item) {
      const link = node("a"), title = node("span"), description = node("span"); link.className = "site";
      title.className = "site-title"; link.append(title, description);
      link.onclick = event => { event.preventDefault(); navigate(link.href); };
      item = { link, title, description }; siteLinks.set(key, item);
    }
    const { link, title, description } = item;
    title.textContent = entry.requestingOrigin;
    link.href = "/siteDetails?site=" + encodeURIComponent(entry.requestingOrigin) + "&embedding=" + encodeURIComponent(entry.embeddingOrigin);
    description.textContent = entry.embeddingOrigin === entry.requestingOrigin ? entry.permissions.length + " 项权限" : "嵌入于 " + entry.embeddingOrigin;
    links.push(link);
  }
  for (const key of siteLinks.keys()) if (!groups.has(key)) siteLinks.delete(key);
  reconcile(byId("site-list"), links);
  byId("sites").hidden = !!site; byId("empty").hidden = !!site || links.length > 0;
  byId("empty").textContent = query && groups.size > 0 ? "未找到匹配网站" : "尚未为网站单独设置权限";
}
async function request(operation) {
  if (operation.type === "list") {
    const own = revision, sequence = ++listSequence, loading = snapshot == null;
    const current = () => !pending && own === revision && sequence === listSequence;
    if (loading) byId("status").textContent = "正在加载…";
    try {
      const value = await window.siteSettings.request(operation);
      if (current()) { byId("error").hidden = true; if (JSON.stringify(value) !== JSON.stringify(snapshot)) { snapshot = value; render(); } }
    } catch (error) { if (current()) showError(error); }
    finally { if (loading && current()) byId("status").textContent = ""; }
    return;
  }
  if (pending) return;
  const focused = document.activeElement?.dataset.permission, interaction = interactionRevision;
  pending = true; const own = ++revision; pendingChange = operation.type === "set" ? operation : null;
  byId("error").hidden = true; render();
  try {
    const value = await window.siteSettings.request(operation);
    if (own === revision) { snapshot = value; byId("status").textContent = snapshot.legacyOnly ? "旧权限记录已删除，当前原生设置保持不变" : operation.type === "clear-site-data" ? snapshot.dataCleared ? "网站数据已删除，请重新加载网站" : "" : "权限已保存"; }
  } catch (error) { if (own === revision) showError(error); }
  finally {
    if (own === revision) {
      pending = false; pendingChange = null; render();
      const select = focused == null ? null : permissionRows.get(focused)?.select;
      if (select?.isConnected && document.hasFocus() && interaction === interactionRevision && document.activeElement === document.body) select.focus({ preventScroll: true });
    }
  }
}
function showError(error) { byId("error").textContent = String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ""); byId("error").hidden = false; }
function routeChanged() {
  revision++; listSequence++; snapshot = null; pending = false; pendingChange = null;
  permissionRows.clear(); siteLinks.clear(); applyRoute();
  byId("permissions").replaceChildren(); byId("site-list").replaceChildren();
  byId("reset").disabled = false; byId("clear-data").disabled = false;
  byId("error").hidden = true; byId("status").textContent = "正在加载…";
  request({ type: "list" });
}
function navigate(href) {
  if (pending) return;
  history.pushState(null, "", href); routeChanged();
}
byId("back").onclick = event => { event.preventDefault(); navigate("/"); };
window.addEventListener("popstate", routeChanged);
byId("reset").onclick = () => request({ type: "reset" }); byId("search").oninput = render;
byId("clear-data").onclick = () => request({ type: "clear-site-data" });
window.addEventListener("focus", () => request({ type: "list" })); request({ type: "list" });
