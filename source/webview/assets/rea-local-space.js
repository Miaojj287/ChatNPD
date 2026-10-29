/** Local Spaces for the standalone client. Data stays in this app profile. */
import { normalizePageTree, pageAncestors, pageSubtree, pageArchiveBlocker,
  parentCandidates, setPageParent, visiblePageTree, movePageTree, deletePageTree } from './rea-local-space-tree.js';
import { LocalSpaceAttachmentStore, localAttachmentPreview, pickLocalSpaceFiles } from './rea-local-space-attachments.js';
const STORAGE_KEY = "rea.local-spaces.v1";
const MAX_SPACES = 100;
const MAX_PAGES = 500;
const MAX_BODY = 1_000_000;
let storageRevision = null;
let storageConflict = false;
let storageUnsupported = false;

function emptyState() {
  return { version: 1, spaces: [], activeSpaceId: null, activePageId: null };
}
function archiveDate(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}
function normalizeState(value) {
  if (value?.version !== 1 || !Array.isArray(value.spaces)) return emptyState();
  const spaces = value.spaces.slice(0, MAX_SPACES).filter((space) =>
    typeof space?.id === "string" && typeof space?.name === "string"
    && Array.isArray(space.pages)).map((space) => ({
      ...space, id: space.id, name: space.name.slice(0, 120),
      archivedAt: archiveDate(space.archivedAt), pinned: space.pinned === true,
      pages: space.pages.slice(0, MAX_PAGES).filter((page) =>
        typeof page?.id === "string" && typeof page?.title === "string"
        && typeof page?.body === "string").map((page) => ({
          ...page, id: page.id, title: page.title.slice(0, 160),
          body: page.body.slice(0, MAX_BODY),
          archivedAt: archiveDate(page.archivedAt), pinned: page.pinned === true,
        })),
    })).map(normalizePageTree);
  // Additive v1 fields let existing profiles reopen without a destructive migration.
  return { ...value, version: 1, spaces,
    activeSpaceId: typeof value.activeSpaceId === "string" ? value.activeSpaceId : null,
    activePageId: typeof value.activePageId === "string" ? value.activePageId : null };
}
function readState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = JSON.parse(raw ?? "null");
    storageUnsupported = raw != null && (parsed?.version !== 1 || !Array.isArray(parsed.spaces));
    const next = normalizeState(parsed);
    storageRevision = raw;
    return next;
  }
  catch { storageUnsupported = true; return emptyState(); }
}
function normalizedText(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
}
function isArchived(space, page) { return !!pageArchiveBlocker(space, page); }
function sortedItems(items, sort = "recent", trash = false) {
  const time = (entry) => Date.parse(trash ? entry.archivedAt ?? entry.updatedAt : entry.updatedAt) || 0;
  return [...items].sort((a, b) => {
    if (!trash && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (sort === "name") return (a.title ?? a.name).localeCompare(b.title ?? b.name)
      || a.id.localeCompare(b.id);
    return time(b) - time(a) || (a.title ?? a.name).localeCompare(b.title ?? b.name)
      || a.id.localeCompare(b.id);
  });
}
function searchPages(data, query, trash = false, sort = "recent") {
  const normalized = normalizedText(query), words = normalized.split(" ").filter(Boolean);
  const results = [], seen = new Set();
  for (const space of data.spaces) for (const page of space.pages) {
    if (isArchived(space, page) !== trash || seen.has(page.id)) continue;
    seen.add(page.id);
    const title = normalizedText(page.title), location = normalizedText([space.name,
      ...pageAncestors(space, page.id).map(parent => parent.title)].join(" "));
    const previewBody = page.body.replace(/\s+/g, " ").trim();
    const body = normalizedText(previewBody);
    if (!words.every((word) => title.includes(word) || location.includes(word) || body.includes(word))) continue;
    const bodyWord = words.find((word) => body.includes(word) && !title.includes(word) && !location.includes(word));
    const excerptIndex = bodyWord ? body.indexOf(bodyWord) : 0;
    const start = Math.max(0, excerptIndex - 40);
    const score = title === normalized && normalized ? 1000
      : words.reduce((total, word) => total + (title.includes(word) ? 100 : location.includes(word) ? 20 : 1), 0);
    results.push({ space, page, score,
      preview: `${start ? "…" : ""}${previewBody.slice(start, start + 130)}${previewBody.length > start + 130 ? "…" : ""}` });
  }
  if (normalized) return results.sort((a, b) => b.score - a.score
    || a.page.title.localeCompare(b.page.title) || a.page.id.localeCompare(b.page.id));
  const ordered = sortedItems(results.map(({ space, page }) => ({ ...page,
    archivedAt: pageArchiveBlocker(space, page)?.entry.archivedAt ?? null })), sort, trash);
  const order = new Map(ordered.map((page, index) => [page.id, index]));
  return results.sort((a, b) => order.get(a.page.id) - order.get(b.page.id));
}

let state = readState();
let launcher;
let panel;
let pendingMount = false;
let returnFocus;
let viewMode = "active";
let pageSort = "recent";
let query = "";
let searchResultId = null;
let pageResults = [];
let pendingConfirmation = null;
const attachmentStore = new LocalSpaceAttachmentStore();
let attachmentEpoch = 0;
let addingAttachments = false;
let attachmentPreview = null;
let attachmentPreviewRequestId = 0;
const backgroundInert = new Map();
const modalKeys = new Set();

function modalOpen() { return panel?.isConnected && !panel.hidden; }
function focusableControls() {
  if (!modalOpen()) return [];
  return [...panel.querySelectorAll('button, input, textarea, select, a[href], [tabindex], [contenteditable="true"]')]
    .filter((item) => item.tabIndex >= 0 && !item.disabled
      && !item.closest('[hidden], [inert], [aria-hidden="true"]')
      && getComputedStyle(item).visibility !== "hidden"
      && item.getClientRects().length > 0);
}
function focusDialog() {
  if (!modalOpen()) return;
  if (pendingConfirmation) {
    pendingConfirmation.layer.querySelector("[data-space-confirm-cancel]").focus({ preventScroll: true });
    return;
  }
  if (attachmentPreview) { attachmentPreview.closeButton.focus({ preventScroll: true }); return; }
  const controls = focusableControls();
  const preferred = panel.querySelector("[data-page-body]")
    ?? panel.querySelector("[data-space-form] input");
  (controls.includes(preferred) ? preferred : controls[0] ?? panel).focus({ preventScroll: true });
}
function containBackground() {
  if (!modalOpen()) return;
  for (const sibling of document.body.children) {
    if (sibling === panel || backgroundInert.has(sibling)) continue;
    backgroundInert.set(sibling, sibling.hasAttribute("inert"));
    sibling.setAttribute("inert", "");
  }
}
function restoreBackground() {
  for (const [sibling, previouslyInert] of backgroundInert) {
    if (!previouslyInert) sibling.removeAttribute("inert");
  }
  backgroundInert.clear();
}
function modalKeyDown(event) {
  if (!modalOpen()) return;
  // Keep app/composer shortcuts out of the modal, including search navigation.
  modalKeys.add(event.code || event.key);
  event.stopImmediatePropagation();
  if (event.isComposing) return;
  if (pendingConfirmation && event.key === "Escape") {
    event.preventDefault();
    finishConfirmation(false);
    return;
  }
  if (attachmentPreview && event.key === "Escape") {
    event.preventDefault(); closeAttachmentPreview(); return;
  }
  if (attachmentPreview && !attachmentPreview.layer.contains(event.target)) {
    event.preventDefault(); focusDialog(); return;
  }
  if (pendingConfirmation && !pendingConfirmation.layer.contains(event.target)) {
    event.preventDefault();
    focusDialog();
    return;
  }
  if (event.target?.matches?.("[data-space-search]")
    && ["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) {
    event.preventDefault();
    if (!pageResults.length) return;
    const index = pageResults.findIndex(({ page }) => page.id === searchResultId);
    if (event.key === "Enter") {
      const result = pageResults[index < 0 ? 0 : index];
      selectPage(result.space.id, result.page.id);
    } else {
      const next = index < 0 ? (event.key === "ArrowDown" ? 0 : pageResults.length - 1)
        : (index + (event.key === "ArrowDown" ? 1 : -1) + pageResults.length) % pageResults.length;
      searchResultId = pageResults[next].page.id;
      renderNavigation();
      panel.querySelector(`[data-result-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
    }
  } else if (event.target?.matches?.("[data-tree-page]")
    && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const id = event.target.dataset.pageId, index = pageResults.findIndex(result => result.page.id === id);
    const row = pageResults[index], space = selectedSpace();
    if (!row || !space) return;
    let targetId = id;
    if (event.key === "ArrowLeft") {
      if (row.hasChildren && row.expanded) togglePageTree(id, false);
      else targetId = row.page.parentPageId ?? id;
    } else if (event.key === "ArrowRight") {
      if (row.hasChildren && !row.expanded) togglePageTree(id, true);
      else if (row.hasChildren) targetId = pageResults[index + 1]?.page.id ?? id;
    } else {
      const next = event.key === "Home" ? 0 : event.key === "End" ? pageResults.length - 1
        : Math.min(pageResults.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
      targetId = pageResults[next]?.page.id ?? id;
    }
    [...panel.querySelectorAll('[data-tree-page]')].find(item => item.dataset.pageId === targetId)?.focus({ preventScroll: true });
  } else if (event.key === "Escape") {
    event.preventDefault();
    close();
  } else if (event.key === "Tab") {
    event.preventDefault();
    const controls = focusableControls(), index = controls.indexOf(document.activeElement);
    if (!controls.length) return panel.focus({ preventScroll: true });
    const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
      : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
    controls[next].focus({ preventScroll: true });
  } else if (!panel.contains(document.activeElement)) {
    event.preventDefault();
    focusDialog();
  }
}

function selectedSpace() {
  return state.spaces.find((space) => space.id === state.activeSpaceId) ?? null;
}
function selectedPage() {
  return selectedSpace()?.pages.find((page) => page.id === state.activePageId) ?? null;
}
function notify(message, error = false) {
  const status = panel?.querySelector("[data-space-status]");
  if (!status) return;
  status.textContent = message;
  status.dataset.error = error ? "true" : "false";
}
function commit(next, success = "已保存到本机") {
  if (pendingConfirmation) return false;
  if (storageUnsupported) { notify("本地空间数据版本无法读取；已停止写入，原始数据保持保留", true); return false; }
  if (storageConflict) { markStorageConflict(); return false; }
  try {
    // Storage events can arrive after a click/input. Compare the actual saved
    // revision before writing so an old window cannot replace a newer save.
    if (localStorage.getItem(STORAGE_KEY) !== storageRevision) {
      markStorageConflict();
      return false;
    }
    const serialized = JSON.stringify(next);
    localStorage.setItem(STORAGE_KEY, serialized);
    storageRevision = serialized;
    const previous = state;
    state = next;
    removeDeletedPageAttachments(previous, next);
    notify(success);
    return true;
  } catch {
    notify("本地保存失败；当前编辑内容仍在，请下载后重试", true);
    return false;
  }
}
function markStorageConflict() {
  storageConflict = true;
  const reload = panel?.querySelector("[data-reload-space]");
  if (reload) reload.hidden = false;
  notify("另一窗口更新了空间；当前编辑仍保留。请先下载需要保留的内容，再重新载入", true);
}
async function reloadSpace() {
  const fields = editorFields(), page = selectedPage();
  const dirty = fields && (fields.title !== page.title || fields.body !== page.body);
  if (dirty && !await askConfirmation({ title: "重新载入本地空间？", action: "重新载入", kind: "reload",
    description: `当前页面「${page.title}」有未保存的标题或正文。重新载入会放弃这些编辑；需要保留时，请先取消并下载 Markdown。` })) return;
  state = readState();
  storageConflict = false;
  const reload = panel?.querySelector("[data-reload-space]");
  if (reload) reload.hidden = true;
  render();
  notify("已载入最新本地空间");
  focusDialog();
}
function askConfirmation({ title, action, description, kind }) {
  if (!modalOpen() || pendingConfirmation) return Promise.resolve(false);
  let expectedRevision;
  try { expectedRevision = localStorage.getItem(STORAGE_KEY); }
  catch { notify("无法读取本地保存状态，操作已取消", true); return Promise.resolve(false); }
  if (kind !== "reload" && expectedRevision !== storageRevision) {
    markStorageConflict();
    return Promise.resolve(false);
  }
  attachmentPreviewRequestId += 1;
  const underlying = panel.querySelector(".rea-space-dialog");
  const layer = document.createElement("div");
  layer.className = "rea-space-confirm-layer";
  layer.dataset.spaceConfirmation = kind;
  layer.innerHTML = `<div class="rea-space-confirm-card" role="alertdialog" aria-modal="true"
      aria-labelledby="rea-space-confirm-title" aria-describedby="rea-space-confirm-description">
      <h2 id="rea-space-confirm-title" data-space-confirm-title></h2>
      <p id="rea-space-confirm-description" data-space-confirm-description></p>
      <div class="rea-space-confirm-actions"><button type="button" data-space-confirm-cancel>取消</button>
      <button type="button" class="danger" data-space-confirm-accept></button></div></div>`;
  layer.querySelector("[data-space-confirm-title]").textContent = title;
  layer.querySelector("[data-space-confirm-description]").textContent = description;
  layer.querySelector("[data-space-confirm-accept]").textContent = action;
  return new Promise((resolve) => {
    pendingConfirmation = { resolve, layer, underlying, wasInert: underlying.hasAttribute("inert"),
      returnFocus: document.activeElement, expectedRevision, expectedState: JSON.stringify(state),
      expectedDraft: JSON.stringify(editorFields()), spaceId: state.activeSpaceId, pageId: state.activePageId };
    underlying.setAttribute("inert", "");
    layer.querySelector("[data-space-confirm-cancel]").addEventListener("click", () => finishConfirmation(false));
    layer.querySelector("[data-space-confirm-accept]").addEventListener("click", () => finishConfirmation(true));
    layer.addEventListener("click", (event) => { if (event.target === layer) finishConfirmation(false); });
    panel.append(layer);
    focusDialog();
  });
}
function finishConfirmation(accepted = false) {
  const request = pendingConfirmation;
  if (!request) return;
  let valid = false, staleStorage = false;
  if (accepted && modalOpen() && request.layer.isConnected) {
    try {
      staleStorage = localStorage.getItem(STORAGE_KEY) !== request.expectedRevision;
      valid = !staleStorage && state.activeSpaceId === request.spaceId && state.activePageId === request.pageId
        && JSON.stringify(state) === request.expectedState && JSON.stringify(editorFields()) === request.expectedDraft;
    } catch { valid = false; }
  }
  pendingConfirmation = null;
  request.layer.remove();
  if (!request.wasInert) request.underlying.removeAttribute("inert");
  if (accepted && !valid) {
    if (staleStorage) markStorageConflict();
    else notify("页面或保存状态已变化，操作已取消。请重新选择", true);
  }
  if (modalOpen()) {
    const controls = focusableControls();
    if (controls.includes(request.returnFocus)) request.returnFocus.focus({ preventScroll: true });
    else focusDialog();
  }
  request.resolve(valid);
}
function button(label, onClick, className = "") {
  const item = document.createElement("button");
  item.type = "button";
  item.textContent = label;
  if (className) item.className = className;
  item.addEventListener("click", onClick);
  return item;
}
function input(placeholder, value = "") {
  const item = document.createElement("input");
  item.type = "text";
  item.placeholder = placeholder;
  item.value = value;
  item.setAttribute("aria-label", placeholder);
  return item;
}
function updatePage(fields) {
  const space = selectedSpace(), page = selectedPage();
  if (!space || !page || isArchived(space, page)) return false;
  const time = new Date().toISOString();
  const spaces = state.spaces.map((item) => item.id === space.id
    ? { ...item, updatedAt: time, pages: item.pages.map((entry) => entry.id === page.id
      ? { ...entry, ...fields, updatedAt: time } : entry) } : item);
  return commit({ ...state, spaces });
}
function editorFields() {
  const editor = panel?.querySelector("[data-space-editor]");
  const page = selectedPage(), space = selectedSpace();
  if (!editor || !page || editor.dataset.pageId !== page.id || editor.dataset.spaceId !== space?.id) return null;
  const title = editor.querySelector("[data-page-title]"), body = editor.querySelector("[data-page-body]");
  if (!title || !body || title.readOnly) return null;
  return { title: title.value.trim().slice(0, 160) || "未命名页面", body: body.value.slice(0, MAX_BODY) };
}
function flushEditor() {
  if (pendingConfirmation) return false;
  if (storageConflict) { markStorageConflict(); return false; }
  const page = selectedPage(), fields = editorFields();
  if (!fields || (fields.title === page.title && fields.body === page.body)) return true;
  return updatePage(fields);
}
function selectPage(spaceId, pageId = null) {
  if (!flushEditor()) return false;
  const containing = state.spaces.find(space => space.id === spaceId);
  if (!containing || (pageId != null && !containing.pages.some(page => page.id === pageId))) return false;
  const ancestors = new Set(pageId == null ? [] : pageAncestors(containing, pageId).map(page => page.id));
  const spaces = state.spaces.map(space => space.id === spaceId ? { ...space,
    collapsedPageIds: (space.collapsedPageIds ?? []).filter(id => !ancestors.has(id)) } : space);
  if (!commit({ ...state, spaces, activeSpaceId: spaceId, activePageId: pageId }, pageId ? "页面已打开" : "空间已打开")) return false;
  searchResultId = pageId;
  render();
  focusDialog();
  return true;
}
function createSpace(name) {
  if (!flushEditor()) return false;
  name = name.trim().slice(0, 120);
  if (!name) return notify("请输入空间名称", true);
  if (state.spaces.length >= MAX_SPACES) return notify("空间数量已达上限；垃圾篓中的空间也占用名额", true);
  const time = new Date().toISOString();
  const space = { id: crypto.randomUUID(), name, createdAt: time,
    updatedAt: time, archivedAt: null, pinned: false, pages: [] };
  if (!commit({ ...state, spaces: [...state.spaces, space],
    activeSpaceId: space.id, activePageId: null }, "空间已创建")) return false;
  viewMode = "active";
  render();
  return true;
}
function createPage(title, parentPageId = null) {
  if (!flushEditor()) return false;
  const space = selectedSpace();
  if (!space || space.archivedAt || viewMode === "trash") return notify("请先选择未归档的空间", true);
  if (parentPageId != null && !space.pages.some(page => page.id === parentPageId && !isArchived(space, page)))
    return notify("父页面不可用；请选择同一空间中的可用页面", true);
  title = title.trim().slice(0, 160) || "未命名页面";
  if (space.pages.length >= MAX_PAGES) return notify("页面数量已达上限；垃圾篓中的页面也占用名额", true);
  const time = new Date().toISOString();
  const page = { id: crypto.randomUUID(), title, body: "", createdAt: time,
    updatedAt: time, archivedAt: null, pinned: false, parentPageId };
  const ancestors = new Set(parentPageId == null ? [] : [...pageAncestors(space, parentPageId).map(page => page.id), parentPageId]);
  const spaces = state.spaces.map((item) => item.id === space.id
    ? { ...item, pages: [...item.pages, page], updatedAt: time,
      collapsedPageIds: (item.collapsedPageIds ?? []).filter(id => !ancestors.has(id)) } : item);
  if (!commit({ ...state, spaces, activePageId: page.id }, "页面已创建")) return false;
  render();
  focusDialog();
  return true;
}
function downloadPage() {
  const page = selectedPage(), fields = editorFields();
  if (!page) return;
  // Export the visible draft as a fallback when persistence fails.
  const content = fields ?? page;
  const blob = new Blob([`# ${content.title}\n\n${content.body}\n`],
    { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${content.title.replace(/[\\/:*?"<>|]/g, "-") || "页面"}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
async function archivePage() {
  if (!flushEditor()) return;
  const space = selectedSpace(), page = selectedPage();
  if (!space || !page || isArchived(space, page)) return;
  const nestedCount = pageSubtree(space, page.id).length - 1;
  if (!await askConfirmation({ title: `归档页面「${page.title}」？`, action: "移到垃圾篓", kind: "archive-page",
    description: `页面位于「${space.name}」。本页${nestedCount ? `及其 ${nestedCount} 个子页面` : ""}会移到垃圾篓，内容保留在本机。恢复父页面后，其未单独归档的子页面一同恢复。` })) return;
  const time = new Date().toISOString();
  const spaces = state.spaces.map((item) => item.id === space.id
    ? { ...item, pages: item.pages.map((entry) => entry.id === page.id
      ? { ...entry, archivedAt: time } : entry) } : item);
  if (commit({ ...state, spaces }, "页面已移到垃圾篓，可随时恢复")) { viewMode = "trash"; render(); }
}
async function archiveSpace() {
  if (!flushEditor()) return;
  const space = selectedSpace();
  if (!space || space.archivedAt) return;
  if (!await askConfirmation({ title: `归档空间「${space.name}」？`, action: "移到垃圾篓", kind: "archive-space",
    description: `这个空间及其 ${space.pages.length} 个页面会移到垃圾篓。内容保留在本机，可随时恢复。` })) return;
  const spaces = state.spaces.map((item) => item.id === space.id
    ? { ...item, archivedAt: new Date().toISOString() } : item);
  if (commit({ ...state, spaces }, "空间已移到垃圾篓，可随时恢复")) { viewMode = "trash"; render(); }
}
function restoreSpace() {
  const space = selectedSpace();
  if (!space?.archivedAt) return;
  const spaces = state.spaces.map((item) => item.id === space.id ? { ...item, archivedAt: null } : item);
  if (commit({ ...state, spaces }, "空间已恢复；单独归档的页面仍在垃圾篓")) { viewMode = "active"; render(); }
}
function restorePage() {
  const space = selectedSpace(), page = selectedPage();
  if (!space || !page || space.archivedAt) return;
  const blocker = pageArchiveBlocker(space, page);
  if (!blocker || blocker.kind !== "page") return;
  const spaces = state.spaces.map((item) => item.id === space.id
    ? { ...item, pages: item.pages.map((entry) => entry.id === blocker.entry.id ? { ...entry, archivedAt: null } : entry) } : item);
  if (commit({ ...state, spaces }, blocker.entry.id === page.id ? "页面及未单独归档的子页面已恢复" : "父页面已恢复；单独归档的后代仍在垃圾篓")) {
    viewMode = isArchived(selectedSpace(), selectedPage()) ? "trash" : "active"; render();
  }
}
async function removePage() {
  const space = selectedSpace(), page = selectedPage();
  if (!space || !page || !isArchived(space, page)) return;
  const nestedCount = pageSubtree(space, page.id).length - 1;
  if (!await askConfirmation({ title: `永久删除页面「${page.title}」？`, action: "永久删除", kind: "delete-page",
    description: `页面位于「${space.name}」。本页${nestedCount ? `及其 ${nestedCount} 个子页面（包括单独归档的页面）` : ""}将永久删除；本机正文及目录结构无法恢复。` })) return;
  const spaces = state.spaces.map((item) => item.id === space.id
    ? deletePageTree(item, page.id) : item);
  if (commit({ ...state, spaces, activePageId: null }, "页面已永久删除")) render();
}
async function removeSpace() {
  const space = selectedSpace();
  if (!space?.archivedAt) return;
  if (!await askConfirmation({ title: `永久删除空间「${space.name}」？`, action: "永久删除", kind: "delete-space",
    description: `这个空间及其 ${space.pages.length} 个页面将永久删除，本机内容无法恢复。` })) return;
  if (commit({ ...state, spaces: state.spaces.filter((item) => item.id !== space.id),
    activeSpaceId: null, activePageId: null }, "空间已永久删除")) render();
}
function togglePinned(kind) {
  if (!flushEditor()) return;
  const space = selectedSpace(), page = selectedPage();
  if (!space || space.archivedAt || (kind === "page" && (!page || isArchived(space, page)))) return;
  const spaces = state.spaces.map((item) => item.id !== space.id ? item
    : kind === "space" ? { ...item, pinned: !item.pinned }
    : { ...item, pages: item.pages.map((entry) => entry.id === page.id ? { ...entry, pinned: !entry.pinned } : entry) });
  if (commit({ ...state, spaces }, "置顶已更新")) render(false);
}
function movePage(destinationId) {
  if (!flushEditor()) return false;
  const space = selectedSpace(), page = selectedPage();
  const destination = state.spaces.find((entry) => entry.id === destinationId);
  if (!space || !page || isArchived(space, page) || !destination || destination.archivedAt || destination.id === space.id)
    return false;
  const moved = movePageTree(state, space.id, page.id, destination.id, MAX_PAGES);
  if (!moved.ok) { notify(moved.reason === "capacity" ? "目标空间没有足够名额容纳本页及子页面"
    : moved.reason === "identity-conflict" ? "目标空间存在相同页面 ID，移动已取消" : "页面移动目标不可用", true); return false; }
  const time = new Date().toISOString();
  const spaces = moved.spaces.map(item => item.id === space.id || item.id === destination.id ? { ...item, updatedAt: time } : item);
  if (!commit({ ...state, spaces, activeSpaceId: destination.id }, `本页及 ${moved.movedIds.length - 1} 个子页面已移到「${destination.name}」根目录`)) return false;
  renderPreservingEditor();
  focusDialog();
  return true;
}

function renderPreservingEditor() {
  const editor = panel?.querySelector('[data-space-editor]'), page = selectedPage();
  const title = editor?.querySelector('[data-page-title]'), body = editor?.querySelector('[data-page-body]');
  const retain = page && editor?.dataset.pageId === page.id && title && body
    && (title.value.trim().slice(0, 160) || '未命名页面') === page.title && body.value === page.body;
  render();
  // The same page moved to another Space. Rebuild its location/actions while
  // retaining the actual text controls and their browser undo histories.
  if (retain) {
    panel.querySelector('[data-page-title]')?.replaceWith(title);
    panel.querySelector('[data-page-body]')?.replaceWith(body);
  }
}

function changePageParent(parentId) {
  if (!flushEditor()) return false;
  const space = selectedSpace(), page = selectedPage();
  if (!space || !page) return false;
  const result = setPageParent(space, page.id, parentId || null);
  if (!result.ok) { notify("父页面不可用；不能选择本页、子页面、已归档页面或其他空间的页面", true); return false; }
  if (!commit({ ...state, spaces: state.spaces.map(item => item.id === space.id ? result.space : item) },
    parentId ? "父页面已设置；正文与子页面保持保留" : "页面已移到空间根目录")) return false;
  renderNavigation();
  return true;
}
function togglePageTree(pageId, expanded) {
  if (!flushEditor()) return false;
  const space = selectedSpace();
  if (!space?.pages.some(page => page.id === pageId && !isArchived(space, page))) return false;
  const collapsed = new Set(space.collapsedPageIds ?? []);
  if (expanded) collapsed.delete(pageId); else collapsed.add(pageId);
  if (!commit({ ...state, spaces: state.spaces.map(item => item.id === space.id
    ? { ...item, collapsedPageIds: [...collapsed] } : item) }, expanded ? "目录已展开" : "目录已收起")) return false;
  renderNavigation();
  return true;
}

function attachmentOwner() {
  const space = selectedSpace(), page = selectedPage();
  return space && page ? { spaceId: space.id, pageId: page.id } : null;
}
function attachmentOwnerCurrent(owner, writing = false) {
  if (!owner || !modalOpen() || state.activeSpaceId !== owner.spaceId || state.activePageId !== owner.pageId
    || storageConflict || storageUnsupported || (writing && pendingConfirmation)) return false;
  const space = selectedSpace(), page = selectedPage();
  try { return !!space && !!page && localStorage.getItem(STORAGE_KEY) === storageRevision
    && (!writing || !isArchived(space, page)); } catch { return false; }
}
function savedPageAlive(pageId) {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (saved?.version !== 1 || !Array.isArray(saved.spaces)) return null;
    return saved.spaces.some(space => Array.isArray(space.pages) && space.pages.some(page => page?.id === pageId));
  } catch { return null; }
}
function removeDeletedPageAttachments(previous, next) {
  const live = new Set(next.spaces.flatMap(space => space.pages.map(page => page.id)));
  const removed = [...new Set(previous.spaces.flatMap(space => space.pages.map(page => page.id)).filter(id => !live.has(id)))];
  if (!removed.length) return;
  attachmentStore.removePages(removed).catch(() => {
    if (modalOpen()) notify('页面已删除；附件副本清理未完成，下次打开空间时会重试', true);
  });
}
async function attachPageFiles() {
  if (addingAttachments || !flushEditor()) return;
  const owner = attachmentOwner();
  if (!attachmentOwnerCurrent(owner, true)) return;
  addingAttachments = true;
  for (const control of panel.querySelectorAll('[data-add-page-attachment]')) control.disabled = true;
  notify('请选择本地文件；保存的是文件副本');
  try {
    const files = await pickLocalSpaceFiles();
    if (!files.length) return;
    if (!attachmentOwnerCurrent(owner, true)) throw Error('页面已变化，附件选择已取消');
    const entries = await attachmentStore.add(owner.pageId, files, () => attachmentOwnerCurrent(owner, true));
    if (!attachmentOwnerCurrent(owner, true)) {
      await attachmentStore.remove(owner.pageId, entries.map(entry => entry.id));
      throw Error('页面已变化，未将附件保留到其他页面');
    }
    await refreshPageAttachments();
    if(attachmentOwnerCurrent(owner))notify(`${entries.length} 个文件副本已保存到本机`);
  } catch(error) { if (modalOpen()) notify(error?.message ?? '附件保存失败；原始文件保持保留', true); }
  finally {
    addingAttachments = false;
    const control = panel?.querySelector('[data-add-page-attachment]');
    if (control) { control.textContent = '添加附件'; control.disabled = !attachmentOwnerCurrent(attachmentOwner(), true); }
  }
}
async function downloadAttachment(entry) {
  const owner = attachmentOwner();
  if (!attachmentOwnerCurrent(owner) || owner.pageId !== entry.pageId) return;
  try {
    const file = await attachmentStore.read(owner.pageId, entry, () => attachmentOwnerCurrent(owner));
    if (!attachmentOwnerCurrent(owner)) return;
    const url = URL.createObjectURL(file.blob), link = document.createElement('a');
    link.href = url; link.download = file.metadata.name;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
    notify('已交给本机下载；原始文件保持保留');
  } catch(error) { if (attachmentOwnerCurrent(owner)) notify(error?.message ?? '附件无法下载', true); }
}
function closeAttachmentPreview(restoreFocus = true, cancelPending = true) {
  if (cancelPending) attachmentPreviewRequestId += 1;
  const current = attachmentPreview;
  if (!current) return;
  attachmentPreview = null;
  current.layer.remove();
  if (current.url) URL.revokeObjectURL(current.url);
  if (!current.wasInert) current.underlying.removeAttribute('inert');
  if (restoreFocus && modalOpen()) {
    const controls = focusableControls();
    if (controls.includes(current.returnFocus)) current.returnFocus.focus({ preventScroll: true });
    else focusDialog();
  }
}
async function openAttachment(entry) {
  const owner = attachmentOwner();
  if (!attachmentOwnerCurrent(owner) || owner.pageId !== entry.pageId || pendingConfirmation) return;
  const requestId = ++attachmentPreviewRequestId, returnFocus = document.activeElement;
  const current = () => requestId === attachmentPreviewRequestId && attachmentOwnerCurrent(owner) && !pendingConfirmation;
  try {
    const file = await attachmentStore.read(owner.pageId, entry, current);
    if (!current()) return;
    closeAttachmentPreview(false, false);
    const preview = localAttachmentPreview(file.metadata, file.bytes);
    const layer = document.createElement('div'); layer.className = 'rea-space-confirm-layer';
    const card = document.createElement('section'); card.className = 'rea-space-confirm-card';
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', '本地附件');
    card.style.width = 'min(52em, 100%)';
    const heading = document.createElement('h2'); heading.textContent = file.metadata.name;
    const details = document.createElement('p'); details.textContent = `${file.metadata.size} 字节 · 本地文件副本`;
    const content = document.createElement('div'); content.style.maxHeight = '60vh'; content.style.overflow = 'auto';
    content.tabIndex = 0; content.dataset.attachmentPreviewContent = '';
    content.setAttribute('role', 'region'); content.setAttribute('aria-label', `附件「${file.metadata.name}」预览`);
    let url = null;
    if (preview.kind === 'image') {
      url = URL.createObjectURL(new Blob([file.blob], { type: preview.mimeType }));
      const image = document.createElement('img'); image.src = url; image.alt = file.metadata.name;
      image.style.maxWidth = '100%'; image.style.maxHeight = '60vh';
      image.addEventListener('error', () => { const hint = document.createElement('p'); hint.textContent = '图片无法显示，请下载原文件查看'; content.replaceChildren(hint); }, { once: true });
      content.append(image);
    } else {
      if(preview.truncated){const hint=document.createElement('p');hint.textContent=`预览显示前 ${preview.shownBytes} 字节；下载可查看完整文件`;content.append(hint);}
      const text = document.createElement(preview.kind === 'text' ? 'pre' : 'p');
      text.textContent = preview.kind === 'text' ? preview.text : preview.message;
      text.style.whiteSpace = 'pre-wrap'; text.style.overflowWrap = 'anywhere'; content.append(text);
    }
    const actions = document.createElement('div'); actions.className = 'rea-space-confirm-actions';
    const closeButton = button('关闭附件', () => closeAttachmentPreview());
    actions.append(button('下载文件', () => downloadAttachment(entry)), closeButton);
    card.append(heading, details, content, actions); layer.append(card);
    const underlying = panel.querySelector('.rea-space-dialog');
    attachmentPreview = { layer, underlying, wasInert: underlying.hasAttribute('inert'), url, closeButton, returnFocus };
    underlying.setAttribute('inert', ''); panel.append(layer); focusDialog();
  } catch(error) { if (current()) notify(error?.message ?? '附件无法打开', true); }
}
async function removeAttachment(entry) {
  const owner = attachmentOwner();
  if (!attachmentOwnerCurrent(owner, true) || owner.pageId !== entry.pageId || !flushEditor()) return;
  if (!await askConfirmation({ title: `移除附件「${entry.name}」？`, action: '移除本地副本', kind: 'remove-attachment',
    description: '仅移除此页面在本机保存的附件副本。原始文件及页面正文保持保留。' })) return;
  if (!attachmentOwnerCurrent(owner, true)) return;
  try {
    await attachmentStore.remove(owner.pageId, [entry.id]);
    if (attachmentOwnerCurrent(owner)) { await refreshPageAttachments(); notify('本地附件副本已移除'); }
  } catch(error) { if (attachmentOwnerCurrent(owner)) notify(error?.message ?? '附件移除失败', true); }
}
async function refreshPageAttachments() {
  const owner = attachmentOwner(), container = panel?.querySelector('[data-space-attachments]');
  if (!owner || !container) return;
  const epoch = ++attachmentEpoch;
  container.replaceChildren();
  const heading = document.createElement('strong'); heading.textContent = '本地附件';
  const hint = document.createElement('small'); hint.textContent = ' 文件副本仅保存在此设备 · 使用本机存储配额';
  const add = button(addingAttachments ? '正在添加…' : '添加附件', attachPageFiles);
  add.dataset.addPageAttachment = ''; add.disabled = addingAttachments || !attachmentOwnerCurrent(owner, true);
  const header = document.createElement('div'); header.className = 'rea-space-editor-actions'; header.append(heading, hint, add);
  const list = document.createElement('div'); list.dataset.pageAttachmentList = ''; list.style.maxHeight = '8em'; list.style.overflow = 'auto';
  list.textContent = '正在读取附件…'; container.append(header, list);
  try {
    const entries = await attachmentStore.list(owner.pageId);
    if (epoch !== attachmentEpoch || !attachmentOwnerCurrent(owner) || !container.isConnected) return;
    list.replaceChildren();
    if (!entries.length) list.textContent = '尚未添加本地附件';
    for (const entry of entries) {
      const row = document.createElement('div'); row.className = 'rea-space-editor-actions'; row.dataset.attachmentId = entry.id ?? '';
      const name = document.createElement('span'); name.textContent = `${entry.name}${entry.available ? ` · ${entry.size} 字节` : ''}`;
      const open = button(/\.(png|jpe?g|gif|webp|txt|md|csv|tsv|json|xml|log|js|ts|tsx|jsx|mjs|css|py|sh|yml|yaml|svg)$/i.test(entry.name) ? '打开' : '查看附件', () => openAttachment(entry));
      open.dataset.openPageAttachment = ''; open.disabled = !entry.available;
      const download = button('下载', () => downloadAttachment(entry)); download.dataset.downloadPageAttachment = ''; download.disabled = !entry.available;
      row.append(name, open, download);
      if (!isArchived(selectedSpace(), selectedPage()) && entry.id) {
        const remove = button('移除', () => removeAttachment(entry), 'danger'); remove.dataset.removePageAttachment = ''; row.append(remove);
      }
      list.append(row);
    }
  } catch(error) {
    if (epoch === attachmentEpoch && attachmentOwnerCurrent(owner)) {
      list.textContent = error?.message ?? '本地附件存储暂不可用，原始文件保持保留';
      add.disabled = true;
    }
  }
}

function renderNavigation() {
  if (!panel) return;
  const trash = viewMode === "trash", searching = !!normalizedText(query);
  const spaceList = panel.querySelector("[data-space-list]"), pageList = panel.querySelector("[data-page-list]");
  spaceList.replaceChildren();
  pageList.replaceChildren();
  for (const space of sortedItems(state.spaces.filter((entry) => !!entry.archivedAt === trash), pageSort, trash)) {
    const item = button(`${space.pinned ? "★ " : ""}${space.name}`, () => selectPage(space.id),
      space.id === state.activeSpaceId ? "selected" : "");
    item.dataset.spaceId = space.id;
    item.setAttribute("aria-pressed", String(space.id === state.activeSpaceId));
    spaceList.append(item);
  }
  if (!spaceList.children.length) {
    const hint = document.createElement("p"); hint.className = "rea-space-hint";
    hint.textContent = trash ? "没有归档的空间" : "新建一个空间开始记录";
    spaceList.append(hint);
  }
  const space = selectedSpace();
  pageResults = searchPages(state, query, trash, pageSort);
  if (!searching && !trash) pageResults = space ? visiblePageTree(space, items => sortedItems(items, pageSort))
    .map(row => ({ ...row, space })) : [];
  const treeMode = !searching && !trash;
  if (treeMode) { pageList.setAttribute("role", "tree"); pageList.setAttribute("aria-label", "页面目录"); }
  else { pageList.removeAttribute("role"); pageList.removeAttribute("aria-label"); }
  const scopeLabel = searching ? `搜索全部${trash ? "归档" : "可用"}页面` : trash ? "垃圾篓中的页面" : space?.name ?? "选择或新建空间";
  panel.querySelector("[data-space-selected-name]").textContent = scopeLabel;
  const pageCount = treeMode && space ? space.pages.filter(page => !isArchived(space, page)).length : pageResults.length;
  panel.querySelector("[data-page-count]").textContent = `${pageCount} 个页面${treeMode && pageCount !== pageResults.length ? ` · ${pageResults.length} 个可见` : ""}`;
  const search = panel.querySelector("[data-space-search]");
  const selection = pageResults.findIndex(({ page }) => page.id === searchResultId);
  if (selection < 0) searchResultId = null;
  search.removeAttribute("aria-activedescendant");
  for (const [index, result] of pageResults.entries()) {
    const { page, space: containingSpace } = result;
    const item = button("", () => selectPage(containingSpace.id, page.id),
      page.id === state.activePageId && containingSpace.id === state.activeSpaceId ? "selected" : "");
    item.id = `rea-space-result-${index}`;
    item.dataset.pageId = page.id;
    item.dataset.resultIndex = String(index);
    item.classList.toggle("keyboard-selected", page.id === searchResultId && search === document.activeElement);
    item.setAttribute("aria-pressed", String(page.id === state.activePageId && containingSpace.id === state.activeSpaceId));
    if (treeMode) {
      item.dataset.treePage = "";
      item.setAttribute("role", "treeitem");
      item.setAttribute("aria-level", String(result.depth + 1));
      item.setAttribute("aria-selected", String(page.id === state.activePageId));
      if (result.hasChildren) item.setAttribute("aria-expanded", String(result.expanded));
      item.style.flex = "1"; item.style.minWidth = "0";
    }
    const title = document.createElement("span");
    title.className = "rea-space-result-title";
    title.textContent = `${page.pinned ? "★ " : ""}${page.title}`;
    item.append(title);
    if (searching || trash) {
      const location = document.createElement("span"); location.className = "rea-space-result-location";
      const blocker = pageArchiveBlocker(containingSpace, page);
      location.textContent = [containingSpace.name, ...pageAncestors(containingSpace, page.id).map(parent => parent.title)].join(" / ")
        + (containingSpace.archivedAt ? " · 空间已归档" : blocker?.entry.id !== page.id && blocker ? " · 随父页面归档" : "");
      item.append(location);
    }
    if (searching && result.preview) {
      const preview = document.createElement("span"); preview.className = "rea-space-result-preview";
      preview.textContent = result.preview; item.append(preview);
    }
    if (page.id === searchResultId && search === document.activeElement) search.setAttribute("aria-activedescendant", item.id);
    if (treeMode) {
      const row = document.createElement("div"); row.dataset.pageTreeNode = page.id;
      row.setAttribute("role", "none"); row.style.display = "flex"; row.style.alignItems = "start";
      row.style.paddingInlineStart = `${result.depth * .8}em`;
      row.style.minWidth = `${result.depth * .8 + 8}em`;
      const toggle = button(result.hasChildren ? result.expanded ? "▾" : "▸" : "", () => {
        if (togglePageTree(page.id, !result.expanded))
          [...pageList.querySelectorAll('[data-page-tree-toggle]')].find(control => control.dataset.pageTreeToggle === page.id)?.focus({ preventScroll: true });
      });
      toggle.dataset.pageTreeToggle = page.id;
      toggle.setAttribute("aria-label", `${result.expanded ? "收起" : "展开"}页面「${page.title}」`);
      toggle.setAttribute("aria-expanded", String(result.expanded));
      toggle.style.width = "2em"; toggle.style.flex = "none"; toggle.style.paddingInline = ".25em";
      if (!result.hasChildren) { toggle.disabled = true; toggle.style.visibility = "hidden"; }
      row.append(toggle, item); pageList.append(row);
    } else pageList.append(item);
  }
  if (!pageResults.length) {
    const hint = document.createElement("p"); hint.className = "rea-space-hint";
    hint.textContent = searching ? `没有找到“${query}”。试试其他关键词。`
      : trash ? "没有归档的页面" : "选择页面，或在下方新建页面。";
    pageList.append(hint);
  }
  panel.querySelector("[data-space-count]").textContent = `${state.spaces.filter((entry) => !!entry.archivedAt === trash).length} 个空间`;
  panel.querySelector("[data-new-page]").disabled = !space || !!space.archivedAt || trash;
  panel.querySelector("[data-page-form] input").disabled = !space || !!space.archivedAt || trash;
  panel.querySelector("[data-delete-space]").disabled = !space;
  panel.querySelector("[data-delete-space]").textContent = space?.archivedAt ? "永久删除空间" : "归档空间";
  panel.querySelector("[data-rename-space]").disabled = !space || !!space.archivedAt;
  const restore = panel.querySelector("[data-restore-space]");
  restore.hidden = !space?.archivedAt;
  const pin = panel.querySelector("[data-pin-space]");
  pin.disabled = !space || !!space.archivedAt;
  pin.textContent = space?.pinned ? "取消置顶空间" : "置顶空间";
  pin.setAttribute("aria-pressed", String(!!space?.pinned));
  for (const item of panel.querySelectorAll("[data-space-view]")) {
    item.classList.toggle("selected", item.dataset.spaceView === viewMode);
    item.setAttribute("aria-pressed", String(item.dataset.spaceView === viewMode));
  }
  const page = selectedPage(), pagePin = panel.querySelector("[data-pin-page]");
  if (pagePin) { pagePin.textContent = page?.pinned ? "取消置顶" : "置顶页面"; pagePin.setAttribute("aria-pressed", String(!!page?.pinned)); }
  renderPageLocation();
}

function renderPageLocation() {
  const space = selectedSpace(), page = selectedPage(), location = panel?.querySelector('[data-page-location]');
  if (!space || !page || !location) return;
  location.replaceChildren();
  location.setAttribute('role', 'group'); location.setAttribute('aria-label', '页面路径');
  location.style.display = 'flex'; location.style.flexWrap = 'wrap'; location.style.alignItems = 'center'; location.style.gap = '.25em';
  location.append(button(space.name, () => selectPage(space.id)));
  for (const ancestor of pageAncestors(space, page.id)) {
    const separator = document.createElement('span'); separator.textContent = '/'; separator.setAttribute('aria-hidden', 'true');
    const crumb = button(ancestor.title, () => selectPage(space.id, ancestor.id)); crumb.dataset.pageAncestor = ancestor.id;
    location.append(separator, crumb);
  }
  const current = document.createElement('span'); current.textContent = `/ ${page.title}${isArchived(space, page) ? ' · 已归档，只读' : ''}`;
  current.setAttribute('aria-current', 'page'); location.append(current);
}
function render(renderEditor = true) {
  if (!panel) return;
  if (pendingConfirmation) finishConfirmation(false);
  renderNavigation();
  if (!renderEditor) return;
  closeAttachmentPreview(false);
  attachmentEpoch += 1;
  const editor = panel.querySelector("[data-space-editor]");
  editor.replaceChildren();
  const space = selectedSpace(), page = selectedPage();
  editor.dataset.spaceId = space?.id ?? "";
  editor.dataset.pageId = page?.id ?? "";
  if (!page) {
    const hint = document.createElement("p"); hint.className = "rea-space-hint";
    hint.textContent = space?.archivedAt ? "这个空间已归档。恢复空间后可继续编辑。"
      : "选择页面，或在左侧新建页面。内容仅保存在本机。";
    editor.append(hint);
    return;
  }
  const archived = isArchived(space, page);
  const location = document.createElement("div"); location.className = "rea-space-editor-location";
  location.dataset.pageLocation = "";
  const title = input("页面标题", page.title);
  title.dataset.pageTitle = "";
  title.maxLength = 160;
  title.readOnly = archived;
  title.addEventListener("change", () => { if (flushEditor()) renderNavigation(); });
  const area = document.createElement("textarea");
  area.dataset.pageBody = "";
  area.setAttribute("aria-label", "页面正文");
  area.readOnly = archived;
  area.value = page.body;
  area.placeholder = "在这里记录想法、文档或项目资料…";
  area.addEventListener("input", () => {
    if (area.value.length > MAX_BODY) {
      area.value = area.value.slice(0, MAX_BODY);
      notify("页面内容已达上限", true);
    }
    flushEditor();
    if (query) renderNavigation();
  });
  const toolbar = document.createElement("div"); toolbar.className = "rea-space-editor-actions";
  toolbar.append(button("下载 Markdown", downloadPage));
  if (archived) {
    const blocker = pageArchiveBlocker(space, page);
    const restoreLabel = space.archivedAt ? "恢复所属空间" : blocker?.entry.id === page.id ? "恢复页面" : `恢复父页面「${blocker?.entry.title}」`;
    toolbar.append(button(restoreLabel, space.archivedAt ? restoreSpace : restorePage),
      button("永久删除页面", removePage, "danger"));
  } else {
    const pin = button(page.pinned ? "取消置顶" : "置顶页面", () => togglePinned("page"));
    pin.dataset.pinPage = "";
    pin.setAttribute("aria-pressed", String(page.pinned));
    const destinations = state.spaces.filter((entry) => !entry.archivedAt && entry.id !== space.id);
    const move = document.createElement("select"); move.dataset.pageMoveDestination = "";
    move.setAttribute("aria-label", "页面移动目标空间");
    const placeholder = document.createElement("option"); placeholder.value = ""; placeholder.textContent = "本页及子页移动到空间…"; move.append(placeholder);
    for (const destination of sortedItems(destinations, "name")) {
      const option = document.createElement("option"); option.value = destination.id; option.textContent = destination.name; move.append(option);
    }
    move.disabled = !destinations.length;
    const moveButton = button("移动", () => movePage(move.value)); moveButton.disabled = true;
    move.addEventListener("change", () => { moveButton.disabled = !move.value; });
    const parent = document.createElement('select'); parent.dataset.pageParent = ''; parent.setAttribute('aria-label', '父页面');
    const rootOption = document.createElement('option'); rootOption.value = ''; rootOption.textContent = '空间根目录'; parent.append(rootOption);
    for (const candidate of sortedItems(parentCandidates(space, page.id), 'name')) {
      const option = document.createElement('option'); option.value = candidate.id;
      option.textContent = [...pageAncestors(space, candidate.id).map(entry => entry.title), candidate.title].join(' / ');
      parent.append(option);
    }
    parent.value = page.parentPageId ?? '';
    const setParent = button('设置父页面', () => changePageParent(parent.value)); setParent.dataset.setPageParent = '';
    const child = button('新建子页面', () => createPage('未命名页面', page.id)); child.dataset.newChildPage = '';
    toolbar.append(pin, parent, setParent, child, move, moveButton, button("归档页面", archivePage, "danger"));
  }
  const attachments = document.createElement('section'); attachments.dataset.spaceAttachments = '';
  editor.append(location, title, area, attachments, toolbar);
  renderPageLocation();
  refreshPageAttachments();
}

function mount() {
  if (!panel) {
    panel = document.createElement("section");
    panel.id = "rea-local-space-panel";
    panel.hidden = true;
    panel.tabIndex = -1;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "本地空间");
    panel.innerHTML = `<div class="rea-space-dialog">
      <header><strong>本地空间</strong><span>仅保存在此设备</span>
        <button type="button" data-close aria-label="关闭本地空间">×</button></header>
      <div class="rea-space-controls">
        <input type="search" data-space-search placeholder="搜索页面标题、正文和空间名称" aria-label="搜索全部本地页面" aria-controls="rea-space-page-results" autocomplete="off">
        <div class="rea-space-view-controls" role="group" aria-label="页面范围">
          <button type="button" data-space-view="active" aria-pressed="true">空间</button>
          <button type="button" data-space-view="trash" aria-pressed="false">垃圾篓</button></div>
        <select data-page-sort aria-label="页面排序"><option value="recent">最近更新</option><option value="name">名称</option></select>
        <button type="button" data-reload-space hidden>重新载入</button>
      </div><div class="rea-space-layout">
        <aside class="rea-space-spaces"><h2>空间 <small data-space-count></small></h2><div data-space-list></div>
          <form data-space-form><input name="name" placeholder="空间名称" aria-label="空间名称" maxlength="120" required>
          <button type="submit">新建空间</button></form></aside>
        <aside class="rea-space-pages"><h2 data-space-selected-name></h2><small data-page-count aria-live="polite"></small><div data-page-list id="rea-space-page-results"></div>
          <form data-page-form><input name="title" placeholder="页面标题" aria-label="新页面标题" maxlength="160">
          <button type="submit" data-new-page>新建根页面</button></form>
          <div class="rea-space-utilities"><button type="button" data-pin-space>置顶空间</button>
          <button type="button" data-rename-space>重命名空间</button><button type="button" data-restore-space hidden>恢复空间</button>
          <button type="button" data-delete-space>归档空间</button></div></aside>
        <main class="rea-space-editor" data-space-editor></main>
      </div><footer><span data-space-status role="status">本地空间可离线使用</span>
        <span>分享与多人协作需要另行接入官方云端账户与服务</span></footer>
    </div>`;
    document.body.append(panel);
    panel.querySelector("[data-close]").addEventListener("click", close);
    panel.querySelector("[data-reload-space]").addEventListener("click", reloadSpace);
    panel.querySelector("[data-space-search]").addEventListener("input", (event) => {
      query = event.target.value; searchResultId = null; renderNavigation();
    });
    panel.querySelector("[data-page-sort]").addEventListener("change", (event) => {
      pageSort = event.target.value === "name" ? "name" : "recent"; renderNavigation();
    });
    for (const item of panel.querySelectorAll("[data-space-view]")) item.addEventListener("click", () => {
      viewMode = item.dataset.spaceView; searchResultId = null; renderNavigation();
    });
    panel.querySelector("[data-space-form]").addEventListener("submit", (event) => {
      event.preventDefault();
      const field = event.currentTarget.elements.name;
      const renameId = field.dataset.renameSpaceId;
      if (renameId) {
        if (!flushEditor()) return;
        const name = field.value.trim().slice(0, 120), target = state.spaces.find((space) => space.id === renameId);
        if (!name) return notify("请输入空间名称", true);
        if (!target || target.archivedAt) return notify("这个空间已归档；请恢复后重命名", true);
        const spaces = state.spaces.map((space) => space.id === renameId
          ? { ...space, name, updatedAt: new Date().toISOString() } : space);
        if (commit({ ...state, spaces }, "空间已重命名")) {
          delete field.dataset.renameSpaceId;
          field.value = "";
          render();
        }
      } else if (createSpace(field.value)) field.value = "";
    });
    panel.querySelector("[data-page-form]").addEventListener("submit", (event) => {
      event.preventDefault();
      const field = event.currentTarget.elements.title;
      if (createPage(field.value)) field.value = "";
    });
    panel.querySelector("[data-delete-space]").addEventListener("click", () => selectedSpace()?.archivedAt ? removeSpace() : archiveSpace());
    panel.querySelector("[data-restore-space]").addEventListener("click", restoreSpace);
    panel.querySelector("[data-pin-space]").addEventListener("click", () => togglePinned("space"));
    panel.querySelector("[data-rename-space]").addEventListener("click", () => {
      const space = selectedSpace();
      if (!space || space.archivedAt) return;
      const field = panel.querySelector("[data-space-form] input");
      field.value = space.name;
      field.focus();
      field.select();
      field.dataset.renameSpaceId = space.id;
    });
    panel.addEventListener("click", (event) => {
      if (pendingConfirmation && !pendingConfirmation.layer.contains(event.target)) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
    panel.addEventListener("click", (event) => { if (event.target === panel) close(); });
  }
  if (!launcher) {
    launcher = button("▦  本地空间", open, "rea-local-space-launcher");
    launcher.dataset.localSpaceLauncher = "";
  }
  const navigation = document.querySelector("nav[role=navigation]");
  launcher.hidden = !navigation;
  if (navigation && launcher.parentElement !== navigation) navigation.append(launcher);
  if (!navigation && launcher.isConnected) launcher.remove();
  launcher.dataset.placement = "navigation";
  containBackground();
}
function open() {
  mount();
  if (modalOpen()) return focusDialog();
  returnFocus = document.activeElement;
  panel.hidden = false;
  render();
  if (storageUnsupported) notify("本地空间数据版本无法读取；已停止写入，原始数据保持保留", true);
  else attachmentStore.removeOrphans(savedPageAlive).catch(() => {
    if (modalOpen()) notify('附件存储维护未完成；下次打开空间时会重试', true);
  });
  containBackground();
  focusDialog();
}
function close() {
  closeAttachmentPreview(false);
  finishConfirmation(false);
  if (!panel || panel.hidden || !flushEditor()) return;
  if (panel.contains(document.activeElement)) document.activeElement.blur();
  panel.hidden = true;
  attachmentEpoch += 1;
  restoreBackground();
  const original = returnFocus;
  returnFocus = null;
  const candidate = original?.isConnected && !original.closest?.("[inert], [hidden]")
    && original.getClientRects?.().length ? original : launcher;
  if (candidate?.isConnected && !candidate.hidden && !candidate.closest?.("[inert]"))
    candidate.focus({ preventScroll: true });
}
window.addEventListener("keydown", modalKeyDown, true);
window.addEventListener("keyup", (event) => {
  const captured = modalKeys.delete(event.code || event.key);
  if (modalOpen() || captured) event.stopImmediatePropagation();
}, true);
window.addEventListener("focusin", (event) => {
  if (!modalOpen() || panel.contains(event.target)) return;
  event.stopImmediatePropagation();
  focusDialog();
}, true);
window.addEventListener("storage", (event) => {
  if (event.key !== STORAGE_KEY) return;
  finishConfirmation(false);
  // A delayed notification for a revision already read/saved needs no rebuild.
  if (localStorage.getItem(STORAGE_KEY) === storageRevision) return;
  const fields = editorFields(), page = selectedPage();
  if (storageConflict || (fields && (fields.title !== page.title || fields.body !== page.body))) {
    markStorageConflict();
    return;
  }
  state = readState(); render();
});
new MutationObserver(() => {
  if (pendingConfirmation && (!panel?.isConnected || panel.hidden)) finishConfirmation(false);
  if (panel && !panel.isConnected) { closeAttachmentPreview(false); attachmentEpoch += 1; restoreBackground(); panel = null; }
  if (pendingMount) return;
  pendingMount = true;
  requestAnimationFrame(() => { pendingMount = false; mount(); });
}).observe(document.documentElement, { childList: true, subtree: true });
if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", mount, { once: true });
else mount();
window.addEventListener("resize", mount);
window.addEventListener("pagehide", () => { closeAttachmentPreview(false); finishConfirmation(false); });
