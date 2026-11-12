"use strict";

const clone = value => JSON.parse(JSON.stringify(value));
const record = value => value != null && typeof value === "object" && !Array.isArray(value);
const hash = value => require("node:crypto").createHash("sha256").update(value).digest("hex");

function checkedFeedback(value) {
  if (typeof value !== "string" || value.length > 1024 * 1024 || value.includes("\0") || !value.trim()) {
    throw Error("请输入有效的回答修改要求");
  }
  return value.trim();
}

function createResponseFeedback(message, value) {
  if (message?.role !== "assistant" || typeof message.text !== "string") throw Error("原回答无法读取");
  // A standalone snapshot keeps this request meaningful after a fork. Do not
  // recursively copy older feedback or later turns into this new version.
  const response = { id: message.id, role: "assistant", text: message.text };
  for (const field of ["dynamicContent", "nativeStateSnapshot", "responsePhase", "researchAssessment", "replyContent", "requestId", "createdAt"]) {
    if (message[field] != null) response[field] = clone(message[field]);
  }
  const parent = message.contextualRetryFeedback?.response;
  let inheritedAssessment = null, inheritedAnchor = null, inheritedOrigin = null;
  if (message.activity?.reportSource?.kind === "saved-response-format-repair" && record(parent)) {
    const anchor = parent.sourceAnchor ?? { id: parent.id, requestId: parent.requestId, createdAt: parent.createdAt };
    response.sourceAnchor = clone(anchor);
    const origin = message.activity.reportSource, savedScope = parent.researchAssessment?.assessment?.researchScope;
    if (response.researchAssessment == null && message.status === "error" && !message.text
      && anchor.id === origin.sourceMessageId && anchor.requestId === origin.sourceRequestId
      && savedScope?.requestedAt === origin.requestedAt && parent.researchAssessment.prompt === savedScope.prompt) {
      // Recover only the verified flat origin retained by this local failed
      // report preparation, without a new date or recursively copied replies.
      inheritedAssessment = parent.researchAssessment;
      inheritedAnchor = anchor;
      inheritedOrigin = origin;
    }
  }
  // Promote prior observed results without recursively nesting feedback. A
  // second correction must retain the sources that supported the first one.
  const observations = [...(message.contextualRetryFeedback?.response?.research ?? []), ...(message.research ?? [])];
  const research = [], seen = new Set();
  for (const observation of observations) {
    const key = JSON.stringify(observation);
    if (seen.has(key)) continue;
    seen.add(key); research.push(clone(observation));
  }
  if (inheritedAssessment && /^[a-f0-9]{64}$/.test(inheritedOrigin.sourceSnapshotSha256 ?? "")) {
    const originalIdentity = { id: inheritedAnchor.id, requestId: inheritedAnchor.requestId, createdAt: inheritedAnchor.createdAt,
      scope: inheritedAssessment.assessment.researchScope, observations: research };
    if (hash(JSON.stringify(originalIdentity)) === inheritedOrigin.sourceSnapshotSha256)
      response.researchAssessment = clone(inheritedAssessment);
  }
  if (research.length) response.research = research;
  return { version: 1, feedback: checkedFeedback(value), response };
}

function feedbackMessages(messages, { omitAssistantId } = {}) {
  return messages.flatMap(message => {
    const context = message.contextualRetryFeedback;
    const before = [];
    if (context != null) {
      if (message.role !== "assistant" || !record(context) || context.version !== 1
        || !record(context.response) || context.response.role !== "assistant"
        || typeof context.response.text !== "string" || context.response.contextualRetryFeedback != null) {
        throw Error("回答修改记录无法读取，原数据已保留");
      }
      before.push(clone(context.response), { role: "user", text:
        `请根据以下修改要求重新生成上一条回答：\n${checkedFeedback(context.feedback)}` });
    }
    if (message.id !== omitAssistantId) before.push(message);
    return before;
  });
}

module.exports = { checkedFeedback, createResponseFeedback, feedbackMessages };
