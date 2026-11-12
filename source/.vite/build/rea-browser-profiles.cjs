"use strict";

// Browser identities are separate from the application's chat/model profile.
// The default identity retains the existing Chromium partition and all data.
const fs = require("node:fs"), path = require("node:path");
const { randomUUID } = require("node:crypto");
const DEFAULT_ID = "default", DEFAULT_PARTITION = "persist:codex-browser-app";
const CHANNEL = "chatnpd:browser-profiles";
const COLORS = Object.freeze(["blue", "teal", "green", "purple", "pink", "orange", "red", "gray"]);
const BROWSER_KINDS = Object.freeze(["embedded"]);
const LEGACY_BROWSER_KINDS=Object.freeze(["embedded","chrome"]);
// New and first-run profiles browse in their own persistent in-app partition.
// Official Chrome is chosen only by the explicit Google account entry
// (chooseGoogleEngine); stored intents of existing profiles are preserved.
const AVATARS = Object.freeze(["initials", "person", "work", "code", "study", "travel"]);
const validId = id => id === DEFAULT_ID || typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const validChromeDirectory = value => typeof value === "string" && /^(?:Default|Profile [0-9]{1,6})$/.test(value);
function navigationURL(value,{embedded=false}={}) {
  if(value==="about:blank")return value;
  if(typeof value!=="string"||!value||value.length>16384||/[\u0000-\u001f\u007f]/.test(value))throw Error("请输入有效的网页地址");
  let url;try{url=new URL(value);}catch{throw Error("请输入完整的网页地址");}
  if(!(embedded?["http:","https:","chrome:","about:"]:["http:","https:"]).includes(url.protocol)||url.username||url.password)throw Error("网址协议或账号信息无效");
  return url.href;
}
function browserContext(input) {
  if (!input || typeof input !== "object") return null;
  const cwd=typeof input.cwd==="string"&&input.cwd.length<=4096&&!/[\u0000-\u001f]/.test(input.cwd)?input.cwd:null;
  if (!cwd || !path.isAbsolute(cwd)) return {key:"general",label:"新网页",cwd:null};
  const host=typeof input.hostId==="string"&&input.hostId.length<=256&&!/[\u0000-\u001f]/.test(input.hostId)?input.hostId:"local";
  return {key:JSON.stringify([host,path.normalize(cwd)]),label:"项目："+path.basename(path.normalize(cwd)),cwd:path.normalize(cwd)};
}
let current = null;
function partitionForProfile(id) {
  if(current)id=current.registry.resolveLocalProfileId(id);
  if (!validId(id)) throw Error("浏览器资料标识无效");
  return id === DEFAULT_ID ? DEFAULT_PARTITION : "persist:chatnpd-browser-profile-" + id;
}
function createRegistry({ file, now = Date.now }) {
  const initial = () => ({ version: 1, unifiedLocalProfilesVersion:1,revision: 0, activeProfileId: DEFAULT_ID, pendingDeletions: [],
    profiles: [{ id: DEFAULT_ID, name: "Default",username:"Default",browserKind:"embedded", color: "blue", avatar: "initials", createdAt: 0, updatedAt: 0 }],
    legacyChromeProfiles:[],legacyProfileCompanions:{},retiredLegacyCompanions:[],legacyTabBindings:{},contextProfiles:{}, tabProfiles: {}, tabSelections:{}, tabNavigations:{}, tabBackends:{}, rememberedTabs: {}, retiredTabs: {} });
  let closed = false, state = null;
  const lastByScope=new Map(),lastByConversation=new Map();
  function validate(value) {
    if (value?.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
        !Array.isArray(value.profiles) || value.profiles.length < 1 || value.profiles.length > 50 ||
        !value.tabProfiles || typeof value.tabProfiles !== "object" || Array.isArray(value.tabProfiles)) throw Error("浏览器资料目录格式无效");
    const ids = new Set();
    for (const row of value.profiles) {
      if (!validId(row.id) || ids.has(row.id) || !(value.unifiedLocalProfilesVersion===1?BROWSER_KINDS:LEGACY_BROWSER_KINDS).includes(row.browserKind ?? "embedded") || row.id === DEFAULT_ID && row.browserKind != null && row.browserKind !== "embedded" || typeof row.name !== "string" || !row.name.trim() || row.name.length > 64 ||
          /[\u0000-\u001f]/.test(row.name) || !COLORS.includes(row.color) || !AVATARS.includes(row.avatar) ||
          !Number.isSafeInteger(row.createdAt) || !Number.isSafeInteger(row.updatedAt) || row.createdAt < 0 || row.updatedAt < row.createdAt) throw Error("浏览器资料记录无效");
      ids.add(row.id);
      if(row.chromeSource!=null&&(!["managed","desktop"].includes(row.chromeSource)||row.browserKind!=="chrome"))throw Error("Chrome资料来源无效");
      if(row.chromeSource==="desktop"&&!validChromeDirectory(row.chromeProfileDirectory))throw Error("桌面Chrome资料标识无效");
      if(row.username!=null&&(typeof row.username!=="string"||!row.username.trim()||row.username.length>64||/[\u0000-\u001f]/.test(row.username)))throw Error("本地资料名称无效");
      if(row.browserEnvironmentIntent!=null) {
        const intent=row.browserEnvironmentIntent;
        if(!intent||typeof intent!=="object"||Array.isArray(intent)||intent.version!==1||intent.kind!=="official-chrome"||intent.purpose!=="ordinary-browsing"||Object.keys(intent).some(key=>!["version","kind","purpose"].includes(key)))throw Error("浏览器资料环境意图无效");
      }
      if(row.browserEngineChoice!=null) {
        const choice=row.browserEngineChoice;
        if(!choice||typeof choice!=="object"||Array.isArray(choice)||choice.version!==1||choice.kind!=="official-chrome"||!["google-account","ordinary-browsing"].includes(choice.purpose)||!validId(choice.choiceId)||choice.choiceId===DEFAULT_ID||!Number.isSafeInteger(choice.requestedAt)||choice.requestedAt<0)throw Error("浏览器账号引擎选择记录无效");
      }
    }
    value.legacyChromeProfiles??=[];value.legacyProfileCompanions??={};value.retiredLegacyCompanions??=[];value.legacyTabBindings??={};
    const legacyIds=new Set();
    if(!Array.isArray(value.legacyChromeProfiles)||value.legacyChromeProfiles.length>500)throw Error("原浏览器资料保留记录无效");
    for(const row of value.legacyChromeProfiles){if(!validId(row.id)||row.id===DEFAULT_ID||legacyIds.has(row.id)||ids.has(row.id)||row.browserKind!=="chrome"||
      typeof row.name!=="string"||row.name.length>64||row.chromeSource!=null&&!["desktop","managed"].includes(row.chromeSource)||row.chromeSource==="desktop"&&!validChromeDirectory(row.chromeProfileDirectory))throw Error("原浏览器资料保留身份无效");legacyIds.add(row.id);}
    if(!Array.isArray(value.retiredLegacyCompanions)||value.retiredLegacyCompanions.some(id=>!validId(id)||id===DEFAULT_ID||ids.has(id)))throw Error("本地关联资料清理记录无效");
    if(!value.legacyProfileCompanions||typeof value.legacyProfileCompanions!=="object"||Array.isArray(value.legacyProfileCompanions)||Object.entries(value.legacyProfileCompanions).some(([old,id])=>
      !legacyIds.has(old)||!validId(id)||id===DEFAULT_ID||!ids.has(id)&&!value.retiredLegacyCompanions.includes(id)))throw Error("本地关联资料映射无效");
    if(new Set(Object.values(value.legacyProfileCompanions)).size!==Object.values(value.legacyProfileCompanions).length||
      value.profiles.some(row=>row.legacyChromeProfileId!=null&&(!legacyIds.has(row.legacyChromeProfileId)||value.legacyProfileCompanions[row.legacyChromeProfileId]!==row.id)))throw Error("原浏览器资料不能共享同一本地关联环境");
    if(!value.legacyTabBindings||typeof value.legacyTabBindings!=="object"||Array.isArray(value.legacyTabBindings)||Object.entries(value.legacyTabBindings).some(([key,row])=>!key||key.length>1024||!legacyIds.has(row?.logicalProfileId)||!validId(row?.physicalProfileId)))throw Error("原标签页资料保留记录无效");
    if (!ids.has(DEFAULT_ID) || !ids.has(value.activeProfileId) || Object.entries(value.tabProfiles).some(([key,id]) =>
        !key || key.length > 1024 || !ids.has(id))) throw Error("浏览器资料归属无效");
    value.pendingDeletions ??= [];
    value.contextProfiles ??= {};
    if(!value.contextProfiles||typeof value.contextProfiles!=="object"||Array.isArray(value.contextProfiles)||Object.entries(value.contextProfiles).some(([key,id])=>key.length>4600||!key||!ids.has(id)))throw Error("项目浏览器资料记录无效");
    value.tabSelections??={...value.tabProfiles};value.tabNavigations??={};
    if(!value.tabSelections||typeof value.tabSelections!=="object"||Array.isArray(value.tabSelections)||Object.entries(value.tabSelections).some(([key,id])=>!key||key.length>1024||!ids.has(id)))throw Error("标签页账号选择记录无效");
    if(!value.tabNavigations||typeof value.tabNavigations!=="object"||Array.isArray(value.tabNavigations)||Object.entries(value.tabNavigations).some(([key,row])=>{
      try{return !key||key.length>1024||!ids.has(row?.profileId)||row?.selectedProfileId!==row?.profileId||value.tabSelections[key]!==row?.profileId||
        navigationURL(row?.url,{embedded:value.profiles.find(profile=>profile.id===row?.profileId)?.browserKind!=="chrome"})!==row.url||typeof row.title!=="string"||row.title.length>512||!["selected","dispatched"].includes(row.status)||!Number.isSafeInteger(row.updatedAt)||row.updatedAt<0;}catch{return true;}
    }))throw Error("标签页网址记录无效");
    value.tabBackends??={};
    if(!value.tabBackends||typeof value.tabBackends!=="object"||Array.isArray(value.tabBackends)||Object.keys(value.tabBackends).length>5000||Object.entries(value.tabBackends).some(([key,row])=>{
      const profile=value.profiles.find(profile=>profile.id===row?.profileId),choice=profile?.browserEngineChoice;
      return !key||key.length>1024||!profile||row?.version!==1||!["embedded","official-chrome"].includes(row?.kind)||
        Object.keys(row).some(name=>!["version","kind","profileId","choiceId"].includes(name))||
        (row.kind==="official-chrome"?choice?.choiceId!==row.choiceId||!validId(row.choiceId)||row.choiceId===DEFAULT_ID:row.choiceId!==null);
    }))throw Error("标签页已提交浏览器环境记录无效");
    if (!Array.isArray(value.pendingDeletions) || value.pendingDeletions.some(id => !validId(id) || id === DEFAULT_ID || ids.has(id))) throw Error("浏览器资料清理记录无效");
    value.rememberedTabs ??= {};
    value.retiredTabs ??= {};
    if (!value.retiredTabs || typeof value.retiredTabs !== "object" || Array.isArray(value.retiredTabs) ||
      Object.entries(value.retiredTabs).some(([key,id]) => !key || key.length>1024 || !validId(id) || id === DEFAULT_ID)) throw Error("浏览器资料标签清理记录无效");
    if (!value.rememberedTabs || typeof value.rememberedTabs !== "object" || Array.isArray(value.rememberedTabs) ||
        Object.entries(value.rememberedTabs).some(([key,row]) => value.tabProfiles[key] !== row?.profileId || !ids.has(row?.profileId) ||
          typeof row?.url !== "string" || row.url.length > 16384 || typeof row.title !== "string" || row.title.length > 512 ||
          !Number.isSafeInteger(row.updatedAt))) throw Error("浏览器资料标签记录无效");
    return value;
  }
  function load() {
    if (closed) throw Error("浏览器资料管理器正在退出");
    if (state) return state;
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return state = initial();
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw Error("浏览器资料目录文件无效");
    const loaded=validate(JSON.parse(fs.readFileSync(file,"utf8")));
    if(loaded.unifiedLocalProfilesVersion===1&&loaded.profiles.find(row=>row.id===DEFAULT_ID)?.name!=="默认")return state=loaded;
    const migrated=structuredClone(loaded),mapping=new Map(),at=now();
    const local=[];
    for(const row of migrated.profiles){
      if(row.browserKind!=="chrome"){
        const systemDefault=row.id===DEFAULT_ID&&row.name==="默认",name=systemDefault?"Default":row.name;
        local.push({...row,name,browserKind:"embedded",username:systemDefault&&(row.username==null||row.username==="默认")?"Default":row.username??name});continue;
      }
      const companion=randomUUID();mapping.set(row.id,companion);migrated.legacyChromeProfiles.push(structuredClone(row));migrated.legacyProfileCompanions[row.id]=companion;
      local.push({id:companion,name:row.name,username:row.name,color:row.color,avatar:row.avatar,browserKind:"embedded",legacyChromeProfileId:row.id,createdAt:at,updatedAt:at});
    }
    migrated.profiles=local;migrated.unifiedLocalProfilesVersion=1;migrated.revision++;
    migrated.activeProfileId=mapping.get(migrated.activeProfileId)??migrated.activeProfileId;
    for(const [key,id]of Object.entries(migrated.contextProfiles))migrated.contextProfiles[key]=mapping.get(id)??id;
    for(const [key,id]of Object.entries(migrated.tabSelections))if(mapping.has(id)){
      const companion=mapping.get(id),physical=migrated.tabProfiles[key];migrated.tabSelections[key]=companion;
      if(physical){migrated.legacyTabBindings[key]={logicalProfileId:id,physicalProfileId:physical,rememberedTab:migrated.rememberedTabs[key]??null};delete migrated.tabProfiles[key];delete migrated.rememberedTabs[key];}
      if(migrated.tabNavigations[key])migrated.tabNavigations[key]={...migrated.tabNavigations[key],profileId:companion,selectedProfileId:companion,status:"selected",updatedAt:at};
    }
    // Re-home metadata only. No browser directory, Cookie, token, key, or
    // original Chrome account preference is read, shared, copied, or deleted.
    save(migrated);return state;
  }
  function save(value) {
    validate(value);
    const content=JSON.stringify(value)+"\n";if(Buffer.byteLength(content,"utf8")>4*1024*1024)throw Error("浏览器资料记录容量已满，原记录保留");
    const dir = path.dirname(file), stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw Error("浏览器资料目录路径无效");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, ".profiles-" + randomUUID() + ".tmp"); let fd;
    try {
      fd = fs.openSync(tmp, "wx", 0o600); fs.writeFileSync(fd, content); fs.fsyncSync(fd); fs.closeSync(fd); fd = null;
      fs.renameSync(tmp, file); state = value;
    } finally { if (fd != null) fs.closeSync(fd); fs.rmSync(tmp, { force: true }); }
  }
  const get = id => { const row = load().profiles.find(row => row.id === id); if (!row) throw Error("浏览器资料已不存在，请刷新后重试"); return { ...row, browserKind:row.browserKind ?? "embedded",...(row.browserEngineChoice?{browserEngineChoice:{...row.browserEngineChoice}}:{}) }; };
  const snapshot = () => { const s = load(); return { revision: s.revision, profiles: s.profiles.map(row => ({ id:row.id,name:row.name,username:row.username??row.name,color:row.color,avatar:row.avatar,
      browserKind:"embedded",profileType:"local",browserEnvironmentIntent:row.browserEnvironmentIntent?{...row.browserEnvironmentIntent}:null,browserEngineChoice:row.browserEngineChoice?{...row.browserEngineChoice}:null,createdAt:row.createdAt,updatedAt:row.updatedAt,isDefault:row.id===DEFAULT_ID,legacyDataPreserved:!!row.legacyChromeProfileId })), activeProfileId: s.activeProfileId,
    tabSelections:{...s.tabSelections},tabNavigations:structuredClone(s.tabNavigations),localProfilesOnly:true,legacyProfilesPreserved:s.legacyChromeProfiles.length,
    retiredTabs: Object.entries(s.retiredTabs).map(([key,profileId])=>{const [conversationId,browserTabId]=JSON.parse(key);return{conversationId,browserTabId,profileId};}) }; };
  function mutate(revision, change) {
    const s = load(); if (revision !== s.revision) throw Error("浏览器资料已更新，请刷新后重试");
    const next = structuredClone(s); change(next); next.revision++; save(next); return snapshot();
  }
  function normalized(input,{automatic=false}={}) {
    let name=typeof input.username==="string"?input.username.trim():typeof input.name==="string"?input.name.trim():"";
    if(!name&&automatic){const names=new Set(load().profiles.map(row=>row.name));let n=1;while(names.has("个人资料 "+n))n++;name="个人资料 "+n;}
    if (!name || name.length > 64 || /[\u0000-\u001f]/.test(name)) throw Error("请输入1至64个字符的资料名称");
    if (!COLORS.includes(input.color ?? "blue") || !AVATARS.includes(input.avatar ?? "initials")) throw Error("请选择有效的颜色和头像");
    return { name,username:name,color: input.color ?? "blue", avatar: input.avatar ?? "initials" };
  }
  const tabKey = route => {
    if (!route || typeof route.conversationId !== "string" || typeof route.browserTabId !== "string" ||
        !route.conversationId || !route.browserTabId || route.conversationId.length > 512 || route.browserTabId.length > 256) return null;
    return JSON.stringify([route.conversationId, route.browserTabId]);
  };
  const selectedContext=context=>{const s=load(),key=context?.key??"general";return s.contextProfiles[key]??(key==="general"?s.activeProfileId:DEFAULT_ID);};
  const selectedTab=route=>{const key=tabKey(route),s=load();return key?(s.tabSelections[key]??s.tabProfiles[key]??null):null;};
  function rememberActive(route,id,{scope="",context}={}) {
    if(typeof scope!=="string"||scope.length>1024)throw Error("标签页窗口归属无效");
    const conversation=JSON.stringify([context?.key??"general",route.conversationId]);
    if(scope)lastByScope.set(scope,id);lastByConversation.set(conversation,id);
    for(const cache of [lastByScope,lastByConversation])while(cache.size>2000)cache.delete(cache.keys().next().value);
  }
  function inheritLogical(route,options={}) {
    const key=tabKey(route);if(!key)throw Error("浏览器标签页归属无效");const s=load();
    if(s.retiredTabs[key])throw Error("该标签页的浏览器资料已删除，请新建标签页");
    if(s.tabSelections[key])return s.tabSelections[key];
    const conversation=JSON.stringify([options.context?.key??"general",route.conversationId]);
    const from=options.fromRoute?selectedTab(options.fromRoute):null;
    const id=s.tabProfiles[key]??from??(options.scope?lastByScope.get(options.scope):lastByConversation.get(conversation))??selectedContext(options.context);
    get(id);save({...s,revision:s.revision+1,tabSelections:{...s.tabSelections,[key]:id}});return id;
  }
  return {
    snapshot, get,
    resolveLocalProfileId(id) {const s=load();if(s.profiles.some(row=>row.id===id))return id;const local=s.legacyProfileCompanions[id];if(local&&s.profiles.some(row=>row.id===local))return local;throw Error("该本地资料已不存在，原浏览器资料仍保留");},
    getLegacyProfile(id) {const row=load().legacyChromeProfiles.find(row=>row.id===id);return row?structuredClone(row):null;},
    legacyImportPlan(id) {const row=get(id),original=row.legacyChromeProfileId&&load().legacyChromeProfiles.find(value=>value.id===row.legacyChromeProfileId);
      return {targetProfileId:id,hasPreservedSource:!!original,sourcePreserved:true,requiresExplicitSourceSelection:true,automaticallyImported:false,
        capabilities:{history:true,cookies:false,passwords:false,googleTokens:false,privateKeys:false,extensionAuthentication:false},entry:"existing-browser-import-dialog",options:{importHistory:true,importExtensions:false}};},
    selected:selectedContext,selectedProfileIdForTab:selectedTab,
    inheritLogicalSelection:inheritLogical,
    markTabActive(route,options={}) {const id=inheritLogical(route,options);rememberActive(route,id,options);return id;},
    tabBackend(route) {const key=tabKey(route),row=key&&load().tabBackends[key];return row?{...row}:null;},
    commitTabBackend(route,{profileId,kind,choiceId=null},{completed=false}={}) {
      if(completed!==true)throw Error("浏览器页面环境尚未实际提交");
      const key=tabKey(route),s=load(),profile=get(profileId);
      if(!key||s.retiredTabs[key]||s.tabProfiles[key]!==profileId||!["embedded","official-chrome"].includes(kind))throw Error("浏览器页面环境归属无效");
      if(kind==="official-chrome"&&profile.browserEngineChoice?.choiceId!==choiceId||kind==="embedded"&&choiceId!==null)throw Error("浏览器页面环境选择已变化");
      const row={version:1,profileId,kind,choiceId};
      if(JSON.stringify(s.tabBackends[key])===JSON.stringify(row))return snapshot();
      save({...s,tabBackends:{...s.tabBackends,[key]:row}});return snapshot();
    },
    restoreTabBackend(route,record) {
      const key=tabKey(route),s=load();if(!key)throw Error("浏览器标签页归属无效");
      const tabBackends={...s.tabBackends};if(record==null)delete tabBackends[key];else tabBackends[key]={...record};
      save({...s,tabBackends});return snapshot();
    },
    tabNavigation(route) {const key=tabKey(route),row=key&&load().tabNavigations[key];return row?{...row}:null;},
    rememberTabNavigation(route,{profileId,url,title="",status="dispatched"}) {
      const profile=get(profileId),key=tabKey(route),href=navigationURL(url,{embedded:profile.browserKind!=="chrome"});if(!key||!["selected","dispatched"].includes(status))throw Error("标签页导航记录无效");
      const s=load();if(s.tabSelections[key]!==profileId)throw Error("该标签页账号已变化，网址未写入另一账号的记录");
      save({...s,revision:s.revision+1,tabNavigations:{...s.tabNavigations,[key]:{profileId,selectedProfileId:profileId,url:href,title:typeof title==="string"?title.slice(0,512):"",status,updatedAt:now()}}});return snapshot();
    },
    select(id,context,revision,options={}) {
      const profile=get(id),key=options.route?tabKey(options.route):null;if(options.route&&!key)throw Error("浏览器标签页归属无效");
      const result=mutate(revision,s=>{if(key){if(s.retiredTabs[key])throw Error("该标签页的浏览器资料已删除，请新建标签页");s.tabSelections[key]=id;
        if(s.tabNavigations[key]){
          let accepted;try{accepted=navigationURL(s.tabNavigations[key].url,{embedded:profile.browserKind!=="chrome"});}catch{}
          if(accepted)s.tabNavigations[key]={...s.tabNavigations[key],profileId:id,selectedProfileId:id,status:"selected",updatedAt:now()};else delete s.tabNavigations[key];
        }
      }else{s.contextProfiles[context?.key??"general"]=id;s.activeProfileId=id;}});
      if(key)rememberActive(options.route,id,{...options,context});return result;
    },
    connectDesktop() {throw Error("请添加本地资料，再在内置浏览器登录；原浏览器资料保留");},
    chooseGoogleEngine(id,revision,{userAction=false}={}) {
      if(userAction!==true)throw Error("请通过Google账号入口选择浏览器连接");
      const row=get(id),previous=row.browserEngineChoice;
      if(previous)return {...snapshot(),engineChoice:{...previous},choiceChanged:false};
      const choice={version:1,kind:"official-chrome",purpose:"google-account",choiceId:randomUUID(),requestedAt:now()};
      const result=mutate(revision,state=>{const target=state.profiles.find(value=>value.id===id);target.browserEngineChoice=choice;target.updatedAt=choice.requestedAt;});
      return {...result,engineChoice:{...choice},choiceChanged:true};
    },
    chooseBrowsingEngine(id,revision,{url}={}) {
      const href=navigationURL(url),row=get(id),previous=row.browserEngineChoice;
      if(href==="about:blank")throw Error("请通过实际网页导航建立浏览环境");
      if(previous)return {...snapshot(),engineChoice:{...previous},choiceChanged:false};
      if(row.browserEnvironmentIntent?.kind!=="official-chrome")throw Error("此资料保留原网页登录环境");
      const choice={version:1,kind:"official-chrome",purpose:"ordinary-browsing",choiceId:randomUUID(),requestedAt:now()};
      const result=mutate(revision,state=>{const target=state.profiles.find(value=>value.id===id);target.browserEngineChoice=choice;target.updatedAt=Math.max(target.updatedAt,choice.requestedAt);});
      return {...result,engineChoice:{...choice},choiceChanged:true};
    },
    create(input={}) {
      const fields = normalized(input,{automatic:true}), id = randomUUID(), at = now(), browserKind="embedded";
      if(input.browserKind!=null&&input.browserKind!=="embedded")throw Error("新资料统一使用内置浏览器");
      const result = mutate(input.revision??load().revision, s => { if (s.profiles.length >= 50) throw Error("最多可维护50套浏览器资料"); s.profiles.push({ id, ...fields, browserKind, createdAt: at, updatedAt: at }); });
      return { ...result, createdProfileId: id };
    },
    update(input) { const row=get(input.id),fields=normalized({username:input.username??input.name??row.username??row.name,color:input.color??row.color,avatar:input.avatar??row.avatar});
      if(input.browserKind!=null&&input.browserKind!==row.browserKind||input.chromeSource!=null||input.chromeProfileDirectory!=null)throw Error("已有资料的浏览器类型和来源不能更换，请新建或连接另一资料");
      return mutate(input.revision, s => {
      const row = s.profiles.find(row => row.id === input.id); Object.assign(row, fields, { updatedAt: Math.max(now(), row.updatedAt) });
    }); },
    activate(id) { get(id); const s = load(); if (s.activeProfileId !== id) save({ ...s, activeProfileId: id, revision: s.revision + 1 }); return snapshot(); },
    remove(input) {
      if (input.id === DEFAULT_ID) throw Error("默认资料包含原有浏览数据，不能删除"); const removed=get(input.id);
      return mutate(input.revision, s => { s.profiles = s.profiles.filter(row => row.id !== input.id);
        s.pendingDeletions.push(input.id);if(removed.legacyChromeProfileId)s.retiredLegacyCompanions.push(input.id);
        if (s.activeProfileId === input.id) s.activeProfileId = DEFAULT_ID;
        for(const [key,id]of Object.entries(s.contextProfiles))if(id===input.id)delete s.contextProfiles[key];
        for(const [key,id]of Object.entries(s.tabSelections))if(id===input.id){delete s.tabSelections[key];delete s.tabNavigations[key];}
        for (const [key,id] of Object.entries(s.tabProfiles)) if (id === input.id) { s.retiredTabs[key]=id; delete s.tabProfiles[key]; delete s.rememberedTabs[key]; }
        for(const [key,row]of Object.entries(s.tabBackends))if(row.profileId===input.id)delete s.tabBackends[key];
        for(const cache of [lastByScope,lastByConversation])for(const [key,id]of cache)if(id===input.id)cache.delete(key);
      });
    },
    bindTab(route,id) { if(get(id).browserKind!=="embedded")throw Error("此资料使用官方Chrome窗口，请从资料菜单打开"); const key = tabKey(route); if (!key) throw Error("浏览器标签页归属无效"); const s = load();
      if (s.retiredTabs[key]) throw Error("该标签页的浏览器资料已删除");
      if (Object.prototype.hasOwnProperty.call(s.tabProfiles,key)) {
        if (s.tabProfiles[key] !== id) throw Error("已打开的标签页属于另一套浏览器资料，请新建标签页"); return id;
      }
      save({ ...s, tabProfiles: { ...s.tabProfiles, [key]: id } }); return id;
    },
    profileIdForTab(route) { const key = tabKey(route); return key && load().tabProfiles[key] || null; },
    unbindTab(route,expectedId) {const key=tabKey(route);if(!key||!validId(expectedId))throw Error("物理标签页解绑归属无效");const s=load(),id=s.tabProfiles[key];if(!id)return false;
      if(id!==expectedId)throw Error("标签页物理资料已变化，不能解绑另一资料");
      const tabProfiles={...s.tabProfiles},rememberedTabs={...s.rememberedTabs};delete tabProfiles[key];delete rememberedTabs[key];save({...s,tabProfiles,rememberedTabs});return true;},
    isRetiredTab(route) { const key=tabKey(route);return !!(key&&load().retiredTabs[key]); },
    rememberTab(route,{url,title = ""}) {
      const key = tabKey(route), s = load(), profileId = key && s.tabProfiles[key]; if (!profileId) return false;
      if (typeof url !== "string" || url.length > 16384 || typeof title !== "string") return false;
      let parsed; try { parsed = new URL(url); } catch { return false; }
      if (!["https:","http:","about:","chrome:"].includes(parsed.protocol) || parsed.username || parsed.password) return false;
      if (s.rememberedTabs[key]?.url === url && s.rememberedTabs[key]?.title === title.slice(0,512)) return true;
      const rememberedTabs = { ...s.rememberedTabs, [key]: { profileId, ...route, url, title: title.slice(0,512), updatedAt: now() } };
      const rows = Object.entries(rememberedTabs).filter(([,row]) => row.profileId === profileId).sort((a,b) => b[1].updatedAt-a[1].updatedAt);
      for (const [oldKey] of rows.slice(100)) delete rememberedTabs[oldKey];
      save({ ...s, rememberedTabs }); return true;
    },
    getRememberedTabs(id) { get(id); return Object.values(load().rememberedTabs).filter(row => row.profileId === id).sort((a,b) => b.updatedAt-a.updatedAt).map(row => ({...row})); },
    forgetTab(route) { const key=tabKey(route), s=load(); if (!key || !s.rememberedTabs[key]) return false;
      const rememberedTabs={...s.rememberedTabs}; delete rememberedTabs[key]; save({...s,rememberedTabs}); return true; },
    pendingDeletions: () => [...load().pendingDeletions],
    finishDeletion(id) { const s = load(); if (s.pendingDeletions.includes(id)) save({ ...s, pendingDeletions: s.pendingDeletions.filter(value => value !== id) }); },
    dispose() { closed = true; state = null;lastByScope.clear();lastByConversation.clear(); }
  };
}
function service() { if (!current) throw Error("浏览器资料管理器尚未就绪"); return current; }
function canonicalProfileId(id) {return service().registry.resolveLocalProfileId(id);}
function getProfile(id) { return service().registry.get(canonicalProfileId(id)); }
function listProfiles() { return service().registry.snapshot(); }
function getActiveProfileId() { return service().registry.snapshot().activeProfileId; }
function checkedRoute(route) {
  if(!route||typeof route.conversationId!=="string"||!route.conversationId||route.conversationId.length>512||typeof route.browserTabId!=="string"||!route.browserTabId||route.browserTabId.length>256)throw Error("浏览器标签页上下文无效");
  return {conversationId:route.conversationId,browserTabId:route.browserTabId};
}
const routeKey=route=>JSON.stringify([route.conversationId,route.browserTabId]);
function selectedWindowRoute(window) {return current?.activeRoutes.get(window)??current?.windowRoutes.get(window)??null;}
function tabContext(window,route) {return (route&&service().routeContexts.get(routeKey(route)))??service().contexts.get(window)??{key:"general",label:"新网页",cwd:null};}
function windowScope(window) {if(!window)return "";const api=service();let scope=api.windowScopes.get(window);if(!scope){scope="window:"+randomUUID();api.windowScopes.set(window,scope);}return scope;}
function selectedProfileIdForTab(route,window) {const r=checkedRoute(route);return service().registry.selectedProfileIdForTab(r)??service().registry.selected(tabContext(window,r));}
function selectedProfileIdForWindow(window) {const route=selectedWindowRoute(window);return route?selectedProfileIdForTab(route,window):service().registry.selected(service().contexts.get(window));}
function inheritLogicalSelection(route,window) {
  const r=checkedRoute(route),api=service(),context=tabContext(window,r),intent=api.selectionIntents.get(routeKey(r));
  api.routeContexts.set(routeKey(r),context);
  return intent?intent.profileId:api.registry.inheritLogicalSelection(r,{scope:windowScope(window),context,fromRoute:selectedWindowRoute(window)});
}
function markTabActive(window,route) {
  const r=checkedRoute(route),api=service(),context=tabContext(window,r);api.activeRoutes.set(window,r);api.routeContexts.set(routeKey(r),context);
  const intent=api.selectionIntents.get(routeKey(r));return intent?intent.profileId:api.registry.markTabActive(r,{scope:windowScope(window),context});
}
function profileIdForSession(session) {
  if (!current || !session) return null;
  const bound = current.sessions.get(session); if (bound) { try { getProfile(bound.id); return bound.id; } catch { return null; } }
  let basename; try { basename = path.basename(session.getStoragePath?.() ?? session.storagePath ?? ""); } catch { return null; }
  if (basename === "codex-browser-app" || basename === "codex-password-manager-settings" || basename === "codex-contact-info-settings") return DEFAULT_ID;
  const manager = basename.match(/^codex-(password-manager-settings|contact-info-settings|site-settings)-([0-9a-f-]{36})$/);
  if (manager && validId(manager[2])) { try { service().registry.get(manager[2]); return manager[2]; } catch { return null; } }
  const match = basename.match(/^chatnpd-browser-profile-([0-9a-f-]{36})(?:-(passwords|addresses))?$/);
  if (!match || !validId(match[1])) return null;
  try { service().registry.get(match[1]); return match[1]; } catch { return null; }
}
function registerProfileSession(session,id,{ kind = "browser" } = {}) {
  id=canonicalProfileId(id);getProfile(id); const previous = service().sessions.get(session);
  if (previous && (previous.id !== id || previous.kind !== kind)) throw Error("浏览器会话归属冲突");
  service().sessions.set(session,{id,kind}); return session;
}
function isBrowserSession(session) {
  if (!current || !session) return false;
  const bound = current.sessions.get(session); if (bound) return bound.kind === "browser" && profileIdForSession(session) != null;
  try { const base = path.basename(session.getStoragePath?.() ?? session.storagePath ?? "");
    return base === "codex-browser-app" || /^chatnpd-browser-profile-[0-9a-f-]{36}$/.test(base) && profileIdForSession(session) != null;
  } catch { return false; }
}
function resolveProfileSession(id) {
  id=canonicalProfileId(id);const s = service().electron.session.fromPartition(partitionForProfile(id), { permissionHandling: "browser", enableBrowserPolicies: true });
  return registerProfileSession(s,id);
}
function dataHomeForSession(session,legacyHome) {
  const id = profileIdForSession(session); if (!id) throw Error("此页面不属于浏览器资料");
  return id === DEFAULT_ID ? legacyHome : path.join(legacyHome,"browser-profiles",id);
}
function bindWindow(window,id,metadata) {id=canonicalProfileId(id);getProfile(id); service().windows.set(window,id); if (metadata?.route) service().windowRoutes.set(window,{...metadata.route}); return id; }
function profileIdForWindow(window) {
  const bound=current?.windows.get(window); if(bound){try{getProfile(bound);return bound;}catch{return null;}}
  const inferred=current?.hooks.profileIdForOwner?.(window); if(inferred){try{getProfile(inferred);return inferred;}catch{return null;}}
  return DEFAULT_ID;
}
function profileWindowRoute(window) { return current?.windowRoutes.get(window) ?? null; }
function profileWindows(id) { getProfile(id); return service().electron.BrowserWindow.getAllWindows().filter(window =>
  !window.isDestroyed() && service().windows.has(window) && service().windows.get(window) === id); }
