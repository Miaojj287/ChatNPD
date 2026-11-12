"use strict";
const {modernMetadata,modernHttpHeaders}=require("./rea-chat-mcp-mrtr.cjs");
const {readResourceUri}=require("./rea-chat-mcp-app-resource.cjs");
const record=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const own=(value,key)=>Object.hasOwn(value,key),META="io.modelcontextprotocol/subscriptionId";
const fail=(code,message)=>Object.assign(Error(message),{code});
const rpcId=value=>typeof value==="string"&&value.length>0&&value.length<=512&&!/[\x00-\x1f\x7f]/.test(value)||Number.isSafeInteger(value)&&!Object.is(value,-0);
function clone(value){const text=JSON.stringify(value);if(typeof text!=="string"||Buffer.byteLength(text)>2*1024*1024)throw fail("MCP_LIMIT","插件订阅数据超过处理范围");return JSON.parse(text);}
function filter(value){
 if(!record(value)||Object.keys(value).some(key=>!["toolsListChanged","promptsListChanged","resourcesListChanged","resourceSubscriptions"].includes(key)))throw fail("MCP_SUBSCRIPTION_FILTER","插件订阅过滤项无效");
 const result={};for(const key of ["toolsListChanged","promptsListChanged","resourcesListChanged"]){if(own(value,key)){if(typeof value[key]!=="boolean")throw fail("MCP_SUBSCRIPTION_FILTER","插件订阅开关无效");if(value[key])result[key]=true;}}
 if(own(value,"resourceSubscriptions")){if(!Array.isArray(value.resourceSubscriptions)||value.resourceSubscriptions.length>64)throw fail("MCP_SUBSCRIPTION_FILTER","插件资源订阅超过范围");const uris=[...new Set(value.resourceSubscriptions.map(readResourceUri))];if(uris.length)result.resourceSubscriptions=uris;}
 return result;
}
/** One listen ID owns its acknowledgment, accepted filter and terminal state.
 * No other request can fulfill its ready/done promises or receive its events. */
