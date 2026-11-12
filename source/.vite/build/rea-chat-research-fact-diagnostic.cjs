"use strict";

// A rejected batch keeps a public source locator, not its raw tool input.
// Existing fact validation remains the only acceptance gate. Diagnostics run
// that pure validator without publishing facts or executing a tool again.
const { createHash } = require("node:crypto");
const { recordResearchFacts, researchReadReceipt } = require("./rea-chat-research-facts.cjs");
const { parseJsonTokenTree, pointerTokens } = require("./rea-chat-json-record-spans.cjs");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hash = value => createHash("sha256").update(value, "utf8").digest("hex");
const instant = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const privateField = /^(?:api[_-]?key|access[_-]?token|token|secret|password|authorization|credentials|headers|base[_-]?url|account[_-]?number)$/i;
const secretText = value => typeof value === "string" && /(?:\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}|(?:api[_-]?key|access[_-]?token|password|authorization|secret)["']?\s*[=:]\s*\S+)/i.test(value);
const short = (value, maximum = 120) => typeof value === "string" && value.trim() && value.length <= maximum && !/[\x00-\x1f\x7f]/.test(value) && !secretText(value) && !/https?:\/\//i.test(value);
const codeSet = new Set(("FACT_REQUEST FACT_BATCH FACT_FIELD FACT_VALUE FACT_PRIVATE_FIELD FACT_VERSION_REQUIRED FACT_VERSION_OUTSIDE_REQUEST FACT_DATE FACT_SOURCE FACT_SOURCE_NOT_READ FACT_SOURCE_AMBIGUOUS FACT_SOURCE_OLD FACT_QUOTE_AMBIGUOUS FACT_QUOTE_MISMATCH FACT_SUBJECT_MISMATCH FACT_VERSION_MISMATCH FACT_VALUE_MISMATCH FACT_UNIT_MISMATCH FACT_DATE_NOT_IN_QUOTE FACT_SOURCE_REVISION FACT_SOURCE_REVISION_RECORD FACT_SOURCE_REVISION_UNBOUND FACT_LIMIT FACT_JSON_DOCUMENT FACT_JSON_SYNTAX FACT_JSON_LIMIT FACT_JSON_DUPLICATE_KEY FACT_JSON_POINTER FACT_JSON_PRIVATE_POINTER FACT_JSON_POINTER_NOT_FOUND FACT_JSON_INPUT FACT_JSON_SELECTOR FACT_JSON_READ FACT_JSON_RECORD FACT_JSON_RECORD_FIELD FACT_JSON_SUBJECT_FIELD FACT_JSON_VERSION_FIELD FACT_JSON_REVISION_FIELD FACT_JSON_DATE_FIELD FACT_JSON_NUMBER FACT_JSON_FRAGMENT FACT_JSON_QUOTE FACT_JSON_VALUE_MISMATCH FACT_JSON_UNIT_UNBOUND FACT_JSON_UNDECLARED_DATE FACT_JSON_UNDECLARED_UNIT FACT_JSON_UNDECLARED_VERSION FACT_JSON_UNDECLARED_REVISION").split(" "));
const ownerKeys = ["threadId", "messageId", "requestId", "sourceCallId"];
const publicUnits = new Set(["token","tokens","tokens/s","t/s","B","KB","MB","GB","TB","KiB","MiB","GiB","TiB","K","M","Billion","%","USD","CNY","RMB","HKD","EUR","元","万元","亿元","美元","亿","万","个","条","次","秒","毫秒","ms","s","min","小时","天"]);
function checkedOwner(owner) {
  if (!record(owner) || Object.keys(owner).length !== ownerKeys.length || ownerKeys.some(key => !Object.hasOwn(owner,key) || !short(owner[key], 512) || !/^[A-Za-z0-9_.:-]+$/.test(owner[key]))) return null;
  return Object.fromEntries(ownerKeys.map(key => [key, owner[key]]));
}
const normal = value => typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : "";
function fieldDiagnostic(value, content, maximum = 120) {
  if (value == null) return { state: "absent" };
  if (!short(value,maximum) || privateField.test(value)) return { state: "withheld" };
  return content?.includes(value) ? { state: "public-source-literal", value } : { state: "not-public-confirmed" };
}
function valueDiagnostic(value, content, privateCandidate) {
  if (privateCandidate || secretText(value)) return { state: "withheld" };
  const type = typeof value;
  if (!["string","number","boolean"].includes(type) || type === "number" && !Number.isFinite(value)) return { state: "invalid-type" };
  const encoded = type === "string" ? value : JSON.stringify(value);
  if (type === "string" && (!short(value,512) || !content?.includes(value))) return { state: "not-public-confirmed", type };
  if (type !== "string" && !content?.includes(encoded)) return { state: "not-public-confirmed", type };
  return { state: "public-source-summary", type, codeUnits: encoded.length, bytes: Buffer.byteLength(encoded), sha256: hash(encoded) };
}
function readBindings(context) {
  const result = [];
  for (const observation of (Array.isArray(context?.observations) ? context.observations : []).slice(0,128)) {
    const read = observation?.result, snapshot = read?.sourceSnapshot;
    if (observation?.tool !== "read_webpage" || observation.isError !== false || read?.status !== "complete" || !["html","markdown","text","json"].includes(read.contentFormat)
      || read.previousAccessFailure != null || !short(observation.toolCallId,2048) || !record(snapshot) || !Number.isFinite(instant(snapshot.requestedAt)) || !Number.isFinite(instant(read.retrievedAt))) continue;
    const receipt = researchReadReceipt(read,{requestedAt:snapshot.requestedAt});
    if (!receipt || snapshot.read_tool_call_id != null && snapshot.read_tool_call_id !== observation.toolCallId
      || !["version","requestedAt","source_url","source_sha256","retrieved_at","returnedCharacters","coordinateUnit","excerpt"].every(key => JSON.stringify(snapshot[key]) === JSON.stringify(receipt[key]))) continue;
    result.push({ read, observation, receipt, content: read.content.slice(0,receipt.returnedCharacters) });
  }
  return result;
}
function selectedRead(bindings, input) {
  if (!record(input)) return null;
  // URLs are used privately to identify an existing public read and never
  // retained. Inexact SHA/time are explicit diagnostic failures, not aliases.
  let url; try { url = new URL(input.source_url).href; } catch { return null; }
  const sameUrl = bindings.filter(binding => binding.receipt.source_url === url);
  const exact = sameUrl.filter(binding => binding.receipt.source_sha256 === input.source_sha256 && binding.receipt.retrieved_at === input.retrieved_at);
  const candidates = exact.length ? exact : sameUrl.filter(binding => binding.receipt.retrieved_at === input.retrieved_at);
  return candidates.length === 1 ? candidates[0] : null;
}
function quoteDiagnostic(binding,input) {
  if (!binding) return { state: "unbound", coordinateUnit: "utf16-code-units" };
  const content = binding.content, quote = input.quote;
  let start = input.quote_start, end = input.quote_end, derived = false;
  if (start == null && end == null && typeof quote === "string" && quote.length <= 2400 && !secretText(quote)) {
    start = content.indexOf(quote); end = start + quote.length; derived = true;
    if (start < 0 || content.indexOf(quote,start+1) !== -1) return { state: start < 0 ? "not-found" : "ambiguous", coordinateUnit:"utf16-code-units" };
  }
  const scalarRange = Number.isSafeInteger(start) && Number.isSafeInteger(end);
  const splits = index => index > 0 && index < content.length && /[\uD800-\uDBFF]/.test(content[index-1]) && /[\uDC00-\uDFFF]/.test(content[index]);
  if (!scalarRange || start < 0 || end <= start || end > content.length || splits(start) || splits(end)) return { state:"invalid-range", coordinateUnit:"utf16-code-units",
    ...(Number.isSafeInteger(start)?{requestedStart:start}:{}),...(Number.isSafeInteger(end)?{requestedEnd:end}:{}) };
  const actual = content.slice(start,end);
  return { state: actual === quote ? "exact" : "mismatch", start, end, derived, coordinateUnit:"utf16-code-units",
    ...(secretText(actual)?{sourceFragmentWithheld:true}:{sourceQuoteSha256:hash(actual)}) };
}
function publicSelector(selector,binding) {
  if (selector == null) return { state:"absent" };
  if (!record(selector) || !binding || binding.read.contentFormat !== "json") return { state:"not-public-confirmed" };
  let tree; try { tree=parseJsonTokenTree(binding.content).root; } catch { return {state:"document-unconfirmed"}; }
  const fields=["record_pointer","subject_pointer","value_pointer","version_pointer","unit_pointer","as_of_pointer","revision_pointer"], pointers={};
  for(const field of fields)if(Object.hasOwn(selector,field)){
    let tokens,node=tree;
    try { tokens=pointerTokens(selector[field]); } catch { return {state:"withheld-or-invalid"}; }
    for(const token of tokens){if(secretText(token)||privateField.test(token)){node=null;break;}node=node?.type==="object"?node.index.get(token)?.value:node?.type==="array"&&/^(?:0|[1-9]\d*)$/.test(token)?node.items[Number(token)]:null;}
    if(!node)return{state:"not-public-confirmed"};pointers[field]=selector[field];
  }
  return {state:"public-source-pointers",pointers};
}
function candidateDiagnostic(context,input,index,bindings) {
  const binding=selectedRead(bindings,input), content=binding?.content;
  const privateCandidate=!record(input)||privateField.test(input.property??"")||secretText(input.subject)||secretText(input.property);
  const result={index,source:binding?{state:"actual-public-read",readToolCallId:binding.observation.toolCallId,sourceSha256:binding.receipt.source_sha256,retrievedAt:binding.receipt.retrieved_at,
    readRequestedAt:binding.receipt.requestedAt,belongsToRequestedScope:binding.receipt.requestedAt===context.scope?.requestedAt&&Date.parse(binding.receipt.retrieved_at)>=Date.parse(context.scope?.requestedAt),
    submittedShaMatches:input.source_sha256===binding.receipt.source_sha256}: {state:"unbound"},quote:quoteDiagnostic(binding,input??{})};
  if(privateCandidate)return{...result,quote:{state:"withheld",coordinateUnit:"utf16-code-units"},fieldsWithheld:true,valueSummary:{state:"withheld"}};
  result.subject=fieldDiagnostic(input.subject,content);result.property=fieldDiagnostic(input.property,content);result.unit=fieldDiagnostic(input.unit,content,80);
  const requestedSubjects=Array.isArray(context.scope?.subjects)?context.scope.subjects:[];
  result.modelVersion=fieldDiagnostic(input.version,content);result.subjectRequested=requestedSubjects.some(subject=>normal(subject)===normal(input.subject));
  if(binding&&result.subject.state==="not-public-confirmed"&&result.subjectRequested&&short(input.subject))result.subject={state:"requested-subject",value:input.subject};
  if(binding&&result.modelVersion.state==="not-public-confirmed"&&short(input.version)&&requestedSubjects.some(subject=>normal(subject)===normal(input.version)))result.modelVersion={state:"requested-model-version",value:input.version};
  // A fixed vocabulary of public units can retain the attempted mismatch.
  // Arbitrary unconfirmed unit text remains withheld, including secrets.
  if(binding&&result.unit.state==="not-public-confirmed"&&publicUnits.has(input.unit))result.unit={state:"standard-unit-declaration",value:input.unit};
  const exactQuote=result.quote.state==="exact"&&!result.quote.sourceFragmentWithheld?content.slice(result.quote.start,result.quote.end):null;
  result.valueSummary=valueDiagnostic(input.value,exactQuote,false);
  result.asOf=input.as_of==null?{state:"absent"}:typeof input.as_of==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(input.as_of)?{state:"declared-date",value:input.as_of,publicSourceLiteral:content?.includes(input.as_of)===true}:{state:"invalid"};
  result.jsonRecord=publicSelector(input.json_record,binding);
  return result;
}
function diagnosticIdentity(value) { const {diagnosticId,...canonical}=value; return "rfd_"+hash(JSON.stringify(canonical)).slice(0,32); }
function buildResearchFactRejectionDiagnostic(context,args,{owner,error}={}) {
  const safeOwner=checkedOwner(owner),code=error?.code;
  if(!safeOwner||!codeSet.has(code)||!Number.isFinite(instant(context?.scope?.requestedAt)))return null;
  let reproduced;
  try{recordResearchFacts(context,args);}catch(value){reproduced=value;}
  if(reproduced?.code!==code)return null;
  const facts=record(args)&&Array.isArray(args.facts)?args.facts:[],bounded=facts.slice(0,32),bindings=readBindings(context);
  let firstRejectedIndex=null;
  if(!["FACT_REQUEST","FACT_BATCH","FACT_LIMIT"].includes(code))for(const [index,fact]of bounded.entries()){
    let rejected;try{recordResearchFacts(context,{facts:[fact]});}catch(value){rejected=value;}
    if(rejected?.code===code){firstRejectedIndex=index;break;}
  }
  const codeFields={FACT_UNIT_MISMATCH:"unit",FACT_VALUE:"value",FACT_VALUE_MISMATCH:"value",FACT_SUBJECT_MISMATCH:"subject",FACT_PRIVATE_FIELD:"property",
    FACT_VERSION_REQUIRED:"version",FACT_VERSION_OUTSIDE_REQUEST:"version",FACT_VERSION_MISMATCH:"version",FACT_DATE:"as_of",FACT_DATE_NOT_IN_QUOTE:"as_of",
    FACT_SOURCE:"source",FACT_SOURCE_NOT_READ:"source",FACT_SOURCE_AMBIGUOUS:"source",FACT_SOURCE_OLD:"source",FACT_QUOTE_AMBIGUOUS:"quote",FACT_QUOTE_MISMATCH:"quote"};
  const field=/^事实字段 (subject|property|unit|version|quote|retrieved_at|claim|module|source_revision\.value) 无效$/.exec(reproduced.message??"")?.[1]??codeFields[code]??null;
  const value={version:1,kind:"research-fact-rejection",status:"rejected",owner:safeOwner,requestedAt:context.scope.requestedAt,error:{code,field},
    batch:{submittedCount:facts.length,retainedCount:bounded.length,omittedCount:Math.max(0,facts.length-bounded.length),firstRejectedIndex},
    candidates:bounded.map((fact,index)=>candidateDiagnostic(context,fact,index,bindings)),rejectionCodeRechecked:true,
    validationMode:"existing-pure-validator; no-observation-write",rawArgumentsRetained:false,automaticRetry:false,factsAccepted:false};
  if(Buffer.byteLength(JSON.stringify(value))>65536)return null;
  return{...value,diagnosticId:diagnosticIdentity(value)};
}
function locateFactRejectionSource(context,diagnostic,index=diagnostic?.batch?.firstRejectedIndex,{owner}={}) {
  if(!record(diagnostic)||diagnostic.version!==1||diagnostic.kind!=="research-fact-rejection"||diagnostic.status!=="rejected"||!codeSet.has(diagnostic.error?.code)||!Array.isArray(diagnostic.candidates)||diagnostic.candidates.length>32||diagnostic.diagnosticId!==diagnosticIdentity(diagnostic)
    ||!checkedOwner(diagnostic.owner)||!Number.isSafeInteger(index)||index<0||index>=32||diagnostic.requestedAt!==context?.scope?.requestedAt
    ||owner!=null&&JSON.stringify(checkedOwner(owner))!==JSON.stringify(diagnostic.owner))return null;
  const candidate=diagnostic.candidates?.find(value=>value.index===index),source=candidate?.source;
  if(source?.state!=="actual-public-read")return{status:"unbound",errorCode:diagnostic.error.code,factIndex:index,factsAccepted:false,automaticRetry:false};
  const matches=readBindings(context).filter(binding=>binding.observation.toolCallId===source.readToolCallId&&binding.receipt.source_sha256===source.sourceSha256&&binding.receipt.retrieved_at===source.retrievedAt);
  if(matches.length!==1)return{status:"source-changed-or-unavailable",errorCode:diagnostic.error.code,factIndex:index,factsAccepted:false,automaticRetry:false};
  const quote=candidate.quote,binding=matches[0];
  const quoteVerified=Number.isSafeInteger(quote?.start)&&Number.isSafeInteger(quote?.end)&&quote.start>=0&&quote.end<=binding.content.length&&quote.end>quote.start
    &&typeof quote.sourceQuoteSha256==="string"&&hash(binding.content.slice(quote.start,quote.end))===quote.sourceQuoteSha256;
  return{status:"saved-rejection-source-located",errorCode:diagnostic.error.code,factIndex:index,readToolCallId:source.readToolCallId,sourceSha256:source.sourceSha256,
    quoteRangeVerified:quoteVerified,quoteState:quote?.state??"unbound",...(quoteVerified?{quoteStart:quote.start,quoteEnd:quote.end,coordinateUnit:"utf16-code-units"}:{}),
    factsAccepted:false,automaticRetry:false};
}

module.exports={buildResearchFactRejectionDiagnostic,locateFactRejectionSource};
