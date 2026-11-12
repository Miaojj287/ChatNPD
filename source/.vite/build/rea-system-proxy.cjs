"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

// The fixed native runtime does not expose stock Electron's resolveProxy.
// Ask CFNetwork for this URL's actual system route, including bypass rules.
async function resolveSystemProxy(session, href) {
  if (typeof session?.resolveProxy === "function") return session.resolveProxy(href);
  if (process.platform !== "darwin") throw Object.assign(Error("当前运行环境无法读取系统代理路线"), { code: "RESEARCH_PROXY" });
  const url = new URL(href);
  if (url.protocol !== "https:" || url.username || url.password) throw Error("系统代理查询只支持公开HTTPS地址");
  const installed = process.resourcesPath && path.join(process.resourcesPath, "native/rea-system-proxy/REA System Proxy");
  const executable = installed && fs.existsSync(installed) ? installed : path.resolve(__dirname, "../../native/rea-system-proxy/REA System Proxy");
  return new Promise((resolve, reject) => {
    let output = "", settled = false;
    const child = spawn(executable, [], { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin" } });
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish(Error("读取系统代理路线超时")); }, 5000);
    child.on("error", () => finish(Error("系统代理解析组件不可用")));
    child.stdin.on("error", () => {});
    child.stderr.resume();
    child.stdout.on("data", bytes => { output += bytes.toString("utf8"); if (output.length > 8192) { child.kill("SIGTERM"); finish(Error("系统代理路线返回过长")); } });
    child.on("close", code => {
      if (settled) return;
      try {
        const value = JSON.parse(output);
        if (code !== 0 || typeof value.route !== "string" || !value.route) throw Error(value.error?.code === "PROXY_AUTO_UNSUPPORTED" ? "当前系统自动代理脚本尚不支持解析，未尝试绕过代理" : "系统代理路线无法确认");
        finish(null, value.route);
      } catch (error) { finish(error); }
    });
    child.stdin.end(JSON.stringify({ url: url.href }));
  });
}

module.exports = { resolveSystemProxy };
