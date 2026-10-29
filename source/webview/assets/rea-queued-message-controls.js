// Match the original queue row's edit restriction across mouse and keyboard.
// Removing a saved message is a separate action and keeps its original policy.
export function canEditQueuedMessage(message) {
  if (message == null || typeof message !== "object" || Array.isArray(message)) return false;
  const submission = message.submission;
  return submission == null || submission.status === "queued";
}

export async function beginQueuedMessageEdit(actions, messageId) {
  // Read at action time: the rendered row may predate a pending/sending update.
  if (!canEditQueuedMessage(actions.get(messageId))) return null;
  return actions.remove(messageId);
}
