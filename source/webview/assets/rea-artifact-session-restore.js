/** Persist local live editors and recover their cards from completed tool results. */
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const artifactRef = /^artifact_[A-Za-z0-9_-]{1,160}$/;
function params(value) {
  if (!value || typeof value !== "object" ||
      !artifactRef.test(value.artifactRef) || value.artifactRef.startsWith("artifact_external_") ||
      typeof value.hostId !== "string" || !value.hostId || value.hostId.length > 200 ||
      !uuid.test(value.threadId) || !["spreadsheet", "presentation"].includes(value.kind)) return null;
  const title = typeof value.title === "string" ? value.title.slice(0, 500) :
    value.kind === "presentation" ? "幻灯片" : "工作表";
  return { artifactRef: value.artifactRef, hostId: value.hostId,
    threadId: value.threadId, kind: value.kind, title };
}
export function artifactSessionDescriptor(value) {
  const p = params(value);
  if (!p) return undefined;
  return { kind: "artifact-session", payloadVersion: 1,
    tabId: `artifact-session:${p.hostId}:${p.threadId}:${p.artifactRef}`, params: p };
}
export function artifactSessionDurableRoute({ open, isAvailable }) {
  return {
    version: 1,
    serialize(_scope, value) { return artifactSessionDescriptor(value); },
    async restore({ descriptor, scope, target, insertPosition, revealAndFocus, isDisconnected }) {
      if (isDisconnected()) return true;
      const expected = artifactSessionDescriptor(descriptor?.params);
      if (!expected || descriptor.kind !== expected.kind || descriptor.payloadVersion !== 1 ||
          descriptor.tabId !== expected.tabId || !isAvailable(expected.params.hostId)) return false;
      return await open(scope, expected.params, { target, insertPosition, revealAndFocus }) !== "unavailable";
    },
  };
}
export function artifactSessionsFromToolItems(items, existing = []) {
  const resources = [...existing];
  const seen = new Set(resources.map(value => value.artifactRef));
  for (const item of items ?? []) {
    if (item?.type !== "mcp-tool-call" || !(item.completed === true || item.status === "completed") ||
        item.invocation?.server !== "artifact_session" || item.invocation?.tool !== "js" ||
        item.result?.type !== "success") continue;
    const meta = item.result.raw?._meta?.["codex/artifactSession"];
    const value = meta?.artifact;
    if (meta?.schema !== "openai.artifact-session.result/v1" || meta.ok !== true ||
        !value || typeof value.ref !== "string" || !artifactRef.test(value.ref) ||
        value.ref.startsWith("artifact_external_") || !["spreadsheet", "presentation"].includes(value.kind) ||
        !Number.isInteger(value.stateVersion) || value.stateVersion < 0 || seen.has(value.ref)) continue;
    resources.push({ type: "artifact-session", artifactRef: value.ref, kind: value.kind,
      ...(typeof value.title === "string" ? { title: value.title.slice(0, 500) } : {}) });
    seen.add(value.ref);
  }
  return resources;
}
