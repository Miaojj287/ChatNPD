"use strict";

/** Keep literal video references from the returned HTML. Script templates,
 * comments and arbitrary IDs in prose are not observed embedded players. */
function pageVideos(raw, base, { resolveUrl, decode, text } = {}) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 2 * 1024 * 1024
    || typeof resolveUrl !== "function" || typeof decode !== "function" || typeof text !== "function") return [];
  const html = raw.replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  const found = new Map();
  const attribute = (attrs, name) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i").exec(attrs)?.[2];
  const reference = (value, title, kind) => {
    const sourceUrl = typeof value === "string" ? resolveUrl(value) : null;
    if (!sourceUrl) return;
    let url; try { url = new URL(sourceUrl); } catch { return; }
    const host = url.hostname.toLowerCase();
    let id;
    if (["www.youtube.com", "youtube.com", "m.youtube.com", "www.youtube-nocookie.com", "youtube-nocookie.com"].includes(host)) {
      id = /^\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1]
        ?? (url.pathname === "/watch" ? url.searchParams.get("v") : null);
    } else if (host === "youtu.be") id = /^\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1];
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(id)) return;
    const label = title?.trim().slice(0, 512);
    const previous = found.get(id);
    if (previous) { if (!previous.title && label) { previous.title = label; previous.titleSource = kind; } return; }
    if (found.size >= 8) return;
    found.set(id, { provider: "youtube", provider_video_id: id,
      ...(label ? { title: label, titleSource: kind } : {}),
      url: `https://www.youtube.com/watch?v=${id}`, observedUrl: sourceUrl,
      sourceUrl: base, observation: kind, playbackVerified: false });
  };
  let scanned = 0;
  for (const match of html.matchAll(/<iframe\b([^>]*)>/gi)) {
    if (++scanned > 1000) break;
    const src = attribute(match[1], "src"), title = attribute(match[1], "title");
    reference(src, title == null ? null : decode(title), "iframe");
  }
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (++scanned > 1000) break;
    reference(attribute(match[1], "href"), text(match[2]), "link");
  }
  // Google's returned article HTML declares these real player elements; no
  // script is run and unrelated video IDs in data or recommendations are not used.
  let googleArticle = false;
  try { googleArticle = new URL(base).hostname.toLowerCase() === "blog.google"; } catch { /* No known article host. */ }
  if (googleArticle) for (const match of html.matchAll(/<uni-youtube-player-article\b([^>]*)>/gi)) {
    if (++scanned > 1000) break;
    const id = attribute(match[1], "video-id");
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    const subtitle = attribute(match[1], "subtitle"), alt = attribute(match[1], "thumbnail-alt");
    const title = subtitle ? text(decode(subtitle)) : alt ? decode(alt) : null;
    const canonical = `https://www.youtube.com/watch?v=${id}`;
    reference(canonical, title, "google-article-player");
    const video = found.get(id);
    if (!video || video.observation !== "google-article-player") continue;
    // Only the ID is literal in the component. The watch URL is derived from
    // YouTube's declared player ID, not reported as an observed page hyperlink.
    delete video.observedUrl;
    video.sourceAttribute = "video-id";
    video.derivedUrl = true;
    const thumbnail = attribute(match[1], "video-image-url-desktop")
      ?? attribute(match[1], "video-image-url-mobile");
    const thumbnailUrl = typeof thumbnail === "string" ? resolveUrl(thumbnail) : null;
    if (thumbnailUrl) video.thumbnail_url = thumbnailUrl;
  }
  return [...found.values()];
}

module.exports = { pageVideos };
