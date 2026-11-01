"use strict";

// Saved enabled channels are started after the original desktop host becomes
// available. This scheduler owns no UI and never resubmits stored messages.
function createChannelStartup({ initialize, ready, restore, onError = () => {},
  schedule = (fn, delay) => setTimeout(fn, delay), cancel = clearTimeout, delayMs = 1000 }) {
  let timer = null, closed = false, started = false, running = null, initialized = false;
  function later() {
    if (closed || started || timer != null) return;
    timer = schedule(() => { timer = null; void inspect(); }, delayMs);
    timer?.unref?.();
  }
  async function inspect() {
    if (closed || started || running) return;
    try {
      if (!initialized) { initialize(); initialized = true; }
      if (!ready()) { later(); return; }
      started = true;
      running = Promise.resolve().then(() => closed ? null : restore());
      await running;
    } catch (error) { onError(error); }
    finally { running = null; }
  }
  return {
    start() { if (!closed && !started && timer == null) void inspect(); },
    close() { closed = true; if (timer != null) cancel(timer); timer = null; },
  };
}

module.exports = { createChannelStartup };
