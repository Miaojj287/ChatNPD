"use strict";
const { ipcRenderer } = require("electron");
if (process.isMainFrame && /^https?:$/.test(location.protocol) && isSecureContext) {
  const CHANNEL = "chatnpd:browser:password-lifecycle", zh = navigator.language.toLowerCase().startsWith("zh");
  const text = (cn, en) => zh ? cn : en;
  let generation = 0, target = null, shell = null, pending = false, armed = null;
  const descriptor = e => {
    const tokens = (e.getAttribute("autocomplete") ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.at(-1) === "webauthn") tokens.pop();
    return { token: tokens.at(-1) ?? "", prefix: tokens.slice(0, -1).join(" ") };
  };
  function usable(e) {
    if (!(e instanceof HTMLInputElement) || !e.isConnected || e.disabled || e.readOnly || e.closest("[inert]") ||
        descriptor(e).token === "off" || e.form?.getAttribute("autocomplete")?.trim().toLowerCase() === "off") return false;
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden";
  }
  function formOrigin(form) {
    const action = form?.action || location.href;
    try { return new URL(action).origin === location.origin ? action : null; } catch { return null; }
  }
  function newPassword(e) {
    if (!usable(e) || e.type !== "password" || descriptor(e).token !== "new-password") return null;
    const form = e.form, prefix = descriptor(e).prefix, root = form ?? document, action = formOrigin(form);
    if (!action) return null;
    const fields = [...root.querySelectorAll('input[type="password"]')].filter(f => f.form === form && usable(f) &&
      descriptor(f).token === "new-password" && descriptor(f).prefix === prefix);
    if (!fields.includes(e) || fields.length > 2 || fields.some(f => f.value)) return null;
    const max = Math.min(20, ...fields.map(f => f.maxLength >= 0 ? f.maxLength : 128));
    const min = Math.max(12, ...fields.map(f => f.minLength >= 0 ? f.minLength : 0));
    if (max < min) return null;
    return { e, fields, form, action, prefix, url: location.href, length: max };
  }
  function valid() {
    const next = target && newPassword(target.e);
    return next && target.url === next.url && target.action === next.action && target.form === next.form &&
      target.fields.length === next.fields.length && target.fields.every((f,n) => f === next.fields[n]);
  }
  function close() { generation++; target = null; shell?.remove(); shell = null; pending = false; }
  function position() {
    if (!valid()) { close(); return; }
    const r = target.e.getBoundingClientRect(), width = Math.min(260, innerWidth - 16);
    shell.style.width = width + "px"; shell.style.left = Math.max(8,Math.min(innerWidth-width-8,r.right-width)) + "px";
    shell.style.top = Math.max(8,Math.min(innerHeight-shell.offsetHeight-8,r.bottom+4)) + "px";
  }
  function show(e) {
    const next = newPassword(e); if (!next) { close(); return; }
    if (target?.e === e && valid()) return;
    close(); target = next;
    shell = document.createElement("div");shell.id = "chatnpd-password-generate";
    Object.assign(shell.style,{position:"fixed",zIndex:"2147483647",font:"13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif",padding:"6px",background:"white",color:"#222",border:"1px solid #d6d6d6",borderRadius:"10px",boxShadow:"0 4px 20px #0003"});
    const button = document.createElement("button");button.type="button";button.textContent=text("生成安全密码","Generate a strong password");
    Object.assign(button.style,{font:"inherit",width:"100%",border:"0",background:"transparent",color:"inherit",padding:"8px",cursor:"pointer",borderRadius:"6px"});
    button.addEventListener("click",async event=>{
      if(!event.isTrusted || pending || !valid())return;
      event.preventDefault();event.stopPropagation();pending=true;button.disabled=true;
      const chosen=target,own=++generation;
      try{
        const result=await ipcRenderer.invoke(CHANNEL,{type:"generate",url:chosen.url,formAction:chosen.action,length:chosen.length});
        if(own!==generation || !valid() || document.hidden || result.origin!==location.origin || result.url!==chosen.url)return;
        const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;
        // Assign both registration/confirmation values before page input
        // callbacks can re-render a form; never follow replaced field objects.
        for(const field of chosen.fields)set.call(field,result.password);
        result.password="";
        for(const field of chosen.fields){
          if(location.href!==chosen.url || !field.isConnected || formOrigin(field.form)!==chosen.action)break;
          field.dispatchEvent(new Event("input",{bubbles:true}));
          if(location.href===chosen.url && field.isConnected)field.dispatchEvent(new Event("change",{bubbles:true}));
        }
        close();
      }catch{if(own===generation && shell){button.textContent=text("无法生成，请重新选择","Could not generate. Select again.");button.disabled=false;pending=false}}
    });
    shell.append(button);document.documentElement.append(shell);position();
  }
  function submittedCredential(form) {
    const action = formOrigin(form);if(!action || form.getAttribute("autocomplete")?.trim().toLowerCase()==="off")return null;
    const fields=[...form.querySelectorAll("input")].filter(f=>f.form===form && usable(f));
    const passwords=fields.filter(f=>f.type==="password" && !["off","one-time-code"].includes(descriptor(f).token));
    const fresh=passwords.filter(f=>descriptor(f).token==="new-password");
    const selected=fresh.length?fresh:passwords.filter(f=>["","on","current-password"].includes(descriptor(f).token));
    if(!selected.length || selected.length>2 || !fresh.length && selected.length!==1 || selected.some(f=>!f.value || f.value!==selected[0].value || descriptor(f).prefix!==descriptor(selected[0]).prefix))return null;
    const prefix=descriptor(selected[0]).prefix;
    let usernames=fields.filter(f=>["text","email"].includes(f.type) && descriptor(f).token==="username" && descriptor(f).prefix===prefix);
    if(!usernames.length)usernames=fields.filter(f=>["text","email"].includes(f.type) && ["","on","email"].includes(descriptor(f).token));
    if(usernames.length>1)return null;
    return {type:"submitted",url:location.href,formAction:action,username:usernames[0]?.value??"",password:selected[0].value};
  }
  document.addEventListener("click",event=>{
    if(!event.isTrusted)return;
    const submit=event.target.closest?.('button,input[type="submit"],input[type="image"]');
    if(submit?.form && ["submit","image"].includes(submit.type) && !submit.disabled)armed={form:submit.form,at:Date.now()};
  },true);
  document.addEventListener("keydown",event=>{
    if(event.isTrusted && event.key==="Enter" && event.target instanceof HTMLInputElement && event.target.form)armed={form:event.target.form,at:Date.now()};
    if(event.key==="Escape" && shell){event.stopPropagation();close()}
  },true);
  document.addEventListener("submit",event=>{
    if(!event.isTrusted || event.target!==armed?.form || Date.now()-armed.at>2000)return;
    armed=null;close();const request=submittedCredential(event.target);if(!request)return;
    ipcRenderer.invoke(CHANNEL,request).catch(()=>{});request.password="";
  },true);
  document.addEventListener("focusin",event=>{if(event.isTrusted && !shell?.contains(event.target))show(event.target)},true);
  document.addEventListener("pointerdown",event=>{if(event.isTrusted && shell && event.target!==target?.e && !shell.contains(event.target))close()},true);
  document.addEventListener("input",event=>{if(event.isTrusted && target?.fields.includes(event.target))close()},true);
  window.addEventListener("scroll",()=>{if(shell)position()},true);window.addEventListener("resize",()=>{if(shell)position()});
  window.addEventListener("pagehide",()=>{armed=null;close()});window.addEventListener("blur",close);
  document.addEventListener("visibilitychange",()=>{if(document.hidden){armed=null;close()}});
}
