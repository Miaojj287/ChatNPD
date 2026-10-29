/** Persist compressed audio from the same explicitly acquired microphone stream. */
export function createDictationRecorder({stream,bridge,requestId,MediaRecorderClass=globalThis.MediaRecorder,now=()=>performance.now()}){
  if(!MediaRecorderClass||typeof bridge?.appendHistory!=="function")return null;
  let recorder=null,startedAt=null,durationMs=0,sequence=0,queuedBytes=0,error=null,queue=Promise.resolve(),finishing=null,stoppedResolve=null;
  try{recorder=new MediaRecorderClass(stream);}catch(cause){error=cause;}
  function failed(cause){error??=cause instanceof Error?cause:Error(String(cause));}
  if(recorder){
    recorder.addEventListener("dataavailable",event=>{
      const blob=event.data;if(!blob?.size||error)return;
      if(blob.size>2*1024*1024||queuedBytes+blob.size>4*1024*1024){failed(Error("录音历史写入未能跟上音频，请检查本机存储"));return;}
      const ownSequence=sequence++;queuedBytes+=blob.size;
      queue=queue.then(async()=>{
        if(error)return;const chunk=new Uint8Array(await blob.arrayBuffer());
        const receipt=await bridge.appendHistory({requestId,sequence:ownSequence,mimeType:recorder.mimeType||blob.type||"audio/webm",chunk});
        if(receipt?.sequence!==ownSequence)throw Error("录音历史音频顺序不一致");
      }).catch(failed).finally(()=>{queuedBytes-=blob.size;});
    });
    recorder.addEventListener("error",event=>failed(event.error||Error("录音历史音频编码失败")));
    recorder.addEventListener("stop",()=>{stoppedResolve?.();stoppedResolve=null;});
  }
  return {
    start(){if(startedAt!=null||error||!recorder)return;try{startedAt=now();recorder.start(1000);}catch(cause){failed(cause);}},
    finish(){
      if(finishing)return finishing;
      if(startedAt!=null)durationMs=Math.max(0,now()-startedAt);
      finishing=(async()=>{
        if(recorder&&recorder.state!=="inactive")await new Promise(resolve=>{
          const timer=setTimeout(()=>{failed(Error("录音历史音频结束超时"));stoppedResolve=null;resolve();},3000);
          stoppedResolve=()=>{clearTimeout(timer);resolve();};
          try{recorder.stop();}catch(cause){failed(cause);stoppedResolve();}
        });
        await new Promise(resolve=>{const timer=setTimeout(()=>{failed(Error("录音历史写入结束超时"));resolve();},5000);queue.then(()=>{clearTimeout(timer);resolve();});});
        return {durationMs,error:error?.message};
      })();return finishing;
    },
  };
}
