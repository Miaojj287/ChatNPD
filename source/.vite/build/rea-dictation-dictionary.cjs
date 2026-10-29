"use strict";

const {createHash} = require("node:crypto");
const DICTATION_DICTIONARY_KEY = "dictationDictionary";
const EFFECTIVE_DICTIONARY_LIMIT = 100;

/** Mirrors the fixed NGs consumer: trim, discard blanks, preserve order/case. */
function effectiveDictionary(value) {
  return Array.isArray(value) && value.every(word => typeof word === "string")
    ? value.map(word => word.trim()).filter(word => word.length > 0).slice(0,EFFECTIVE_DICTIONARY_LIMIT)
    : [];
}
function savedDictionary(value) {
  if (!Array.isArray(value) || !value.every(word => typeof word === "string")) throw Error("本地听写词典格式无效");
  // The original setting stores the whole list; only cleanup consumes 100.
  return value.map(word => word.trim()).filter(word => word.length > 0);
}
function revision(words) {return createHash("sha256").update(JSON.stringify(words)).digest("hex");}
function createDictionaryStore({readDictionary,saveDictionary}) {
  if (typeof readDictionary !== "function" || typeof saveDictionary !== "function") throw Error("本地听写词典尚未连接原设置存储");
  let queue = Promise.resolve();
  async function read() {
    const words = savedDictionary(await readDictionary() ?? []);
    return {key:DICTATION_DICTIONARY_KEY,revision:revision(words),words,effectiveWords:effectiveDictionary(words),effectiveLimit:EFFECTIVE_DICTIONARY_LIMIT};
  }
  function save(request) {
    const next = queue.then(async () => {
      const current = await read();
      if (request?.revision !== current.revision) throw Error("听写词典已在其它窗口更改，请刷新后重试");
      const words = savedDictionary(request.words);
      await saveDictionary(words);
      const stored = await read();
      if (JSON.stringify(stored.words) !== JSON.stringify(words)) throw Error("听写词典已在其它窗口更改，请刷新读取当前词表");
      return stored;
    });
    queue = next.catch(() => {});return next;
  }
  return {read,save};
}
function trusted(event) {
  const frame = event.senderFrame;let url;
  try {url = new URL(frame?.url);} catch {}
  if (!frame || frame !== event.sender.mainFrame || url?.protocol !== "app:" || url.host !== "-" || url.pathname !== "/index.html")
    throw Error("仅允许本地客户端主页面管理听写词典");
}
function install(electron,options) {
  const store = createDictionaryStore(options);
  electron.ipcMain.handle("rea:dictation:dictionary",async event => {trusted(event);const value = await store.read();trusted(event);return value;});
  electron.ipcMain.handle("rea:dictation:save-dictionary",async (event,request) => {trusted(event);const value = await store.save(request);trusted(event);return value;});
  return store;
}
module.exports = {DICTATION_DICTIONARY_KEY,EFFECTIVE_DICTIONARY_LIMIT,effectiveDictionary,savedDictionary,createDictionaryStore,install};
