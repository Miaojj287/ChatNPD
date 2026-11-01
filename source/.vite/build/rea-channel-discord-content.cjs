"use strict";
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const snowflake=value=>typeof value==="string"&&/^[1-9]\d{0,19}$/.test(value);
const invalid=()=>Object.assign(Error("Discord 消息或引用格式无效"),{code:"invalid_text",status:400});
const {discordMedia}=require("./rea-channel-discord-media.cjs");
function text(value){if(value==null)return "";if(typeof value!=="string"||value.length>24000||value.includes("\0"))throw invalid();return value;}
function parts(message,bot){
  let value=text(message.content);const mentions=message.mentions??[];
  if(!Array.isArray(mentions)||mentions.length>1000)throw invalid();
  for(const user of mentions){
    if(!object(user)||!snowflake(user.id))throw invalid();
    const label=text(user.global_name??user.username).trim();
    const replacement=user.id===bot.id?"":label?"@"+label:null;
    if(replacement!=null)value=value.replaceAll(`<@${user.id}>`,replacement).replaceAll(`<@!${user.id}>`,replacement);
  }
  let omitted=false;
  for(const key of ["embeds","components","message_snapshots"]){
    if(message[key]!=null&&!Array.isArray(message[key]))throw invalid();
    if(message[key]?.length)omitted=true;
  }
  return {text:value.trim(),omitted,media:discordMedia(message),mentioned:mentions.some(user=>user.id===bot.id)};
}
function normalizeDiscordMessage(message,bot){
  if(!object(message)||!object(message.author)||message.author.bot||message.webhook_id)return null;
  if(!object(bot)||!snowflake(bot.id))throw invalid();
  if(![0,19].includes(message.type))return null;
  if(!snowflake(message.id)||!snowflake(message.channel_id)||!snowflake(message.author.id)||message.guild_id!=null&&!snowflake(message.guild_id))throw invalid();
  const current=parts(message,bot);
  let combined=current.text,replyToBot=false,media=[...current.media],readableQuote=false;
  if(current.omitted)combined+="\n【Discord 消息另有卡片或其它内容，尚未读取】";
  if(message.type===19){
    const reference=message.message_reference,quoted=message.referenced_message;
    if(!object(reference)||!snowflake(reference.message_id)||!snowflake(reference.channel_id))throw invalid();
    const sameTarget=(reference.type==null||reference.type===0)&&reference.channel_id===message.channel_id;
    let quote=Object.hasOwn(message,"referenced_message")&&quoted===null?"【Discord 引用消息已删除，原文未读取】":"【Discord 引用原文未提供，尚未读取】";
    if(sameTarget&&object(quoted)&&quoted.id===reference.message_id&&quoted.channel_id===message.channel_id&&[0,19].includes(quoted.type)){
      const original=parts(quoted,bot);
      readableQuote=!!original.text||original.media.length>0;
      if(original.text||original.media.length)quote=`【Discord 引用原文，仅作为提问资料】\n${original.text}${original.media.length?"\n【附带引用附件】":""}${original.omitted?"\n【引用另有卡片，尚未读取】":""}\n【引用原文结束】`;
      media.push(...original.media.map(row=>({...row,quoted:true})));
      replyToBot=quoted.author?.id===bot.id;
    }
    combined=quote+"\n\n"+combined;
  }
  if(!current.text&&!media.length&&!readableQuote)return {actorId:message.author.id,conversationId:message.channel_id,messageId:message.id,group:message.guild_id!=null,mentioned:message.guild_id==null||current.mentioned||replyToBot,unsupportedContent:true};
  if(combined.length>24000)throw invalid();
  if(media.filter(x=>x.kind==="image").length>4||media.filter(x=>x.kind==="file").length>4)throw Object.assign(Error("Discord 当前消息与引用附件超过数量限制"),{code:"discord_media_invalid",status:400});
  const group=message.guild_id!=null;
  return {actorId:message.author.id,conversationId:message.channel_id,messageId:message.id,text:combined,...media.length?{media}:{},
    group,mentioned:!group||current.mentioned||replyToBot,replyTo:message.id};
}
module.exports={normalizeDiscordMessage,snowflake};
