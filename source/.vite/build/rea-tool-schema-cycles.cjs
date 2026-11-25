"use strict";

// Gemini (including OpenAI-compatible Gemini routes such as comein) rejects a
// tool schema whose $ref graph loops back through required fields, e.g. the
// codex_app request_environment_input JSON value type:
//   $defs.__schema0 = anyOf[..., {type:"array", items:{$ref:__schema0}},
//                              {type:"object", additionalProperties:{$ref:__schema0}}]
// ("ref loops are only supported if they include optional or nullable
// property values ... found at $defs.__schema0.anyOf.5.additionalProperties").
// For those models only, a schema that contains such a loop is rewritten with
// its local references inlined; the recursive occurrence becomes an
// unconstrained schema ({}), keeping its description. Schemas without a loop
// are returned unchanged, so every other tool keeps its exact definition.

const LOCAL_REF = /^#\/(\$defs|definitions)\/([^/]+)$/;
const MAX_NODES = 20000;

function decode(segment) { return segment.replace(/~1/g, "/").replace(/~0/g, "~"); }

function definitionsOf(schema) {
  return { $defs: schema && typeof schema.$defs === "object" ? schema.$defs : {},
    definitions: schema && typeof schema.definitions === "object" ? schema.definitions : {} };
}

function resolve(defs, ref) {
  const match = typeof ref === "string" ? LOCAL_REF.exec(ref) : null;
  if (!match) return undefined;
  const table = defs[match[1]], name = decode(match[2]);
  return Object.prototype.hasOwnProperty.call(table, name) ? table[name] : undefined;
}

/** True when following local $refs from the root can reach a ref already on the path. */
function hasRefCycle(schema) {
  if (!schema || typeof schema !== "object") return false;
  const defs = definitionsOf(schema);
  const state = new Map(); // ref -> "visiting" | "done"
  let cycle = false;
  const walk = (node, depth) => {
    if (cycle || depth > 256 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    for (const [key, value] of Object.entries(node)) {
      if (key === "$defs" || key === "definitions") continue;
      if (key === "$ref" && typeof value === "string") {
        const target = resolve(defs, value);
        if (target === undefined) continue;
        const seen = state.get(value);
        if (seen === "visiting") { cycle = true; return; }
        if (seen === "done") continue;
        state.set(value, "visiting"); walk(target, depth + 1); state.set(value, "done");
      } else walk(value, depth + 1);
    }
  };
  walk(schema, 0);
  return cycle;
}

/** Inline local refs; a ref that recurs on the current path becomes {}. */
function inlineWithoutCycles(schema) {
  const defs = definitionsOf(schema);
  let nodes = 0;
  const copy = (node, stack) => {
    if (++nodes > MAX_NODES) throw Error("Tool schema is too large to inline for this model");
    if (Array.isArray(node)) return node.map(item => copy(item, stack));
    if (!node || typeof node !== "object") return node;
    let out = {};
    if (typeof node.$ref === "string" && resolve(defs, node.$ref) !== undefined) {
      const ref = node.$ref;
      const { $ref, ...siblings } = node;
      const expanded = stack.includes(ref) ? {} : copy(resolve(defs, ref), [...stack, ref]);
      out = { ...expanded };
      for (const [key, value] of Object.entries(siblings)) out[key] = copy(value, stack);
      return out;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "$defs" || key === "definitions") continue;
      out[key] = copy(value, stack);
    }
    return out;
  };
  return copy(schema, []);
}

function geminiCompatibleToolSchema(schema) {
  return hasRefCycle(schema) ? inlineWithoutCycles(schema) : schema;
}

function isGeminiModel(target) {
  return /gemini/i.test(String(target?.model ?? ""));
}

/** Chat Completions body: rewrite only looping function parameter schemas for Gemini targets. */
function adaptToolSchemasForModel(target, body) {
  if (!isGeminiModel(target) || !Array.isArray(body?.tools)) return { body, rewritten: [] };
  const rewritten = [];
  const tools = body.tools.map(tool => {
    const parameters = tool?.type === "function" ? tool.function?.parameters : undefined;
    if (!parameters || !hasRefCycle(parameters)) return tool;
    rewritten.push(tool.function.name);
    return { ...tool, function: { ...tool.function, parameters: inlineWithoutCycles(parameters) } };
  });
  return { body: rewritten.length ? { ...body, tools } : body, rewritten };
}

module.exports = { hasRefCycle, inlineWithoutCycles, geminiCompatibleToolSchema, isGeminiModel, adaptToolSchemasForModel };
