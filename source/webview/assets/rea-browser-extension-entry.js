// Both entries keep the original embedded browser settings component.
export const LOCAL_EXTENSION_MANAGER_URL = "chatnpd-extensions://manager/";
const LOCAL_QUERY = "chatnpd-extension-manager";
const nativeExtensions = () => globalThis.electronBridge?.reaBrowserPermissions?.nativeSiteSettings === true;

export function isLocalExtensionManager(search) {
  return nativeExtensions() && new URLSearchParams(search ?? "").get(LOCAL_QUERY) === "local";
}

export function extensionManagerInitialUrl(search, defaultUrl) {
  return isLocalExtensionManager(search) ? LOCAL_EXTENSION_MANAGER_URL : defaultUrl;
}

export function extensionManagerSearch(search, local) {
  const query = new URLSearchParams(search ?? "");
  if (local) query.set(LOCAL_QUERY, "local"); else query.delete(LOCAL_QUERY);
  const value = query.toString();
  return value ? `?${value}` : "";
}

export function LocalExtensionsEntry({ jsx, Button, local, onOpen, children }) {
  if (!nativeExtensions()) return children;
  return jsx.jsxs("div", { className: "flex h-full min-h-0 flex-col", children: [
    jsx.jsx("div", { className: "flex shrink-0 justify-end border-b border-default px-3 py-2 no-drag", children:
      jsx.jsx(Button, { color: "secondary", size: "toolbar", onClick: onOpen,
        children: local ? "原生扩展管理" : "本地扩展记录" }) }),
    jsx.jsx("div", { className: "min-h-0 flex-1", children }),
  ] });
}
