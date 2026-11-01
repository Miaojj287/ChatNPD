"use strict";

const { Script } = require("node:vm");
const { boundedClone, checkProgram } = require("./rea-chat-dynamic-content.cjs");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const has = (value, key) => Object.hasOwn(value, key);
const DATA_FIELDS = ["constants", "appData"];
const STATUS_KEY = "__nativeSequenceStatus";

function completeProgram(value) {
  if (!record(value) || Object.keys(value).some(key => !["code", "constants", "appData", "requiredComponents"].includes(key))
    || !record(value.constants) || !record(value.appData) || !Array.isArray(value.requiredComponents)) throw Error("invalid-native-output");
  checkProgram(value);
  // Syntax compilation only; the original renderer owns all execution.
  new Script(value.code, { filename: "chatnpd-native-output.js" });
  return value;
}

/** Every operation is an independently complete JSON document. No partial
 * strings, missing brackets, source fragments or inferred values are used. */
function parseNativeCarrier(text) {
  const value = boundedClone(JSON.parse(text));
  if (!record(value)) throw Error("invalid-native-output");
  if (value.version === 1) {
    if (Object.keys(value).some(key => !["version", "model_dil_v2"].includes(key))) throw Error("invalid-native-output");
    return { version: 1, operation: "start", program: completeProgram(value.model_dil_v2) };
  }
  if (value.version !== 2 || typeof value.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.id)
    || !["start", "update", "append", "finish"].includes(value.operation)) throw Error("invalid-native-output");
  const allowed = ["version", "id", "operation", ...(value.operation === "start" ? ["model_dil_v2"]
    : value.operation === "finish" ? [] : DATA_FIELDS)];
  if (Object.keys(value).some(key => !allowed.includes(key))) throw Error("invalid-native-output");
  if (value.operation === "start") {
    const program = completeProgram(value.model_dil_v2);
    if (has(program.appData, STATUS_KEY)) throw Error("reserved-native-data");
    return { ...value, program };
  }
  if (value.operation !== "finish" && (!DATA_FIELDS.some(key => has(value, key))
    || DATA_FIELDS.some(key => has(value, key) && !record(value[key])))) throw Error("invalid-native-output");
  if (has(value.appData ?? {}, STATUS_KEY)) throw Error("reserved-native-data");
  return value;
}

function updateNativeProgram(program, operation) {
  if (!["update", "append", "finish"].includes(operation.operation)) throw Error("invalid-native-update");
  let next = { ...program, appDirectiveSequenceActive: operation.operation !== "finish" };
  for (const field of DATA_FIELDS) {
    if (!has(operation, field)) continue;
    const patch = operation[field];
    if (operation.operation === "update") next[field] = { ...program[field], ...patch };
    else {
      const values = { ...program[field] };
      for (const [key, items] of Object.entries(patch)) {
        if (!has(program[field], key) || !Array.isArray(program[field][key]) || !Array.isArray(items)) throw Error("invalid-native-append");
        Object.defineProperty(values, key, { value: [...program[field][key], ...items], enumerable: true, configurable: true, writable: true });
      }
      next[field] = values;
    }
  }
  next.appData = { ...next.appData, [STATUS_KEY]: operation.operation === "finish" ? "finished_successfully" : "in_progress" };
  next = boundedClone(next);
  checkProgram(next);
  return next;
}

module.exports = { parseNativeCarrier, updateNativeProgram };
