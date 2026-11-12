"use strict";

// A bounded, inert JSON token tree with original UTF-16 coordinates. Selected
// fields must be direct members of one explicit record. No aliases, coercion,
// reconstructed JSON, object execution or source/cloud semantic inference.
const { createHash } = require("node:crypto");
const LIMITS = Object.freeze({ characters: 60000, nodes: 8192, depth: 32, pointer: 1024, fragment: 2400 });
const IDENTITIES = new Set(["id", "name", "model", "subject", "version", "modelVersion"]);
const VERSIONS = new Set(["version", "modelVersion"]);
const REVISIONS = new Set(["sha", "revision", "version", "modelVersion"]);
const PRIVATE = /^(?:api[_-]?key|access[_-]?token|token|secret|password|authorization|credentials|headers|base[_-]?url)$/i;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hash = text => createHash("sha256").update(text, "utf8").digest("hex");
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const sameScalar = (left, right) => typeof left === typeof right && Object.is(left, right);

function parseJsonTokenTree(content) {
  if (typeof content !== "string" || !content.length || content.length > LIMITS.characters) fail("FACT_JSON_DOCUMENT", "完整JSON正文缺失或超过原读取预算，未用截断记录建立事实。");
  let at = 0, nodes = 0;
  const whitespace = () => { while (at < content.length && /[ \t\r\n]/.test(content[at])) at++; };
  function string() {
    const start = at;
    if (content[at++] !== '"') fail("FACT_JSON_SYNTAX", "记录不是严格JSON文字，未解释脚本或非标准对象。");
    while (at < content.length) {
      const character = content[at++];
      if (character === '"') {
        const raw = content.slice(start, at);
        try { return { type: "scalar", value: JSON.parse(raw), start, end: at }; }
        catch { fail("FACT_JSON_SYNTAX", "JSON字符串转义无效，原记录保持未确认。"); }
      }
      if (character.charCodeAt(0) < 32) fail("FACT_JSON_SYNTAX", "JSON字符串包含未转义控制字符。");
      if (character === "\\") {
        const next = content[at++];
        if (next === "u") {
          if (!/^[a-f0-9]{4}$/i.test(content.slice(at, at + 4))) fail("FACT_JSON_SYNTAX", "JSON Unicode转义不完整。");
          at += 4;
        } else if (!['"', "\\", "/", "b", "f", "n", "r", "t"].includes(next)) fail("FACT_JSON_SYNTAX", "JSON字符串转义无效。");
      }
    }
    fail("FACT_JSON_SYNTAX", "JSON字符串未闭合，未补齐原文。");
  }
  function value(depth = 0) {
    whitespace();
    if (depth > LIMITS.depth || ++nodes > LIMITS.nodes) fail("FACT_JSON_LIMIT", "JSON结构超过明确深度或节点预算，未省略记录后接受事实。");
    const start = at, character = content[at];
    if (character === "{") {
      at++; whitespace();
      const node = { type: "object", start, end: null, members: [], index: new Map() };
      if (content[at] !== "}") for (;;) {
        whitespace();
        const key = string();
        if (node.index.has(key.value)) fail("FACT_JSON_DUPLICATE_KEY", "完整JSON含重复原字段名；没有选择覆盖后的值建立事实。");
        whitespace();
        if (content[at++] !== ":") fail("FACT_JSON_SYNTAX", "JSON字段缺少准确分隔符。");
        const child = value(depth + 1), member = { key, value: child };
        node.members.push(member); node.index.set(key.value, member);
        whitespace();
        if (content[at] !== ",") break;
        at++; whitespace();
        if (content[at] === "}") fail("FACT_JSON_SYNTAX", "JSON末尾逗号不属于原记录合同。");
      }
      if (content[at++] !== "}") fail("FACT_JSON_SYNTAX", "JSON对象未完整闭合。");
      node.end = at; return node;
    }
    if (character === "[") {
      at++; whitespace(); const node = { type: "array", start, end: null, items: [] };
      if (content[at] !== "]") for (;;) {
        node.items.push(value(depth + 1)); whitespace();
        if (content[at] !== ",") break;
        at++; whitespace();
        if (content[at] === "]") fail("FACT_JSON_SYNTAX", "JSON数组末尾逗号无效。");
      }
      if (content[at++] !== "]") fail("FACT_JSON_SYNTAX", "JSON数组未完整闭合。");
      node.end = at; return node;
    }
    if (character === '"') return string();
    const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=$|[ \t\r\n,}\]])/.exec(content.slice(at));
    if (!match) fail("FACT_JSON_SYNTAX", "原文不是完整严格JSON标量。");
    at += match[0].length;
    return { type: "scalar", value: JSON.parse(match[0]), start, end: at };
  }
  const root = value(); whitespace();
  if (at !== content.length) fail("FACT_JSON_SYNTAX", "JSON之后还有未归属内容，未拼接多份记录。");
  return { root, characters: content.length, nodes };
}

