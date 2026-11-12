"use strict";

// Describe two fixed host API surfaces without constructing a Session,
// invoking accessors, or returning native objects or stored property values.
const MAX_MEMBERS = 256, MAX_PROTOTYPES = 8;
const isObject = value => value !== null && ["object", "function"].includes(typeof value);
function ownData(value, key) {
  if (!isObject(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
}
function surface(value) {
  if (!isObject(value)) return { status: "unavailable", reason: "data-descriptor-not-observed" };
  const descriptors = Object.getOwnPropertyDescriptors(value), names = Object.keys(descriptors).sort();
  return { status: "observed", ownStringCount: names.length,
    omittedStringCount: Math.max(0, names.length - MAX_MEMBERS),
    omittedSymbolCount: Object.getOwnPropertySymbols(descriptors).length,
    members: names.slice(0, MAX_MEMBERS).map(name => {
      const descriptor = descriptors[name];
      return { name, kind: Object.hasOwn(descriptor, "value") ? "data" : "accessor",
        valueType: Object.hasOwn(descriptor, "value") ? typeof descriptor.value : null,
        getter: typeof descriptor.get === "function", setter: typeof descriptor.set === "function" };
    }) };
}
function prototypes(value) {
  const layers = [], seen = new Set();
  let current = value;
  while (isObject(current) && current !== Object.prototype && current !== Function.prototype &&
      layers.length < MAX_PROTOTYPES && !seen.has(current)) {
    seen.add(current);
    layers.push({ depth: layers.length, ...surface(current) });
    current = Object.getPrototypeOf(current);
  }
  return { status: layers.length ? "observed" : "unavailable", layers,
    truncated: isObject(current) && current !== Object.prototype && current !== Function.prototype };
}
function inspectBinding(name, className, instanceName) {
  try {
    const linkedBinding = ownData(process, "_linkedBinding");
    if (typeof linkedBinding !== "function") return { name, status: "unavailable", reason: "linked-binding-unavailable" };
    const binding = Reflect.apply(linkedBinding, process, [name]);
    const constructor = ownData(binding, className);
    const classPrototype = ownData(constructor, "prototype");
    const instance = instanceName ? ownData(binding, instanceName) : undefined;
    const prototype = isObject(classPrototype) ? classPrototype : isObject(instance) ? Object.getPrototypeOf(instance) : undefined;
    return { name, status: "observed", exports: surface(binding), constructor: surface(constructor),
      prototypeSource: isObject(classPrototype) ? "class-data-descriptor" : isObject(instance) ? "instance-data-descriptor" : "unavailable",
      prototypes: prototypes(prototype) };
  } catch {
    return { name, status: "unavailable", reason: "fixed-binding-projection-unavailable" };
  }
}
function inspectNativeBrowserDescriptors() {
  if (ownData(process, "type") !== "browser") return { schema: "ChatNPDNativeBrowserDescriptors.v1", status: "unavailable", reason: "main-process-required" };
  const versions = ownData(process, "versions"), runtime = {};
  for (const name of ["chrome", "electron", "node"]) {
    const value = ownData(versions, name);
    runtime[name] = typeof value === "string" && /^[0-9A-Za-z.+_-]{1,80}$/.test(value) ? value : null;
  }
  return { schema: "ChatNPDNativeBrowserDescriptors.v1", status: "observed", runtime,
    bindings: [inspectBinding("electron_browser_session", "Session"), inspectBinding("electron_browser_app", "App", "app")],
    limits: { maxMembersPerSurface: MAX_MEMBERS, maxPrototypeLayers: MAX_PROTOTYPES },
    coverage: "fixed-binding-descriptor-names-and-types-only",
    accountState: "not-read", syncState: "not-read" };
}
module.exports = { inspectNativeBrowserDescriptors };
