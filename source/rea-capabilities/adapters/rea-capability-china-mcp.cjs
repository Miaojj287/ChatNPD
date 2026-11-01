"use strict";
const readline = require("node:readline");

function createChinaAdapter({ provider, env = process.env, fetchImpl = fetch }) {
  if (!["dingtalk", "wecom"].includes(provider)) throw Error("provider must be dingtalk or wecom");
  let cached = null, expires = 0;
  const required = provider === "dingtalk" ? ["DINGTALK_APP_KEY", "DINGTALK_APP_SECRET"] : ["WECOM_CORP_ID", "WECOM_CORP_SECRET"];
  function credential(name) { const value = env[name]; if (typeof value !== "string" || !value.trim() || /[\r\n\0]/.test(value)) throw Error(`请在原 MCP 设置填写 ${name}`); return value.trim(); }
  async function json(url, body, signal) {
    let response;
    try { response = await fetchImpl(url, { method: body == null ? "GET" : "POST", headers: { "content-type": "application/json" }, ...(body == null ? {} : { body: JSON.stringify(body) }), signal: signal ?? AbortSignal.timeout(20000), redirect: "error" }); }
    catch { throw Error("平台请求失败或超时"); }
    if (!response.ok) throw Error(`平台返回 HTTP ${response.status}`);
    const text = await response.text(); if (text.length > 4 * 1024 * 1024) throw Error("平台响应超过长度限制");
    let data; try { data = JSON.parse(text); } catch { throw Error("平台返回无效 JSON"); }
    if (data.errcode != null && Number(data.errcode) !== 0) throw Error(`平台返回错误码 ${String(data.errcode).slice(0, 20)}；请检查权限、凭据与参数`);
    return data;
  }
  async function token(signal) {
    if (cached && Date.now() < expires) return cached;
    const base = provider === "dingtalk" ? "https://oapi.dingtalk.com/gettoken" : "https://qyapi.weixin.qq.com/cgi-bin/gettoken", url = new URL(base);
    if (provider === "dingtalk") { url.searchParams.set("appkey", credential(required[0])); url.searchParams.set("appsecret", credential(required[1])); }
    else { url.searchParams.set("corpid", credential(required[0])); url.searchParams.set("corpsecret", credential(required[1])); }
    const data = await json(url, null, signal); if (typeof data.access_token !== "string" || !data.access_token) throw Error("平台未返回访问凭据");
    cached = data.access_token; expires = Date.now() + Math.max(0, Number(data.expires_in ?? 7200) - 120) * 1000; return cached;
  }
  async function api(route, body, params = {}, signal) {
    const url = new URL(route, provider === "dingtalk" ? "https://oapi.dingtalk.com" : "https://qyapi.weixin.qq.com"); url.searchParams.set("access_token", await token(signal));
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    return json(url, body, signal);
  }
  const str = (value, name, max = 128) => { if (typeof value !== "string" || !value.trim() || value.length > max || /[\r\n\0]/.test(value)) throw Error(`${name} 无效`); return value.trim(); };
  const number = (value, fallback) => { const result = Number(value ?? fallback); if (!Number.isSafeInteger(result) || result < 1) throw Error("部门或应用编号无效"); return result; };
  const schema = properties => ({ type: "object", properties, additionalProperties: false });
  const tools = [
    { name: `${provider}_status`, description: "仅查看配置是否齐备，不访问平台、不返回凭据。", inputSchema: schema({}), annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false } },
    { name: `${provider}_get_user`, description: "读取应用可见范围内的一个通讯录成员。", inputSchema: { ...schema({ userId: { type: "string", minLength: 1, maxLength: 128 } }), required: ["userId"] }, annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true } },
    { name: `${provider}_list_departments`, description: "查询部门列表。钉钉返回指定部门的直接子部门。", inputSchema: schema({ departmentId: { type: "integer", minimum: 1 } }), annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true } },
    { name: `${provider}_send_text`, description: "向明确指定的企业成员发送应用文本通知。先获得用户对收件人和正文的授权；不发送给全员。", inputSchema: { ...schema({ userIds: { type: "array", items: { type: "string", minLength: 1, maxLength: 128 }, minItems: 1, maxItems: 100 }, text: { type: "string", minLength: 1, maxLength: 2000 } }), required: ["userIds", "text"] }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
  ];
  async function call(name, input = {}, signal) {
    if (name === `${provider}_status`) return { provider, credentialsPresent: required.every(name => typeof env[name] === "string" && Boolean(env[name].trim())), agentIdPresent: Boolean(env[provider === "dingtalk" ? "DINGTALK_AGENT_ID" : "WECOM_AGENT_ID"]), connected: null, networkChecked: false };
    if (name === `${provider}_get_user`) { const userId = str(input.userId, "userId"); return provider === "dingtalk" ? api("/topapi/v2/user/get", { userid: userId }, {}, signal) : api("/cgi-bin/user/get", null, { userid: userId }, signal); }
    if (name === `${provider}_list_departments`) { const departmentId = number(input.departmentId, 1); return provider === "dingtalk" ? api("/topapi/v2/department/listsub", { dept_id: departmentId }, {}, signal) : api("/cgi-bin/department/list", null, { id: departmentId }, signal); }
    if (name === `${provider}_send_text`) {
      if (!Array.isArray(input.userIds) || input.userIds.length < 1 || input.userIds.length > 100) throw Error("请指定 1–100 位收件人");
      const userIds = input.userIds.map(value => str(value, "userId")); if (userIds.some(value => value === "@all" || /[|,]/.test(value))) throw Error("收件人不能是全员或拼接字符串");
      if (typeof input.text !== "string" || !input.text.trim() || input.text.length > 2000 || input.text.includes("\0")) throw Error("文本应为 1–2000 字符");
      const agentId = number(credential(provider === "dingtalk" ? "DINGTALK_AGENT_ID" : "WECOM_AGENT_ID"));
      return provider === "dingtalk" ? api("/topapi/message/corpconversation/asyncsend_v2", { agent_id: agentId, userid_list: userIds.join(","), to_all_user: false, msg: { msgtype: "text", text: { content: input.text } } }, {}, signal)
        : api("/cgi-bin/message/send", { touser: userIds.join("|"), msgtype: "text", agentid: agentId, text: { content: input.text }, safe: 0 }, {}, signal);
    }
    throw Error("工具不存在");
  }
  return { tools, call };
}