function createModernSubscription({id,notifications,owner,assertCurrent,sanitize,onNotification,onFailure,onEnd}={}){
 if(!rpcId(id)||!record(owner)||typeof owner.serverName!=="string"||typeof owner.threadId!=="string"||!owner.threadId||typeof owner.ownerId!=="string"||!owner.ownerId||typeof assertCurrent!=="function"||typeof sanitize!=="function"||typeof onNotification!=="function")throw fail("MCP_SUBSCRIPTION_OWNER","插件订阅缺少原页面或连接归属");
 const requested=filter(clone(notifications));let accepted=null,phase="opening",readyDone=false,resolveReady,rejectReady,resolveDone;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;}),done=new Promise(resolve=>{resolveDone=resolve;});ready.catch(()=>{});
 const terminal=()=>["complete","failed","canceled"].includes(phase);
 function current(){if(terminal())throw fail("MCP_SUBSCRIPTION_ENDED","原插件订阅已结束");assertCurrent(owner);}
 function finish(next,error){if(terminal())return;phase=next;if(!readyDone){readyDone=true;rejectReady(error??fail("MCP_SUBSCRIPTIONS_UNAVAILABLE","插件订阅在确认前结束"));}accepted=null;resolveDone({status:next,...error?{code:error.code}: {}});if(next==="failed")try{Promise.resolve(onFailure?.(error)).catch(()=>{});}catch{}else if(next==="complete")try{Promise.resolve(onEnd?.()).catch(()=>{});}catch{}}
 function reject(error){finish("failed",error?.code?error:fail("MCP_SUBSCRIPTION_FAILED","插件订阅结果未确认"));}
 function receive(raw){
  if(terminal())return false;
  try{current();const value=clone(raw);if(!record(value)||value.jsonrpc!=="2.0")throw fail("MCP_RESPONSE","插件订阅协议无效");
   if(own(value,"id")){
    if(!Object.is(value.id,id)||own(value,"method")||own(value,"result")===own(value,"error"))throw fail("MCP_SUBSCRIPTION_ID","插件订阅响应不属于原请求");
    if(own(value,"error"))throw fail("MCP_REMOTE_ERROR","插件订阅未被接纳");
    if(phase!=="active"||!record(value.result)||value.result.resultType!=="complete"||!record(value.result._meta)||!Object.is(value.result._meta[META],id)||["requestState","inputRequests","inputResponses"].some(key=>own(value.result,key)))throw fail("MCP_RESPONSE","插件订阅正常结束合同未确认");
    finish("complete");return true;
   }
   if(own(value,"result")||own(value,"error")||typeof value.method!=="string"||!record(value.params)||!record(value.params._meta)||!Object.is(value.params._meta[META],id))throw fail("MCP_SUBSCRIPTION_ID","插件通知缺少原订阅编号");
   if(value.method==="notifications/subscriptions/acknowledged"){
    if(phase!=="opening")throw fail("MCP_RESPONSE","插件重复确认了原订阅");const next=filter(value.params.notifications);
    for(const key of ["toolsListChanged","promptsListChanged","resourcesListChanged"])if(next[key]&&!requested[key])throw fail("MCP_SUBSCRIPTION_FILTER","插件确认了未请求的通知类型");
    if((next.resourceSubscriptions??[]).some(uri=>!(requested.resourceSubscriptions??[]).includes(uri)))throw fail("MCP_SUBSCRIPTION_FILTER","插件确认了未请求的资源");
    accepted=next;phase="active";readyDone=true;resolveReady({status:"acknowledged",notifications:clone(next)});return true;
   }
   if(phase!=="active")throw fail("MCP_RESPONSE","插件在原订阅确认前发送了通知");
   if(value.method==="notifications/cancelled"){if(!Object.is(value.params.requestId,id))throw fail("MCP_SUBSCRIPTION_ID","插件取消不属于原订阅");finish("complete");return true;}
   const fields={"notifications/tools/list_changed":"toolsListChanged","notifications/prompts/list_changed":"promptsListChanged","notifications/resources/list_changed":"resourcesListChanged"};
   if(value.method==="notifications/resources/updated"){
    readResourceUri(value.params.uri);if(!(accepted.resourceSubscriptions??[]).includes(value.params.uri))throw fail("MCP_SUBSCRIPTION_FILTER","插件推送了未获认可的资源通知");
   }else if(!fields[value.method]||accepted[fields[value.method]]!==true)throw fail("MCP_SUBSCRIPTION_FILTER","插件推送了未获认可的通知类型");
   const safe=clone(sanitize(value));if(safe.method!==value.method||!Object.is(safe.params?._meta?.[META],id)||value.method==="notifications/resources/updated"&&safe.params?.uri!==value.params.uri)throw fail("MCP_SUBSCRIPTION_PRIVATE","插件通知包含不可传递的私有来源");
   current();onNotification(safe,owner);return true;
  }catch(error){reject(error);return false;}
 }
 return Object.freeze({id,ready,done,receive,fail:reject,cancel:()=>finish("canceled"),isTerminal:terminal,
  request:()=>{current();return{jsonrpc:"2.0",id,method:"subscriptions/listen",params:modernMetadata({notifications:requested,_meta:{thread_id:owner.threadId,threadId:owner.threadId}})};},summary:()=>({id,state:phase,accepted:accepted?clone(accepted):null})});
}
/** HTTP listen is a dedicated POST SSE stream. It never uses the 2025 GET,
 * replays a business request, reconnects, or sends an HTTP cancellation RPC. */
