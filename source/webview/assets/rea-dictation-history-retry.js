const PREFIX="chatnpd-local-dictation-";
export function isLocalDictationRecording(id){return typeof id==="string"&&new RegExp("^"+PREFIX+"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$","i").test(id);}
/** Decode saved audio. No microphone or destination node is opened on retry. */
export async function retryLocalDictationRecording(recordingId,{bridge=window.electronBridge?.reaLocalDictation,signal,OfflineAudioContextClass=globalThis.OfflineAudioContext,newRequestId=()=>crypto.randomUUID()}={}){
  if(!isLocalDictationRecording(recordingId))throw Error("不是此客户端保存的本地听写录音");
  if(!bridge?.prepareHistoryRetry||!bridge.startHistoryRetry||!bridge.finishHistoryRetry||!OfflineAudioContextClass)throw Error("当前运行包尚未接入本地录音重试，请正常重启更新后的应用");
  const requestId=newRequestId();let done=null,disposed=false;
  const abort=()=>{disposed=true;void bridge.cancel({requestId}).catch(()=>{});};signal?.addEventListener("abort",abort,{once:true});
  const unlisten=bridge.onEvent?.(value=>{if(value.requestId===requestId&&["final","error","canceled"].includes(value.type))done=value;});
  try{
    signal?.throwIfAborted();const saved=await bridge.prepareHistoryRetry({requestId,recordingId});
    if(disposed)throw Error("录音重试已取消");
    if(saved.requestId!==requestId||saved.recordingId!==recordingId||!(saved.audio instanceof Uint8Array)||!saved.audio.byteLength)throw Error("保存录音的音频响应无效");
    const context=new OfflineAudioContextClass(1,1,48000),copy=saved.audio.slice();
    const decoded=await context.decodeAudioData(copy.buffer);
    if(disposed)throw Error("录音重试已取消");signal?.throwIfAborted();
    const rate=decoded.sampleRate,length=decoded.length,channels=decoded.numberOfChannels;
    if(!Number.isFinite(rate)||rate<8000||rate>192000||!Number.isSafeInteger(length)||length<1||!Number.isSafeInteger(channels)||channels<1||channels>32)throw Error("保存录音的解码格式无效");
    const ready=await bridge.startHistoryRetry({requestId,inputMode:"pcm",sampleRate:rate,channels:1});
    if(ready.requestId!==requestId||ready.inputMode!=="pcm"||ready.sampleRate!==rate)throw Error("录音重试的识别组件状态无效");
    const samples=Array.from({length:channels},(_,index)=>decoded.getChannelData(index));let sequence=0;
    for(let offset=0;offset<length&&!done;offset+=2048){
      if(disposed)throw Error("录音重试已取消");signal?.throwIfAborted();
      const count=Math.min(2048,length-offset),pcm=new ArrayBuffer(count*4),view=new DataView(pcm);
      for(let frame=0;frame<count;frame++){let sample=0;for(const channel of samples)sample+=channel[offset+frame];sample/=channels;if(!Number.isFinite(sample))throw Error("保存录音包含无效音频采样");view.setFloat32(frame*4,sample,true);}
      const receipt=await bridge.pushAudio({requestId,sequence,pcm:new Uint8Array(pcm)});if(receipt?.sequence!==sequence)throw Error("保存录音重试的音频顺序不一致");sequence++;
    }
    if(disposed)throw Error("录音重试已取消");signal?.throwIfAborted();
    const result=await bridge.finishHistoryRetry({requestId});if(result.recordingId!==recordingId)throw Error("识别结果不属于此历史录音");return result;
  }catch(cause){if(!disposed)await bridge.cancel({requestId}).catch(()=>{});throw cause;}
  finally{disposed=true;unlisten?.();signal?.removeEventListener("abort",abort);}
}
