"use strict";
const EXTENSION_ID = /^[a-p]{32}$/;
const OBJECT_ID = /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A blob URL identifies bytes in Chromium's partition registry, not a file. */
function extensionBlobUrl(value, extensionId) {
  if (typeof value !== "string" || value.length > 32768 || !value.startsWith("blob:"))
    throw Error("Invalid extension blob download URL");
  const outer = new URL(value), source = new URL(outer.pathname);
  if (outer.protocol !== "blob:" || outer.search || source.protocol !== "chrome-extension:"
    || !EXTENSION_ID.test(source.hostname) || source.username || source.password || source.port
    || source.search || source.hash || !OBJECT_ID.test(source.pathname)
    || extensionId !== undefined && source.hostname !== extensionId)
    throw Error("Blob download must belong to the calling extension");
  outer.hash = "";
  return outer.href;
}
module.exports = { extensionBlobUrl };
