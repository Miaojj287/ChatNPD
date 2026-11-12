/** The original confirmation dialog resolves the formatted message string.
 * Keep its edited prompt and JSON context when adapting it to local sends. */
import { n as initializeFollowUp, r as parseFollowUp, t as formatFollowUp } from "./widget-follow-up-request-58c2e12d76a4.js";

const CONTEXT_SEPARATOR = "\n\nCurrent widget context (JSON):\n";
const MAX_MESSAGE_LENGTH = 1024 * 1024;

export function readConfirmedFollowUp(value, initialContext) {
  initializeFollowUp();
  let input;
  if (typeof value === "string") {
    if (!value.trim() || value.includes("\0") || value.length > MAX_MESSAGE_LENGTH) throw Error("已确认的后续消息无效或过长。");
    if (initialContext != null) {
      // The dialog always appends its current context after the prompt. JSON
      // string newlines are escaped, so the last separator is the suffix.
      const position = value.lastIndexOf(CONTEXT_SEPARATOR);
      if (position < 0) throw Error("已确认的控件状态缺失，消息未发送。");
      let context;
      try { context = JSON.parse(value.slice(position + CONTEXT_SEPARATOR.length)); }
      catch { throw Error("已确认的控件状态无效，消息未发送。"); }
      input = { prompt: value.slice(0, position), context };
    } else input = { prompt: value };
  } else input = value;
  const parsed = parseFollowUp(input);
  const messageText = formatFollowUp(parsed);
  if (messageText.includes("\0") || messageText.length > MAX_MESSAGE_LENGTH) throw Error("已确认的后续消息无效或过长。");
  if (typeof value === "string" && messageText !== value) throw Error("已确认的后续消息格式已改变，消息未发送。");
  return Object.freeze({ ...parsed, messageText });
}
