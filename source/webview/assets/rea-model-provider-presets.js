// Official provider base URLs; model IDs are only imported from the service
// or supplied explicitly by the user. No built-in invented model catalogue.
export const MODEL_PROVIDER_PRESETS = Object.freeze([
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", wireApi: "responses", icon: "./openai_logo_regular-ceb75a1754fa.svg" },
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", wireApi: "anthropic-messages", icon: "./rea-model-provider-anthropic.svg" },
  { id: "glm", name: "GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", wireApi: "openai-chat-completions", icon: "./rea-model-provider-glm.svg" },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", wireApi: "openai-chat-completions", icon: "./rea-model-provider-deepseek.svg" },
  { id: "doubao", name: "豆包", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", wireApi: "openai-chat-completions", icon: "./rea-model-provider-doubao.svg" },
  { id: "minimax", name: "MiniMax", baseUrl: "https://api.minimax.cn/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-minimax.svg" },
  { id: "qwen", name: "Qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-qwen.svg", colorIcon: true },
  { id: "kimi", name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-kimi.svg" },
  // Amazon Bedrock OpenAI-compatible Chat Completions endpoint; authenticated
  // by a Bedrock API key sent as Bearer (no SigV4). Base URL derives from region.
  { id: "bedrock", name: "Amazon Bedrock", baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1", wireApi: "openai-chat-completions", icon: "./rea-model-provider-bedrock.svg", regionBaseUrl: region => `https://bedrock-runtime.${region}.amazonaws.com/openai/v1` },
]);
export const BEDROCK_REGION_PATTERN = /^[a-z]{2}(?:-gov)?-[a-z]+-\d$/;
export function bedrockRegionFromBaseUrl(baseUrl) {
  try { return new URL(baseUrl).hostname.match(/^bedrock-runtime\.([a-z0-9-]+)\.amazonaws\.com$/)?.[1] ?? ""; } catch { return ""; }
}
export function modelProviderPreset(value) {
  if (value?.providerType && value.providerType !== "custom") return MODEL_PROVIDER_PRESETS.find(row => row.id === value.providerType) ?? null;
  return MODEL_PROVIDER_PRESETS.find(row => row.baseUrl === value?.baseUrl?.replace(/\/+$/, "") || row.name.toLowerCase() === value?.name?.toLowerCase()) ?? null;
}
