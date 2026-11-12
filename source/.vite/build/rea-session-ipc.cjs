"use strict";

// Electron's ipcMain admits one handler per channel. Browser profile services
// keep their owners in separate sessions and share only this routing table.
const routers = new WeakMap();
function registerSessionHandler(ipcMain, channel, session, handler) {
  if (!ipcMain || typeof channel !== "string" || !session || typeof handler !== "function") throw TypeError("Invalid session IPC registration");
  let channels = routers.get(ipcMain);
  if (!channels) { channels = new Map(); routers.set(ipcMain, channels); }
  let router = channels.get(channel);
  if (!router) {
    router = { handlers: new Map() };
    ipcMain.handle(channel, (event, ...args) => {
      const target = router.handlers.get(event.sender?.session);
      if (!target) throw Error("Browser profile service owner is unavailable");
      return target(event, ...args);
    });
    channels.set(channel, router);
  }
  if (router.handlers.has(session)) throw Error("Browser profile service is already registered");
  router.handlers.set(session, handler);
  let removed = false;
  return () => {
    if (removed) return; removed = true;
    if (router.handlers.get(session) === handler) router.handlers.delete(session);
    if (!router.handlers.size) { ipcMain.removeHandler(channel); channels.delete(channel); }
    if (!channels.size) routers.delete(ipcMain);
  };
}
module.exports = { registerSessionHandler };
