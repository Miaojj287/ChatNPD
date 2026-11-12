const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lockScopes=new WeakMap();
function scopeLock(scope,id,create=false){let map=lockScopes.get(scope);if(!map&&create){map=new Map();lockScopes.set(scope,map);}let row=map?.get(id);if(!row&&create){row={lock:null,listeners:new Set()};map.set(id,row);}return row;}
function notify(row){for(const listener of [...row.listeners])listener();}
function validKey(key,id){try{const parts=JSON.parse(key);return Array.isArray(parts)&&parts.length===3&&parts[0]==="local"&&UUID.test(parts[1]??"")&&parts[2]===id;}catch{return false;}}
const denied=()=>Object.assign(Error("原表单保存许可已变化，请重新读取。"),{code:"channel_form_draft_changed",status:409,operationRejected:true,submitted:false,definitelyNotSubmitted:true});
export function isChatMcpFormBusy(scope,inputId){return Boolean(scopeLock(scope,inputId)?.lock);}
export function subscribeChatMcpFormBusy(scope,inputId,listener){const row=scopeLock(scope,inputId,true);row.listeners.add(listener);return()=>row.listeners.delete(listener);}
export function useChatMcpFormBusy(React,scope,inputId){return React.useSyncExternalStore(listener=>subscribeChatMcpFormBusy(scope,inputId,listener),()=>isChatMcpFormBusy(scope,inputId),()=>false);}
export function acquireChatMcpFormLock(scope,inputId,owner,key){
 if(!scope||!UUID.test(inputId??"")||!validKey(key,inputId))return null;const row=scopeLock(scope,inputId,true);if(row.lock)return null;
 const lock={owner,key,unknown:false,writePermit:null};row.lock=lock;notify(row);
 return{markUnknown(){if(row.lock===lock)lock.unknown=true;},release(){if(row.lock!==lock||lock.unknown)return false;row.lock=null;notify(row);return true;},
  withDraftWrite(writeKey,requestId,fn){
   if(writeKey!==key||requestId!==inputId||lock.writePermit||typeof fn!=="function")throw denied();
   if(row.lock===null&&lock.settled){const result=fn();if(result&&typeof result.then==="function")throw denied();return result;}
   if(row.lock!==lock||lock.unknown)throw denied();
   const permit={remaining:1};lock.writePermit=permit;
   try{const result=fn();if(result&&typeof result.then==="function"||permit.remaining!==0)throw denied();return result;}
   finally{if(lock.writePermit===permit)lock.writePermit=null;}
  }};
}
// Called inside the original Map updater, before its one save/delete. A
// channel write consumes one synchronous permit; stale desktop callbacks do
// not acquire one. Other scopes, keys and requests retain original behavior.
export function canWriteChatMcpFormDraft(scope,key,requestId){
 let keyRequestId;try{keyRequestId=JSON.parse(key)?.[2];}catch{return true;}
 const lock=scopeLock(scope,keyRequestId)?.lock;if(!lock||lock.key!==key)return true;
 if(requestId!==keyRequestId)return false;
 if(lock.unknown||lock.writePermit?.remaining!==1)return false;
 lock.writePermit.remaining=0;return true;
}
export function withChatMcpFormDraftWrite(scope,key,requestId,lock,fn){
 if(typeof lock?.withDraftWrite!=="function")throw denied();
 return lock.withDraftWrite(key,requestId,fn);
}
export function settleChatMcpFormLock(scope,inputId,status){if(!["accept","decline","cancel","stopped","interrupted","expired"].includes(status))return false;const row=scopeLock(scope,inputId);if(!row?.lock)return false;row.lock.settled=true;row.lock=null;notify(row);return true;}
export function guardChatMcpFormInteraction(scope,inputId,event){if(!isChatMcpFormBusy(scope,inputId))return false;event.preventDefault?.();event.stopPropagation?.();return true;}
