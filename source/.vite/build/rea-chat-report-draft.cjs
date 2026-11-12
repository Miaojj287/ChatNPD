"use strict";

const { createHash } = require("node:crypto");
const { parseJsonTokenTree } = require("./rea-chat-json-record-spans.cjs");
const hash = value => createHash("sha256").update(value).digest("hex");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fields = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const fail = message => { throw Object.assign(Error(message), { code: "REPORT_DRAFT_CONTEXT" }); };
const noModel = /(^|[。！？!?；;，,\r\n])([\t ]*)(?:不要|不|无需|禁止|不得|不许)(?:再|重新)?调用模型/gu;

// One complete public text may carry exactly one top-level JSON report data
// block. Only the original report fields are accepted; prose, extra fences,
// code, tool names and partial JSON are rejected rather than repaired.
function reportDraftFromText(text, scope) {
  const blocks = [...text.matchAll(/^```json[\t ]*\r?\n([\s\S]*?)^```[\t ]*(?:\r?\n|$)/gm)];
  if (blocks.length !== 1) fail("公开草稿须有唯一完整顶层JSON数据块，未从任意文本提取工具。");
  const block = blocks[0], start = block.index, end = start + block[0].length;
  const prefix = text.slice(0, start), suffix = text.slice(end);
  if (prefix.length + suffix.length > 3000 || /^ {0,3}(?:`{3,}|~{3,})/m.test(prefix + "\n" + suffix)) fail("报告草稿旁有额外代码块或说明超出范围，未发布报告。");
  const jsonStart = start + block[0].indexOf("\n") + 1, jsonEnd = jsonStart + block[1].length;
  const tree = parseJsonTokenTree(block[1]);
  if (tree.root.type !== "object") fail("报告草稿不是完整JSON对象，未补齐或转换其它程序。");
  const draft = JSON.parse(block[1]);
  const { REPORT_FIELDS, REPORT_SECTION_FIELDS } = require("./rea-chat-report-completeness.cjs");
  if (!fields(draft, REPORT_FIELDS) || typeof draft.title !== "string" || !draft.title.trim() || draft.title.length > 200
    || !Array.isArray(draft.sections) || !draft.sections.length || draft.sections.length > 7
    || draft.sections.some(section => !fields(section, REPORT_SECTION_FIELDS))) fail("报告草稿只接受原报告的结构化字段，不接受代码、工具名或裸数据。");
  require("./rea-chat-report-completeness.cjs").assertRequestedReportModules(scope, draft.sections);
  return { draft, jsonSha256: hash(block[1]), jsonRange: { start: jsonStart, end: jsonEnd }, blockRange: { start, end },
    explanationRanges: [{ start: 0, end: start }, { start: end, end: text.length }].filter(range => range.end > range.start) };
}

function isSavedReportDraftRequest(feedback) {
  return typeof feedback === "string" && /修复|直接呈现/.test(feedback)
    && /已(?:收到|接收|保存).{0,8}报告草稿/.test(feedback)
    && /(^|[。！？!?；;，,\r\n])[\t ]*(?:不要|不|无需|禁止|不得|不许)(?:再|重新)?调用模型/u.test(feedback);
}

// This returns one inert, explicitly selected public data draft. Only the
// existing sourceBoundReportNative compiler may consume draft as its args;
// nothing here executes model text, creates a supplier call or publishes UI.
function savedReportDraft(context, feedback = context?.feedback) {
  if (!isSavedReportDraftRequest(feedback)) return null;
  if (typeof feedback !== "string" || feedback !== context?.feedback
    || /调用模型|请求模型|运行模型|让模型/.test(feedback.replace(noModel, "$1$2"))) fail("本机草稿修复要求含新的模型调用，未调用模型或发布报告。");
  if (!record(context) || context.version !== 1 || context.formatOnly !== true || context.newOwnerRequired !== true
    || context.freshLookupPerformed !== false || context.releaseArbitraryText !== false || context.sourceTimeAnchor !== "original-request"
    || JSON.stringify(context.allowedTools) !== JSON.stringify(["native_report_view"])
    || !record(context.scope) || context.prompt !== context.scope.prompt || !Array.isArray(context.observations)
    || hash(JSON.stringify({ id: context.sourceMessageId, requestId: context.sourceRequestId, createdAt: context.sourceCreatedAt,
      scope: context.scope, observations: context.observations })) !== context.sourceSnapshotSha256) fail("原报告来源与读取归属无法核对，未调用模型或发布草稿。");
  const evidence = context.publicDraftEvidence, fragments = context.publicFinalFragments;
  if (!record(evidence) || evidence.version !== 1 || evidence.complete !== true || evidence.modelDidNotCallTool !== true
    || typeof evidence.parentMessageId !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(evidence.parentMessageId)
    || !/^[a-f0-9]{64}$/.test(evidence.publicReplyContentSha256 ?? "")
    || !Array.isArray(fragments) || fragments.length !== 1) fail("没有唯一完整、未经截断的公开报告草稿；原回复保留，未调用模型。");
  const fragment = fragments[0], text = fragment.text;
  if (typeof text !== "string" || !text.trim() || text.length > 60000 || text.includes("\0") || fragment.excerpt !== false
    || fragment.roundIndex !== evidence.roundIndex || fragment.contentIndex !== evidence.contentIndex
    || hash(text) !== fragment.textFragmentSha256 || hash(text) !== evidence.publicTextSha256
    || text.length !== evidence.publicTextUTF16) fail("公开报告草稿摘要或完整范围无法核对，未调用模型或发布报告。");
  const parsed = reportDraftFromText(text, context.scope);
  const { draft, jsonSha256, jsonRange, blockRange, explanationRanges } = parsed;
  return { version: 1, candidateOnly: true, draft, parentMessageId: evidence.parentMessageId,
    publicDraftSha256: evidence.publicTextSha256, jsonSha256, publicReplyContentSha256: evidence.publicReplyContentSha256,
    roundIndex: evidence.roundIndex, contentIndex: evidence.contentIndex, coordinateUnit: "utf16-code-units",
    jsonRange, blockRange, explanationRanges,
    presentationOrigin: "model-json-draft", modelDidNotCallTool: true, freshLookupPerformed: false };
}

module.exports = { isSavedReportDraftRequest, savedReportDraft, reportDraftFromText };
