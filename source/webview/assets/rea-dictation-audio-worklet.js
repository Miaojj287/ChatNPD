/** Mono Float32 little-endian PCM. Capture begins only after the host is ready. */
class LocalDictationPCM extends AudioWorkletProcessor {
  constructor() {
    super(); this.enabled = false; this.closed = false; this.samples = new Float32Array(2048); this.used = 0;
    this.port.onmessage = event => {
      const message = event.data;
      if (message?.type === "start" && !this.closed) this.enabled = true;
      if (message?.type === "halt") {
        this.enabled = false; this.flush(); this.closed = true;
        this.port.postMessage({ type:"halted" });
      }
    };
  }
  flush() {
    if (!this.used) return;
    const pcm = new ArrayBuffer(this.used * 4), view = new DataView(pcm);
    for (let index = 0; index < this.used; index++) view.setFloat32(index * 4, this.samples[index], true);
    this.used = 0; this.port.postMessage({ type:"audio", pcm }, [pcm]);
  }
  process(inputs, outputs) {
    // Keep the processing graph live without audible monitoring.
    for (const output of outputs) for (const channel of output) channel.fill(0);
    if (this.closed) return false;
    const channels = inputs[0];
    if (!this.enabled || !channels?.length) return true;
    const length = channels[0].length;
    for (let frame = 0; frame < length; frame++) {
      let sample = 0;
      for (const channel of channels) sample += channel[frame] ?? 0;
      this.samples[this.used++] = sample / channels.length;
      if (this.used === this.samples.length) this.flush();
    }
    return true;
  }
}
registerProcessor("chatnpd-local-dictation-pcm", LocalDictationPCM);
