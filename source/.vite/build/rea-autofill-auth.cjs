"use strict";
const path = require("node:path"), fs = require("node:fs"), { spawn } = require("node:child_process"), { randomUUID } = require("node:crypto");
const { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
function createAuthentication({ executable = path.join(__dirname, "../../node_modules/chatnpd-native-auth/bin/native-auth").replace("app.asar/", "app.asar.unpacked/"), launch = spawn } = {}) {
  const children = new Set(); let closed = false;
  const run = (mode, contents = null, signal = null) => new Promise((resolve, reject) => {
    if (closed || isClosing()) { reject(Error("管理器正在退出")); return; }
    if (signal?.aborted) { reject(Error("系统身份验证已取消")); return; }
    const requestToken = randomUUID(); let child, output = "", cancelled = false, settled = false;
    const cancel = () => { cancelled = true; child?.kill("SIGTERM"); };
    const navigation = (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) cancel(); };
    try { child = launch(executable, [mode, requestToken], { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: process.env.HOME } }); }
    catch { reject(Error("无法启动系统身份验证")); return; }
    children.add(child); contents?.on("did-start-navigation", navigation); contents?.once("destroyed", cancel);
    signal?.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, mode === "check" ? 5000 : 120000);
    const finish = (error, result) => {
      if (settled) return; settled = true; children.delete(child); clearTimeout(timeout);
      contents?.off("did-start-navigation", navigation); contents?.off("destroyed", cancel);
      signal?.removeEventListener("abort", cancel);
      error ? reject(error) : resolve(result);
    };
    child.stdout.on("data", bytes => { output += bytes.toString("utf8"); if (output.length > 4096) cancel(); });
    child.stderr.on("data", () => {});
    child.once("error", () => finish(Error("无法启动系统身份验证")));
    child.once("close", code => {
      if (cancelled || closed || isClosing()) return finish(Error("系统身份验证已取消"));
      if (code !== 0) return finish(Error("系统身份验证未完成"));
      try {
        const result = JSON.parse(output);
        if (result.requestToken !== requestToken || typeof result.available !== "boolean" || typeof result.authenticated !== "boolean") throw Error();
        if (mode === "authenticate" && !result.authenticated) return finish(Error("系统身份验证未完成，密码仍保持隐藏"));
        finish(null, result);
      } catch { finish(Error("系统身份验证结果无效")); }
    });
  });
  const dispose = ownCleanup(() => { closed = true; for (const child of children) child.kill("SIGTERM"); });
  return { available: async () => (await run("check")).available, authenticate: (contents, signal) => run("authenticate", contents, signal), dispose };
}
module.exports = { createAuthentication };
