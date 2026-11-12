// Some compatible providers sent their internal tool protocol as assistant
// text. Treat only a complete, standalone envelope as an incomplete response;
// leave stored text and every actual tool observation untouched.
export function isHistoricalDsmlEnvelope(message) {
  if (!message || message.role !== "assistant" || message.status === "streaming" || message.dynamicContent || message.researchViews?.length || typeof message.text !== "string") return false;
  const text = message.text.trim();
  return /^<｜｜DSML｜｜tool_calls>\s*<｜｜DSML｜｜invoke\s/.test(text)
    && /<｜｜DSML｜｜parameter\s+name=["']content["']\s/.test(text)
    && /<\/｜｜DSML｜｜invoke>\s*<\/｜｜DSML｜｜tool_calls>$/.test(text);
}
export const historicalDsmlNotice = "这条回复包含未正确完成的内部工具调用，交互内容没有生成。原始记录和已取得的来源仍保留；请重新生成，或尝试支持标准工具调用的模型。";
export function historicalDsmlSupplement(message) {
  const text = message?.presentationSupplement ?? "";
  return isHistoricalDsmlEnvelope(message) ? text.replaceAll("已有内容；交互状态见原呈现", "收到生成参数；交互组件未生成") : text;
}
