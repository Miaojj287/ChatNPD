import { assertNoNativeEdits } from "./rea-chat-native-edit-state.js";
// Ordinary Chat uses the original router's location state and navigation blocker.
const modeKey = "chatnpd-home-mode-v1", threadKey = "chatnpd-chat-active-v1", draftKey = "chatnpd-chat-new-draft-v1";
const listeners = new Set(), draftSavers = new Set(), selectionListeners = new Set(), lastRoutes = new Map();
const checkpointKey = "chatnpd-chat-route-checkpoints-v1";
const routeCheckpoints = (() => { try { return new Map(JSON.parse(sessionStorage.getItem(checkpointKey) ?? "[]").filter(([key, value]) => typeof key === "string" && value?.version === 1)); } catch { return new Map(); } })();
let mode, generation = 0, draftSave = Promise.resolve(), routeBinding = null, routeIdentity = null, committingDraft = 0;
let pendingNewChat = null, modeSwitchRequest = 0;
const validId = id => typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
const entryId = () => crypto.randomUUID();
let workCheckpoint = null;
let startFreshWork = null;
let restoreWorkCheckpoint = null;
const freshPairs = new Map();
function rememberFreshPair(key, pair) {
  freshPairs.delete(key); freshPairs.set(key, pair);
  while (freshPairs.size > 64) freshPairs.delete(freshPairs.keys().next().value);
}
export function rememberOriginalWorkRoute({ location, route, selectedProject, restoreProject, checkpointLocation, createFreshWork, restoreCheckpoint, draftClientThreadId }) {
  if (typeof createFreshWork === "function") startFreshWork = createFreshWork;
  if (typeof restoreCheckpoint === "function") restoreWorkCheckpoint = restoreCheckpoint;
  const nativeConversation = ["local-thread", "client-local-thread", "remote-thread"].includes(route?.routeKind);
  const projectHome = route?.routeKind === "home" && (route.projectContext?.projectId != null || location.state?.project != null);
  const homeWork = route?.routeKind === "home" && (readChatRouteState(location)?.kind === "work" || !readChatRouteState(location) && currentMode() === "work");
  if (!nativeConversation && !projectHome && !homeWork) return;
  workCheckpoint = { location: checkpointLocation, selectedProject, restoreProject, draftClientThreadId };
  const session = readChatRouteState(location), key = session?.pairedChatEntryId;
  if (homeWork && typeof key === "string" && key.length <= 128) {
    const previous = freshPairs.get(key);
    rememberFreshPair(key, { ...previous, work: { ...workCheckpoint, session } });
  }
}
export function hasExplicitWorkTarget(location) {
  return location?.state?.project != null || new URLSearchParams(location?.search ?? "").get("projectId") != null;
}
function publish() { for (const listener of listeners) listener(); }
function persistSelection(id) { try { id ? localStorage.setItem(threadKey, id) : localStorage.removeItem(threadKey); } catch {} for (const listener of selectionListeners) listener(); }
function reportNavigationFailure(error) { if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("chatnpd-chat-navigation-error", { detail: error.message || "会话草稿保存失败，当前会话已保留。" })); }
function finishNewChatNavigation(intent, binding = null) {
  if (!intent || intent.settled) return;
  intent.settled = true; intent.resolve(binding);
  if (pendingNewChat === intent) pendingNewChat = null;
}
function currentBindingFor(session) {
  const current = routeBinding;
  return current?.session.kind === session.kind && current.session.entryId === session.entryId ? current : null;
}
function nativeEditTransitionAllowed() {
  const id = activeLocalChatId(); if (currentMode() !== "chat" || !id) return true;
  try { assertNoNativeEdits(id); return true; }
  catch (error) { if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("chatnpd-native-edit-blocked", { detail: error.message })); return false; }
}
export function currentMode() { if (mode == null) { try { mode = localStorage.getItem(modeKey) === "chat" ? "chat" : "work"; } catch { mode = "work"; } } return mode; }
export function subscribeChatNavigation(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function chatNavigationSnapshot() { return `${currentMode()}:${generation}`; }
export function activeChatRouteIdentity() { return routeBinding?.session.entryId ?? null; }
export function saveChatBeforeNavigation(save) { draftSavers.add(save); return () => draftSavers.delete(save); }
export function pendingChatDraftSave() { return draftSave; }
export function activeLocalChatId() {
  // Another desktop window may update the last-used preference. The mounted
  // page keeps its own route identity rather than adopting that other Chat.
  if (routeBinding?.session.kind === "chat") return routeBinding.session.id;
  try { return localStorage.getItem(threadKey); } catch { return null; }
}
export function subscribeLocalChatSelection(listener) { selectionListeners.add(listener); return () => selectionListeners.delete(listener); }
export async function saveRegisteredChatDrafts() {
  committingDraft++;
  const previous = draftSave;
  const saves = [...draftSavers].map(save => { try { return Promise.resolve(save()); } catch (error) { return Promise.reject(error); } });
  draftSave = Promise.all([previous.catch(() => {}), ...saves]);
  try { await draftSave; }
  catch (error) { finishNewChatNavigation(pendingNewChat); reportNavigationFailure(error); throw error; }
  finally { committingDraft--; }
}
export function readChatRouteState(location) {
  const session = location?.state?.chatnpdSession;
  if (session?.version !== 1 || !["chat", "work"].includes(session.kind) || typeof session.entryId !== "string" || !session.entryId || session.entryId.length > 128 || session.id != null && !validId(session.id)) return null;
  return session;
}
export function describeChatRoute(location) {
  const saved = readChatRouteState(location);
  if (hasExplicitWorkTarget(location)) return saved?.kind === "work" ? saved : { version: 1, kind: "work", id: null, entryId: `work-project:${location.key}` };
  // A plain "/" (launch, the rail's 首页) opens the home like the original,
  // not the last chat: it shows the mode toggle and the home composer.
  const state = saved ?? { version: 1, kind: currentMode(), id: null, entryId: `legacy:${location?.key ?? "initial"}`, ...(currentMode() === "chat" ? { fresh: true } : {}) };
  const checkpoint = routeCheckpoints.get(state.entryId);
  return state.kind === "chat" && checkpoint?.kind === "chat" && (checkpoint.id == null || validId(checkpoint.id)) ? { ...state, id: checkpoint.id } : state;
}
function withSession(state, session) { return { ...state, chatnpdSession: session }; }
export function newSessionRouteState(options = {}, state = {}) {
  if (options.sitePreviewDraft != null) return state;
  if (options.activeProject != null) return withSession(state, { version: 1, kind: "work", id: null, entryId: entryId(), fresh: true,
    pairedChatEntryId: options.chatnpdFreshChatEntryId ?? entryId() });
  const kind = options.codexAppMode === "work" ? "work" : currentMode();
  return withSession(state, { version: 1, kind, id: null, entryId: entryId(), fresh: true,
    ...(kind === "work" ? { pairedChatEntryId: options.chatnpdFreshChatEntryId ?? entryId() } : {}) });
}
export function bindChatRoute({ navigate, location, session }) {
  const binding = { navigate, location, session }; routeBinding = binding;
  const intent = pendingNewChat;
  if (intent && session.kind === intent.session.kind && session.entryId === intent.session.entryId) finishNewChatNavigation(intent, binding);
  else if (intent && session.entryId !== intent.fromEntryId) finishNewChatNavigation(intent);
  const changed = routeIdentity !== session.entryId || currentMode() !== session.kind;
  routeIdentity = session.entryId; mode = session.kind;
  try { localStorage.setItem(modeKey, mode); } catch {}
  if (session.kind === "chat") persistSelection(session.id);
  lastRoutes.set(session.kind, { state: location.state, session });
  if (changed) { generation++; publish(); }
  if (!readChatRouteState(location)) navigate("/", { replace: true, state: withSession(location.state, session) });
  return () => { if (routeBinding === binding) routeBinding = null; };
}
export function rememberLocalChat(id) {
  persistSelection(id);
  const binding = routeBinding;
  if (binding?.session.kind !== "chat" || binding.session.id === id || id != null && !validId(id)) return;
  const session = { ...binding.session, id }, state = withSession(binding.location.state, session);
  binding.session = session; lastRoutes.set("chat", { state, session });
  routeCheckpoints.delete(session.entryId); routeCheckpoints.set(session.entryId, session);
  while (routeCheckpoints.size > 256) routeCheckpoints.delete(routeCheckpoints.keys().next().value);
  try { sessionStorage.setItem(checkpointKey, JSON.stringify([...routeCheckpoints])); } catch {}
  // Recording a first send/draft keeps this entry's identity and live editor.
  // The original blocker is committing the old entry during Back/Forward.
  // Retain its newly assigned Chat identity without starting a competing route.
  if (!committingDraft) binding.navigate("/", { replace: true, state });
}
export function markLocalChatStarted(id) {
  const binding = routeBinding;
  if (binding?.session.kind !== "chat" || binding.session.id !== id || binding.session.fresh !== true) return;
  const session = { ...binding.session, fresh: false }, state = withSession(binding.location.state, session);
  binding.session = session; lastRoutes.set("chat", { state, session });
  routeCheckpoints.set(session.entryId, session);
  try { sessionStorage.setItem(checkpointKey, JSON.stringify([...routeCheckpoints])); } catch {}
  if (!committingDraft) binding.navigate("/", { replace: true, state });
}
export async function selectMode(value) {
  const request = ++modeSwitchRequest;
  if (!["chat", "work"].includes(value) || value === currentMode() || !nativeEditTransitionAllowed()) return false;
  let binding = routeBinding;
  if (binding) {
    if (value === "work") {
      const intent = pendingNewChat;
      const expected = intent?.session ?? binding.session;
      try {
        await saveRegisteredChatDrafts();
        if (intent && !(await intent.ready)) return false;
        if (request !== modeSwitchRequest) return false;
        // Draft assignment and model configuration can replace the original
        // router location while retaining this same Chat entry. Continue with
        // its newest binding; another entry still cancels the old request.
        binding = currentBindingFor(expected);
        if (!binding) return false;
      } catch { return false; }
    }
    if (value === "chat" && binding.session.pairedChatEntryId) {
      const key = binding.session.pairedChatEntryId, pair = freshPairs.get(key);
      const session = pair?.chat?.session ?? { version: 1, kind: "chat", id: null, entryId: key, fresh: true };
      const state = pair?.chat?.state ?? { chatGptProjectId: null, project: null };
      rememberFreshPair(key, { ...pair, chat: { session, state } });
      binding.navigate("/", { state: withSession(state, session) });
      return true;
    }
    if (value === "work" && (binding.session.fresh === true || binding.session.id == null)) {
      try {
        const key = binding.session.entryId, pair = freshPairs.get(key);
        rememberFreshPair(key, { ...pair, chat: { session: binding.session, state: binding.location.state } });
        if (pair?.work && restoreWorkCheckpoint) {
          if (restoreWorkCheckpoint(pair.work, { chatnpdSession: pair.work.session }) !== true) throw Error("工作草稿暂时无法恢复，当前聊天已保留。");
          return true;
        }
        if (!startFreshWork) throw Error("新工作会话尚未就绪，请回到首页后重试。");
        // F4a allocates a fresh draft controller, so the old Work route and
        // editor stay separate. No activeProject is passed: null would clear
        // and persist an empty selected project (Work home showed "选择项目"
        // after launching into Chat); the remembered project is kept.
        startFreshWork(binding.session);
        return true;
      } catch (error) { reportNavigationFailure(error); return false; }
    }
    if (value === "work" && workCheckpoint) {
      const checkpoint = workCheckpoint;
      // The original cP restores the selected project and its retained route.
      // Save the outgoing Chat first; its editor remains present on failure.
      checkpoint.restoreProject(checkpoint.selectedProject);
      const location = checkpoint.location;
      const state = withSession(location.state, { version: 1, kind: "work", id: null, entryId: entryId() });
      binding.navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { state });
      return true;
    }
    const checkpoint = lastRoutes.get(value), session = { version: 1, kind: value, id: value === "chat" ? checkpoint?.session.id ?? activeLocalChatId() : null, entryId: entryId() };
    // Chat has no project; a Work project in the carried state would make the
    // route resolve back to Work and the toggle appear to do nothing.
    const state = checkpoint?.state ?? (value === "chat" ? { ...binding.location.state, project: null, chatGptProjectId: null } : binding.location.state);
    binding.navigate("/", { state: withSession(state, session) });
    return true;
  }
  try { await saveRegisteredChatDrafts(); if (request !== modeSwitchRequest) return false; mode = value; try { localStorage.setItem(modeKey, mode); } catch {} generation++; publish(); return true; }
  catch { return false; }
}
export async function openLocalChat(id, navigate = routeBinding?.navigate, { focusMessageId, previewRevision, sourceQuote, fresh = false } = {}) {
  if (!validId(id)) throw Error("会话标识无效。");
  if (!nativeEditTransitionAllowed()) return false;
  if (!navigate) throw Error("会话导航尚未就绪，请回到首页后重试。");
  // Reopening the chat already on screen keeps its page; a new entry would
  // remount the surface, reread the transcript and lose scroll position.
  const current = routeBinding?.session;
  if (current?.kind === "chat" && current.id === id && !fresh && focusMessageId == null) return true;
  navigate("/", { state: { chatGptProjectId: null, project: null, sidebarThreadLocationId: "chats", chatnpdSession: { version: 1, kind: "chat", id, entryId: entryId(), ...(fresh ? { fresh: true } : {}),
    ...(typeof focusMessageId === "string" && focusMessageId.length <= 512 ? { focusMessageId,
      ...(Number.isSafeInteger(previewRevision) && previewRevision >= 0 ? { previewRevision } : {}),
      ...(sourceQuote?.sourceMessageId === focusMessageId && typeof sourceQuote.text === "string" && sourceQuote.text.length <= 32768
        && Number.isSafeInteger(sourceQuote.sourceOccurrence) && sourceQuote.sourceOccurrence >= 0 ? { sourceQuote } : {}) } : {}) } } });
  return true;
}
export async function prepareLocalNewChat(options = {}) {
  if (currentMode() !== "chat" || options.codexAppMode === "work" || options.activeProject != null || options.sitePreviewDraft != null || !nativeEditTransitionAllowed()) return false;
  const binding = routeBinding;
  if (!binding) return false;
  const state = newSessionRouteState(options, { chatGptProjectId: null, project: null });
  const session = readChatRouteState({ state });
  finishNewChatNavigation(pendingNewChat);
  let resolve;
  const ready = new Promise(complete => { resolve = complete; });
  const intent = { session, fromEntryId: binding.session.entryId, ready, resolve, settled: false };
  pendingNewChat = intent;
  try {
    const result = binding.navigate("/", { state });
    if (result === false) { finishNewChatNavigation(intent); return false; }
    await result;
    return true;
  } catch (error) { finishNewChatNavigation(intent); throw error; }
}
export function startSidebarNewChat() {
  if (currentMode() !== "chat" || routeBinding?.session.kind !== "chat") return false;
  // The original main sidebar follows its own Work project context. A local
  // Chat's main new-session action follows the mounted Chat route instead.
  void prepareLocalNewChat().catch(reportNavigationFailure);
  return true;
}
export function chatRouteChanges(currentLocation, nextLocation) {
  const current = readChatRouteState(currentLocation), next = readChatRouteState(nextLocation);
  return current?.entryId !== next?.entryId || current?.kind !== next?.kind || currentLocation.pathname !== nextLocation.pathname;
}
