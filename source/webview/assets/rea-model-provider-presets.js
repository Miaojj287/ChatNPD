// Official provider base URLs; model IDs are only imported from the service
// or supplied explicitly by the user. No built-in invented model catalogue.
// Icons: LobeHub brand-colour marks (MIT); OpenAI and Anthropic marks are
// monochrome by brand and follow the theme colour (so is Ollama). LM Studio uses
// its brand gradient (#6C78EF to #4F14BE) on the LobeHub mark.
export const MODEL_PROVIDER_PRESETS = Object.freeze([
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", wireApi: "responses", icon: "./openai_logo_regular-ceb75a1754fa.svg" },
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", wireApi: "anthropic-messages", icon: "./rea-model-provider-anthropic.svg" },
  { id: "glm", name: "GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", wireApi: "openai-chat-completions", icon: "./rea-model-provider-glm-color.svg", colorIcon: true },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", wireApi: "openai-chat-completions", icon: "./rea-model-provider-deepseek-color.svg", colorIcon: true },
  { id: "doubao", name: "豆包", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", wireApi: "openai-chat-completions", icon: "./rea-model-provider-doubao-color.svg", colorIcon: true },
  { id: "minimax", name: "MiniMax", baseUrl: "https://api.minimax.cn/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-minimax-color.svg", colorIcon: true },
  { id: "qwen", name: "Qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-qwen.svg", colorIcon: true },
  { id: "kimi", name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-kimi.svg" },
  // Local inference servers (QwenPaw ollama/lmstudio): OpenAI-compatible,
  // no API key, models come from the running service.
  { id: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-ollama.svg", local: true, manualModels: false },
  { id: "lmstudio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-lmstudio-color.svg", colorIcon: true, local: true },
]);
export function modelProviderPreset(value) {
  if (value?.providerType && value.providerType !== "custom") return MODEL_PROVIDER_PRESETS.find(row => row.id === value.providerType) ?? null;
  return MODEL_PROVIDER_PRESETS.find(row => row.baseUrl === value?.baseUrl?.replace(/\/+$/, "") || row.name.toLowerCase() === value?.name?.toLowerCase()) ?? null;
}
// Hints shown when a local service cannot be reached (QwenPaw doctor hints).
export function localServiceHint(preset) {
  if (preset?.id === "ollama") return "请确认 Ollama 已启动（打开 Ollama 应用或运行 ollama serve），并已用 ollama pull 下载模型。";
  if (preset?.id === "lmstudio") return "请在 LM Studio 中加载模型，并在“开发者”页启动本地服务器（默认端口 1234）。";
  return "";
}
// Ollama accepts its server address with or without /v1; requests use /v1.
export function normalizeLocalBaseUrl(preset, baseUrl) {
  if (preset?.id !== "ollama" || typeof baseUrl !== "string") return baseUrl;
  try { const url = new URL(baseUrl.trim()); if (url.pathname === "/" || url.pathname === "") { url.pathname = "/v1"; return url.href.replace(/\/+$/, ""); } } catch {}
  return baseUrl;
}
