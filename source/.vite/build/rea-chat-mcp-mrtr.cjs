"use strict";

const {randomUUID} = require("node:crypto");
const {requestOf, contentOf} = require("./rea-chat-elicitation-schema.cjs");
const VERSION = "2026-07-28", PREFIX = "io.modelcontextprotocol/";
const METHODS = new Set(["tools/call", "resources/read", "prompts/get"]);
const MAX_BYTES = 1024 * 1024, MAX_INPUTS = 16, MAX_ROUNDS = 8;
// Same sensitive vocabulary as the existing channel elicitation boundary.
const SENSITIVE = /(?:password|passwd|passcode|secret|token|api[ _-]?key|credential|authorization|authentication|cookie|\botp\b|private[ _-]?key|密码|口令|密钥|凭据|验证码|身份证|银行卡|私钥|令牌|\/Users\/[^\s/]+|\bBearer\s+\S+|\bsk[-_][A-Za-z0-9_-]{12,}|https?:\/\/[^/\s]*@)/i;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const error = (code, message, definitelyNotSubmitted = true) => Object.assign(Error(message), {code,
  definitelyNotSubmitted, submitted: !definitelyNotSubmitted, operationRejected: definitelyNotSubmitted});
function json(value, maxBytes = MAX_BYTES) {
  let nodes = 0;
  function copy(value, depth) {
    if (++nodes > 16000 || depth > 32) throw error("MCP_MRTR_LIMIT", "插件协议数据超出本次处理范围");
    if (value === null || typeof value === "boolean" || typeof value === "string") return value;
    if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value;
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null && !Array.isArray(value)) throw error("MCP_MRTR_JSON", "插件协议数据不是普通JSON");
    if (Array.isArray(value)) {
      const result = [];
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !own(descriptor, "value")) throw error("MCP_MRTR_JSON", "插件协议数组不能包含可执行属性或空项");
        result.push(copy(descriptor.value, depth + 1));
      }
      return result;
    }
    const result = Object.create(null);
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !own(descriptor, "value")) throw error("MCP_MRTR_JSON", "插件协议数据不能包含可执行属性");
      result[key] = copy(descriptor.value, depth + 1);
    }
    return result;
  }
  const result = copy(value, 0);
  if (Buffer.byteLength(JSON.stringify(result)) > maxBytes) throw error("MCP_MRTR_LIMIT", "插件协议数据超出本次处理范围");
  return result;
}
const identifier = value => typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
const rpcId = value => identifier(value) || Number.isSafeInteger(value) && !Object.is(value, -0);
const idKey = value => JSON.stringify([typeof value, value]);
function freeze(value) {
  if (value && typeof value === "object") {for (const child of Object.values(value)) freeze(child); Object.freeze(value);}
  return value;
}
function modernMetadata(params = {}, {formSupported = false, samplingSupported = false, clientInfo = {name: "ChatNPD", version: "1"}} = {}) {
  const original = json(params);
  if (!object(original)) throw error("MCP_MRTR_PARAMS", "插件请求参数无效");
  const info = json(clientInfo, 4096);
  if (!object(info) || !identifier(info.name) || !identifier(info.version)) throw error("MCP_MRTR_CLIENT", "插件客户端身份未确认");
  const meta = original._meta == null ? Object.create(null) : json(original._meta, 65536);
  if (!object(meta)) throw error("MCP_MRTR_META", "插件请求元数据无效");
  meta[PREFIX + "protocolVersion"] = VERSION;
  meta[PREFIX + "clientInfo"] = info;
  meta[PREFIX + "clientCapabilities"] = {...(formSupported === true ? {elicitation: {form: {}}} : {}),...(samplingSupported === true ? {sampling:{}} : {})};
  original._meta = meta;
  return original;
}
function encodeHeader(value) {
  if (typeof value !== "string" || value.length > 16384) throw error("MCP_MRTR_HEADER", "插件请求头来源无效");
  const sentinel = value.startsWith("=?base64?") && value.endsWith("?=");
  return /^[\x09\x20-\x7e]*$/.test(value) && value.trim() === value && !sentinel ? value : "=?base64?" + Buffer.from(value, "utf8").toString("base64") + "?=";
}
function modernToolHeaderPolicy(inputSchema) {
  if (!object(inputSchema)) return {supported: false, reason: "插件工具的原参数定义尚未确认"};
  const schema = json(inputSchema, 256 * 1024);
  const policy = require("./rea-chat-mcp-parameter-headers.cjs").parameterHeaderPlan(schema);
  return {supported: policy.supported, reason: policy.reason};
}
function modernHttpHeaders(request, {toolInputSchema} = {}) {
  const value = json(request);
  if (!object(value) || value.jsonrpc !== "2.0" || !identifier(value.method) || !object(value.params)
      || value.params._meta?.[PREFIX + "protocolVersion"] !== VERSION || !object(value.params._meta?.[PREFIX + "clientCapabilities"])) throw error("MCP_MRTR_HEADER", "现代插件请求元数据未确认");
  const result = {"MCP-Protocol-Version": VERSION, "Mcp-Method": encodeHeader(value.method)};
  if (METHODS.has(value.method)) {
    const name = value.method === "resources/read" ? value.params.uri : value.params.name;
    if (typeof name !== "string" || !name.length) throw error("MCP_MRTR_HEADER", "插件请求头没有原名称或资源身份");
    result["Mcp-Name"] = encodeHeader(name);
  }
  if (value.method === "tools/call") {
    Object.assign(result, require("./rea-chat-mcp-parameter-headers.cjs").parameterHeaders(
      json(toolInputSchema, 256 * 1024), value.params.arguments, encodeHeader));
  }
  return result;
}
function modernDiscovery(result) {
  const value = json(result);
  if (!object(value) || own(value, "resultType") && value.resultType !== "complete" || !Array.isArray(value.supportedVersions)
      || value.supportedVersions.length < 1 || value.supportedVersions.length > 32 || value.supportedVersions.some(version => !/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(version))
      || new Set(value.supportedVersions).size !== value.supportedVersions.length || !value.supportedVersions.includes(VERSION) || !object(value.capabilities)) throw error("MCP_MRTR_DISCOVERY", "该插件没有确认支持所选2026-07-28协议版本");
  return {protocolVersion: VERSION, supportedVersions: value.supportedVersions, capabilities: value.capabilities};
}
function extractInputRequired(result, {method, formSupported = false, samplingSupported = false} = {}) {
  const value = json(result);
  if (!object(value)) throw error("MCP_MRTR_RESULT", "插件结果格式无效", false);
  if (!own(value, "resultType") || value.resultType === "complete") return null;
  if (value.resultType !== "input_required") throw error("MCP_MRTR_RESULT", "插件返回了当前未支持的结果类型", false);
  if (!METHODS.has(method)) throw error("MCP_MRTR_METHOD", "此插件目录操作不能请求多轮补充信息", false);
  const hasRequests = own(value, "inputRequests"), hasState = own(value, "requestState");
  if (!hasRequests && !hasState || hasState && (typeof value.requestState !== "string" || Buffer.byteLength(value.requestState) > 256 * 1024)
      || hasRequests && !object(value.inputRequests)) throw error("MCP_MRTR_INPUT", "插件补充信息结果没有有效请求或原续接状态", false);
  const entries = hasRequests ? Object.entries(value.inputRequests) : [];
  if (entries.length > MAX_INPUTS) throw error("MCP_MRTR_LIMIT", "插件补充信息数量超出本次处理范围", false);
  const requests = entries.map(([key, request]) => {
    if (!identifier(key) || !object(request) || Object.keys(request).some(name => !["method", "params"].includes(name)) || !object(request.params)) throw error("MCP_MRTR_INPUT_UNSUPPORTED", "此现代插件输入需要尚未声明的交互能力", false);
    if(request.method==="sampling/createMessage"){
      if(samplingSupported!==true)throw error("MCP_MRTR_INPUT_UNSUPPORTED","本操作未声明采样能力，原请求未重交。",false);
      let params;try{params=require("./rea-chat-mcp-sampling-schema.cjs").validateSamplingRequest(request.params);}
      catch(cause){const problem=error("MCP_MRTR_SAMPLING_UNSUPPORTED","插件采样请求包含未支持字段或超过本次范围；原操作未重交。",false);problem.samplingErrorCode=["MCP_SAMPLING_UNSUPPORTED","MCP_SAMPLING_LIMIT"].includes(cause?.code)?cause.code:"MCP_SAMPLING_UNSUPPORTED";problem.samplingDefinitelyNotSubmitted=true;throw problem;}
      return{key,kind:"sampling",request:{method:request.method,params}};
    }
    if(request.method!=="elicitation/create"||(request.params.mode??"form")!=="form"||formSupported!==true)throw error("MCP_MRTR_INPUT_UNSUPPORTED", "此现代插件输入需要尚未声明的交互能力", false);
    const params = request.params;
    if (Object.keys(params).some(name => !["mode", "message", "requestedSchema"].includes(name))) throw error("MCP_MRTR_INPUT_UNSUPPORTED", "此现代插件表单包含未支持的扩展字段", false);
    const raw = params.requestedSchema;
    if (!object(raw) || Object.keys(raw).some(name => !["$schema", "type", "properties", "required", "additionalProperties"].includes(name))
        || raw.additionalProperties != null && raw.additionalProperties !== false) throw error("MCP_MRTR_INPUT_UNSUPPORTED", "此现代插件表单需要特殊字段处理", false);
    function sensitive(value) {
      if (typeof value === "string") return SENSITIVE.test(value);
      if (Array.isArray(value)) return value.some(sensitive);
      if (object(value)) return Object.entries(value).some(([name, child]) => SENSITIVE.test(name) || sensitive(child));
      return false;
    }
    if (sensitive(params.message) || sensitive(raw.properties)) throw error("MCP_MRTR_PRIVATE_INPUT", "此插件要求敏感信息，普通补充表单不会收集或提交这些字段", false);
    let schema;
    try {schema = requestOf(params).schema;} catch {throw error("MCP_MRTR_INPUT_UNSUPPORTED", "此现代插件表单格式暂不受支持", false);}
    return {key, kind:"elicitation", request: {method: request.method, params}, schema};
  });
  return {hasRequests, hasState, ...(hasState ? {requestState: value.requestState} : {}), requests};
}

