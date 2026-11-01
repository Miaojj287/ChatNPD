const validQueue = queue => queue?.version === 1 && Number.isSafeInteger(queue.revision)
  && queue.revision >= 0 && Array.isArray(queue.messages);

// Queue revisions belong to a Chat and advance separately from the reply's
// event sequence. A late reply snapshot or IPC result keeps the newer queue.
export function currentChatQueue(previous, incoming) {
  if (!validQueue(incoming)) return previous;
  if (validQueue(previous) && previous.revision > incoming.revision) return previous;
  return incoming;
}

export function applyChatQueueUpdate(thread, queue) {
  if (!thread) return thread;
  const next = currentChatQueue(thread.queuedMessages, queue);
  return next === thread.queuedMessages ? thread : { ...thread, queuedMessages: next };
}
