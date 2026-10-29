/** The local vocabulary uses the original dictationDictionary setting. */
let nextId = 0;
function ensureStyles() {
  if (document.querySelector("link[data-chatnpd-dictation-dictionary-style]")) return;
  const link = document.createElement("link");link.rel = "stylesheet";
  link.href = new URL("./rea-local-dictation-dictionary.css",import.meta.url).href;
  link.dataset.chatnpdDictationDictionaryStyle = "";document.head.append(link);
}
export function mountLocalDictationDictionary(host,{bridge} = {}) {
  if (!(host instanceof HTMLElement)) throw Error("本地词典设置容器无效");
  ensureStyles();const zh = document.documentElement.lang.toLowerCase().startsWith("zh"),text=(cn,en)=>zh?cn:en;
  const section = document.createElement("section");section.className="chatnpd-local-surface";section.dataset.localDictationDictionary="";
  const heading=document.createElement("h2");heading.textContent=text("听写词典","Dictation dictionary");
  const description=document.createElement("p");description.textContent=text("用于听写文字清理的专有词、名称、文件路径和代码符号。保留准确的拼写、大小写和标点。","Canonical words, names, file paths and code symbols for transcript cleanup. Keep their exact spelling, casing and punctuation.");
  const note=document.createElement("p");note.className="rea-dictionary-note";
  const entries=document.createElement("div");entries.className="rea-dictionary-entries";
  const actions=document.createElement("div");actions.className="rea-dictionary-actions";
  const add=document.createElement("button");add.type="button";add.textContent=text("添加词条","Add entry");
  const refresh=document.createElement("button");refresh.type="button";refresh.textContent=text("刷新词表","Refresh words");
  const status=document.createElement("p");status.id=`rea-dictionary-status-${++nextId}`;status.setAttribute("role","status");status.setAttribute("aria-live","polite");status.className="rea-dictionary-status";
  for(const button of [add,refresh])button.setAttribute("aria-describedby",status.id);
  actions.append(add,refresh);section.append(heading,description,note,entries,actions,status);host.append(section);
  let disposed=false,generation=0,stored=null,draft=[],busy=false,skipBlur=false;
  const current=own=>!disposed&&own===generation&&section.isConnected;
  function setStatus(message,state="info"){status.textContent=message;status.dataset.state=state;}
  function setBusy(value){busy=value;section.setAttribute("aria-busy",value?"true":"false");add.disabled=value||!stored;refresh.disabled=value;for(const element of entries.querySelectorAll("input,button"))element.disabled=value||element.dataset.dictionaryEmpty==="true";}
  function snapshot(value){
    if(!value||typeof value.revision!=="string"||!Array.isArray(value.words)||!value.words.every(word=>typeof word==="string"))
      throw Error(text("本地词典数据无效，请刷新后重试。","Local dictionary data is invalid. Refresh and try again."));
    return {...value,words:value.words.slice()};
  }
  function rememberedFocus(){
    const active=document.activeElement;
    if(!section.contains(active))return null;
    if(active===add||active===refresh)return {element:active};
    const index=Number(active?.dataset.dictionaryIndex);
    return Number.isInteger(index)?{element:active,index,start:active.selectionStart,end:active.selectionEnd,direction:active.selectionDirection}:null;
  }
  function restoreFocus(remembered){
    if(!remembered||disposed||!section.isConnected)return;
    const active=document.activeElement;
    // A user can leave the settings while the save is pending.
    if(active!==remembered.element&&active!==document.body&&active!==host&&active!==section)return;
    if(remembered.index==null){if(!remembered.element.disabled)remembered.element.focus({preventScroll:true});return;}
    const input=entries.querySelector(`[data-dictionary-index="${Math.min(remembered.index,Math.max(0,draft.length-1))}"]`);
    if(!input||input.disabled)return;
    input.focus({preventScroll:true});
    if(Number.isInteger(remembered.start)&&Number.isInteger(remembered.end))
      input.setSelectionRange(remembered.start,remembered.end,remembered.direction??"none");
  }
  function render() {
    entries.replaceChildren();
    const words=draft.length?draft:[""];
    for(const [index,word]of words.entries()){
      const row=document.createElement("div");row.className="rea-dictionary-entry";
      const input=document.createElement("input");input.type="text";input.value=word;input.dataset.dictionaryIndex=String(index);
      input.setAttribute("aria-label",text(`词典词条 ${index+1}`,`Dictionary entry ${index+1}`));input.setAttribute("aria-describedby",status.id);
      input.placeholder=["Jane Doe","Acme Widget","checkout-form.tsx","useCartState"][index%4];
      input.addEventListener("input",()=>{draft=words.slice();draft[index]=input.value;});
      input.addEventListener("blur",()=>{if(skipBlur){skipBlur=false;return;}queueMicrotask(()=>{if(!disposed&&!busy)void save(draft);});});
      input.addEventListener("keydown",event=>{if(event.key!=="Enter"||event.isComposing||busy)return;event.preventDefault();skipBlur=true;input.blur();void save(draft.length?draft:words,{newEntryAfter:index,failureFocus:index});});
      const remove=document.createElement("button");remove.type="button";remove.textContent=text("移除","Remove");remove.setAttribute("aria-label",text(`移除词条 ${index+1}`,`Remove dictionary entry ${index+1}`));
      remove.dataset.dictionaryEmpty=words.length===1&&!word?"true":"false";remove.disabled=busy||words.length===1&&!word;remove.addEventListener("mousedown",event=>event.preventDefault());
      remove.addEventListener("click",()=>{if(!busy)void save((draft.length?draft:words).filter((_word,position)=>position!==index),{focusIndex:index});});
      row.append(input,remove);entries.append(row);
    }
    const count=stored?.words.length??0,limit=stored?.effectiveLimit??100;
    note.textContent=text(`已保存 ${count} 项；听写清理按顺序使用前 ${limit} 个非空词条。清理依赖当前模型服务。`,`Saved ${count} entries. Transcript cleanup uses the first ${limit} nonempty entries, in order, and needs the configured model service.`);
  }
  async function load() {
    if(disposed||busy)return;const own=++generation,remembered=rememberedFocus();setBusy(true);setStatus(text("正在读取词表…","Reading words…"),"loading");
    try {if(typeof bridge?.dictionary!=="function"||typeof bridge.saveDictionary!=="function")throw Error(text("当前运行包尚未连接本地词典，请正常重启更新后的应用。","The running app has not connected the local dictionary. Restart the updated app."));
      const value=snapshot(await bridge.dictionary());if(!current(own))return;stored=value;draft=value.words.slice();render();setStatus(text("词表已从本机设置读取。","Words loaded from local settings."));
    } catch(cause){if(current(own))setStatus(cause?.message||String(cause),"error");}
    finally {if(current(own)){setBusy(false);restoreFocus(remembered);}}
  }
  async function save(words,{newEntryAfter,appendEmpty=false,focusIndex,failureFocus}={}) {
    if(disposed||busy||!stored)return;
    const requested=words.slice(),canonical=requested.map(word=>word.trim()).filter(Boolean),remembered=rememberedFocus(),originalFocus=document.activeElement;
    const changed=JSON.stringify(canonical)!==JSON.stringify(stored.words),own=++generation;
    let focusAfter=remembered,succeeded=false;
    if(changed){setBusy(true);setStatus(text("正在保存词表…","Saving words…"),"saving");}
    try {
      const value=changed?snapshot(await bridge.saveDictionary({revision:stored.revision,words:requested})):stored;
      if(!current(own))return;stored=value;draft=value.words.slice();
      if(appendEmpty||newEntryAfter!=null){
        const index=appendEmpty?draft.length:requested.slice(0,newEntryAfter+1).filter(word=>word.trim()).length;
        draft.splice(index,0,"");focusAfter={element:remembered?.element??originalFocus,index};
      }else if(focusIndex!=null)focusAfter={element:remembered?.element??originalFocus,index:focusIndex};
      // An unchanged blur needs no replacement of the focused input.
      if(changed||appendEmpty||newEntryAfter!=null||focusIndex!=null)render();
      succeeded=true;
      if(changed||appendEmpty||newEntryAfter!=null||focusIndex!=null)setStatus(text("词表已保存。","Words saved."));
    }
    catch(cause){if(current(own)){setStatus(cause?.message||String(cause),"error");}}
    finally {if(current(own)){setBusy(false);restoreFocus(!succeeded&&failureFocus!=null?{element:remembered?.element??originalFocus,index:failureFocus}:focusAfter);}}
  }
  add.addEventListener("mousedown",event=>event.preventDefault());add.addEventListener("click",()=>{if(busy||!stored)return;void save(draft.length?draft:[""],{appendEmpty:true});});refresh.addEventListener("click",load);
  setBusy(true);busy=false;void load();return {dispose(){if(disposed)return;void save(draft);disposed=true;generation++;section.remove();}};
}
