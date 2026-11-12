"use strict";

// Electron keeps one onHeadersReceived listener. Preserve the original last
// application listener and compose only explicitly registered native downloads.
const states = new WeakMap();
function getState(session) {
  let state = states.get(session);
  if (state) return state;
  if (typeof session?.webRequest?.onHeadersReceived !== "function") return null;
  state = { application: null, transforms: new Set() };
  session.webRequest.onHeadersReceived((details, callback) => {
    let completed = false;
    const finish = result => {
      if (completed) return;
      completed = true;
      let output = result;
      if (output?.cancel !== true) {
        for (const transform of state.transforms) {
          const change = transform(details, output?.responseHeaders ?? details.responseHeaders);
          if (change == null) continue;
          output = { ...(output ?? {}), ...change };
          if (output.cancel === true) break;
        }
      }
      callback(output ?? {});
    };
    // Captured once for this request. A later application registration follows
    // Electron's replacement semantics for subsequent requests.
    const application = state.application;
    if (application == null) finish({});
    else application(details, finish);
  });
  states.set(session, state);
  return state;
}
function setApplicationHandler(session, listener) {
  if (listener != null && typeof listener !== "function") throw TypeError("Invalid response header listener");
  const state = getState(session);
  if (!state) throw Error("Native response header handling is unavailable");
  state.application = listener;
}
function addDownloadTransform(session, transform) {
  const state = getState(session);
  if (!state) return { supported: false, dispose() {} };
  if (typeof transform !== "function") throw TypeError("Invalid download response transform");
  state.transforms.add(transform);
  return { supported: true, dispose() { state.transforms.delete(transform); } };
}
function attachmentHeaders(headers) {
  const result = Object.create(null);
  let disposition;
  for (const [name, values] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === "content-disposition") {
      if (disposition === undefined) {
        if (typeof values === "string") disposition = values;
        else if (Array.isArray(values) && typeof values[0] === "string") disposition = values[0];
      }
      continue;
    }
    result[name] = Array.isArray(values) ? [...values] : values;
  }
  // Retain the original filename parameters for an inline file response.
  result["Content-Disposition"] = [typeof disposition === "string" && /^[ \t]*(?:attachment|inline)(?=[ \t]*(?:;|$))/i.test(disposition)
    ? disposition.replace(/^[ \t]*(?:attachment|inline)/i, "attachment") : "attachment"];
  return result;
}
module.exports = { setApplicationHandler, addDownloadTransform, attachmentHeaders };
