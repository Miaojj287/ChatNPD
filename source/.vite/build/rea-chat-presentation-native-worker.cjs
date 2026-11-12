"use strict";
// Owned bounded worker. Input is the original Presentation protobuf, never
// JavaScript, a filesystem path from document content or an uploaded PPTX.
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const MAX_MODEL = 8 * 1024 * 1024, MAX_FILE = 10 * 1024 * 1024;
const sha = value => createHash("sha256").update(value).digest("hex");
const base64 = value => typeof value === "string" && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value);
const diagnostics = { log: 0, warn: 0, error: 0 };
console.log = () => diagnostics.log++; console.warn = () => diagnostics.warn++; console.error = () => diagnostics.error++;
async function main() {
  let raw = "";
  for await (const chunk of process.stdin) { raw += chunk; if (Buffer.byteLength(raw) > 12 * 1024 * 1024) throw Error("model-limit"); }
  const request = JSON.parse(raw);
  if (request.version !== 1 || typeof request.runtimeModule !== "string" || !request.runtimeModule.startsWith("/")
    || !base64(request.presentationBase64) || request.presentationBase64.length > Math.ceil(MAX_MODEL * 4 / 3) + 4) throw Error("model-request");
  const bytes = Buffer.from(request.presentationBase64, "base64");
  if (bytes.length < 1 || bytes.length > MAX_MODEL || bytes.toString("base64") !== request.presentationBase64 || sha(bytes) !== request.modelSha256) throw Error("model-identity");
  const { Presentation, PresentationFile } = await import(pathToFileURL(request.runtimeModule).href);
  const presentation = Presentation.fromPresentationBytes(new Uint8Array(bytes)), proto = presentation.toProto();
  if (!Array.isArray(proto.slides) || proto.slides.length < 1 || proto.slides.length > 256 || (proto.images?.length ?? 0) > 256 || (proto.charts?.length ?? 0) > 128) throw Error("presentation-limit");
  // Controller exportFile already reports unresolved assets. The host also
  // requires literal image bytes, and never fetches a source URL here.
  if ((proto.images ?? []).some(image => !(image.data instanceof Uint8Array) || !image.data.length)) throw Error("image-not-ready");
  const exported = await PresentationFile.exportPptx(presentation), output = Buffer.from(exported.data);
  if (output.length < 1 || output.length > MAX_FILE) throw Error("file-limit");
  return { version: 1, kind: "pptx", base64: output.toString("base64"), bytes: output.length, sha256: sha(output),
    modelSha256: sha(bytes), modelBytes: bytes.length, slideCount: proto.slides.length, imageCount: proto.images?.length ?? 0,
    chartCount: proto.charts?.length ?? 0, exporter: "bundled-artifact-tool", rawPptxUploadUsed: false,
    cloudCollaboration: false, diagnostics };
}
main().then(result => process.stdout.write(JSON.stringify({ ok: true, result }) + "\n"),
  () => { process.stdout.write(JSON.stringify({ ok: false, error: "原格式幻灯片导出未完成，请保留当前修改与原件", diagnostics }) + "\n"); process.exitCode = 1; });
