/** Localized defaults only; existing Intl catalog translations keep precedence. */
export function floatingChatPresentationMessage(isCompact, locale) {
  const parts = typeof locale === "string" ? locale.replaceAll("_", "-").toLowerCase().split("-") : [];
  let language = "en";
  if (parts[0] === "zh") {
    const script = parts.find(part => part === "hans" || part === "hant");
    const traditional = script ? script === "hant" : parts.some(part => ["tw", "hk", "mo"].includes(part));
    language = traditional ? "zh-hant" : "zh-hans";
  }
  const labels = language === "zh-hant"
    ? ["展開浮動聊天", "顯示緊湊浮動聊天"]
    : language === "zh-hans"
      ? ["展开浮动聊天", "显示紧凑浮动聊天"]
      : ["Expand floating chat", "Show compact floating chat"];
  return isCompact ? {
    id: "quickChat.expandFloatingChat",
    defaultMessage: labels[0],
    description: "Accessible label for expanding a compact floating chat",
  } : {
    id: "quickChat.showCompactFloatingChat",
    defaultMessage: labels[1],
    description: "Accessible label for collapsing a floating chat",
  };
}
