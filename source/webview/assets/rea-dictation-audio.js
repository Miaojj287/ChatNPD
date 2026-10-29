import {createDictationRecorder} from "./rea-dictation-recorder.js";

/** Explicit browser microphone selection; its opaque ID stays in Chromium's namespace. */
export async function createDictationAudioCapture({ bridge, requestId, deviceId = null, signal, onError = () => {},
  historyEnabled = false, MediaRecorderClass = globalThis.MediaRecorder, mediaDevices = navigator.mediaDevices, AudioContextClass = globalThis.AudioContext, AudioWorkletNodeClass = globalThis.AudioWorkletNode } = {}) {
  if (!mediaDevices?.getUserMedia || !AudioContextClass || !AudioWorkletNodeClass || typeof bridge?.pushAudio !== "function")
    throw Error("当前客户端尚未接入设备音频听写，请正常重启更新后的应用");
  let stream = null, context = null, source = null, processor = null, silence = null;
  let closed = false, started = false, stopping = false, failed = null, sequence = 0, pendingBytes = 0;
  let queue = Promise.resolve(), finishPromise = null, haltResolve = null, recording = null, cancelPromise = null, nativeEnded = false;
  const aborted = () => closed || signal?.aborted;
  function disconnect() {
    for (const track of stream?.getTracks() ?? []) track.stop();
    try { source?.disconnect(); } catch {}
    try { processor?.disconnect(); } catch {}
    try { silence?.disconnect(); } catch {}
    if (processor) { processor.port.onmessage = null; processor.port.close?.(); }
    if (context && context.state !== "closed") void context.close().catch(() => {});
    signal?.removeEventListener("abort", cancel);
  }
  function cancel() {
    closed = true; started = false; stopping = true; nativeEnded = true;
    const saved = recording?.finish();
    haltResolve?.(); haltResolve = null; disconnect();
    cancelPromise ??= Promise.resolve(saved ?? {durationMs:0});return cancelPromise;
  }
  function fail(cause) {
    if (closed || failed || nativeEnded) return;
    failed = cause instanceof Error ? cause : Error(String(cause)); cancel(); onError(failed);
  }
  function assertCurrent() { if (aborted()) throw Error("听写已取消"); }
  function acceptAudio(pcm) {
    if (!started || closed || !(pcm instanceof ArrayBuffer) || !pcm.byteLength) return;
    const bytes = pcm.byteLength, limit = Math.max(32768, context.sampleRate * 4 * 2);
    if (bytes > 32768 || bytes % 4 || pendingBytes + bytes > limit) {
      fail(Error("设备音频传输未能跟上录音，请重新开始听写")); return;
    }
    const ownSequence = sequence++; pendingBytes += bytes;
    queue = queue.then(async () => {
      if (closed || nativeEnded) return;
      const acknowledgement = await bridge.pushAudio({requestId, sequence:ownSequence, pcm:new Uint8Array(pcm)});
      if (acknowledgement?.sequence !== ownSequence) throw Error("设备音频传输顺序不一致，请重新开始听写");
    }).catch(fail).finally(() => { pendingBytes -= bytes; });
  }
  signal?.addEventListener("abort", cancel, {once:true});
  try {
    assertCurrent();
    const audio = deviceId == null ? true : {deviceId:{exact:deviceId}};
    stream = await mediaDevices.getUserMedia({audio, video:false});
    assertCurrent();
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState === "ended") throw Error("没有可用的录音麦克风");
    const sourceDeviceId = track.getSettings().deviceId ?? null;
    if (deviceId != null && !["default","communications"].includes(deviceId) && sourceDeviceId !== deviceId)
      throw Error("实际录音设备与所选麦克风不一致");
    track.addEventListener("ended", () => { if (!closed && !stopping) fail(Error("录音麦克风已断开，请重新选择设备")); }, {once:true});
    context = new AudioContextClass();
    if (!Number.isFinite(context.sampleRate) || context.sampleRate < 8000 || context.sampleRate > 192000)
      throw Error("麦克风音频采样率不受本机识别器支持");
    await context.audioWorklet.addModule(new URL("./rea-dictation-audio-worklet.js", import.meta.url).href);
    assertCurrent();
    source = context.createMediaStreamSource(stream);
    processor = new AudioWorkletNodeClass(context,"chatnpd-local-dictation-pcm",{
      numberOfInputs:1, numberOfOutputs:1, outputChannelCount:[1], channelCountMode:"max"
    });
    silence = context.createGain(); silence.gain.value = 0;
    processor.port.onmessage = event => {
      if (event.data?.type === "audio") acceptAudio(event.data.pcm);
      if (event.data?.type === "halted") { haltResolve?.(); haltResolve = null; }
    };
    processor.onprocessorerror = () => fail(Error("设备音频处理失败，请重新开始听写"));
    source.connect(processor); processor.connect(silence); silence.connect(context.destination);
    if(historyEnabled)recording=createDictationRecorder({stream,bridge,requestId,MediaRecorderClass});
    return {
      input: {inputMode:"pcm", sampleRate:context.sampleRate, channels:1, sourceDeviceId},
      async start() {
        assertCurrent(); if (started) return;
        await context.resume(); assertCurrent();
        started = true; recording?.start(); processor.port.postMessage({type:"start"});
      },
      finish({nativeFinished=false} = {}) {
        if(nativeFinished)nativeEnded=true;
        if (finishPromise) return finishPromise;
        finishPromise = (async () => {
          if (closed) { if (failed && !nativeFinished) throw failed; return await cancelPromise ?? {durationMs:0}; }
          // The worklet sends its last partial packet before the halted receipt.
          if (started) {
            await new Promise((resolve,reject) => {
              const timer = setTimeout(() => { haltResolve = null; reject(Error("麦克风音频结束超时")); },1000);
              haltResolve = () => { clearTimeout(timer); resolve(); };
              processor.port.postMessage({type:"halt"});
            });
          }
          started = false; stopping = true;
          const saved=recording?.finish();
          for (const track of stream?.getTracks() ?? []) track.stop();
          await new Promise((resolve,reject) => {
            const timer = setTimeout(() => reject(Error("设备音频传输结束超时")),3000);
            queue.then(() => { clearTimeout(timer); resolve(); },cause => { clearTimeout(timer); reject(cause); });
          });
          if (failed && !nativeFinished) throw failed;
          const history=await saved ?? {durationMs:0};
          cancel();return history;
        })().catch(cause => { fail(cause); throw cause; });
        return finishPromise;
      },
      cancel,
    };
  } catch (cause) { cancel(); throw cause; }
}
