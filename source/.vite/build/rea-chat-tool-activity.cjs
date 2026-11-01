"use strict";

const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const bounded = (value, maximum = 500) => typeof value === "string" && !value.includes("\0") ? value.slice(0, maximum) : null;
function publicUrl(value) {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password
      || [...url.searchParams.keys()].some(key => /^(?:token|access_token|api_key|apikey|key|signature|secret)$/i.test(key))) return null;
    return url.href;
  } catch { return null; }
}
function normalizeToolAction(value, name, detail) {
  const action = object(value) ? value : null;
  if (["search", "web_search"].includes(action?.type) || !action && ["web_search", "web_search_call"].includes(name)) {
    const queries = (Array.isArray(action?.queries) ? action.queries : []).map(q => bounded(q)).filter(q => q?.trim()).slice(0, 8);
    const query = bounded(action?.query ?? queries[0] ?? detail);
    return query?.trim() ? { type: "search", query, ...(queries.length ? { queries } : {}) } : null;
  }
  if (["openPage", "open_page", "open", "findInPage", "find_in_page", "find"].includes(action?.type) || !action && name === "read_webpage") {
    const url = publicUrl(action?.url ?? detail);
    if (!url) return null;
    const find = ["findInPage", "find_in_page", "find"].includes(action?.type);
    const pattern = bounded(action?.pattern);
    return find && pattern?.trim() ? { type: "findInPage", url, pattern } : { type: "openPage", url };
  }
  return null;
}
function applyToolActivity(tool, progress, now = Date.now()) {
  const action = normalizeToolAction(progress.action, tool.name, progress.detail);
  if (action) tool.action = action;
  const attempt = progress.searchAttempt;
  if (object(attempt) && typeof attempt.engine === "string" && ["in_progress", "complete", "error"].includes(attempt.status)) {
    const engine = bounded(attempt.engine, 80);
    tool.searchAttempts ??= [];
    let row = tool.searchAttempts.find(row => row.engine === engine);
    if (!row && tool.searchAttempts.length < 8) { row = { engine, startedAt: now }; tool.searchAttempts.push(row); }
    if (row) {
      row.status = attempt.status;
      if (attempt.status !== "in_progress") row.endedAt = now;
      if (typeof attempt.error === "string") row.error = bounded(attempt.error, 200);
      if (typeof attempt.code === "string") row.code = bounded(attempt.code, 80);
      if (Number.isSafeInteger(attempt.resultCount) && attempt.resultCount >= 0 && attempt.resultCount <= 8) row.resultCount = attempt.resultCount;
    }
    if (attempt.status === "in_progress" || attempt.status === "complete") tool.searchEngine = engine;
  }
  if (typeof progress.searchEngine === "string") tool.searchEngine = bounded(progress.searchEngine, 80);
}
module.exports = { normalizeToolAction, applyToolActivity };
