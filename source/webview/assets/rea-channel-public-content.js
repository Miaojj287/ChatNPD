// Public channel content (QwenPaw channels "show tool calls" / "show thinking").
// The desktop returns the final answer plus classified tool and reasoning
// summaries; the channel service drops the tool/reasoning parts unless the
// channel owner turned them on, so nothing private leaves by default.
const LINE_LIMIT = 200, REASONING_LIMIT = 4000, TOOL_LINES = 30;
const clip = (value, limit) => { const text = String(value ?? "").replace(/\s+/g, " ").trim(); return text.length > limit ? text.slice(0, limit - 1) + "…" : text; };
const block = (title, lines) => {
  const shown = lines.slice(0, TOOL_LINES), rest = lines.length - shown.length;
  return title + "\n" + shown.map(line => "• " + line).join("\n") + (rest > 0 ? `\n• …另有 ${rest} 项` : "");
};
function reasoningBlock(parts) {
  const text = parts.map(part => String(part ?? "").replace(/^\*\*(.+?)\*\*$/gm, "$1").trim()).filter(Boolean).join("\n\n");
  return text ? "思考过程：\n" + (text.length > REASONING_LIMIT ? text.slice(0, REASONING_LIMIT - 1) + "…" : text) : "";
}
function workToolLine(item) {
  switch (item?.type) {
    case "commandExecution": return item.command ? `执行命令：${clip(item.command, LINE_LIMIT)}${item.exitCode != null && item.exitCode !== 0 ? `（退出码 ${item.exitCode}）` : ""}` : null;
    case "mcpToolCall": return item.server === "codex_app" && item.tool === "update_running_summary" ? null : `调用工具：${clip([item.server, item.tool].filter(Boolean).join(" / "), LINE_LIMIT)}${item.error?.message ? "（失败）" : ""}`;
    case "dynamicToolCall": return item.tool === "update_running_summary" ? null : `调用工具：${clip(item.tool, LINE_LIMIT)}`;
    case "webSearch": return item.query ? `搜索网页：${clip(item.query, LINE_LIMIT)}` : null;
    case "fileChange": { const paths = (item.changes ?? []).map(change => change?.path).filter(Boolean); return paths.length ? `修改文件：${clip(paths.join("、"), LINE_LIMIT)}` : null; }
    case "imageGeneration": return "生成图片";
    default: return null;
  }
}
function assemble(reasoning, tools, finalText) {
  const content = [];
  if (reasoning) content.push({ type: "reasoning", text: reasoning });
  if (tools.length) content.push({ type: "tool", text: block("工具调用：", tools) });
  content.push({ type: "final", text: typeof finalText === "string" ? finalText : "" });
  return content;
}
/** Work (Codex turn) items in their original order. */
export function workChannelContent(items, finalText) {
  const list = Array.isArray(items) ? items : [];
  const reasoning = reasoningBlock(list.filter(item => item?.type === "reasoning").flatMap(item => Array.isArray(item.summary) ? item.summary : []));
  const tools = list.map(workToolLine).filter(Boolean);
  return assemble(reasoning, tools, finalText);
}
/** ChatNPD Chat reply activity (`activity.tools`, `activity.reasoningSummary`). */
export function chatChannelContent(reply, finalText) {
  const activity = reply?.activity ?? {};
  const reasoning = reasoningBlock([typeof activity.reasoningSummary === "string" ? activity.reasoningSummary : ""]);
  const tools = (Array.isArray(activity.tools) ? activity.tools : []).filter(tool => typeof tool?.name === "string" && tool.name)
    .map(tool => `调用工具：${clip(tool.name, LINE_LIMIT)}${tool.status === "error" ? "（失败）" : ""}`);
  return assemble(reasoning, tools, finalText);
}
