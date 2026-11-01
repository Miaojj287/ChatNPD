"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
const BINARY = "REA Download File Icon";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
function iconOptions(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !["id", "options"].includes(key))
    || !Number.isSafeInteger(input.id) || input.id < 1)
    throw Error("Invalid download file icon request");
  const options = input.options ?? {};
  if (typeof options !== "object" || Array.isArray(options)
    || Object.keys(options).some(key => key !== "size")
    || options.size != null && !Number.isInteger(options.size))
    throw Error("Invalid file icon options");
  return { id: input.id, size: options.size ?? 32 };
}

async function readNativeIcon(app, input) {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw Error("Native file icons are unavailable on this platform");
  const assets = path.resolve(__dirname, "../../native/rea-download-file-icon");
  const helper = app?.isPackaged === true ? path.join(process.resourcesPath, "native/rea-download-file-icon", BINARY) : path.join(assets, BINARY);
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(path.join(assets, "native-build.json"), "utf8")); }
  catch { throw Error("Native file icon helper is not installed"); }
  if (receipt.component !== "chatnpd-download-file-icon" || receipt.binary !== BINARY
    || receipt.target !== "arm64-apple-macosx13.3"
    || receipt.sourceSha256 !== digest(fs.readFileSync(path.join(assets, "main.swift")))
    || receipt.binarySha256 !== digest(fs.readFileSync(helper))) throw Error("Native file icon helper identity differs from its source build");
  const call = run(helper, [], { encoding: "buffer", timeout: 10000, maxBuffer: 1048576,
    windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  call.child.stdin.on("error", () => {}); // Spawn failures reject the promise.
  call.child.stdin.end(JSON.stringify(input));
  try { return (await call).stdout; }
  catch { throw Error("Native file icon could not be read"); }
}

// Chrome asks the OS for the target path's content-type icon, including active
// downloads. Do not substitute Electron's cached icon on this macOS path.
async function readFileIcon({ app, filename, size, scaleFactor = 1, isCurrent, nativeRead = input => readNativeIcon(app, input) }) {
  if (typeof filename !== "string" || !path.isAbsolute(filename)
    || filename.includes("\0") || !filename)
    throw Error("Download target path is unavailable");
  if (!Number.isFinite(scaleFactor) || scaleFactor < 0.5 || scaleFactor > 8) throw Error("Native display scale is unavailable");
  if (![16, 32].includes(size)) throw Error("Invalid icon size; use 16 or 32");
  isCurrent();
  const bytes = await nativeRead({ path: filename, size, scaleFactor });
  isCurrent();
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > 1048576
    || !bytes.subarray(0, 8).equals(signature)) throw Error("Native file icon PNG is invalid");
  isCurrent();
  return "data:image/png;base64," + bytes.toString("base64");
}
module.exports = { iconOptions, readFileIcon };
