"use strict";
const crypto = require("node:crypto");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const identifier = value => typeof value === "string" && !!value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
function validReference(receipt) {
  if (!identifier(receipt.sessionId) || !identifier(receipt.turnId)) return false;
  return !receipt.sessionId.startsWith("chat:") || UUID.test(receipt.sessionId.slice(5)) && UUID.test(receipt.turnId);
}
const fail = message => Object.assign(Error(message), { code: "channel_user_input_unavailable", status: 409 });
const DESKTOP_ONLY_NOTICE = "这份提问请在桌面回答。频道会继续等待同一任务的最终结果。";
const reference = receipt => ({ sessionId: receipt.sessionId, turnId: receipt.turnId, clientMessageId: "channel:" + receipt.id });
const fingerprint = event => crypto.createHash("sha256").update(JSON.stringify([event.actorId, event.conversationId, event.text, event.media ?? null, event.attachments ?? null])).digest("hex");

function checkedRequest(value, receipt) {
  if (!object(value) || !UUID.test(value.inputId ?? "") || value.turnId !== receipt.turnId
      || !Number.isSafeInteger(value.expiresAt) || !/^[a-f0-9]{64}$/.test(value.draftToken ?? "")
      || !Array.isArray(value.questions) || value.questions.length < 1
      || value.questions.length > (receipt.sessionId.startsWith("chat:") ? 3 : 16)
      || !object(value.draft) || !Number.isInteger(value.draft.questionIndex)
      || value.draft.questionIndex < 0 || value.draft.questionIndex >= value.questions.length
      || !Array.isArray(value.draft.answers) || value.draft.answers.length !== value.questions.length)
    throw fail("当前提问尚未完整返回，请在桌面查看。");
  if (!receipt.sessionId.startsWith("chat:") && (value.answerMode !== "single-or-other"
      || !["request-deadline", "channel-lease"].includes(value.expirySource)))
    throw fail("工作会话问题的回答方式或频道期限尚未确认，请在桌面查看。");
  const ids = new Set();
  for (const question of value.questions) {
    if (!object(question) || typeof question.id !== "string" || !question.id || ids.has(question.id)
        || typeof question.question !== "string" || !question.question.trim() || question.question.length > 2000
        || !Array.isArray(question.options) || question.options.length > 8
        || typeof question.isOther !== "boolean" || typeof question.isMultiSelect !== "boolean"
        || value.answerMode === "single-or-other" && question.isMultiSelect)
      throw fail("当前问题格式无法在频道显示，请在桌面查看。");
    ids.add(question.id);
    const labels = new Set();
    for (const option of question.options) {
      if (!object(option) || typeof option.label !== "string" || !option.label || option.label.length > 500
          || labels.has(option.label) || typeof option.description !== "string" || option.description.length > 2000)
        throw fail("当前问题选项不完整，请在桌面查看。");
      labels.add(option.label);
    }
  }
  return structuredClone(value);
}

function parseAnswer(question, raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0") || raw.length > 4000)
    throw fail("请用不超过4000字的文字回答当前问题；附件不能代替选项或文字回答。");
  let text = raw.trim(), extra = null;
  if (!question.options.length) {
    if (!question.isOther) throw fail("请用文字回答当前问题。");
    return { selectedOptionId: null, freeformText: text, ...(question.isMultiSelect ? { selectedOptionIds: [] } : {}) };
  }
  const rawOption = question.options.find(option => option.label === text);
  if (rawOption) return { selectedOptionId: rawOption.label, freeformText: null,
    ...(question.isMultiSelect ? { selectedOptionIds: [rawOption.label] } : {}) };
  if (text.startsWith("/")) throw fail("这不是当前问题的回答。请回复选项编号、完整标签或允许的补充文字。");
  const supplemental = text.match(/(?:^|[\n;；])(?:补充|其他|其它)\s*[:：]\s*([\s\S]*)$/);
  if (supplemental) {
    if (!question.isOther || !supplemental[1].trim()) throw fail("此问题未允许该补充文字，或补充内容为空。请重新回答。");
    extra = supplemental[1].trim(); text = text.slice(0, supplemental.index).trim();
  }
  const options = question.options;
  const optionFor = token => {
    const exact = options.find(option => option.label === token);
    if (exact) return exact.label;
    if (/^[1-8]$/.test(token) && Number(token) <= options.length) return options[Number(token) - 1].label;
    return null;
  };
  const exact = optionFor(text), tokens = exact ? [text] : text ? text.split(/[,，、;；\n]/).map(value => value.trim()) : [];
  const selected = tokens.map(optionFor);
  if (tokens.length && selected.every(value => value != null)) {
    if (!question.isMultiSelect && selected.length !== 1) throw fail("当前问题只能选择一个选项，请回复一个编号或完整标签。");
    if (new Set(selected).size !== selected.length) throw fail("同一个选项不能重复选择，请重新回答。");
    return { selectedOptionId: selected[0] ?? null, freeformText: extra,
      ...(question.isMultiSelect ? { selectedOptionIds: selected } : {}) };
  }
  if (!text && extra) return { selectedOptionId: null, freeformText: extra, ...(question.isMultiSelect ? { selectedOptionIds: [] } : {}) };
  if (selected.some(value => value != null) || /^[\d\s,，、;；]+$/.test(text) || extra || !question.isOther)
    throw fail("未能对应到当前问题的选项。请回复所列编号或完整标签；补充文字请单独写“补充：内容”。");
  return { selectedOptionId: null, freeformText: text, ...(question.isMultiSelect ? { selectedOptionIds: [] } : {}) };
}

