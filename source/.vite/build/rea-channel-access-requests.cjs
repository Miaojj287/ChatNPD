"use strict";
// Pending access requests (QwenPaw channels "pending approvals"): a platform user
// outside a channel's allow list is recorded here instead of being silently dropped.
// The owner can then allow that user (adds the ID to allowFrom) or dismiss the request.
const crypto = require("node:crypto");

const MAX_PER_CHANNEL = 50, MAX_TOTAL = 200, PREVIEW = 120;

function createChannelAccessRequests({ getState, persist }) {
  const list = () => { const state = getState(); if (!Array.isArray(state.accessRequests)) state.accessRequests = []; return state.accessRequests; };
  function record(channel, event) {
    if (!channel?.id || channel.kind === "api" || typeof event?.actorId !== "string" || !event.actorId) return;
    const rows = list(), now = Date.now();
    const preview = typeof event.text === "string" ? event.text.replace(/\s+/g, " ").trim().slice(0, PREVIEW) : "";
    const existing = rows.find(row => row.channelId === channel.id && row.actorId === event.actorId);
    if (existing) {
      existing.lastAt = now; existing.count = (existing.count ?? 1) + 1;
      if (preview) existing.preview = preview;
      if (typeof event.conversationId === "string") existing.conversationId = event.conversationId;
      existing.group = event.group === true;
    } else {
      rows.push({ id: crypto.randomUUID(), channelId: channel.id, actorId: event.actorId, conversationId: typeof event.conversationId === "string" ? event.conversationId : "", group: event.group === true, preview, firstAt: now, lastAt: now, count: 1 });
      const own = rows.filter(row => row.channelId === channel.id);
      if (own.length > MAX_PER_CHANNEL) rows.splice(rows.indexOf(own[0]), 1);
      if (rows.length > MAX_TOTAL) rows.splice(0, rows.length - MAX_TOTAL);
    }
    persist();
  }
  // Requests whose user has since been allowed (by any path) are no longer pending.
  function publicRequests(channels) {
    const allowed = new Map(channels.map(c => [c.id, new Set(c.allowFrom ?? [])]));
    return list().filter(row => allowed.has(row.channelId) && !allowed.get(row.channelId).has(row.actorId))
      .sort((a, b) => b.lastAt - a.lastAt)
      .map(({ id, channelId, actorId, conversationId, group, preview, firstAt, lastAt, count }) => ({ id, channelId, actorId, conversationId, group, preview, firstAt, lastAt, count }));
  }
  function take(requestId) {
    const rows = list(), index = rows.findIndex(row => row.id === requestId);
    if (index < 0) throw Object.assign(new Error("该访问申请已处理或不存在"), { code: "access_request_not_found", status: 404 });
    return rows.splice(index, 1)[0];
  }
  function dropChannel(channelId) { const state = getState(); state.accessRequests = list().filter(row => row.channelId !== channelId); }
  return { record, publicRequests, take, dropChannel };
}

module.exports = { createChannelAccessRequests };
