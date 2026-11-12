"use strict";
const { parse } = require("./rea-vendor-smol-toml.cjs");
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const fail = () => Object.assign(Error("插件配置的字段范围无法安全确定，原配置保留，请在MCP设置检查"), { code: "PLUGIN_CONFIG" });
const equalPath = (left, right) => left.length === right.length && left.every((part, index) => part === right[index]);
const prefixPath = (path, prefix) => path.length >= prefix.length && prefix.every((part, index) => part === path[index]);
const keyText = part => /^[A-Za-z0-9_-]+$/.test(part) ? part : JSON.stringify(part);

// Use the existing parser for key decoding. This preserves quoted names,
// escaped Unicode, literal dots and dotted keys without inventing key rules.
function decodeKey(text) {
  let value;
  try { value = parse(`${text} = true`); } catch { throw fail(); }
  const path = [];
  while (object(value)) {
    const keys = Object.keys(value); if (keys.length !== 1) throw fail();
    path.push(keys[0]); value = value[keys[0]];
  }
  if (value !== true || !path.length) throw fail();
  return path;
}
function lineEnd(text, start) { const end = text.indexOf("\n", start); return end < 0 ? text.length : end + 1; }
function equalsAt(text, start) {
  let quote = null;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (quote) { if (quote === '"' && char === "\\") index++; else if (char === quote) quote = null; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === "=") return index;
    else if (char === "\n" || char === "#") break;
  }
  throw fail();
}
function headerAt(text, start) {
  const array = text[start + 1] === "[", opening = array ? 2 : 1; let quote = null;
  for (let index = start + opening; index < text.length; index++) {
    const char = text[index];
    if (quote) { if (quote === '"' && char === "\\") index++; else if (char === quote) quote = null; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === "]" && (!array || text[index + 1] === "]")) {
      return { path: decodeKey(text.slice(start + opening, index).trim()), array,
        end: lineEnd(text, index + (array ? 2 : 1)) };
    } else if (char === "\n") break;
  }
  throw fail();
}
function valueRange(text, start) {
  let mode = null, arrays = 0, tables = 0, significant = start;
  for (let index = start; index < text.length;) {
    const char = text[index];
    if (mode === "basic" || mode === "literal") {
      if (mode === "basic" && char === "\\") index += 2;
      else { index++; if (char === (mode === "basic" ? '"' : "'")) mode = null; }
      significant = index; continue;
    }
    if (mode === "multi-basic" || mode === "multi-literal") {
      const quote = mode === "multi-basic" ? '"' : "'";
      if (mode === "multi-basic" && char === "\\") index += 2;
      else if (char === quote) {
        let end = index + 1; while (text[end] === quote) end++;
        if (end - index >= 3) mode = null;
        index = end;
      } else index++;
      significant = index; continue;
    }
    if (char === "#") {
      if (arrays === 0 && tables === 0) return { valueEnd: significant, end: lineEnd(text, index) };
      index = lineEnd(text, index); continue;
    }
    if (char === "\n" && arrays === 0 && tables === 0) return { valueEnd: significant, end: index + 1 };
    if (/[ \t\r\n]/.test(char)) { index++; continue; }
    if (char === '"' || char === "'") {
      const triple = text.slice(index, index + 3) === char.repeat(3);
      mode = triple ? char === '"' ? "multi-basic" : "multi-literal" : char === '"' ? "basic" : "literal";
      index += triple ? 3 : 1; significant = index; continue;
    }
    if (char === "[") arrays++; else if (char === "]") arrays--;
    else if (char === "{") tables++; else if (char === "}") tables--;
    if (arrays < 0 || tables < 0) throw fail();
    significant = ++index;
  }
  if (mode || arrays || tables || significant <= start) throw fail();
  return { valueEnd: significant, end: text.length };
}