const encodePointer = tokens => tokens.length ? "/" + tokens.map(token => String(token).replace(/~/g, "~0").replace(/\//g, "~1")).join("/") : "";
function pointerTokens(pointer) {
  if (typeof pointer !== "string" || pointer.length > LIMITS.pointer || /[\x00-\x1f]/.test(pointer) || pointer !== "" && !pointer.startsWith("/")) fail("FACT_JSON_POINTER", "JSON Pointer须是原字段的明确文字路径，不能是URL片段或脚本。");
  const tokens = pointer === "" ? [] : pointer.slice(1).split("/").map(token => {
    if (/~(?:[^01]|$)/.test(token)) fail("FACT_JSON_POINTER", "JSON Pointer转义不合法。");
    return token.replace(/~1/g, "/").replace(/~0/g, "~");
  });
  if (tokens.length > LIMITS.depth || tokens.some(token => PRIVATE.test(token))) fail("FACT_JSON_PRIVATE_POINTER", "凭据或私有连接字段不作为研究片段展示。");
  return tokens;
}
function resolve(root, tokens) {
  let node = root, parent = null, member = null;
  for (const token of tokens) {
    parent = node; member = null;
    if (node.type === "object") { member = node.index.get(token); node = member?.value; }
    else if (node.type === "array" && /^(?:0|[1-9]\d*)$/.test(token)) node = node.items[Number(token)];
    else node = null;
    if (!node) fail("FACT_JSON_POINTER_NOT_FOUND", "准确JSON Pointer没有命中此完整原记录，未按相似路径补认。");
  }
  return { node, parent, member };
}
function directMember(root, recordNode, pointer, field = null) {
  const tokens = pointerTokens(pointer), selected = resolve(root, tokens);
  if (selected.parent !== recordNode || !selected.member || selected.node.type !== "scalar" || field != null && selected.member.key.value !== field) fail("FACT_JSON_RECORD_FIELD", "所选字段不是准确完整记录的直接原标量成员；未拼接另一对象或行。");
  return { ...selected, pointer, tokens };
}
function selectedString(selection, expected, role) {
  if (typeof expected !== "string" || !sameScalar(selection.node.value, expected)) fail("FACT_JSON_" + role.toUpperCase() + "_MISMATCH", "所选" + role + "字段与本次明确文字不一致，未补主体别名或版本对应。");
}
function fragment(content, selection, role, recordNode) {
  const start = selection.member.key.start, end = selection.node.end;
  if (start < recordNode.start || end > recordNode.end || end - start > LIMITS.fragment) fail("FACT_JSON_FRAGMENT", "原字段片段未属于该记录或超过单片段预算，未重组JSON。");
  const quote = content.slice(start, end);
  return { role, pointer: selection.pointer, key: selection.member.key.value, quote, quoteStart: start, quoteEnd: end,
    quoteSha256: hash(quote), keyStart: selection.member.key.start, keyEnd: selection.member.key.end,
    valueStart: selection.node.start, valueEnd: selection.node.end, valueType: typeof selection.node.value,
    coordinateUnit: "utf16-code-units" };
}

function associateJsonRecord({ content, contentFormat, contentCharacters, excerpt, selector, subject, modelVersion = null, property, value, unit = null, asOf = null, sourceRevision = null, quote, quoteStart, quoteEnd } = {}) {
  if (contentFormat !== "json" || excerpt !== false || contentCharacters !== content?.length || !object(selector)) fail("FACT_JSON_READ", "同记录证明只接受本次未节选的完整JSON实际读取，不能用搜索摘要或缓存。");
  const allowed = new Set(["record_pointer", "subject_pointer", "value_pointer", "version_pointer", "unit_pointer", "as_of_pointer", "revision_pointer"]);
  if (Object.keys(selector).some(key => !allowed.has(key)) || !["record_pointer", "subject_pointer", "value_pointer"].every(key => Object.hasOwn(selector, key))) fail("FACT_JSON_SELECTOR", "JSON同记录选择须给准确记录、主体和原值路径。");
  if (typeof subject !== "string" || typeof property !== "string" || PRIVATE.test(property) || typeof quote !== "string" || quote.length > LIMITS.fragment) fail("FACT_JSON_INPUT", "事实的公开字段和原片段不可核对。");
  const tree = parseJsonTokenTree(content), recordTokens = pointerTokens(selector.record_pointer), recordSelection = resolve(tree.root, recordTokens), recordNode = recordSelection.node;
  if (recordNode.type !== "object") fail("FACT_JSON_RECORD", "JSON记录路径必须命中一个完整object，不能拼整页、数组或不同记录。");
  const subjectSelection = directMember(tree.root, recordNode, selector.subject_pointer);
  if (!IDENTITIES.has(subjectSelection.member.key.value)) fail("FACT_JSON_SUBJECT_FIELD", "主体须是原记录明确id/name/model/subject/version/modelVersion字段，未采用title或标签别名。");
  selectedString(subjectSelection, subject, "subject");
  const valueTokens = pointerTokens(selector.value_pointer), rawValue = resolve(tree.root, valueTokens);
  let valueSelection, propertyMember, wrapper = null;
  if (rawValue.parent === recordNode && rawValue.member?.key.value === property && rawValue.node.type === "scalar") {
    valueSelection = { ...rawValue, tokens: valueTokens, pointer: selector.value_pointer }; propertyMember = rawValue.member;
  } else if (rawValue.parent?.type === "object" && rawValue.member?.key.value === "value" && rawValue.node.type === "scalar") {
    const parentTokens = valueTokens.slice(0, -1), parentSelection = resolve(tree.root, parentTokens);
    if (parentSelection.parent !== recordNode || parentSelection.member?.key.value !== property
      || parentSelection.node.members.some(member => !["value", "unit"].includes(member.key.value))) fail("FACT_JSON_RECORD_FIELD", "值结构没有直接属于该记录的准确属性或含额外不受支持字段。");
    wrapper = rawValue.parent; propertyMember = parentSelection.member;
    valueSelection = { ...rawValue, tokens: valueTokens, pointer: selector.value_pointer };
  } else fail("FACT_JSON_RECORD_FIELD", "原值必须属于同一记录的准确属性，不能连接不同嵌套记录。");
  if (!sameScalar(valueSelection.node.value, value)) fail("FACT_JSON_VALUE_MISMATCH", "JSON字段与所选原值类型或值不一致，未强制转换。");
  if (typeof value === "number" && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value) || Object.is(value, -0))) fail("FACT_JSON_NUMBER", "该原数字不能以当前数值协议无损保持，未舍入为确定事实。");
  const fieldStart = propertyMember.key.start, fieldEnd = valueSelection.node.end;
  if (!Number.isSafeInteger(quoteStart) || !Number.isSafeInteger(quoteEnd) || quoteStart < recordNode.start || quoteEnd > recordNode.end
    || quoteStart > fieldStart || quoteEnd < fieldEnd || quoteEnd - quoteStart !== quote.length || content.slice(quoteStart, quoteEnd) !== quote) fail("FACT_JSON_QUOTE", "原quote必须是同记录中覆盖准确属性和原值的真实连续片段，不能重组对象。");
  const selections = [{ role: "subject", selection: subjectSelection }, { role: "value", selection: valueSelection }];
  let versionSelection = null, revisionSelection = null;
  if (modelVersion != null) {
    versionSelection = directMember(tree.root, recordNode, selector.version_pointer);
    if (!VERSIONS.has(versionSelection.member.key.value)) fail("FACT_JSON_VERSION_FIELD", "模型版本须是同记录明确version/modelVersion字段，不把name或id推作不可变版本。");
    selectedString(versionSelection, modelVersion, "version"); selections.push({ role: "version", selection: versionSelection });
  } else if (selector.version_pointer != null) fail("FACT_JSON_UNDECLARED_VERSION", "没有声明版本值时不能补入版本路径。");
  if (unit != null) {
    if (!wrapper) fail("FACT_JSON_UNIT_UNBOUND", "该属性没有原{value,unit}直接结构，未采用整记录单位或换算单位。");
    const unitSelection = directMember(tree.root, wrapper, selector.unit_pointer, "unit");
    selectedString(unitSelection, unit, "unit"); selections.push({ role: "unit", selection: unitSelection });
  } else if (selector.unit_pointer != null) fail("FACT_JSON_UNDECLARED_UNIT", "未声明单位值时不新增单位路径。");
  if (asOf != null) {
    const dateSelection = directMember(tree.root, recordNode, selector.as_of_pointer);
    if (!["as_of", "asOf"].includes(dateSelection.member.key.value)) fail("FACT_JSON_DATE_FIELD", "数据所属日期须是同记录明确as_of/asOf字段，不能用发布日期或修改日期替代。");
    selectedString(dateSelection, asOf, "as_of"); selections.push({ role: "as_of", selection: dateSelection });
  } else if (selector.as_of_pointer != null) fail("FACT_JSON_UNDECLARED_DATE", "未声明数据所属日期时不新增日期路径。");
  if (sourceRevision != null) {
    if (!object(sourceRevision) || !REVISIONS.has(sourceRevision.field)) fail("FACT_JSON_REVISION_FIELD", "版本出处只接受原sha/revision/version/modelVersion字段。");
    revisionSelection = directMember(tree.root, recordNode, selector.revision_pointer, sourceRevision.field);
    selectedString(revisionSelection, sourceRevision.value, "revision"); selections.push({ role: "revision", selection: revisionSelection });
  } else if (selector.revision_pointer != null) fail("FACT_JSON_UNDECLARED_REVISION", "未声明版本出处时不新增版本路径。");
  const fragments = selections.map(item => fragment(content, item.selection, item.role, recordNode));
  if (wrapper) fragments.push({ role: "property", pointer: encodePointer(valueTokens.slice(0, -1)), key: property,
    quote: content.slice(propertyMember.key.start, propertyMember.key.end), quoteStart: propertyMember.key.start, quoteEnd: propertyMember.key.end,
    quoteSha256: hash(content.slice(propertyMember.key.start, propertyMember.key.end)), keyStart: propertyMember.key.start, keyEnd: propertyMember.key.end,
    valueStart: propertyMember.key.start, valueEnd: propertyMember.key.end, valueType: "string", coordinateUnit: "utf16-code-units" });
  const identityEvidence = (selection, role) => selection ? { kind: role === "version" ? "explicit-version-field" : "source-record-id",
    field: selection.member.key.value, value: selection.node.value, valueType: "string", pointer: selection.pointer,
    start: selection.node.start, end: selection.node.end,
    sourceStart: selection.node.start, sourceEnd: selection.node.end, recordStart: recordNode.start, recordEnd: recordNode.end,
    coordinateBase: "read-content", coordinateUnit: "utf16-code-units" } : null;
  const canonicalSelector = Object.fromEntries([...allowed].filter(key => Object.hasOwn(selector, key)).map(key => [key, selector[key]]));
  return { version: 1, status: "direct", reason: "literal-json-record-field", kind: "json-record-member",
    message: "完整已读JSON中准确主体、属性和原标量逐字段绑定同一原记录；原文片段分别保留，语义正确性仍未独立核验。",
    propertyStart: propertyMember.key.start - quoteStart, propertyEnd: propertyMember.key.end - quoteStart,
    valueStart: valueSelection.node.start - quoteStart, valueEnd: valueSelection.node.end - quoteStart,
    subjectEvidence: identityEvidence(subjectSelection, "subject"), versionEvidence: identityEvidence(versionSelection, "version"),
    jsonRecord: { version: 1, selector: canonicalSelector, recordPointer: selector.record_pointer, recordStart: recordNode.start, recordEnd: recordNode.end,
      recordSha256: hash(content.slice(recordNode.start, recordNode.end)), documentSha256: hash(content), returnedCharacters: content.length,
      completeReturnedDocument: true, coordinateUnit: "utf16-code-units", representation: "strict-original-json-token-ranges" },
    sourceFragments: fragments, revisionEvidence: revisionSelection ? { field: sourceRevision.field, value: sourceRevision.value,
      quoteStart: revisionSelection.node.start, quoteEnd: revisionSelection.node.end, pointer: selector.revision_pointer, coordinateBase: "read-content" } : null };
}

module.exports = { LIMITS, parseJsonTokenTree, pointerTokens, encodePointer, associateJsonRecord };
