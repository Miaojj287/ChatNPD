"use strict";
const { createHash } = require("node:crypto");
const { pointerTokens } = require("./rea-chat-json-record-spans.cjs");
const fail = () => { throw Object.assign(Error("JSON来源片段与所选原记录的身份不可核对，未替换为重组引用"), { code: "FACT_JSON_PRESENTATION" }); };
const hash = value => createHash("sha256").update(value, "utf8").digest("hex");
const names = { subject: "主体", value: "属性原值", version: "模型版本", unit: "单位", as_of: "数据所属日期", revision: "版本出处", property: "属性键" };
function jsonRecordFields(fact) {
  const source = fact?.source, proof = source?.jsonRecord;
  if (proof == null) return null;
  if (fact.association?.kind !== "json-record-member" || fact.association.status !== "direct" || proof.version !== 1
    || proof.completeReturnedDocument !== true || proof.representation !== "strict-original-json-token-ranges" || proof.coordinateUnit !== "utf16-code-units"
    || proof.documentSha256 !== source.contentSha256 || !/^[a-f0-9]{64}$/.test(proof.recordSha256 ?? "")
    || !Number.isSafeInteger(proof.recordStart) || !Number.isSafeInteger(proof.recordEnd) || proof.recordStart < 0 || proof.recordEnd <= proof.recordStart
    || !Number.isSafeInteger(proof.returnedCharacters) || proof.recordEnd > proof.returnedCharacters
    || !Array.isArray(source.fragments) || source.fragments.length < 2 || source.fragments.length > 7) fail();
  pointerTokens(proof.recordPointer);
  const roles = new Set(), fields = [
    { field: "JSON记录路径", value: proof.recordPointer === "" ? "（根记录；原路径为空字符串）" : proof.recordPointer },
    { field: "记录原文范围", value: "UTF-16 " + proof.recordStart + "–" + proof.recordEnd },
    { field: "记录原文摘要", value: proof.recordSha256 },
    { field: "记录核对范围", value: "仅此请求完整返回的已读JSON；原字段分别保留，不代表语义真值或全网最新。" }
  ];
  const selectorRole = { subject: "subject_pointer", value: "value_pointer", version: "version_pointer", unit: "unit_pointer", as_of: "as_of_pointer", revision: "revision_pointer" };
  for (const fragment of source.fragments) {
    if (!Object.hasOwn(names, fragment?.role) || roles.has(fragment.role) || typeof fragment.quote !== "string" || !fragment.quote || fragment.quote.length > 2400
      || fragment.coordinateUnit !== "utf16-code-units" || fragment.quoteSha256 !== hash(fragment.quote)
      || ![fragment.quoteStart, fragment.quoteEnd, fragment.keyStart, fragment.keyEnd, fragment.valueStart, fragment.valueEnd].every(Number.isSafeInteger)
      || fragment.quoteStart < proof.recordStart || fragment.quoteEnd > proof.recordEnd || fragment.quoteEnd - fragment.quoteStart !== fragment.quote.length
      || fragment.keyStart < fragment.quoteStart || fragment.keyEnd <= fragment.keyStart || fragment.keyEnd > fragment.quoteEnd
      || fragment.valueStart < fragment.quoteStart || fragment.valueEnd <= fragment.valueStart || fragment.valueEnd > fragment.quoteEnd
      || selectorRole[fragment.role] && proof.selector?.[selectorRole[fragment.role]] !== fragment.pointer) fail();
    pointerTokens(fragment.pointer); roles.add(fragment.role);
    let key, original;
    try { key = JSON.parse(fragment.quote.slice(fragment.keyStart - fragment.quoteStart, fragment.keyEnd - fragment.quoteStart));
      original = JSON.parse(fragment.quote.slice(fragment.valueStart - fragment.quoteStart, fragment.valueEnd - fragment.quoteStart)); } catch { fail(); }
    const expected = { subject: fact.subject, value: fact.value, version: fact.modelVersion, unit: fact.unit, as_of: fact.asOf, revision: fact.sourceRevision?.value, property: fact.property }[fragment.role];
    if (key !== fragment.key || typeof original !== typeof expected || !Object.is(original, expected) || fragment.valueType !== typeof original) fail();
    const label = names[fragment.role];
    fields.push({ field: label + "路径", value: fragment.pointer },
      { field: label + "原文范围", value: "UTF-16 " + fragment.quoteStart + "–" + fragment.quoteEnd },
      { field: label + "原文片段", value: fragment.quote });
  }
  if (!roles.has("subject") || !roles.has("value") || fact.modelVersion != null && !roles.has("version")
    || fact.unit != null && !roles.has("unit") || fact.asOf != null && !roles.has("as_of") || fact.sourceRevision != null && !roles.has("revision")) fail();
  return fields;
}
function createJsonRecordTableCode(base) {
  const anchor = "{field:'请求开始时间',value:r.requestedAt},{field:'原文摘录',value:r.quote}";
  if (typeof base !== "string" || base.split(anchor).length !== 2) fail();
  return base.replace(anchor, anchor + ",...(r.jsonRecordFields??[])");
}
module.exports = { jsonRecordFields, createJsonRecordTableCode };
