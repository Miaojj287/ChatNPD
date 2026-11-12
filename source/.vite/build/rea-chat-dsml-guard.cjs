"use strict";
// Internal tool markup returned as ordinary text is not an authenticated tool
// call. Hold possible prefixes across chunks; never execute or publish it.
// Literal examples inside fenced Markdown remain normal user-visible text.
// The encoder's invoke/parameter and closing tags can arrive without the
// tool_calls opener. Recognize the DSML namespace itself, while preserving
// fenced/inline examples. These answer-text bytes never become a tool ID.
const OPENERS = ["<｜｜DSML｜｜", "<｜DSML｜", "<|DSML|", "</｜｜DSML｜｜", "</｜DSML｜", "</|DSML|"];
function malformed() { return Object.assign(new Error("模型把内部工具调用作为正文返回，未执行这些调用；已保留收到的内容与查询结果，请重试或更换模型"), { code: "MALFORMED_TOOL_TRANSPORT", transportEvidence: { channel: "assistant-content", kind: "internal-tool-markup", structuredCallAccepted: false } }); }
function createDsmlGuard(enabled) {
  let pending = "", delimiter = 0, ticks = 0;
  // Delay deciding a backtick run until its next character, allowing inline
  // and fenced code delimiters to be split across arbitrary network chunks.
  function settle(state) {
    if (state.count) {
      if (!state.delimiter) state.delimiter = state.count;
      else if (state.count >= state.delimiter) state.delimiter = 0;
      state.count = 0;
    }
    return state;
  }
  function scan(text, initialDelimiter = delimiter, initialTicks = ticks) {
    const state = { delimiter: initialDelimiter, count: initialTicks };
    for (const c of text) {
      if (c === '`') state.count++;
      else settle(state);
    }
    return state;
  }
  function insideAtNext(text) { return settle(scan(text)).delimiter !== 0; }
  function publish(value) { const state = scan(value); delimiter = state.delimiter; ticks = state.count; return value; }
  return {
    push(delta) {
      if (!enabled) return delta;
      const value = pending + delta; pending = "";
      let found = -1;
      for (const opener of OPENERS) {
        let from = 0, index;
        while ((index = value.indexOf(opener, from)) >= 0) {
          if (!insideAtNext(value.slice(0, index)) && (found < 0 || index < found)) found = index;
          from = index + opener.length;
        }
      }
      if (found >= 0) throw Object.assign(malformed(), { safePrefix: value.slice(0, found) });
      let held = 0;
      for (const opener of OPENERS) for (let n = 1; n < opener.length && n <= value.length; n++)
        if (value.endsWith(opener.slice(0, n)) && !insideAtNext(value.slice(0, -n))) held = Math.max(held, n);
      if (held) pending = value.slice(-held);
      return publish(held ? value.slice(0, -held) : value);
    },
    finish() {
      const value = pending; pending = "";
      if (enabled && !insideAtNext("") && (/DSML/i.test(value) || value.startsWith("<｜") || value.startsWith("<|D"))) throw malformed();
      return publish(value);
    },
  };
}
module.exports = { createDsmlGuard };
