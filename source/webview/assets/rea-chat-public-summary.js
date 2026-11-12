/** Read only the public summary parts saved for this exact local reply. */
export function publicChatSummaries(message) {
  const content = message?.replyContent;
  if (content?.version !== 1 || content.localMessageId !== message?.id || !Array.isArray(content.rounds)) {
    const text = message?.activity?.reasoningSummary;
    return { rows: typeof text === "string" && text.trim() ? [{ key: "legacy-public-summary", text,
      streaming: message.status === "streaming", excerpt: false }] : [], unavailableText: false };
  }
  const rows = [], seen = new Set();
  let hasRecordedSummary = false, unavailableText = false;
  for (const round of content.rounds.slice(0, 12)) {
    for (const item of (Array.isArray(round.items) ? round.items : []).slice(0, 512)) {
      if (item?.kind !== "reasoning-summary") continue;
      hasRecordedSummary = true;
      if (round.presentation === "withheld-unverified") continue;
      for (const part of (Array.isArray(item.parts) ? item.parts : [])) {
        if (part?.kind !== "summary") continue;
        if (typeof part.text !== "string") { unavailableText ||= part.textRetained === false; continue; }
        if (!part.text.trim()) continue;
        const key = JSON.stringify([round.roundIndex, item.outputIndex, item.providerItemId, part.contentIndex]);
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ key, text: part.text, excerpt: part.excerpt === true,
          streaming: message.status === "streaming" && item.status === "streaming" });
      }
    }
  }
  // Older replies keep their existing public summary. Once typed summary
  // records exist, withheld or missing parts cannot reveal a legacy fallback.
  if (!hasRecordedSummary) {
    const text = message?.activity?.reasoningSummary;
    if (typeof text === "string" && text.trim()) rows.push({ key: "legacy-public-summary", text,
      streaming: message.status === "streaming", excerpt: false });
  }
  return { rows, unavailableText };
}
