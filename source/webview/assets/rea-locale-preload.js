// The original locale provider renders with SDK defaults (en-US, no
// messages) until the host locale query and the lazy locale chunk resolve,
// so every launch first painted English labels and then switched to Chinese.
// Start loading the system locale's messages as soon as the provider module
// initializes and hand them to the first render synchronously.
let preloaded = null;

export function preloadLocaleMessages(matchLocale, loadMessages) {
  try {
    const entry = matchLocale(navigator.language);
    if (!entry || preloaded?.entry === entry) return;
    Promise.resolve(loadMessages(entry)).then(messages => { if (messages) preloaded = { entry, messages }; }, () => {});
  } catch {}
}

export function preloadedLocaleMessages(entry) {
  return entry != null && preloaded?.entry === entry ? preloaded.messages : undefined;
}