function profileIdForContents(contents) {
  if (!contents) return null;
  const id = profileIdForSession(contents.session); if (id) return id;
  try {
    if (contents.session !== current?.electron.session.defaultSession) return null;
    const owner = contents.getOwnerBrowserWindow?.() ?? current?.electron.BrowserWindow.fromWebContents(contents);
    return owner && owner.webContents === contents ? profileIdForWindow(owner) : null;
  } catch { return null; }
}
function setActiveProfileId(id) { const result = service().registry.activate(id); service().broadcast(); return result; }
function bindTab(route,id) { return service().registry.bindTab(route,canonicalProfileId(id)); }
function unbindTab(route,id) {return service().registry.unbindTab(route,id);}
function profileIdForTab(route) { return service().registry.profileIdForTab(route); }
function isRetiredTab(route) { return service().registry.isRetiredTab(route); }
function rememberTab(route,value) { return service().registry.rememberTab(route,value); }
function getRememberedTabs(id) { return service().registry.getRememberedTabs(id); }
function forgetTab(route) { return service().registry.forgetTab(route); }
function setRuntimeHooks(hooks) {
  const api=service(); api.hooks = hooks;
  // Coming back to ChatNPD from Chrome's account settings hides that Chrome
  // window again; a pending Google confirmation keeps its window.
  if(!api.returnToAppInstalled&&typeof hooks?.returnToApp==="function"){
    api.returnToAppInstalled=true;
    api.electron.app.on("browser-window-focus",()=>{try{const r=api.hooks.returnToApp?.();r?.catch?.(()=>{});}catch{}});
  }
}
function getRegistryForChromeEngine() {
  const registry=service().registry;
  return Object.freeze({resolveLocalProfileId:id=>registry.resolveLocalProfileId(id),getLegacyProfile:id=>registry.getLegacyProfile(id),get:id=>{
    const row=registry.get(id),choice=row.browserEngineChoice;
    if(choice?.version!==1||choice.kind!=="official-chrome"||!["google-account","ordinary-browsing"].includes(choice.purpose))throw Error("请先通过实际网页导航或Google账号操作建立此资料环境");
    return row;
  }});
}
function chooseGoogleEngine(id,revision,options) {return service().registry.chooseGoogleEngine(canonicalProfileId(id),revision,options);}
function chooseBrowsingEngine(id,revision,options) {return service().registry.chooseBrowsingEngine(canonicalProfileId(id),revision,options);}
function browserEnvironmentIntent(id) {const row=getProfile(id);return row.browserEnvironmentIntent?{...row.browserEnvironmentIntent}:null;}
function browserEngineChoice(id) {const row=getProfile(id);return row.browserEngineChoice?{...row.browserEngineChoice}:null;}

