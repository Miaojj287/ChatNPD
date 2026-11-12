"use strict";
const { createHash } = require("node:crypto");
const { validId } = require("./rea-chat-mcp-server-request.cjs");
/** One transport session owns server request IDs. A repeated request waits for
 * its first decision and never opens a second form or sends a second answer. */
function createMcpServerRequestGate(limit = 128) {
  const requests = new Map();
  return {
    async dispatch(message, work) {
      if (message?.jsonrpc !== "2.0" || !validId(message.id) || typeof message.method !== "string"
        || typeof work !== "function") throw Object.assign(Error("插件服务请求格式无效"), { code: "MCP_RESPONSE" });
      const id = JSON.stringify(message.id), fingerprint = createHash("sha256").update(JSON.stringify(message)).digest("hex");
      const existing = requests.get(id);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw Object.assign(Error("插件重复编号的请求已变化，未再次提交"), { code: "MCP_REQUEST_CHANGED" });
        await existing.done; return { repeated: true };
      }
      if (requests.size >= limit) throw Object.assign(Error("插件服务请求超过本会话限制"), { code: "MCP_LIMIT" });
      const row = { fingerprint, done: null }; requests.set(id, row);
      row.done = Promise.resolve().then(() => work(message)); row.done.catch(() => {});
      await row.done; return { repeated: false };
    },
    clear() { requests.clear(); },
  };
}
module.exports = { createMcpServerRequestGate };
