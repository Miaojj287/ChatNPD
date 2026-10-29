import {invalidateLocalDictationCapability} from "./rea-dictation-capability.js";
/** Local dictation settings read device inventory without requesting microphone access. */
let nextStatusId = 0;
function ensureStyles() {
  if (document.querySelector("link[data-chatnpd-local-dictation-style]")) return;
  const link = document.createElement("link"); link.rel = "stylesheet";
  link.href = new URL("./rea-local-dictation-settings.css",import.meta.url).href;
  link.dataset.chatnpdLocalDictationStyle = ""; document.head.append(link);
}
export function mountLocalDictationSettings(host,{bridge,mediaDevices = navigator.mediaDevices} = {}) {
  if (!(host instanceof HTMLElement)) throw Error("本地听写设置容器无效");
  ensureStyles();
  const zh = document.documentElement.lang.toLowerCase().startsWith("zh"), text = (cn,en) => zh ? cn : en;
  const section = document.createElement("section"); section.className = "chatnpd-local-surface"; section.dataset.localDictationSettings = "";
  const title = document.createElement("h2"); title.textContent = text("本地听写","Local dictation");
  const description = document.createElement("p"); description.className = "rea-dictation-description";
  description.textContent = text("在此设备识别语音并插入聊天文字。此设置与账号的双向语音语言独立。","Recognize speech on this device and insert text in chat. This is separate from your account's two-way voice language.");
  const box = document.createElement("div"); box.className = "rea-dictation-box";
  function selectRow(cn,en) {
    const row = document.createElement("label"); row.className = "rea-dictation-language-row";
    const label = document.createElement("span"); label.textContent = text(cn,en);
    const select = document.createElement("select"); select.setAttribute("aria-label",label.textContent); select.disabled = true;
    row.append(label,select); return {row,select};
  }
  const {row:languageRow,select:language} = selectRow("本机识别语言","On-device language");
  const {row:deviceRow,select:device} = selectRow("录音麦克风","Microphone");
  const microphone = document.createElement("p"); microphone.className = "rea-dictation-microphone";
  const status = document.createElement("p"); status.setAttribute("role","status"); status.setAttribute("aria-live","polite");
  status.className = "rea-dictation-status"; status.id = `rea-local-dictation-status-${++nextStatusId}`; status.setAttribute("aria-atomic","true");
  for (const select of [language,device]) select.setAttribute("aria-describedby",status.id);
  const refresh = document.createElement("button"); refresh.type = "button"; refresh.className = "rea-dictation-refresh";
  refresh.setAttribute("aria-describedby",status.id); refresh.textContent = text("刷新设备状态","Refresh device status");
  box.append(languageRow,deviceRow,microphone,status,refresh); section.append(title,description,box); host.append(section);
  let disposed = false, generation = 0, preferences = null, languages = [], devices = [], inventoryAvailable = false, saving = false;
  const current = own => !disposed && own === generation && section.isConnected;
  const setStatus = (message,state="info") => {status.textContent = message; status.dataset.state = state;};
  const busy = value => {section.setAttribute("aria-busy",value ? "true" : "false"); for (const select of [language,device]) select.disabled = value || !preferences; refresh.disabled = value;};
  const error = cause => setStatus(cause?.message || text("无法加载本地听写设置，请刷新后重试。","Could not load local dictation settings. Refresh and try again."),"error");
  function option(select,value,label,disabled=false) {const item = document.createElement("option"); item.value = value; item.textContent = label; item.disabled = disabled; select.append(item);}
  function renderSelections() {
    language.replaceChildren(); device.replaceChildren();
    for (const row of languages) option(language,row.locale,row.name);
    if (preferences && !languages.some(row => row.locale === preferences.locale))
      option(language,preferences.locale,text(`${preferences.locale}（本机识别器暂不可用）`,`${preferences.locale} (on-device recognizer unavailable)`),true);
    if (!preferences && !languages.length) option(language,"",text("语言暂不可用","Languages unavailable"));
    option(device,"",text("跟随语音设置","Follow Voice settings"));
    option(device,"default",text("系统默认麦克风","System default microphone"));
    for (const [index,row] of devices.entries()) option(device,row.deviceId,row.label || text(`麦克风 ${index+1}`,`Microphone ${index+1}`));
    if (preferences?.deviceId && preferences.deviceId !== "default" && !devices.some(row => row.deviceId === preferences.deviceId))
      option(device,preferences.deviceId,text("已保存的麦克风（当前未列出）","Saved microphone (not currently listed)"),true);
    if (preferences) {language.value = preferences.locale; device.value = preferences.deviceId ?? "";}
  }
  async function checkStatus(own) {
    const value = await bridge.status(); if (!current(own)) return;
    if (value.preferences?.revision !== preferences.revision) throw Error(text("本地听写设置已在其它窗口更改，请刷新后重试。","Local dictation settings changed in another window. Refresh and try again."));
    const effective = value.effectiveDeviceId, selected = devices.find(row => row.deviceId === effective);
    const name = effective == null ? text("系统默认麦克风","system default microphone") : selected?.label ||
      (effective === "communications" ? text("系统通讯麦克风","system communications microphone") : text("所选麦克风","selected microphone"));
    const following = value.deviceSelectionSource === "voice-settings";
    microphone.textContent = text(`当前输入：${name}${following ? "（跟随语音设置）" : ""}。只在开始听写时请求录音。`,
      `Current input: ${name}${following ? " (from Voice settings)" : ""}. Audio is requested only when dictation starts.`);
    if (value.deviceSelectionSupported !== true || value.inputMode !== "pcm") {
      setStatus(text("当前运行包尚未接入麦克风选择，请正常重启更新后的应用。","The running app has not connected microphone selection yet. Restart the updated app."),"unavailable");
    } else if (effective != null && effective !== "communications" && (!inventoryAvailable || !selected)) {
      setStatus(text("所选麦克风当前未列出。请连接设备并刷新；首次授权前，设备名称可能不可见。","The selected microphone is not currently listed. Connect it and refresh; device names may be hidden before the first authorization."),"unavailable");
    } else if (value.onDeviceAvailable !== true || value.recognizerAvailable !== true) {
      setStatus(text("此设备暂没有所选语言的可用本机识别器。系统语言资源变化后可刷新。","An on-device recognizer for this language is not currently available. Refresh after system language assets change."),"unavailable");
    } else if (value.authorizationBlocked) {
      setStatus(text("系统已拒绝 ChatNPD 麦克风或听写组件语音识别权限；请在系统设置中检查。","System access to the ChatNPD microphone or dictation helper's speech recognition is blocked. Check System Settings."),"blocked");
    } else if (value.authorizationUnknown || value.authorizationReady !== true && value.authorizationNeeded !== true) {
      setStatus(text("尚未取得系统权限状态，请刷新后重试。","System permission status is not available yet. Refresh and try again."),"unavailable");
    } else if (value.authorizationNeeded) {
      setStatus(text("设备端识别可用；首次实际录音还需要系统授权。此页不会请求授权。","On-device recognition is available. Your first recording needs system authorization; this page does not request it."),"authorization-needed");
    } else setStatus(text("本机识别器与系统权限已就绪；开始听写时核对实际录音设备。","The on-device recognizer and system permissions are ready. The actual input device is checked when dictation starts."),"ready");
  }
  async function load() {
    if (disposed || saving) return;
    const own = ++generation; busy(true); setStatus(text("正在读取本地设置…","Reading local settings…"),"loading");
    let loaded = false;
    try {
      if (!bridge || typeof bridge.preferences !== "function" || typeof bridge.savePreferences !== "function" || typeof bridge.languages !== "function" || typeof bridge.status !== "function")
        throw Error(text("当前运行包尚未接入本地听写设置，请在更新后重启应用。","The running app has not connected local dictation settings yet. Restart after updating."));
      const [saved,supported,inventory] = await Promise.all([bridge.preferences(),bridge.languages(),
        Promise.resolve().then(() => mediaDevices?.enumerateDevices?.()).then(rows => ({rows,available:Array.isArray(rows)}),() => ({rows:[],available:false}))]);
      if (!current(own)) return;
      languages = supported.languages;
      if (!Array.isArray(languages)) throw Error(text("本机识别语言列表无效。","The on-device language list is invalid."));
      const seen = new Set(); devices = (inventory.rows ?? []).filter(row => row.kind === "audioinput" && row.deviceId && row.deviceId !== "default" && !seen.has(row.deviceId) && seen.add(row.deviceId));
      inventoryAvailable = inventory.available; preferences = saved; loaded = true; renderSelections(); await checkStatus(own);
    } catch (cause) {
      if (current(own)) {if (!loaded) {preferences = null; languages = []; devices = []; renderSelections();} error(cause);}
    } finally {if (current(own)) busy(false);}
  }
  async function save() {
    if (disposed || saving || !preferences) return;
    const own = ++generation, previous = preferences; let committed = false; saving = true; busy(true);
    setStatus(text("正在保存到本机…","Saving on this device…"),"saving");
    try {
      const saved = await bridge.savePreferences({revision:preferences.revision,locale:language.value,deviceId:device.value || null});
      void invalidateLocalDictationCapability().catch(()=>{});
      if (!current(own)) return;
      preferences = saved; committed = true; renderSelections(); await checkStatus(own);
    } catch (cause) {
      if (current(own)) {
        if (!committed) {preferences = previous; renderSelections(); error(cause);}
        else setStatus(text("本机设置已保存；设备状态暂未刷新，请点击刷新。", "Local settings were saved. Device status could not refresh; select Refresh device status.") +
          (cause?.message ? ` ${cause.message}` : ""), "unavailable");
      }
    }
    finally {saving = false; if (current(own)) busy(false);}
  }
  language.addEventListener("change",save); device.addEventListener("change",save); refresh.addEventListener("click",load);
  // Device discovery remains a read-only inventory; no permission request or
  // original Voice menu is opened here.
  mediaDevices?.addEventListener?.("devicechange",load); renderSelections(); void load();
  return {dispose() {if (disposed) return; disposed = true; generation++; mediaDevices?.removeEventListener?.("devicechange",load); section.remove();}};
}
