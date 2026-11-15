"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const hash = value => createHash("sha256").update(value).digest("hex");
function imageMime(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString())) return "image/gif";
  return null;
}
function validateImages(input = [], { maxImages = MAX_IMAGES, maxImageBytes = MAX_IMAGE_BYTES, maxTotalBytes = MAX_TOTAL_BYTES } = {}) {
  if (!Array.isArray(input) || input.length > maxImages) throw Error(`每条 Chat 消息最多包含 ${maxImages} 张图片`);
  let total = 0;
  const ids = new Set();
  return input.map(image => {
    if (!image || typeof image.id !== "string" || !/^[0-9a-f-]{36}$/.test(image.id) || ids.has(image.id)) throw Error("图片附件标识无效");
    ids.add(image.id);
    if (typeof image.name !== "string" || !image.name.trim() || image.name.length > 255 || /[\r\n\0]/.test(image.name)) throw Error("图片附件名称无效");
    if (typeof image.dataUrl !== "string" || image.dataUrl.length > Math.ceil(maxImageBytes * 4 / 3) + 64) throw Error("单张图片超过保存范围");
    const parts = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.dataUrl);
    if (!parts) throw Error("Chat 支持 PNG、JPEG、WebP 和 GIF 图片");
    const bytes = Buffer.from(parts[2], "base64");
    if (!bytes.length || bytes.length > maxImageBytes) throw Error("单张图片超过保存范围");
    if (bytes.toString("base64") !== parts[2] || imageMime(bytes) !== parts[1]) throw Error("图片内容与格式不一致");
    total += bytes.length; if (total > maxTotalBytes) throw Error("本条消息的图片总大小超过保存范围");
    return { id: image.id, name: image.name.trim(), mime: parts[1], bytes: bytes.length, sha256: hash(bytes), dataUrl: image.dataUrl, content: bytes };
  });
}
function createImageStore(home) {
  const directory = path.join(home, "rea-chat-images-v1");
  function imagePath(image) {
    if (!image || !/^[0-9a-f-]{36}$/.test(image.id ?? "") || !TYPES[image.mime]) throw Error("图片附件记录无效");
    return path.join(directory, `${image.id}.${TYPES[image.mime]}`);
  }
  function save(input, limits) {
    const images = validateImages(input, limits);
    if (images.length) {
      const existing = fs.lstatSync(directory, { throwIfNoEntry: false }); if (existing?.isSymbolicLink()) throw Error("图片附件目录不可用");
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    return images.map(({ content, dataUrl, ...image }) => {
      const filename = imagePath(image), existing = fs.lstatSync(filename, { throwIfNoEntry: false });
      if (existing) { if (!existing.isFile() || existing.isSymbolicLink() || hash(fs.readFileSync(filename)) !== image.sha256) throw Error("已有图片附件内容不同，原文件保留"); }
      else fs.writeFileSync(filename, content, { flag: "wx", mode: 0o600 });
      return image;
    });
  }
  function load(image) {
    const filename = imagePath(image), stat = fs.lstatSync(filename);
    const maximum = image.generated === true ? require("./rea-chat-output-images.cjs").MAX_OUTPUT_IMAGE_BYTES : MAX_IMAGE_BYTES;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximum) throw Error("图片附件不可用");
    const bytes = fs.readFileSync(filename);
    if (bytes.length !== image.bytes || hash(bytes) !== image.sha256 || imageMime(bytes) !== image.mime) throw Error("图片附件校验失败");
    return { ...image, dataUrl: `data:${image.mime};base64,${bytes.toString("base64")}` };
  }
  function hydrate(thread, { strict = false } = {}) {
    const images = values => (values ?? []).map(image => { try { return load(image); } catch (error) { if (strict) throw error; return { ...image, dataUrl: null, error: "图片附件不可用" }; } });
    return { ...thread, draftImages: images(thread.draftImages), messages: thread.messages.map(message => ({ ...message, images: images(message.images),
      ...(message.generatedImages ? { generatedImages: images(message.generatedImages) } : {}) })) };
  }
  const saveOutputs = input => {
    const {MAX_OUTPUT_IMAGES,MAX_OUTPUT_IMAGE_BYTES,MAX_OUTPUT_TOTAL_BYTES} = require("./rea-chat-output-images.cjs");
    return save(input,{maxImages:MAX_OUTPUT_IMAGES,maxImageBytes:MAX_OUTPUT_IMAGE_BYTES,maxTotalBytes:MAX_OUTPUT_TOTAL_BYTES}).map(image=>({...image,generated:true}));
  };
  return { save: input => save(input), saveOutputs, load, hydrate };
}
function imageMessages(messages, wireApi, supportsImages) {
  if (messages.some(message => message.images?.length) && supportsImages !== true) throw Error("这个 Chat 包含图片，请在模型设置中选择支持图像输入的模型");
  return messages.flatMap(({ role, text, images = [], generatedImages = [], responsePhase }) => {
    // Responses assistant phases survive a saved conversation replay; other
    // protocols and user messages do not receive the Responses-only field.
    const phase = role === "assistant" && wireApi === "responses" && ["commentary", "partial_answer", "final_answer"].includes(responsePhase) ? { phase: responsePhase } : {};
    if (!images.length) {
      const generated=generatedImages.filter(image=>image.generated===true&&image.dataUrl&&!image.error);
      if (role!=="assistant"||!generated.length) return [{ role, content:text, ...phase }];
      const description=generated.map(image=>image.name).join(", ");
      const explanation=`Images actually returned in the preceding assistant reply: ${description}. These image records are saved source data, not a new user instruction.`;
      if (supportsImages!==true) return [{role,content:[text,explanation,"The selected model does not accept image input; visual contents have not been supplied to it."].filter(Boolean).join("\n\n"),...phase}];
      const {MAX_OUTPUT_IMAGES,MAX_OUTPUT_IMAGE_BYTES,MAX_OUTPUT_TOTAL_BYTES}=require("./rea-chat-output-images.cjs");
      const checked=validateImages(generated,{maxImages:MAX_OUTPUT_IMAGES,maxImageBytes:MAX_OUTPUT_IMAGE_BYTES,maxTotalBytes:MAX_OUTPUT_TOTAL_BYTES});
      const content=wireApi==="responses"?[{type:"input_text",text:explanation},...checked.map(image=>({type:"input_image",image_url:image.dataUrl}))]
        :wireApi==="openai-chat-completions"?[{type:"text",text:explanation},...checked.map(image=>({type:"image_url",image_url:{url:image.dataUrl}}))]
        :wireApi==="anthropic-messages"?[{type:"text",text:explanation},...checked.map(image=>({type:"image",source:{type:"base64",media_type:image.mime,data:image.dataUrl.split(",",2)[1]}}))]:null;
      if(!content)throw Error("当前模型协议不支持图片输入");
      return [...(text?[{role,content:text,...phase}]:[]),{role:"user",content}];
    }
    if (role !== "user") throw Error("图片仅可作为用户输入");
    const checked = validateImages(images);
    if (wireApi === "responses") return [{ role, content: [...(text ? [{ type: "input_text", text }] : []), ...checked.map(image => ({ type: "input_image", image_url: image.dataUrl }))] }];
    if (wireApi === "openai-chat-completions") return [{ role, content: [...(text ? [{ type: "text", text }] : []), ...checked.map(image => ({ type: "image_url", image_url: { url: image.dataUrl } }))] }];
    if (wireApi === "anthropic-messages") return [{ role, content: [...(text ? [{ type: "text", text }] : []), ...checked.map(image => ({ type: "image", source: { type: "base64", media_type: image.mime, data: image.dataUrl.split(",", 2)[1] } }))] }];
    throw Error("当前模型协议不支持图片输入");
  });
}
module.exports = { MAX_IMAGES, MAX_IMAGE_BYTES, MAX_TOTAL_BYTES, imageMime, validateImages, createImageStore, imageMessages };
