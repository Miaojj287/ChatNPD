// Official provider base URLs; model IDs are only imported from the service
// or supplied explicitly by the user. No built-in invented model catalogue.
// Icons: LobeHub brand-colour marks (MIT); OpenAI and Anthropic marks are
// monochrome by brand and follow the theme colour.
export const MODEL_PROVIDER_PRESETS = Object.freeze([
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", wireApi: "responses", icon: "./openai_logo_regular-ceb75a1754fa.svg" },
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", wireApi: "anthropic-messages", icon: "./rea-model-provider-anthropic.svg" },
  { id: "glm", name: "GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", wireApi: "openai-chat-completions", icon: "./rea-model-provider-glm-color.svg", colorIcon: true },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", wireApi: "openai-chat-completions", icon: "./rea-model-provider-deepseek-color.svg", colorIcon: true },
  { id: "doubao", name: "豆包", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", wireApi: "openai-chat-completions", icon: "./rea-model-provider-doubao-color.svg", colorIcon: true },
  { id: "minimax", name: "MiniMax", baseUrl: "https://api.minimax.cn/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-minimax-color.svg", colorIcon: true },
  { id: "qwen", name: "Qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-qwen.svg", colorIcon: true },
  { id: "kimi", name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-kimi.svg" },
]);
export function modelProviderPreset(value) {
  if (value?.providerType && value.providerType !== "custom") return MODEL_PROVIDER_PRESETS.find(row => row.id === value.providerType) ?? null;
  return MODEL_PROVIDER_PRESETS.find(row => row.baseUrl === value?.baseUrl?.replace(/\/+$/, "") || row.name.toLowerCase() === value?.name?.toLowerCase()) ?? null;
}
