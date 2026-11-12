"use strict";

// Electron 42 LoadURL converts rawData into Chromium's HTTP_POST request.
// The DownloadItem remains the sole success authority. A rendered response
// does not count as a download, and an uncertain request is never replayed.
function startPostDownload({ contents, url, headers, body, isCurrent, fail, hasItem, hasResponse = () => false }) {
  if (!isCurrent() || contents.isDestroyed()) throw Error("Extension POST download owner changed");
  const extraHeaders = Object.entries(headers ?? {}).map(([name, value]) => name + ": " + value).join("\r\n");
  const promise = contents.loadURL(url, {
    postData: [{ type: "rawData", bytes: Buffer.from(body, "utf8") }],
    ...(extraHeaders ? { extraHeaders } : {}),
  });
  Promise.resolve(promise).then(() => {
    if (isCurrent() && !hasItem() && !hasResponse()) fail(Error("POST response did not start a native file download; check response content and authorization"));
  }, error => {
    if (!isCurrent() || hasItem()) return;
    // Native downloads can abort their corresponding navigation before the
    // item is admitted. Keep the same bounded pending request in that case.
    if (hasResponse() || error?.code === "ERR_ABORTED" || error?.errno === -3) return;
    fail(Error("Extension POST download navigation failed"));
  });
}

module.exports = { startPostDownload };
