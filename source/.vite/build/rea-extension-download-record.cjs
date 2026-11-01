"use strict";

// Only facts obtained from native DownloadItem/history belong in this index.
// Existing histories may not expose the MIME type or original URL chain.
const KEYS = new Set(["url", "finalUrl", "mime", "endTime", "referrer"]);
function validNative(value) {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every(key => KEYS.has(key) && typeof value[key] === "string"
      && value[key].length <= (key === "mime" ? 1024 : 32768) && !value[key].includes("\0"))
    && (value.endTime == null || Number.isFinite(Date.parse(value.endTime)));
}
function isoTime(seconds) {
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds !== 0
    ? new Date(seconds * 1000).toISOString() : undefined;
}
function stateNumeric(state) {
  return ({ progressing: 0, completed: 1, cancelled: 2, interrupted: 3 })[state];
}
function liveNative(item) {
  const chain = item.getURLChain(), finalUrl = item.getURL();
  const value = { url: chain[0] ?? finalUrl, finalUrl, mime: item.getMimeType() };
  const endTime = isoTime(item.getEndTime?.());
  if (endTime) value.endTime = endTime;
  // Some shipped runtimes expose this extra accessor; never invent a referrer.
  if (typeof item.getReferrer === "function") value.referrer = item.getReferrer();
  if (!validNative(value)) throw Error("Native download metadata is invalid");
  return value;
}
function historyNative(row) {
  const value = {};
  if (Array.isArray(row.urlChain) && row.urlChain.length && row.urlChain.every(url => typeof url === "string")) {
    value.url = row.urlChain[0];value.finalUrl = row.urlChain.at(-1);
  } else if (typeof row.originalUrl === "string") value.url = row.originalUrl;
  // The original manager treats row.url as the final native download URL.
  if (typeof row.url === "string") value.finalUrl = row.url;
  if (typeof row.mimeType === "string") value.mime = row.mimeType;
  else if (typeof row.mime === "string") value.mime = row.mime;
  if (typeof row.referrer === "string") value.referrer = row.referrer;
  const endTime = isoTime(row.endTime);
  if (endTime) value.endTime = endTime;
  else if (Object.hasOwn(row, "endTime")) delete value.endTime;
  if (!validNative(value)) throw Error("Native download history metadata is invalid");
  return value;
}
function queryNative(state, value) {
  return {
    stateNumeric: stateNumeric(state),
    endTimeMs: value.endTime ? Date.parse(value.endTime) : null,
    // Retain the native origin availability independently of the old public URL.
    originalUrlKnown: typeof value.url === "string",
  };
}
module.exports = { validNative, isoTime, liveNative, historyNative, queryNative };
