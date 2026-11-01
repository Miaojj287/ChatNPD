import { YNt as jsxRuntime, tkt as initializeIntl, dkt as useIntl, qSt as useNavigate } from "./app-shared-2cae01273bae.js";
import { t as SettingsLayout, r as initializeSettingsLayout } from "./settings-content-layout-5b11fcf439d5.js";
import { ModelConnections } from "./rea-chat-provider-catalog.js";
export function ModelMenuEntry({ Item, closeMenu }) {
  initializeIntl(); const intl = useIntl(), navigate = useNavigate(), J = jsxRuntime(), zh = intl.locale?.startsWith("zh");
  return J.jsx(Item, { onSelect: () => { closeMenu?.(false); navigate("/settings/models"); }, children: zh ? "自定义模型…" : "Custom models…" });
}
export function addModelMenuFooter(footer, Item, closeMenu) {
  const J = jsxRuntime(); return J.jsxs(J.Fragment, { children: [footer, J.jsx("div", { className: "my-1 border-t border-default" }), J.jsx(ModelMenuEntry, { Item, closeMenu })] });
}
export function ModelsSettings() {
  initializeIntl(); initializeSettingsLayout();
  const J = jsxRuntime(), intl = useIntl(), zh = intl.locale?.startsWith("zh");
  return J.jsx(SettingsLayout, { title: zh ? "自定义模型" : "Custom models", subtitle: zh ? "选择提供商，配置连接与模型。已启用模型可在聊天和工作会话中选择。" : "Choose a provider and configure its connection and models. Enabled models are available in chats and Work.", "data-chatnpd-model-settings": "", children: J.jsx(ModelConnections, {}) });
}
