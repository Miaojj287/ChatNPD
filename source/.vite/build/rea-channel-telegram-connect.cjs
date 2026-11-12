"use strict";
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
function receiveIssue(code,message){return Object.assign(Error(message),{code,retryable:false});}
/** getWebhookInfo is read-only. Never delete a user's existing webhook. */
function checkTelegramWebhook(data){
  if(!object(data)||data.ok!==true||!object(data.result)||typeof data.result.url!=="string"
    ||data.result.url.length>16384||/[\x00-\x1f\x7f]/.test(data.result.url))
    throw Object.assign(Error("Telegram 没有确认当前消息接收方式，请检查平台服务后重新连接。"),{code:"telegram_webhook_unconfirmed"});
  if(data.result.url!=="")throw receiveIssue("telegram_webhook_active",
    "此 Telegram 机器人已有 Webhook，当前长轮询无法接收消息。请先在原服务停用 Webhook，再回到 ChatNPD 连接；本应用不会自动删除现有 Webhook。");
  return true;
}
function telegramReceiveConflict(method,error){
  if(method!=="getUpdates"||error?.httpStatus!==409&&error?.platformCode!==409)return null;
  return receiveIssue("telegram_receive_conflict",
    "此 Telegram 机器人的消息接收入口发生冲突：可能有另一项长轮询服务，或已配置 Webhook。请先停止冲突服务，再回到 ChatNPD 连接；本应用不会关闭其它服务或删除 Webhook。");
}
const isTelegramReceiveConflict=error=>["telegram_webhook_active","telegram_receive_conflict"].includes(error?.code);
module.exports={checkTelegramWebhook,telegramReceiveConflict,isTelegramReceiveConflict};
