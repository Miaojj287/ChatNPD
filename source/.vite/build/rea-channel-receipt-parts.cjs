"use strict";

const crypto = require("node:crypto");
const {validTs} = require("./rea-channel-slack-content.cjs");
const {snowflake} = require("./rea-channel-discord-content.cjs");
const PLATFORMS = new Set(["wechat", "feishu", "dingtalk", "qq", "wecom", "telegram", "discord", "slack"]);
const STATUS_ONLY = new Set(["wechat", "dingtalk", "wecom"]);
const MAX_PARTS = 1024;
const own = (value, key) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
};
const time = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
const opaqueId = value => typeof value === "string" && value.length > 0 && value.length <= 512
  && !/[\x00-\x20\x7f\\?#:]/.test(value) && !value.startsWith("//");
function messageId(platform, value) {
  if (platform === "telegram") return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  if (platform === "slack") return validTs(value) ? value : null;
  if (platform === "discord") return snowflake(value) ? value : null;
  if (["wechat", "feishu", "qq"].includes(platform)) return opaqueId(value) ? value : null;
  return null;
}
const issue = () => Object.assign(Error("平台没有返回可确认的本段回复回执；结果未知，不会自动重发。"), {code: "reply_receipt_unconfirmed"});

// Called only after the existing adapter validates its actual success response.
// The caller supplies only its message ID or explicit positive status evidence.
function createTextPartReceipt({platform, messageId: id = null, statusAccepted = false, acknowledgedAt = Date.now()} = {}) {
  if (!PLATFORMS.has(platform) || !time(acknowledgedAt)) throw issue();
  const checkedId = id == null ? null : messageId(platform, id);
  if (id != null && checkedId == null || checkedId == null && (statusAccepted !== true || !STATUS_ONLY.has(platform))) throw issue();
  return {version: 1, platform, state: "accepted", acknowledgement: checkedId == null ? "status" : "message",
    messageId: checkedId, acknowledgedAt, humanRead: "unknown"};
}
function checkPartReceipt(value, platform) {
  const selected = own(value, "platform"), id = own(value, "messageId"), kind = own(value, "acknowledgement");
  if (own(value, "version") !== 1 || !PLATFORMS.has(selected) || platform && selected !== platform
      || own(value, "state") !== "accepted" || own(value, "humanRead") !== "unknown" || !time(own(value, "acknowledgedAt"))) throw issue();
  let checkedId = null;
  if (kind === "message") {
    checkedId = selected === "telegram" && typeof id === "string" && /^[1-9][0-9]*$/.test(id)
      ? messageId(selected, Number(id)) : messageId(selected, id);
    if (checkedId == null || checkedId !== id) throw issue();
  } else if (kind !== "status" || id !== null || !STATUS_ONLY.has(selected)) throw issue();
  return {version: 1, platform: selected, state: "accepted", acknowledgement: kind, messageId: checkedId,
    acknowledgedAt: own(value, "acknowledgedAt"), humanRead: "unknown"};
}

// Delegated by the original sendReplyParts; split limits and requests stay there.
async function sendChannelReplyParts(parts, send, label, {makeError} = {}) {
  if (!Array.isArray(parts) || parts.length < 1 || parts.length > MAX_PARTS || parts.some(part => typeof part !== "string")
      || typeof send !== "function" || typeof label !== "string" || label.length > 100) throw TypeError("Invalid text reply parts");
  const errorOf = typeof makeError === "function" ? makeError : (code, message) => Object.assign(Error(message), {code});
  const partReceipts = [];
  let platform = null, sentParts = 0;
  for (let index = 0; index < parts.length; index++) {
    try {
      const receipt = checkPartReceipt(await send(parts[index], index), platform);
      platform ??= receipt.platform;
      partReceipts.push({part: index + 1, receipt}); sentParts++;
    } catch (cause) {
      partReceipts.push({part: index + 1, state: "unconfirmed"});
      throw Object.assign(errorOf(sentParts ? "reply_partial" : "reply_failed",
        `${label}回复第 ${index + 1}/${parts.length} 段未确认：${cause?.message ?? "发送失败"}。完整回复保留在桌面聊天和频道 API；不会自动重发。`),
      {delivery: {sentParts, totalParts: parts.length, failedPart: index + 1, complete: false, partReceipts}});
    }
  }
  return {sentParts, totalParts: parts.length, complete: true, partReceipts};
}

function projectDelivery(delivery, platform) {
  if (!PLATFORMS.has(platform)) return null;
  const sentParts = own(delivery, "sentParts"), totalParts = own(delivery, "totalParts"), complete = own(delivery, "complete"), failedPart = own(delivery, "failedPart"), raw = own(delivery, "partReceipts");
  if (!Number.isSafeInteger(sentParts) || !Number.isSafeInteger(totalParts) || totalParts < 1 || totalParts > MAX_PARTS || sentParts < 0 || sentParts > totalParts
      || !Array.isArray(raw) || raw.length > MAX_PARTS || complete !== true && complete !== false) return null;
  if (complete ? sentParts !== totalParts || failedPart != null || raw.length !== totalParts
    : sentParts >= totalParts || failedPart !== sentParts + 1 || raw.length !== sentParts + 1) return null;
  const partReceipts = [];
  try {
    for (let index = 0; index < raw.length; index++) {
      const row = raw[index];
      if (own(row, "part") !== index + 1) return null;
      if (!complete && index === sentParts) {
        if (own(row, "state") !== "unconfirmed" || own(row, "receipt") != null) return null;
        partReceipts.push({part: index + 1, state: "unconfirmed"});
      } else partReceipts.push({part: index + 1, receipt: checkPartReceipt(own(row, "receipt"), platform)});
    }
  } catch { return null; }
  return {version: 1, platform, state: complete ? "accepted" : sentParts ? "partial" : "unconfirmed",
    sentParts, totalParts, complete, ...(complete ? {} : {failedPart}), partReceipts, humanRead: "unknown"};
}
function ownerHash(receipt, platform) {
  const values = ["id", "channelId", "actorId", "conversationId", "messageId"].map(key => own(receipt, key));
  if (values.some(value => typeof value !== "string" || !value || value.length > 1024 || /[\x00-\x1f\x7f]/.test(value))) return null;
  return crypto.createHash("sha256").update(JSON.stringify(["channel-text-part-receipts-v1", platform, ...values])).digest("hex");
}
function mapTextPartReceiptCollection({platform, receipt, event, delivery} = {}) {
  if (["actorId", "conversationId", "messageId"].some(key => own(receipt, key) !== own(event, key))) return null;
  const owner = ownerHash(receipt, platform), value = projectDelivery(delivery, platform);
  return owner && value ? {...value, ownerHash: owner} : null;
}
function publicTextPartReceipts(receipt, platform) {
  const value = own(receipt, "textPartReceipts"), owner = ownerHash(receipt, platform);
  if (!owner || own(value, "ownerHash") !== owner || own(value, "version") !== 1 || own(value, "platform") !== platform || own(value, "humanRead") !== "unknown") return null;
  const checked = projectDelivery(value, platform);
  if (!checked || checked.state !== own(value, "state")) return null;
  const deliveryStatus = own(receipt, "deliveryStatus");
  if (deliveryStatus === "sent" && checked.complete) return checked;
  if (deliveryStatus === "failed") return {...checked, ...(checked.complete ? {deliveryContext: "unconfirmed"} : {})};
  return null;
}

module.exports = {createTextPartReceipt, sendChannelReplyParts, mapTextPartReceiptCollection, publicTextPartReceipts};