function createChannelUserInput({ getState, getRuntime, authorize, desktop, persist, storeReply, storeInput, removeInput, readReceipt, jobs }) {
  const pending = new Map(), finished = new Set(), desktopOnly = new Map(), desktopNotified = new Set();
  function assertOwner(receipt, runtime, event) {
    const state = getState(), channel = state.channels.find(item => item.id === receipt.channelId);
    if (!channel || !state.receipts.includes(receipt) || receipt.controlCommand || receipt.status !== "running"
        || !validReference(receipt)
        || !jobs.has(receipt.id) || receipt.stopStatus || getRuntime(channel.id) !== runtime || runtime.abort.signal.aborted)
      throw fail("原频道提问或连接已结束，请在桌面检查当前任务。");
    if (event && (event.actorId !== receipt.actorId || event.conversationId !== receipt.conversationId))
      throw fail("这份问题不属于你在当前平台会话的任务。");
    authorize(channel, { actorId: receipt.actorId }); return channel;
  }
  function active(entry) {
    try { assertOwner(entry.receipt, entry.runtime); return entry.request.expiresAt > Date.now(); } catch { return false; }
  }
  function publicRequests(receiptId) {
    return [...pending.values()].filter(entry => entry.receipt.id === receiptId && active(entry)).map(entry => ({
      inputId: entry.request.inputId, turnId: entry.receipt.turnId, questionIndex: entry.request.draft.questionIndex,
      questionCount: entry.request.questions.length, question: entry.request.questions[entry.request.draft.questionIndex],
      mode: entry.receipt.sessionId.startsWith("chat:") ? "chat" : "work", answerMode: entry.request.answerMode ?? null,
      expirySource: entry.request.expirySource ?? "request-deadline",
      expiresAt: entry.request.expiresAt, status: entry.outcomeUnknown ? "unconfirmed" : "pending", notificationStatus: entry.noticeStatus,
    }));
  }
  function publicDesktopNotice(receiptId) {
    const entry = desktopOnly.get(receiptId);
    if (!entry) return "";
    try { assertOwner(entry.receipt, entry.runtime); return DESKTOP_ONLY_NOTICE; } catch { return ""; }
  }
  function updateWaiting(receipt) {
    const waiting = publicRequests(receipt.id).length > 0 || !!publicDesktopNotice(receipt.id);
    if (receipt.waitingForInput !== waiting) { receipt.waitingForInput = waiting; receipt.updatedAt = Date.now(); persist(); }
  }
  function clear(receipt) {
    desktopOnly.delete(receipt.id); desktopNotified.delete(receipt.id);
    for (const [key, entry] of pending) if (entry.receipt === receipt) pending.delete(key);
    for (const key of finished) if (key.startsWith(receipt.id + ":")) finished.delete(key);
    if (receipt.waitingForInput) { receipt.waitingForInput = false; receipt.updatedAt = Date.now(); }
  }
  function prompt(entry) {
    const index = entry.request.draft.questionIndex, question = entry.request.questions[index];
    return `此任务正在等待你的回答（第${index + 1}/${entry.request.questions.length}题）：\n\n`
      + (question.header ? question.header + "\n" : "") + question.question
      + (question.options.length ? "\n\n" + question.options.map((option, i) => `${i + 1}. ${option.label}${option.description ? " — " + option.description : ""}`).join("\n")
        + (question.isMultiSelect ? "\n\n回复编号或完整标签；多选用逗号分隔。" : "\n\n回复一个编号或完整标签。") : "\n\n请直接回复文字。")
      + (question.isOther && question.options.length ? entry.request.answerMode === "single-or-other"
        ? "也可回复其他文字来替代选项；请只选一个选项或填写其他文字，不要同时提交。"
        : "也可回复补充文字；同时选项和补充时，另起一行写“补充：内容”。" : "")
      + (entry.request.expirySource === "channel-lease" ? "\n此期限只限制频道回答入口，过期后请在桌面处理；不会自动取消或回答原问题。" : "")
      + "\n这会回答当前问题并继续同一任务；也可以在桌面表单回答。";
  }
  async function notify(entry) {
    const index = entry.request.draft.questionIndex;
    if (entry.notified.has(index) || entry.outcomeUnknown || entry.deciding || !active(entry)) return;
    entry.notified.add(index); entry.noticeStatus = "available";
    const channel = assertOwner(entry.receipt, entry.runtime);
    if (channel.kind !== "api") {
      try {
        const send = entry.runtime.adapter.notify ?? entry.runtime.adapter.reply;
        await send.call(entry.runtime.adapter, entry.event, prompt(entry), `${entry.receipt.id}:input:${entry.request.inputId}:${index}`);
        entry.noticeStatus = "sent";
      } catch { entry.noticeStatus = "failed"; }
    }
  }
  async function sync(receipt, event, runtime, rows, desktopOnlyNotice = null) {
    if (!validReference(receipt)) return;
    assertOwner(receipt, runtime);
    if (!Array.isArray(rows) || rows.length > 16) throw fail("当前待答问题列表无效，请在桌面查看。");
    if (typeof desktopOnlyNotice === "string" && desktopOnlyNotice.trim() && desktopOnlyNotice.length <= 200 && rows.length === 0) {
      for (const [key, entry] of pending) if (entry.receipt === receipt) pending.delete(key);
      // Only the fixed generic notice is retained; never retain or forward the
      // original protected request, its questions, raw id or answer content.
      desktopOnly.set(receipt.id, { receipt, runtime }); updateWaiting(receipt);
      if (!desktopNotified.has(receipt.id)) {
        desktopNotified.add(receipt.id);
        const channel = assertOwner(receipt, runtime);
        if (channel.kind !== "api") {
          try {
            const send = runtime.adapter.notify ?? runtime.adapter.reply;
            await send.call(runtime.adapter, event, DESKTOP_ONLY_NOTICE, receipt.id + ":desktop-input");
          } catch { /* A generic notice with uncertain delivery is not replayed. */ }
        }
      }
      return;
    }
    desktopOnly.delete(receipt.id);
    const present = new Set();
    for (const row of rows) {
      const request = checkedRequest(row, receipt), key = receipt.id + ":" + request.inputId;
      if (request.expiresAt <= Date.now() || finished.has(key)) continue;
      present.add(key); const old = pending.get(key);
      if (old) {
        if (JSON.stringify(old.request.questions) !== JSON.stringify(request.questions)) throw fail("原问题已变化，请在桌面查看。");
        if (!old.deciding) old.request = request;
      } else pending.set(key, { request, receipt, event, runtime, notified: new Set(), deciding: false, outcomeUnknown: false });
    }
    for (const [key, entry] of pending) if (entry.receipt === receipt && !entry.deciding && (!present.has(key) || !active(entry))) pending.delete(key);
    updateWaiting(receipt);
    for (const entry of pending.values()) if (entry.receipt === receipt) await notify(entry);
  }
  async function handleMessage(channel, event, runtime) {
    const state = getState(), digest = fingerprint(event), old = state.receipts.find(row => row.channelId === channel.id && row.messageId === event.messageId);
    if (old) {
      if (old.controlCommand !== "user-input") return null;
      if (old.actorId !== event.actorId || old.conversationId !== event.conversationId || old.digest !== digest) throw fail("消息ID已用于另一份回答，未修改原问题。");
      return { ...readReceipt(channel.id, event.actorId, event.messageId), duplicate: true, controlCommand: "user-input" };
    }
    const owners = state.receipts.filter(receipt => receipt.channelId === channel.id && receipt.actorId === event.actorId
      && receipt.conversationId === event.conversationId && !receipt.controlCommand && receipt.status === "running"
      && validReference(receipt) && jobs.has(receipt.id));
    if (owners.length !== 1) return null;
    const receipt = owners[0]; assertOwner(receipt, runtime, event);
    const inputStatus = typeof desktop.inputStatus === "function" ? await desktop.inputStatus(reference(receipt))
      : { inputs: await desktop.inputs(reference(receipt)) };
    await sync(receipt, event, runtime, inputStatus?.inputs, inputStatus?.desktopOnlyNotice ?? null);
    if (publicDesktopNotice(receipt.id)) throw fail("请在桌面回答这份问题。此频道文字没有保存或提交，频道仍会等待原任务。");
    const entries = [...pending.values()].filter(entry => entry.receipt === receipt && active(entry));
    if (!entries.length) return null;
    if (entries.length !== 1) throw fail("当前任务有多份待答问题，请在桌面选择准确表单。");
    if (typeof storeInput !== "function" || typeof removeInput !== "function")
      throw fail("频道回答原文保存服务尚未就绪，原问题没有改变。");
    const entry = entries[0], resultReceipt = { id: crypto.randomUUID(), channelId: channel.id, actorId: event.actorId,
      conversationId: event.conversationId, messageId: event.messageId, digest, controlCommand: "user-input", status: "running",
      deliveryStatus: "pending", sessionId: receipt.sessionId, turnId: receipt.turnId, createdAt: Date.now(), updatedAt: Date.now() };
    try {
      storeInput(resultReceipt, event.text);
      state.receipts = [...state.receipts, resultReceipt];
      persist();
    } catch (error) {
      state.receipts = state.receipts.filter(row => row !== resultReceipt);
      try { removeInput(resultReceipt); }
      catch { throw fail("本次回答未提交，回答原文记录清理未确认，请在桌面检查。"); }
      throw error;
    }
    const task = Promise.resolve().then(async () => {
      let text;
      try {
        assertOwner(receipt, runtime, event);
        if (entry.deciding || entry.outcomeUnknown) throw fail("这份回答正在提交或结果待确认，请在桌面检查；不会重复提交。");
        if (event.media?.length || event.attachments?.length) throw fail("当前问题需要编号、选项标签或文字；附件没有作为回答提交，请继续回答当前题。");
        const answer = parseAnswer(entry.request.questions[entry.request.draft.questionIndex], event.text);
        if (entry.request.answerMode === "single-or-other" && answer.selectedOptionId != null && answer.freeformText?.trim())
          throw fail("当前工作会话问题只能选一个选项或填写其他文字；不能同时提交。请重新回答当前题。");
        entry.deciding = true;
        const index = entry.request.draft.questionIndex, last = index === entry.request.questions.length - 1;
        const draft = structuredClone(entry.request.draft); draft.answers[index] = answer; draft.questionIndex = last ? index : index + 1;
        if (entry.request.answerMode === "single-or-other") for (const value of draft.answers) delete value.selectedOptionIds;
        const saved = await desktop.draftInput({ ...reference(receipt), inputId: entry.request.inputId, draft, expectedDraftToken: entry.request.draftToken });
        assertOwner(receipt, runtime, event);
        if (saved?.handled !== true || saved.inputId !== entry.request.inputId || saved.turnId !== receipt.turnId || !/^[a-f0-9]{64}$/.test(saved.draftToken ?? ""))
          throw fail("回答草稿保存结果未确认，请等待当前题更新或在桌面检查。");
        entry.request = { ...entry.request, draft: saved.draft ?? draft, draftToken: saved.draftToken };
        if (last) {
          entry.outcomeUnknown = true;
          const result = await desktop.answerInput({ ...reference(receipt), inputId: entry.request.inputId, draft: entry.request.draft, expectedDraftToken: saved.draftToken });
          if (result?.handled !== true || result.inputId !== entry.request.inputId || result.turnId !== receipt.turnId) throw fail("最终回答结果未确认，请在桌面检查；不会重复提交。");
          finished.add(receipt.id + ":" + entry.request.inputId); pending.delete(receipt.id + ":" + entry.request.inputId);
          text = "全部问题已回答，原任务继续。";
        } else text = `第${index + 1}题的回答已保存。请继续回答下一题。`;
        resultReceipt.status = "completed";
      } catch (error) { resultReceipt.status = "failed"; resultReceipt.error = error.message; text = error.message; }
      finally { entry.deciding = false; updateWaiting(receipt); }
      try { storeReply(resultReceipt, text); } catch { resultReceipt.deliveryError = "回答处理结果无法保存，请在桌面检查。"; }
      if (!resultReceipt.deliveryError && channel.kind === "api") resultReceipt.deliveryStatus = "available";
      if (!resultReceipt.deliveryError && channel.kind !== "api") {
        try {
          if (getRuntime(channel.id) !== runtime || runtime.abort.signal.aborted) throw fail("频道已断开");
          await runtime.adapter.reply(event, text, resultReceipt.id); resultReceipt.deliveryStatus = "sent";
        } catch { resultReceipt.deliveryStatus = "failed"; resultReceipt.deliveryError = "回答处理提示送达未确认，请查看桌面表单；不会自动重发。"; }
      }
      resultReceipt.updatedAt = Date.now(); persist();
      if (pending.has(receipt.id + ":" + entry.request.inputId)) await notify(entry);
    }).finally(() => jobs.delete(resultReceipt.id));
    jobs.set(resultReceipt.id, task);
    return { receiptId: resultReceipt.id, messageId: event.messageId, status: resultReceipt.status, controlCommand: "user-input" };
  }
  return { sync, clear, publicRequests, publicDesktopNotice, handleMessage };
}
module.exports = { createChannelUserInput };
