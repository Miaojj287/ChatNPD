// Local counterpart of shipped QF/ZF. Only the current live assistant owns
// the working timer; optimistic submit/loading states have no service turn.
export function chatComposerInputStatus(message, { placeholder, compact = false } = {}) {
  const active = message?.role === "assistant" && message.status === "streaming"
    && typeof message.requestId === "string" && message.requestId.length > 0;
  const startedAt = active ? message.activity?.startedAt ?? message.createdAt : null;
  const workingStartedAtMs = Number.isFinite(startedAt) && startedAt > 0 ? startedAt : null;
  let heading = null;
  if (active) {
    const activity = message.activity;
    const currentTool = [...(activity?.tools ?? [])].reverse().find(tool => tool.status === "in_progress");
    const latestComment = [...(activity?.comments ?? [])].reverse().find(comment => typeof comment.text === "string" && comment.text.trim());
    const value = currentTool?.label ?? latestComment?.text;
    if (typeof value === "string" && value.trim()) heading = value.trim();
  }
  const showProgress = active && compact;
  return {
    workingStartedAtMs,
    placeholder: showProgress ? "" : placeholder,
    heading: showProgress ? heading : null,
    showProgress,
  };
}
