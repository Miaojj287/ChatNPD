"use strict";
const PREFIX="chatnpd-local-dictation-";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function requestId(value){if(typeof value!=="string"||!UUID.test(value))throw Error("听写录音标识无效");return value;}
function recordingId(value){if(typeof value!=="string"||!value.startsWith(PREFIX)||!UUID.test(value.slice(PREFIX.length)))throw Error("不是此客户端保存的本地听写录音");return value;}
function isLocalRecording(value){try{recordingId(value);return true;}catch{return false;}}
function bytes(value){if(value instanceof Uint8Array)return Buffer.from(value.buffer,value.byteOffset,value.byteLength);if(value instanceof ArrayBuffer)return Buffer.from(value);throw Error("录音音频块无效");}
function createHistory({getService=()=>null}={}){
  const records=new Map(),retries=new Map();
  function service(){const value=getService();if(!value||!["appendChunk","finalize","setTranscript","list","readAudio","delete"].every(key=>typeof value[key]==="function"))throw Error("原录音历史服务尚未就绪");return value;}
  const available=()=>{try{service();return true;}catch{return false;}};
  function check(record,owner){if(!record||record.owner!==owner||owner.isDestroyed())throw Error("没有属于此窗口的录音历史操作");return record;}
  function forget(record,map=records){if(map.get(record.id)===record)map.delete(record.id);record.owner.removeListener("destroyed",record.ownerGone);record.owner.removeListener("render-process-gone",record.ownerGone);record.owner.removeListener("did-start-navigation",record.navigation);}
  function begin(owner,id,locale){
    requestId(id);if(!available())return false;if(records.has(id)||retries.has(id))throw Error("听写录音标识已被占用");
    const record={id,recordingId:PREFIX+id,owner,locale,createdAtMs:Date.now(),ready:false,sequence:0,sizeBytes:0,mimeType:null,pending:Promise.resolve(),result:null,finished:false,historyError:null};
    record.nativeDone=new Promise(resolve=>{record.resolveNative=resolve;});
    // A renderer loss may not deliver the last recorder chunk. Keep durable
    // metadata as recording so the original T7e recovers it as interrupted.
    record.ownerGone=()=>{record.orphaned=true;record.resolveNative({type:"canceled",requestId:record.id});record.pending.finally(()=>forget(record)).catch(()=>{});};
    record.navigation=(event,_url,same,main)=>{if((event?.isMainFrame??main)===true&&(event?.isSameDocument??same)===false)record.ownerGone();};
    owner.once("destroyed",record.ownerGone);owner.once("render-process-gone",record.ownerGone);owner.on("did-start-navigation",record.navigation);records.set(id,record);return true;
  }
  function ready(owner,id){const record=records.get(id);if(record?.owner===owner){record.ready=true;record.createdAtMs=Date.now();}}
  function nativeFinished(owner,result){
    const record=records.get(result.requestId);if(record?.owner===owner&&!record.result){record.result=result;record.resolveNative(result);}
    const retry=retries.get(result.requestId);if(retry?.owner===owner)retry.result=result;
  }
  function append(owner,value){
    const record=check(records.get(value?.requestId),owner);
    if(!record.ready||record.finished||record.orphaned)throw Error("此录音不再接受音频历史块");
    if(!Number.isSafeInteger(value.sequence)||value.sequence!==record.sequence)throw Error("录音历史音频顺序不一致");
    const chunk=Buffer.from(bytes(value.chunk));if(chunk.length===0||chunk.length>2*1024*1024)throw Error("录音历史音频块大小无效");
    const mimeType=value.mimeType;if(typeof mimeType!=="string"||mimeType.length>160||!/^audio\/(webm|ogg|mp4|mpeg|aac|wav|wave|x-wav)(?:;[^\r\n]*)?$/i.test(mimeType))throw Error("录音历史音频格式无效");
    if(record.mimeType&&record.mimeType!==mimeType)throw Error("录音期间音频格式已更改");
    record.mimeType=mimeType;record.sequence++;
    const sequence=value.sequence;record.pending=record.pending.then(async()=>{
      if(record.historyError)throw record.historyError;
      try{await service().appendChunk({id:record.recordingId,dictationSessionId:record.id,dictationAttemptId:record.id,createdAtMs:record.createdAtMs,language:record.locale,
        mimeType:record.mimeType,surface:"composer",productSurface:"work",sequence,chunk:new Uint8Array(chunk)});record.sizeBytes+=chunk.length;}
      catch(error){record.historyError=error;throw error;}
      return {sequence,recordingId:record.recordingId};
    });record.pending.catch(()=>{});return record.pending;
  }
  function finalize(owner,value){
    const record=check(records.get(value?.requestId),owner);if(record.finalization)return record.finalization;
    if(typeof value.durationMs!=="number"||!Number.isFinite(value.durationMs)||value.durationMs<0)throw Error("录音时长无效");
    record.finished=true;record.finalization=(async()=>{
      const result=await record.nativeDone;await record.pending.catch(()=>{});
      if(record.orphaned)return {saved:false,interrupted:true,recordingId:record.sizeBytes?record.recordingId:null};
      if(record.sizeBytes===0){
        if(record.sequence===0)return {saved:false,recordingId:null};
        const current=service(),{items}=await current.list(),item=items.find(row=>row.id===record.recordingId);
        if(!item||item.sizeBytes===0){
          if(item){await current.finalize({id:record.recordingId,cancelled:true,durationMs:value.durationMs});await current.delete({id:record.recordingId});}
          return {saved:false,recordingId:null,error:record.historyError?.message};
        }
        record.sizeBytes=item.sizeBytes;
      }
      const cancelled=value.cancelled===true||result.type==="canceled";
      await service().finalize({id:record.recordingId,cancelled,durationMs:value.durationMs});
      if(!cancelled&&result.type==="final"&&result.text){await service().setTranscript({id:record.recordingId,text:result.text,
        transcription:{attemptId:record.id,serverText:result.text,insertedText:result.text,path:"batch",clientCleanupEnabled:false}});}
      return {saved:!record.historyError,partial:!!record.historyError,recordingId:record.recordingId,cancelled,sizeBytes:record.sizeBytes,error:record.historyError?.message};
    })().finally(()=>forget(record));record.finalization.catch(()=>{});return record.finalization;
  }
  function abandon(owner,id){const record=records.get(id);if(record?.owner===owner&&record.sequence===0){forget(record);record.resolveNative({type:"canceled",requestId:id});}}
  async function audio(owner,id){
    if(owner.isDestroyed())throw Error("录音历史窗口已关闭");recordingId(id);
    const current=service(),{items}=await current.list(),item=items.find(row=>row.id===id);
    if(!item||item.sizeBytes===0)throw Error("此录音没有已保存音频");if(item.status==="recording")throw Error("此录音尚未结束");
    const value=await current.readAudio({id});if(owner.isDestroyed())throw Error("录音历史窗口已关闭");
    const data=bytes(value.audio);if(data.length===0||data.length>64*1024*1024)throw Error("已保存录音的音频大小无效");
    return {recordingId:id,language:value.language??"zh-CN",mimeType:value.mimeType,audio:new Uint8Array(data)};
  }
  async function prepareRetry(owner,value){
    const id=requestId(value.requestId);recordingId(value.recordingId);if(records.has(id)||retries.has(id))throw Error("听写请求标识已被占用");
    const retry={id,recordingId:value.recordingId,owner,result:null,ready:false,launched:false};retry.ownerGone=()=>forget(retry,retries);
    retry.navigation=(event,_url,same,main)=>{if((event?.isMainFrame??main)===true&&(event?.isSameDocument??same)===false)retry.ownerGone();};
    owner.once("destroyed",retry.ownerGone);owner.once("render-process-gone",retry.ownerGone);owner.on("did-start-navigation",retry.navigation);retries.set(id,retry);
    try{const saved=await audio(owner,value.recordingId);check(retries.get(id),owner);retry.locale=saved.language;retry.ready=true;return {...saved,requestId:id};}
    catch(error){forget(retry,retries);throw error;}
  }
  function takeRetry(owner,id){const retry=check(retries.get(requestId(id)),owner);if(!retry.ready||retry.started)throw Error("历史录音重试尚未准备好");retry.started=true;return retry;}
  async function finishRetry(owner,id){
    const retry=check(retries.get(requestId(id)),owner);const result=retry.result;
    if(!result)throw Error("历史录音识别尚未结束");
    try{if(result.type!=="final"||!result.text)throw Error(result.message||"没有识别到录音中的语音");
      const current=service();await current.setTranscript({id:retry.recordingId,text:result.text,
        transcription:{attemptId:retry.id,serverText:result.text,insertedText:result.text,path:"batch",clientCleanupEnabled:false}});
      const {items}=await current.list();if(items.find(row=>row.id===retry.recordingId)?.text!==result.text)throw Error("录音已被移除或更改，请刷新历史列表");
      return {recordingId:retry.recordingId,text:result.text};
    }finally{forget(retry,retries);}
  }
  function discardRetry(owner,id){const retry=retries.get(id);if(retry?.owner===owner)forget(retry,retries);}
  function hasRetry(owner,id){return retries.get(id)?.owner===owner;}
  function peekRetryResult(owner,id){const retry=retries.get(id);return retry?.owner===owner?retry.result:null;}
  function cancelRetry(owner,id){const retry=retries.get(id);if(retry?.owner===owner&&!retry.launched){forget(retry,retries);return true;}return false;}
  function dispose(){for(const record of records.values()){record.orphaned=true;record.resolveNative({type:"canceled",requestId:record.id});forget(record);}for(const retry of retries.values())forget(retry,retries);}
  return {available,begin,ready,nativeFinished,append,finalize,abandon,audio,prepareRetry,takeRetry,finishRetry,cancelRetry,hasRetry,discardRetry,peekRetryResult,dispose};
}
module.exports={PREFIX,isLocalRecording,recordingId,requestId,createHistory};
