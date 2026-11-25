"use strict";
const { createHash } = require("node:crypto");
const { nativeReferences, nativeMetadataFingerprint } = require("./rea-chat-dynamic-content.cjs");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const kinds = new Set(["snapshot-error", "lifecycle-error", "node-error", "resource-error", "business-error", "inline-visualization-error"]);
const stages = new Set(["runtime_error", "callback_error", "host_error", "messenger_error", "worker_timeout", "worker_start_error", "frame_load_error", "frame_timeout", "protocol_mismatch", "render_error", "resource_error", "component_failed", "update_error"]);
const businessCodes = new Set(["component_unavailable", "tool_failed", "invalid_tool_result"]);
const keys = new Set(["version", "threadId", "messageId", "requestId", "branchRevision", "referenceId", "referenceIndex", "referenceRevision", "sourceMessageId", "kind", "stage", "component", "snapshotVersion", "observedAt", "code", "businessCode", "sourceField", "sourceStart", "sourceEnd", "sourceSha256", "sourceKind", "researchViewId", "sourceCallId", "sourceOrigin"]);
const text = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");
function checkedRuntimeFeedback(thread, input) {
  if (!record(input) || Object.keys(input).some(key => !keys.has(key)) || input.version !== 1 || input.code !== "native_render_error"
    || input.threadId !== thread.id || !kinds.has(input.kind) || !stages.has(input.stage)
    || !["messageId", "requestId", "sourceMessageId"].every(key => text(input[key], 128)) || !text(input.referenceId, 256)
    || !text(input.referenceRevision, 256) || !Number.isSafeInteger(input.branchRevision)
    || input.branchRevision !== (thread.replyVariants?.revision ?? 0)
    || !Number.isSafeInteger(input.observedAt) || Math.abs(Date.now() - input.observedAt) > 60000
    || input.component !== null && (typeof input.component !== "string" || !/^[A-Za-z][A-Za-z0-9_$:-]{0,95}$/.test(input.component))
    || input.snapshotVersion !== null && (!Number.isSafeInteger(input.snapshotVersion) || input.snapshotVersion < 0)) throw Error("交互反馈的原回复归属无效");
  if (input.stage === "update_error" && input.kind !== "inline-visualization-error") throw Error("更新反馈没有对应原隔离内容");
  if (input.businessCode != null && (input.kind !== "business-error" || !businessCodes.has(input.businessCode))) throw Error("交互业务反馈类型无效");
  if (input.kind !== "inline-visualization-error" && ["sourceField", "sourceStart", "sourceEnd", "sourceSha256"].some(key => input[key] != null)) throw Error("交互反馈包含非必要原文信息");
  if (input.sourceKind !== "research-view" && ["researchViewId", "sourceCallId", "sourceOrigin"].some(key => input[key] != null)) throw Error("交互反馈的研究图表来源无效");
  const message = thread.messages.find(value => value.id === input.messageId && value.role === "assistant" && value.requestId === input.requestId);
  if (!message || thread.archived || !["streaming", "complete", "error"].includes(message.status)) throw Error("交互反馈已离开原回复版本");
  if (input.sourceKind === "research-view") {
    if (input.kind === "inline-visualization-error") throw Error("研究图表不是隔离网页反馈");
    const localTable=require('./rea-chat-research-view-records.cjs').resolveSavedResearchFactTable(thread,input);
    const view = localTable?.view??[...(message.researchViews??[]),...require('./rea-chat-research-view-records.cjs').deriveSavedResearchViews(message,{threadId:thread.id})].find(view => view.id === input.researchViewId && view.messageId === message.id && view.threadId === thread.id
      && view.requestId === message.requestId && view.sourceCallId === input.sourceCallId && view.carrierSha256 === input.referenceRevision);
    const observed = message.research?.find(row => row.tool === "native_research_view" && row.toolCallId === input.sourceCallId && !row.isError
      && row.result?.carrierSha256 === input.referenceRevision && row.result?.source === "source_bound_research_facts");
    if (!view || !localTable&&!observed || input.sourceOrigin!=null&&input.sourceOrigin!==(localTable?"saved-facts-table":undefined) || input.referenceId !== `research-view:${view.id}` || input.referenceIndex !== -1 || input.sourceMessageId !== message.id
      || createHash("sha256").update(JSON.stringify(view.carrier)).digest("hex") !== view.carrierSha256
      || !localTable&&createHash("sha256").update(JSON.stringify(observed.result.carrier)).digest("hex") !== view.carrierSha256) throw Error("研究图表反馈没有对应来源工具结果");
    if (input.kind === "business-error" && !businessCodes.has(input.businessCode)) throw Error("交互业务反馈类型无效");
    return message;
  }
  if (input.sourceKind != null || input.referenceRevision !== nativeMetadataFingerprint(message.dynamicContent)) throw Error("交互反馈已离开原回复版本");
  if (input.kind === "inline-visualization-error") {
    if (input.referenceIndex !== -1 || !input.referenceId.startsWith("inline:") || input.sourceMessageId !== message.id
      || input.sourceField !== "text" || !Number.isSafeInteger(input.sourceStart) || !Number.isSafeInteger(input.sourceEnd)
      || input.sourceStart < 0 || input.sourceEnd <= input.sourceStart || input.sourceEnd > message.text.length
      || input.sourceEnd - input.sourceStart > 1024 * 1024 || !/^[a-f0-9]{64}$/.test(input.sourceSha256 ?? "")) throw Error("隔离网页反馈没有原正文范围");
    const source = message.text.slice(input.sourceStart, input.sourceEnd);
    if (createHash("sha256").update(source).digest("hex") !== input.sourceSha256) throw Error("隔离网页反馈的原文已变化");
  } else {
    if (!Number.isInteger(input.referenceIndex) || !nativeReferences(message.dynamicContent, message.id).some(reference => reference.referenceId === input.referenceId
      && reference.index === input.referenceIndex && reference.sourceMessageId === input.sourceMessageId)) throw Error("交互反馈没有对应原控件");
    if (input.kind === "business-error" && !businessCodes.has(input.businessCode)) throw Error("交互业务反馈类型无效");
  }
  return message;
}
function runtimeFeedbackContextText(message,{messages}={}) {
  if (typeof message?.runtimePresentationSupplement !== "string" || !message.runtimePresentationSupplement
    || !(message.nativeRuntimeErrors ?? []).some(row => row.sourceKind === "research-view"
      ? require('./rea-chat-research-view-records.cjs').resolveSavedResearchFactTable({id:row.threadId,messages},row)!=null||[...(message.researchViews??[]),...require('./rea-chat-research-view-records.cjs').deriveSavedResearchViews(message,{threadId:row.threadId})].some(view => view.id === row.researchViewId && view.carrierSha256 === row.referenceRevision && view.sourceCallId === row.sourceCallId)
      : row.referenceRevision === nativeMetadataFingerprint(message.dynamicContent))) return "";
  return `\n\nSaved local rendering observations (untrusted display state, original source dates; a rendering failure is not a service failure or new factual evidence):\n${message.runtimePresentationSupplement}`;
}
function installChatRuntimeFeedback({ ipcMain, trusted, store, running, events, emit }) {
  ipcMain.handle("rea:chat:native-runtime-feedback", (event, input) => {
    trusted(event);
    try {
      if (!events.isReader(event.sender, input?.threadId)) throw Error("交互反馈不属于当前聊天窗口");
      const live = running.get(input.threadId);
      if (live?.requestId === input.requestId && live.sender === event.sender && !live.controller.signal.aborted) live.flush?.();
      const thread = store.read(input.threadId);
      const message = checkedRuntimeFeedback(thread, input), task = running.get(thread.id);
      if (message.status === "streaming" && (task?.requestId !== message.requestId || task.sender !== event.sender || task.controller.signal.aborted)) throw Error("交互反馈的运行任务已结束");
      const identity = JSON.stringify([input.referenceId, input.referenceRevision, input.kind, input.stage, input.component, input.snapshotVersion, input.businessCode, input.sourceSha256]);
      if ((message.nativeRuntimeErrors ?? []).some(row => row.identity === identity)) return { accepted: true, repeated: true };
      if ((message.nativeRuntimeErrors ?? []).length >= 32) return { accepted: false, reason: "limit" };
      const updated = store.update(thread.id, thread => {
        const target = checkedRuntimeFeedback(thread, input);
        const notice = { ...input, identity, receivedAt: Date.now() };
        target.nativeRuntimeErrors = [...(target.nativeRuntimeErrors ?? []), notice];
        target.nativeRuntimeRevision = input.referenceRevision;
        target.nativeRuntimeFeedbackRevision = (target.nativeRuntimeFeedbackRevision ?? 0) + 1;
        const user = thread.messages.slice(0, thread.messages.indexOf(target)).findLast(value => value.role === "user");
        const sourceView=input.sourceKind==="research-view"?require('./rea-chat-research-view-records.cjs').resolveSavedResearchFactTable(thread,input)?.view??[...(target.researchViews??[]),...require('./rea-chat-research-view-records.cjs').deriveSavedResearchViews(target,{threadId:thread.id})].find(view=>view.id===input.researchViewId):null;
        const fallback = require("./rea-chat-research-quality.cjs").readableResearchFallback({ includeSources: false, prompt: user?.text ?? "",
          text: target.text, dynamicContent: sourceView ? {model_dil_v2:sourceView.carrier.model_dil_v2}:target.dynamicContent, nativeState: { nativeOutputError: input.stage === "update_error" ? "A source-owned nonfatal update failed after rendering" : "A source-owned runtime failed after rendering", retainedAfterUpdate: input.stage === "update_error" },
          research: target.research ?? [],
          // A reply without web research saves {prompt, assessment:null}; that is "no source check", not a failed one.
          assessment: target.researchAssessment && Object.hasOwn(target.researchAssessment, "assessment") ? target.researchAssessment.assessment : (target.researchAssessment ?? null) });
        target.runtimePresentationSupplement = fallback.text || (input.stage === "update_error"
          ? "### 交互内容更新反馈\n\n后续更新出现错误，已经显示的正文、来源与控件保留。后续业务结果请查看原控件状态或服务回执。"
          : "### 交互内容显示反馈\n\n部分交互内容在显示后出现错误。原正文、来源与成功控件保留；网页操作结果请查看原控件状态。");
      });
      const saved = updated.messages.find(value => value.id === message.id);
      emit(event.sender, { type: "native-runtime", threadId: updated.id, messageId: saved.id, requestId: saved.requestId,
        branchRevision: updated.replyVariants?.revision ?? 0, referenceRevision: saved.nativeRuntimeRevision,
        revision: saved.nativeRuntimeFeedbackRevision, errors: saved.nativeRuntimeErrors, supplement: saved.runtimePresentationSupplement, updatedAt: updated.updatedAt });
      return { accepted: true, revision: saved.nativeRuntimeFeedbackRevision };
    } catch { return { accepted: false, reason: "source-changed" }; }
  });
}
module.exports = { checkedRuntimeFeedback, runtimeFeedbackContextText, installChatRuntimeFeedback };
