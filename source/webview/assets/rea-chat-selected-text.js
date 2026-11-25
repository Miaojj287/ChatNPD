import { t as SelectionOverlay, n as initializeSelectionOverlay } from "./overlay-56db5fb6ebc3.js";
import { t as SelectionToolbar, n as initializeSelectionToolbar } from "./toolbar-e7746be8492e.js";
import { reaOriginalSelectedTextAttachments as SelectedTextAttachments,
  reaOriginalSelectedTextAttachmentsInit as initializeSelectedTextAttachments,
  Ro as SelectedTextSummary, Bo as initializeSelectedTextSummary } from "./app-primary-7d7313419f84.js";

const fingerprint = async message => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
  new TextEncoder().encode(JSON.stringify([message.text, message.dynamicContent ?? null])))), byte => byte.toString(16).padStart(2, "0")).join("");

export function SelectedReplyOverlay({ jsx, containerRef, onAdd, onOpenSideChat, disabled, excludeSideChat = false }) {
  if (disabled) return null;
  initializeSelectionOverlay(); initializeSelectionToolbar();
  return jsx(SelectionOverlay, { align: "start", targetContainerRefs: [containerRef],
    // The parent chat ignores answers inside its 侧边聊天 panel; that panel has its own overlay.
    targetSelector: excludeSideChat ? 'article[data-message-author-role="assistant"]:not([data-chatnpd-side-chat] article) [data-chatnpd-answer]'
      : 'article[data-message-author-role="assistant"] [data-chatnpd-answer]',
    children: selection => jsx("span", { className: "contents", "data-chatnpd-selected-reply-action": true,
      children: jsx(SelectionToolbar, { conversationTerminology: "chat", selectedText: selection.selectedText,
        onAddSelectedText: text => void onAdd({ text, selectionRange: selection.selectionRange, target: selection.target }),
        // Original selectedTextOverlay.askInSideChat ("在侧边聊天中提问").
        onOpenSideChat: onOpenSideChat ? text => void onOpenSideChat({ text, selectionRange: selection.selectionRange, target: selection.target }) : undefined }) }),
  });
}

export function SelectedReplyCards({ jsx, attachments, onNavigate, onRemove, onRemoveAll, disabled, compact = false }) {
  if (!attachments?.length) return null;
  // Original side chat composer: one "N 个已选文本片段" pill (selectedTextAttachments.numSelections).
  if (compact && onRemoveAll) {
    initializeSelectedTextSummary();
    return jsx("span", { className: "contents", inert: disabled || undefined, "data-chatnpd-selected-text-cards": true,
      children: jsx(SelectedTextSummary, { selections: attachments.map(item => item.text), onRemove: () => { if (!disabled) void onRemoveAll(); } }) });
  }
  if (!onRemove) {
    initializeSelectedTextSummary();
    return jsx("div", { className: "flex justify-end", "data-chatnpd-sent-selected-text": true,
      children: jsx(SelectedTextSummary, { selections: attachments.map(item => item.text),
        onNavigate: onNavigate ? () => onNavigate(attachments[0]) : undefined }) });
  }
  initializeSelectedTextAttachments();
  return jsx("span", { className: "contents", inert: disabled || undefined, "data-chatnpd-selected-text-cards": true,
    children: jsx(SelectedTextAttachments, { attachments,
      onNavigate: onNavigate ? (sourceMessageId, text, sourceOccurrence) => {
        const quote = attachments.find(item => item.sourceMessageId === sourceMessageId && item.text === text && item.sourceOccurrence === sourceOccurrence);
        if (quote && !disabled) void onNavigate(quote);
      } : undefined,
      onRemove: onRemove ? id => { if (!disabled) void onRemove(id); } : undefined }),
  });
}

// One saved-answer quote record from an overlay selection: the answer id, its
// content fingerprint and which occurrence of the text was selected.
export async function selectedReplyRecord(selection, messages) {
  if (!selection.target?.isConnected
    || !selection.target.contains(selection.selectionRange.startContainer) || !selection.target.contains(selection.selectionRange.endContainer)) throw Error("当前回答已变化，请重新选中后提问");
  const sourceMessageId = selection.target.closest('article[data-message-id]')?.dataset.messageId;
  const source = messages.find(message => message.id === sourceMessageId && message.role === "assistant" && message.status !== "streaming");
  if (!source) throw Error("请从已保存的回答正文选择引用");
  if (typeof selection.text !== "string" || !selection.text.trim() || selection.text.length > 32768) throw Error("每条消息最多引用8个片段，单个片段最多32768字符");
  const sourceHash = await fingerprint(source);
  let occurrence = 0;
  const before = selection.selectionRange.cloneRange(); before.selectNodeContents(selection.target);
  before.setEnd(selection.selectionRange.startContainer, selection.selectionRange.startOffset);
  const textBefore = before.toString(); let start = 0, position;
  while ((position = textBefore.indexOf(selection.text, start)) !== -1) { occurrence++; start = position + Math.max(1, selection.text.length); }
  return { id: crypto.randomUUID(), text: selection.text.trim(), sourceMessageId, sourceFingerprint: sourceHash, sourceOccurrence: occurrence };
}

export function useSelectedReplyDraft(React, { getState, save, onError, focus }) {
  const [attachments, setAttachments] = React.useState([]), [saving, setSaving] = React.useState(false);
  const ref = React.useRef([]), pending = React.useRef(false), mounted = React.useRef(true);
  React.useEffect(() => () => { mounted.current = false; }, []);
  const restore = records => { ref.current = records ?? []; setAttachments(ref.current); };
  const persist = async (next, state) => {
    if (pending.current || state.blocked || !state.isCurrent()) throw Error("请等待当前操作结束后调整引用");
    pending.current = true; setSaving(true);
    try { await save(next, state); if (mounted.current && state.isCurrent()) { restore(next); focus?.(); } }
    finally { pending.current = false; if (mounted.current) setSaving(false); }
  };
  const add = async selection => {
    const state = getState();
    try {
      if (state.blocked || pending.current || !state.isCurrent()) throw Error("当前回答已变化，请重新选中后提问");
      if (ref.current.length >= 8) throw Error("每条消息最多引用8个片段，单个片段最多32768字符");
      const record = await selectedReplyRecord(selection, state.messages);
      if (!state.isCurrent()) return;
      await persist([...ref.current, record], state);
    } catch (error) { if (mounted.current && state.isCurrent()) onError(error.message || "引用未保存"); }
  };
  const addRecords = async records => {
    const state = getState();
    try {
      if (ref.current.length + records.length > 8) throw Error("每条消息最多引用8个片段，单个片段最多32768字符");
      await persist([...ref.current, ...records], state);
    } catch (error) { if (mounted.current && state.isCurrent()) onError(error.message || "引用未保存"); }
  };
  const removeAll = async () => {
    const state = getState();
    try { await persist([], state); }
    catch (error) { if (mounted.current && state.isCurrent()) onError(error.message || "引用未移除"); }
  };
  const remove = async id => {
    const state = getState();
    try { await persist(ref.current.filter(item => item.id !== id), state); }
    catch (error) { if (mounted.current && state.isCurrent()) onError(error.message || "引用未移除"); }
  };
  return { attachments, ref, saving, pending, add, addRecords, remove, removeAll, restore,
    adopt: thread => restore(thread?.draftSelectedTextAttachments), clear: () => restore([]) };
}
