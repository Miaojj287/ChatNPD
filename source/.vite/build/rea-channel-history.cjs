"use strict";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = message => Object.assign(Error(message), { code: "channel_history_invalid", status: 400 });
const time = receipt => Number.isSafeInteger(receipt.createdAt) && receipt.createdAt >= 0 && receipt.createdAt <= 8640000000000000 ? receipt.createdAt : 0;
const point = receipt => [time(receipt), receipt.id];
const compare = (left, right) => left[0] === right[0] ? left[1] === right[1] ? 0 : left[1] < right[1] ? -1 : 1 : left[0] < right[0] ? -1 : 1;
function validPoint(value) { return Array.isArray(value) && value.length === 2 && Number.isSafeInteger(value[0]) && value[0] >= 0 && value[0] <= 8640000000000000 && typeof value[1] === "string" && UUID.test(value[1]); }
function decodeCursor(cursor, channelId) {
  if (typeof cursor !== "string" || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid("消息记录分页标识无效，请刷新列表。");
  let value;
  try { const bytes = Buffer.from(cursor, "base64url"); if (bytes.toString("base64url") !== cursor) throw Error(); value = JSON.parse(bytes.toString("utf8")); } catch { throw invalid("消息记录分页标识无效，请刷新列表。"); }
  if (!Array.isArray(value) || value.length !== 4 || value[0] !== 1 || value[1] !== channelId || !validPoint(value[2]) || !validPoint(value[3]) || compare(value[3], value[2]) > 0)
    throw invalid("消息记录分页与当前频道不匹配，请刷新列表。");
  return { newest: value[2], after: value[3] };
}
// Read the already-retained history, independently of the lightweight status
// snapshot. A stable key cursor prevents newly arriving messages from shifting
// older pages; only public receipt projection is returned by the service.
function channelHistoryPage(state, input = {}, { retainedLimit = 3000 } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !["type", "channelId", "cursor", "limit"].includes(key)))
    throw invalid("消息记录查询参数无效。");
  const { channelId } = input, limit = input.limit ?? 40;
  if (typeof channelId !== "string" || !UUID.test(channelId) || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw invalid("请选择频道，消息记录每页最多100条。");
  if (!state.channels.some(channel => channel.id === channelId)) throw Object.assign(Error("频道不存在"), { code: "channel_not_found", status: 404 });
  const sorted = state.receipts.filter(receipt => receipt.channelId === channelId && UUID.test(receipt.id ?? "")).sort((left, right) => -compare(point(left), point(right)));
  const cursor = input.cursor ?? null, decoded = cursor == null ? null : decodeCursor(cursor, channelId);
  const newest = decoded?.newest ?? (sorted.length ? point(sorted[0]) : null);
  const snapshot = newest == null ? [] : sorted.filter(receipt => compare(point(receipt), newest) <= 0);
  const remaining = decoded ? snapshot.filter(receipt => compare(point(receipt), decoded.after) < 0) : snapshot;
  const receipts = remaining.slice(0, limit), hasMore = remaining.length > receipts.length;
  const nextCursor = hasMore ? Buffer.from(JSON.stringify([1, channelId, newest, point(receipts.at(-1))])).toString("base64url") : null;
  return { channelId, receipts, pagination: { cursor, nextCursor, hasMore, limit, totalCount: snapshot.length,
    newest: newest == null ? null : { createdAt: newest[0], id: newest[1] }, retainedLimit, scope: "saved-channel-history" } };
}
module.exports = { channelHistoryPage };
