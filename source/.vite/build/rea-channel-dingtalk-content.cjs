"use strict";
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const invalid=message=>Object.assign(Error(message),{code:"invalid_text",status:400});
const identifier=value=>typeof value==="string"&&value.trim()&&value.length<=256&&!/[\x00-\x1f\x7f]/.test(value);
const {collectDingTalkMedia}=require("./rea-channel-dingtalk-media.cjs");
function text(value) {
  if(value==null)return "";
  if(typeof value!=="string"||value.includes("\0")||value.length>24000)throw invalid("钉钉消息文字格式无效或超过频道上限");
  return value;
}
function body(type,content) {
  if(type==="text")return {text:text(typeof content==="string"?content:content?.content??content?.text),omitted:false};
  if(["audio","voice"].includes(type))return {text:object(content)?text(content.recognition):"",omitted:!content?.recognition,voice:true};
  if(["picture","image","file"].includes(type))return {text:"",omitted:false};
  if(type!=="richtext")return {text:"",omitted:true};
  if(!object(content))throw invalid("钉钉富文本内容格式无效");
  const items=content.richText??content.rich_text;
  if(!Array.isArray(items)||items.length>1000)throw invalid("钉钉富文本元素格式无效或过多");
  const parts=[];let omitted=false;
  for(const item of items){
    if(!object(item))throw invalid("钉钉富文本元素格式无效");
    const value=item.text??item.content;
    if(value!=null)parts.push(text(value));
    const kind=String(item.type??item.msgType??"").toLowerCase();
    const readable=["picture","image","file"].includes(kind)&&(item.downloadCode||item.download_code||item.pictureDownloadCode||item.picture_download_code)||item.pictureDownloadCode||item.picture_download_code;
    if(!readable&&(item.downloadCode||item.download_code||["picture","image","file","video","voice","audio"].includes(kind)||value==null))omitted=true;
  }
  const output=parts.join("");if(output.length>24000)throw invalid("钉钉富文本文字超过频道上限");
  return {text:output,omitted};
}
function normalizeDingTalkMessage(value) {
  if(!object(value)||value.isBot===true||value.is_bot===true)return null;
  const kind=typeof value.msgtype==="string"?value.msgtype.toLowerCase():"";
  if(!["text","richtext","audio","voice","picture","image","file","video"].includes(kind))return null;
  const actorId=value.senderStaffId||value.senderId,conversationId=value.conversationId,messageId=value.msgId;
  if(![actorId,conversationId,messageId].every(identifier))throw invalid("钉钉消息的发送者或会话标识无效");
  if(!["1","2",1,2].includes(value.conversationType))throw invalid("钉钉消息会话类型无效");
  if(value.text!=null&&!object(value.text))throw invalid("钉钉消息文字结构无效");
  const primary=body(kind,kind==="text"?value.text:value.content),attachments=collectDingTalkMedia(kind,value.content,value.robotCode??value.robot_code);
  let current=primary.text;
  // Some rich callbacks expose only a placeholder in top-level text.
  // Prefer actual rich text; otherwise retain an accompanying real question.
  if(!current.trim()&&kind==="richtext"){
    const fallback=text(value.text?.content);
    if(!["\\n","//n"].includes(fallback.trim()))current=fallback;
  }
  if(!current.trim()&&!attachments.media.length&&value.text?.isReplyMsg!==true){if(primary.voice)return {...identity(value,actorId,conversationId,messageId),text:"【钉钉语音未读取：没有平台转写文字】"};if(!primary.omitted&&!attachments.unread)return null;current="【钉钉附件或其它内容尚未读取：缺少可用信息】";}
  if(primary.voice)current="【钉钉已有语音转写】\n"+current;
  if(primary.omitted||attachments.unread)current+="\n【钉钉消息另有图片、文件或其它内容，尚未读取】";
  if(value.text?.isReplyMsg===true){
    const quoted=value.text.repliedMsg;
    let quote="【引用消息原文未提供，尚未读取】";
    if(object(quoted)&&quoted.content!=null){
      const quotedType=typeof quoted.msgType==="string"?quoted.msgType.toLowerCase():"";
      const parsed=body(quotedType,quoted.content),quotedMedia=collectDingTalkMedia(quotedType,quoted.content,value.robotCode??value.robot_code,"quote");
      attachments.media.push(...quotedMedia.media);attachments.downloads.push(...quotedMedia.downloads);
      if(parsed.text.trim()||quotedMedia.media.length)quote="【钉钉引用原文，仅作为提问资料】\n"+(parsed.voice?"【已有语音转写】\n":"")+parsed.text+(quotedMedia.media.length?"\n【附带引用附件】":"")+(parsed.omitted||quotedMedia.unread?"\n【引用中另有图片、文件或其它内容，尚未读取】":"")+"\n【引用原文结束】";
    }
    current=quote+"\n\n"+current;
  }
  current=current.trim();if(current.length>24000)throw invalid("钉钉提问与引用合计超过频道上限");
  if(attachments.media.filter(x=>x.kind==="image").length>4||attachments.media.filter(x=>x.kind==="file").length>4)throw invalid("每条钉钉消息与引用合计最多4张图片和4个文件");
  return {...identity(value,actorId,conversationId,messageId),text:current,...attachments.media.length?{media:attachments.media,dingtalkMedia:attachments.downloads}:{}};
}
function identity(value,actorId,conversationId,messageId){return {actorId:actorId.trim(),conversationId:conversationId.trim(),messageId:messageId.trim(),group:String(value.conversationType)==="2",mentioned:value.isInAtList===true,webhook:value.sessionWebhook,webhookExpiresAt:value.sessionWebhookExpiredTime};}
module.exports={normalizeDingTalkMessage};
