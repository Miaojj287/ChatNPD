"use strict";
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const {telegramMedia}=require("./rea-channel-telegram-media.cjs");
const invalid = () => Object.assign(Error("Telegram 消息文字或话题标识无效"), { code: "invalid_text", status: 400 });
const numberId = (value, negative = false) => Number.isSafeInteger(value) && value !== 0 && (negative || value > 0);
function text(value) {
  if (value == null) return "";
  if (typeof value !== "string" || value.includes("\0") || value.length > 24000) throw invalid();
  return value;
}
function hasBotMention(message, bot) {
  const username = typeof bot?.username === "string" ? bot.username.toLowerCase() : "";
  if (!numberId(bot?.id)) return false;
  if (message.reply_to_message?.from?.id === bot.id) return true;
  for (const entity of message.entities ?? []) {
    if (!object(entity) || !Number.isSafeInteger(entity.offset) || !Number.isSafeInteger(entity.length)
        || entity.offset < 0 || entity.length < 1 || entity.offset + entity.length > message.text.length) continue;
    // Telegram offsets are UTF-16 code units, matching JavaScript slice.
    const value = message.text.slice(entity.offset, entity.offset + entity.length).toLowerCase();
    if (entity.type === "mention" && username && value === "@" + username) return true;
    if (entity.type === "text_mention" && entity.user?.id === bot?.id) return true;
    if (entity.type === "bot_command" && username && /^\/[a-z0-9_]+@[a-z0-9_]+$/.test(value)
        && value.slice(value.lastIndexOf("@") + 1) === username) return true;
  }
  return false;
}
function normalizeTelegramMessage(message, bot) {
  if (!object(message) || !object(message.from) || message.from.is_bot || !object(message.chat)
      || !numberId(message.from.id) || !numberId(message.chat.id, true)
      || !numberId(message.message_id)) return null;
  const media=telegramMedia(message),messageBody=message.text??message.caption??"",entities=message.text!=null?message.entities:message.caption_entities;
  const body = text(messageBody).trim();
  if (!body&&!media.length) return null;
  message={...message,text:messageBody,entities};
  if (message.entities != null && !Array.isArray(message.entities)) throw invalid();
  const group = message.chat.type !== "private";
  const topic = group && message.message_thread_id != null ? message.message_thread_id : null;
  if (topic != null && !numberId(topic)) throw invalid();
  const chatId = String(message.chat.id);
  const quoted = object(message.quote) ? text(message.quote.text).trim()
    : object(message.reply_to_message) ? text(message.reply_to_message.text).trim() : "";
  const combined = quoted ? `【Telegram 引用文字】\n${quoted}\n【引用结束】\n${body}` : body;
  if (combined.length > 24000) throw invalid();
  const addressed = !quoted && !media.length && typeof bot?.username === "string"
    && hasBotMention(message, bot)
    && ["new", "stop"].find(command => body.toLowerCase() === "/" + command + "@" + bot.username.toLowerCase()
      && (command === "stop" || (message.entities ?? []).some(entity => object(entity)
        && entity.type === "bot_command" && Number.isSafeInteger(entity.offset) && Number.isSafeInteger(entity.length)
        && entity.offset >= 0 && entity.length > 0 && entity.offset + entity.length <= message.text.length
        && message.text.slice(entity.offset, entity.offset + entity.length).toLowerCase() === body.toLowerCase())));
  return {
    actorId: String(message.from.id), chatId,
    conversationId: topic == null ? chatId : chatId + ":topic:" + topic,
    messageId: chatId + ":" + message.message_id, text: combined, group,...media.length?{media}:{},
    mentioned: !group || hasBotMention(message, bot), replyTo: message.message_id,
    ...(addressed ? { controlCommand: addressed } : {}),
    ...(topic == null ? {} : { messageThreadId: topic }),
  };
}
module.exports = { normalizeTelegramMessage };
