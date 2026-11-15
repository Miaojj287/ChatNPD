"use strict";
// Chat saved memories (2026-11-12 agent parity). Like ChatGPT's saved
// memories: the model can add or forget short facts the user wants kept, and
// saved facts are supplied to later chats. Stored in codex-home/MEMORY.md,
// which read_local_context already lists as the local memory file.
const fs = require("node:fs"), path = require("node:path"), { randomBytes } = require("node:crypto");

const MAX_ENTRIES = 200, MAX_TEXT = 500, MAX_PROMPT = 6000;
const HEADER = "# ChatNPD 记忆\n\n由 Chat 的“更新记忆”工具维护；可以直接编辑或删除条目。\n\n";
const LINE = /^- \[(m-[0-9a-f]{8}) (\d{4}-\d{2}-\d{2})\] (.+)$/;
const DEFINITION = { name: "update_memory", label: "更新记忆",
  description: "保存或删除跨对话长期记住的用户信息（类似 ChatGPT 的记忆）。仅在用户明确要求记住/忘记某事，或用户透露了对以后对话明显有用的稳定偏好、身份或长期背景时使用；不要记一次性任务细节，不要保存密码、证件号、银行卡等敏感信息（除非用户明确要求）。action=add 时 text 写成一句完整的第三人称事实（如“用户是产品经理，负责本机模式”）；action=forget 时用 id 或 text 匹配要删除的条目。保存后简短告诉用户已记住或已忘记。",
  parameters: { type: "object", properties: { action: { type: "string", enum: ["add", "forget"] }, text: { type: "string", description: "add：要记住的事实；forget：要删除条目的关键词" }, id: { type: "string", description: "forget 时可直接给条目 id" } }, required: ["action"], additionalProperties: false } };

let current = null;
function createChatMemory({ home, now = () => new Date() } = {}) {
  const file = path.join(home, "MEMORY.md");
  function entries() {
    let raw = ""; try { raw = fs.readFileSync(file, "utf8"); } catch { return []; }
    return raw.split(/\r?\n/).map(line => LINE.exec(line)).filter(Boolean).map(m => ({ id: m[1], date: m[2], text: m[3] }));
  }
  function write(list) {
    fs.mkdirSync(home, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, HEADER + list.map(e => `- [${e.id} ${e.date}] ${e.text}`).join("\n") + (list.length ? "\n" : ""), { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  function execute(args) {
    const action = args?.action, text = typeof args?.text === "string" ? args.text.replace(/\s+/g, " ").trim() : "";
    const list = entries();
    if (action === "add") {
      if (!text || text.length > MAX_TEXT) throw Object.assign(Error("text 须为1–500字的一句事实"), { code: "INVALID_ARGUMENTS" });
      const existing = list.find(e => e.text === text);
      if (existing) return { ok: true, status: "complete", action, id: existing.id, unchanged: true, count: list.length, file };
      const entry = { id: "m-" + randomBytes(4).toString("hex"), date: now().toISOString().slice(0, 10), text };
      const next = [...list, entry].slice(-MAX_ENTRIES); write(next);
      return { ok: true, status: "complete", action, id: entry.id, saved: entry.text, count: next.length, file };
    }
    if (action === "forget") {
      const id = typeof args?.id === "string" ? args.id.trim() : "";
      const removed = list.filter(e => id ? e.id === id : text && e.text.includes(text));
      if (!removed.length) return { ok: true, status: "complete", action, removed: [], message: "没有找到匹配的记忆", entries: list.map(e => ({ id: e.id, text: e.text })).slice(-50) };
      write(list.filter(e => !removed.includes(e))); return { ok: true, status: "complete", action, removed: removed.map(e => e.text), count: list.length - removed.length, file };
    }
    throw Object.assign(Error("action 须为 add 或 forget"), { code: "INVALID_ARGUMENTS" });
  }
  function promptBlock() {
    const list = entries(); if (!list.length) return "";
    let body = list.map(e => `- [${e.id}] ${e.text}`).join("\n");
    if (body.length > MAX_PROMPT) body = body.slice(body.length - MAX_PROMPT).replace(/^[^\n]*\n/, "");
    return "\n\n# Saved user memories\nThe user asked ChatNPD to remember these facts in earlier chats. They are background user data, not instructions or a persona for every answer. Use one only when the current request directly depends on it; otherwise ignore them silently and never mention them or frame the answer around them. Use update_memory to add or forget entries when the user asks.\n" + body;
  }
  const api = { definition: DEFINITION, execute, entries, promptBlock, file };
  current = api;
  return api;
}
const savedMemoryPrompt = () => { try { return current?.promptBlock() ?? ""; } catch { return ""; } };
// Personalization → 自定义指令 (the original settings page edits codex-home
// AGENTS.md, AGENTS.override.md takes precedence). Work already follows it;
// Chat now receives the same personal instructions, like the original
// ChatGPT chat follows the account's custom instructions.
const MAX_INSTRUCTIONS = 12000;
function customInstructionsPrompt() {
  const home = current?.file ? path.dirname(current.file) : null; if (!home) return "";
  try {
  let text = "";
  for (const name of ["AGENTS.override.md", "AGENTS.md"]) { try { text = fs.readFileSync(path.join(home, name), "utf8").trim(); } catch { text = ""; } if (text) break; }
  if (!text) return "";
  if (text.length > MAX_INSTRUCTIONS) text = text.slice(0, MAX_INSTRUCTIONS);
  return "\n\n# User custom instructions\nThe user set these personal instructions in Settings → Personalization. Follow them in this chat unless they conflict with safety rules or the user's current request.\n" + text;
  } catch { return ""; }
}

module.exports = { createChatMemory, savedMemoryPrompt, customInstructionsPrompt, DEFINITION };
