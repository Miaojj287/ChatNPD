"use strict";
const { randomUUID, createHash } = require("node:crypto");
const { parseChannelFormReply } = require("./rea-channel-chat-elicitation.cjs");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[a-f0-9]{64}$/;
const fail = message => Object.assign(Error(message), { code: "channel_form_unavailable", status: 409 });
const reference = receipt => ({ sessionId: receipt.sessionId, turnId: receipt.turnId, clientMessageId: "channel:" + receipt.id });
const fingerprint = event => createHash("sha256").update(JSON.stringify([event.actorId, event.conversationId, event.text, event.media ?? null, event.attachments ?? null])).digest("hex");

function checkedForm(value) {
  if (!value || value.kind !== "mcp-form" || value.mode !== "chat" || !UUID.test(value.formId ?? "")
      || !TOKEN.test(value.formToken ?? "") || !TOKEN.test(value.draftToken ?? "")
      || !Number.isSafeInteger(value.expiresAt) || !Array.isArray(value.fields) || value.fields.length < 1
      || value.fields.length > 16 || value.fieldCount !== value.fields.length || Buffer.byteLength(JSON.stringify(value)) > 65536)
    throw fail("插件表单尚未完整返回，请在桌面查看。");
  const fields = new Set();
  for (let index = 0; index < value.fields.length; index++) {
    const field = value.fields[index];
    if (!field || !UUID.test(field.fieldId ?? "") || fields.has(field.fieldId) || field.index !== index + 1
        || typeof field.title !== "string" || !field.title.trim() || field.title.length > 500
        || typeof field.description !== "string" || field.description.length > 4000
        || !["text", "boolean", "number", "integer", "single", "multi"].includes(field.type)
        || typeof field.required !== "boolean" || typeof field.saved !== "boolean")
      throw fail("插件字段格式无法完整显示，请在桌面处理。");
    fields.add(field.fieldId);
    if (["single", "multi"].includes(field.type)) {
      if (!Array.isArray(field.options) || !field.options.length || field.options.length > 32)
        throw fail("插件选项无法完整显示，请在桌面处理。");
      const options = new Set();
      field.options.forEach((option, optionIndex) => {
        if (!option || !UUID.test(option.optionId ?? "") || options.has(option.optionId) || option.index !== optionIndex + 1
            || typeof option.title !== "string" || option.title.length > 1000 || !option.title.trim())
          throw fail("插件选项格式无效，请在桌面处理。");
        options.add(option.optionId);
      });
    }
  }
  return structuredClone(value);
}

function formPrompt(form) {
  const lines = ["插件需要补充以下信息：", ""];
  for (const field of form.fields) {
    lines.push(`${field.index}. ${field.title}${field.required ? "（必填）" : "（选填）"}${field.saved ? " · 已保存" : ""}`);
    if (field.description) lines.push(field.description);
    if (field.options) lines.push(...field.options.map(option => `   ${option.index}) ${option.title}`));
    lines.push({ text: '格式：字段编号 = "文字"', boolean: "格式：字段编号 = true 或 false", number: "格式：字段编号 = 数字",
      integer: "格式：字段编号 = 整数", single: "格式：字段编号 = 选项编号", multi: "格式：字段编号 = [选项编号,选项编号]" }[field.type]);
    if (!field.required) lines.push("留空请明确回复：字段编号 = null");
    lines.push("");
  }
  lines.push("每次保存一个字段，保存不会自动提交。全部填写后回复 /提交；也可 /拒绝 或 /取消。",
    "回复 /表单 可重新读取当前表单。桌面改动后请重新读取，旧回答不会覆盖新草稿。",
    "也可以在桌面表单处理；完成后继续同一任务。");
  return lines.join("\n");
}

