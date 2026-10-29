import { createDictationAudioCapture } from "./rea-dictation-audio.js";

/** A dictation result belongs to one composer scope and one recording. */
export function createDictationSession({ bridge, composer, onState, newRequestId = () => crypto.randomUUID(), createAudioCapture = createDictationAudioCapture, cleanupTranscript = null }) {
  let disposed = false;
  let operation = null;
  const current = record => !disposed && operation === record && !record.cancelled && !composer.view.isDestroyed;
  const state = patch => { if (!disposed) onState(patch); };
  function releaseAudio(record) { record.abort.abort(); record.capture?.cancel(); }
  function release(record) { releaseAudio(record); record.cleanupAbort.abort(); }
  function saveHistory(record,{cancelled=false}={}) {
    if(record.historyPromise)return record.historyPromise;
    if(!record.historyEnabled||(!record.nativeStarted&&!record.nativeFinished)||typeof bridge.finalizeHistory!=="function")return Promise.resolve(null);
    record.historyPromise=(async()=>{
      const captured=await record.capture?.finish({nativeFinished:record.nativeFinished})??{durationMs:0};
      const saved=await bridge.finalizeHistory({requestId:record.id,durationMs:captured.durationMs??0,cancelled});
      const error=captured.error||saved.error;
      return {...saved,saved:saved.saved===true&&!error,partial:saved.partial===true||(!!error&&!!saved.recordingId),error};
    })().catch(cause=>({saved:false,error:cause?.message||String(cause)}));return record.historyPromise;
  }

  function finishResult(record, result) {
    if (!current(record)) return;
    if (record.resultPromise) return record.resultPromise;
    record.nativeFinished = true;
    record.resultPromise = (async () => {
      // The host emits terminal results only after actual helper close. Audio
      // ends before optional text cleanup, whose cancellation remains separate.
      releaseAudio(record);
      record.finishing=true;state({phase:"finishing"});
      const history=await saveHistory(record);
      if(!current(record))return;
      if (result?.type === "final" && result.text && !record.inserted) {
        let text = result.text;
        if (typeof cleanupTranscript === "function") {
          record.finishing = true; state({phase:"finishing",partial:""});
          try {
            const cleaned = await cleanupTranscript({text,signal:record.cleanupAbort.signal});
            if (typeof cleaned === "string") text = cleaned;
          } catch {
            // The fixed cleanup path preserves the raw transcript on failure.
          }
        }
        if (!current(record) || record.cleanupAbort.signal.aborted) return;
        if (text.trim().length > 0) {
          record.inserted = true;
          const prefix = composer.getPersistedText().length > 0 ? " " : "";
          composer.insertTextAtSelection(prefix + text);
          state({error:history&&history.saved!==true?`文字已插入；录音历史未完整保存${history.error?"："+history.error:""}`:""});
        } else state({error:"没有识别到语音，请再试一次"});
      } else if (result?.type === "error") state({error:result.message || "语音识别失败"});
      else if (result?.type !== "canceled") state({error:"没有识别到语音，请再试一次"});
      record.cleanupAbort.abort(); operation = null; state({phase:"idle",partial:""});
    })().catch(cause => failed(record,cause));
    return record.resultPromise;
  }
  async function failed(record, cause) {
    if (!current(record)) return;
    record.cancelled = true; release(record);
    state({phase:"finishing", partial:"", error:cause?.message || String(cause)});
    try { if (!record.nativeFinished) await bridge.cancel({requestId:record.id}); } catch {}
    finally { await saveHistory(record,{cancelled:true}); if (operation === record) { operation = null; state({phase:"idle"}); } }
  }
  async function cancel() {
    const record = operation;
    if (!record || disposed) return;
    record.cancelled = true; release(record);
    state({ phase: "finishing", partial: "" });
    try { if (!record.nativeFinished) await bridge.cancel({ requestId: record.id }); }
    catch (cause) { if (operation === record && !record.nativeFinished) state({ error: cause?.message || String(cause) }); }
    finally {
      await saveHistory(record,{cancelled:true});
      if (operation === record) { operation = null; state({ phase:"idle" }); }
    }
  }
  async function stop() {
    const record = operation;
    if (!record || !current(record) || record.finishing) return;
    // A startup permission prompt can be canceled before any audio is sent.
    if (!record.ready) return cancel();
    record.finishing = true; state({phase:"finishing"});
    try {
      await record.capture.finish();
      if (!current(record)) return;
      const result = await bridge.stop({requestId:record.id});
      if (result?.requestId !== record.id) throw Error("语音组件返回了其它录音的结果");
      await finishResult(record,result);
    } catch (cause) { await failed(record,cause); }
  }
  const unlisten = bridge.onEvent(result => {
    const record = operation;
    if (!record || result.requestId !== record.id) return;
    if (["final","error","canceled"].includes(result.type))record.nativeFinished=true;
    if(!current(record))return;
    if (result.type === "partial") state({ partial:result.text || "" });
    if (result.type === "stop-requested") void stop();
    if (["final","error","canceled"].includes(result.type)) void finishResult(record,result);
  });
  return {
    async start() {
      if (disposed || operation || composer.view.isDestroyed) return;
      const record = {id:newRequestId(), cancelled:false, inserted:false, finishing:false, ready:false, capture:null, abort:new AbortController(), cleanupAbort:new AbortController(), nativeFinished:false, nativeStarted:false, historyEnabled:false, historyPromise:null, resultPromise:null};
      operation = record; state({phase:"starting", partial:"", error:""});
      try {
        // Read persisted preferences at explicit start; keep the original
        // Chromium microphone ID in the same origin and device namespace.
        if (typeof bridge.prepare !== "function" || typeof bridge.pushAudio !== "function") throw Error("当前客户端尚未接入设备音频听写，请正常重启更新后的应用");
        const prepared = await bridge.prepare({requestId:record.id});
        if (!current(record)) return;
        if (prepared?.requestId !== record.id || prepared.inputMode !== "pcm" || prepared.requiresOnDeviceRecognition !== true)
          throw Error("语音组件返回了其它录音的设备状态");
        record.historyEnabled=prepared.historyAvailable===true;
        const capture = await createAudioCapture({bridge, requestId:record.id, deviceId:prepared.deviceId, historyEnabled:record.historyEnabled, signal:record.abort.signal,
          onError:cause => { void failed(record,cause); }});
        record.capture = capture;
        if (!current(record)) { capture.cancel(); return; }
        const ready = await bridge.start({requestId:record.id,...capture.input});
        if (!current(record)) { capture.cancel(); return; }
        if (ready?.requestId !== record.id || ready.inputMode !== "pcm" || ready.sampleRate !== capture.input.sampleRate)
          throw Error("语音组件返回了其它录音的音频状态");
        record.nativeStarted=true;await capture.start();
        if (!current(record)) { capture.cancel(); return; }
        record.ready = true; state({phase:"recording"});
      } catch (cause) { await failed(record,cause); }
    },
    stop,
    cancel,
    dispose() {
      if (disposed) return; disposed = true; unlisten?.();
      const record = operation; operation = null;
      if (record) { record.cancelled = true; release(record);
        const closed=record.nativeFinished?Promise.resolve():bridge.cancel({requestId:record.id}).catch(()=>{});
        void closed.then(()=>saveHistory(record,{cancelled:true}));
      }
    },
  };
}
