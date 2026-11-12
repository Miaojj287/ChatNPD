"use strict";

// This parser never repairs wire bytes or supplies executable fallback input.
// The stream owner admits only declared terminal calls; its execution owner
// must return a same-ID not-executed result before asking the model to correct.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const messages = Object.freeze({
  EMPTY_JSON: "模型工具参数为空，工具未执行；请提供符合工具声明的JSON对象",
  LEADING_BOM: "模型工具参数包含前导BOM，工具未执行；请提供不含BOM且符合工具声明的JSON对象",
  MALFORMED_JSON: "模型工具参数不是完整JSON，工具未执行；请提供符合工具声明的JSON对象",
  NULL_JSON: "模型工具参数为JSON null，工具未执行；请改为符合工具声明的JSON对象",
  NON_OBJECT_JSON: "模型工具参数必须是JSON对象，工具未执行；请提供符合工具声明的JSON对象",
});

function invalid(reason) {
  return { arguments: null, invalidArguments: Object.freeze({
    code: "INVALID_TOOL_ARGUMENTS", reason, message: messages[reason], notExecuted: true,
  }) };
}

function readFunctionToolArguments(raw) {
  if (typeof raw !== "string") throw Object.assign(new Error("模型工具参数原文格式无效"), { code: "INVALID_STREAM" });
  if (/^[\t\r\n ]*$/.test(raw)) return invalid("EMPTY_JSON");
  if (/^[\t\r\n ]*\uFEFF/.test(raw)) return invalid("LEADING_BOM");
  let value;
  try { value = JSON.parse(raw); }
  catch { return invalid("MALFORMED_JSON"); }
  if (value === null) return invalid("NULL_JSON");
  if (!record(value)) return invalid("NON_OBJECT_JSON");
  return { arguments: value, invalidArguments: null };
}

module.exports = { readFunctionToolArguments };
