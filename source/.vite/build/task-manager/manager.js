"use strict";
const byId=id=>document.getElementById(id), tbody=byId("tasks"), selection=new Map();
let tasks=[],visible=[],group="tabs",sort="cpu",direction=-1,anchor=null,pending=false,closed=false,reading=false;
const symbols={
  page:'<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c-4 4-4 10 0 14m0-14c4 4 4 10 0 14"/></svg>',
  extension:'<svg viewBox="0 0 20 20"><path d="M3 8h4V5a3 3 0 0 1 6 0v3h4v5h-3a3 3 0 0 1-6 0H3Z"/></svg>',
  app:'<svg viewBox="0 0 20 20"><rect x="3" y="3" width="14" height="14" rx="4"/><path d="m7 7-2 3 2 3m6-6 2 3-2 3"/></svg>',
  process:'<svg viewBox="0 0 20 20"><rect x="3" y="4" width="14" height="12" rx="1"/><path d="M7 4v12M3 8h14M3 12h14"/></svg>',
};
function formatted(value,type){if(value==null)return "–";if(type==="memory")return new Intl.NumberFormat("zh-CN",{maximumFractionDigits:0}).format(value)+" K";if(type==="cpu")return value.toFixed(1);if(type==="network")return new Intl.NumberFormat("zh-CN",{maximumFractionDigits:0}).format(value)+" B/s";return String(value)}
function selectedTasks(){return visible.filter(t=>selection.get(t.id)===t.token)}
function updateSelection(){for(const row of tbody.rows){const t=visible.find(t=>t.id===row.dataset.id);row.setAttribute("aria-selected",String(t!=null&&selection.get(t.id)===t.token))}const chosen=selectedTasks();byId("end").disabled=pending||!chosen.length||chosen.some(t=>!t.canEnd)}
function select(task,event){
  if(event.shiftKey&&anchor){const a=visible.findIndex(t=>t.id===anchor),b=visible.findIndex(t=>t.id===task.id);if(a>=0){if(!event.metaKey&&!event.ctrlKey)selection.clear();for(const t of visible.slice(Math.min(a,b),Math.max(a,b)+1))selection.set(t.id,t.token)}}
  else if(event.metaKey||event.ctrlKey){if(selection.get(task.id)===task.token)selection.delete(task.id);else selection.set(task.id,task.token);anchor=task.id}
  else{selection.clear();selection.set(task.id,task.token);anchor=task.id}
  updateSelection();
}
function render(){
  const search=byId("search").value.toLocaleLowerCase(),focus=document.activeElement?.closest("tr[data-id]")?.dataset.id;
  visible=tasks.filter(t=>(group==="all"||t.group===group)&&(!search||(t.label+" "+t.pid).toLocaleLowerCase().includes(search))).sort((a,b)=>{
    if(sort==="label")return direction*a.label.localeCompare(b.label,"zh-CN");
    if(a[sort]==null&&b[sort]!=null)return 1;if(b[sort]==null&&a[sort]!=null)return -1;
    return direction*((a[sort]??0)-(b[sort]??0))||a.label.localeCompare(b.label,"zh-CN");
  });
  for(const [id,token] of selection)if(!tasks.some(t=>t.id===id&&t.token===token))selection.delete(id);
  if(!selection.size&&visible.length){selection.set(visible[0].id,visible[0].token);anchor=visible[0].id}
  const old=new Map([...tbody.rows].map(r=>[r.dataset.id,r]));
  for(const task of visible){let row=old.get(task.id);old.delete(task.id);if(!row){row=document.createElement("tr");row.dataset.id=task.id;row.setAttribute("role","row");row.tabIndex=-1;for(let n=0;n<5;n++)row.append(document.createElement("td"));const label=document.createElement("div");label.className="task-label";const icon=document.createElement("span"),name=document.createElement("span");icon.className="task-icon";icon.setAttribute("aria-hidden","true");label.append(icon,name);row.cells[0].append(label);
      row.onclick=event=>{const t=visible.find(t=>t.id===row.dataset.id);if(t)select(t,event)};
      row.ondblclick=()=>{const t=visible.find(t=>t.id===row.dataset.id);if(t)window.taskManager.request({type:"activate",task:{id:t.id,token:t.token}}).catch(showError)};
      row.onkeydown=event=>{if(event.isComposing||event.defaultPrevented)return;const index=visible.findIndex(t=>t.id===row.dataset.id);if(["ArrowUp","ArrowDown","Home","End"].includes(event.key)){event.preventDefault();const next=event.key==="Home"?0:event.key==="End"?visible.length-1:Math.max(0,Math.min(visible.length-1,index+(event.key==="ArrowDown"?1:-1)));select(visible[next],event);tbody.querySelector(`tr[data-id="${visible[next].id}"]`)?.focus()}else if(event.key==="Enter"){event.preventDefault();window.taskManager.request({type:"activate",task:{id:visible[index].id,token:visible[index].token}}).catch(showError)}};
    }
    row.classList.toggle("unresponsive",task.unresponsive===true);const icon=row.cells[0].querySelector(".task-icon");if(icon.dataset.kind!==task.icon){icon.innerHTML=symbols[task.icon]??symbols.process;icon.dataset.kind=task.icon}row.cells[0].querySelector(".task-label>span:last-child").textContent=task.label;
    row.title=task.label+(task.sharedProcess>1?`（${task.sharedProcess} 项任务共用此进程）`:"");
    for(const [index,key] of [[1,"memory"],[2,"cpu"],[3,"network"],[4,"pid"]])row.cells[index].textContent=formatted(task[key],key);
    row.cells[3].title=task.network==null?"此任务的网络计量暂不可用":"任务管理器打开期间实际接收的 HTTP(S) 字节；其它协议和服务工作线程未计入";
    tbody.append(row);
  }
  for(const row of old.values())row.remove();
  const selected=selectedTasks();for(const row of tbody.rows)row.tabIndex=row.dataset.id===(selected[0]?.id??visible[0]?.id)?0:-1;
  if(focus)tbody.querySelector(`tr[data-id="${focus}"]`)?.focus({preventScroll:true});
  byId("empty").hidden=visible.length>0;updateSelection();
}
function showError(error){byId("status").textContent=error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,"")}
async function refresh(){if(reading||closed||pending)return;reading=true;try{const result=await window.taskManager.request({type:"list"});if(!closed){document.documentElement.dataset.theme=result.dark?"dark":"light";tasks=result.tasks;render()}}catch(error){if(!closed)showError(error)}finally{reading=false}}
byId("search").oninput=render;
for(const tab of document.querySelectorAll("[role=tab]")){
  tab.tabIndex=tab.dataset.group===group?0:-1;
  tab.onclick=()=>{group=tab.dataset.group;for(const t of document.querySelectorAll("[role=tab]")){t.setAttribute("aria-selected",String(t===tab));t.tabIndex=t===tab?0:-1}selection.clear();anchor=null;render()};
  tab.onkeydown=event=>{if(event.isComposing||event.defaultPrevented||!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;event.preventDefault();const tabs=[...document.querySelectorAll("[role=tab]")],index=tabs.indexOf(tab),next=tabs[event.key==="Home"?0:event.key==="End"?tabs.length-1:(index+tabs.length+(event.key==="ArrowRight"?1:-1))%tabs.length];next.click();next.focus()};
}
for(const button of document.querySelectorAll("[data-sort]"))button.onclick=()=>{direction=sort===button.dataset.sort?-direction:button.dataset.sort==="label"?1:-1;sort=button.dataset.sort;for(const b of document.querySelectorAll("[data-sort]")){b.querySelector(".sort-arrow")?.remove();b.parentElement.setAttribute("aria-sort",b===button?(direction===1?"ascending":"descending"):"none")}const arrow=document.createElement("span");arrow.className="sort-arrow";arrow.textContent=direction===1?" ▲":" ▼";button.append(arrow);render()};
byId("end").onclick=async()=>{const chosen=selectedTasks();if(pending||!chosen.length||chosen.some(t=>!t.canEnd))return;pending=true;updateSelection();byId("status").textContent="";try{const result=await window.taskManager.request({type:"end",tasks:chosen.map(t=>({id:t.id,token:t.token}))});if(!result.canceled){selection.clear();byId("status").textContent="任务已结束"}}catch(error){showError(error)}finally{pending=false;await refresh()}};
document.addEventListener("keydown",event=>{if(event.isComposing||event.defaultPrevented)return;if(event.key==="Escape")window.taskManager.request({type:"close"}).catch(()=>{});if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==="a"&&event.target!==byId("search")){event.preventDefault();for(const t of visible)selection.set(t.id,t.token);updateSelection()}});
const timer=setInterval(refresh,1000);window.addEventListener("pagehide",()=>{closed=true;clearInterval(timer)});refresh();
