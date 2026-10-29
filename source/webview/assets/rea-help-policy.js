/** Applies to links supplied by the application UI, never user-authored content. */
export function isOfficialHelpUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return ["help.openai.com", "learn.chatgpt.com", "developers.openai.com", "privacy.openai.com", "status.openai.com"].includes(url.hostname.toLowerCase()) ||
      url.hostname === "chatgpt.com" && url.pathname.startsWith("/privacy-center");
  } catch { return false; }
}

export function isApplicationHelpLink(props) {
  return props?.initiator === "open_in_browser_bridge" && isOfficialHelpUrl(props.href);
}
