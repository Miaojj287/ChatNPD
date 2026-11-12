"use strict";

// Independently implemented at the final CC request-copy boundary. See
// research/2026-11-05-zcode-model-reference/work-context/WORK_HISTORY_CONTRACT.md.
const ROLES = new Set(["system", "user", "assistant", "tool"]);
const fail = (message, index) => {
  throw Object.assign(Error(message), {
    code: "WORK_COMPATIBLE_HISTORY",
    ...(index == null ? {} : { messageIndex: index }),
  });
};
const pureTextFields = descriptors => Reflect.ownKeys(descriptors)
  .every(key => key === "role" || key === "content");
const cloneMessage = (message, descriptors, content) => {
  const copied = Object.assign(Object.create(null), descriptors);
  if (content !== undefined) copied.content = {
    value: content.value, enumerable: true, configurable: true, writable: true,
  };
  return Object.defineProperties(Object.create(Object.getPrototypeOf(message)), copied);
};

function normalizeCompatibleWorkHistory(messages, { wireApi } = {}) {
  if (wireApi !== "openai-chat-completions") {
    fail("工作历史规范化只支持已转换的Chat Completions请求");
  }
  if (!Array.isArray(messages)) fail("工作模型消息须为数组");
  const inspected = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message === null || typeof message !== "object" || Array.isArray(message) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(message))) {
      fail("工作模型消息不是支持的普通记录", index);
    }
    const descriptors = Object.getOwnPropertyDescriptors(message);
    if (Reflect.ownKeys(descriptors).some(key => !Object.hasOwn(descriptors[key], "value"))) {
      fail("工作模型消息含有无法安全规范化的访问器", index);
    }
    const role = descriptors.role?.value;
    if (!ROLES.has(role)) fail("工作模型消息角色无法核对", index);
    const content = descriptors.content?.value;
    if (Object.hasOwn(descriptors, "content") && content !== null &&
        typeof content !== "string" && !Array.isArray(content)) {
      fail("工作模型消息内容形状无法核对", index);
    }
    if (role !== "assistant" && !Object.hasOwn(descriptors, "content")) {
      fail("工作模型非助手消息缺少内容", index);
    }
    if (role === "assistant" && Object.hasOwn(descriptors, "tool_calls") &&
        !Array.isArray(descriptors.tool_calls.value)) {
      fail("工作模型工具调用列表形状无法核对", index);
    }
    inspected.push({ message, descriptors, role, content });
  }
  let leadingCount = 0;
  while (leadingCount < inspected.length) {
    const item = inspected[leadingCount];
    if (item.role !== "system" || typeof item.content !== "string" ||
        !pureTextFields(item.descriptors)) break;
    leadingCount += 1;
  }
  const normalized = [];
  if (leadingCount > 1) normalized.push({ role: "system", content:
    inspected.slice(0, leadingCount).map(item => item.content).join("\n\n") });
  for (const item of inspected.slice(leadingCount > 1 ? leadingCount : 0)) {
    let replacement;
    if (item.role === "assistant") {
      const hasTools = (item.descriptors.tool_calls?.value.length ?? 0) > 0;
      if (hasTools && !Object.hasOwn(item.descriptors, "content")) {
        replacement = { value: null };
      } else if (pureTextFields(item.descriptors) &&
          (item.content == null || typeof item.content === "string" && !item.content.trim())) {
        replacement = { value: "(no content)" };
      }
    }
    normalized.push(cloneMessage(item.message, item.descriptors, replacement));
  }
  return normalized;
}

module.exports = { normalizeCompatibleWorkHistory };
