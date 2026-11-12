"use strict";
// Persist only a bounded local cause, never arbitrary provider errors or URLs.
function describeTermination(reason, now = Date.now()) {
  const allowed = new Set(["USER_STOP", "APP_SHUTDOWN", "WINDOW_CLOSED", "PERSISTENCE_FAILED", "REPLY_TIMEOUT"]);
  return { code: reason === "timeout" ? "REPLY_TIMEOUT" : allowed.has(reason?.code) ? reason.code : "UNKNOWN_ABORT", observedAt: now };
}
function terminationMessage(reason) {
  switch (describeTermination(reason).code) {
    case "USER_STOP": return undefined;
    case "APP_SHUTDOWN": return "应用退出，回复已中断；已保留收到的内容";
    case "WINDOW_CLOSED": return "聊天窗口关闭，回复已中断；已保留收到的内容";
    case "REPLY_TIMEOUT": return "回复超时，已保留收到的内容";
    case "PERSISTENCE_FAILED": return "回复保存失败，请检查存储空间后重试";
    default: return "回复意外中断，已保留收到的内容；未记录明确的停止原因";
  }
}
module.exports = { describeTermination, terminationMessage };
