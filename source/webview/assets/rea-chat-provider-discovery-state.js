// A directory result belongs to the exact edited connection and target.
// Model brands reported inside that directory do not select another connection.
export function modelDiscoveryDraftBinding(draft) {
  if (!draft || typeof draft.baseUrl !== "string" || typeof draft.wireApi !== "string") return null;
  try {
    const url = new URL(draft.baseUrl.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    const baseUrl = url.href.replace(/\/+$/, "");
    return { providerId: draft.providerId ?? null, baseUrl, wireApi: draft.wireApi, modelsEndpoint: new URL(`${baseUrl}/models`).href };
  } catch { return null; }
}

export function modelDiscoveryMatchesDraft(result, draft) {
  const expected = modelDiscoveryDraftBinding(draft), actual = result?.sourceBinding;
  return !!expected && !!actual && ["providerId", "baseUrl", "wireApi", "modelsEndpoint"].every(key => actual[key] === expected[key]);
}

export function isArkConnection(draft) {
  try { return new URL(draft?.baseUrl).hostname === "ark.cn-beijing.volces.com"; } catch { return false; }
}

export function modelDiscoveryFailureMessage(error, draft) {
  const raw = typeof error?.message === "string" ? error.message : "无法读取模型目录，请检查当前连接。";
  const message = raw.replace(/^Error invoking remote method ['"]rea:chat-provider:(?:fetch-models|test-model)['"]:\s*(?:ModelDiscoveryError:\s*|Error:\s*)?/, "");
  return `${draft?.name || "当前连接"}：${message}`;
}
