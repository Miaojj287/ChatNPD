"use strict";
const { createHash } = require("node:crypto");
const { readFeishuMessageBody } = require("./rea-channel-feishu-content.cjs");
const {validateFeishuMedia}=require("./rea-channel-feishu-media.cjs");
const unavailable = "【飞书引用消息未读取：请确认原消息仍可用且机器人有读取权限】";
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const error = message => Object.assign(Error(message), { code: "invalid_text", status: 400 });

function createFeishuReferenceReader({ readMessage }) {
  const cache = new Map(), pending = new Map(); let bytes = 0, epoch = 0;
  function clear() { epoch++; cache.clear(); pending.clear(); bytes = 0; }
  function keep(key, result) {
    const size = Buffer.byteLength(JSON.stringify(result), "utf8");
    while (cache.size >= 256 || bytes + size > 1024 * 1024) {
      const first = cache.keys().next().value; if (first == null) break;
      bytes -= cache.get(first).bytes; cache.delete(first);
    }
    cache.set(key, { result, bytes: size }); bytes += size;
  }
  async function enrich(event, isCurrent) {
    const ownEpoch = epoch;
    const check = () => { if (epoch !== ownEpoch || !isCurrent()) throw Object.assign(Error("飞书连接已变化，原引用读取未提交"), { code: "channel_changed", status: 409 }); };
    check();
    // A stop command must reach the existing control handler without waiting
    // for unrelated message content or treating that content as a command.
    if (!event.parentId || event.text.trim() === "/stop"&&!event.media?.length) return event;
    const key = createHash("sha256").update(JSON.stringify([event.messageId, event.actorId, event.chatId, event.parentId, event.text,...event.media?.length?[event.media]:[]])).digest("hex");
    if (cache.has(key)) return { ...cache.get(key).result };
    let operation = pending.get(key);
    if (!operation) {
      if (pending.size >= 16) throw Object.assign(Error("飞书引用读取正在处理，请稍后重试"), { code: "queue_full", status: 429 });
      operation = (async () => {
        let prefix = unavailable,media=[...(event.media??[])];
        try {
          const response = await readMessage(event.parentId); check();
          const items = response?.code === 0 && Array.isArray(response.data?.items) ? response.data.items : null;
          const message = items?.length === 1 ? items[0] : null;
          if (object(message) && message.message_id === event.parentId && message.chat_id === event.chatId
              && message.deleted !== true && ["text", "post", "image", "file"].includes(message.msg_type) && typeof message.body?.content === "string") {
            // GET mentions have a different schema from event mentions. Keep
            // their textual placeholders; never infer authorization from them.
            const content = readFeishuMessageBody({ message_id:message.message_id,chat_id:message.chat_id,message_type: message.msg_type, content: message.body.content, mentions: [] }, null);
            if (content.text||content.media.length){prefix = `【飞书直接引用原文】\n${content.text}${content.media.length?"\n【附带引用附件】":""}\n【引用结束】`;media.push(...content.media.map(row=>({...row,quoted:true})));}
          }
        } catch (cause) { check(); }
        check();
        const text = prefix + "\n" + event.text;
        if (text.length > 24000) throw error("飞书引用与本次文字合计超过频道上限，请缩短提问或引用");
        validateFeishuMedia(media);const result = { ...event, text,...media.length?{media}:{} }; keep(key, result); return result;
      })();
      pending.set(key, operation);
      operation.finally(() => { if (pending.get(key) === operation) pending.delete(key); }).catch(() => {});
    }
    const result = await operation; check(); return { ...result };
  }
  return { enrich, clear };
}
module.exports = { createFeishuReferenceReader };
