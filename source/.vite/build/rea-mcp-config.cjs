"use strict";

// Main-process configuration source shared by plugin inventory and ordinary
// Chat. Only this app's private home is read. Inventory never exposes URLs,
// request headers, environment values, commands, arguments or credentials.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { parse } = require("./rea-vendor-smol-toml.cjs");
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message), { code });
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function createAppMcpRegistry({ home } = {}) {
  if (typeof home !== "string" || !path.isAbsolute(home)) throw fail("MCP_CONFIG", "本应用的 MCP 配置目录无效");
  const root = path.resolve(home), file = path.join(root, "config.toml");
  function read() {
    const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
    if (rootStat && (!rootStat.isDirectory() || rootStat.isSymbolicLink() ||
        typeof process.getuid === "function" && rootStat.uid !== process.getuid())) {
      throw fail("MCP_CONFIG", "本应用的 MCP 配置目录类型或所有者无效");
    }
    const initial = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!initial) return { servers: {}, revision: null };
    if (!initial.isFile() || initial.isSymbolicLink() || initial.size > MAX_CONFIG_BYTES ||
        typeof process.getuid === "function" && initial.uid !== process.getuid()) {
      throw fail("MCP_CONFIG", "MCP 配置的文件类型、大小或所有者无效");
    }
    const bytes = fs.readFileSync(file), after = fs.lstatSync(file);
    if (initial.ino !== after.ino || initial.dev !== after.dev || initial.mtimeMs !== after.mtimeMs ||
        bytes.length !== after.size || !after.isFile() || after.isSymbolicLink()) {
      throw fail("MCP_CONFIG_CHANGED", "MCP 配置在读取期间变化，请重试");
    }
    let value;
    try { value = parse(bytes.toString("utf8")); }
    catch { throw fail("MCP_CONFIG", "MCP 配置无法读取，原配置保持不变"); }
    const servers = value.mcp_servers ?? {};
    if (!record(servers) || Object.keys(servers).length > 1000) throw fail("MCP_CONFIG", "本应用的 MCP 连接目录无效或过大");
    return { servers, revision: createHash("sha256").update(bytes).digest("hex") };
  }
  function connection(name) {
    if (typeof name !== "string" || !name || name.length > 200) throw fail("MCP_CONFIG", "MCP 连接名称无效");
    const { servers, revision } = read();
    if (!Object.prototype.hasOwnProperty.call(servers, name)) return null;
    const entry = servers[name];
    if (!record(entry)) throw fail("MCP_CONFIG", "MCP 连接须为对象");
    return { entry, revision };
  }
  function inventory() {
    const { servers } = read();
    return Object.entries(servers).map(([name, entry]) => {
      if (!name || name.length > 200 || !record(entry)) throw fail("MCP_CONFIG", "本应用的 MCP 连接目录包含无效项目");
      return { id: `mcp:${name}`, kind: "mcp", name,
        description: "已配置的 MCP 服务，连接状态以原 MCP 设置为准。",
        configured: true, enabled: entry.enabled !== false, connected: null, source: "app",
        transport: typeof entry.url === "string" ? "http" : typeof entry.command === "string" ? "stdio" : "unsupported" };
    });
  }
  return Object.freeze({ connection, inventory });
}

module.exports = { createAppMcpRegistry };
