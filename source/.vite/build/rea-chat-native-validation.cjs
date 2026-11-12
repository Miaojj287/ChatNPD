"use strict";

const { createHash } = require("node:crypto");
const { parseNativeCarrier } = require("./rea-chat-native-carrier.cjs");

// The production carrier compiler checks syntax without running the program.
// Return a short diagnostic, never the input source or a stack trace.
function validateNativeContent(content) {
  if (typeof content !== "string" || !content.trim() || content.includes("\0")
    || Buffer.byteLength(content) > 1024 * 1024) {
    return { status: "invalid", valid: false, message: "请提供不超过1 MiB的完整交互内容JSON。", executed: false };
  }
  try {
    const carrier = parseNativeCarrier(content);
    if (carrier.operation !== "start") {
      return { status: "invalid", valid: false, message: "请提交包含完整code、constants、appData和requiredComponents的start内容。", executed: false };
    }
    if (carrier.prebuilt) return { status: "complete", valid: true,
      contentSha256: createHash("sha256").update(content).digest("hex"),
      component: carrier.prebuilt.component, format: "original-authored-widget", bundledComponentNameChecked: true,
      scope: "原目录中的组件名称和状态对象载体结构；原装配、状态字段、控件行为及服务可用性仍须按实际源码和运行核对。", executed: false };
    return { status: "complete", valid: true,
      contentSha256: createHash("sha256").update(content).digest("hex"),
      codeSha256: createHash("sha256").update(carrier.program.code).digest("hex"),
      scope: "交互内容结构与JavaScript语法；控件行为、外部资源和呈现效果须在原容器中检查。", executed: false };
  } catch (error) {
    const line = /^chatnpd-native-output\.js:(\d+)/m.exec(error.stack ?? "")?.[1];
    const message = error.nativeExpected ? `交互内容字段位置或类型无效：${error.nativeExpected}` : line ? String(error.message).slice(0, 220)
      : error instanceof SyntaxError ? "JSON格式无效，请检查转义、引号和完整括号。"
      : "交互内容结构无效，请核对完整字段、数据类型和大小。";
    return { status: "invalid", valid: false, message,
      ...(error.nativePath ? { path: error.nativePath, expected: error.nativeExpected } : {}),
      ...(line ? { line: Number(line) } : {}), executed: false };
  }
}

module.exports = { validateNativeContent };
