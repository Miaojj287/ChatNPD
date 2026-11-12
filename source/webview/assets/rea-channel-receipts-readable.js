const names = {wechat:"微信",feishu:"飞书",dingtalk:"钉钉",qq:"QQ",wecom:"企业微信",telegram:"Telegram",discord:"Discord",slack:"Slack"};
const labels = {message:"平台消息编号",attachment:"平台附件编号",file:"平台文件编号","process-query":"平台提交查询键"};

// Receives the service's owner-checked projection and returns ordinary text.
// No links, credentials, platform actions or read-status inference are added.
export function channelReceiptText(receipt) {
  if (!receipt || receipt.version!==1 || receipt.state!=="accepted" || receipt.humanRead!=="unknown" || !Object.hasOwn(names,receipt.platform)
      || !["text","output"].includes(receipt.kind) || !Number.isSafeInteger(receipt.acknowledgedAt) || receipt.acknowledgedAt<=0 || !Array.isArray(receipt.identifiers) || receipt.identifiers.length>3) return "";
  const rows=[names[receipt.platform]+"已接纳这次"+(receipt.kind==="output"?"文件提交":"回复")+"。对方是否收到或阅读，请在原平台查看。"];
  rows.push("平台确认时间："+new Date(receipt.acknowledgedAt).toLocaleString("zh-CN"));
  if (receipt.parts && Number.isSafeInteger(receipt.parts.sentParts) && receipt.parts.sentParts===receipt.parts.totalParts) rows.push("已确认分段："+receipt.parts.sentParts+" / "+receipt.parts.totalParts);
  for (const item of receipt.identifiers) {
    const queryKey=item?.kind==="process-query" && typeof item.value==="string" && /^[A-Za-z0-9_+./=-]+$/.test(item.value) && !item.value.startsWith("//");
    if (!Object.hasOwn(labels,item?.kind) || typeof item.value!=="string" || !item.value || item.value.length>4096 || !queryKey && /[\x00-\x20\x7f/\\?#:]/.test(item.value)) return "";
    rows.push(labels[item.kind]+"："+item.value);
  }
  if (!receipt.identifiers.length) rows.push("平台未返回可保存的消息或文件编号。");
  return rows.join("\n");
}
