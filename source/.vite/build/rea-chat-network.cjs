"use strict";

// Dedicated Chromium network session for known public information services and
// explicitly configured MCP requests. This never shares the user's browser
// partition or copies a proxy, cookie, OAuth or account credential.
const net = require("node:net");
const dns = require("node:dns").promises;
const { fetchPublicSearch } = require("./rea-chat-public-search-transport.cjs");
const { resolveSystemProxy } = require("./rea-system-proxy.cjs");
const PUBLIC_ORIGINS = new Set([
  "https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com",
  "https://stockanalysis.com", "https://api.nasdaq.com",
  "https://quote.cnbc.com", "https://www.google.com", "https://www.bing.com", "https://search.brave.com", "https://lite.duckduckgo.com", "https://dns.google",
]);
const fail=(code,message)=>Object.assign(new Error(message),{code});
function publicAddress(address) {
  if(net.isIPv4(address)){const [a,b]=address.split(".").map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19));}
  if(net.isIPv6(address)){const value=address.toLowerCase();if(value.startsWith("::ffff:")){const tail=value.slice(7);return net.isIPv4(tail)&&publicAddress(tail);}return !(value==="::"||value==="::1"||/^(?:fc|fd|fe8|fe9|fea|feb|ff)/.test(value)||value.startsWith("2001:db8:"));}
  return false;
}
function requestUrl(input, modelService = false) {
  if(typeof input!=="string"&&!(input instanceof URL))throw fail("RESEARCH_URL","联网工具请求须使用明确地址");
  let value;try{value=new URL(input);}catch{throw fail("RESEARCH_URL","联网工具请求地址无效");}
  if(!["https:","http:"].includes(value.protocol)||value.username||value.password||value.hash||
    !modelService&&value.protocol==="http:"&&!["localhost","127.0.0.1","[::1]"].includes(value.hostname))throw fail("RESEARCH_URL","联网工具仅使用 HTTPS 或明确配置的本机 HTTP 服务");
  return value;
}
function createChatNetwork({session:sessionApi,net:netApi,partition="chatnpd-readonly-research-v1"}={}) {
  if(!sessionApi)sessionApi=require("electron").session;
  if(typeof sessionApi.fromPartition!=="function"||typeof partition!=="string"||partition.startsWith("persist:")||!/^chatnpd-readonly-research[-\w]*$/.test(partition))throw fail("RESEARCH_SESSION","联网工具的独立网络会话不可用");
  const isolated=sessionApi.fromPartition(partition,{cache:false});
  if(typeof isolated.fetch!=="function")throw fail("RESEARCH_SESSION","当前 Electron 网络会话尚未提供 fetch");
  netApi ??= require("electron").net;
  const resolveProxy = href => resolveSystemProxy(isolated, href);
  isolated.setPermissionRequestHandler?.((contents,permission,callback)=>callback(false));
  isolated.setPermissionCheckHandler?.(()=>false);
  async function fetchConfigured(input,init={}) {
    const url=requestUrl(input);
    // Configured authentication headers are supplied explicitly by the owner.
    // Chromium credentials and cookies are omitted even for configured MCP.
    return isolated.fetch(url.href,{...init,credentials:"omit",bypassCustomProtocolHandlers:true,redirect:init.redirect??"error"});
  }
  async function fetchModelConfigured(input,init={}) {
    // Model authentication belongs to the selected explicit connection. Use
    // Chromium's current system proxy while omitting browser cookies; a failed
    // POST is reported once and never replayed through another transport.
    if (init.signal?.aborted) throw init.signal.reason ?? fail("ABORTED", "模型操作已停止");
    // Explicit model connections may use internal HTTP gateways. Other tool
    // requests continue to use the stricter requestUrl(input) policy.
    try {
      const url = requestUrl(input, true);
      const response = await isolated.fetch(url.href, {...init, credentials:"omit", bypassCustomProtocolHandlers:true, redirect:"error"});
      return require("./rea-chat-openai-compatible-protocol.cjs").modelResponseBody(response,init.signal);
    }
    catch (error) { throw require("./rea-chat-openai-compatible-protocol.cjs").modelNetworkFailure(error,init.signal); }
  }
  function publicRequest(url, { signal, headers, maximum = 8 * 1024 * 1024, truncate = false } = {}) {
    // session.fetch currently rejects manual redirects with "Redirect was
    // cancelled". ClientRequest exposes the redirect before following it, so
    // each public destination can be verified by our existing host checks.
    return new Promise((resolve, reject) => {
      let settled = false;
      const request = netApi.request({ url: url.href, method: "GET", session: isolated, redirect: "manual", useSessionCookies: false });
      const finish = (error, value) => { if (settled) return; settled = true; signal?.removeEventListener("abort", abort); error ? reject(error) : resolve(value); };
      const abort = () => { finish(signal?.reason ?? fail("ABORTED", "工具操作已停止")); request.abort(); };
      request.on("error", error => finish(signal?.aborted ? signal.reason ?? error : fail("WEB_NETWORK", "网页暂时无法连接")));
      request.on("login", (info, callback) => callback());
      request.on("redirect", (statusCode, method, redirectUrl, responseHeaders) => {
        const replyHeaders = new Headers();
        for (const [name, values] of Object.entries(responseHeaders ?? {})) for (const value of Array.isArray(values) ? values : [values]) replyHeaders.append(name, value);
        replyHeaders.set("location", redirectUrl);
        finish(null, new Response(null, { status: statusCode, headers: replyHeaders })); request.abort();
      });
      request.on("response", response => {
        const replyHeaders = new Headers();
        for (const [name, values] of Object.entries(response.headers ?? {})) for (const value of Array.isArray(values) ? values : [values]) replyHeaders.append(name, value);
        const transportEvidence=require("./rea-chat-web-response-evidence.cjs").captureWebResponseEvidence(response.headers,{transport:"isolated-chromium",status:response.statusCode});
        let size = 0; const chunks = [];
        response.on("data", chunk => {
          if (settled) return;
          size += chunk.length;
          if (size > maximum) {
            if (!truncate) { finish(fail("TOOL_RESULT_LIMIT", "联网结果超过大小限制")); request.abort(); return; }
            // Oversized marketing/retail HTML (4–5 MB of scripts and markup) is
            // kept up to the cap; the text extractor only needs the leading part.
            chunks.push(Buffer.from(chunk).subarray(0, Math.max(0, maximum - (size - chunk.length))));
            const received = new Response(Buffer.concat(chunks), { status: response.statusCode, headers: replyHeaders });
            received.webTransportEvidence = transportEvidence; received.webTruncated = true; finish(null, received); request.abort(); return;
          }
          chunks.push(Buffer.from(chunk));
        });
        response.on("error", () => finish(fail("WEB_BODY", "网页正文读取失败")));
        response.on("end", () => {const received=new Response([204,205,304].includes(response.statusCode)?null:Buffer.concat(chunks),{status:response.statusCode,headers:replyHeaders});received.webTransportEvidence=transportEvidence;finish(null,received);});
        response.on("aborted", () => finish(fail("WEB_BODY", "网页读取未完成")));
      });
      for (const [name, value] of new Headers(headers ?? {})) request.setHeader(name, value);
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener("abort", abort, { once: true }); request.end();
    });
  }
  async function publicFetch(input,init={}) {
    let url=requestUrl(input);
    if((init.method??"GET").toUpperCase()!=="GET")throw fail("RESEARCH_URL","公开信息请求只使用 GET");
    const headers=new Headers(init.headers??{});
    for(const name of ["cookie","cookie2","authorization","proxy-authorization","x-api-key","x-mcp-key"])headers.delete(name);
    for(let redirects=0;redirects<=3;redirects++) {
      if(!PUBLIC_ORIGINS.has(url.origin))throw fail("RESEARCH_ORIGIN","公开信息请求离开已登记的来源，未读取");
      if(init.signal?.aborted)throw init.signal.reason??fail("ABORTED","工具操作已停止");
      let addresses;try{addresses=await dns.lookup(url.hostname,{all:true,verbatim:true});}catch{throw fail("RESEARCH_DNS","公开信息服务域名暂时无法解析");}
      if(!addresses.length)throw fail("RESEARCH_PRIVATE_ADDRESS","公开信息服务没有可确认地址，未读取");
      if(addresses.some(item=>!publicAddress(item.address))){
        // Some user-controlled system proxies publish 198.18/15 fake DNS
        // addresses. Only these fixed public HTTPS origins may proceed through
        // a non-DIRECT system proxy; page reads verify public DNS first.
        const onlyProxyFake=addresses.every(item=>net.isIPv4(item.address)&&/^198\.(?:18|19)\./.test(item.address));
        let route="";if(onlyProxyFake)route=await resolveProxy(url.href);
        if(!onlyProxyFake||!/(?:^|;)\s*(?:PROXY|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+[^;]+/i.test(route))throw fail("RESEARCH_PRIVATE_ADDRESS","公开信息服务指向本机或私网，未读取");
      }
      let response=await publicRequest(url,{signal:init.signal,headers});
      if (response.status === 429 && url.origin === "https://search.brave.com" && process.platform === "darwin") {
        await response.body?.cancel?.().catch(() => {});
        response = await fetchPublicSearch(url, { signal: init.signal, resolveProxy });
        // Brave's per-address limit is short-lived (parallel searches in one
        // reply trip it); one delayed retry recovers most of them.
        if (response.status === 429) {
          await response.body?.cancel?.().catch(() => {});
          await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 2500); init.signal?.addEventListener?.("abort", () => { clearTimeout(timer); reject(init.signal.reason ?? fail("ABORTED", "工具操作已停止")); }, { once: true }); });
          response = await fetchPublicSearch(url, { signal: init.signal, resolveProxy });
        }
      }
      if(![301,302,303,307,308].includes(response.status))return response;
      const location=response.headers.get("location");await response.body?.cancel?.().catch(()=>{});
      if(!location||redirects===3)throw fail("RESEARCH_REDIRECT","公开信息服务重定向过多或目标无效");
      url=requestUrl(new URL(location,url).href);
    }
    throw fail("RESEARCH_REDIRECT","公开信息服务重定向未完成");
  }
  // Page reads use the same independent Chromium/system-proxy transport as
  // search. Verify fake-DNS hostnames through public DNS before the proxy read.
  async function validatePageHost(url, signal) {
    const { webUrl, publicAddress: isPublic } = require("./rea-chat-tools.cjs");
    webUrl(url.href);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true }).catch(() => { throw fail("WEB_DNS", "网页域名暂时无法解析"); });
    if (addresses.length && addresses.every(item => isPublic(item.address))) return;
    const fake = addresses.length && addresses.every(item => net.isIPv4(item.address) && /^198\.(?:18|19)\./.test(item.address));
    const route = fake ? await resolveProxy(url.href) : "";
    if (!fake || !/(?:^|;)\s*(?:PROXY|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+[^;]+/i.test(route)) throw fail("WEB_PRIVATE_ADDRESS", "网页域名指向本机或私网，未读取");
    const replies = await Promise.all(["A", "AAAA"].map(async type => {
      const response = await publicFetch(`https://dns.google/resolve?name=${encodeURIComponent(host)}&type=${type}`, { signal, headers: { accept: "application/dns-json" } });
      if (!response.ok) throw fail("WEB_DNS", "公开域名核验服务暂时不可用");
      const { responseText } = require("./rea-chat-tools.cjs");
      let data; try { data = JSON.parse(await responseText(response, 65536)); } catch { throw fail("WEB_DNS", "公开域名核验返回无效数据"); }
      if (data.Status !== 0) throw fail("WEB_DNS", "网页域名未通过公开DNS核验");
      return (data.Answer ?? []).filter(item => item.type === 1 || item.type === 28).map(item => item.data);
    }));
    const resolved = replies.flat();
    if (!resolved.length || resolved.some(address => !isPublic(address))) throw fail("WEB_PRIVATE_ADDRESS", "网页的公开DNS结果指向本机或私网，未读取");
  }
  async function readPublicPage(input, signal, maximum = 8 * 1024 * 1024) {
    const { webUrl } = require("./rea-chat-tools.cjs");
    let url = webUrl(String(input));
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (signal?.aborted) throw signal.reason;
      await validatePageHost(url, signal);
      const response = await publicRequest(url, { signal, maximum, truncate: true,
        headers: { accept: "text/html,application/xhtml+xml,text/plain,application/json,application/rss+xml,application/xml;q=0.8", "user-agent": "Mozilla/5.0", "cache-control":"no-cache" } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const next = response.headers.get("location"); await response.body?.cancel?.().catch(() => {});
        if (!next || redirects === 3) throw fail("WEB_REDIRECT", "网页重定向过多或目标无效");
        url = webUrl(new URL(next, url).href); continue;
      }
      if (!response.ok) { await response.body?.cancel?.().catch(() => {}); throw require("./rea-chat-page-reader-failure.cjs").webHttpFailure(response.status); }
      // Keep original bytes/declared charset. Chromium has already decompressed.
      let size = 0, truncated = response.webTruncated === true; const parts = [];
      try { for await (const chunk of response.body ?? []) { size += chunk.byteLength; if (size > maximum) { parts.push(Buffer.from(chunk).subarray(0, Math.max(0, maximum - (size - chunk.byteLength)))); truncated = true; break; } parts.push(Buffer.from(chunk)); } }
      catch (error) { if (signal?.aborted) throw signal.reason; if (error.code === "TOOL_RESULT_LIMIT") throw error; throw fail("WEB_BODY", "网页正文读取失败"); }
      return { url: url.href, contentType: response.headers.get("content-type") ?? "", bytes: Buffer.concat(parts), transportEvidence:response.webTransportEvidence, truncated,
        cacheRequest:{directive:"no-cache",originRevalidation:"not-established"} };
    }
    throw fail("WEB_REDIRECT", "网页重定向未完成");
  }
  return {
    fetch:fetchConfigured,
    fetchModel:fetchModelConfigured,
    publicFetch,
    readPublicPage,
    async diagnostics() {
      let proxyMode="unknown";
      try{const route=await resolveProxy("https://query1.finance.yahoo.com");proxyMode=/\b(?:SOCKS|SOCKS4|SOCKS5)\b/.test(route)?"system-socks":/\b(?:PROXY|HTTPS)\b/.test(route)?"system-proxy":route.trim()==="DIRECT"?"direct":"unknown";}catch{}
      return {networkStack:"chromium",dedicatedPartition:true,persistentPartition:false,cookies:"omitted",proxyMode,
        arbitraryPublicRead:"isolated Chromium; public host validation with public DNS verification for proxy fake DNS"};
    },
  };
}
module.exports={createChatNetwork,PUBLIC_ORIGINS};
