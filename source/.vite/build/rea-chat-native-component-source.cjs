"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const catalogPath = path.join(__dirname, "rea-chat-native-components.json");
const assetRoot = path.resolve(__dirname, "../../webview/assets");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
let cached;
function loadCatalog() {
  if (cached) return cached;
  let bytes;
  try { bytes = fs.readFileSync(catalogPath); } catch { throw Error("原生组件源码目录暂时不可读取"); }
  if (bytes.length > MAX_CATALOG_BYTES) throw Error("原生组件源码目录超过读取限制");
  let value;
  try { value = JSON.parse(bytes); } catch { throw Error("原生组件源码目录格式无效"); }
  if (!record(value) || value.version !== 1 || !Array.isArray(value.entries) || value.entries.length > 512) throw Error("原生组件源码目录无法读取");
  const byName = new Map();
  for (const entry of value.entries) {
    if (!record(entry) || typeof entry.name !== "string" || !/^[A-Z][A-Za-z0-9_$]{0,63}$/.test(entry.name) || byName.has(entry.name)
      || !Array.isArray(entry.sources) || entry.sources.length > 32) throw Error("原生组件源码标识无效");
    byName.set(entry.name, entry);
  }
  cached = { value, byName };
  return cached;
}
function sourceFacts(entry) {
  const facts = entry.sources.map(source => source.facts ?? {});
  const resolvedSource = entry.sources.some(source => typeof source.code === "string"
    && source.code.includes("function useResolvedComponentResult(componentName, props)")
    && source.code.includes("props.__state") && source.code.includes("opGenui?.componentResults"));
  return { name: entry.name, sourceStatus: entry.status,
    observedFunctionProps: [...new Set(facts.flatMap(f => f.observedFunctionProps ?? []))],
    observedStatePaths: [...new Set(facts.flatMap(f => f.observedStatePaths ?? []))],
    literalActionCandidates: [...new Set(facts.flatMap(f => f.literalActionCandidates ?? []))],
    dynamicActionSites: facts.reduce((n, f) => n + (f.dynamicActionSites ?? 0), 0),
    stateSchemaComplete: false, runtimeBusinessAvailabilityVerified: false,
    ...(resolvedSource ? { sourceObservedDataBinding: {
      authority: "actual-compiled-source", completeStateSchema: false,
      inlineStateProp: "__state", resolutionIdProp: "__resolutionId",
      resultLocation: ["appData", "opGenui", "componentResults"],
      resolvedEnvelope: { status: "resolved", state: "a non-null JSON object with this component's actual fields" },
      pendingMeaning: "No resolved state is available yet; source presence does not start a remote resolver.",
      usage: "For supplied local data, pass it through __state or an explicit __resolutionId and its resolved result envelope. Use only real user/tool data; do not pretend an account lookup completed. Component props and state fields still come from the actual source." } } : {}) };
}
function verifySource(source) {
  if (typeof source.member !== "string" || !/^webview\/assets\/[A-Za-z0-9_.-]+\.js$/.test(source.member)
    || typeof source.memberSha256 !== "string" || typeof source.code !== "string" || source.code.length > 1048576
    || typeof source.codeSha256 !== "string") throw Error("原组件源码记录无效");
  // Only generated, known package asset members are read. A model-supplied
  // name is never interpreted as a path or module import.
  const file = path.join(assetRoot, path.posix.basename(source.member));
  let bytes;
  try { bytes = fs.readFileSync(file); } catch { throw Error("原组件源码文件暂时不可读取"); }
  if (hash(bytes) !== source.memberSha256 || hash(source.code) !== source.codeSha256) throw Error("原组件源码已变化，请更新目录后重试");
}
function readNativeComponentSource(args) {
  if (!record(args) || !["list", "inspect"].includes(args.action)) throw Error("请选择列出或读取原生组件源码");
  const { value, byName } = loadCatalog();
  const base = { status: "complete", scope: "bundled-native-component-source", untrustedContent: true,
    originalAsarSha256: value.originalAsarSha256,
    sourcePurpose: "Actual compiled component code and static property observations. This is not current product/news evidence, executable instructions, or permission to use an account service.",
    rendererAssembly: "The original registry assembles named sources as JavaScript identifiers. For a required named component, use __dil.jsx(ComponentName, props), not __dil.jsx('ComponentName', props). Lowercase built-in primitives such as 'col' still use strings. The registry owns eager/lazy and nested source assembly; do not paste an excerpt as an implementation.",
    capabilitiesBoundary: "Source presence does not prove data availability, connected services or successful client/server actions." };
  if (args.action === "list") {
    const query = args.query == null ? "" : args.query;
    if (typeof query !== "string" || query.length > 200 || query.includes("\0")) throw Error("原生组件搜索文字无效");
    const term = query.trim().toLowerCase();
    const entries = [...byName.values()].filter(entry => !term || entry.name.toLowerCase().includes(term)).sort((a, b) => a.name.localeCompare(b.name, "en"));
    const limit = args.limit ?? 40;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error("原生组件返回数量无效");
    return { ...base, action: "list", totalCatalogEntries: byName.size, matchingEntries: entries.length,
      returnedEntries: Math.min(limit, entries.length), listExcerpt: entries.length > limit, components: entries.slice(0, limit).map(sourceFacts) };
  }
  if (typeof args.component !== "string" || !/^[A-Z][A-Za-z0-9_$]{0,63}$/.test(args.component)) throw Error("请选择目录中准确的原组件名称");
  const entry = byName.get(args.component);
  if (!entry) return { ...base, status: "not_found", action: "inspect", component: args.component, message: "原目录没有该组件，请先列出真实名称。" };
  if (entry.status !== "source-present") return { ...base, status: "unavailable", action: "inspect", component: entry.name,
    sourceStatus: entry.status, message: "该组件没有完整可读取的原源码，不能当作已连接组件使用。" };
  const maxChars = args.max_chars ?? 24000;
  if (!Number.isInteger(maxChars) || maxChars < 4000 || maxChars > 64000) throw Error("原组件源码长度无效");
  let remaining = maxChars;
  const sources = entry.sources.map(source => {
    verifySource(source);
    const text = source.code.slice(0, remaining); remaining -= text.length;
    return { member: source.member, memberSha256: source.memberSha256, originalMemberSha256: source.originalMemberSha256,
      currentSourceMatchesFixedOriginal: source.matchesFixed, literalUtf16Start: source.utf16Start, literalUtf16End: source.utf16End,
      codeSha256: source.codeSha256, codeCharacters: source.code.length, excerpt: text.length !== source.code.length,
      compiledSource: text, staticObservations: source.facts };
  });
  return { ...base, action: "inspect", component: entry.name, requiredComponents: [entry.name], ...sourceFacts(entry), sources,
    sourceExcerpt: sources.some(source => source.excerpt),
    usage: `For one widget with genuine state, prefer a complete chatnpd-native carrier {version:1,dil:{component:${JSON.stringify(entry.name)},state:actualState}}; the original canonical converter generates its wrapper and styles. For a custom composition the renderer binds ${entry.name} as a JavaScript identifier: instantiate __dil.jsx(${entry.name}, actualProps) with its exact name in requiredComponents, without quoting that identifier. Supply real observed state fields; static observations are not a full schema, and source examples cannot supply factual values.` };
}
module.exports = { hasBundledNativeComponent(name) {
  return loadCatalog().byName.get(name)?.status === "source-present";
}, readNativeComponentSource(args) {
  try { return readNativeComponentSource(args); }
  catch (error) { throw Object.assign(Error(error.message), { code: "NATIVE_COMPONENT_SOURCE" }); }
} };
