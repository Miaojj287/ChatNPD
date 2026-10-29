"use strict";

/** Own each transcription until its helper actually closes. */
const path = require("node:path");
const fs = require("node:fs");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createInterface } = require("node:readline");
const { randomUUID } = require("node:crypto");
const { ownCleanup } = require("./rea-native-lifetime.cjs");
const { audioFormat, audioPacket } = require("./rea-dictation-pcm.cjs");
const { createHistory } = require("./rea-dictation-history.cjs");
const run = promisify(execFile);

function trusted(event) {
  const frame = event.senderFrame;
  let url;
  try { url = new URL(frame?.url); } catch {}
  if (!frame || frame !== event.sender.mainFrame || url?.protocol !== "app:" ||
      url.host !== "-" || url.pathname !== "/index.html") {
    throw Error("仅允许本地客户端主页面使用语音输入");
  }
}
function locale(value) {
  if (typeof value === "string" && value.length > 0 && value.length <= 96) {
    try { return Intl.getCanonicalLocales(value.replaceAll("_", "-"))[0]; } catch {}
  }
  throw Error("本机听写语言标识无效");
}
function deviceId(value) {
  if (value == null) return null;
  if (typeof value === "string" && value.length > 0 && value.length <= 512 && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)) return value;
  throw Error("本机听写设备标识无效");
}
function captureDeviceId(value) { const id = deviceId(value); return id === "default" ? null : id; }
function createPreferences({ file, defaultLocale = "zh-CN", validateSelection = async () => {} }) {
  locale(defaultLocale);
  let queue = Promise.resolve();
  const defaults = () => ({ version: 1, revision: 0, locale: defaultLocale, deviceId: null });
  function read() {
    if (!fs.existsSync(file)) return defaults();
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error("本地听写设置文件无效");
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0) throw Error("本地听写设置无效");
    return { version: 1, revision: value.revision, locale: locale(value.locale), deviceId: deviceId(value.deviceId) };
  }
  function save(request) {
    const next = queue.then(async () => {
      if (!request || typeof request !== "object") throw Error("本地听写设置无效");
      const current = read();
      if (request.revision !== current.revision) throw Error("本地听写设置已在其它窗口更改，请刷新后重试");
      const value = { version: 1, revision: current.revision + 1, locale: locale(request.locale), deviceId: deviceId(request.deviceId) };
      await validateSelection(value);
      if (JSON.stringify(read()) !== JSON.stringify(current)) throw Error("本地听写设置已在其它窗口更改，请刷新后重试");
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = path.join(path.dirname(file), ".rea-dictation-" + randomUUID() + ".tmp");
      let fd;
      try {
        fd = fs.openSync(temporary, "wx", 0o600); fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); fs.closeSync(fd); fd = null;
        fs.renameSync(temporary, file);
      } finally { if (fd != null) fs.closeSync(fd); fs.rmSync(temporary, { force: true }); }
      return value;
    });
    queue = next.catch(() => {}); return next;
  }
  return { read, save };
}
function recordingId(value) {
  if (value == null) return randomUUID();
  if (typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) return value;
  throw Error("语音录音标识无效");
}
function statusFromLine(line) {
  const value = JSON.parse(line);
  if (!value || typeof value !== "object" || typeof value.type !== "string") throw Error("语音组件响应无效");
  return value;
}

