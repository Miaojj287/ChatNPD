const names={wechat:"微信",feishu:"飞书",dingtalk:"钉钉",qq:"QQ",wecom:"企业微信",telegram:"Telegram",discord:"Discord",slack:"Slack"};

export function channelTextPartsReceiptText(value) {
  if (!value || value.version!==1 || !Object.hasOwn(names,value.platform) || value.humanRead!=="unknown"
      || !["accepted","partial","unconfirmed"].includes(value.state) || !Number.isSafeInteger(value.sentParts) || !Number.isSafeInteger(value.totalParts)
      || value.totalParts<1 || value.totalParts>1024 || value.sentParts<0 || value.sentParts>value.totalParts || !Array.isArray(value.partReceipts)
      || value.partReceipts.length!==(value.complete?value.totalParts:value.sentParts+1)) return "";
  if (typeof value.complete!=="boolean" || (value.complete
      ? value.state!=="accepted" || value.sentParts!==value.totalParts || value.failedPart!=null
      : value.sentParts>=value.totalParts || value.failedPart!==value.sentParts+1 || value.state!==(value.sentParts?"partial":"unconfirmed"))
      || value.deliveryContext!=null && (value.deliveryContext!=="unconfirmed" || !value.complete)) return "";
  const rows=[names[value.platform]+(value.deliveryContext==="unconfirmed"?"已返回全部分段回执；原连接状态已变化，请检查原会话。":value.complete?"已接纳全部文本分段。":"文本分段交付未全部确认。"),
    "已确认分段："+value.sentParts+" / "+value.totalParts,"对方是否收到或阅读，请在原平台查看。"];
  for (const [index,row] of value.partReceipts.entries()) {
    if (row.part!==index+1) return "";
    if (row.state==="unconfirmed") {if(value.complete || index!==value.sentParts || row.receipt!=null)return "";rows.push("第"+row.part+"段：结果未知，不会自动重发。");continue;}
    const receipt=row.receipt;
    if (!receipt || receipt.version!==1 || receipt.platform!==value.platform || receipt.state!=="accepted" || receipt.humanRead!=="unknown"
        || !Number.isSafeInteger(receipt.acknowledgedAt) || receipt.acknowledgedAt<=0 || receipt.acknowledgedAt>8640000000000000) return "";
    if (receipt.acknowledgement==="message" && typeof receipt.messageId==="string" && receipt.messageId.length>0 && receipt.messageId.length<=512
        && !/[\x00-\x20\x7f\\?#:]/.test(receipt.messageId) && !receipt.messageId.startsWith("//")) rows.push("第"+row.part+"段平台消息编号："+receipt.messageId);
    else if (receipt.acknowledgement==="status" && receipt.messageId===null && ["wechat","dingtalk","wecom"].includes(value.platform)) rows.push("第"+row.part+"段：平台已确认，未返回可用消息编号。");
    else return "";
    rows.push("确认时间："+new Date(receipt.acknowledgedAt).toLocaleString("zh-CN"));
  }
  if (!value.complete && value.totalParts>value.partReceipts.length) rows.push("其余"+(value.totalParts-value.partReceipts.length)+"段未继续发送。");
  return rows.join("\n");
}