function openModernHttpSubscription({config,fetchImpl=fetch,assertCurrent,message,signal,onMessage,onFailure}={}){
 const controller=new AbortController();let reader=null,intentional=false,resolveDone;const done=new Promise(resolve=>{resolveDone=resolve;});
 const cancel=()=>{intentional=true;controller.abort();void reader?.cancel().catch(()=>{});return done;};
 const abort=()=>{cancel();};if(signal?.aborted)cancel();else signal?.addEventListener("abort",abort,{once:true});
 const guard=()=>{controller.signal.throwIfAborted();assertCurrent();};
 void(async()=>{let error=null,buffer="",lines=[],bytes=0;const decoder=new TextDecoder("utf-8",{fatal:true});
  const dispatch=()=>{if(!lines.length){bytes=0;return;}const raw=lines.join("\n");lines=[];bytes=0;let value;try{value=JSON.parse(raw);}catch{throw fail("MCP_RESPONSE","现代插件订阅事件JSON无效");}guard();onMessage(value);};
  const line=(value,n)=>{if(Buffer.byteLength(value)+n>2*1024*1024)throw fail("MCP_LIMIT","现代插件订阅事件过大");if(!value){dispatch();return;}if(value.startsWith(":"))return;const at=value.indexOf(":"),field=at<0?value:value.slice(0,at);let body=at<0?"":value.slice(at+1);if(body.startsWith(" "))body=body.slice(1);if(field==="data"){bytes+=Buffer.byteLength(body)+n;if(bytes>2*1024*1024)throw fail("MCP_LIMIT","现代插件订阅事件过大");lines.push(body);}};
  try{guard();const headers={...require("./rea-chat-mcp-parameter-headers.cjs").configuredModernHeaders(config.headers),"content-type":"application/json",accept:"text/event-stream",...modernHttpHeaders(message)};
   const response=await fetchImpl(config.url,{method:"POST",redirect:"error",signal:controller.signal,headers,body:JSON.stringify(message)});guard();
   if(!response.ok){await response.body?.cancel?.().catch(()=>{});throw fail([401,403].includes(response.status)?"MCP_AUTH":"MCP_HTTP","现代插件订阅未被接纳");}
   if((response.headers.get("content-type")??"").split(";",1)[0].trim().toLowerCase()!=="text/event-stream"||!response.body?.getReader){await response.body?.cancel?.().catch(()=>{});throw fail("MCP_RESPONSE","现代插件订阅没有返回SSE通知流");}
   reader=response.body.getReader();while(true){const next=await reader.read();guard();if(next.done)throw fail("MCP_NETWORK","现代插件订阅传输已结束，未自动重连");buffer+=decoder.decode(next.value,{stream:true});let offset=0,match;const separators=/\r\n|[\r\n]/g;
    while((match=separators.exec(buffer))!==null){if(match[0]==="\r"&&match.index+1===buffer.length)break;line(buffer.slice(offset,match.index),match[0].length);offset=separators.lastIndex;guard();}buffer=buffer.slice(offset);if(bytes+Buffer.byteLength(buffer)>2*1024*1024)throw fail("MCP_LIMIT","现代插件订阅缓冲过大");}
  }catch(cause){if(!intentional)error=cause?.code?cause:fail("MCP_NETWORK","现代插件订阅传输未确认，未自动重连");}
  finally{signal?.removeEventListener("abort",abort);if(!controller.signal.aborted)controller.abort();try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}reader=null;buffer="";lines=[];if(error)try{Promise.resolve(onFailure?.(error)).catch(()=>{});}catch{}resolveDone(error?{status:"failed",code:error.code}:{status:"closed"});}
 })();return Object.freeze({cancel,finish:cancel,done});
}
/** Pages own independent listen IDs on the same transport. Removing one page
 * only cancels its IDs; the shared model/client process stays alive. */
