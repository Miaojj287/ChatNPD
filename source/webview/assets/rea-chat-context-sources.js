// Preserve source fields, not instructions or component programs. The UI
// supplies the shipped normalizers; this projection remains usable offline.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const text = (value, max = 1024) => typeof value === "string" && !value.includes("\0") ? value.slice(0, max) : null;
const sha = value => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
const uuid = value => typeof value === "string" && /^[a-f0-9-]{36}$/i.test(value);
function reference(value, depth = 0) {
  if (!record(value) || depth > 6 || value.style === "hidden") return null;
  const out = {};
  for (const key of ["type", "title", "label", "reason", "snippet", "attribution", "url", "category", "source_type", "retrieval_origin", "conversation_context_type", "citation_uuid", "memory_id", "matched_text"]) {
    const field = text(value[key], key === "snippet" || key === "reason" ? 4000 : 1024); if (field != null) out[key] = field;
  }
  for (const key of ["deleted", "pub_date", "index"]) if (typeof value[key] === "boolean" || typeof value[key] === "number" && Number.isFinite(value[key])) out[key] = value[key];
  for (const key of ["item", "citation"]) if (record(value[key])) out[key] = reference(value[key], depth + 1);
  for (const key of ["sources", "items", "fallback_items", "source_content_references"]) if (Array.isArray(value[key])) out[key] = value[key].slice(0, 128).map(value => reference(value, depth + 1)).filter(Boolean);
  return out;
}
export function snapshotChatContextMetadata(message) {
  if (message?.contextSourceMetadata?.version === 1) return message.contextSourceMetadata;
  const metadata = message?.dynamicContent ?? {}, references = list(metadata.contentReferences ?? metadata.content_references)
    .flatMap(value => [value, ...list(value?.source_content_references)]).slice(0, 256).map(value => reference(value)).filter(Boolean);
  const citations = list(metadata.conversation_context_citation_metadata).slice(0, 128).map(value => reference(value)).filter(Boolean);
  const skillMetadata = value => {
    const out = {};
    for (const key of ["skill_name", "skill_id", "skill_plugin_id", "skill_plugin_name"]) { const field = text(value?.[key], 512); if (field != null) out[key] = field; }
    return out.skill_name ? { metadata: out } : null;
  };
  const skills = [skillMetadata(metadata), ...list(message?.replyContent?.rounds).flatMap(round => list(round.items).filter(item => item.kind !== "private-reasoning").map(item => skillMetadata(item.sourceMetadata)))].filter(Boolean).slice(0, 128);
  const mask = metadata.pca_source_filter_mask;
  const pca_source_filter_mask = record(mask) ? { version: mask.version, status: mask.status,
    urls: list(mask.urls).slice(0, 256).map(value => text(value, 1024)).filter(Boolean),
    ...(Array.isArray(mask.filtered_source_types) ? { filtered_source_types: mask.filtered_source_types.filter(value => ["convos", "files", "gmail"].includes(value)) } : {}) } : null;
  return { version: 1, references, metadata: { conversation_context_citation_metadata: citations, ...(pca_source_filter_mask ? { pca_source_filter_mask } : {}) }, skills };
}
export function collectChatContextSources(message, sourceContext = [], { memorySources, skillSources } = {}) {
  const found = new Map();
  for (const value of [...list(sourceContext).slice(-64), message]) {
    if (!record(value)) continue;
    const messageId = value.messageId ?? value.id, prior = value !== message;
    const metadata = snapshotChatContextMetadata(value);
    const deleted = new Set([...metadata.references, ...list(metadata.metadata?.conversation_context_citation_metadata)]
      .filter(entry => entry.deleted === true || entry.citation?.deleted === true).map(entry => entry.citation_uuid ?? entry.citation?.citation_uuid).filter(Boolean));
    for (const [key, source] of found) if (source.citationUuid && deleted.has(source.citationUuid)) found.delete(key);
    const provider = [
      ...(memorySources?.({ contentReferences: metadata.references, metadata: metadata.metadata, messageId }) ?? []),
      ...(skillSources?.(metadata.skills) ?? []),
    ];
    for (const source of provider) {
      if (!["memory", "skill"].includes(source.kind) || !text(source.key) || !text(source.label)) continue;
      const next = { ...source, prior, sourceMessageId: messageId, localMessageId: messageId, evidence: "provider-context-citation" };
      const previous = found.get(source.key);
      if (!previous || previous.prior && !prior) found.set(source.key, next);
    }
    for (const [index, observation] of list(value.research).slice(0, 128).entries()) {
      const result = observation?.result, source = result?.source;
      if (observation?.tool !== "read_local_context" || result?.origin !== "chatnpd-local-read" || result.ok !== true || result.status !== "complete" || !record(source)
        || !uuid(messageId) || !["memory", "skill"].includes(source.kind) || !text(source.key) || !text(source.label) || !sha(source.revision) || !sha(source.contentSha256) || !sha(source.excerptSha256)
        || typeof result.content !== "string" || result.content.length > 30000) continue;
      const next = { ...source, prior, sourceMessageId: messageId, localMessageId: messageId, observationIndex: index,
        retrievedAt: result.retrievedAt, evidence: "actual-local-context-read", localContext: true };
      found.set(source.key, next);
    }
  }
  return [...found.values()].slice(0, 256);
}
