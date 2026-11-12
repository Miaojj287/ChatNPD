"use strict";

const { Script } = require("node:vm");
const { boundedClone, checkProgram } = require("./rea-chat-dynamic-content.cjs");
const { hasBundledNativeComponent } = require("./rea-chat-native-component-source.cjs");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const has = (value, key) => Object.hasOwn(value, key);
const DATA_FIELDS = ["constants", "appData"];
const STATUS_KEY = "__nativeSequenceStatus";
function invalidShape(path, expected) {
  return Object.assign(Error("invalid-native-output"), { nativePath: path, nativeExpected: expected });
}

function completeProgram(value) {
  if (!record(value)) throw invalidShape("/model_dil_v2", "object with code, constants, appData and requiredComponents");
  if (Object.keys(value).some(key => !["code", "constants", "appData", "requiredComponents"].includes(key))) throw invalidShape("/model_dil_v2", "only code, constants, appData and requiredComponents");
  if (!record(value.constants)) throw invalidShape("/model_dil_v2/constants", "plain JSON object");
  if (!record(value.appData)) throw invalidShape("/model_dil_v2/appData", "plain JSON object");
  if (!Array.isArray(value.requiredComponents)) throw invalidShape("/model_dil_v2/requiredComponents", "array of original component names, inside model_dil_v2");
  checkProgram(value);
  // Syntax compilation only; the original renderer owns all execution.
  new Script(value.code, { filename: "chatnpd-native-output.js" });
  return value;
}
function completeAuthoredWidget(value) {
  if (!record(value) || Object.keys(value).some(key => !["component", "state", "appData", "type"].includes(key))) {
    throw invalidShape("/dil", "original authored widget with component, state and optional appData/type");
  }
  if (typeof value.component !== "string" || !/^[A-Z][A-Za-z0-9_$]{0,63}$/.test(value.component)
    || ["DIL", "GenUI"].includes(value.component)) throw invalidShape("/dil/component", "exact original registered component name");
  if (!hasBundledNativeComponent(value.component)) throw invalidShape("/dil/component", "a source-present component name from read_native_component_source list");
  if (!record(value.state)) throw invalidShape("/dil/state", "actual component state as a plain JSON object");
  if (has(value, "appData") && !record(value.appData)) throw invalidShape("/dil/appData", "plain JSON object");
  if (has(value, "type") && typeof value.type !== "string") throw invalidShape("/dil/type", "string");
  return value;
}

