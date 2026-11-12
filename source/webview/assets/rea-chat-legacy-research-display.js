// Older replies stored local research-gate output: a fixed "not verified"
// notice, module/source/fact tables, and the model's own answer withheld in
// replyContent. Like the original Chat, show the model's answer and drop the
// appended local tables at display time; stored history is not rewritten.
const NOTICES = [
  "本次尚未取得足够相关且适用于请求时点的来源，当前或最新结论仍未核实。实际查询、已读正文及访问失败保留；不足范围见下方。",
  "报告中的实际原文、未知字段与条件推演分别保留；缺失来源仍未核实，没有用于补齐确定的当前或最新结论。",
  "部分要求的来源未能核验；报告只展示已读取原文中的内容，未核验部分已在各模块“待补充或待核实”中列出。",
];
const APPENDED = ["### 本次呈现与保留内容", "### 事实来源与发布顺序", "#### 查询来源与日期"];

export function withoutLegacyResearchTables(text) {
  if (typeof text !== "string" || !text) return text;
  let value = text;
  for (const notice of NOTICES) value = value.split(notice).join("");
  const cut = APPENDED.map(heading => value.indexOf(heading)).filter(index => index >= 0);
  if (cut.length) value = value.slice(0, Math.min(...cut));
  return value.replace(/\n{3,}/g, "\n\n").trim();
}

function withheldAnswer(message) {
  const rounds = message?.replyContent?.rounds;
  if (!Array.isArray(rounds)) return "";
  const round = [...rounds].reverse().find(row => row?.presentation === "withheld-unverified" && Array.isArray(row.items));
  if (!round) return "";
  const text = round.items.filter(item => item?.kind === "assistant-message")
    .flatMap(item => item.parts ?? []).filter(part => part?.kind === "text" && typeof part.text === "string").map(part => part.text).join("");
  // Native program fences in withheld text never ran; keep the prose only.
  return text.replace(/```chatnpd-native[\s\S]*?(?:```|$)/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function legacyResearchDisplayMessage(message) {
  if (!message || message.role !== "assistant" || message.status === "streaming") return message;
  const text = withoutLegacyResearchTables(message.text ?? "");
  const supplement = withoutLegacyResearchTables(message.presentationSupplement ?? "");
  if (text === (message.text ?? "").trim() && supplement === (message.presentationSupplement ?? "").trim()) return message;
  const shownText = text || withheldAnswer(message) || text;
  return { ...message, text: shownText, presentationSupplement: supplement };
}
