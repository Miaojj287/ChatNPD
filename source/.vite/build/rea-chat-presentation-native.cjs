"use strict";
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { createHash } = require("node:crypto"), { execFile, execFileSync } = require("node:child_process");
const { createPresentationExportGrants } = require("./rea-chat-presentation-native-grants.cjs");
const { invokeOfficeEdit } = require("./rea-chat-office-edit.cjs");
const MAX_MODEL = 8 * 1024 * 1024, MAX_FILE = 10 * 1024 * 1024;
const operation = "original-presentation-model-export";
const sha = value => createHash("sha256").update(value).digest("hex");
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const fail = message => Object.assign(Error(message), { code: "PRESENTATION_NATIVE_EXPORT" });
const base64 = value => typeof value === "string" && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value);
function isPresentationNativeContent(content) {
  if (typeof content !== "string" || Buffer.byteLength(content) > 12 * 1024 * 1024) return false;
  try { const value = JSON.parse(content); return value?.version === 2 && value.kind === "pptx" && value.operation === operation; }
  catch { return false; }
}
function parsePresentationNativeContent(content) {
  if (!isPresentationNativeContent(content)) throw fail("幻灯片保存不是原生模型导出记录");
  const value = JSON.parse(content), allowed = new Set(["version", "kind", "operation", "grantId", "presentationBase64", "modelSha256", "modelBytes", "clientExportSha256", "clientExportBytes"]);
  if (Object.keys(value).some(key => !allowed.has(key)) || Object.keys(value).length !== allowed.size
    || !uuid(value.grantId) || !digest(value.modelSha256) || !digest(value.clientExportSha256)
    || !Number.isSafeInteger(value.modelBytes) || value.modelBytes < 1 || value.modelBytes > MAX_MODEL
    || !Number.isSafeInteger(value.clientExportBytes) || value.clientExportBytes < 1 || value.clientExportBytes > MAX_FILE
    || !base64(value.presentationBase64) || value.presentationBase64.length > Math.ceil(MAX_MODEL * 4 / 3) + 4) throw fail("幻灯片模型、导出观察或归属字段无效");
  const bytes = Buffer.from(value.presentationBase64, "base64");
  if (bytes.length !== value.modelBytes || bytes.toString("base64") !== value.presentationBase64 || sha(bytes) !== value.modelSha256) throw fail("幻灯片模型摘要已变化，未保存新版本");
  return value;
}
const PACKAGE_READER = `import base64,hashlib,io,json,posixpath,re,sys,zipfile,xml.etree.ElementTree as ET
req=json.loads(sys.stdin.buffer.read(32*1024*1024))
def scan(encoded):
 data=base64.b64decode(encoded,validate=True)
 if not 0<len(data)<=10*1024*1024: raise ValueError('file-limit')
 z=zipfile.ZipFile(io.BytesIO(data));infos=z.infolist();names=[i.filename for i in infos]
 if len(infos)>5000 or len(set(names))!=len(names) or sum(i.file_size for i in infos)>64*1024*1024: raise ValueError('archive-limit')
 for i in infos:
  if i.flag_bits&1 or i.compress_type not in [0,8] or i.filename.startswith('/') or '..' in i.filename.split('/') or '\\\\' in i.filename or i.filename.startswith('_xmlsignatures/'): raise ValueError('archive-identity')
 parts={i.filename:z.read(i) for i in infos}
 if not {'[Content_Types].xml','ppt/presentation.xml','ppt/_rels/presentation.xml.rels'}.issubset(parts): raise ValueError('pptx-parts')
 for name,body in parts.items():
  if name.endswith('.xml') or name.endswith('.rels'):
   if len(body)>8*1024*1024: raise ValueError('xml-limit')
   text=body.decode('utf-8-sig')
   if re.search(r'<!DOCTYPE|<!ENTITY',text,re.I): raise ValueError('xml-declaration')
   ET.fromstring(text)
 ns='http://schemas.openxmlformats.org/presentationml/2006/main';rel='http://schemas.openxmlformats.org/package/2006/relationships';office='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
 root=ET.fromstring(parts['ppt/presentation.xml']);relations=ET.fromstring(parts['ppt/_rels/presentation.xml.rels']);types=ET.fromstring(parts['[Content_Types].xml'])
 if root.tag!='{'+ns+'}presentation' or not any(n.get('PartName')=='/ppt/presentation.xml' and n.get('ContentType')=='application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml' for n in types): raise ValueError('pptx-type')
 targets={}
 for n in relations:
  if n.get('Type')!=office+'/slide': continue
  target=n.get('Target','');target=target.lstrip('/') if target.startswith('/') else posixpath.normpath(posixpath.join('ppt',target))
  if n.get('TargetMode')=='External' or target not in parts or not re.fullmatch(r'ppt/slides/slide[1-9]\\d*\\.xml',target) or n.get('Id') in targets: raise ValueError('slide-owner')
  targets[n.get('Id')]=target
 slides=[]
 for n in root.iter('{'+ns+'}sldId'):
  target=targets.get(n.get('{'+office+'}id'))
  if target is None or ET.fromstring(parts[target]).tag!='{'+ns+'}sld': raise ValueError('slide-order')
  slides.append(target)
 if not 1<=len(slides)<=256 or len(set(slides))!=len(slides): raise ValueError('slide-limit')
 return parts,slides
current,slides=scan(req['current']);old,_=scan(req['original']) if req.get('original') else ({},[])
hidden=[]
for target in slides:
 value=ET.fromstring(current[target]).get('show','1')
 if value not in ['0','1','true','false','on','off']: raise ValueError('slide-visibility')
 if value in ['0','false','off']: hidden.append(target)
print(json.dumps({'slideCount':len(slides),'slides':slides,'hiddenSlides':hidden,'changedParts':[n for n in current if n not in old or old[n]!=current[n]],'removedParts':[n for n in old if n not in current],'partCount':len(current),'partSha256':{n:hashlib.sha256(b).hexdigest() for n,b in current.items()}},sort_keys=True))`;
function inspectPresentationPackage(bytes, originalBytes = null) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_FILE || originalBytes && (!Buffer.isBuffer(originalBytes) || originalBytes.length > MAX_FILE)) throw fail("原格式幻灯片文件大小无效");
  try {
    const out = execFileSync("/usr/bin/python3", ["-I", "-c", PACKAGE_READER], { input: JSON.stringify({ current: bytes.toString("base64"), ...(originalBytes ? { original: originalBytes.toString("base64") } : {}) }),
      encoding: "utf8", timeout: 15000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
    return JSON.parse(out);
  } catch { throw fail("PPTX原结构、页面关系或真实导出格式无法核对，原件保持"); }
}
function readPresentationNativeBytes(bytes) {
  try { return invokeOfficeEdit(bytes, "pptx"); }
  catch (error) {
    if (error.message !== "此Office原件没有可编辑的已有字段") throw error;
    const observed = inspectPresentationPackage(bytes);
    const model = { version: 1, kind: "pptx", fields: [], scope: "此版本没有受支持的已有文字片段，可通过原生幻灯片编辑与原格式预览查看。",
      presentation: { version: 1, slideOrder: "original-presentation-relationships", structureEditing: false,
        slides: observed.slides.map((id, index) => ({ id, index, label: `幻灯片 ${index + 1}${observed.hiddenSlides.includes(id) ? " · 隐藏" : ""}`,
          hidden: observed.hiddenSlides.includes(id), fieldIds: [], editableCount: 0 })) } };
    return { bytes, sha256: sha(bytes), content: JSON.stringify({ version: 1, kind: "pptx", fields: [] }), readableText: model.scope,
      documentModel: model, changedParts: [], removedParts: [], requiresRecalculation: false, noEditableTextFields: true };
  }
}
function createPresentationNativeExporter({ resourcesPath, nodeExecutable, runtimeModule, workerScript } = {}) {
  const executable = nodeExecutable ?? path.join(resourcesPath, "rea-artifact-runtime/bin/node"), module = runtimeModule ?? path.join(resourcesPath, "rea-artifact-runtime/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs");
  const script = workerScript ?? fs.readFileSync(path.join(__dirname, "rea-chat-presentation-native-worker.cjs"), "utf8"), children = new Set();
  async function exportModel(payload) {
    if (!fs.statSync(executable).isFile() || !fs.statSync(module).isFile()) throw fail("随包原格式导出引擎暂不可用，当前修改与原件保持");
    if (children.size >= 4) throw fail("已有幻灯片导出尚未结束，请稍候保存当前修改");
    const output = await new Promise((resolve, reject) => {
      const child = execFile(executable, ["--max-old-space-size=768", "-e", script], { encoding: "utf8", timeout: 45000, maxBuffer: 24 * 1024 * 1024,
        cwd: path.dirname(module), env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TMPDIR: os.tmpdir(), LANG: process.env.LANG ?? "en_US.UTF-8" }, windowsHide: true }, (error, stdout) => {
        children.delete(child); if (error) reject(fail("原格式幻灯片导出未完成，修改与原件保持")); else resolve(stdout);
      });
      children.add(child); child.stdin.end(JSON.stringify({ version: 1, runtimeModule: module, presentationBase64: payload.presentationBase64, modelSha256: payload.modelSha256 }));
    });
    let result; try { result = JSON.parse(output); } catch { throw fail("原格式幻灯片导出结果无法读取"); }
    if (result.ok !== true || result.result?.version !== 1 || result.result.kind !== "pptx" || result.result.modelSha256 !== payload.modelSha256
      || result.result.modelBytes !== payload.modelBytes || result.result.exporter !== "bundled-artifact-tool" || result.result.rawPptxUploadUsed !== false) throw fail("原格式幻灯片导出结果无法核对");
    const value = result.result, bytes = Buffer.from(value.base64 ?? "", "base64");
    if (!base64(value.base64) || bytes.length !== value.bytes || bytes.length > MAX_FILE || sha(bytes) !== value.sha256) throw fail("原格式幻灯片导出字节无法核对");
    return { bytes, observation: { ...value, base64: undefined } };
  }
  function close() { for (const child of children) child.kill("SIGTERM"); children.clear(); }
  return { exportModel, close };
}
function installChatPresentationNative({ ipcMain, trusted, checked, view, events, resourcesPath, app, exporter } = {}) {
  const grants = createPresentationExportGrants(); let nativeExporter = exporter ?? null;
  function owner(state, current) { return { threadId: state.thread.id, messageId: state.message.id, requestId: state.message.requestId, fileId: state.original.id,
    sourceSha256: state.original.sha256, branchRevision: current.branchRevision, baseVersionId: current.latestVersionId, baseSha256: current.file.sha256, baseRevision: current.latestRevision }; }
  ipcMain.handle("rea:chat:presentation-native:prepare", (event, input) => {
    const state = checked(event, input, [], { writable: true }), current = view(state);
    if (state.original.kind !== "pptx" || current.editable !== true) throw fail("当前原件不可进行幻灯片结构编辑");
    const bytes = Buffer.from(current.file.dataUrl.split(",", 2)[1], "base64");
    if (bytes.length !== current.file.bytes || sha(bytes) !== current.file.sha256) throw fail("当前幻灯片基础版本已变化");
    inspectPresentationPackage(bytes);
    return { ...current, nativeGrant: grants.prepare(event.sender, owner(state, current)) };
  });
  ipcMain.handle("rea:chat:presentation-native:revoke", (event, input) => {
    trusted(event);
    if (!input || !uuid(input.grantId) || !uuid(input.id) || !events.isReader(event.sender, input.id)) return { revoked: false };
    grants.revoke(event.sender, input.grantId); return { revoked: true };
  });
  async function exportForSave(event, input, state) {
    const payload = parsePresentationNativeContent(input.content), current = view(state);
    if (state.original.kind !== "pptx" || current.editable !== true || input.expectedRevision !== current.latestRevision
      || input.baseVersionId !== current.latestVersionId || input.baseSha256 !== current.file.sha256) throw fail("幻灯片已离开所编辑的基础版本，修改保持");
    grants.claim(event.sender, payload.grantId, owner(state, current), input.operationId, payload.modelSha256);
    try {
      const generated = await (nativeExporter ??= createPresentationNativeExporter({ resourcesPath })).exportModel(payload);
      if (event.sender.isDestroyed?.() || !events.isReader(event.sender, state.thread.id)) throw fail("原窗口已经离开当前幻灯片，导出未保存");
      const originalBytes = Buffer.from(current.file.dataUrl.split(",", 2)[1], "base64"), checkedPackage = inspectPresentationPackage(generated.bytes, originalBytes);
      if (checkedPackage.slideCount !== generated.observation.slideCount) throw fail("幻灯片模型与实际PPTX页数不一致");
      return { bytes: generated.bytes, sha256: sha(generated.bytes), changedParts: checkedPackage.changedParts, removedParts: checkedPackage.removedParts,
        requiresRecalculation: false, unchanged: false, grantId: payload.grantId,
        nativePresentation: { version: 1, editor: "original-presentation-controller", modelSha256: payload.modelSha256, modelBytes: payload.modelBytes, generatedSha256: sha(generated.bytes),
          clientExportSha256: payload.clientExportSha256, clientExportBytes: payload.clientExportBytes, exporter: generated.observation.exporter,
          regeneratedKnownStructure: true, opaquePartPreservation: "not-guaranteed", rawPptxUploadUsed: false, cloudCollaboration: false,
          slideCount: checkedPackage.slideCount, imageCount: generated.observation.imageCount, chartCount: generated.observation.chartCount } };
    } catch (error) { grants.finish(payload.grantId, input.operationId, "failed"); throw error; }
  }
  function settle(exported, operationId, saved) { if (exported) grants.finish(exported.grantId, operationId, saved ? "saved" : "failed"); }
  function close() { grants.close(); nativeExporter?.close(); }
  app?.on("before-quit", close);
  return { exportForSave, settle, close, isPresentationNativeContent };
}
function validatePresentationNativeMetadata(value, fileSha256) {
  return value?.version === 1 && value.editor === "original-presentation-controller" && digest(value.modelSha256)
    && value.generatedSha256 === fileSha256 && digest(value.clientExportSha256)
    && Number.isSafeInteger(value.modelBytes) && value.modelBytes > 0 && value.modelBytes <= MAX_MODEL
    && Number.isSafeInteger(value.clientExportBytes) && value.clientExportBytes > 0 && value.clientExportBytes <= MAX_FILE
    && value.exporter === "bundled-artifact-tool" && value.regeneratedKnownStructure === true
    && value.opaquePartPreservation === "not-guaranteed" && value.rawPptxUploadUsed === false && value.cloudCollaboration === false
    && Number.isSafeInteger(value.slideCount) && value.slideCount > 0 && value.slideCount <= 256
    && [value.imageCount, value.chartCount].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 256);
}
module.exports = { MAX_NATIVE_PRESENTATION_MODEL_BYTES: MAX_MODEL, MAX_NATIVE_PRESENTATION_FILE_BYTES: MAX_FILE,
  isPresentationNativeContent, parsePresentationNativeContent, inspectPresentationPackage, readPresentationNativeBytes,
  createPresentationNativeExporter, installChatPresentationNative, validatePresentationNativeMetadata };
