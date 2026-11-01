/** Authored DIL sources from the fixed original package. The canonical loaders
 * own source assembly; provider-supplied names never become import paths. */
const MAX_SOURCE_BYTES = 1048576;
const MAX_DATA_BYTES = 1048576;
const NAME = /^[A-Z][A-Za-z0-9_$]{0,63}$/;
const encoder = new TextEncoder();
const EMPTY = Object.freeze({});
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const validName = value => typeof value === "string" && NAME.test(value) && value !== "DIL" && value !== "GenUI";

function validData(value, depth = 0, seen = new Set()) {
  if (depth > 32) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  const valid = (Array.isArray(value) || record(value)) && Object.values(value).every(item => validData(item, depth + 1, seen));
  seen.delete(value);
  return valid;
}

function copyRecord(value, required = false) {
  if (value === undefined) return required ? null : undefined;
  if (!record(value) || !validData(value)) return null;
  try {
    const serialized = JSON.stringify(value);
    return encoder.encode(serialized).byteLength <= MAX_DATA_BYTES ? JSON.parse(serialized) : null;
  } catch { return null; }
}

/** Pure JSON normalization; original schema conversion occurs after a real
 * named source is loaded. Legacy raw trees are not prebuilt widgets. */
export function normalizeNativePrebuilt(value) {
  if (record(value?.dil)) value = value.dil;
  if (!record(value) || !validName(value.component)) return null;
  const state = copyRecord(value.state, true), appData = copyRecord(value.appData);
  if (state === null || appData === null || value.type !== undefined && typeof value.type !== "string") return null;
  return { component: value.component, state, ...(appData === undefined ? {} : { appData }), ...(value.type === undefined ? {} : { type: value.type }) };
}

let originalPromise;
const loadedSources = new Map();
const emptyCatalogs = new Map();
const extraCatalogs = new WeakMap();

async function originalRegistry() {
  return originalPromise ??= Promise.all([
    import("./media-83f159c0399d.js"), import("./app-initial-feb30b196d11.js"),
  ]).then(([media, initial]) => {
    media.f();
    initial.qan();
    return { media, initial };
  }).catch(error => { originalPromise = undefined; throw error; });
}

function sourceWithinLimit(source) {
  return typeof source === "string" && source.length > 0 && encoder.encode(source).byteLength <= MAX_SOURCE_BYTES;
}

async function namedSource(name, media) {
  if (own(media.g, name)) return media.g[name];
  if (!own(media.p, name)) return null;
  let pending = loadedSources.get(name);
  if (!pending) {
    // Zi/$i in the original loader assembles all same-root nested sources;
    // OpGenuiResolvedComponentBoundary is supplied by the original base map.
    pending = Promise.resolve().then(() => media.p[name]()).then(source => {
      if (!sourceWithinLimit(source)) throw new Error(`原组件 ${name} 的源码无效或过长`);
      return source;
    }).catch(error => { loadedSources.delete(name); throw error; });
    loadedSources.set(name, pending);
  }
  return pending;
}

/** Returns a stable catalog for one requested set. The fixed catalog contains
 * 27 eager authored sources; its 292 lazy sources load only when requested.
 * Inert source inspection found each authored source closes over its JSX
 * dependencies; the canonical wrapper supplies its native boundary. */
export async function loadNativeRegistry(requiredComponents = [], { extraComponents = EMPTY } = {}) {
  if (!Array.isArray(requiredComponents) || requiredComponents.length > 256) throw new Error("原生组件列表无效或过长");
  const names = [...new Set(requiredComponents)].sort();
  if (names.some(name => !validName(name))) throw new Error("原生组件名称无效");
  const extras = record(extraComponents) ? extraComponents : EMPTY;
  const cache = extras === EMPTY ? emptyCatalogs : extraCatalogs.get(extras) ?? new Map();
  if (extras !== EMPTY && !extraCatalogs.has(extras)) extraCatalogs.set(extras, cache);
  const key = names.join("\0");
  if (cache.has(key)) return cache.get(key);
  const pending = originalRegistry().then(async ({ media, initial }) => {
    const components = Object.assign(Object.create(null), media.g);
    for (const [name, source] of Object.entries(extras)) {
      if (validName(name) && sourceWithinLimit(source)) Object.defineProperty(components, name, { value: source, enumerable: true, configurable: true });
    }
    const missingNames = [], failures = [], loadedNames = [];
    await Promise.all(names.map(async name => {
      if (own(components, name)) return;
      try {
        const source = await namedSource(name, media);
        if (source === null) { missingNames.push(name); return; }
        Object.defineProperty(components, name, { value: source, enumerable: true, configurable: true });
        loadedNames.push(name);
      } catch (error) { failures.push({ name, message: error.message }); }
    }));
    return Object.freeze({ components: Object.freeze(components), componentOptions: media.m,
      convertPrebuilt: (value, widgetInstanceId) => initial.Yan(value, components, media.m, widgetInstanceId),
      requestedNames: names, loadedNames: loadedNames.sort(), missingNames: missingNames.sort(), failures });
  }).catch(error => { cache.delete(key); throw error; });
  cache.set(key, pending);
  const result = await pending;
  if (result.failures.length) cache.delete(key);
  return result;
}

/** Original Yan/iwr conversion: authentic component name + state -> native
 * code/appData. Data and remote action availability remain host responsibilities. */
export async function convertNativePrebuilt(value, registry, widgetInstanceId) {
  const prebuilt = normalizeNativePrebuilt(value);
  if (!prebuilt || !registry?.components || !own(registry.components, prebuilt.component)) return null;
  const { initial } = await originalRegistry();
  return initial.Yan(prebuilt, registry.components, registry.componentOptions ?? EMPTY,
    typeof widgetInstanceId === "string" ? widgetInstanceId : undefined);
}

/** Once a catalog is ready, the original converter is synchronous. Its code
 * depends on the component/id; streamed state changes only its appData. */
export function convertLoadedNativePrebuilt(value, registry, widgetInstanceId) {
  const prebuilt = normalizeNativePrebuilt(value);
  if (!prebuilt || !registry?.components || !own(registry.components, prebuilt.component)
    || typeof registry.convertPrebuilt !== "function") return null;
  return registry.convertPrebuilt(prebuilt, typeof widgetInstanceId === "string" ? widgetInstanceId : undefined);
}

export function nativeReferenceRequirements(reference) {
  return reference?.prebuilt ? [reference.prebuilt.component] : reference?.program?.requiredComponents ?? [];
}