// Shorthand blocks for answers: the model sends only data; a fixed, reviewed
// layout renders it with the original DIL primitives (card grid, stat strip,
// and a simple box-and-arrow flow), like the original ChatGPT's answer cards.
const SHORT_TEXT = (value, max) => typeof value === "string" && value.trim() && value.length <= max;
function shorthandCards(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) throw invalidShape("/cards", "1 to 8 cards");
  return value.map((card, index) => {
    if (!record(card) || !SHORT_TEXT(card.value ?? card.title, 40) || !SHORT_TEXT(card.label, 60) || card.note != null && !SHORT_TEXT(card.note, 160)
      || card.kicker != null && !SHORT_TEXT(card.kicker, 30))
      throw invalidShape(`/cards/${index}`, "{kicker? (≤30), value (≤40 chars), label (≤60), note? (≤160)}");
    return { kicker: card.kicker ?? null, value: String(card.value ?? card.title), label: card.label, note: card.note ?? null };
  });
}
function shorthandSteps(value) {
  if (!Array.isArray(value) || value.length < 2 || value.length > 8) throw invalidShape("/steps", "2 to 8 {label, sub?}");
  return value.map((step, index) => {
    if (!record(step) || !SHORT_TEXT(step.label, 30) || step.sub != null && !SHORT_TEXT(step.sub, 40)) throw invalidShape(`/steps/${index}`, "{label (≤30), sub? (≤40)}");
    return { label: step.label, sub: step.sub ?? null };
  });
}
function shorthandTabs(value) {
  if (!Array.isArray(value) || value.length < 2 || value.length > 6) throw invalidShape("/tabs", "2 to 6 {label, title?, body, cards?}");
  return value.map((tab, index) => {
    if (!record(tab) || !SHORT_TEXT(tab.label, 20) || !SHORT_TEXT(tab.body, 800) || tab.title != null && !SHORT_TEXT(tab.title, 80))
      throw invalidShape(`/tabs/${index}`, "{label (≤20), title? (≤80), body (≤800), cards?}");
    return { label: tab.label, title: tab.title ?? null, body: tab.body, cards: tab.cards == null ? null : shorthandCards(tab.cards) };
  });
}
function shorthandFlow(value) {
  if (!record(value) || !Array.isArray(value.steps) || value.steps.length < 2 || value.steps.length > 5)
    throw invalidShape("/flow", "{title?, caption?, steps:[2..5 {label, value?, note?}]}");
  return { title: value.title ?? null, caption: value.caption ?? null, steps: value.steps.map((step, index) => {
    if (!record(step) || !SHORT_TEXT(step.label, 40) || step.value != null && !SHORT_TEXT(String(step.value), 24) || step.note != null && !SHORT_TEXT(step.note, 120))
      throw invalidShape(`/flow/steps/${index}`, "{label (≤40), value? (≤24), note? (≤120)}");
    return { label: step.label, value: step.value == null ? null : String(step.value), note: step.note ?? null };
  }) };
}
const SHORTHAND_CODE = `function Answer(){const c=DIL.useConstants();const parts=[];
if(c.title)parts.push(__dil.jsx('text',{key:'t',weight:'semibold'},c.title));
if(c.cards){const n=c.cards.length,cols=c.columns||(n===3||n>4&&n%3===0?3:n===1?1:2);parts.push(__dil.jsx('grid',{key:'g',columns:cols,gap:3},...c.cards.map((x,i)=>__dil.jsx('card',{key:'c'+i,padding:4,gap:1,radius:'xl',background:'surface-secondary'},x.kicker?__dil.jsx('caption',{color:'secondary'},x.kicker):null,__dil.jsx('text',{size:'xl',weight:'semibold',tabularNums:true},x.value),__dil.jsx('text',{weight:'semibold'},x.label),x.note?__dil.jsx('caption',{color:'tertiary'},x.note):null))));}
if(c.flow){const s=c.flow.steps,items=[];s.forEach((x,i)=>{if(i)items.push(__dil.jsx('text',{key:'a'+i,size:'xl',color:'tertiary'},'→'));items.push(__dil.jsx('card',{key:'s'+i,padding:4,gap:1,radius:'xl',background:'surface-secondary'},__dil.jsx('text',{weight:'semibold'},x.label),x.value?__dil.jsx('text',{size:'xl',weight:'semibold',tabularNums:true},x.value):null,x.note?__dil.jsx('caption',{color:'tertiary'},x.note):null));});
parts.push(__dil.jsx('card',{key:'f',padding:4,gap:3,radius:'xl',variant:'soft'},c.flow.title?__dil.jsx('caption',{color:'secondary'},c.flow.title):null,__dil.jsx('row',{gap:3,align:'center',justify:'center',wrap:true},...items),c.flow.caption?__dil.jsx('caption',{color:'tertiary'},c.flow.caption):null));}
if(c.steps){parts.push(__dil.jsx('card',{key:'st',padding:4,gap:3,radius:'xl',variant:'soft'},__dil.jsx('grid',{columns:Math.min(c.steps.length,5),gap:3},...c.steps.map((x,i)=>__dil.jsx('col',{key:'p'+i,gap:1,align:'center'},__dil.jsx('caption',{color:'tertiary',tabularNums:true},String(i+1).padStart(2,'0')),__dil.jsx('text',{weight:'semibold',textAlign:'center'},x.label),x.sub?__dil.jsx('caption',{color:'tertiary'},x.sub):null))),c.stepsCaption?__dil.jsx('caption',{color:'secondary'},c.stepsCaption):null));}
if(c.tabs){const [sel,setSel]=DIL.useState(c.tabs[0].label);const cur=c.tabs.find(x=>x.label===sel)||c.tabs[0];parts.push(__dil.jsx('card',{key:'tb',padding:4,gap:3,radius:'xl',background:'surface-secondary'},c.tabsTitle?__dil.jsx('text',{weight:'semibold'},c.tabsTitle):null,__dil.jsx('segmented-control',{label:c.tabsTitle||'切换',options:c.tabs.map(x=>({value:x.label,label:x.label})),value:cur.label,onChange:v=>setSel(v),size:'sm'}),cur.title?__dil.jsx('text',{size:'lg',weight:'semibold'},cur.title):null,__dil.jsx('text',{},cur.body),cur.cards?__dil.jsx('grid',{columns:cur.cards.length===1?1:2,gap:3},...cur.cards.map((x,i)=>__dil.jsx('card',{key:'tc'+i,padding:3,gap:1,radius:'lg',background:'surface-primary'},x.kicker?__dil.jsx('caption',{color:'secondary'},x.kicker):null,__dil.jsx('text',{weight:'semibold'},x.value),__dil.jsx('caption',{color:'tertiary'},x.label)))):null));}
if(c.caption)parts.push(__dil.jsx('caption',{key:'cap',color:'tertiary'},c.caption));
return __dil.jsx('col',{gap:3},...parts);}
DIL.render(__dil.jsx(Answer,{}));`;
function shorthandProgram(value) {
  const keys = ["version", "cards", "flow", "steps", "stepsCaption", "tabs", "tabsTitle", "title", "caption", "columns"];
  if (Object.keys(value).some(key => !keys.includes(key))) throw invalidShape("/", "shorthand: version 1 with cards and/or flow, optional title, caption, columns");
  if (value.title != null && !SHORT_TEXT(value.title, 80) || value.caption != null && !SHORT_TEXT(value.caption, 240)
    || value.columns != null && ![1, 2, 3].includes(value.columns)) throw invalidShape("/", "title ≤80, caption ≤240, columns 1–3");
  const constants = { ...(value.title ? { title: value.title } : {}), ...(value.caption ? { caption: value.caption } : {}),
    ...(value.columns ? { columns: value.columns } : {}), ...(has(value, "cards") ? { cards: shorthandCards(value.cards) } : {}),
    ...(has(value, "flow") ? { flow: shorthandFlow(value.flow) } : {}),
    ...(has(value, "steps") ? { steps: shorthandSteps(value.steps) } : {}), ...(value.stepsCaption && SHORT_TEXT(value.stepsCaption, 160) ? { stepsCaption: value.stepsCaption } : {}),
    ...(has(value, "tabs") ? { tabs: shorthandTabs(value.tabs) } : {}), ...(value.tabsTitle && SHORT_TEXT(value.tabsTitle, 60) ? { tabsTitle: value.tabsTitle } : {}) };
  return completeProgram({ code: SHORTHAND_CODE, constants, appData: {}, requiredComponents: [] });
}

/** Every operation is an independently complete JSON document. No partial
 * strings, missing brackets, source fragments or inferred values are used. */
function parseNativeCarrier(text) {
  const value = boundedClone(JSON.parse(text));
  if (!record(value)) throw Error("invalid-native-output");
  if (value.version === 1) {
    if (has(value, "cards") || has(value, "flow") || has(value, "steps") || has(value, "tabs")) return { version: 1, operation: "start", program: shorthandProgram(value) };
    if (has(value, "dil")) {
      if (Object.keys(value).some(key => !["version", "dil"].includes(key))) throw invalidShape("/", "only version and dil for an original authored widget");
      return { version: 1, operation: "start", prebuilt: completeAuthoredWidget(value.dil) };
    }
    if (Object.keys(value).some(key => !["version", "model_dil_v2"].includes(key))) throw invalidShape("/", "only version and model_dil_v2; code, constants, appData and requiredComponents belong inside model_dil_v2");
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
