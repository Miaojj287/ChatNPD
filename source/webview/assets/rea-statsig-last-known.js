// ChatNPD keeps the last successful Statsig initialize response.
//
// The original client fetches feature gates over the network on every start
// (storage is disabled before account consent) and refreshes them while the
// app runs. When ab.chatgpt.com is unreachable the client falls back to the
// SDK defaults: enable_i18n=false (English UI) and gate 3085093835=false
// (legacy shell without the rail and page header row). That made the window
// layout, the language and the Chat/Work toggle position flip between launches
// and sometimes recover mid-session. Serving the last good response when the
// network fails keeps the shell on the values the user last saw.

const DATABASE = "chatnpd-statsig";
const STORE = "responses";
const KEY = "initialize";
const MAX_BYTES = 32 * 1024 * 1024;

function isInitializeRequest(url) {
  try {
    return /\/initialize\/?$/u.test(new URL(String(url), window.location.origin).pathname);
  } catch {
    return false;
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, action) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

async function readLastKnown() {
  try {
    const saved = await withStore("readonly", store => store.get(KEY));
    return typeof saved?.body === "string" && saved.body.length > 0 ? saved.body : null;
  } catch {
    return null;
  }
}

async function rememberResponse(response) {
  try {
    const body = await response.clone().text();
    if (body.length > MAX_BYTES) return;
    const parsed = JSON.parse(body);
    // Only complete value sets are worth keeping; delta refreshes report
    // has_updates=false and carry no gate values.
    if (parsed?.has_updates !== true || parsed.feature_gates == null || parsed.layer_configs == null) return;
    await withStore("readwrite", store => store.put({ body, savedAt: Date.now() }, KEY));
  } catch {}
}

function lastKnownResponse(body) {
  return new Response(body, { status: 200, headers: { "content-type": "application/json", "x-chatnpd-statsig": "last-known" } });
}

export async function fetchStatsigWithLastKnown(url, init, fetchFromNetwork) {
  if (!isInitializeRequest(url)) return fetchFromNetwork();
  let response;
  try {
    response = await fetchFromNetwork();
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    const body = await readLastKnown();
    if (body == null) throw error;
    return lastKnownResponse(body);
  }
  if (response.ok) {
    void rememberResponse(response);
    return response;
  }
  const body = await readLastKnown();
  return body == null ? response : lastKnownResponse(body);
}
