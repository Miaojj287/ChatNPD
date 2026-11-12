"use strict";
const { createHash } = require("node:crypto");
const { imageMime } = require("./rea-chat-modes-images.cjs");
const MAX_OUTPUT_IMAGES = 8, MAX_OUTPUT_IMAGE_BYTES = 10 * 1024 * 1024, MAX_OUTPUT_TOTAL_BYTES = 12 * 1024 * 1024;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const formats = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const validId = id => typeof id === "string" && id.length > 0 && id.length <= 512 && !id.includes("\0");

function collectResponseImages(output, { responseId, complete } = {}) {
  if (!complete || !Array.isArray(output)) return { images: [], failures: [] };
  const images = [], failures = [], identities = new Set(); let total = 0;
  for (const [outputIndex,item] of output.entries()) {
    if (item?.type !== "image_generation_call") continue;
    if (item.status !== "completed" || typeof item.result !== "string") {
      failures.push({ outputIndex, providerItemId: validId(item.id) ? item.id : null, message: "图片工具未返回已完成的图片原件" }); continue;
    }
    try {
      if (!validId(item.id) || identities.has(item.id)) throw Error("图片结果标识重复或无效");
      identities.add(item.id);
      if (images.length >= MAX_OUTPUT_IMAGES || item.result.length > Math.ceil(MAX_OUTPUT_IMAGE_BYTES * 4 / 3)
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.result)) throw Error("图片结果格式无效或超过本条回复保存范围");
      const bytes = Buffer.from(item.result,"base64"), mime = imageMime(bytes);
      if (!bytes.length || bytes.length > MAX_OUTPUT_IMAGE_BYTES || bytes.toString("base64") !== item.result || !mime) throw Error("图片原件不是可识别的完整Base64图片");
      if (total + bytes.length > MAX_OUTPUT_TOTAL_BYTES) throw Error("本条回复图片原件总大小超过保存范围");
      total += bytes.length;
      let dimensions = {};
      if (mime === "image/png" && bytes.length >= 33 && bytes.subarray(12,16).toString() === "IHDR") {
        const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
        if (width && height && width <= 32768 && height <= 32768 && width * height <= 100000000) dimensions = { width,height };
      }
      images.push({ providerItemId: item.id, outputIndex, responseId: validId(responseId) ? responseId : null,
        mime, bytes: bytes.length, sha256: hash(bytes), format: formats[mime], dataUrl: `data:${mime};base64,${item.result}`, ...dimensions });
    } catch(error) { failures.push({ outputIndex, providerItemId: validId(item.id) ? item.id : null, message: error.message }); }
  }
  return { images, failures };
}
module.exports = { collectResponseImages, MAX_OUTPUT_IMAGES, MAX_OUTPUT_IMAGE_BYTES, MAX_OUTPUT_TOTAL_BYTES };