function createModernResourceSubscriptions({transport,initialize,allocateId,assertCurrent,sanitize,serverName,threadId,onListChanged}={}){
 const owners=new Map();let closed=false;
 const guard=()=>{if(closed)throw fail("MCP_CLOSED","现代插件订阅已关闭");assertCurrent();};
 const ownerFor=id=>{guard();const value=owners.get(id);if(!value)throw fail("MCP_APP_OWNER","原页面订阅归属已结束");return value;};
 function end(owner,uri,row){if(owner.streams.get(uri)===row)owner.streams.delete(uri);if(row.naturalCompletion===true)void row.handle?.finish?.();row.controller.abort();row.subscription.cancel();if(row.naturalCompletion!==true)void row.handle?.cancel();}
 return Object.freeze({
  registerOwner(id,notify,failure){guard();if(typeof threadId!=="string"||!threadId||typeof id!=="string"||!id||typeof notify!=="function"||owners.has(id)||owners.size>=64)throw fail("MCP_SUBSCRIPTION_OWNER","现代插件资源订阅缺少有效页面归属");owners.set(id,{id,notify,failure,streams:new Map()});},
  async subscribe(id,uri,signal){readResourceUri(uri);const owner=ownerFor(id);if(owner.streams.has(uri))return owner.streams.get(uri).ready;if(owner.streams.size>=64||typeof transport.listen!=="function")throw fail("MCP_SUBSCRIPTIONS_UNAVAILABLE","所选现代插件没有接入订阅传输");
   await initialize(signal);ownerFor(id);signal?.throwIfAborted();if(owner.streams.has(uri))return owner.streams.get(uri).ready;
   const controller=new AbortController(),row={controller,subscription:null,handle:null,ready:null};const identity={hostId:"local",serverName,threadId,ownerId:id};owner.streams.set(uri,row);
   const current=()=>{guard();controller.signal.throwIfAborted();if(owners.get(id)!==owner||owner.streams.get(uri)!==row)throw fail("MCP_SUBSCRIPTION_OWNER","原插件页面或资源订阅已结束");};
   const failed=error=>{end(owner,uri,row);try{owner.failure?.(error);}catch{}};
   row.subscription=createModernSubscription({id:allocateId(),notifications:{toolsListChanged:true,resourceSubscriptions:[uri]},owner:identity,assertCurrent:current,sanitize,
    onNotification:value=>{current();if(value.method==="notifications/tools/list_changed")onListChanged?.();owner.notify(value);},onFailure:failed,onEnd:()=>{row.naturalCompletion=true;queueMicrotask(()=>{end(owner,uri,row);try{owner.failure?.(fail("MCP_SUBSCRIPTION_ENDED","现代插件资源订阅已正常结束"));}catch{}});}});
   const timer=setTimeout(()=>row.subscription.fail(fail("MCP_TIMEOUT","现代插件尚未确认原订阅，未自动重交")),12000);timer.unref?.();
   row.ready=(async()=>{try{row.handle=transport.listen(row.subscription.request(),controller.signal,value=>row.subscription.receive(value),error=>row.subscription.fail(error));const result=await row.subscription.ready;current();if(!(result.notifications.resourceSubscriptions??[]).includes(uri))throw fail("MCP_SUBSCRIPTIONS_UNAVAILABLE","插件没有认可这条资源订阅");return{};}catch(error){end(owner,uri,row);throw error;}finally{clearTimeout(timer);}})();
   const abort=()=>end(owner,uri,row);signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)abort();row.ready.finally(()=>signal?.removeEventListener("abort",abort)).catch(()=>{});return row.ready;
  },
  async unsubscribe(id,uri,signal){readResourceUri(uri);signal?.throwIfAborted();const owner=ownerFor(id),row=owner.streams.get(uri);if(row){end(owner,uri,row);await row.handle?.done;}ownerFor(id);return{};},
  async releaseOwner(id){const owner=owners.get(id);if(!owner)return;owners.delete(id);const rows=[...owner.streams];for(const [uri,row]of rows)end(owner,uri,row);await Promise.allSettled(rows.map(([,row])=>row.handle?.done));},
  close(){if(closed)return;closed=true;for(const owner of owners.values())for(const [uri,row]of owner.streams)end(owner,uri,row);owners.clear();},
  status:()=>({closed,owners:owners.size,streams:[...owners.values()].reduce((total,owner)=>total+owner.streams.size,0)}),
 });
}
module.exports={createModernSubscription,openModernHttpSubscription,createModernResourceSubscriptions,META};
