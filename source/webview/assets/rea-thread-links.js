/** Keep copied and generated chat links in the standalone application's scheme. */
const LEGACY_PREFIX = "codex://threads/";
const LOCAL_PREFIX = "chatnpd://threads/";

/**
 * Only converts a thread URL. The stock route parser remains responsible for
 * the thread identifier, host/access fields and whether the route is allowed.
 */
export function localThreadHref(value) {
  if (typeof value !== "string") return null;
  const href = value.trim();
  if (href.length > 32768 || /\s/.test(href) ||
      !href.startsWith(LEGACY_PREFIX) && !href.startsWith(LOCAL_PREFIX)) return null;
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.hostname !== "threads" || url.username || url.password || url.port ||
      !["codex:", "chatnpd:"].includes(url.protocol)) return null;
  return href.startsWith(LEGACY_PREFIX) ? LOCAL_PREFIX + href.slice(LEGACY_PREFIX.length) : href;
}

/** Feed the original parser its supported scheme without changing route data. */
export function legacyThreadHref(value) {
  const local = localThreadHref(value);
  return local == null ? null : LEGACY_PREFIX + local.slice(LOCAL_PREFIX.length);
}

/** Thread IDs supplied by the original typed model cannot contain URL delimiters. */
export function createLocalThreadHref(threadId) {
  if (typeof threadId !== "string" || !threadId || threadId.length > 1024 ||
      /[\s\/?#\\\u0000-\u001f\u007f]/.test(threadId)) throw Error("Invalid thread identifier");
  return LOCAL_PREFIX + encodeURIComponent(threadId);
}
