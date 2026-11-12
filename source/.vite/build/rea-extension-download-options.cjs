"use strict";

// Chromium 148 downloads.webidl / downloads_api.cc and net/http/http_util.cc.
// Electron 42.3 DownloadURL accepts a string map rather than Chrome's pair list.
const LIMITS = Object.freeze({ headers: 64, nameBytes: 256, valueBytes: 8192, totalHeaderBytes: 32768 });
const FORBIDDEN = new Set([
  "accept-charset", "accept-encoding", "access-control-request-headers",
  "access-control-request-method", "access-control-request-private-network",
  "connection", "content-length", "cookie", "cookie2", "date", "dnt",
  "expect", "host", "keep-alive", "origin", "referer", "set-cookie", "te",
  "trailer", "transfer-encoding", "upgrade", "user-agent", "via",
]);
const METHOD_HEADERS = new Set(["x-http-method", "x-http-method-override", "x-method-override"]);
const FORBIDDEN_METHODS = new Set(["connect", "trace", "track"]);
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const lowerAscii = value => value.replace(/[A-Z]/g, letter => letter.toLowerCase());

function relativeFilename(value) {
  if (value == null) return value;
  if (typeof value !== "string" || !value || value !== value.trim() || Buffer.byteLength(value) > 4096
    || /[\\:\x00-\x1f\x7f]/.test(value) || value.startsWith("/"))
    throw Error("Download filename must be a relative path within Downloads");
  const components = value.split("/");
  if (components.some(component => !component || component !== component.trim()
    || [".", ".."].includes(component) || Buffer.byteLength(component) > 255))
    throw Error("Download filename contains an invalid path component");
  return value;
}

// HttpUtil::ValuesIterator splits on commas outside double quoted strings and
// trims HTTP linear whitespace. Retain quotes; quoted method names are not an
// unquoted CONNECT/TRACE/TRACK token in the original safety check.
function commaValues(value) {
  const values = []; let start = 0, quoted = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (quoted && char === "\\") { index++; continue; }
    if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { values.push(value.slice(start, index)); start = index + 1; }
  }
  values.push(value.slice(start));
  return values.map(item => item.replace(/^[ \t]+|[ \t]+$/g, "")).filter(Boolean);
}

function headers(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > LIMITS.headers) throw Error("Download headers must be an array of at most 64 name/value pairs");
  const record = Object.create(null), seen = new Set(); let bytes = 0;
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw Error("Invalid download header");
    // This version's generated Chrome binding requires a string value.
    // Do not reinterpret binaryValue bytes through Electron's UTF-8 gin map.
    if (own(entry, "binaryValue")) throw Error("Download header binaryValue is not supported");
    if (Object.keys(entry).some(key => key !== "name" && key !== "value") || !own(entry, "name") || !own(entry, "value") || typeof entry.name !== "string" || typeof entry.value !== "string") throw Error("Download headers require string name and value");
    const name = entry.name, value = entry.value;
    if (!TOKEN.test(name) || Buffer.byteLength(name) > LIMITS.nameBytes) throw Error("Invalid download header name");
    const key = name.toLowerCase();
    if (key.startsWith("proxy-") || key.startsWith("sec-") || FORBIDDEN.has(key) || METHOD_HEADERS.has(key) && commaValues(value).some(method => FORBIDDEN_METHODS.has(lowerAscii(method)))) throw Error("Unsafe download request header");
    if (/[\0\r\n]/.test(value)) throw Error("Invalid download header value");
    const valueBytes = Buffer.byteLength(value);
    bytes += Buffer.byteLength(name) + valueBytes + 4;
    if (valueBytes > LIMITS.valueBytes || bytes > LIMITS.totalHeaderBytes) throw Error("Download headers exceed 8 KiB per value or 32 KiB total");
    // Chromium download_utils.cc AppendExtraHeaders uses SetHeaderIfMissing:
    // validate every input, then retain the first case-insensitive name.
    if (!seen.has(key)) { seen.add(key); record[name] = value; }
  }
  return seen.size ? record : undefined;
}

function options(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !["url", "filename", "saveAs", "conflictAction", "headers", "method", "body"].includes(key))) throw Error("Unsupported download options");
  const method = value.method === undefined ? "GET" : value.method;
  if (!["GET", "POST"].includes(method)) throw Error("Download method must be GET or POST");
  if (value.body !== undefined && (method !== "POST" || typeof value.body !== "string" || Buffer.byteLength(value.body, "utf8") > 1048576)) throw Error("Download body requires POST and a string of at most 1 MiB");
  if (typeof value.url !== "string" || value.url.length > 32768) throw Error("Invalid download URL");
  const url = new URL(value.url);
  if (url.protocol === "blob:") { require("./rea-extension-blob-url.cjs").extensionBlobUrl(value.url); if (method === "POST") throw Error("POST downloads require an HTTP or HTTPS file response"); }
  else if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error("Download URL must be HTTP, HTTPS or an extension blob URL without credentials");
  url.hash = "";
  relativeFilename(value.filename);
  if (value.saveAs != null && typeof value.saveAs !== "boolean") throw Error("Invalid download saveAs");
  if (value.conflictAction != null && !["uniquify", "overwrite", "prompt"].includes(value.conflictAction)) throw Error("Invalid download conflictAction");
  const requestHeaders = headers(value.headers);
  return { url: url.href, filename: value.filename, saveAs: value.saveAs === true,
    ...(method === "POST" ? { method, body: value.body ?? "" } : {}),
    ...(value.conflictAction ? { conflictAction: value.conflictAction } : {}), ...(requestHeaders ? { headers: requestHeaders } : {}) };
}

module.exports = { options, headers, relativeFilename, LIMITS };
