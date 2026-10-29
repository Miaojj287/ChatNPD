const statusVariants = Object.freeze([
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
]);

function ownData(value, key) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor != null && "value" in descriptor ? descriptor.value : undefined;
}

export function modelServiceHttpStatus(errorInfo) {
  const variants = statusVariants.filter(key => ownData(errorInfo, key) !== undefined);
  if (variants.length !== 1) return null;
  const status = ownData(ownData(errorInfo, variants[0]), "httpStatusCode");
  return Number.isInteger(status) && (status === 503 || status === 403) ? status : null;
}

export function modelServiceRetryProgress(item) {
  const attempt = ownData(item, "reconnectAttempt");
  const maxAttempts = ownData(item, "reconnectMaxAttempts");
  return Number.isSafeInteger(attempt) && Number.isSafeInteger(maxAttempts) &&
    attempt >= 1 && maxAttempts >= attempt ? { attempt, maxAttempts } : null;
}

export function modelServiceErrorPresentation(errorInfo, options = {}) {
  const status = modelServiceHttpStatus(errorInfo);
  if (status == null) return null;
  const chinese = typeof options.locale === "string" && /^zh(?:-|$)/i.test(options.locale);
  const retrying = options.retrying === true;
  const progress = retrying && options.hasProgress === true;
  const id = `chatnpd.modelServiceError.http${status}.${retrying ? progress ? "retryingProgress" : "retrying" : "failed"}`;
  let defaultMessage;
  if (status === 503) {
    defaultMessage = chinese
      ? retrying ? progress ? "模型服务暂不可用（HTTP 503），正在重试 {progress}…" : "模型服务暂不可用（HTTP 503），正在重试…" : "模型服务暂不可用（HTTP 503）。可稍后重试。"
      : retrying ? progress ? "Model service temporarily unavailable (HTTP 503), retrying {progress}…" : "Model service temporarily unavailable (HTTP 503), retrying…" : "Model service temporarily unavailable (HTTP 503). Try again later.";
  } else {
    defaultMessage = chinese
      ? retrying ? progress ? "模型服务拒绝了此请求（HTTP 403），正在重试 {progress}…" : "模型服务拒绝了此请求（HTTP 403），正在重试…" : "模型服务拒绝了此请求（HTTP 403）。请确认服务访问权限后重试。"
      : retrying ? progress ? "Model service refused this request (HTTP 403), retrying {progress}…" : "Model service refused this request (HTTP 403), retrying…" : "Model service refused this request (HTTP 403). Check service access before retrying.";
  }
  return {
    httpStatusCode: status,
    retrying,
    message: {
      id,
      defaultMessage,
      description: "Model service status from structured ChatNPD error information; no status is inferred from message text.",
    },
  };
}
