import { i as dispatchOriginalAction, n as initializeOriginalActions } from "./inline-dil-actions-4f53f62afc08.js";
import { t as OriginalImageLightbox, n as initializeOriginalImageLightbox } from "./chatgpt-image-lightbox-ee8020bc2a57.js";

const MAX_BYTES = 1048576;
const encoder = new TextEncoder();

function imageUrl(raw) {
  if (typeof raw !== "string" || !raw || raw.includes("\0")) return null;
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(raw)) return encoder.encode(raw).byteLength <= MAX_BYTES ? raw : null;
  if (raw.length > 4096) return null;
  try {
    const url = new URL(raw), host = url.hostname.toLowerCase();
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
      || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")
      || host.startsWith("[") || /^(?:0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)
      || [...url.searchParams.keys()].some(k => /^(?:access_token|api_key|apikey|token|secret)$/i.test(k))) return null;
    return url.href;
  } catch { return null; }
}

/** Use the shipped action parser and full gallery viewer. No account asset
 * resolver, favorites, engagement context or upload action is supplied. */
export async function prepareNativeImageViewer(payload) {
  let bytes;
  try { bytes = encoder.encode(JSON.stringify(payload)).byteLength; } catch { throw Error("图片查看信息无法读取"); }
  if (bytes > MAX_BYTES || !Array.isArray(payload?.images) || !payload.images.length || payload.images.length > 16) throw Error("图片查看列表无效或超过限制");
  if (!Number.isInteger(payload.selected_index) || payload.selected_index < 0 || payload.selected_index >= payload.images.length) throw Error("请选择当前列表中的图片");
  initializeOriginalActions();
  let request;
  await dispatchOriginalAction({ type: "open_image_lightbox", payload }, { openImageLightbox: value => { request = value; } });
  if (!request?.images?.length || request.images.length !== payload.images.length) throw Error("原生图片列表无法读取");
  const images = request.images.map(image => {
    const src = imageUrl(image.src), fallbackSrc = image.fallbackSrc == null ? null : imageUrl(image.fallbackSrc);
    if (!src || image.fallbackSrc != null && !fallbackSrc) throw Error("图片地址不可用于当前查看器");
    // Media URLs remain inside the original image renderer and its resource
    // policy. The viewer never resolves private file IDs or local file paths.
    return { ...image, src, fallbackSrc, destinationUrl: null,
      title: typeof image.title === "string" ? image.title.slice(0, 512) : null };
  });
  return { images, selectedIndex: request.selectedIndex, viewOnly: true };
}

export function useNativeImageViewer({ React, identity, isCurrent }) {
  const [viewer, setViewer] = React.useState(null);
  const current = React.useRef(null), generation = React.useRef(0);
  current.current = { identity, isCurrent };
  React.useEffect(() => { generation.current++; setViewer(null); }, [identity]);
  React.useEffect(() => () => { generation.current++; }, []);
  const open = React.useCallback(async payload => {
    const expected = current.current.identity, version = generation.current;
    if (current.current.isCurrent?.() !== true) throw Error("当前聊天已改变，图片未打开");
    const request = await prepareNativeImageViewer(payload);
    if (generation.current !== version || current.current.identity !== expected || current.current.isCurrent?.() !== true) throw Error("当前回复已改变，图片未打开");
    initializeOriginalImageLightbox();
    setViewer({ identity: expected, request });
    return true;
  }, []);
  const close = React.useCallback(() => { generation.current++; setViewer(null); }, []);
  const visible = viewer?.identity === identity && isCurrent?.() === true;
  return { open, close, view: visible ? React.createElement(OriginalImageLightbox, {
    request: viewer.request, onClose: close,
  }) : null };
}
