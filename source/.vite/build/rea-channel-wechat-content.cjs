"use strict";

// Read only text carried by iLink itself. RefMessage.message_item and
// VoiceItem.text follow the Tencent types; nested ASR text follows QwenPaw.
// Quoted text is input material, with no additional tool authority.
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const invalid = () => Object.assign(Error("微信消息文字格式无效或超过频道上限"), { code: "invalid_text", status: 400 });
function text(value) {
  if (value == null) return "";
  if (typeof value !== "string" || value.includes("\0") || value.length > 24000) throw invalid();
  return value.trim();
}
function transcription(item) {
  if (!object(item?.voice_item)) return "";
  return (object(item.voice_item.text_item) ? text(item.voice_item.text_item.text) : "") || text(item.voice_item.text);
}
function quote(ref) {
  if (!object(ref)) return "";
  const item = ref.message_item;
  if (object(item) && item.type === 1) {
    const value = text(item.text_item?.text);
    return value ? `【微信引用原文】\n${value}\n【引用结束】` : "";
  }
  if (object(item) && item.type === 3) {
    const value = transcription(item);
    return value ? `【微信引用语音的转写】\n${value}\n【引用结束】` : "";
  }
  if (object(item) && [2,4].includes(item.type)) {
    const attachment=item.type===2?item.image_item:item.file_item;
    const readable=object(attachment?.media)&&(attachment.media.encrypt_query_param||attachment.media.full_url)&&(item.type===2&&attachment.aeskey||attachment.media.aes_key);
    return readable?(item.type===2?"【微信引用图片】":"【微信引用文件】"):(item.type===2?"【微信引用图片未读取：缺少下载或解密信息】":"【微信引用文件未读取：缺少下载或解密信息】");
  }
  // Some clients supply a summary and server ID without the original body.
  // The summary is explicitly labelled; IDs are never guessed into content.
  if (item == null) {
    const summary = text(ref.title);
    return summary ? `【微信引用摘要，非完整原文】\n${summary}\n【引用结束】` : "";
  }
  return "";
}
function readWechatMessageText(message) {
  if (!object(message) || message.message_type !== 1 || message.group_id != null && message.group_id !== "") return null;
  if (message.item_list == null) return null;
  if (!Array.isArray(message.item_list)) throw invalid();
  const parts = [];
  for (const item of message.item_list) {
    if (!object(item)) throw invalid();
    const reference = quote(item.ref_msg);
    if (reference) parts.push(reference);
    const value = item.type === 1 ? text(item.text_item?.text) : item.type === 3 ? transcription(item) : "";
    if (value) parts.push(value);
    if ([2,4].includes(item.type)) {
      const attachment=item.type===2?item.image_item:item.file_item;
      if(!object(attachment?.media)||!attachment.media.encrypt_query_param&&!attachment.media.full_url||!(item.type===2&&attachment.aeskey||attachment.media.aes_key))parts.push(item.type===2?"【微信图片未读取：缺少下载或解密信息】":"【微信文件未读取：缺少下载或解密信息】");
    }
    if(item.type===3&&!value)parts.push("【微信语音未读取：平台未提供转写文字】");
    if(item.type===5)parts.push("【微信视频尚未读取】");
  }
  const result = parts.join("\n");
  if (result.length > 24000) throw invalid();
  return result || null;
}
module.exports = { readWechatMessageText };
