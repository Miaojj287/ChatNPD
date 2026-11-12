"use strict";
// Chat "Add browser tabs" (original chatgptConversations.composer.addBrowserTabs):
// list the in-app browser's open web pages and read one page's visible text so
// the renderer can attach it as a text file. Read-only; offscreen reader
// windows used by read_webpage are excluded.
const MAX_TABS = 40, MAX_TEXT = 60000;
function installChatBrowserTabs({ ipcMain, trusted, electron = () => require("electron"), profiles = () => require("./rea-browser-profiles.cjs") }) {
  const tabs = () => electron().webContents.getAllWebContents().filter(contents => {
    try { return !contents.isDestroyed() && !contents.__chatnpdReader && /^https?:\/\//.test(contents.getURL()) && profiles().isBrowserSession(contents.session); }
    catch { return false; }
  });
  ipcMain.handle("rea:chat:browser-tabs", event => {
    trusted(event);
    return tabs().slice(0, MAX_TABS).map(contents => ({ id: contents.id, title: String(contents.getTitle() || "").slice(0, 200), url: contents.getURL().slice(0, 2000) }));
  });
  ipcMain.handle("rea:chat:browser-tab-read", async (event, input) => {
    trusted(event);
    const contents = tabs().find(row => row.id === input?.id);
    if (!contents) throw Error("这个网页标签已关闭或不可读取");
    const text = await contents.executeJavaScript(`(document.body && document.body.innerText || "").replace(/[\\u200b-\\u200f\\u2060-\\u2064\\ufeff]/g, "").slice(0, ${MAX_TEXT})`, true);
    return { title: String(contents.getTitle() || "").slice(0, 200), url: contents.getURL(), text: String(text ?? "") };
  });
}
module.exports = { installChatBrowserTabs };
