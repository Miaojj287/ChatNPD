// Chat-mode handlers for the original app commands (shared shortcut table in
// app-shared; registered with the original command hook, which takes
// precedence over the Work fallbacks while a local Chat is shown):
// 归档 ⌘⇧A, 置顶 ⌥⌘P, 重命名 ⌥⌘R, 删除聊天, 复制最后一个代码块 ⌘⇧;, 复制为 Markdown.
import { bpn as useOriginalCommand } from "./app-initial-feb30b196d11.js";

export function chatMarkdown(thread) {
  const rows = [`# ${thread?.title || "聊天"}`];
  for (const message of thread?.messages ?? []) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = String(message.text ?? "").trim();
    const files = [...(message.files ?? []), ...(message.images ?? [])].map(file => file?.name).filter(Boolean);
    if (!text && !files.length) continue;
    rows.push(`## ${message.role === "user" ? "你" : "ChatNPD"}`, [text, files.length ? `附件：${files.join("、")}` : ""].filter(Boolean).join("\n\n"));
  }
  return rows.join("\n\n") + "\n";
}
export function lastCodeBlock(thread) {
  for (const message of [...(thread?.messages ?? [])].reverse()) {
    if (message.role !== "assistant") continue;
    const blocks = [...String(message.text ?? "").matchAll(/(^|\n)(```|~~~)[^\n]*\n([\s\S]*?)\n\2(?=\n|$)/g)];
    if (blocks.length) return blocks.at(-1)[3];
  }
  return null;
}
async function copy(text) { await navigator.clipboard.writeText(text); }

export function useChatCommands({ enabled, surfaceActive, getThread, onArchive, onTogglePin, onRename, onDelete, onNotice }) {
  const live = { surfaceActive, getThread, onArchive, onTogglePin, onRename, onDelete, onNotice };
  const ref = useChatCommands.ref ??= { current: live }; ref.current = live; // one Chat surface at a time
  const active = () => enabled && ref.current.surfaceActive?.() === true && Boolean(ref.current.getThread()?.id);
  const run = callback => () => { if (!active()) return false; void Promise.resolve().then(callback).catch(error => ref.current.onNotice?.(error?.message || "操作未完成")); };
  const options = { enabled, isActive: active };
  useOriginalCommand("archiveThread", run(() => ref.current.onArchive()), options);
  useOriginalCommand("toggleThreadPin", run(() => ref.current.onTogglePin()), options);
  useOriginalCommand("renameThread", run(() => ref.current.onRename()), options);
  useOriginalCommand("deleteChat", run(() => ref.current.onDelete()), options);
  useOriginalCommand("copyLastCodeBlock", run(async () => {
    const code = lastCodeBlock(ref.current.getThread());
    if (code == null) { ref.current.onNotice?.("此聊天还没有代码块"); return; }
    await copy(code);
  }), options);
  useOriginalCommand("copyConversationMarkdown", run(() => copy(chatMarkdown(ref.current.getThread()))), options);
}