// UTF-16 offsets are used only to slice the same unmodified JS text. Every
// original range outside a changed value stays byte-identical on serialization.
function scanTomlDocument(text) {
  if (typeof text !== "string") throw fail();
  let parsed; try { parsed = parse(text); } catch { throw fail(); }
  const headers = [], assignments = []; let context = [], contextArray = false, index = 0, lineStart = 0;
  while (index < text.length) {
    while (index < text.length && /[ \t\r\n]/.test(text[index])) { if (text[index++] === "\n") lineStart = index; }
    if (index >= text.length) break;
    if (text[index] === "#") { index = lineEnd(text, index); lineStart = index; continue; }
    if (text[index] === "[") {
      const header = headerAt(text, index); context = header.path; contextArray = header.array;
      headers.push({ ...header, start: lineStart }); index = header.end; lineStart = index; continue;
    }
    const equals = equalsAt(text, index), key = decodeKey(text.slice(index, equals).trim());
    let valueStart = equals + 1; while (/[ \t\r]/.test(text[valueStart] ?? "")) valueStart++;
    const value = valueRange(text, valueStart);
    assignments.push({ path: [...context, ...key], context: [...context], array: contextArray,
      start: lineStart, keyStart: index, equals, valueStart, ...value });
    index = value.end; lineStart = index;
  }
  return { parsed, headers, assignments };
}

function rewriteServerFields(text, name, replacements) {
  const scan = scanTomlDocument(text), prefix = ["mcp_servers", name];
  const servers = scan.parsed.mcp_servers;
  if (!object(servers) || !Object.hasOwn(servers, name) || !object(servers[name])) throw fail();
  const server = servers[name], edits = [], missing = [], expected = new Map();
  for (const [field, value] of Object.entries(replacements)) {
    if (!/^[A-Za-z0-9_-]+$/.test(field) || typeof value !== "string") throw fail();
    let decoded; try { decoded = parse(`${field} = ${value}`)[field]; } catch { throw fail(); }
    expected.set(field, decoded);
    // Preserve even a multiline value's original formatting on a semantic no-op.
    if (Object.hasOwn(server, field) && JSON.stringify(server[field]) === JSON.stringify(decoded)) continue;
    const fields = scan.assignments.filter(row => !row.array && equalPath(row.path, [...prefix, field]));
    if (fields.length > 1) throw fail();
    if (fields.length === 1) edits.push({ start: fields[0].valueStart, end: fields[0].valueEnd, text: value });
    else missing.push({ field, value });
  }
  if (missing.length) {
    // An inline server object has no separate field range here. Keep it intact;
    // the existing native MCP editor can manage that form without guessed edits.
    if (scan.assignments.some(row => equalPath(row.path, prefix))) throw fail();
    const direct = scan.headers.find(row => !row.array && equalPath(row.path, prefix));
    const relative = scan.assignments.find(row => !row.array && prefixPath(row.path, prefix) && row.path.length > prefix.length
      && row.context.length <= prefix.length && prefixPath(prefix, row.context));
    const anchor = direct ?? relative, at = anchor?.end ?? text.length;
    const newline = text.slice(Math.max(0, at - 2), at) === "\r\n" ? "\r\n" : text.includes("\r\n") ? "\r\n" : "\n";
    const context = direct ? prefix : relative ? relative.context : prefix;
    const prelude = !anchor ? `[${prefix.map(keyText).join(".")}]${newline}` : "";
    const addition = missing.map(({ field, value }) => `${[...prefix, field].slice(context.length).map(keyText).join(".")} = ${value}${newline}`).join("");
    edits.push({ start: at, end: at, text: `${at && text[at - 1] !== "\n" ? newline : ""}${prelude}${addition}` });
  }
  let next = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
  let after; try { after = parse(next).mcp_servers?.[name]; } catch { throw fail(); }
  if (!object(after) || [...expected].some(([field, value]) => JSON.stringify(after[field]) !== JSON.stringify(value))) throw fail();
  return next;
}

module.exports = { scanTomlDocument, rewriteServerFields };
