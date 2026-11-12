const clean = value => typeof value === "string" ? value.trim() : "";

// Disabled configurations may be saved while the user prepares platform access.
// Enabled configurations must be usable; QR confirmation alone does not imply
// that the platform returned an authorized actor for the allow list.
export function channelFormRequirements(draft, qr) {
  const missing = [];
  if (!clean(draft?.name)) missing.push({ field: "name", message: "请填写频道名称。" });
  if (draft?.enabled !== true) return missing;
  const confirmed = qr?.status === "confirmed";
  if (draft.kind === "slack") {
    const bot=clean(draft.slackBotToken),app=clean(draft.slackAppToken);
    if(!draft.hasSecret||draft.recoveryAction==="reauthorize"||bot||app){
      if(!/^xoxb-[A-Za-z0-9-]{8,8192}$/.test(bot))missing.push({field:"slackBotToken",message:"请填写 Slack Bot Token（xoxb）。"});
      if(!/^xapp-[A-Za-z0-9-]{8,8192}$/.test(app))missing.push({field:"slackAppToken",message:"请填写 Slack App Token（xapp）。"});
    }
  }
  if (draft.kind !== "api" && draft.kind !== "slack" && !confirmed) {
    if (!["telegram", "discord"].includes(draft.kind) && !clean(draft.appId))
      missing.push({ field: "appId", message: draft.kind === "wechat" ? "请填写微信 iLink Bot ID，或完成扫码授权。" : "请填写应用或机器人 ID，或完成扫码授权。" });
    if ((!draft.hasSecret || draft.recoveryAction === "reauthorize") && !clean(draft.appSecret))
      missing.push({ field: "appSecret", message: draft.recoveryAction === "reauthorize"
        ? "已保存的授权已失效，请重新扫码，或填写新的接入凭据。"
        : "请填写接入凭据，或完成扫码授权。" });
  }
  const authorizedActorFromQr = confirmed && !draft.id && qr.allowActorAvailable === true;
  if (!draft.allowFrom?.some(value => clean(value)) && !authorizedActorFromQr)
    missing.push({ field: "allowFrom", message: "请至少填写一位允许使用的用户标识。" });
  return missing;
}

export function qrConnectionMessage(qr, platformName, hasSecret = false) {
  if (qr?.status === "confirmed") return "扫码授权已确认。保存后使用本次授权。";
  if (qr?.status === "expired") return "二维码已过期，请重新获取。";
  if (qr?.status === "failed") return qr.message || "扫码暂不可用，请重试或改用填写凭据。";
  if (qr?.status === "scanned") return qr.message || "已扫描，请在手机上确认授权。";
  if (qr?.status === "pending") return qr.message || `请使用${platformName}扫描二维码并确认。`;
  return hasSecret ? "已保存接入凭据，可重新扫码更新授权。" : `扫码授权后，将${platformName}机器人连接到 ChatNPD。`;
}

export function qrPollDelay(qr, fallback = 1800) {
  const delay = qr?.pollAfterMs;
  // The main process owns platform backoff; keep the browser timer finite.
  return typeof delay === "number" && Number.isFinite(delay) && delay > 0
    ? Math.min(2147483647, Math.max(250, Math.ceil(delay))) : fallback;
}
