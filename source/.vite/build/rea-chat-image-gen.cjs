"use strict";
// Chat image generation for third-party providers (2026-11-12 agent parity).
// The original ChatGPT can generate images in any chat. ChatNPD only had the
// Responses image_generation tool (OpenAI-style providers). This tool uses an
// enabled image model from the user's own connections (Doubao Seedream, Zhipu
// CogView, OpenAI gpt-image, FLUX, Qwen-Image, Wanx ...) through the common
// OpenAI-compatible POST {baseUrl}/images/generations endpoint. It is offered
// only when such a model is enabled.
const IMAGE_MODEL = /seedream|seededit|cogview|gpt-image|dall-?e|flux|wanx|wan2\.|qwen-image|kolors|imagen|hunyuan-image|jimeng/i;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024, TIMEOUT_MS = 120000;
const DEFINITION = { name: "generate_image", label: "生成图片",
  description: "用用户已配置的图片模型生成图片，结果直接显示在回复中。prompt 写清主体、风格、构图、文字内容与画面比例；不要把需要外部事实核实的内容当作已核实。size 可选，如 1024x1024、1536x1024、2K；不填按模型默认。",
  parameters: { type: "object", properties: { prompt: { type: "string" }, size: { type: "string" } }, required: ["prompt"], additionalProperties: false } };

function createImageGenerator({ listEnabledModels, resolveSelection, fetchImpl = fetch }) {
  const imageModel = () => { try { return (listEnabledModels() ?? []).find(row => IMAGE_MODEL.test(String(row?.model ?? ""))) ?? null; } catch { return null; } };
  async function execute(args, { signal } = {}) {
    const prompt = typeof args?.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt || prompt.length > 4000) throw Object.assign(Error("prompt 须为1–4000字"), { code: "INVALID_ARGUMENTS" });
    const row = imageModel(); if (!row) throw Object.assign(Error("没有已启用的图片模型，请在设置的自定义模型中添加图片模型（如豆包 Seedream）"), { code: "IMAGE_MODEL_UNAVAILABLE" });
    const { settings, key } = resolveSelection(row.selection);
    const base = String(settings?.baseUrl ?? "").replace(/\/+$/, ""); if (!/^https?:\/\//.test(base)) throw Object.assign(Error("图片模型连接地址无效"), { code: "IMAGE_MODEL_UNAVAILABLE" });
    const seedream = /seedream|seededit/i.test(row.model);
    const size = typeof args?.size === "string" && /^(\d{3,4}x\d{3,4}|[1-4]K)$/i.test(args.size.trim()) ? args.size.trim() : (seedream ? "2K" : "1024x1024");
    const body = { model: row.model, prompt, n: 1, size, response_format: "b64_json", ...(seedream ? { watermark: false } : {}) };
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    signal?.addEventListener?.("abort", () => controller.abort(), { once: true });
    try {
      const response = await fetchImpl(base + "/images/generations", { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) });
      const text = await response.text(); let data = null; try { data = JSON.parse(text); } catch {}
      if (!response.ok) throw Object.assign(Error(`图片服务返回 HTTP ${response.status}：${String(data?.error?.message ?? data?.message ?? text).slice(0, 300)}`), { code: "IMAGE_HTTP" });
      const images = [];
      for (const item of (data?.data ?? []).slice(0, 4)) {
        if (typeof item?.b64_json === "string") images.push(item.b64_json.replace(/\s+/g, ""));
        else if (typeof item?.url === "string" && /^https:\/\//.test(item.url)) {
          const image = await fetchImpl(item.url, { signal: controller.signal });
          const bytes = Buffer.from(await image.arrayBuffer()); if (!image.ok || !bytes.length || bytes.length > MAX_IMAGE_BYTES) throw Object.assign(Error("图片下载失败或超过大小上限"), { code: "IMAGE_DOWNLOAD" });
          images.push(bytes.toString("base64"));
        }
      }
      if (!images.length) throw Object.assign(Error("图片服务没有返回图片"), { code: "IMAGE_EMPTY" });
      return { ok: true, status: "complete", model: row.model, provider: row.providerName ?? null, size, imageCount: images.length,
        revisedPrompt: data?.data?.[0]?.revised_prompt ?? null, images };
    } finally { clearTimeout(timer); }
  }
  return { definition: DEFINITION, available: () => imageModel() != null, currentModel: () => imageModel()?.model ?? null, execute };
}
// Model-facing copy without image bytes.
function imageModelResult(result) { if (!result || typeof result !== "object") return result; const { images: _bytes, ...rest } = result; return { ...rest, note: "图片已直接显示在回复中，不要再输出图片数据或链接。" }; }
function asImageOutputs(result, callId) {
  return require("./rea-chat-output-images.cjs").collectResponseImages((result?.images ?? []).map((b64, index) => ({ type: "image_generation_call", id: `gen_${String(callId).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60)}_${index}`, status: "completed", result: b64 })), { complete: true });
}

module.exports = { createImageGenerator, imageModelResult, asImageOutputs, IMAGE_MODEL, DEFINITION };
