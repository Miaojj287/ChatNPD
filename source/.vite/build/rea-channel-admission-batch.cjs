"use strict";
const { isFinalAdmissionError } = require("./rea-channel-inbound-admission.cjs");
const { isStopCommand } = require("./rea-channel-stop-command.cjs");
const { isApprovalCommand } = require("./rea-channel-approvals.cjs");

function createAdmissionBatch(items, normalize) {
  const events = items.map(item => {
    try { return normalize(item); }
    catch (error) { if (isFinalAdmissionError(error)) return null; throw error; }
  });
  return { events, done: new Set() };
}

// Normal messages keep their order. Once admission is temporarily blocked,
// only explicit control messages may pass it; completed positions remain
// recorded in this one bounded, connection-owned platform batch.
async function admitBatch(batch, admit, isCurrent) {
  const check = () => { if (!isCurrent()) throw Object.assign(Error("消息频道连接已变化"), { code: "channel_changed", status: 409 }); };
  let deferred;
  for (let index = 0; index < batch.events.length; index++) {
    check();
    const event = batch.events[index];
    if (batch.done.has(index)) continue;
    if (!event) { batch.done.add(index); continue; }
    const stop = isStopCommand(event), command = stop || isApprovalCommand(event);
    if (deferred && !command) continue;
    const canceled = [];
    if (deferred && stop) {
      for (let prior = 0; prior < index; prior++) {
        const waiting = batch.events[prior];
        if (waiting && !batch.done.has(prior) && !isStopCommand(waiting) && !isApprovalCommand(waiting)
            && waiting.actorId === event.actorId && waiting.conversationId === event.conversationId) canceled.push(prior);
      }
    }
    try {
      const result = await admit(canceled.length ? { ...event, canceledBufferedMessageIds: canceled.map(prior => batch.events[prior].messageId) } : event);
      check(); batch.done.add(index);
      // Only the service's persisted command receipt confirms cancellation.
      // A denied or failed admission cannot cancel another pending message.
      if (result?.controlCommand === "stop") {
        const confirmed = new Set(result.canceledBufferedMessageIds ?? []);
        for (const prior of canceled) if (confirmed.has(batch.events[prior].messageId)) batch.done.add(prior);
      }
    } catch (error) {
      check();
      if (isFinalAdmissionError(error)) batch.done.add(index);
      else deferred ??= error;
    }
  }
  check();
  if (batch.done.size === batch.events.length) return;
  throw deferred ?? Error("本批消息尚未接纳，请稍后重试");
}
module.exports = { createAdmissionBatch, admitBatch };
