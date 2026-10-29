import { YNt as jsxRuntime, XVt as reactRuntime, tkt as initializeIntl, dkt as useIntl, qSt as useNavigate } from "./app-shared-2cae01273bae.js";

/** Local help lives in the original settings shell and uses its navigation. */
export function HelpSettings() {
  initializeIntl();
  const intl = useIntl(), navigate = useNavigate(), react = reactRuntime(), jsx = jsxRuntime();
  const [error, setError] = react.useState("");
  const zh = intl.locale?.startsWith("zh"), text = (cn, en) => zh ? cn : en;
  const action = async fn => { setError(""); try { await fn(); } catch { setError(text("无法打开，请稍后重试。", "Could not open this tool. Try again.")); } };
  const button = (label, description, fn) => jsx.jsxs("button", {
    type: "button", className: "flex w-full cursor-interaction flex-col gap-1 rounded-xl border border-default p-4 text-start hover:bg-primary-ghost-hover focus-visible:outline-2 focus-visible:outline-offset-2",
    onClick: () => action(fn), children: [jsx.jsx("span", { className: "font-medium", children: label }), jsx.jsx("span", { className: "text-sm text-secondary", children: description })]
  }, label);
  return jsx.jsxs("section", { className: "flex flex-col gap-6", style: { width: "100%", maxWidth: 800, margin: "0 auto", padding: "32px 24px", boxSizing: "border-box" }, "data-chatnpd-help-settings": "", children: [
    jsx.jsxs("header", { className: "flex flex-col gap-2", children: [
      jsx.jsx("h1", { className: "text-xl font-semibold", children: text("帮助", "Help") }),
      jsx.jsx("p", { className: "text-sm text-secondary", children: text("ChatNPD 的使用说明与本机管理工具。", "ChatNPD usage notes and local management tools.") })
    ] }),
    jsx.jsxs("div", { className: "flex flex-col gap-3", children: [
      button(text("键盘快捷键", "Keyboard shortcuts"), text("查看和调整 ChatNPD 的快捷键。", "View and customize ChatNPD shortcuts."), () => navigate("/settings/keyboard-shortcuts")),
      button(text("任务管理器", "Task manager"), text("查看浏览器、扩展程序与本机任务。", "Inspect browser, extension and local tasks."), () => window.electronBridge.reaHelp.taskManager()),
      button(text("电脑操作设置", "Computer use settings"), text("管理 ChatNPD 可以使用的应用及电脑操作权限。", "Manage the apps and computer permissions available to ChatNPD."), () => navigate("/settings/computer-use")),
      button(text("浏览器设置", "Browser settings"), text("管理浏览器与扩展程序；可用项取决于当前运行环境。", "Manage the browser and extensions. Available options depend on the running environment."), () => navigate("/settings/browser-use"))
    ] }),
    jsx.jsxs("div", { className: "flex flex-col gap-3 text-sm text-secondary", children: [
      jsx.jsx("h2", { className: "font-medium text-default", children: text("使用说明", "Usage notes") }),
      jsx.jsx("p", { children: text("在新聊天中输入任务，可以添加文件或图片；执行过程中可停止当前回合。需要权限时，请核对请求的应用、文件或命令，再选择允许或拒绝。", "Enter a task in a new chat and optionally add files or images. You can stop the current turn while it runs. Review the requested app, file or command before allowing or declining access.") }),
      jsx.jsx("p", { children: text("模型连接失败时，从应用菜单打开“模型连接设置”检查地址、协议与模型。AI 回复和工具能力取决于所配置的服务；macOS 权限在系统设置中管理。", "If the model cannot connect, open Model connection settings in the application menu and check the address, protocol and model. AI responses and tool capabilities depend on the configured service. Manage macOS permissions in System Settings.") }),
      jsx.jsx("p", { children: text("聊天和本机配置在应用更新时保留。ChatNPD 尚未配置自动更新源。", "Chats and local settings are retained when updating the application. ChatNPD does not currently have an automatic update source.") })
    ] }),
    error ? jsx.jsx("p", { role: "alert", className: "text-sm text-danger", children: error }) : null
  ] });
}
