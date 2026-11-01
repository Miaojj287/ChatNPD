/** Original pure source contracts are shared with the trusted local save handler. */
import { inspectNativeSource } from "./rea-chat-native-edit-core.js";
import { i as initializeOriginalProse, p as projectOriginalProse } from "./snapshot-5a776e2a87e6.js";
export { normalizeNativeSourceMetadata, inspectNativeSource, prepareNativeSource, editNativeSourceRegion, serializeNativeSourceRegion } from "./rea-chat-native-edit-core.js";

/** The shipped Page snapshot projects valid compiler ranges to its original
 * prose component. This Map/ProseMirror document result is renderer-local and
 * deliberately carries no public save operation. */
export function inspectNativeSourcePresentation(source, rawMetadata) {
  const current = inspectNativeSource(source, rawMetadata);
  if (!current.available) return { ...current, editable: false, projection: null };
  try {
    initializeOriginalProse();
    const projection = projectOriginalProse(current.source, current.metadata);
    if (!projection?.regions?.size) return { ...{ available: false, editable: false, reason: "invalid_prose_projection", source, metadata: current.metadata, program: null, regions: [] }, projection: null };
    return { ...current, editable: false, projection: { code: projection.code, regions: projection.regions } };
  } catch { return { available: false, editable: false, reason: "invalid_prose_projection", source, metadata: current.metadata, program: null, regions: [], projection: null }; }
}

