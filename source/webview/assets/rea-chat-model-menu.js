import { GN as Menu, UN as Dropdown, XN as initializeMenu, cU as Chevron, YNt as jsxRuntime, XVt as reactRuntime } from "./app-shared-2cae01273bae.js";
import { ModelMenuEntry } from "./rea-model-settings.js";
import { findChatModel } from "./rea-chat-provider-catalog.js";

// Keep the existing renderer menu realm, keyboard behaviour and theme.
export function ChatModelMenu({ settings, catalog, selection, onSelect, disabled = false, Trigger }) {
  initializeMenu();
  const jsx = jsxRuntime(), React = reactRuntime();
  const [open, setOpen] = React.useState(false);
  const selected = findChatModel(catalog, selection);
  const model = catalog ? selected?.model || (selection ? "所选模型已移除" : "请选择模型") : settings?.model || "尚未配置模型";
  const valueFor = (providerId, modelId) => `${providerId}:${modelId}`;
  const selectedValue = selected ? valueFor(selected.selection.providerId, selected.selection.modelId) : "";
  const choose = (providerId, modelId) => { setOpen(false); onSelect?.({ providerId, modelId }); };
  const enabledModels = catalog?.enabledModels ?? catalog?.providers?.filter(provider => provider.enabled !== false).flatMap(provider => provider.models.filter(row => row.enabled !== false).map(row => ({ ...row, providerId: provider.id, providerName: provider.name }))) ?? [];
  return jsx.jsxs(Dropdown, {
    open, onOpenChange: setOpen, disabled, side: "top", align: "end", contentWidth: "menuBounded",
    triggerButton: Trigger ? jsx.jsx(Trigger, { model, disabled }) : jsx.jsxs("button", {
      type: "button", className: "rea-chat-model-trigger", disabled,
      "aria-label": "选择聊天模型", title: model,
      children: [jsx.jsx("span", { className: "rea-chat-model-name", children: model }), jsx.jsx(Chevron, { className: "icon-xs" })],
    }),
    children: [
      jsx.jsx(Menu.SectionLabel, { children: "聊天模型" }),
      catalog ? enabledModels.length ? jsx.jsx(Menu.RadioGroup, {
        value: selectedValue,
        children: enabledModels.map(row => {
          const ambiguous = enabledModels.some(other => other.providerId !== row.providerId && other.model === row.model);
          return jsx.jsx(Menu.RadioItem, { value: valueFor(row.providerId, row.id), onSelect: () => choose(row.providerId, row.id), children: ambiguous ? `${row.model} · ${row.providerName}` : row.model }, valueFor(row.providerId, row.id));
        }),
      }) : jsx.jsx(Menu.Message, { children: "添加连接后即可选择聊天模型。" }) : settings?.model ? jsx.jsx(Menu.RadioGroup, {
        value: settings.model,
        children: jsx.jsx(Menu.RadioItem, { value: settings.model, onSelect: () => setOpen(false), children: settings.model }),
      }) : jsx.jsx(Menu.Message, { children: "添加连接后即可开始聊天。" }),
      jsx.jsx(Menu.Separator, {}),
      jsx.jsx(ModelMenuEntry, { Item: Menu.Item, closeMenu: setOpen }),
    ],
  });
}
