"use strict";
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const path = require("node:path"), os = require("node:os"), fs = require("node:fs");
const { StringDecoder } = require("node:string_decoder");

function createCliAdapter({ command, baseArgs = [], cwd = os.homedir(), spawnImpl = spawn } = {}) {
  if (typeof command !== "string" || !path.isAbsolute(command) || /[\0\r\n]/.test(command)) throw Error("CLI 程序路径无效");
  if (!Array.isArray(baseArgs) || baseArgs.length > 64 || baseArgs.some(x => typeof x !== "string" || x.includes("\0"))) throw Error("CLI 参数无效");
  if (typeof cwd !== "string" || !path.isAbsolute(cwd) || /[\0\r\n]/.test(cwd) || cwd.length > 8192) throw Error("CLI 工作目录须为本机已存在的完整目录路径");
  try { if (!fs.statSync(cwd).isDirectory()) throw Error(); } catch { throw Error("CLI 工作目录不存在或不可读取，请检查目录路径"); }
  const cliEnvironment = () => {
    // Keep explicitly configured PATH entries first. The Node process running
    // this adapter supplies a fallback for CLI launchers using /usr/bin/env.
    const env = { ...process.env }, directory = path.dirname(process.execPath);
    if (!String(env.PATH ?? "").split(path.delimiter).includes(directory))
      env.PATH = env.PATH ? env.PATH + path.delimiter + directory : directory;
    return env;
  };
  const tools = [
    { name: "cli_status", description: "查看所配置本机CLI的类型，不执行命令，不检查业务授权。", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false } },
    { name: "cli_execute", description: "在已配置的固定工作目录调用这个CLI程序。工作目录可用cli_status查看，任务参数不能另选目录。参数数组逐项传入，不经过shell。使用前核对其官方帮助和任务范围；每次执行由宿主核对命令参数并获得批准，不自动登录、不自动添加确认参数。", inputSchema: { type: "object", properties: { arguments: { type: "array", items: { type: "string" }, maxItems: 128 } }, required: ["arguments"], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
  ];
  async function call(name, input, signal) {
    if (name === "cli_status") return { kind: "cli", name: path.basename(command), configured: true, workingDirectory: cwd, authorized: null, executed: false };
    if (name !== "cli_execute" || !input || !Array.isArray(input.arguments) || input.arguments.length > 128 || input.arguments.some(x => typeof x !== "string" || x.includes("\0") || x.length > 65536)) throw Error("CLI 执行参数无效");
    if (Buffer.byteLength(JSON.stringify(input.arguments)) > 131072) throw Error("CLI 参数超过大小限制");
    signal?.throwIfAborted();
    try { if (!fs.statSync(cwd).isDirectory()) throw Error(); } catch { throw Error("CLI 工作目录不可用，请检查目录路径"); }
    return new Promise((resolve, reject) => {
      let child, size = 0, stdout = "", stderr = "", ended = false;
      const outDecoder = new StringDecoder("utf8"), errDecoder = new StringDecoder("utf8");
      const finish = (error, value) => { if (ended) return; ended = true; clearTimeout(timer); signal?.removeEventListener("abort", abort); error ? reject(error) : resolve(value); };
      const abort = () => { child?.kill("SIGTERM"); finish(Error("CLI 操作已取消；请核对外部程序实际状态，不自动重试")); };
      const timer = setTimeout(() => { child?.kill("SIGTERM"); finish(Error("CLI 操作超时；没有自动重试")); }, 60000);
      timer.unref?.();
      try { child = spawnImpl(command, [...baseArgs, ...input.arguments], { cwd, env: cliEnvironment(), stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true }); }
      catch { finish(Error("CLI 程序无法启动，请检查配置路径")); return; }
      const append = (type, data) => { size += data.length; if (size > 1024 * 1024) { child.kill("SIGTERM"); finish(Error("CLI 输出超出1MiB，已停止读取；操作结果未确认")); return; } if (type === "out") stdout += outDecoder.write(data); else stderr += errDecoder.write(data); };
      child.stdout.on("data", data => append("out", data)); child.stderr.on("data", data => append("err", data));
      child.once("error", () => finish(Error("CLI 程序启动失败，请检查路径和权限")));
      child.once("close", (code, termination) => { stdout += outDecoder.end(); stderr += errDecoder.end(); finish(null, { exitCode: code, signal: termination, stdout, stderr }); });
      signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
    });
  }
  return { tools, call };
}
function serve(adapter) {
  const pending = new Map(), write = value => process.stdout.write(JSON.stringify(value) + "\n");
  readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", async line => {
    let message; try { if (Buffer.byteLength(line) > 1048576) throw Error(); message = JSON.parse(line); } catch { write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
    if (message.method === "notifications/cancelled") { pending.get(message.params?.requestId)?.abort(); return; }
    if (message.id == null) return;
    const controller = new AbortController(); pending.set(message.id, controller);
    try {
      let result;
      if (message.method === "initialize") result = { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "chatnpd-cli", version: "1" } };
      else if (message.method === "tools/list") result = { tools: adapter.tools };
      else if (message.method === "ping") result = {};
      else if (message.method === "tools/call") {
        try { const value = await adapter.call(message.params?.name, message.params?.arguments ?? {}, controller.signal); result = { content: [{ type: "text", text: JSON.stringify(value) }], isError: value?.exitCode != null && value.exitCode !== 0 }; }
        catch (error) { result = { content: [{ type: "text", text: error.message }], isError: true }; }
      } else throw Error("Method not found");
      write({ jsonrpc: "2.0", id: message.id, result });
    } catch { write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }); }
    finally { pending.delete(message.id); }
  });
}
if (require.main === module) {
  const cliIndex = process.argv.indexOf("--command"), argsIndex = process.argv.indexOf("--args-json"), cwdIndex = process.argv.indexOf("--cwd");
  serve(createCliAdapter({ command: process.argv[cliIndex + 1], baseArgs: argsIndex < 0 ? [] : JSON.parse(process.argv[argsIndex + 1]), cwd: cwdIndex < 0 ? os.homedir() : process.argv[cwdIndex + 1] }));
}
module.exports = { createCliAdapter, serve };
