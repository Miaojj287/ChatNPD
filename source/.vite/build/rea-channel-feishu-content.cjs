"use strict";
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const fail = message => Object.assign(Error(message), { code: "invalid_text", status: 400 });
const id = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
const textTags = new Set(["text", "plain_text", "md", "lark_md", "markdown", "code_block"]);
const childKeys = ["elements", "columns", "body", "content", "actions"];
const {feishuMedia,validateFeishuMedia}=require("./rea-channel-feishu-media.cjs");
function string(value) {
  if (value == null) return "";
  if (typeof value !== "string" || value.includes("\0") || value.length > 24000) throw fail("飞书消息文字格式无效或超过频道上限");
  return value;
}
function readContent(raw) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 1024 * 1024) throw fail("飞书消息内容格式无效或过大");
  let data; try { data = JSON.parse(raw); } catch { throw fail("飞书消息内容不是有效 JSON"); }
  if (!object(data)) throw fail("飞书消息内容格式无效");
  return data;
}
function localizedPost(data) {
  if (Array.isArray(data.content)) return data;
  const locales = ["zh_cn", "en_us", ...Object.keys(data).sort()];
  for (const locale of locales) if (object(data[locale]) && Array.isArray(data[locale].content)) return data[locale];
  throw fail("飞书富文本没有有效的正文结构");
}
function normalizeFeishuMessage(value, botOpenId) {
  if (value?.header?.event_type !== "im.message.receive_v1" || value?.event?.sender?.sender_type !== "user") return null;
  const message = value.event.message, sender = value.event.sender;
  if (!message || !["text", "post", "image", "file"].includes(message.message_type)) return null;
  const actorId = sender.sender_id?.open_id;
  if (!id(actorId) || !id(message.chat_id) || !id(message.message_id) || message.thread_id != null && message.thread_id !== "" && !id(message.thread_id)) throw fail("飞书消息的发送者或会话标识无效");
  if(message.parent_id!=null&&message.parent_id!==""&&!id(message.parent_id))throw fail("飞书引用消息标识无效");
  const {text,mentionIds,media}=readFeishuMessageBody(message,botOpenId);if(!text&&!media.length&&!message.parent_id)return null;
  return { actorId, conversationId: message.thread_id ? message.chat_id + ":" + message.thread_id : message.chat_id,
    messageId: message.message_id, text,...media.length?{media}:{}, group: message.chat_type === "group", mentioned: mentionIds.includes(botOpenId),
    mentionIds, replyTo: message.message_id, chatId:message.chat_id,
    ...(message.parent_id?{parentId:message.parent_id}: {}) };
}
function readFeishuMessageBody(message,botOpenId) {
  if(!message||!["text","post","image","file"].includes(message.message_type))return {text:"",mentionIds:[],media:[]};
  if (message.mentions != null && !Array.isArray(message.mentions)) throw fail("飞书消息提及格式无效");
  const mentions = message.mentions ?? [], mentionIds = new Set();
  for(const mention of mentions)if(id(mention?.id?.open_id))mentionIds.add(mention.id.open_id);
  const resolved = text => {
    for (const mention of mentions) {
      const openId = mention?.id?.open_id;
      if (!id(openId)) continue;
      mentionIds.add(openId);
      if (typeof mention.key !== "string" || !mention.key) continue;
      const label = typeof mention.name === "string" ? string(mention.name).trim() : "";
      text = text.replaceAll(mention.key, openId === botOpenId ? "" : label ? "@" + label : mention.key);
    }
    return text;
  };
  const data = readContent(message.content), lines = [], omitted = new Set(),media=[];
  const addMedia=(kind,key,name)=>{if(key==null||key===""){omitted.add(kind==="image"?"图片（缺少资源标识）":"文件（缺少资源标识）");return;}media.push(feishuMedia({messageId:message.message_id,chatId:message.chat_id,key,kind,name}));validateFeishuMedia(media);};
  let nodeCount = 0;
  const rich = (node, depth = 0) => {
    if (++nodeCount > 10000 || depth > 12) throw fail("飞书富文本结构超过处理范围");
    if (Array.isArray(node)) return node.map(item => rich(item, depth + 1)).filter(Boolean).join("");
    if (!object(node)) throw fail("飞书富文本元素格式无效");
    let output = "";
    if (textTags.has(node.tag)) {
      const content = node.text ?? node.content;
      output = resolved(string(object(content) ? content.content ?? content.text : content));
    } else if (node.tag === "a") {
      const label = resolved(string(node.text)), href = string(node.href);
      output = href ? label && label !== href ? `${label}（${href}）` : href : label;
    } else if (node.tag === "at") {
      const targetId = node.user_id;
      if (id(targetId)) mentionIds.add(targetId);
      const mention = mentions.find(item => item?.id?.open_id === targetId);
      const label = string(node.user_name ?? mention?.name).trim();
      output = targetId === botOpenId ? "" : label ? "@" + label : id(targetId) ? "@" + targetId : "";
    } else if (node.tag === "hr") output = "\n";
    else if (node.tag === "img") addMedia("image",node.image_key);
    else if (node.tag === "media") addMedia("file",node.file_key,node.file_name);
    else if (node.tag != null && !["div", "column", "column_set"].includes(node.tag)) omitted.add("其它元素");
    for (const key of childKeys) {
      if (Array.isArray(node[key])) output += rich(node[key], depth + 1);
    }
    return output;
  };
  if (message.message_type === "text") lines.push(resolved(string(data.text)));
  else if(message.message_type==="image")addMedia("image",data.image_key);
  else if(message.message_type==="file")addMedia("file",data.file_key,data.file_name);
  else {
    const post = localizedPost(data);
    const title = string(post.title).trim(); if (title) lines.push(resolved(title));
    for (const row of post.content) { if (!Array.isArray(row)) throw fail("飞书富文本段落格式无效"); lines.push(rich(row)); }
  }
  let text = lines.join("\n").trim();
  if (omitted.size) text += `\n【飞书消息中另有${[...omitted].join("、")}，内容尚未读取】`;
  if (text.length > 24000) throw fail("飞书消息文字超过频道上限");
  return {text,mentionIds:[...mentionIds],media};
}
module.exports = { normalizeFeishuMessage,readFeishuMessageBody };