function createChannelMcpFormInput({ getState, getRuntime, authorize, forms, persist, storeInput, removeInput,
  storeReply, readReceipt, jobs }) {
  const pending = new Map();
  function owner(receipt, runtime, event) {
    const state = getState(), channel = state.channels.find(row => row.id === receipt.channelId);
    if (!channel || !state.receipts.includes(receipt) || receipt.controlCommand || receipt.status !== "running"
        || !receipt.sessionId?.startsWith("chat:") || !UUID.test(receipt.sessionId.slice(5)) || !UUID.test(receipt.turnId ?? "")
        || !jobs.has(receipt.id) || receipt.stopStatus || getRuntime(channel.id) !== runtime || runtime.abort.signal.aborted)
      throw fail("原插件任务或频道连接已经结束，请在桌面检查。");
    if (event && (event.actorId !== receipt.actorId || event.conversationId !== receipt.conversationId))
      throw fail("这份插件表单不属于当前用户与平台会话。");
    authorize(channel, { actorId: receipt.actorId }); return channel;
  }
  function active(entry) {
    try { owner(entry.receipt, entry.runtime); return entry.form.expiresAt > Date.now(); } catch { return false; }
  }
  function notificationOwner(receipt, runtime, event) {
    const state = getState(), channel = state.channels.find(row => row.id === receipt.channelId);
    if (!channel || !state.receipts.includes(receipt) || receipt.controlCommand !== "mcp-form"
        || receipt.actorId !== event.actorId || receipt.conversationId !== event.conversationId
        || getRuntime(channel.id) !== runtime || runtime.abort.signal.aborted)
      throw fail("频道连接或回答回执已变化，处理提示未发送。");
    authorize(channel, { actorId: receipt.actorId }); return channel;
  }
  async function notify(entry) {
    if (!active(entry) || entry.notified || entry.deciding || entry.unconfirmed) return;
    entry.notified = true; entry.notificationStatus = "available";
    const channel = owner(entry.receipt, entry.runtime);
    if (channel.kind === "api") return;
    try {
      const send = entry.runtime.adapter.notify ?? entry.runtime.adapter.reply;
      await send.call(entry.runtime.adapter, entry.event, formPrompt(entry.form), `${entry.receipt.id}:form:${entry.form.formId}:${entry.noticeVersion}`);
      entry.notificationStatus = "sent";
    } catch { entry.notificationStatus = "failed"; }
  }
  async function sync(receipt, event, runtime, incoming, settledFormIds = []) {
    if (!receipt.sessionId?.startsWith("chat:")) return;
    owner(receipt, runtime);
    if (!Array.isArray(incoming) || incoming.length > 1 || !Array.isArray(settledFormIds)
        || settledFormIds.length > 512 || settledFormIds.some(id => !UUID.test(id ?? "")))
      throw fail("当前插件请求无法在频道完整显示，请在桌面处理。");
    if (!incoming.length) { const old = pending.get(receipt.id); if (!old?.deciding) pending.delete(receipt.id); return; }
    const form = checkedForm(incoming[0]);
    if (form.expiresAt <= Date.now()) { pending.delete(receipt.id); return; }
    let old = pending.get(receipt.id);
    if (old && (old.form.formId !== form.formId || old.form.formToken !== form.formToken)) {
      if (old.deciding) return;
      if (!settledFormIds.includes(old.form.formId)) {
        old.unconfirmed = true; return;
      }
      pending.delete(receipt.id); old = null;
    }
    if (old) {
      old.latest = form;
      if (!old.deciding && old.form.draftToken !== form.draftToken) old.stale = true;
    } else pending.set(receipt.id, { receipt, event, runtime, form, latest: form, stale: false,
      deciding: false, unconfirmed: false, notified: false, noticeVersion: 0 });
    await notify(pending.get(receipt.id));
  }
  function publicForms(receiptId) {
    const entry = pending.get(receiptId);
    return entry && active(entry) ? [{ ...entry.form, stale: entry.stale, status: entry.unconfirmed ? "unconfirmed" : "pending",
      notificationStatus: entry.notificationStatus ?? "pending" }] : [];
  }
  function clear(receipt) { pending.delete(receipt.id); }
  async function handleMessage(channel, event, runtime) {
    const state = getState(), digest = fingerprint(event);
    const old = state.receipts.find(row => row.channelId === channel.id && row.messageId === event.messageId);
    if (old) {
      if (old.controlCommand !== "mcp-form") return null;
      if (old.actorId !== event.actorId || old.conversationId !== event.conversationId || old.digest !== digest)
        throw fail("消息编号已用于另一份插件回答，原表单保持。");
      return { ...readReceipt(channel.id, event.actorId, event.messageId), duplicate: true, controlCommand: "mcp-form" };
    }
    const owners = state.receipts.filter(receipt => receipt.channelId === channel.id && receipt.actorId === event.actorId
      && receipt.conversationId === event.conversationId && !receipt.controlCommand && receipt.status === "running"
      && receipt.sessionId?.startsWith("chat:") && jobs.has(receipt.id));
    if (owners.length !== 1) return null;
    const receipt = owners[0]; owner(receipt, runtime, event);
    const latest = await forms.read(reference(receipt));
    await sync(receipt, event, runtime, latest?.forms ?? [], latest?.settledFormIds ?? []);
    const entry = pending.get(receipt.id);
    if (!entry || !active(entry)) return null;
    if (entry.deciding || entry.unconfirmed) throw fail("插件回答正在处理或结果待确认，请在桌面查看；不会重复提交。");
    if (event.media?.length || event.attachments?.length) throw fail("请用字段编号和文字回答插件表单；附件没有保存或提交。");
    if (event.text?.trim() === "/表单") {
      entry.form = entry.latest; entry.stale = false; entry.notified = false; entry.noticeVersion++;
      await notify(entry);
      return { receiptId: receipt.id, messageId: event.messageId, status: "waiting-for-input", controlCommand: "mcp-form", forms: publicForms(receipt.id) };
    }
    if (entry.stale) throw fail("桌面表单草稿已经变化。本次文字没有保存，请回复 /表单 重新读取后填写。");
    const parsed = parseChannelFormReply(entry.form, event.text);
    // The parser and schema privacy checks run before any input record is
    // created. Raw values live only in this bounded operation until validated.
    if (!["field", "action"].includes(parsed?.kind)) throw fail("插件表单回答格式无效。");
    const resultReceipt = { id: randomUUID(), channelId: channel.id, actorId: event.actorId, conversationId: event.conversationId,
      messageId: event.messageId, digest, controlCommand: "mcp-form", status: "running", deliveryStatus: "pending",
      sessionId: receipt.sessionId, turnId: receipt.turnId, createdAt: Date.now(), updatedAt: Date.now() };
    entry.deciding = true; state.receipts.push(resultReceipt);
    try { persist(); } catch (error) { state.receipts = state.receipts.filter(row => row !== resultReceipt); entry.deciding = false; throw error; }
    const task = Promise.resolve().then(async () => {
      let text;
      try {
        owner(receipt, runtime, event);
        const expected = { formId: entry.form.formId, expectedFormToken: entry.form.formToken, expectedDraftToken: entry.form.draftToken };
        if (parsed.kind === "field") {
          const result = await forms.save(reference(receipt), { ...expected, fieldId: parsed.fieldId, value: parsed.value });
          owner(receipt, runtime, event);
          if (result?.handled !== true || result.formId !== entry.form.formId || result.turnId !== receipt.turnId)
            throw fail("插件字段保存结果未确认，请重新读取表单；不会自动重试。");
          const form = checkedForm(result.form);
          if (form.formId !== entry.form.formId || form.formToken !== entry.form.formToken)
            throw fail("插件字段保存后表单来源已变化，请在桌面检查。");
          entry.form = form; entry.latest = form; entry.stale = false;
          text = "字段已保存。填写其它字段后请明确回复 /提交；也可以继续编辑字段。";
        } else {
          entry.unconfirmed = true;
          const result = await forms.answer(reference(receipt), { ...expected, action: parsed.action });
          if (result?.handled !== true || result.formId !== entry.form.formId || result.turnId !== receipt.turnId || result.action !== parsed.action)
            throw fail("插件回答结果未确认，请在桌面检查；不会自动重发。");
          pending.delete(receipt.id);
          text = { accept: "插件表单已提交，原任务继续。", decline: "插件信息请求已拒绝，原任务继续。", cancel: "插件信息请求已取消，原任务继续。" }[parsed.action];
        }
        // Only successfully validated ordinary field/action text is retained.
        if (typeof storeInput !== "function") throw fail("回答已处理，但原文保存服务不可用，请在桌面查看。");
        storeInput(resultReceipt, event.text); resultReceipt.status = "completed";
      } catch (error) {
        if (error?.definitelyNotSubmitted === true || error?.operationRejected === true || error?.submitted === false)
          entry.unconfirmed = false;
        resultReceipt.status = "failed"; resultReceipt.error = error.message; text = error.message;
      }
      finally { entry.deciding = false; }
      try { storeReply(resultReceipt, text); } catch { resultReceipt.deliveryError = "处理提示无法保存，请在桌面检查。"; }
      if (!resultReceipt.deliveryError && channel.kind === "api") resultReceipt.deliveryStatus = "available";
      if (!resultReceipt.deliveryError && channel.kind !== "api") {
        try { notificationOwner(resultReceipt, runtime, event); await runtime.adapter.reply(event, text, resultReceipt.id); resultReceipt.deliveryStatus = "sent"; }
        catch { resultReceipt.deliveryStatus = "failed"; resultReceipt.deliveryError = "处理提示送达未确认，请检查原平台；不会自动重发。"; }
      }
      resultReceipt.updatedAt = Date.now(); persist();
    }).finally(() => jobs.delete(resultReceipt.id));
    jobs.set(resultReceipt.id, task);
    return { receiptId: resultReceipt.id, messageId: event.messageId, status: resultReceipt.status, controlCommand: "mcp-form" };
  }
  return { sync, publicForms, clear, handleMessage };
}

module.exports = { createChannelMcpFormInput, formPrompt };
