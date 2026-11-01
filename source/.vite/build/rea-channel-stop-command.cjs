"use strict";
const crypto = require("node:crypto");
const digest = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const terminal = new Set(["completed", "failed", "stopped", "canceled"]);

// Only a complete explicit command is control input. Quotations or prose
// containing /stop remain ordinary text. A Telegram addressed command has
// already been matched to the confirmed bot by its message normalizer.
function isStopCommand(event) {
  return !event?.media?.length&&(event?.text?.trim() === "/stop" || event?.controlCommand === "stop");
}

function createChannelStopCommands({ getState, getRuntime, authorize, stopReceipt, persist, storeReply, readReceipt, jobs }) {
  async function handle(channel, event, runtime) {
    const bufferedIds = event.canceledBufferedMessageIds ?? [];
    if (!Array.isArray(bufferedIds) || bufferedIds.length > 1000 || new Set(bufferedIds).size !== bufferedIds.length
        || bufferedIds.some(value => typeof value !== "string" || !value || value.length > 256 || /[\x00-\x1f\x7f]/.test(value))) {
      throw Object.assign(Error("待取消消息标识无效"), { code: "invalid_message", status: 400 });
    }
    const buffered = bufferedIds.length;
    const state = getState();
    const fingerprint = digest([event.actorId, event.conversationId, event.text, event.sessionId ?? null]);
    const previous = state.receipts.find(item => item.channelId === channel.id && item.messageId === event.messageId);
    if (previous) {
      if (previous.actorId !== event.actorId || previous.digest !== fingerprint) throw Object.assign(Error("该消息 ID 已用于另一条消息"), { code: "message_conflict", status: 409 });
      return { ...readReceipt(channel.id, event.actorId, event.messageId), duplicate: true, controlCommand: "stop",
        canceledBufferedMessageIds: previous.canceledBufferedMessageIds ?? [] };
    }
    if (state.receipts.filter(item => item.channelId === channel.id && item.controlCommand && item.status === "running").length >= 10) throw Object.assign(Error("频道控制消息正在处理，请稍后重试"), { code: "queue_full", status: 429 });
    const own = item => item.channelId === channel.id && item.actorId === event.actorId && item.conversationId === event.conversationId && !item.controlCommand;
    // Capture the exact existing reply. Replayed command IDs never choose a
    // later reply, and another actor's desktop task cannot enter this lookup.
    const candidates = state.receipts.filter(item => own(item) && item.status === "running" && item.sessionId && item.turnId && jobs.has(item.id));
    const target = candidates.length === 1 ? candidates[0] : null;
    const queuedIds = new Set(state.receipts.filter(item => own(item) && item.status === "queued" && !item.creationAttempted && !item.turnId).map(item => item.id));
    const receipt = { id: crypto.randomUUID(), channelId: channel.id, actorId: event.actorId,
      conversationId: event.conversationId, messageId: event.messageId, digest: fingerprint,
      controlCommand: "stop", canceledBufferedMessageIds: [...bufferedIds], targetReceiptId: target?.id ?? null, sessionId: target?.sessionId,
      turnId: target?.turnId, status: "running", deliveryStatus: "pending", createdAt: Date.now(), updatedAt: Date.now() };
    state.receipts.push(receipt); persist();
    const run = Promise.resolve().then(async () => {
      let text, canceled = buffered;
      try {
        if (getRuntime(channel.id) !== runtime || runtime.abort.signal.aborted) throw Error("频道连接已变化，停止未提交");
        authorize(channel, event);
        for (const item of state.receipts) {
          if (!queuedIds.has(item.id) || !own(item) || item === receipt || item.status !== "queued" || item.creationAttempted || item.turnId) continue;
          item.status = "canceled"; item.deliveryStatus = "canceled"; item.updatedAt = Date.now(); canceled++;
        }
        receipt.canceledQueuedMessages = canceled; persist();
        if (target) {
          const result = await stopReceipt({ channelId: channel.id, actorId: event.actorId, receiptId: target.id });
          const current = readReceipt(channel.id, event.actorId, target.messageId);
          text = current.status === "stopped" ? "这条平台会话的回复已停止。"
            : result.status === "not-running" || terminal.has(current.status) ? "这条回复已经结束，无需停止。"
              : "已请求停止这条平台会话的回复，等待回合结束。";
        } else {
          const waiting = state.receipts.some(item => own(item) && !terminal.has(item.status));
          text = waiting ? "这条平台会话尚未取得可停止的回复回合，请在桌面检查。" : "这条平台会话没有正在执行的回复。";
        }
        if (canceled) text += ` 已取消 ${canceled} 条尚未开始的排队消息。`;
        receipt.status = "completed";
      } catch (error) {
        receipt.status = "failed";
        receipt.error = "停止结果尚未确认，请在对应桌面聊天检查；不会自动重复请求。";
        text = receipt.error + (canceled ? ` 已取消 ${canceled} 条尚未开始的排队消息。` : "");
      }
      try { storeReply(receipt, text); } catch { receipt.deliveryStatus = "failed"; receipt.deliveryError = "停止结果无法保存，请在桌面查看。"; }
      receipt.updatedAt = Date.now(); persist();
      if (!receipt.deliveryError) {
        try {
          if (getRuntime(channel.id) !== runtime || runtime.abort.signal.aborted) throw Error("频道已断开，停止结果未送达");
          await runtime.adapter.reply(event, text, receipt.id); receipt.deliveryStatus = "sent";
        } catch { receipt.deliveryStatus = "failed"; receipt.deliveryError = "停止结果未获平台送达确认，请在频道消息记录和桌面查看；不会自动重发。"; }
        receipt.updatedAt = Date.now(); persist();
      }
    }).finally(() => jobs.delete(receipt.id));
    jobs.set(receipt.id, run);
    return { receiptId: receipt.id, messageId: event.messageId, status: receipt.status, controlCommand: "stop", canceledBufferedMessageIds: receipt.canceledBufferedMessageIds };
  }
  return { handle };
}
module.exports = { isStopCommand, createChannelStopCommands };
