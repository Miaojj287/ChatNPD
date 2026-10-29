"use strict";

/** Own AppKit callback tokens until removal, before Node finalizes native refs. */
const owners = new Set();
let closing = false;
let installed = false;

function ownMonitors(objc, tokens, remove) {
  const pending = new Set();
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    // Some registrations populate the array synchronously after ownership.
    for (const token of tokens.splice(0)) if (token != null) pending.add(token);
    const errors = [];
    for (const token of pending) {
      try {
        remove(token);
        objc.disposeNativeObject(token);
        pending.delete(token);
      } catch (error) { errors.push(error); }
    }
    if (!pending.size) { disposed = true; owners.delete(dispose); }
    if (errors.length) throw new AggregateError(errors, "AppKit callback cleanup failed");
  };
  owners.add(dispose);
  if (closing) dispose();
  return dispose;
}

function install(app) {
  if (installed) return;
  installed = true;
  // will-quit happens only after the app's active-task quit confirmation.
  app.on("will-quit", drain);
  // Settings save and updater relaunch use app.exit(), which skips will-quit.
  const exit = app.exit.bind(app);
  app.exit = code => { drain(); return exit(code); };
}

function ownCleanup(cleanup) {
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    cleanup();
    disposed = true;
    owners.delete(dispose);
  };
  owners.add(dispose);
  if (closing) dispose();
  return dispose;
}

function drain() {
  closing = true;
  for (const dispose of [...owners]) {
    try { dispose(); }
    catch (error) { console.error("[chatnpd] native resource cleanup", error); }
  }
}

module.exports = { install, ownMonitors, ownCleanup, drain, isClosing: () => closing };
