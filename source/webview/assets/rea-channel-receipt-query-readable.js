export function channelReceiptQueryText(query) {
  if (!query || !Number.isSafeInteger(query.revision) || query.revision < 0) return "";
  const rows=[],last=query.lastAttempt,observation=query.observation;
  if(last?.status==="querying")rows.push("正在查询这次已接纳文件消息的状态。");
  else if(["unconfirmed","rejected"].includes(last?.status))rows.push("本次查询未确认。原发送回执和文件保留，没有自动重试或重发消息。");
  if(observation?.version===1&&observation.queryState==="observed"&&Number.isSafeInteger(observation.observedAt)&&observation.observedAt>0
    &&["SUCCESS","RECALLED","PROCESSING"].includes(observation.sendStatus)&&["read","unread","unknown"].includes(observation.humanRead)){
    rows.push("钉钉返回的发送状态："+({SUCCESS:"发送成功",RECALLED:"已撤回",PROCESSING:"处理中"})[observation.sendStatus]);
    rows.push(observation.humanRead==="read"?"目标接收人已读。":observation.humanRead==="unread"?"目标接收人未读。":"目标接收人的阅读状态尚未确认。");
    rows.push("上次确认的查询时间："+new Date(observation.observedAt).toLocaleString("zh-CN"));
  }
  if(query.available===false&&typeof query.reason==="string"&&query.reason)rows.push(query.reason);
  return rows.join("\n");
}
