import { i as dispatchOriginalAction, n as initializeOriginalActions } from "./inline-dil-actions-4f53f62afc08.js";

const MAX_VIDEO_BYTES = 16384;
const encoder = new TextEncoder();
let originalVideoViewer;

function loadOriginalVideoViewer() {
  return originalVideoViewer ??= import("./chatgpt-video-lightbox-43fa9ccd4f6d.js")
    .then(module => module.ChatGptVideoLightbox)
    .catch(error => { originalVideoViewer = undefined; throw error; });
}

/** The original action parser supplies the actual selected item. The viewer
 * builds only its fixed YouTube embed/thumbnail URLs from reviewed IDs. */
export async function prepareNativeVideoViewer(payload) {
  let bytes;
  try { bytes = encoder.encode(JSON.stringify(payload)).byteLength; } catch { throw Error("视频查看信息无法读取"); }
  if (!Number.isInteger(bytes) || bytes > MAX_VIDEO_BYTES || !Array.isArray(payload?.videos)
    || payload.videos.length < 1 || payload.videos.length > 8) throw Error("视频查看列表无效或超过限制");
  const ids = new Set();
  for (const video of payload.videos) {
    if (video?.provider !== "youtube" || typeof video.provider_video_id !== "string"
      || !/^[A-Za-z0-9_-]{11}$/.test(video.provider_video_id)) throw Error("当前视频查看器仅支持有效的YouTube视频标识");
    if (ids.has(video.provider_video_id)) throw Error("视频列表含重复项目，请保留一份后查看");
    ids.add(video.provider_video_id);
    if (video.title != null && (typeof video.title !== "string" || video.title.length > 512 || video.title.includes("\0"))) throw Error("视频标题无效或过长");
  }
  if (typeof payload.video_id !== "string" || !ids.has(payload.video_id)) throw Error("请选择当前列表中的视频");
  initializeOriginalActions();
  let request;
  await dispatchOriginalAction({ type: "open_video_lightbox", payload }, {
    openVideoLightbox: value => { request = value; },
  });
  if (!request?.videos?.length || request.videos.length !== payload.videos.length
    || request.videos[request.selectedIndex]?.videoId !== payload.video_id) throw Error("原生视频列表无法读取");
  return request;
}

export function useNativeVideoViewer({ React, identity, isCurrent }) {
  const [viewer, setViewer] = React.useState(null);
  const current = React.useRef(null), generation = React.useRef(0);
  current.current = { identity, isCurrent };
  React.useEffect(() => { generation.current++; setViewer(null); }, [identity]);
  React.useEffect(() => () => { generation.current++; }, []);
  const open = React.useCallback(async payload => {
    const expected = current.current.identity, version = generation.current;
    const stillCurrent = () => generation.current === version && current.current.identity === expected
      && current.current.isCurrent?.() === true;
    if (!stillCurrent()) throw Error("当前聊天已改变，视频未打开");
    const request = await prepareNativeVideoViewer(payload);
    if (!stillCurrent()) throw Error("当前回复已改变，视频未打开");
    const Component = await loadOriginalVideoViewer();
    if (!stillCurrent()) throw Error("当前回复已改变，视频未打开");
    setViewer({ identity: expected, request, Component });
    return true;
  }, []);
  const close = React.useCallback(() => { generation.current++; setViewer(null); }, []);
  const visible = viewer?.identity === identity && isCurrent?.() === true;
  return { open, close, view: visible ? React.createElement(viewer.Component, {
    request: viewer.request, onClose: close,
  }) : null };
}
