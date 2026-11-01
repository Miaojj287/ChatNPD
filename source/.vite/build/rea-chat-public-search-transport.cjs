"use strict";

const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");

// Public search only, using the machine's existing route. No user cookies,
// account credentials, shell evaluation, scripts or automatic redirects.
async function fetchPublicSearch(url, { signal, resolveProxy, maximum = 2 * 1024 * 1024 } = {}) {
  if (process.platform !== "darwin" || url.origin !== "https://search.brave.com" || url.pathname !== "/search") throw Error("公开搜索替代传输不支持此来源");
  const route = await resolveProxy(url.href);
  if (signal?.aborted) throw signal.reason;
  let proxy = "";
  const first = String(route).split(";")[0].trim();
  if (first !== "DIRECT") {
    const match = /^(PROXY|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+(\[[0-9a-f:]+\]|[a-z0-9.-]+):(\d{1,5})$/i.exec(first);
    if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) throw Error("公开搜索的系统代理路线暂时不可用");
    proxy = `${match[1] === "HTTPS" ? "https" : match[1] === "PROXY" ? "http" : "socks5h"}://${match[2]}:${match[3]}`;
  }
  const marker = `\nCHATNPD_HTTP_${randomUUID()}:`;
  const args = ["-q", "--silent", "--show-error", "--max-time", "20", "--connect-timeout", "10", "--max-redirs", "0", "--max-filesize", String(maximum),
    "--compressed", "--proxy", proxy, "--header", "accept: text/html", "--user-agent", "Mozilla/5.0", "--write-out", marker + "%{http_code}", "--url", url.href];
  return new Promise((resolve, reject) => {
    let settled = false, size = 0; const parts = [];
    const child = spawn("/usr/bin/curl", args, { stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" }, windowsHide: true });
    const finish = (error, value) => { if (settled) return; settled = true; signal?.removeEventListener("abort", abort); clearTimeout(timer); error ? reject(error) : resolve(value); };
    const abort = () => { child.kill("SIGTERM"); finish(signal?.reason ?? Error("搜索已停止")); };
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish(Error("公开搜索传输超时")); }, 22000);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", chunk => { size += chunk.length; if (size > maximum + 128) { child.kill("SIGTERM"); finish(Error("搜索结果超过大小限制")); } else parts.push(chunk); });
    child.stderr.resume();
    child.on("error", () => finish(Error("公开搜索替代传输无法启动")));
    child.on("close", code => {
      if (settled) return;
      if (code !== 0) { finish(Error("公开搜索替代传输未完成")); return; }
      const buffer = Buffer.concat(parts), mark = Buffer.from(marker), offset = buffer.lastIndexOf(mark);
      const status = offset >= 0 ? Number(buffer.subarray(offset + mark.length).toString("ascii")) : 0;
      if (status < 200 || status > 599 || offset < 0) { finish(Error("公开搜索未返回有效HTTP状态")); return; }
      if (status >= 300 && status < 400) { finish(Error("公开搜索要求重定向，未自动读取目标")); return; }
      finish(null, new Response([204,205,304].includes(status) ? null : buffer.subarray(0, offset), { status, headers: { "content-type": "text/html; charset=UTF-8", "x-chatnpd-public-search-transport": "system-curl" } }));
    });
  });
}
module.exports = { fetchPublicSearch };
