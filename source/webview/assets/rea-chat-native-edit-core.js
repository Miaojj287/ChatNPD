/** Source editing uses the shipped compiler's maps, fingerprints, templates
 * and reference projection. No code or source substring is repaired here. */
import { gAt as validateOriginalMetadata, mAt as initializeOriginalMetadata } from "./app-initial-feb30b196d11.js";
import { o as initializeOriginalEditing, s as importOriginalSource, r as prepareOriginalSource,
  i as projectOriginalReferences, c as editOriginalRegion, u as validateOriginalDocument,
  l as serializeOriginalDocument } from "./dil-ec8ccc8eb938.js";

const MAX_SOURCE_BYTES = 262144;
const MAX_METADATA_BYTES = 1048576;
const encoder = new TextEncoder();
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function cloneBounded(value, maximum = MAX_METADATA_BYTES) {
  let count = 0;
  function visit(node, depth) {
    if (++count > 50000 || depth > 32) throw Error("source-metadata-limit");
    if (node === null || typeof node === "string" || typeof node === "boolean" || typeof node === "number" && Number.isFinite(node)) return;
    if (Array.isArray(node)) { node.forEach(child => visit(child, depth + 1)); return; }
    if (record(node) && [Object.prototype, null].includes(Object.getPrototypeOf(node))) {
      Object.values(node).forEach(child => visit(child, depth + 1)); return;
    }
    throw Error("source-metadata-invalid");
  }
  visit(value, 0);
  const json = JSON.stringify(value);
  if (encoder.encode(json).byteLength > maximum) throw Error("source-metadata-limit");
  return JSON.parse(json);
}

function initialize() { initializeOriginalMetadata(); initializeOriginalEditing(); }

/** Local snapshots use contentReferences; the original source contract uses
 * content_references. Preserve the original spelling when both are present. */
export function normalizeNativeSourceMetadata(raw) {
  initialize();
  if (!record(raw)) return null;
  try {
    const candidate = cloneBounded(raw);
    if (!Object.hasOwn(candidate, "content_references") && Array.isArray(candidate.contentReferences)) candidate.content_references = candidate.contentReferences;
    return validateOriginalMetadata(candidate) ?? null;
  } catch { return null; }
}

function readonly(source, reason, metadata = null) {
  return { available: false, editable: false, reason, source, metadata, program: null, regions: [] };
}

/** `program` is the original recovered program, including region document
 * constants and editing ranges. The original renderer owns its projection. */
export function inspectNativeSource(source, rawMetadata) {
  initialize();
  if (typeof source !== "string" || encoder.encode(source).byteLength > MAX_SOURCE_BYTES) return readonly(null, "source_limit");
  const metadata = normalizeNativeSourceMetadata(rawMetadata);
  if (!metadata) return readonly(source, "invalid_metadata");
  try {
    const projectedMetadata = projectOriginalReferences(source, metadata);
    const program = projectedMetadata && importOriginalSource(source, projectedMetadata);
    if (!program) return readonly(source, "invalid_source_map_or_fingerprint", metadata);
    const regions = Object.entries(program.editing.regions).map(([id, region]) => ({ id, region, document: program.constants[id] }))
      .filter(item => validateOriginalDocument(item.document, item.region));
    if (!regions.length) return readonly(source, "no_editable_regions", projectedMetadata);
    return { available: true, editable: true, reason: null, source, metadata: projectedMetadata, program, regions };
  } catch { return readonly(source, "invalid_source_projection", metadata); }
}

export function prepareNativeSource(source, metadata) {
  const current = inspectNativeSource(source, metadata);
  if (!current.editable) return current;
  try {
    const prepared = prepareOriginalSource(current.source, current.metadata);
    return prepared ? inspectNativeSource(prepared.source, prepared.metadata) : readonly(source, "invalid_source_projection", current.metadata);
  } catch { return readonly(source, "invalid_source_projection", current.metadata); }
}

export function editNativeSourceRegion({ source, metadata, regionId, document }) {
  const current = inspectNativeSource(source, metadata);
  if (!current.editable) return current;
  if (typeof regionId !== "string") return readonly(source, "invalid_region", current.metadata);
  const selected = current.regions.find(item => item.id === regionId);
  if (!selected) return readonly(source, "invalid_region", current.metadata);
  try {
    const doc = cloneBounded(document, MAX_SOURCE_BYTES);
    if (!validateOriginalDocument(doc, selected.region)) return readonly(source, "invalid_document", current.metadata);
    const edited = editOriginalRegion(current.source, current.metadata, regionId, doc);
    return edited ? inspectNativeSource(edited.source, edited.metadata) : readonly(source, "invalid_source_projection", current.metadata);
  } catch { return readonly(source, "invalid_document", current.metadata); }
}

export function serializeNativeSourceRegion(document, region, wrap = false) {
  initialize();
  try {
    const doc = cloneBounded(document, MAX_SOURCE_BYTES), template = cloneBounded(region);
    return validateOriginalDocument(doc, template) ? serializeOriginalDocument(doc, template, wrap) : null;
  } catch { return null; }
}
