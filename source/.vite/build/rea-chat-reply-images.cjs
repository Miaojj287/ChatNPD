"use strict";
// Reply images from read pages (2026-11-16).
// The original markdown media component shows a remote https image only after
// the ChatGPT account service confirms the URL; without that account every
// remote image is an "Image unavailable" placeholder, while a local absolute
// path is read and displayed. So an image the model embeds from an actual
// read_webpage images[] result is downloaded once, kept with the reply's
// output files, and the Markdown is rewritten to that local media path.
const { imageMime } = require("./rea-chat-modes-images.cjs");
const MAX_WEB_IMAGES = 6, MAX_IMAGE_BYTES = 10 * 1024 * 1024, MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const IMAGE_LINK = /!\[([^\]\n]*)\]\(\s*(https?:\/\/[^\s()<>"']+)(?:\s+"[^"\n]*")?\s*\)/g;
// A reply often embeds a file its own tool just produced by bare name, e.g.
// ![chart](riemann_zeros.png) after Python saved riemann_zeros.png. That name
// is not a readable path for the markdown media component (grey placeholder),
// although the same file shows in the reply's file list. Rewrite such names to
// the verified local media path of that reply's own output file (2026-11-24).
const FILE_IMAGE_LINK = /!\[([^\]\n]*)\]\(\s*<?((?:\.\/|sandbox:\/mnt\/data\/|\/mnt\/data\/)?[^\s()<>"'\/:\\]+\.(?:png|jpe?g|gif|webp|svg))>?(?:\s+"[^"\n]*")?\s*\)/gi;
const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp|svg)$/i;

function localizeOutputFileImages(text, { store, owner, records = [] } = {}) {
  const source = typeof text === "string" ? text : "";
  if (!store || !records.length) return { text: source, changed: false };
  const byName = new Map();
  for (const record of records) if (typeof record?.name === "string" && IMAGE_NAME.test(record.name) && record.source?.kind !== "web-image") byName.set(record.name, record);
  if (!byName.size) return { text: source, changed: false };
  const output = source.replace(FILE_IMAGE_LINK, (whole, alt, reference) => {
    const record = byName.get(reference.replace(/^(?:\.\/|sandbox:\/mnt\/data\/|\/mnt\/data\/)/, ""));
    if (!record) return whole;
    try { return `![${alt}](${store.mediaPath(record, owner)})`; } catch { return whole; }
  });
  return { text: output, changed: output !== source };
}

function toolImageUrls(research) {
  const urls = new Set();
  for (const row of Array.isArray(research) ? research : []) {
    if (row?.tool !== "read_webpage" || row.isError === true) continue;
    for (const image of Array.isArray(row.result?.images) ? row.result.images : []) if (typeof image?.url === "string") urls.add(image.url);
  }
  return urls;
}
async function localizeReplyImages(text, { research, fetchPage, store, owner, previous = [], signal } = {}) {
  const source = typeof text === "string" ? text : "";
  const own = localizeOutputFileImages(source, { store, owner, records: previous });
  if (own.changed) return localizeReplyImages(own.text, { research, fetchPage, store, owner, previous, signal }).then(value => ({ ...value, changed: true }));
  const matches = [...source.matchAll(IMAGE_LINK)];
  if (!matches.length || typeof fetchPage !== "function" || !store) return { text: source, records: previous, changed: false, notes: [] };
  const allowed = toolImageUrls(research), resolved = new Map(), notes = [];
  let records = [...previous], total = records.reduce((sum, record) => sum + (record.bytes ?? 0), 0), output = source;
  for (const match of matches) {
    const url = match[2];
    if (!resolved.has(url)) {
      let local = null;
      try {
        if (signal?.aborted) throw signal.reason ?? Error("回复已停止");
        if (!allowed.has(url)) throw Error("not-returned");
        if (records.filter(record => record.source?.kind === "web-image").length >= MAX_WEB_IMAGES) throw Error("limit");
        const page = await fetchPage(url, signal, MAX_IMAGE_BYTES);
        if (page?.truncated || !Buffer.isBuffer(page?.bytes)) throw Error("too-large");
        const mime = imageMime(page.bytes);
        if (!mime) throw Error("not-image");
        if (total + page.bytes.length > MAX_TOTAL_BYTES) throw Error("total");
        const record = store.saveWebImage({ bytes: page.bytes, mime, url }, { ...owner, previous: records });
        if (!records.includes(record)) { records = [...records, record]; total += page.bytes.length; }
        local = store.mediaPath(record, owner);
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        const reason = error?.message;
        if (reason === "not-returned") notes.push("回复中引用的一张图片地址不是本次网页读取返回的图片，未下载显示。");
        else if (reason === "limit" || reason === "total") notes.push("回复引用的网页图片超过本条回复保存范围（最多6张/24 MiB），其余未下载。");
        else notes.push("回复引用的一张网页图片未能下载或不是可显示的图片，保留原链接。");
      }
      resolved.set(url, local);
    }
    const local = resolved.get(url);
    if (local) output = output.replace(match[0], `![${match[1]}](${local})`);
  }
  return { text: output, records, changed: output !== source, notes: [...new Set(notes)] };
}
module.exports = { localizeReplyImages, localizeOutputFileImages, toolImageUrls, MAX_WEB_IMAGES, MAX_IMAGE_BYTES, MAX_TOTAL_BYTES };
