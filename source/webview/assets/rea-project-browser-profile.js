// Sidebar project menu "浏览器资料" (2026-11-19). Adds one submenu item to the
// original local-project menu (built by the original Xlr item list), using the
// same checkbox submenu shape as the original "Move to section" entry. The
// chosen profile is the project's default for new browser Tabs of its sessions;
// each Tab can still switch profile from its own menu. Saved in main's
// browser-profiles registry (projectDefaults), never in project metadata.
const bridge = () => globalThis.electronBridge?.reaBrowserProfiles;
let snapshot = null, pending = null, subscribed = false;

function accept(value) {
  const data = value?.snapshot ?? value;
  if (!data || !Array.isArray(data.profiles) || !Number.isSafeInteger(data.revision)) return;
  if (snapshot && data.revision < snapshot.revision) return;
  snapshot = data;
}
function refresh() {
  const api = bridge();
  if (pending || typeof api?.list !== "function") return pending;
  pending = Promise.resolve().then(() => api.list({})).then(accept, () => {}).finally(() => { pending = null; });
  return pending;
}
function ensureLoaded() {
  const api = bridge();
  if (!subscribed && typeof api?.subscribe === "function") {
    subscribed = true;
    try { api.subscribe(accept); } catch { subscribed = false; }
  }
  void refresh();
}
// Prefetch so the first menu open already lists the profiles.
try { ensureLoaded(); } catch { /* The bridge is absent outside the desktop app. */ }

const normalizedRoot = value => typeof value === "string" && value.startsWith("/") ? value.replace(/(.)\/+$/, "$1") : null;
const messages = {
  menu: {id: "chatnpd.projectBrowserProfile.menu", defaultMessage: "浏览器资料", description: "Project menu submenu that chooses the default in-app browser profile for this project"},
  none: {id: "chatnpd.projectBrowserProfile.none", defaultMessage: "不指定", description: "Project browser profile choice that keeps the usual default"},
  name: {id: "chatnpd.projectBrowserProfile.name", defaultMessage: "{name}", description: "User-supplied browser profile name"},
  loading: {id: "chatnpd.projectBrowserProfile.loading", defaultMessage: "正在读取浏览器资料…", description: "Disabled row while browser profiles load"},
};

function choose(roots, profileId) {
  const api = bridge();
  if (typeof api?.setProjectDefault !== "function") return;
  Promise.resolve(api.setProjectDefault({hostId: "local", roots, profileId})).then(accept, error => {
    console.warn("ChatNPD project browser profile was not saved", error);
    void refresh();
  });
}

export function projectBrowserProfileMenu(project, items, icon) {
  try {
    ensureLoaded();
    if (!Array.isArray(items)) return items;
    const roots = [...new Set((project?.rootPaths ?? (project?.path == null ? [] : [project.path])).map(normalizedRoot).filter(Boolean))];
    if (!roots.length) return items;
    let submenu;
    if (!snapshot) submenu = [{id: "project-browser-profile-loading", message: messages.loading, enabled: false}];
    else {
      const profiles = snapshot.profiles.filter(profile => profile.browserKind !== "chrome");
      const defaults = Array.isArray(snapshot.projectDefaults) ? snapshot.projectDefaults : [];
      const current = roots.map(root => defaults.find(row => row?.hostId === "local" && row.root === root)?.profileId ?? null);
      // Several roots with different defaults show no checked row.
      const selected = current.every(id => id === current[0]) ? current[0] : undefined;
      submenu = [
        {id: "project-browser-profile:none", message: messages.none, type: "checkbox", closeOnSelect: true,
          checked: selected === null, onSelect: () => choose(roots, null)},
        {id: "project-browser-profile-separator", type: "separator"},
        ...profiles.map(profile => ({id: "project-browser-profile:" + profile.id, message: messages.name,
          messageValues: {name: profile.name}, type: "checkbox", closeOnSelect: true,
          checked: selected === profile.id, onSelect: () => choose(roots, profile.id)})),
      ];
    }
    const entry = {id: "project-browser-profile", ...(icon ? {icon} : {}), message: messages.menu, submenu};
    const next = [...items], index = next.findIndex(item => item?.id === "edit-project");
    next.splice(index < 0 ? next.length : index + 1, 0, entry);
    return next;
  } catch { return items; }
}
