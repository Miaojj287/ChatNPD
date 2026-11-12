import { i as dispatchOriginalAction, n as initializeOriginalActions,
  reaOriginalCopyPayload as originalCopyPayload, reaOriginalFollowUpPayload as originalFollowUpPayload } from "./inline-dil-actions-4f53f62afc08.js";

const encoder = new TextEncoder();
const MAX_ACTION_BYTES = 262144;
export const nativeClientActionNames = Object.freeze([
  "copy", "open_url", "issue_new_turn", "open_image_generation_composer",
  "open_image_lightbox", "open_video_lightbox", "log_event",
]);
const available = new Set(nativeClientActionNames);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
// This discriminator is the pinned E dispatcher's actual contract. A nonstring
// payload.action must not shadow an otherwise valid action.type.
export const nativeActionName = action => typeof action?.payload?.action === "string" ? action.payload.action : action?.type;

/** Original schemas and dispatcher own client payload interpretation. The
 * supplied host keeps current Chat identity, confirmation and local I/O. */
export function createNativeActionHandlers({ onAction, isCurrent, confirmIssueNewTurn, canOpenUrl, onUnavailable, safeUrls = [], claimInteraction }) {
  initializeOriginalActions();
  const current = () => typeof isCurrent === "function" && isCurrent() === true;
  const claim = () => current() && (typeof claimInteraction !== "function" || claimInteraction() === true);
  const call = (type, payload) => {
    if (!current() || typeof onAction !== "function") return Promise.reject(Error("当前聊天已改变，操作未执行"));
    return Promise.resolve(onAction({ type, payload }));
  };
  const unavailable = type => {
    const error = Error(`此动态操作暂未连接：${type || "未知操作"}`);
    onUnavailable?.(error);
    return Promise.reject(error);
  };
  const copy = value => {
    const parsed = originalCopyPayload.safeParse({ value });
    if (!parsed.success) return Promise.reject(TypeError("复制内容无效"));
    if (parsed.data.value == null) return Promise.resolve(false);
    const text = parsed.data.value.toString();
    return encoder.encode(text).byteLength <= MAX_ACTION_BYTES ? call("copy", { value: text }) : Promise.reject(TypeError("复制内容过长"));
  };
  const followUp = async value => {
    const payload = typeof value === "string" ? { query: value } : value;
    const parsed = originalFollowUpPayload.safeParse(payload);
    if (!parsed.success) throw Error("动态回复的后续消息无效");
    const serialized = JSON.stringify(parsed.data);
    if (encoder.encode(serialized).byteLength > 32768) throw Error("动态回复的后续消息过长");
    const request = JSON.parse(serialized);
    if (!current() || typeof confirmIssueNewTurn !== "function"
      || await confirmIssueNewTurn(request.query, request) !== true || !current()) return false;
    await call("issue_new_turn", request);
    return true;
  };
  const openUrl = (value, options = {}) => {
    let url;
    try { url = new URL(value); } catch { return Promise.reject(TypeError("链接无效")); }
    const allowed = typeof canOpenUrl === "function" ? canOpenUrl(url.href, safeUrls) === true : safeUrls.includes(url.href);
    return ["https:", "http:"].includes(url.protocol) && allowed
      ? call("open_url", { url: url.href, ...(options.require_safe_url_confirmation === true ? { require_safe_url_confirmation: true } : {}) })
      : Promise.reject(TypeError("此链接尚未通过校验"));
  };
  const runAction = async action => {
    const name = nativeActionName(action);
    if (!record(action) || action.handler === "server" || !available.has(name)) return unavailable(name);
    if (!current()) throw Error("当前聊天已改变，操作未执行");
    // Analytics are intentionally local. No account event is declared sent.
    if (name === "log_event") return undefined;
    // The original frame establishes a capability from a trusted interaction.
    // Claim it synchronously once, before a confirmation or other async work.
    // Legacy raw trees keep their own renderer event path and do not use this frame.
    if (!claim()) return false;
    if (name === "copy") {
      const parsed = originalCopyPayload.safeParse(action.payload);
      return parsed.success ? copy(parsed.data.value) : Promise.reject(TypeError("复制内容无效"));
    }
    let pending;
    await dispatchOriginalAction(action, {
      openUrl: url => { pending = openUrl(url, action.payload); },
      issueNewTurn: () => { pending = followUp(action.payload); },
      openImageLightbox: () => { pending = call("open_image_lightbox", action.payload); },
      openVideoLightbox: () => { pending = call("open_video_lightbox", action.payload); },
    });
    return pending === undefined ? false : await pending;
  };
  return { copy: value => claim() ? copy(value) : Promise.resolve(false),
    openUrl: (url, options) => claim() ? openUrl(url, options) : Promise.resolve(false),
    issueNewTurn: value => claim() ? followUp(value) : Promise.resolve(false), runAction, unavailable };
}
