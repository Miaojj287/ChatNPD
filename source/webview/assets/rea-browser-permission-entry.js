// Keep the original embedded settings component and Button intact.
export function LegacyPermissionsEntry({ jsx, Button, onOpen, children }) {
  if (globalThis.electronBridge?.reaBrowserPermissions?.nativeSiteSettings !== true) return children;
  return jsx.jsxs("div", { className: "flex h-full min-h-0 flex-col", children: [
    jsx.jsx("div", { className: "flex shrink-0 justify-end border-b border-default px-3 py-2 no-drag", children:
      jsx.jsx(Button, { color: "secondary", size: "toolbar", onClick: onOpen,
        children: "旧网站权限记录" }) }),
    jsx.jsx("div", { className: "min-h-0 flex-1", children }),
  ] });
}
