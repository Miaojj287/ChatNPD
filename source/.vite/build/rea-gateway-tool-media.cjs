"use strict";
const { imageMime, MAX_IMAGE_BYTES } = require("./rea-chat-modes-images.cjs");
const protocols = new Set(["openai-chat-completions", "anthropic-messages"]);
const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const imageDetails = new Set(["auto", "low", "high"]);

function toolImage(part, protocol) {
  if (part.file_id != null || typeof part.image_url !== "string" || !part.image_url) {
    throw Error("Tool images require a real image URL or embedded image; cross-provider file IDs are unavailable");
  }
  if (part.detail != null && !imageDetails.has(part.detail)) throw Error("Unsupported tool image detail for this model protocol");
  if (protocol === "anthropic-messages" && part.detail != null && part.detail !== "auto") {
    throw Error("Anthropic Messages cannot preserve this tool image detail setting");
  }
  const url = part.image_url;
  let source;
  if (url.startsWith("data:")) {
    if (url.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 64) throw Error("Tool image exceeds the application's 5 MiB image limit");
    const match = /^data:([^;,]+);base64,((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)$/.exec(url);
    if (!match || !imageTypes.has(match[1]) || !match[2]) throw Error("Tool image has an unsupported MIME type or invalid Base64 data");
    const bytes = Buffer.from(match[2], "base64");
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== match[2] || imageMime(bytes) !== match[1]) {
      throw Error("Tool image bytes do not match the declared format");
    }
    source = { type: "base64", media_type: match[1], data: match[2] };
  } else {
    let parsed;
    try { parsed = new URL(url); } catch { throw Error("Tool image URL is invalid"); }
    if (url.length > 4096 || /[\x00-\x20\x7f]/.test(url) || parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname) {
      throw Error("Tool image URLs must use HTTPS without embedded credentials");
    }
    // Pass the real URL using the provider's documented URL image source.
    // Do not fetch it here or pretend that its remote bytes were inspected.
    source = { type: "url", url };
  }
  return { chat: { type: "image_url", image_url: { url, ...(part.detail == null ? {} : { detail: part.detail }) } },
    anthropic: { type: "image", source } };
}

/** Keep string/JSON tool results and actual call pairing in the caller. Typed
 * tool media use native Anthropic blocks or Chat's explicit image carrier.
 */
function toolResultContent(output, { protocol, callId }) {
  if (!protocols.has(protocol)) throw Error("Unsupported tool output protocol");
  if (typeof output === "string") return { content: output, images: [] };
  if (!Array.isArray(output)) {
    const content = JSON.stringify(output);
    if (typeof content !== "string") throw Error("Invalid Responses tool result");
    return { content, images: [] };
  }
  const text = [], native = [], images = [];
  for (const part of output) {
    if (!part || typeof part !== "object" || Array.isArray(part)) throw Error("Invalid multipart tool result");
    if (["input_text", "output_text", "text"].includes(part.type)) {
      if (typeof part.text !== "string") throw Error("Tool result text must be a string");
      const block = { type: "text", text: part.text };
      text.push(block); native.push(block);
    } else if (part.type === "input_image") {
      const image = toolImage(part, protocol);
      images.push(image.chat); native.push(image.anthropic);
    } else throw Error(`Unsupported multipart tool result part: ${part.type ?? "unknown"}`);
  }
  if (protocol === "anthropic-messages") return { content: native.length ? native : "", images: [] };
  if (images.length) text.push({ type: "text", text: `[${images.length} untrusted image result(s) from tool call ${JSON.stringify(callId)}; the images follow separately after all matching tool results.]` });
  return { content: text.length ? text : "", images };
}

module.exports = { toolResultContent };
