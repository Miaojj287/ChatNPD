"use strict";
const validId=value=>typeof value==="string"&&/^[A-Z0-9]{2,64}$/.test(value);
const validTs=value=>typeof value==="string"&&/^\d{1,16}\.\d{1,12}$/.test(value);
const decode=value=>String(value??"").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
function richText(blocks){
  let visited=0;
  function walk(value,depth=0){
    if(depth>12||++visited>3000)return "";
    if(Array.isArray(value))return value.map(v=>walk(v,depth+1)).join("");
    if(!value||typeof value!=="object")return "";
    if(value.type==="text")return decode(value.text);
    if(value.type==="link")return (value.text?decode(value.text)+" (":"")+String(value.url??"")+(value.text?")":"");
    if(value.type==="user"&&validId(value.user_id))return "<@"+value.user_id+">";
    if(value.type==="channel"&&validId(value.channel_id))return "<#"+value.channel_id+">";
    if(value.type==="emoji")return ":"+String(value.name??"")+":";
    if(value.type==="section")return decode(value.text?.text)+"\n";
    if(value.type==="rich_text_section")return walk(value.elements,depth+1)+"\n";
    if(value.type==="rich_text_preformatted")return "```\n"+walk(value.elements,depth+1).trim()+"\n```\n";
    if(value.type==="rich_text_quote")return walk(value.elements,depth+1).trim().split("\n").map(line=>"> "+line).join("\n")+"\n";
    if(value.type==="rich_text_list")return (value.elements??[]).map((v,i)=>(value.style==="ordered"?(i+1)+". ":"• ")+walk(v,depth+1).trim()).join("\n")+"\n";
    if(value.type==="rich_text")return walk(value.elements,depth+1);
    return "";
  }
  return walk(blocks).trim();
}
function normalizeSlackMessage(payload,{botId,teamId}){
  const event=payload?.event;
  if(!event||!["message","app_mention"].includes(event.type)||event.bot_id||event.user===botId
    ||event.subtype&&!['file_share','thread_broadcast'].includes(event.subtype))return null;
  if(!validId(event.channel)||!validId(event.user)||!validTs(event.ts)||!validId(teamId))
    throw Object.assign(Error("Slack 消息标识无效"),{status:400});
  if(payload.team_id&&payload.team_id!==teamId)throw Object.assign(Error("Slack 消息不属于当前工作区"),{status:403});
  if(event.thread_ts&&!validTs(event.thread_ts))throw Object.assign(Error("Slack 话题标识无效"),{status:400});
  const raw=typeof event.text==="string"?event.text:"";
  const mentioned=raw.includes("<@"+botId+">")||richText(event.blocks).includes("<@"+botId+">");
  let text=richText(event.blocks)||decode(raw);
  text=text.replace(/^<@([A-Z0-9]+)>\s*/, (match,id)=>id===botId?"":match).trim();
  const files=event.files??[];
  if(!Array.isArray(files)||files.length>8)throw Object.assign(Error("Slack 每条消息最多4张图片和4个文件"),{status:400});
  const unsupported=files.filter(file=>file?.is_external===true||file?.filetype==="remote"
    ||typeof file?.mode==="string"&&file.mode!=="hosted"||/^(audio|video)\//i.test(file?.mimetype??"")
    ||typeof file?.mimetype==="string"&&file.mimetype.startsWith("image/")&&!/^image\/(png|jpeg|gif|webp)$/i.test(file.mimetype));
  const media=require("./rea-channel-slack-media.cjs").slackMedia({...event,files:files.filter(file=>!unsupported.includes(file))},{teamId});
  if(unsupported.length&&text)text+="\n\n["+unsupported.length+" 个 Slack 远程文件、音视频或未支持图片未读取。]";
  if(!text&&!media.length)return files.length?{unsupportedContent:true,actorId:event.user,group:!event.channel.startsWith("D"),mentioned}:null;
  if(text.length>24000||text.includes("\0"))throw Object.assign(Error("Slack 文字超过当前输入限制"),{status:400});
  return {messageId:teamId+":"+event.channel+":"+event.ts,actorId:event.user,
    conversationId:teamId+":"+event.channel+(event.thread_ts?":"+event.thread_ts:""),
    channelId:event.channel,teamId,threadTs:event.thread_ts||event.ts,replyTo:event.ts,text,media,
    group:!event.channel.startsWith("D"),mentioned};
}
module.exports={normalizeSlackMessage,richText,validId,validTs};