function createController({ launch, readStatus, onCompleted = () => {}, startupMs = 65000, finishMs = 12000, terminateMs = 1000 }) {
  let active = null;
  let closing = false;
  const alive = record => !record.done && record.child.exitCode == null && record.child.signalCode == null;
  function timer(callback, delay) { const value = setTimeout(callback, delay); value.unref?.(); return value; }
  function publish(record, value) {
    if (active !== record || closing || record.cancelled || record.owner.isDestroyed()) return;
    record.owner.send("rea:dictation:event", { ...value, requestId: record.id });
  }
  function command(record, value) {
    if (!alive(record) || record.child.stdin.destroyed || record.child.stdin.writableEnded) return;
    record.child.stdin.write(value + "\n", error => { if (error && alive(record)) terminate(record); });
  }
  function terminate(record) {
    if (!alive(record)) return;
    record.child.kill("SIGTERM");
    if (!record.killTimer) record.killTimer = timer(() => {
      if (alive(record)) record.child.kill("SIGKILL");
    }, terminateMs);
  }
  function cancelRecord(record) {
    if (record.cancelled || record.done) return;
    record.cancelled = true;
    record.finishReady(Error("听写已取消"));
    command(record, "cancel");
    record.cancelTimer = timer(() => terminate(record), terminateMs);
  }
  function complete(record, code, signal) {
    if (record.done) return;
    if (!record.cancelled && !record.result)
      record.result = {type:"error",message:"本机识别组件提前结束，请重新开始听写"};
    record.done = true;
    for (const name of ["readyTimer", "finishTimer", "cancelTimer", "killTimer"]) clearTimeout(record[name]);
    record.reader.close();
    record.owner.removeListener("destroyed", record.ownerClosed);
    record.owner.removeListener("render-process-gone", record.ownerClosed);
    record.owner.removeListener("did-start-navigation", record.navigation);
    record.finishReady(Error(record.result?.message || "语音权限或录音启动失败"));
    const result = record.cancelled ? { type: "canceled", text: "" } :
      { ...record.result, text: record.result?.type === "final" ? record.result.text : "" };
    // A terminal stdout line is only a pending result. Keep the recording
    // owner until close, then deliver the same result to the event and stop.
    onCompleted(record.owner, { ...result, requestId:record.id, exitCode:code, signal });
    publish(record, { ...result, exitCode: code, signal });
    if (active === record) active = null;
    record.resolveDone({ ...result, requestId: record.id, exitCode: code, signal });
  }
  async function start(owner, selectedLocale, requestId, selectedDeviceId = null, inputOptions = null) {
    if (closing) throw Error("应用正在退出，无法开始录音");
    if (owner.isDestroyed()) throw Error("语音输入窗口已关闭");
    if (active) throw Error("已有录音进行中");
    deviceId(selectedDeviceId);
    const format = inputOptions == null ? null : audioFormat(inputOptions);
    if (format == null && captureDeviceId(selectedDeviceId) != null) throw Error("所选设备需要通过设备音频输入接口启动听写");
    const id = recordingId(requestId);
    const child = launch(locale(selectedLocale), format);
    const record = { child, owner, id, ready: false, readySettled: false, done: false,
      cancelled: false, result: null, finishing: null, format, audioSequence:0, ending:false };
    active = record;
    record.completed = new Promise(resolve => { record.resolveDone = resolve; });
    const ready = new Promise((resolve, reject) => {
      record.finishReady = error => {
        if (record.readySettled) return;
        record.readySettled = true;
        clearTimeout(record.readyTimer);
        if (error) reject(error);
        else resolve({ recording: true, locale: selectedLocale, requestId: id, inputMode:format?.inputMode??"system-default", sampleRate:format?.sampleRate, deviceId:captureDeviceId(selectedDeviceId) });
      };
      record.readyTimer = timer(() => {
        record.finishReady(Error("等待麦克风或语音权限超时"));
        cancelRecord(record);
      }, startupMs);
    });
    record.ownerClosed = () => cancelRecord(record);
    record.navigation = (event, _url, isInPlace, isMainFrame) => {
      const main = typeof event?.isMainFrame === "boolean" ? event.isMainFrame : isMainFrame;
      const same = typeof event?.isSameDocument === "boolean" ? event.isSameDocument : isInPlace;
      if (main === true && same === false) cancelRecord(record);
    };
    owner.once("destroyed", record.ownerClosed);
    owner.once("render-process-gone", record.ownerClosed);
    owner.on("did-start-navigation", record.navigation);
    record.reader = createInterface({ input: child.stdout });
    record.reader.on("line", line => {
      let message;
      try { message = statusFromLine(line); } catch { return; }
      if (record.done || record.cancelled || closing) return;
      if (message.type === "ready" && !record.ready) {
        if (format && (message.inputMode !== "pcm" || message.sampleRate !== format.sampleRate || message.channels !== 1)) {
          record.finishReady(Error("本机识别组件返回了其它音频输入格式")); cancelRecord(record); return;
        }
        record.ready = true;
        record.finishReady();
      }
      if (["partial", "final", "error", "canceled", "stop-requested"].includes(message.type)) {
        if (typeof message.text === "string") message.text = message.text.slice(0, 16000);
        if (["final","error","canceled"].includes(message.type)) record.result = message;
        else if (!record.result) publish(record, message);
      }
    });
    child.stdin.on("error", () => { if (alive(record)) terminate(record); });
    child.stderr.on("data", () => {});
    child.on("error", error => {
      record.finishReady(error);
      if (child.pid == null) complete(record, null, null);
      else terminate(record);
    });
    child.on("close", (code, signal) => complete(record, code, signal));
    try { return await ready; }
    catch (error) { cancelRecord(record); throw error; }
  }
  function finish(owner, operation, requestId) {
    const record = active;
    if (!record || record.owner !== owner || requestId != null && record.id !== requestId) throw Error("没有属于此窗口或会话的录音");
    record.ending = true;
    if (operation === "cancel") cancelRecord(record);
    if (record.finishing) return record.finishing;
    record.finishing = new Promise((resolve, reject) => {
      record.finishTimer = timer(() => {
        const error = Error("语音识别结束超时");
        record.finishError = error;
        cancelRecord(record);
      }, finishMs);
      record.completed.then(result => {
        clearTimeout(record.finishTimer);
        if (record.finishError) reject(record.finishError); else resolve(result);
      });
    });
    if (operation === "stop") command(record, "stop");
    return record.finishing;
  }
  function dispose() {
    if (closing) return;
    closing = true;
    if (active) { cancelRecord(active); terminate(active); }
  }
  function pushAudio(owner, value) {
    const record = active;
    if (!record || record.owner !== owner || record.id !== value?.requestId || !record.ready || record.cancelled || record.ending || record.format?.inputMode !== "pcm" || !alive(record))
      return Promise.reject(Error("没有属于此窗口或会话的设备音频输入"));
    let packet;
    try { packet = audioPacket(value, record.audioSequence); } catch (error) { return Promise.reject(error); }
    record.audioSequence++;
    return new Promise((resolve,reject) => {
      record.child.stdin.write(packet, error => {
        if (error) { if (alive(record)) terminate(record); reject(error); }
        else resolve({sequence:value.sequence});
      });
    });
  }
  return { start, finish, pushAudio, dispose, isBusy: () => active != null || closing, status: async (options) => ({ ...await readStatus(options), recording: active != null }) };
}

