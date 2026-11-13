import { GN as Menu, UN as Dropdown, XN as initializeMenu, cU as Chevron, YNt as jsxRuntime, XVt as reactRuntime } from "./app-shared-2cae01273bae.js";
import { ModelMenuEntry } from "./rea-model-settings.js";
import { findChatModel, chatModelSelectionIssue } from "./rea-chat-provider-catalog.js";

// Keep the existing renderer menu realm, keyboard behaviour and theme.
export function ChatModelMenu({ settings, catalog, selection, onSelect, disabled = false, Trigger }) {
  initializeMenu();
  const jsx = jsxRuntime(), React = reactRuntime();
  const [open, setOpen] = React.useState(false);
  const selected = findChatModel(catalog, selection);
  const model = catalog ? selected?.displayName || selected?.model || (selection ? chatModelSelectionIssue(catalog, selection) === "disabled" ? "所选模型已停用" : "所选模型已移除" : "请选择模型") : settings?.model || "尚未配置模型";
  const valueFor = (providerId, modelId) => `${providerId}:${modelId}`;
  const selectedValue = selected ? valueFor(selected.selection.providerId, selected.selection.modelId) : "";
  const choose = (providerId, modelId) => { setOpen(false); onSelect?.({ providerId, modelId }); };
  const enabledModels = catalog?.enabledModels ?? catalog?.providers?.filter(provider => provider.enabled !== false).flatMap(provider => provider.models.filter(row => row.enabled !== false).map(row => ({ ...row, providerId: provider.id, providerName: provider.name }))) ?? [];
  const groups = [];
  for (const row of enabledModels) { let group = groups.find(item => item.providerId === row.providerId); if (!group) groups.push(group = { providerId: row.providerId, providerName: row.providerName, rows: [] }); group.rows.push(row); }
  return jsx.jsxs(Dropdown, {
    open, onOpenChange: setOpen, disabled, side: "top", align: "end", contentWidth: "menuBounded",
    triggerButton: Trigger ? jsx.jsx(Trigger, { model, disabled }) : jsx.jsxs("button", {
      type: "button", className: "rea-chat-model-trigger", disabled,
      "aria-label": "选择聊天模型", title: model,
      children: [jsx.jsx("span", { className: "rea-chat-model-name", children: model }), jsx.jsx(Chevron, { className: "icon-xs" })],
    }),
    children: [
      // One section per connection when several are enabled; a single
      // connection keeps the original flat "模型" list.
      ...(catalog ? enabledModels.length ? groups.map(group => jsx.jsxs(React.Fragment, { children: [
        jsx.jsx(Menu.SectionLabel, { children: groups.length > 1 ? group.providerName : "模型" }),
        jsx.jsx(Menu.RadioGroup, { value: selectedValue, children: group.rows.map(row => jsx.jsx(Menu.RadioItem, { value: valueFor(row.providerId, row.id), onSelect: () => choose(row.providerId, row.id), children: row.displayName || row.model }, valueFor(row.providerId, row.id))) }),
      ] }, group.providerId)) : [jsx.jsx(Menu.SectionLabel, { children: "模型" }, "label"), jsx.jsx(Menu.Message, { children: "添加连接后即可选择模型。" }, "empty")]
        : [jsx.jsx(Menu.SectionLabel, { children: "模型" }, "label"), settings?.model ? jsx.jsx(Menu.RadioGroup, { value: settings.model, children: jsx.jsx(Menu.RadioItem, { value: settings.model, onSelect: () => setOpen(false), children: settings.model }) }, "legacy") : jsx.jsx(Menu.Message, { children: "添加连接后即可开始聊天。" }, "empty")]),
      jsx.jsx(Menu.Separator, {}),
      jsx.jsx(ModelMenuEntry, { Item: Menu.Item, closeMenu: setOpen }),
    ],
  });
}
