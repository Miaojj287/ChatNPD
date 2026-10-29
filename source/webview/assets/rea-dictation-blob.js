/** Recognize audio already captured by the original dictation page. */
function bridgeOrThrow(bridge) {
  if(!bridge?.prepare || !bridge.start || !bridge.push || !bridge.finish || !bridge.cancel)
    throw Error("当前运行包尚未接入本机听写音频，请正常重启更新后的应用");
  return bridge;
}
export function supportsLocalAudioTranscription(bridge=globalThis.window?.electronBridge?.reaDictationAudio) {
  return !!(bridge?.prepare && bridge.start && bridge.push && bridge.finish && bridge.cancel);
}
export async function prepareLocalAudio(sessionId,{bridge=globalThis.window?.electronBridge?.reaDictationAudio,signal,locale}={}) {
  bridge=bridgeOrThrow(bridge);signal?.throwIfAborted();
  const prepared={requestId:sessionId,bridge,consumed:false,released:false,locale:null,deviceId:null};
  const abort=()=>{prepared.released=true;void bridge.cancel({requestId:sessionId}).catch(()=>{});};
  signal?.addEventListener("abort",abort,{once:true});
  try {
    const response=await bridge.prepare({requestId:sessionId,locale});
    if(prepared.released || signal?.aborted){await bridge.cancel({requestId:sessionId});signal?.throwIfAborted();throw Error("听写已取消");}
    if(response.requestId!==sessionId || response.inputMode!=="pcm" || response.requiresOnDeviceRecognition!==true)
      throw Error("本机听写音频准备响应无效");
    prepared.locale=response.locale;prepared.deviceId=response.deviceId;return prepared;
  } catch(error) {await bridge.cancel({requestId:sessionId}).catch(()=>{});throw error;}
  finally {signal?.removeEventListener("abort",abort);}
}
export async function releaseLocalAudio(prepared) {
  if(!prepared || prepared.released)return;
  prepared.released=true;await prepared.bridge.cancel({requestId:prepared.requestId}).catch(()=>{});
}
export async function transcribeLocalAudio(audio,{prepared=null,sessionId,bridge=globalThis.window?.electronBridge?.reaDictationAudio,signal,
  OfflineAudioContextClass=globalThis.OfflineAudioContext,locale,newRequestId=()=>crypto.randomUUID()}={}) {
  signal?.throwIfAborted();
  if(!audio?.arrayBuffer || !audio.size || !OfflineAudioContextClass)throw Error("没有可识别的听写音频");
  const request=prepared && !prepared.consumed && !prepared.released ? prepared : await prepareLocalAudio(sessionId??newRequestId(),{bridge,signal,locale:prepared?.locale??(locale==="auto"?undefined:locale)});
  request.consumed=true;let terminal=null;
  const abort=()=>{void releaseLocalAudio(request);};signal?.addEventListener("abort",abort,{once:true});
  const unlisten=globalThis.window?.electronBridge?.reaLocalDictation?.onEvent?.(value=>{
    if(value.requestId===request.requestId && ["final","error","canceled"].includes(value.type))terminal=value;
  });
  try {
    const bytes=await audio.arrayBuffer();signal?.throwIfAborted();
    const context=new OfflineAudioContextClass(1,1,48000),decoded=await context.decodeAudioData(bytes);
    signal?.throwIfAborted();if(request.released)throw Error("听写已取消");
    const sampleRate=decoded.sampleRate,length=decoded.length,channels=decoded.numberOfChannels;
    if(!Number.isFinite(sampleRate)||sampleRate<8000||sampleRate>192000||!Number.isSafeInteger(length)||length<1||!Number.isSafeInteger(channels)||channels<1||channels>32)
      throw Error("听写音频的解码格式无效");
    const ready=await request.bridge.start({requestId:request.requestId,inputMode:"pcm",sampleRate,channels:1});
    if(ready.requestId!==request.requestId || ready.inputMode!=="pcm" || ready.sampleRate!==sampleRate)throw Error("本机识别音频格式响应无效");
    const source=Array.from({length:channels},(_,index)=>decoded.getChannelData(index));let sequence=0;
    for(let offset=0;offset<length && !terminal;offset+=2048) {
      signal?.throwIfAborted();if(request.released)throw Error("听写已取消");
      const count=Math.min(2048,length-offset),pcm=new Uint8Array(count*4),view=new DataView(pcm.buffer);
      for(let frame=0;frame<count;frame++) {
        let sample=0;for(const channel of source)sample+=channel[offset+frame];sample/=channels;
        if(!Number.isFinite(sample))throw Error("听写音频包含无效采样");view.setFloat32(frame*4,sample,true);
      }
      const receipt=await request.bridge.push({requestId:request.requestId,sequence,pcm});
      if(receipt?.sequence!==sequence)throw Error("听写音频顺序不一致");sequence++;
    }
    signal?.throwIfAborted();if(request.released)throw Error("听写已取消");
    const result=await request.bridge.finish({requestId:request.requestId});
    if(result.requestId!==request.requestId || result.type!=="final" || typeof result.text!=="string")throw Error(result.message||"未识别到听写音频中的语音");
    signal?.throwIfAborted();request.released=true;return {text:result.text};
  } catch(error) {await releaseLocalAudio(request);throw error;}
  finally {unlisten?.();signal?.removeEventListener("abort",abort);}
}