// Owns one logical operation. Payloads/tokens/answers never leave this closure
// except via explicitly private transport/broker methods. This performs no I/O.
function createMrtrOperation({method, params, owner, assertCurrent, allocateId, formSupported = false, samplingSupported = false,
  clientInfo, maxRounds = MAX_ROUNDS} = {}) {
  if (!METHODS.has(method) || !object(params) || !owner || typeof assertCurrent !== "function" || typeof allocateId !== "function"
      || !Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_ROUNDS) throw error("MCP_MRTR_OWNER", "现代插件请求没有有效的原操作归属");
  let base = json(params), phase = "new", round = 0, wireId = null, pending = null, answers = null, token = null;
  const usedIds = new Set();
  const samplingBudget=samplingSupported===true&&owner?.allowMcpSampling===true?owner?.budget:null;
  const samplingForOwner=()=>samplingBudget!=null&&owner?.budget===samplingBudget&&owner.allowMcpSampling===true;
  if (own(base, "requestState") || own(base, "inputResponses")) throw error("MCP_MRTR_PARAMS", "新插件请求不能复用其它操作的续接信息");
  function clear() {base = null; pending = null; answers = null; token = null;}
  function current() {
    try {if (assertCurrent(owner) !== false) return;} catch {}
    phase = "canceled"; clear();
    throw error("MCP_MRTR_OWNER", "原插件请求的会话、连接或权限已变化");
  }
  function requirePhase(states) {current();if (!states.includes(phase)) throw error("MCP_MRTR_STATE", "此插件请求当前不能再次提交或续接");}
  function request(continuation) {
    if (round >= maxRounds) {phase = "failed"; clear();throw error("MCP_MRTR_LIMIT", "插件补充信息达到本次轮数限制，未自动重复请求");}
    const id = allocateId();
    if (!rpcId(id) || usedIds.has(idKey(id))) throw error("MCP_MRTR_ID", "插件续接必须使用一个从未用于本操作的新JSON-RPC编号");
    const next = modernMetadata(base, {formSupported, samplingSupported:samplingForOwner(), ...(clientInfo ? {clientInfo} : {})});
    if (continuation) {
      if (pending.hasRequests) next.inputResponses = answers;
      if (pending.hasState) next.requestState = pending.requestState;
    }
    const payload = freeze(json({jsonrpc: "2.0", id, method, params: next}));
    current(); usedIds.add(idKey(id)); wireId = id; round++; phase = "inflight"; pending = null; answers = null; token = null;
    return payload;
  }
  function outcomeUnknown() {phase = "unconfirmed"; clear();return summary();}
  function summary() {return {protocolVersion: VERSION, method, state: phase, round, pendingInputs: pending ? pending.requests.length - Object.keys(answers ?? {}).length : 0};}
  return {
    initial() {requirePhase(["new"]);return request(false);},
    receive(raw) {
      requirePhase(["inflight"]); const response = json(raw);
      if (!object(response) || response.jsonrpc !== "2.0" || own(response, "method") || !own(response, "id") || !Object.is(response.id, wireId)) throw error("MCP_MRTR_REPLY_ID", "插件响应不属于本次原JSON-RPC请求", false);
      if (own(response, "result") === own(response, "error")) {outcomeUnknown();throw error("MCP_MRTR_RESULT", "插件响应未确认，原工具不会重复执行", false);}
      if (own(response, "error")) {
        if (!object(response.error) || !Number.isSafeInteger(response.error.code) || typeof response.error.message !== "string") {outcomeUnknown();throw error("MCP_MRTR_RESULT", "插件错误响应未确认，原工具不会重复执行", false);}
        phase = "failed";clear();return {kind: "error", error: response.error};
      }
      try {
        const input = extractInputRequired(response.result, {method, formSupported, samplingSupported:samplingForOwner()});
        if (input == null) {phase = "complete";clear();return {kind: "complete", result: response.result};}
        pending = input; answers = Object.create(null); token = randomUUID(); phase = input.requests.length ? "input-required" : "ready";
        return {kind: "input-required", round, requestCount: input.requests.length};
      } catch (cause) {outcomeUnknown();throw cause;}
    },
    pendingForOwner() {requirePhase(["input-required", "ready"]);return {roundToken: token, requests: json(pending.requests.map(({key,kind, request}) => ({key,kind, request}))) };},
    answer(roundToken, key, raw) {
      requirePhase(["input-required"]);
      if (roundToken !== token || !identifier(key) || own(answers, key)) throw error("MCP_MRTR_ANSWER", "插件表单回答已结束或已处理，没有再次提交");
      const target = pending.requests.find(request => request.key === key), value = json(raw, 65536);
      if(target?.kind==="sampling"){
        if(!samplingForOwner()){phase="canceled";clear();throw error("MCP_MRTR_OWNER","采样权限或原操作预算已经结束，未继续原请求。",false);}
        let result;try{result=require("./rea-chat-mcp-sampling-schema.cjs").validateSamplingResult(value);}catch{phase="failed";clear();throw error("MCP_MRTR_SAMPLING_RESULT","采样结果未确认或不受支持，未向服务交假结果。",false);}
        answers[key]=json(result,65536);
        if(Object.keys(answers).length===pending.requests.length)phase="ready";
        return{handled:true,remainingInputs:pending.requests.length-Object.keys(answers).length};
      }
      if (!target || !object(value) || !["accept", "decline", "cancel"].includes(value.action) || Object.keys(value).some(name => !["action", "content"].includes(name))) throw error("MCP_MRTR_ANSWER", "插件表单回答与本轮原请求不符");
      if (value.action !== "accept" && own(value, "content")) throw error("MCP_MRTR_ANSWER", "拒绝或取消不能带有表单字段");
      const content = value.action === "accept" ? contentOf(target.schema, value.content) : null;
      answers[key] = {action: value.action, ...(content ? {content: json(content)} : {})};
      if (Object.keys(answers).length === pending.requests.length) phase = "ready";
      return {handled: true, remainingInputs: pending.requests.length - Object.keys(answers).length};
    },
    continuation(roundToken) {requirePhase(["ready"]);if (roundToken !== token) throw error("MCP_MRTR_ANSWER", "插件原续接轮次已变化");
      if(pending.requests.some(input=>input.kind==="sampling")&&!samplingForOwner()){phase="canceled";clear();throw error("MCP_MRTR_OWNER","采样许可已经变化，没有发送原请求的结果续接。",false);}
      return request(true);},
    markOutcomeUnknown() {requirePhase(["inflight"]);return outcomeUnknown();},
    cancel() {if (!["complete", "failed", "unconfirmed", "canceled"].includes(phase)) {phase = "canceled";clear();}return summary();},
    summary,
    currentRequestId() {current();return phase === "inflight" ? wireId : null;},
  };
}

module.exports = {MRTR_PROTOCOL_VERSION: VERSION, modernMetadata, modernHttpHeaders, modernToolHeaderPolicy,
  modernDiscovery, extractInputRequired, createMrtrOperation};
