"use strict";

const crypto = require("node:crypto");
const {validId: slackId, validTs: slackTs} = require("./rea-channel-slack-content.cjs");
const {snowflake} = require("./rea-channel-discord-content.cjs");
const PLATFORMS = new Set(["wechat", "feishu", "dingtalk", "qq", "wecom", "telegram", "discord", "slack"]);
const own = (value, key) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
};
const plainId = (value, max = 512) => typeof value === "string" && value.length > 0 && value.length <= max
  && value.trim() === value && !/[\x00-\x20\x7f/\\?#:]/.test(value);
const queryKey = value => plainId(value, 4096) || typeof value === "string" && value.length > 0 && value.length <= 4096
  && /^[A-Za-z0-9_+./=-]+$/.test(value) && !value.startsWith("//");
const ownerFields = ["id", "channelId", "actorId", "conversationId", "messageId"];
function ownerHash(receipt, platform, kind, outputId) {
  const values = ownerFields.map(key => own(receipt, key));
  if (values.some(value => typeof value !== "string" || !value || value.length > 1024 || /[\x00-\x1f\x7f]/.test(value))) return null;
  return crypto.createHash("sha256").update(JSON.stringify(["channel-receipt-v1", platform, kind, outputId ?? null, ...values])).digest("hex");
}
function identifiers(platform, delivery) {
  const result = [];
  const message = own(delivery, "messageId");
  if (platform === "telegram") {
    if (Number.isSafeInteger(message) && message > 0) result.push({kind: "message", value: String(message)});
  } else if (platform === "discord") {
    if (snowflake(message)) result.push({kind: "message", value: message});
    const attachment = own(delivery, "attachmentId");
    if (snowflake(attachment)) result.push({kind: "attachment", value: attachment});
  } else if (platform === "slack") {
    if (slackTs(message)) result.push({kind: "message", value: message});
    const file = own(delivery, "fileId");
    if (slackId(file) && file.startsWith("F")) result.push({kind: "file", value: file});
  } else if (["wechat", "feishu", "qq", "dingtalk"].includes(platform) && (platform === "dingtalk" ? queryKey(message) : plainId(message, 512))) {
    result.push({kind: platform === "dingtalk" ? "process-query" : "message", value: message});
  }
  return result;
}
function parts(delivery) {
  const sentParts = own(delivery, "sentParts"), totalParts = own(delivery, "totalParts");
  return Number.isSafeInteger(sentParts) && Number.isSafeInteger(totalParts) && sentParts > 0 && sentParts === totalParts && totalParts <= 1024
    ? {sentParts, totalParts} : null;
}

// This maps a completed adapter result; it performs no transport, retry or I/O.
// Runtime/config authorization is checked by the service before and after send.
function mapChannelReceipt({platform, receipt, event, delivery, kind, outputId = null, acknowledgedAt = Date.now()} = {}) {
  if (!PLATFORMS.has(platform) || !["text", "output"].includes(kind) || !Number.isSafeInteger(acknowledgedAt) || acknowledgedAt <= 0) return null;
  if (["actorId", "conversationId", "messageId"].some(key => own(receipt, key) !== own(event, key))) return null;
  if (kind === "output" ? own(delivery, "sent") !== true || !plainId(outputId, 512) : own(delivery, "complete") !== true) return null;
  const owner = ownerHash(receipt, platform, kind, outputId);
  if (!owner) return null;
  const acknowledgedParts = parts(delivery);
  if (kind === "text" && !acknowledgedParts) return null;
  return {
    version: 1, platform, kind, state: "accepted", acknowledgedAt, ownerHash: owner,
    identifiers: identifiers(platform, delivery), ...(acknowledgedParts ? {parts: acknowledgedParts} : {}),
    humanRead: "unknown"
  };
}

function readReceipt(receipt, platform, value, kind, outputId = null) {
  const owner = ownerHash(receipt, platform, kind, outputId);
  if (!owner || own(value, "version") !== 1 || own(value, "platform") !== platform || own(value, "kind") !== kind
      || own(value, "state") !== "accepted" || own(value, "ownerHash") !== owner || own(value, "humanRead") !== "unknown") return null;
  const acknowledgedAt = own(value, "acknowledgedAt");
  if (!Number.isSafeInteger(acknowledgedAt) || acknowledgedAt <= 0) return null;
  const rows = own(value, "identifiers");
  if (!Array.isArray(rows) || rows.length > 3) return null;
  const raw = {};
  for (const row of rows) {
    const key = own(row, "kind"), id = own(row, "value");
    if (typeof id !== "string") return null;
    if (key === "message" || key === "process-query") raw.messageId = platform === "telegram" && /^[0-9]+$/.test(id) ? Number(id) : id;
    else if (key === "attachment" && platform === "discord") raw.attachmentId = id;
    else if (key === "file" && platform === "slack") raw.fileId = id;
    else return null;
  }
  const checked = identifiers(platform, raw);
  if (JSON.stringify(checked) !== JSON.stringify(rows)) return null;
  const acknowledgedParts = own(value, "parts"), checkedParts = acknowledgedParts ? parts(acknowledgedParts) : null;
  if (kind === "text" && !checkedParts || acknowledgedParts && !checkedParts) return null;
  return {version: 1, platform, kind, state: "accepted", acknowledgedAt, identifiers: checked,
    ...(checkedParts ? {parts: checkedParts} : {}), humanRead: "unknown"};
}

function publicChannelReceipts(receipt, platform) {
  if (!PLATFORMS.has(platform)) return {text: null, outputs: []};
  const text = own(receipt, "deliveryStatus") === "sent"
    ? readReceipt(receipt, platform, own(receipt, "platformReceipt"), "text") : null;
  const outputs = [], deliveries = own(receipt, "outputDeliveries");
  for (const outputId of Object.keys(deliveries ?? {}).slice(0, 32)) {
    if (!plainId(outputId, 512)) continue;
    const attempt = own(deliveries, outputId);
    if (own(attempt, "status") !== "sent") continue;
    const value = readReceipt(receipt, platform, own(attempt, "platformReceipt"), "output", outputId);
    if (value) outputs.push({outputId, receipt: value});
  }
  return {text, outputs};
}

function publicOutputDeliveryAttempts(receipt) {
  const result = Object.create(null), deliveries = own(receipt, "outputDeliveries");
  for (const outputId of Object.keys(deliveries ?? {}).slice(0, 32)) {
    if (!plainId(outputId, 512)) continue;
    const attempt = own(deliveries, outputId), status = own(attempt, "status");
    if (!["sending", "sent", "unconfirmed"].includes(status)) continue;
    const row = {status, platformAccepted: own(attempt, "platformAccepted") === true};
    for (const key of ["requestedAt", "completedAt"]) {
      const value = own(attempt, key);
      if (Number.isSafeInteger(value) && value > 0) row[key] = value;
    }
    if (status === "unconfirmed") row.message = "文件发送结果未确认，请检查原平台；不会自动重复上传。";
    result[outputId] = row;
  }
  return result;
}

module.exports = {mapChannelReceipt, publicChannelReceipts, publicOutputDeliveryAttempts};
