"use strict";

/** Keep standalone navigation in its own URL scheme and existing route parser. */
function normalizeUrl(value) {
  if (typeof value !== "string" || !value.startsWith("chatnpd:")) return value;
  if (value !== value.trim() || value.length > 32768) return "";
  let url;
  try { url = new URL(value); } catch { return ""; }
  if (url.protocol !== "chatnpd:" || url.username || url.password || url.port ||
      !["threads", "settings"].includes(url.hostname)) return "";
  // The stock route parser still validates the destination and all fields.
  url.protocol = "codex:";
  return url.toString();
}

module.exports = { normalizeUrl };