function install(electron, { getMicrophoneInputDeviceId = () => null, getHistoryService = () => null, defaultLocale = "zh-CN" } = {}) {
  const helper = path.join(process.resourcesPath, "native/REA Local Dictation.app/Contents/MacOS/REA Local Dictation");
  const env = { HOME: process.env.HOME || "", PATH: "/usr/bin:/bin" };
  let lastCatalog = null;
  async function nativeStatus(selectedLocale) {
    const { stdout } = await run(helper, ["--status", locale(selectedLocale)], { timeout:5000, maxBuffer:65536, env });
    const value = statusFromLine(stdout.trim());
    if (value.type !== "status") throw Error("语音组件状态无效");
    return value;
  }
  const preferences = createPreferences({ file: path.join(electron.app.getPath("userData"), "rea-dictation-preferences.json"), defaultLocale,
    validateSelection: async selected => {
      const value = await nativeStatus(selected.locale);
      if (value.onDeviceAvailable !== true) throw Error("此语言在当前设备没有可用的本机识别器");
    } });
  const starting = new Map();
  const audioBatches = new Map();
  const history = createHistory({getService:getHistoryService});
  const controller = createController({
    launch: (selected, format) => spawn(helper, format ? ["--stream", selected, String(format.sampleRate)] : ["--record", selected],
      { env, stdio: ["pipe", "pipe", "pipe"] }),
    readStatus: selected => nativeStatus(selected?.locale ?? preferences.read().locale),
    onCompleted: (owner,result) => {
      const batch=audioBatches.get(result.requestId);
      if(batch?.owner===owner)batch.result=result;
      history.nativeFinished(owner,result);
    },
  });
  function forget(request) {
    if (starting.get(request.id) === request) starting.delete(request.id);
    clearTimeout(request.timer);
    request.owner.removeListener("destroyed", request.ownerGone);
    request.owner.removeListener("render-process-gone", request.ownerGone);
    request.owner.removeListener("did-start-navigation", request.navigation);
  }
  function cancelPreparation(request) {
    request.cancelled = true; forget(request);
    if(audioBatches.get(request.id)===request) {
      if(request.launched && !request.result)void controller.finish(request.owner,"cancel",request.id).catch(()=>{});
      audioBatches.delete(request.id);
    }
  }
  async function selection() {
    const selected = preferences.read(), configuredDeviceId = deviceId(await getMicrophoneInputDeviceId());
    return { ...selected, configuredDeviceId,
      effectiveDeviceId:captureDeviceId(selected.deviceId == null ? configuredDeviceId : selected.deviceId),
      selectionSource:selected.deviceId == null ? "voice-settings" : selected.deviceId === "default" ? "local-default" : "local-device" };
  }
  function microphoneAuthorization() {
    const value = electron.systemPreferences?.getMediaAccessStatus?.("microphone") ?? "unknown";
    return { "not-determined":"notDetermined", granted:"authorized", denied:"denied", restricted:"restricted" }[value] ?? "unknown";
  }
  ownCleanup(() => { for (const request of new Set([...starting.values(),...audioBatches.values()])) cancelPreparation(request); controller.dispose(); history.dispose(); });
  electron.ipcMain.handle("rea:dictation:preferences", event => { trusted(event); return preferences.read(); });
  electron.ipcMain.handle("rea:dictation:save-preferences", async (event, request) => {
    trusted(event); const result = await preferences.save(request); trusted(event); return result;
  });
  electron.ipcMain.handle("rea:dictation:languages", async event => {
    trusted(event);
    const { stdout } = await run(helper,["--catalog",preferences.read().locale],{timeout:5000,maxBuffer:262144,env});
    const value = statusFromLine(stdout.trim()); trusted(event);
    if (value.type !== "catalog" || !Array.isArray(value.languages) || value.requiresOnDeviceRecognition !== true || !value.inputModes?.includes("pcm"))
      throw Error("当前本机识别组件尚未接入动态语种和设备音频，请正常重启更新后的应用");
    const seen = new Set();
    const languages = value.languages.filter(row => row?.onDeviceAvailable === true).map(row => ({locale:locale(row.locale),nativeLocale:row.nativeLocale,
      name:typeof row.name === "string" ? row.name : row.locale,onDeviceAvailable:true,recognizerAvailable:row.recognizerAvailable === true}))
      .filter(row => !seen.has(row.locale) && seen.add(row.locale));
    lastCatalog = languages;
    return { languages, deviceSelectionSupported:true, deviceIdNamespace:"chromium-media-device",
      requiresOnDeviceRecognition:true, inputMode:"pcm", realtimeVoiceSupported:false };
  });
  electron.ipcMain.handle("rea:dictation:status", async event => {
    trusted(event);
    const selected = await selection(); trusted(event);
    const status = await controller.status(selected); trusted(event);
    const microphone = microphoneAuthorization(), permissions = [status.speechAuthorization,microphone];
    const authorizationBlocked = permissions.some(value => ["denied","restricted"].includes(value));
    const authorizationNeeded = permissions.some(value => value === "notDetermined");
    const authorizationUnknown = permissions.some(value => !["authorized","denied","restricted","notDetermined"].includes(value));
    const authorizationReady = permissions.every(value => value === "authorized");
    return { ...status, recording:status.recording || audioBatches.size>0,waitingForAudio:[...audioBatches.values()].some(request=>!request.launched),nativeDefaultMicrophoneAuthorization:status.microphoneAuthorization,microphoneAuthorization:microphone,
      microphonePermissionOwner:"ChatNPD",speechPermissionOwner:"REA Local Dictation",preferences:{version:selected.version,revision:selected.revision,locale:selected.locale,deviceId:selected.deviceId},
      deviceSelectionSupported:true,effectiveDeviceId:selected.effectiveDeviceId,configuredDeviceId:selected.configuredDeviceId,
      deviceSelectionSource:selected.selectionSource,configuredMicrophoneIsDefault:selected.effectiveDeviceId == null,
      microphoneSelectionError:null,deviceIdNamespace:"chromium-media-device",deviceRouteValidation:"at-explicit-capture",
      authorizationBlocked,authorizationNeeded,authorizationUnknown,authorizationReady,
      supportedLocales:lastCatalog?.map(row=>row.locale)??(status.onDeviceAvailable === true?[selected.locale]:[]),
      localDictationAvailable:status.onDeviceAvailable === true && status.recognizerAvailable === true && !authorizationBlocked && !authorizationUnknown,
      inputMode:"pcm",historyAvailable:history.available(),realtimeVoiceSupported:false };
  });
  electron.ipcMain.handle("rea:dictation:prepare", async (event, options) => {
    trusted(event);
    const id = recordingId(options?.requestId);
    if (starting.size || audioBatches.size || controller.isBusy()) throw Error("已有听写正在进行或等待音频");
    const request = { id,owner:event.sender,cancelled:false,launched:false,starting:false,selection:null };
    request.ownerGone = () => cancelPreparation(request);
    request.navigation = (first,_url,inPlace,mainFrame) => {
      const main = typeof first?.isMainFrame === "boolean" ? first.isMainFrame : mainFrame;
      const same = typeof first?.isSameDocument === "boolean" ? first.isSameDocument : inPlace;
      if (main === true && same === false) cancelPreparation(request);
    };
    request.owner.once("destroyed",request.ownerGone); request.owner.on("did-start-navigation",request.navigation);
    request.timer = setTimeout(()=>cancelPreparation(request),180000); request.timer.unref?.();
    starting.set(id, request);
    try {
      const selected = await selection(), status = await nativeStatus(selected.locale); trusted(event);
      if (request.cancelled || starting.get(id) !== request) throw Error("听写已取消");
      if (status.onDeviceAvailable !== true || !status.inputModes?.includes("pcm")) throw Error("所选语言或本机音频组件尚未就绪");
      request.selection = selected;
      return {requestId:id,locale:selected.locale,deviceId:selected.effectiveDeviceId,selectionSource:selected.selectionSource,
        inputMode:"pcm",historyAvailable:history.available(),requiresOnDeviceRecognition:true};
    } catch (error) { cancelPreparation(request); throw error; }
  });
  electron.ipcMain.handle("rea:dictation:start", async (event, options) => {
    trusted(event);
    const id = recordingId(options?.requestId), request = starting.get(id);
    if (!request || request.owner !== event.sender || request.cancelled || !request.selection || request.starting)
      throw Error("没有属于此窗口或会话的待启动设备录音");
    request.starting = true;
    try {
      const format = audioFormat(options), selected = await selection(); trusted(event);
      if (request.cancelled || starting.get(id) !== request) throw Error("听写已取消");
      if (JSON.stringify(selected) !== JSON.stringify(request.selection)) throw Error("听写语言或设备设置已更改，请重新开始");
      if (selected.effectiveDeviceId != null && !["default","communications"].includes(selected.effectiveDeviceId) && options.sourceDeviceId !== selected.effectiveDeviceId)
        throw Error("实际录音设备与所选设备不一致");
      request.launched = true;
      history.begin(event.sender,id,selected.locale);
      try {
        const result = await controller.start(event.sender,selected.locale,id,selected.effectiveDeviceId,format);
        history.ready(event.sender,id);return result;
      } catch(error) {history.abandon(event.sender,id);throw error;}
    } finally { forget(request); }
  });
  electron.ipcMain.handle("rea:dictation:push-audio", (event,value) => { trusted(event);
    if(history.peekRetryResult(event.sender,value?.requestId)?.type==="final"){audioPacket(value,value.sequence);return {sequence:value.sequence};}
    return controller.pushAudio(event.sender,value); });
  electron.ipcMain.handle("rea:dictation:append-history",(event,value)=>{trusted(event);return history.append(event.sender,value);});
  electron.ipcMain.handle("rea:dictation:finalize-history",(event,value)=>{trusted(event);return history.finalize(event.sender,value);});
  electron.ipcMain.handle("rea:dictation:prepare-history-retry",async(event,value)=>{
    trusted(event);if(starting.size || audioBatches.size || controller.isBusy())throw Error("已有听写正在进行，请先结束后重试录音");
    return history.prepareRetry(event.sender,value);
  });
  electron.ipcMain.handle("rea:dictation:start-history-retry",async(event,value)=>{
    trusted(event);const id=recordingId(value?.requestId),retry=history.takeRetry(event.sender,id);
    try{const format=audioFormat(value),selected=locale(retry.locale),status=await nativeStatus(selected);trusted(event);
      if(event.sender.isDestroyed()||!history.hasRetry(event.sender,id))throw Error("录音重试已取消");
      if(status.onDeviceAvailable!==true||!status.inputModes?.includes("pcm"))throw Error("该录音语言的本机识别器暂不可用");
      if(starting.size || audioBatches.size || controller.isBusy())throw Error("已有听写正在进行，请先结束后重试录音");
      retry.launched=true;return await controller.start(event.sender,selected,id,null,format);
    }catch(error){history.discardRetry(event.sender,id);throw error;}
  });
  electron.ipcMain.handle("rea:dictation:finish-history-retry",async(event,value)=>{
    trusted(event);const id=recordingId(value?.requestId),result=history.peekRetryResult(event.sender,id)??await controller.finish(event.sender,"stop",id);trusted(event);
    if(result.type!=="final"){history.discardRetry(event.sender,id);throw Error(result.message||"未识别到保存录音中的语音");}
    return history.finishRetry(event.sender,id);
  });

  for (const operation of ["stop", "cancel"]) electron.ipcMain.handle("rea:dictation:" + operation, async (event, options) => {
    trusted(event);
    if(operation === "cancel" && history.cancelRetry(event.sender,options?.requestId))return {type:"canceled",text:"",requestId:options.requestId};
    const pending = starting.get(options?.requestId);
    if (pending?.owner === event.sender && !pending.launched) {
      cancelPreparation(pending);
      return { type: "canceled", text: "", requestId: options.requestId };
    }
    const result=await controller.finish(event.sender, operation, options?.requestId);
    if(operation==="cancel")history.discardRetry(event.sender,options?.requestId);
    return result;
  });
  // Original global/in-app capture reserves this same engine before asking for
  // its microphone. No helper recording or permission request happens here.
  async function prepareAudio(owner, options) {
    const id=recordingId(options?.requestId);
    if(owner.isDestroyed())throw Error("语音输入窗口已关闭");
    if(starting.size || audioBatches.size || controller.isBusy())throw Error("已有听写正在进行或等待音频");
    const request={id,owner,cancelled:false,launched:false,starting:false,selection:null,result:null,audioSequence:0,kind:"audio-batch"};
    request.ownerGone=()=>cancelPreparation(request);
    request.navigation=(first,_url,inPlace,mainFrame)=>{
      const main=typeof first?.isMainFrame==="boolean"?first.isMainFrame:mainFrame;
      const same=typeof first?.isSameDocument==="boolean"?first.isSameDocument:inPlace;
      if(main===true && same===false)cancelPreparation(request);
    };
    owner.once("destroyed",request.ownerGone);owner.once("render-process-gone",request.ownerGone);owner.on("did-start-navigation",request.navigation);
    starting.set(id,request);audioBatches.set(id,request);
    try {
      const configured=await selection(),selected=options?.locale==null?configured:{...configured,locale:locale(options.locale)},status=await nativeStatus(selected.locale);
      if(request.cancelled || audioBatches.get(id)!==request || owner.isDestroyed())throw Error("听写已取消");
      if([status.speechAuthorization,microphoneAuthorization()].some(value=>["denied","restricted"].includes(value)))
        throw Error("语音识别或麦克风权限被系统阻止，请在系统设置中恢复后再听写");
      if(status.onDeviceAvailable!==true || !status.inputModes?.includes("pcm"))throw Error("所选语言或本机音频组件尚未就绪");
      request.selection=selected;
      return {requestId:id,locale:selected.locale,deviceId:selected.effectiveDeviceId,inputMode:"pcm",requiresOnDeviceRecognition:true};
    } catch(error) {cancelPreparation(request);throw error;}
  }
  function audioRequest(owner,value) {
    const id=recordingId(value?.requestId),request=audioBatches.get(id);
    if(!request || request.owner!==owner || request.cancelled || owner.isDestroyed())throw Error("没有属于此窗口或会话的听写音频");
    return request;
  }
  async function startAudio(owner,value) {
    const request=audioRequest(owner,value);
    if(!request.selection || request.starting || request.launched)throw Error("此音频已启动识别或尚未准备完成");
    request.starting=true;
    try {
      const format=audioFormat(value),selected=request.selection;
      request.launched=true;
      return await controller.start(owner,selected.locale,request.id,null,format);
    } catch(error) {cancelPreparation(request);throw error;}
    finally {if(starting.get(request.id)===request)starting.delete(request.id);}
  }
  async function pushAudioBatch(owner,value) {
    const request=audioRequest(owner,value);
    if(!request.launched)throw Error("听写音频尚未启动识别");
    // A helper may emit its terminal result before all encoded audio is fed.
    // Keep ownership until finish, validate late packets and discard them.
    audioPacket(value,request.audioSequence);request.audioSequence++;
    if(request.result)return {sequence:value.sequence};
    return controller.pushAudio(owner,value);
  }
  async function finishAudio(owner,value) {
    const request=audioRequest(owner,value);
    if(!request.launched)throw Error("听写音频尚未启动识别");
    try {return request.result ?? await controller.finish(owner,"stop",request.id);}
    finally {forget(request);owner.removeListener("render-process-gone",request.ownerGone);if(audioBatches.get(request.id)===request)audioBatches.delete(request.id);}
  }
  async function cancelAudio(owner,value) {
    const id=recordingId(value?.requestId),request=audioBatches.get(id);
    if(!request)return {type:"canceled",text:"",requestId:id};
    if(request.owner!==owner)throw Error("听写音频不属于此窗口");
    let result=request.result;
    if(request.launched && !result)result=await controller.finish(owner,"cancel",id);
    cancelPreparation(request);owner.removeListener("render-process-gone",request.ownerGone);
    return {type:"canceled",text:"",requestId:id};
  }
  async function audioStatus() {
    const selected=await selection();
    let status=null,nativeExecutable=false,nativeStatusAvailable=false,statusError=null;
    if(process.platform==="darwin") {
      try {
        if(!fs.statSync(helper).isFile())throw Error("本机识别组件不是有效执行文件");
        fs.accessSync(helper,fs.constants.X_OK);nativeExecutable=true;
        status=await nativeStatus(selected.locale);nativeStatusAvailable=true;
      } catch(error) {statusError=error instanceof Error?error.message:String(error);}
    }
    const microphone=microphoneAuthorization(),speech=status?.speechAuthorization??"unknown";
    const permissions=[speech,microphone],authorizationBlocked=permissions.some(value=>["denied","restricted"].includes(value)),
      authorizationUnknown=permissions.some(value=>!["authorized","denied","restricted","notDetermined"].includes(value));
    return {busy:starting.size>0 || audioBatches.size>0 || controller.isBusy(),locale:selected.locale,deviceId:selected.effectiveDeviceId,
      localAudioAvailable:process.platform==="darwin" && nativeExecutable && nativeStatusAvailable && status?.onDeviceAvailable===true &&
        status?.recognizerAvailable===true && status?.inputModes?.includes("pcm")===true && !authorizationBlocked && !authorizationUnknown,
      nativeExecutable,nativeStatusAvailable,onDeviceAvailable:status?.onDeviceAvailable===true,recognizerAvailable:status?.recognizerAvailable===true,
      microphoneAuthorization:microphone,speechAuthorization:speech,authorizationBlocked,authorizationUnknown,
      authorizationNeeded:permissions.some(value=>value==="notDetermined"),authorizationReady:permissions.every(value=>value==="authorized"),
      inputMode:"pcm",realtimeVoiceSupported:false,statusError};
  }
  return {trusted,prepareAudio,startAudio,pushAudio:pushAudioBatch,finishAudio,cancelAudio,
    selection,audioStatus,isBusy:()=>starting.size>0 || audioBatches.size>0 || controller.isBusy()};

}

module.exports = { install, createController, createPreferences, locale, deviceId, captureDeviceId };
