/** Preserve existing MCP settings that have no control in the original editor. */
const TRANSPORT_FIELDS = new Set([
  "name", "command", "args", "env", "env_vars", "cwd", "url", "auth", "oauth",
  "scopes", "oauth_resource", "bearer_token_env_var", "http_headers", "env_http_headers",
]);

export function mcpEditorBase(server) {
  // The original editor writes the entire MCP server value. Retaining opaque
  // non-transport settings prevents an unrelated edit from deleting them.
  return Object.fromEntries(Object.entries(server).filter(([name]) => !TRANSPORT_FIELDS.has(name)));
}

export function mcpEditorRecord(entries, { preserveValues = false } = {}) {
  const pairs = [];
  for (const { key, value } of entries) {
    const name = key.trim(), content = preserveValues ? value : value.trim();
    if (name.length === 0 || !preserveValues && content.length === 0) continue;
    pairs.push([name, content]);
  }
  // JSON/config keys such as __proto__ remain ordinary own properties.
  return Object.fromEntries(pairs);
}
