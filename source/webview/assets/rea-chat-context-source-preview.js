import { t as SkillContentsModal, n as initializeSkillContentsModal } from "./skill-contents-modal-de1a913b6a6b.js";
import { n as SkillMarkdown, r as initializeSkillMarkdown } from "./plugin-skill-preview-f01c9d7c1a88.js";
import { t as DialogShell, n as initializeDialogShell } from "./dialog-shell-54895648cec3.js";
import { T6 as Button, TN as DialogFooter, AN as initializeDialogBody, tkt as initializeButton, D6 as initializeButtonStyles,
  OJ as SkillIcon, aX as initializeIcons } from "./app-shared-2cae01273bae.js";

function savedChatMessages(source, observation) {
  if (source.conversationContextType !== "past_conversation" || !observation?.savedRead || source.excerpt) return null;
  try {
    const messages = JSON.parse(observation.content);
    return Array.isArray(messages) && messages.length <= 2048 && messages.every(message => ["user", "assistant"].includes(message?.role) && typeof message.text === "string") ? messages : null;
  } catch { return null; }
}

export function ContextSourcePreview({ React, source, observation, onClose, onOpenPast }) {
  initializeSkillMarkdown(); initializeSkillContentsModal(); initializeDialogShell(); initializeDialogBody(); initializeButton(); initializeButtonStyles(); initializeIcons();
  const h = React.createElement, local = observation?.savedRead === true;
  const note = local ? `${source.excerpt ? "当时读取的节选" : "当时读取并保存的内容"}${typeof observation.retrievedAt === "string" ? ` · ${new Date(observation.retrievedAt).toLocaleString("zh-CN")}` : ""}`
    : "服务返回的来源引用；本条回复没有保存其原始全文。";
  const body = observation?.content ?? (source.kind === "memory"
    ? [source.sidebarCitation?.snippet, source.sidebarCitation?.reason, source.snippet].filter(Boolean).join("\n\n") : null);
  const chatMessages = savedChatMessages(source, observation);
  const savedChat = source.conversationContextType === "past_conversation" && local;
  const content = h("div", { className: "flex flex-col gap-3 p-4", "data-chatnpd-context-source-preview": source.key },
    h("p", { className: "text-sm text-secondary" }, note),
    chatMessages ? h("div", { className: "flex flex-col gap-5" }, ...chatMessages.map((message,index) => h("section", { key:index,className:"min-w-0" },
      h("p", { className: "mb-2 text-sm text-tertiary" }, message.role === "user" ? "用户" : "ChatNPD"),
      h(SkillMarkdown, { markdown: message.text, shouldBlockExternalEgress: true }))))
      : savedChat ? h("p", { className: "text-sm text-secondary", role: "status" }, "所读取聊天较长，当前仅保存节选；可以打开原聊天查看原文。")
      : body ? h(SkillMarkdown, { markdown: body, omitTitle: source.kind === "skill", shouldBlockExternalEgress: true })
      : h("p", { className: "text-sm text-tertiary", role: "status" }, "此引用没有可显示的原文。"));
  const footer = h(DialogFooter, { expandSingleButton: false },
    observation?.openTarget && onOpenPast ? h(Button, { color: "secondary", onClick: onOpenPast }, "打开原聊天") : null,
    h(Button, { color: "ghost", onClick: onClose }, "关闭"));
  if (source.kind === "skill") return h(SkillContentsModal, { icon: h(SkillIcon), title: source.label, name: source.name ?? source.label,
    description: source.resource ? `技能资源 · ${source.resource}` : source.description ?? source.pluginName ?? "技能来源", isOpen: true,
    onOpenChange: value => { if (!value) onClose(); }, footer, children: content });
  return h(DialogShell, { title: source.label, subtitle: source.conversationContextType === "past_conversation" ? "过去聊天来源" : "记忆来源", size: "wide", onClose, footer,
    children: content });
}