function notifyNativeAccountState() { if (current) current.broadcast(); }
async function navigate({owner:window,route,url,title=""}={}) {
  const api=service(),r=checkedRoute(route);
  if(api.selecting||api.removing)throw Error("正在切换或删除浏览器资料，请稍后导航");
  const id=inheritLogicalSelection(r,window),href=navigationURL(url,{embedded:true});markTabActive(window,r);
  if(profileIdForTab(r)!==id)throw Error("所选本地资料的标签页尚未准备完成，网址未交给其它资料，请稍后重试");
  if(typeof api.hooks.navigateForRoute==="function"){
    const dispatched=await api.hooks.navigateForRoute({owner:window,route:r,profileId:id,url:href});
    if(dispatched?.handled===true){
      const opened=dispatched.opened;
      if(opened?.schema!=="ChatNPDChromeOpened.v1"||opened.backendKind!=="official-chrome"||opened.profileId!==id||opened.route?.conversationId!==r.conversationId||opened.route?.browserTabId!==r.browserTabId||opened.surfacePurpose!=="browse")throw Error("网页导航回执归属无效");
      const remembered=api.registry.rememberTabNavigation(r,{profileId:id,url:href,title,status:"dispatched"});
      return {...remembered,handled:true,opened,selectedProfileId:id,selectedTabProfileId:id,tabRoute:r,url:href,
        selectionChange:{requiresEmbeddedRebuild:false,profileId:id,browserKind:"embedded"}};
    }
  }
  return {...api.registry.snapshot(),handled:false,selectedProfileId:id,selectedTabProfileId:id,tabRoute:r,url:href,
    selectionChange:{requiresEmbeddedRebuild:false,profileId:id,browserKind:"embedded"}};
}
function install(electron,home) {
  if (current) return current;
  const registry = createRegistry({ file: path.join(home,"browser-profiles","profiles.json") });
  const api = { electron, home, registry, contexts:new WeakMap(), routeContexts:new Map(), activeRoutes:new WeakMap(),windowScopes:new WeakMap(),selectionIntents:new Map(),selecting:false,sessions: new WeakMap(), windows: new WeakMap(), windowRoutes: new WeakMap(), hooks: {}, removing: false, opening: new Set(), accountReads:new Map(),
    broadcast() { for (const window of electron.BrowserWindow.getAllWindows()) {
      try {
        const contents=window.webContents;
        if (!window.isDestroyed() && owner({sender:contents,senderFrame:contents.mainFrame})===window) {
          const route=selectedWindowRoute(window),context=tabContext(window,route);
          contents.send(CHANNEL + ":changed",enrichSnapshot(registry.snapshot(),{window,route,context}));
        }
      } catch { /* Closing window or non-application page. */ }
    } }
  }; current = api;
  // A removed Chromium profile may still own native file handles until quit.
  // Clear only retired UUID directories before the first session is created.
  for (const id of registry.pendingDeletions()) {
    if(registry.getLegacyProfile(id))continue;
    const bases = ["chatnpd-browser-profile-" + id,"codex-password-manager-settings-" + id,"codex-contact-info-settings-" + id,"codex-site-settings-" + id];
    try {
      const chromeLock=path.join(home,"browser-profiles",id,"google-chrome","SingletonLock");
      if(fs.lstatSync(chromeLock,{throwIfNoEntry:false}))continue;
      // Stock Electron stores partitions under sessionData; the original
      // Chromium host keeps its partition and service directories in userData.
      // Retire exact UUID names in both layouts before any deleted Session can
      // be constructed. Never touch the retained default browser directory.
      const roots = [
        {root:electron.app.getPath("sessionData"),components:["Partitions"]},
        {root:electron.app.getPath("userData"),components:[]},
        {root:electron.app.getPath("userData"),components:["Default","Partitions"]}
      ];
      const checked = new Set();
      for (const {root,components} of roots) {
        let parent=root, exists=true;
        for (const component of [null,...components]) {
          if(component!=null)parent=path.join(parent,component);
          const info=fs.lstatSync(parent,{throwIfNoEntry:false});
          if(!info){exists=false;break;}
          if(!info.isDirectory()||info.isSymbolicLink())throw Error("待清理浏览器资料根目录无效");
        }
        if(!exists)continue;
        for (const base of bases) {
          const dir=path.join(parent,base);
          if(checked.has(dir))continue;checked.add(dir);
          const info=fs.lstatSync(dir,{throwIfNoEntry:false});
          if(info?.isSymbolicLink()||info&&!info.isDirectory())throw Error("待清理浏览器资料路径无效");
          if(info)fs.rmSync(dir,{recursive:true,force:true});
        }
      }
      const dir = path.join(home,"browser-profiles",id), info = fs.lstatSync(dir,{throwIfNoEntry:false});
      if (info?.isSymbolicLink()) throw Error("待清理浏览器资料路径无效");
      if (info) fs.rmSync(dir,{recursive:true,force:true});
      registry.finishDeletion(id);
    } catch { /* Retain the cleanup marker; never revive the deleted profile. */ }
  }
  function owner(event) {
    const frame = event.senderFrame, contents = event.sender;
    if (!frame || contents.isDestroyed() || contents.session !== electron.session.defaultSession ||
        frame !== contents.mainFrame || frame.parent != null || electron.webContents.fromId(contents.id) !== contents) throw Error("浏览器资料页面已关闭");
    const url = new URL(frame.url);
    if (url.protocol !== "app:" || url.host !== "-" || !["/index.html","/detached-window.html"].includes(url.pathname)) throw Error("此页面不能管理浏览器资料");
    const window = electron.BrowserWindow.fromWebContents(contents);
    if (!window || window.isDestroyed() || window.webContents !== contents) throw Error("浏览器资料窗口已关闭"); return window;
  }
  function cachedAccountState(id) {
    try {
      const state=api.hooks.getAccountState?.(id);
      return state?.schemaVersion===1 && state.contractId==="chromium-settings-people-156" && state.profileId===id ? state : null;
    } catch { return null; }
  }
  function cachedOfficialChromeAccountState(id) {
    try {
      // Hook must return the source 98af service's pure snapshot after Root's
      // current native owner/engine check. Never return controlPresentation.
      const state=api.hooks.getOfficialChromeAccountState?.(id);
      if(state?.schema!=="ChatNPDOfficialChromeAccountState.v1" || state.source!=="official-chrome-runtime" || state.profileId!==id)return null;
      if(state.available===true && (!Number.isSafeInteger(state.engineGeneration) || state.engineGeneration<1 ||
        !/^[0-9a-f]{64}$/.test(state.nativeProfileOwnerKey??"") || !/^Chrome\/\d+(?:\.\d+){1,4}$/.test(state.actualBrowserVersion??"")))return null;
      return state;
    }catch{return null;}
  }
  function enrichSnapshot(snapshot,{window,route,context}) {
    const rows=snapshot.profiles.map(row=>{
      const nativeAccountState=cachedAccountState(row.id),officialChromeAccountState=cachedOfficialChromeAccountState(row.id);
      let googleEntry=null;try{const entry=api.hooks.getGoogleEntry?.(row.id,{owner:window,route});
        if(entry?.schema==="ChatNPDGoogleEntry.v1"&&["embedded","official-chrome"].includes(entry.entryBackendKind)&&typeof entry.entryAvailable==="boolean")googleEntry=entry;
      }catch{}
      const selectedState=googleEntry?.entryBackendKind==="official-chrome"?officialChromeAccountState:nativeAccountState;
      return {...row,browserKind:"embedded",profileType:"local",username:row.username??row.name,nativeAccountState,officialChromeAccountState,googleEntry,
        googleAccount:selectedState?.account??{state:"unknown"},googleSync:selectedState?.sync??{available:false,state:"unknown"}};
    });
    const selected=route?selectedProfileIdForTab(route,window):registry.selected(context),physical=route?profileIdForTab(route):null;
    const selectedRow=rows.find(row=>row.id===selected),selectedAccount=selectedRow?.googleEntry?.entryBackendKind==="official-chrome"?selectedRow.officialChromeAccountState:selectedRow?.nativeAccountState;
    let officialChromePage=null;try{const state=route&&api.hooks.officialChromePage?.(window,route);
      if(state?.backendKind==="official-chrome"&&state.profileId===selected&&state.route?.conversationId===route.conversationId&&state.route?.browserTabId===route.browserTabId&&["page","account-control"].includes(state.role)&&["browse","people","sync","signin"].includes(state.surfacePurpose))officialChromePage=state;
    }catch{}
    return {...snapshot,profiles:rows,capabilities:{localProfiles:true,
      googleBrowserAccount:{entryAvailable:selectedRow?.googleEntry?.entryAvailable??typeof api.hooks.signIn==="function",state:selectedAccount?.native?.state??selectedAccount?.account?.state??"unknown"},
      googleCloudSync:{available:["on","enabled"].includes(selectedAccount?.sync?.state),state:selectedAccount?.sync?.state??"unknown",
        dataTransferVerified:selectedAccount?.sync?.dataTransferVerified??null},externalBrowser:false},windowProfileId:profileIdForWindow(window),
      selectedProfileId:selected,selectedTabProfileId:route?selected:null,selectedTabProfileKind:route?getProfile(selected).browserKind:null,
      selectedTabBackendKind:route?(api.hooks.tabBackendKind?.(window,route)??"embedded"):null,
      selectedTabEngineChoice:route?browserEngineChoice(selected):null,officialChromePage,
      contextProfileId:registry.selected(context),contextLabel:context.label,contextKey:context.key,tabRoute:route?{...route}:null,
      tabNavigation:route?registry.tabNavigation(route):null,currentPageAvailable:!!api.hooks.currentPageURL?.(window,route),
      tabProfileId:physical,physicalTabProfileId:physical,colors:COLORS,avatars:AVATARS};
  }
  function currentAccountTarget(window) {
    const active=selectedWindowRoute(window),route=active?checkedRoute(active):null,context=tabContext(window,route);
    const profileId=route?selectedProfileIdForTab(route,window):registry.selected(context);
    getProfile(profileId);
    return {profileId,owner:window,route,context,revision:registry.snapshot().revision};
  }
  function assertCurrentAccountTarget(event,window,target) {
    if (current!==api || owner(event)!==window) throw Error("账号状态所属页面已关闭");
    const active=currentAccountTarget(window);
    if (active.profileId!==target.profileId || active.context.key!==target.context.key ||
        (active.route?routeKey(active.route):null)!==(target.route?routeKey(target.route):null) || active.revision!==target.revision)
      throw Error("读取账号状态时当前资料已变化，请重新打开菜单");
  }
  function readSelectedAccountInBackground(event,window) {
    if (typeof api.hooks.readAccount!=="function" || api.removing || api.selecting || api.opening.size) return;
    const target=currentAccountTarget(window),id=target.profileId;
    if (api.accountReads.has(id)) return;
    const task=Promise.resolve().then(()=>{
      assertCurrentAccountTarget(event,window,target);
      return api.hooks.readAccount({profileId:id,owner:window,route:target.route,force:false});
    }).catch(()=>{}).finally(()=>{if(api.accountReads.get(id)===task)api.accountReads.delete(id);});
    api.accountReads.set(id,task);
    // The native integration notifies actual cache changes. Do not broadcast
    // cached reads here: refresh -> list -> cache -> broadcast would loop.
  }
  async function selectProfile(window,id,context,revision,route) {
    id=canonicalProfileId(id);
    getProfile(id);if(revision!==registry.snapshot().revision)throw Error("浏览器资料已更新，请刷新后重试");
    if(!route)return registry.select(id,context,revision);
    if(api.selecting||api.opening.size)throw Error("浏览器资料正在切换或导航，请稍候");
    if(typeof api.hooks.prepareTabProfile!=="function")throw Error("标签页账号切换服务尚未就绪，请稍后重试");
    const r=checkedRoute(route),key=routeKey(r);let committed=false,prepared;
    api.selecting=true;api.selectionIntents.set(key,{profileId:id});
    try {
      prepared=await api.hooks.prepareTabProfile({owner:window,route:r,profileId:id});
      // Native initialization of another Tab may add a logical row meanwhile.
      // Merge that current state; user configuration mutations are serialized.
      let result=registry.select(id,context,registry.snapshot().revision,{route:r,scope:windowScope(window)});committed=true;
      if(!registry.tabNavigation(r)&&typeof prepared?.url==="string"){
        let url;try{url=navigationURL(prepared.url,{embedded:getProfile(id).browserKind!=="chrome"});}catch{}
        if(url){try{result=registry.rememberTabNavigation(r,{profileId:id,url,status:"selected"});}catch{result={...registry.snapshot(),navigationWarning:"账号选择已保存，当前网址记录暂未保存"};}}
      }
      return {...result,tabRoute:r,selectionChange:{profileId:id,browserKind:getProfile(id).browserKind,requiresEmbeddedRebuild:prepared?.requiresEmbeddedRebuild===true,requiresBrowserSurfaceRebuild:prepared?.requiresBrowserSurfaceRebuild===true,destinationBackendKind:prepared?.destinationBackendKind??"embedded",
        ...(typeof prepared?.url==="string"?{url:prepared.url}:{}),status:prepared?.status??"selected"}};
    }finally{
      try{await api.hooks.completeTabProfile?.({owner:window,route:r,profileId:id,committed});}
      finally{api.selectionIntents.delete(key);api.selecting=false;}
    }
  }
  electron.ipcMain.handle(CHANNEL,async(event,request) => {
    const window = owner(event); if (!request || typeof request !== "object") throw Error("浏览器资料操作无效");
    const op = request.op ?? request.type; let result;
    if(op === "nativeDescriptors")return require("./rea-browser-native-descriptors.cjs").inspectNativeBrowserDescriptors();
    const explicitRoute=request.route||request.browserTabId?checkedRoute(request.route??request):null;
    let route=explicitRoute??selectedWindowRoute(window);
    let context=tabContext(window,route);
    let responseWindow=window;
    async function enrich(snapshot) { return enrichSnapshot(snapshot,{window:responseWindow,route,context}); }
    if (op==="accountStatus" || op==="accountInitialization" || op==="accountRegistry" || op==="accountGuestProbe") {
      if (api.removing || api.selecting || api.opening.size) throw Error("正在切换或打开浏览器资料，请稍后读取账号状态");
      // The IPC sender owns the current target. id/WebContents fields in a
      // renderer request never choose the native Profile read by these ops.
      const target=currentAccountTarget(window);
      route=target.route;context=target.context;
      const hook=op==="accountStatus"?api.hooks.readAccount:op==="accountRegistry"?api.hooks.accountRegistry:op==="accountGuestProbe"?api.hooks.accountGuestProbe:api.hooks.accountInitialization;
      if (typeof hook!=="function") throw Error("原生浏览器账号服务尚未就绪");
      const options={profileId:target.profileId,owner:window,route:target.route,...(op==="accountStatus"?{force:true}:{})};
      const value=await Reflect.apply(hook,api.hooks,[options]);
      assertCurrentAccountTarget(event,window,target);
      if (value?.profileId!=null && value.profileId!==target.profileId) throw Error("原生账号响应的资料归属不符");
      return await enrich({...registry.snapshot(),[op==="accountStatus"?"accountState":op==="accountRegistry"?"accountRegistry":op==="accountGuestProbe"?"accountGuestProbe":"accountInitialization"]:value});
    }
    if(op==="setContext"){
      const next=browserContext(request.context);if(!next)throw Error("浏览器项目上下文无效");
      const previous=api.contexts.get(window);api.contexts.set(window,next);
      context=next;
      if(previous?.key!==next.key){api.activeRoutes.delete(window);route=explicitRoute;api.broadcast();}return await enrich(registry.snapshot());
    }
    if (op === "list") return await enrich(registry.snapshot());
    if(op==="listDesktopProfiles")return {available:false,profiles:[],reason:"请添加本地资料，所有网页在内置浏览器打开；原浏览器资料保留"};
    if(op==="markTabActive") {if(!explicitRoute)throw Error("缺少当前标签页归属");markTabActive(window,explicitRoute);api.broadcast();return await enrich(registry.snapshot());}
    if(op==="navigate") {if(!explicitRoute)throw Error("缺少当前标签页归属");return await enrich(await navigate({owner:window,route:explicitRoute,url:request.url,title:request.title}));}
    if (api.removing) throw Error("正在删除浏览器资料，请稍后重试");
    if(api.selecting)throw Error("正在切换标签页账号，请稍候");
    if(op==="connectDesktopProfile")throw Error("请直接添加本地资料，再在内置浏览器登录；原浏览器资料保留");
    else if(op==="legacyImportPlan")return registry.legacyImportPlan(canonicalProfileId(request.id));
    else if(op==="select")result=await selectProfile(window,request.id,context,request.revision,explicitRoute);
    else if (op === "create") {
      result = registry.create(request);
    }
    else if (op === "update") result = registry.update({...request,id:canonicalProfileId(request.id)});
    else if (["switch","open","signIn","openSync"].includes(op)) {
      const id=canonicalProfileId(request.id??(route?selectedProfileIdForTab(route,window):registry.selected(context))),profile=getProfile(id);
      const accountAction=op==="signIn"||op==="openSync";
      if(accountAction?typeof api.hooks.signIn!=="function":typeof api.hooks.open!=="function")
        throw Error(accountAction?"原生浏览器登录入口尚未就绪，请稍后重试":"浏览器资料窗口尚未就绪，请稍后重试");
      if (api.opening.has(id)) throw Error("该浏览器资料正在打开，请稍候");
      api.opening.add(id);
      try {
        if(op==="switch"){
          api.opening.delete(id);await selectProfile(window,id,context,request.revision??registry.snapshot().revision,explicitRoute);api.opening.add(id);
        }
        let opened;
        if(accountAction){
          const target=currentAccountTarget(window);
          if(target.profileId!==id || (explicitRoute && (!target.route || routeKey(explicitRoute)!==routeKey(target.route))))
            throw Error("请先切换此标签页的本地资料，再登录Google");
          route=target.route;context=target.context;
          assertCurrentAccountTarget(event,window,target);
          opened=await api.hooks.signIn({profileId:id,owner:window,route:target.route,userAction:true});
          if(opened?.profileId!=null&&opened.profileId!==id)throw Error("原生登录响应的资料归属不符");
          if(opened?.schema==="ChatNPDChromeOpened.v1"&&opened.backendKind==="official-chrome"&&opened.route){
            if(typeof api.hooks.getChromeOpenedContext!=="function")throw Error("账号页面真实窗口归属尚未连接");
            const actual=api.hooks.getChromeOpenedContext(opened,window);
            responseWindow=actual.window;route=checkedRoute(actual.route);context=actual.context;
          }
          // Keep the original native action receipt in opened. A void action
          // or accepted navigation is never converted to account success.
        }else{
          const url=request.useCurrentPage===true?api.hooks.currentPageURL?.(window,request.route):request.url;
          if(request.useCurrentPage===true&&!url)throw Error("当前没有可打开的网页，请先输入网页地址");
          opened=await api.hooks.open({profileId:id,owner:window,url,newWindow:request.useCurrentPage===true});
        }
        result = { ...registry.snapshot(), opened };
      } finally { api.opening.delete(id); }
    } else if (op === "remove") {
      if (request.id === DEFAULT_ID) throw Error("默认资料不能删除");
      if (api.opening.size) throw Error("有浏览器资料窗口正在打开，请稍后再删除");
      const profile = getProfile(request.id);request={...request,id:profile.id};
      if (typeof api.hooks.remove!=="function")throw Error("浏览器资料删除服务尚未就绪");
      api.removing = true;
      try {
      const answer = await electron.dialog.showMessageBox(window,{ type: "warning", title:"删除本地浏览器资料", message:`删除“${profile.name}”的本地资料？`,
        detail:"此本地资料的网页、网站登录状态和已保存资料将移除；其它本地资料、聊天、项目及保留的原浏览器资料不会删除。", buttons: ["取消","删除资料"], defaultId: 0, cancelId: 0, noLink: true });
      if (answer.response !== 1) return { ...registry.snapshot(), cancelled: true };
      if (window.isDestroyed()) throw Error("窗口已关闭，未删除资料");
      if (request.revision !== registry.snapshot().revision) throw Error("资料已更新，请刷新后重试");
      await api.hooks.remove({ profileId: request.id, owner: window });
      result = registry.remove(request);
      } finally { api.removing = false; }
    } else throw Error("浏览器资料操作无效");
    api.broadcast(); return await enrich(result);
  });
  require("./rea-native-lifetime.cjs").ownCleanup(() => { electron.ipcMain.removeHandler(CHANNEL); api.accountReads.clear(); api.hooks.dispose?.(); registry.dispose(); if (current === api) current = null; });
  return api;
}
module.exports = {getRegistryForChromeEngine,chooseGoogleEngine,chooseBrowsingEngine,browserEnvironmentIntent,browserEngineChoice, install, createRegistry, DEFAULT_ID, DEFAULT_PARTITION, CHANNEL, COLORS, AVATARS, BROWSER_KINDS, partitionForProfile,
  selectedProfileIdForTab,inheritLogicalSelection,markTabActive,selectedWindowRoute,navigate,unbindTab,canonicalProfileId,
  getProfile, listProfiles, getActiveProfileId, selectedProfileIdForWindow, setActiveProfileId, profileIdForSession, isBrowserSession,
  registerProfileSession, resolveProfileSession, dataHomeForSession, bindWindow, profileIdForWindow,
  profileIdForContents, profileWindows, profileWindowRoute, bindTab, profileIdForTab, isRetiredTab, rememberTab, getRememberedTabs, forgetTab, setRuntimeHooks, notifyNativeAccountState };
