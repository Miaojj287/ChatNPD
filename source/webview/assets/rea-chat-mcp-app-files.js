// Keep Blob bytes in the renderer and delegate to the original download helper.
export const MCP_APP_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;
const blobSize = Object.getOwnPropertyDescriptor(Blob.prototype, "size").get;
const blobType = Object.getOwnPropertyDescriptor(Blob.prototype, "type").get;
const signalAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted").get;
const signalReason = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "reason").get;
const filenameEncoder = new TextEncoder();

function fileError(message, code = "MCP_APP_FILE_INVALID") {
  return Object.assign(new Error(message), { code });
}

function checkSignal(signal) {
  if (signal == null) return;
  let aborted;
  try { aborted = signalAborted.call(signal); }
  catch { throw fileError("MCP 页面下载的取消信号无效"); }
  if (aborted) throw signalReason.call(signal) ?? new DOMException("下载已取消", "AbortError");
}

function readDownload(request) {
  if (request == null || typeof request !== "object") throw fileError("MCP 页面下载请求无效");
  const prototype = Object.getPrototypeOf(request);
  if (prototype !== Object.prototype && prototype !== null) throw fileError("MCP 页面下载请求无效");
  const fields = Object.getOwnPropertyDescriptors(request);
  if (!fields.blob || !Object.hasOwn(fields.blob, "value") || !fields.name || !Object.hasOwn(fields.name, "value")) {
    throw fileError("MCP 页面下载需要文件内容和文件名");
  }
  const blob = fields.blob.value, name = fields.name.value;
  if (typeof name !== "string" || name.length === 0 || name.length > 255 || name.trim() !== name
      || name === "." || name === ".." || /[\/\\\u0000-\u001f\u007f]/u.test(name)
      || filenameEncoder.encode(name).byteLength > 255) {
    throw fileError("下载文件名必须是一个不含路径的普通名称");
  }
  let size, type;
  try { size = blobSize.call(blob); type = blobType.call(blob); }
  catch { throw fileError("MCP 页面未提供有效的 Blob 文件"); }
  if (!Number.isSafeInteger(size) || size < 0 || typeof type !== "string") throw fileError("MCP 页面文件内容无效");
  if (size > MCP_APP_DOWNLOAD_MAX_BYTES) throw fileError("MCP 页面文件超过 64 MiB 下载上限", "MCP_APP_FILE_LIMIT");
  return { blob, name };
}

export function createMcpAppDownload({ assertActive, downloadBlob }) {
  if (typeof assertActive !== "function" || typeof downloadBlob !== "function") throw fileError("MCP 页面下载入口尚未连接");
  const guard = signal => {
    checkSignal(signal);
    if (assertActive() === false) throw fileError("MCP 页面的聊天或工具连接已改变", "MCP_APP_SOURCE_CHANGED");
    checkSignal(signal);
  };
  return function downloadMcpAppFile(request, signal) {
    guard(signal);
    const { blob, name } = readDownload(request);
    guard(signal);
    return downloadBlob(blob, name);
  };
}

// A file-open request reveals the file in the original desktop panel. It does
// not return file bytes to the widget or create an uploaded-file identifier.
export function createMcpAppFileOpen({ assertActive, prepareFile, hasFilePanel, openFile }) {
  return async function openMcpAppFile(path, signal) {
    const guard = () => {
      checkSignal(signal);
      if (assertActive() === false) throw fileError("插件页面来源已变化", "MCP_APP_SOURCE_CHANGED");
      checkSignal(signal);
    };
    guard();
    if (typeof path !== "string" || !path || path.length > 4096 || /[\u0000-\u001f\u007f]/u.test(path)) {
      throw fileError("插件文件路径无效");
    }
    if (!hasFilePanel()) throw fileError("当前文件预览面板尚未就绪");
    const prepared = await prepareFile(path);
    guard();
    if (!hasFilePanel()) throw fileError("当前文件预览面板已关闭");
    await openFile(prepared.path, signal);
    guard();
  };
}
