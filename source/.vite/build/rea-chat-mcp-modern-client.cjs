"use strict";
const {createModernResourceSubscriptions,openModernHttpSubscription}=require("./rea-chat-mcp-modern-subscriptions.cjs");
const {spawn,execFile}=require("node:child_process");
const {randomUUID}=require("node:crypto");
const {MRTR_PROTOCOL_VERSION,modernMetadata,modernHttpHeaders,modernToolHeaderPolicy,modernDiscovery,extractInputRequired,createMrtrOperation}=require("./rea-chat-mcp-mrtr.cjs");
const {readResourceUri,normalizeResource}=require("./rea-chat-mcp-app-resource.cjs");
const {catalogRequest,requireCatalogCapability,catalogPage}=require("./rea-chat-mcp-catalog.cjs");
const record=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const fail=(code,message)=>Object.assign(Error(message),{code});
function configuredModernProtocol(entry){
 if(entry?.protocol_version==null)return false;
 if(entry.protocol_version!==MRTR_PROTOCOL_VERSION)throw fail("MCP_PROTOCOL_CONFIG","此显式插件协议版本暂不受支持，请核对连接设置");
 return true;
}
function check(signal){if(signal?.aborted)throw fail("ABORTED","插件操作已停止，未重复提交");}
function matched(message,id){
 if(!record(message)||message.jsonrpc!=="2.0"||Object.hasOwn(message,"method")||!Object.is(message.id,id)
  ||Object.hasOwn(message,"result")===Object.hasOwn(message,"error"))throw fail("MCP_RESPONSE","现代插件没有返回本请求唯一结果");
 return message;
}
async function modernResponse(response,id){
 const contentType=response.headers.get("content-type")??"";
 if(!contentType.includes("text/event-stream")){
  const text=await require("./rea-chat-tools.cjs").responseText(response);
  let message;try{message=JSON.parse(text);}catch{throw fail("MCP_RESPONSE","现代插件返回了无效协议内容");}
  return matched(message,id);
 }
 const reader=response.body?.getReader();if(!reader)throw fail("MCP_RESPONSE","现代插件事件流没有正文");
 const decoder=new TextDecoder();let bytes=0,buffer="";
 try{while(true){
  const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;
  if(bytes>2*1024*1024)throw fail("MCP_LIMIT","现代插件响应超过本次大小限制");
  buffer+=decoder.decode(next.value,{stream:true});let boundary;
  while((boundary=/\r?\n\r?\n/.exec(buffer))!==null){
   const block=buffer.slice(0,boundary.index);buffer=buffer.slice(boundary.index+boundary[0].length);
   const raw=block.split(/\r?\n/).filter(line=>line.startsWith("data:")).map(line=>line.slice(5).trimStart()).join("\n");if(!raw)continue;
   let message;try{message=JSON.parse(raw);}catch{throw fail("MCP_RESPONSE","现代插件事件内容无效");}
   if(message?.jsonrpc!=="2.0")throw fail("MCP_RESPONSE","现代插件事件协议无效");
   if(Object.hasOwn(message,"method")&&Object.hasOwn(message,"id"))throw fail("MCP_RESPONSE","现代插件不能使用旧服务主动请求协议");
   if(!Object.hasOwn(message,"method"))return matched(message,id);
   // A normal RPC is not a subscription. No unowned server notification is
   // forwarded to an old resource/URL handler or persisted as business success.
  }
 }
 throw fail("MCP_RESPONSE","现代插件事件流结束，但本请求结果未确认");
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function createModernHttpExchange({config,fetchImpl,assertCurrent}){
 const controller=new AbortController();let closed=false;
 return{
  async exchange(message,parent,toolInputSchema){
   if(closed)throw fail("MCP_CLOSED","插件连接已关闭");check(parent);assertCurrent();
   const signal=parent?AbortSignal.any([parent,controller.signal]):controller.signal;
   // Headers are derived from the exact original wire parameters. Unsupported
   // parameter mirrors fail before this POST; no request is sent in that case.
   const headers={...require("./rea-chat-mcp-parameter-headers.cjs").configuredModernHeaders(config.headers),"content-type":"application/json",accept:"application/json, text/event-stream",...modernHttpHeaders(message,{toolInputSchema})};
   let response;try{response=await fetchImpl(config.url,{method:"POST",redirect:"error",signal,headers,body:JSON.stringify(message)});}
   catch{check(signal);throw fail("MCP_NETWORK","现代插件请求结果未确认；没有自动重交");}
   check(signal);assertCurrent();
   if(!response.ok){await response.body?.cancel?.().catch(()=>{});throw fail(response.status===401||response.status===403?"MCP_AUTH":"MCP_HTTP",
    response.status===401||response.status===403?"现代插件凭据或权限不可用":"现代插件未接纳请求，结果未确认；没有自动重交");}
   return modernResponse(response,message.id);
  },
  listen(message,signal,onMessage,onFailure){
   if(closed)throw fail("MCP_CLOSED","现代插件连接已关闭");check(signal);assertCurrent();
   return openModernHttpSubscription({config,fetchImpl,assertCurrent,message,signal,onMessage,onFailure});
  },
  status:()=>({closed}),
  close(){closed=true;controller.abort();},
 };
}
function createModernStdioExchange({configuration,assertCurrent}){
 const pending=new Map(),subscriptions=new Map(),retiredSubscriptions=new Set();let child,buffer="",closed=false,exitPromise=Promise.resolve(),closeWait=null,closeOutcome=null;
 const group=process.platform!=="win32";
 const reject=error=>{for(const row of pending.values())row.reject(error);pending.clear();for(const row of [...subscriptions.values()])row.fail(error);};
 function start(){
  if(closed)throw fail("MCP_CLOSED","插件进程连接已关闭");if(child)return;assertCurrent();
  child=spawn(configuration.command,configuration.args,{env:configuration.env,cwd:configuration.cwd,detached:group,shell:false,stdio:["pipe","pipe","pipe"],windowsHide:true});
  exitPromise=new Promise(resolve=>child.once("close",resolve));child.stdout.setEncoding("utf8");
  child.stdout.on("data",chunk=>{
   buffer+=chunk;if(Buffer.byteLength(buffer)>2*1024*1024){reject(fail("MCP_LIMIT","插件返回内容过大"));void close();return;}
   let end;while((end=buffer.indexOf("\n"))>=0){
    const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);if(!line)continue;
    let message;try{message=JSON.parse(line);}catch{reject(fail("MCP_RESPONSE","现代插件返回无效协议内容"));void close();return;}
    if(message?.jsonrpc!=="2.0"||Object.hasOwn(message,"method")&&Object.hasOwn(message,"id")){
     reject(fail("MCP_RESPONSE","现代插件不能使用未声明的服务请求或通知"));void close();return;
    }
    if(typeof message.method==="string"&&!Object.hasOwn(message,"id")){
     const subscriptionId=message.params?._meta?.["io.modelcontextprotocol/subscriptionId"],subscription=subscriptions.get(subscriptionId);
     if(subscription)subscription.receive(message);continue;
    }
    const subscription=subscriptions.get(message.id);if(subscription){subscription.receive(message);continue;}
    if(retiredSubscriptions.has(message.id))continue;
    const row=pending.get(message.id);if(!row){reject(fail("MCP_RESPONSE","现代插件响应编号不属于当前请求"));void close();return;}
    try{row.resolve(matched(message,message.id));}catch(error){row.reject(error);}
   }
  });
  child.stderr.on("data",()=>{});
  child.stdin.on("error",()=>{reject(fail("MCP_PROCESS","现代插件输入连接已关闭"));void close();});
  child.on("error",()=>reject(fail("MCP_PROCESS","现代插件进程无法启动")));
  child.on("exit",()=>{closed=true;reject(fail("MCP_PROCESS","现代插件进程已退出，结果未确认"));});
 }
 function signalChild(signal){if(!child||child.exitCode!=null||child.signalCode!=null)return;try{group?process.kill(-child.pid,signal):child.kill(signal);}catch(error){if(error.code!=="ESRCH")try{child.kill(signal);}catch{}}}
 function observedGroupExit(){
  if(!child)return Promise.resolve({confirmed:true,leaderExitObserved:true,descendantCoverage:"no-process-started"});
  const leaderExitObserved=child.exitCode!=null||child.signalCode!=null;
  if(!group)return Promise.resolve({confirmed:leaderExitObserved,leaderExitObserved,descendantCoverage:"leader-only"});
  const pgid=child.pid;
  return new Promise(resolve=>execFile("/bin/ps",["-axo","pgid="],{encoding:"utf8",timeout:5000,maxBuffer:8*1024*1024},(error,output)=>{
   if(error)return resolve({confirmed:false,leaderExitObserved,descendantCoverage:"unconfirmed"});
   const values=output.split("\n").map(value=>value.trim()).filter(Boolean);
   if(values.some(value=>!/^\d+$/.test(value)))return resolve({confirmed:false,leaderExitObserved,descendantCoverage:"unconfirmed"});
   const active=values.filter(value=>Number(value)===pgid).length;
   resolve({confirmed:leaderExitObserved&&active===0,leaderExitObserved,descendantCoverage:active===0?"owned-group-not-present-in-process-snapshot":"owned-group-still-present",remainingGroupMembers:active});
  }));
 }
 function close({force=false}={}){
  if(force)signalChild("SIGKILL");
  if(closeWait)return closeWait;closed=true;reject(fail("MCP_CLOSED","现代插件连接已关闭"));child?.stdin.end();if(!force)signalChild("SIGTERM");
  closeWait=new Promise(resolve=>{let finished=false;const finish=outcome=>{if(finished)return;finished=true;clearTimeout(timer);closeOutcome=outcome;resolve(outcome);};
   const timer=setTimeout(()=>{signalChild("SIGKILL");child?.stdin.destroy();child?.stdout.destroy();child?.stderr.destroy();void observedGroupExit().then(finish);},1500);timer.unref?.();
   exitPromise.then(()=>observedGroupExit()).then(finish);});return closeWait;
 }
 return{
  listen(message,signal,onMessage,onFailure){
   check(signal);assertCurrent();if(subscriptions.size+retiredSubscriptions.size>=4096)throw fail("MCP_SUBSCRIPTION_LIMIT","本连接订阅编号已达到保存上限；未丢弃旧编号或启动新订阅，请关闭当前连接后再操作");start();if(message?.method!=="subscriptions/listen"||pending.has(message.id)||subscriptions.has(message.id)||retiredSubscriptions.has(message.id))throw fail("MCP_SUBSCRIPTION_ID","现代插件订阅编号无效或已使用");
   let stopped=false,resolveDone;const done=new Promise(resolve=>{resolveDone=resolve;});
   const retire=(sendCancellation)=>{if(stopped)return done;stopped=true;subscriptions.delete(message.id);signal?.removeEventListener("abort",abort);retiredSubscriptions.add(message.id);
    if(sendCancellation&&!closed)try{child.stdin.write(JSON.stringify({jsonrpc:"2.0",method:"notifications/cancelled",params:{requestId:message.id}})+"\n",()=>{});}catch{}
    resolveDone({status:sendCancellation?"closed":"complete"});return done;};
   const cancel=()=>retire(true),finish=()=>retire(false);
   const abort=()=>{cancel();};const row={receive(value){if(stopped)return;try{assertCurrent();onMessage(value);}catch(error){row.fail(error);}},fail(error){if(stopped)return;try{onFailure?.(error);}finally{cancel();}}};
   subscriptions.set(message.id,row);signal?.addEventListener("abort",abort,{once:true});child.stdin.write(JSON.stringify(message)+"\n",error=>{if(error)row.fail(fail("MCP_PROCESS","现代插件订阅写入未确认，未自动重交"));});return Object.freeze({cancel,finish,done});
  },
  async exchange(message,signal){check(signal);assertCurrent();start();if(pending.has(message.id))throw fail("MCP_RESPONSE","现代插件请求编号已使用");
   return new Promise((resolve,rejectPromise)=>{
    let timer;const finish=fn=>value=>{clearTimeout(timer);signal?.removeEventListener("abort",abort);pending.delete(message.id);fn(value);};
    const abort=()=>{finish(rejectPromise)(fail("ABORTED","现代插件操作已停止"));void close();};
    timer=setTimeout(()=>{finish(rejectPromise)(fail("MCP_TIMEOUT","现代插件请求超时，结果未确认；没有自动重交"));void close();},30000);timer.unref?.();
    pending.set(message.id,{resolve:finish(resolve),reject:finish(rejectPromise)});signal?.addEventListener("abort",abort,{once:true});
    child.stdin.write(JSON.stringify(message)+"\n",error=>{if(error)finish(rejectPromise)(fail("MCP_PROCESS","现代插件请求结果未确认"));});
   });
  },status:()=>({closed,pid:child?.pid??null,ownedProcessGroup:group,exited:child==null||child.exitCode!=null||child.signalCode!=null,
    cleanupUnconfirmed:closeOutcome?.confirmed===false,descendantCoverage:closeOutcome?.descendantCoverage??"not-observed"}),close,
 };
}

/** Opt-in modern protocol adapter. The ordinary legacy adapter remains intact.
 * Only active tool calls advertise the ordinary form handler; URL, roots,
 * sampling and tasks do not acquire capabilities by implication. Resource
 * subscriptions use independent listen IDs and explicit acknowledged filters. */
function createModernMcpClient({transport,assertCurrent,sanitize,serverName,threadId=null,onServerRequest=null,samplingSupported=false,allowedToolNames=null,http=false}){
 let nextId=1,closed=false,discovery=null,capabilities=null,tools=null,listing=null;
 const unsupportedTools=new Map();
 const ownerIdentity={serverName,threadId,notificationOwner:randomUUID()},operations=new Set();
 const allocateId=()=>nextId++;
 function current(signal){if(closed)throw fail("MCP_CLOSED","现代插件连接已关闭");check(signal);assertCurrent();}
 const resourceSubscriptions=createModernResourceSubscriptions({transport,initialize,allocateId,assertCurrent:()=>current(),sanitize,serverName,threadId,onListChanged:()=>{tools=null;}});
 async function simple(method,params,signal){
  current(signal);const message={jsonrpc:"2.0",id:allocateId(),method,params:modernMetadata(params??{})};
  const raw=await transport.exchange(message,signal);current(signal);
  if(raw.error!=null)throw fail("MCP_REMOTE_ERROR","现代插件返回操作错误，请核对版本、参数和权限");
  if(extractInputRequired(raw.result,{method,formSupported:false})!==null)throw fail("MCP_MRTR_INPUT_UNSUPPORTED","此资源读取没有补充表单所有者，未继续原请求");
  if(["requestState","inputRequests","inputResponses"].some(key=>Object.hasOwn(raw.result,key)))throw fail("MCP_RESPONSE","现代插件完成结果包含续接状态，未作为资源或目录保存");
  return raw.result;
 }
 async function initialize(signal){
  current(signal);discovery??=(async()=>{const result=modernDiscovery(await simple("server/discover",{},signal));capabilities=result.capabilities;
   if(!record(capabilities.tools))throw fail("MCP_TOOLS","现代插件没有声明工具能力");})().catch(error=>{discovery=null;capabilities=null;throw error;});
  await discovery;current(signal);
 }
 async function refreshDescriptions(signal){
  await initialize(signal);listing??=(async()=>{
   const result=[],seen=new Set();let cursor;unsupportedTools.clear();
   for(let page=0;page<6;page++){
    const value=await simple("tools/list",cursor==null?{}:{cursor},signal);
    if(!record(value)||!Array.isArray(value.tools)||value.tools.length>1000)throw fail("MCP_TOOLS","现代插件工具目录无效");
    for(const tool of value.tools){
     if(typeof tool?.name!=="string"||!tool.name||tool.name.length>200||seen.has(tool.name)||!record(tool.inputSchema))throw fail("MCP_TOOLS","现代插件工具声明或名称不唯一");
     seen.add(tool.name);if(allowedToolNames&&!allowedToolNames.has(tool.name))continue;
     if(http){const policy=modernToolHeaderPolicy(tool.inputSchema);if(!policy.supported){unsupportedTools.set(tool.name,policy.reason);continue;}}
     result.push(tool);if(result.length>1000)throw fail("MCP_TOOLS","现代插件工具目录过大");
    }
    if(value.nextCursor==null){tools=result;return;}cursor=value.nextCursor;
    if(typeof cursor!=="string"||cursor.length>4096)throw fail("MCP_TOOLS","现代插件目录游标无效");
   }throw fail("MCP_TOOLS","现代插件工具目录超过分页范围");
  })().finally(()=>{listing=null;});await listing;return sanitize(tools);
 }
 async function descriptions(signal){await initialize(signal);if(!tools)return refreshDescriptions(signal);return sanitize(tools);}
 async function logicalOperation(method,params,signal,callContext,toolInputSchema){
  current(signal);const formSupported=typeof onServerRequest==="function"&&callContext?.budget!=null;
  const samplingForCall=samplingSupported===true&&typeof onServerRequest==="function"&&callContext?.budget!=null&&callContext.allowMcpSampling===true;
  const owner=callContext??ownerIdentity;
  const assertOwner=()=>{current(signal);if(callContext?.assertCurrent()===false)throw fail("MCP_MRTR_OWNER","原插件操作归属已经变化。");return true;};
  const operation=createMrtrOperation({method,params:{...params,...threadId?{_meta:{thread_id:threadId,threadId}}:{}},
   owner,assertCurrent:assertOwner,allocateId,formSupported,samplingSupported:samplingForCall});operations.add(operation);
  try{
   let message=operation.initial();
   while(true){
    let raw;try{raw=await transport.exchange(message,signal,toolInputSchema);assertOwner();}
    catch(error){if(operation.summary().state==="inflight")operation.markOutcomeUnknown();throw error;}
    const response=operation.receive(raw);
    if(response.kind==="error")throw fail("MCP_REMOTE_ERROR","现代插件未完成原操作，请核对参数或权限；没有重交");
    if(response.kind==="complete"){
     if(!record(response.result)||["requestState","inputRequests","inputResponses"].some(key=>Object.hasOwn(response.result,key)))throw fail("MCP_RESPONSE","现代插件完成结果包含未完成的续接状态，未保存为工具成果");
     const result=sanitize(response.result);if(method==="tools/call"&&result.isError===true)throw fail("MCP_TOOL_ERROR","现代插件工具未成功");return result;
    }
    const pending=operation.pendingForOwner();
    for(const input of pending.requests){
     assertOwner();const context={...callContext,...ownerIdentity,signal:signal??callContext?.signal,rpcId:message.id,mrtrInputId:input.key,mrtrRound:response.round,sanitize,assertCurrent:assertOwner};
     if(input.kind==="sampling"){const budget=callContext.budget;context.assertCurrent=()=>{assertOwner();if(!samplingForCall||callContext.budget!==budget||callContext.allowMcpSampling!==true)throw fail("MCP_MRTR_OWNER","采样原预算或许可已变化，未继续执行。");};}
     let answer;
     try{
      if(input.kind==="sampling"&&(!samplingForCall||callContext?.budget==null||callContext.allowMcpSampling!==true))throw fail("MCP_MRTR_OWNER","本操作采样许可已经结束，未继续原请求。");
      answer=await onServerRequest(input.request,context);
      assertOwner();operation.answer(pending.roundToken,input.key,answer);
     }catch(cause){
      // MRTR initial RPC is already terminated. Declined/failed sampling is
      // not an elicitation action or a fabricated successful inputResponse.
      if(input.kind==="sampling"){operation.cancel();const problem=fail("MCP_MRTR_SAMPLING_ENDED","采样被拒绝、停止或结果未确认；原逻辑操作已结束，没有重交。");
       problem.submitted=true;problem.definitelyNotSubmitted=false;
       problem.samplingErrorCode=["MCP_SAMPLING_DECLINED","MCP_SAMPLING_CANCELED","MCP_SAMPLING_UNSUPPORTED","MCP_SAMPLING_LIMIT"].includes(cause?.code)?cause.code:"MCP_SAMPLING_FAILED";
       if(typeof cause?.definitelyNotSubmitted==="boolean")problem.samplingDefinitelyNotSubmitted=cause.definitelyNotSubmitted;
       throw problem;
      }
      throw cause;
     }
    }
    // input_required is an explicit incomplete result. Continuation uses the
    // same business arguments and opaque state with a fresh RPC ID, once only.
    message=operation.continuation(pending.roundToken);
   }
  }finally{operation.cancel();operations.delete(operation);}
 }
 async function call(name,args,signal,callContext){
  await descriptions(signal);const tool=tools?.find(tool=>tool.name===name);if(!tool){if(unsupportedTools.has(name))throw fail("MCP_MRTR_PARAMETER_HEADERS",unsupportedTools.get(name));throw fail("MCP_TOOL_MISSING","现代插件没有提供所需工具");}
  return logicalOperation("tools/call",{name,arguments:args},signal,callContext,tool.inputSchema);
 }
 return{descriptions,refreshDescriptions,call,sanitize,
  async availability(signal){return(await descriptions(signal)).map(tool=>tool.name);},
  async readResource(uri,signal,callContext){readResourceUri(uri);await initialize(signal);requireCatalogCapability("resources/list",capabilities);
   // Resource-opening has no independent form owner. Only a subsequent,
   // explicit page action may wait on its own budget and original session.
   const result=callContext?.budget?await logicalOperation("resources/read",{uri},signal,callContext):await simple("resources/read",{uri},signal);
   return normalizeResource(result);},
  async readCatalog(method,params,signal){const input=catalogRequest(method,params);await initialize(signal);requireCatalogCapability(method,capabilities);return catalogPage(method,sanitize(await simple(method,input,signal)));},
  registerResourceOwner:(id,notify,failure)=>resourceSubscriptions.registerOwner(id,notify,failure),releaseResourceOwner:id=>resourceSubscriptions.releaseOwner(id),
  subscribeResource:(id,uri,signal)=>resourceSubscriptions.subscribe(id,uri,signal),unsubscribeResource:(id,uri,signal)=>resourceSubscriptions.unsubscribe(id,uri,signal),
  status:()=>({...transport.status(),closed:closed||transport.status().closed,protocolVersion:MRTR_PROTOCOL_VERSION,
    unsupportedTools:[...unsupportedTools].map(([name,reason])=>({name,reason}))}),
  close(options){closed=true;resourceSubscriptions.close();for(const operation of operations)operation.cancel();operations.clear();tools=null;unsupportedTools.clear();capabilities=null;return transport.close(options);},
 };
}
module.exports={configuredModernProtocol,createModernHttpExchange,createModernStdioExchange,createModernMcpClient};