function serve({ adapter, input = process.stdin, output = process.stdout }) {
  const tasks = new Map(), write = value => output.write(JSON.stringify(value) + "\n");
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  lines.on("line", async line => {
    if (!line.trim()) return;
    let message; try { if (line.length > 1024 * 1024) throw Error(); message = JSON.parse(line); } catch { write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
    if (message.method === "notifications/cancelled") { tasks.get(message.params?.requestId)?.abort(); return; }
    if (message.id == null) return;
    const controller = new AbortController(); tasks.set(message.id, controller);
    try {
      let result;
      if (message.method === "initialize") result = { protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(message.params?.protocolVersion) ? message.params.protocolVersion : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "chatnpd-china-capabilities", version: "1.0.0" } };
      else if (message.method === "ping") result = {};
      else if (message.method === "tools/list") result = { tools: adapter.tools };
      else if (message.method === "tools/call") {
        try { const value = await adapter.call(message.params?.name, message.params?.arguments, controller.signal); result = { content: [{ type: "text", text: JSON.stringify(value) }], isError: false }; }
        catch (error) { result = { content: [{ type: "text", text: error.message }], isError: true }; }
      } else { write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }); return; }
      write({ jsonrpc: "2.0", id: message.id, result });
    } catch { write({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "Internal error" } }); }
    finally { tasks.delete(message.id); }
  });
  lines.on("close", () => { for (const controller of tasks.values()) controller.abort(); });
  return lines;
}
if (require.main === module) { const index = process.argv.indexOf("--provider"), provider = process.argv[index + 1]; try { serve({ adapter: createChinaAdapter({ provider }) }); } catch { process.stderr.write("Choose --provider dingtalk or wecom\n"); process.exitCode = 1; } }
module.exports = { createChinaAdapter, serve };
