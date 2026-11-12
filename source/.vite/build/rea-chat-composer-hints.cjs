"use strict";
// Original ChatGPT composer system hints (2026-11-12): "Web search" (search)
// and "Create image" (picture_v2) chips force that tool for one message. The
// hint is stored on the user message and only the model-facing copy gets the
// instruction, so the visible message text stays unchanged.
const HINTS = new Set(["search", "picture_v2"]);
const DIRECTIVES = {
  search: "（用户在输入框选择了“网页搜索”：本条请先用 web_search 联网搜索，并基于实际读取到的来源作答。）",
  picture_v2: "（用户在输入框选择了“创建图片”：本条请调用图片生成工具（generate_image 或可用的 image_generation）按这条消息生成图片，不要只用文字描述。）",
};
function checkedSystemHint(value) {
  if (value == null) return null;
  if (!HINTS.has(value)) throw Error("输入框工具选项无效");
  return value;
}
function systemHintHistory(messages) {
  const index = messages.findLastIndex(message => message?.role === "user");
  const hint = index < 0 ? null : messages[index].systemHint;
  if (!HINTS.has(hint) || typeof messages[index].text !== "string") return messages;
  const copy = messages.slice(); copy[index] = { ...messages[index], text: `${messages[index].text}\n\n${DIRECTIVES[hint]}` };
  return copy;
}
module.exports = { checkedSystemHint, systemHintHistory, DIRECTIVES };
