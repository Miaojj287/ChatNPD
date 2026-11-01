import { YNt as jsxRuntime, XVt as reactRuntime, T6 as Button, D6 as initializeButton,
  MN as Dialog, IN as initializeDialog, AN as initializeDialogBody, wN as DialogBody,
  EN as DialogHeader, FN as DialogTitle, TN as DialogFooter, ZN as Switch, QN as initializeSwitch } from "./app-shared-2cae01273bae.js";

function initialize() { initializeButton(); initializeDialog(); initializeDialogBody(); initializeSwitch(); }
export function ChatToolConnections({ open, api, selected = [], disabled, onClose, onSave, onConfigure }) {
  initialize(); const R=reactRuntime(),J=jsxRuntime(),h=J.jsx,hs=J.jsxs;
  const [rows,setRows]=R.useState([]),[names,setNames]=R.useState(selected),[busy,setBusy]=R.useState(false),[error,setError]=R.useState("");
  R.useEffect(()=>{if(!open)return;let active=true;setNames(selected);setBusy(true);setError("");
    api.toolConnections().then(list=>{if(active)setRows(list)}).catch(e=>{if(active)setError(e.message??"无法读取工具连接")}).finally(()=>{if(active)setBusy(false)});
    return()=>{active=false};},[open,api]);
  if(!open)return null;
  const locked=busy||disabled;
  const toggle=(name,value)=>setNames(current=>value?[...new Set([...current,name])]:current.filter(item=>item!==name));
  const save=async()=>{setBusy(true);setError("");try{await onSave(names);onClose()}catch(e){setError(e.message??"工具连接保存失败")}finally{setBusy(false)}};
  return h(Dialog,{open:true,onOpenChange:value=>{if(!value&&!locked)onClose()},size:"wide",children:hs(DialogBody,{className:"gap-4",children:[
    h(DialogHeader,{title:h(DialogTitle,{children:"聊天工具"}),subtitle:"选择本应用已配置的插件。发送消息时会读取工具目录；服务自报只读的工具可直接调用，其他操作会先让你确认。"}),
    h("div",{className:"flex max-h-80 flex-col gap-3 overflow-auto",children:rows.map(row=>hs("div",{className:"flex items-center justify-between gap-4 rounded-lg border border-default p-3",children:[
      hs("div",{className:"min-w-0",children:[h("div",{className:"font-medium text-default",children:row.name}),h("p",{className:"text-sm text-secondary",children:row.enabled?`${row.transport === "stdio"?"本机工具进程":"远端工具服务"} · 连接状态在调用时确认`:"该连接已停用"})]}),
      h(Switch,{checked:names.includes(row.name),disabled:locked||!names.includes(row.name)&&(row.enabled===false||row.transport==="unsupported"||names.length>=16),ariaLabel:`在当前聊天使用 ${row.name}`,onChange:value=>toggle(row.name,value)})]},row.name))}),
    !rows.length&&!busy?h("p",{className:"text-sm text-secondary",children:"还没有配置工具连接。可以先在插件的MCP设置中添加。"}):null,
    names.filter(name=>!rows.some(row=>row.name===name)).map(name=>hs("div",{className:"flex items-center justify-between gap-3 text-sm",children:[h("span",{className:"min-w-0 break-words text-secondary",children:`${name} · 已删除连接`}),h(Button,{color:"ghost",disabled:locked,onClick:()=>toggle(name,false),children:"移除选择"})]},name)),
    names.some(name=>rows.some(row=>row.name===name&&row.enabled===false))?h("p",{className:"text-sm text-secondary",children:"已选连接已停用，可关闭它的开关后保存。"}):null,
    error?h("p",{role:"alert",className:"text-sm text-danger",children:error}):null,
    hs(DialogFooter,{className:"gap-2",children:[h(Button,{color:"ghost",disabled:locked,onClick:onConfigure,children:"MCP 设置"}),h("div",{className:"flex-1"}),h(Button,{color:"secondary",disabled:locked,onClick:onClose,children:"取消"}),h(Button,{disabled:locked,onClick:save,children:busy?"读取中…":"保存"})]})
  ]})});
}

export function ChatToolApproval({ approval, api, onResolved, disabled }) {
  initialize();const R=reactRuntime(),J=jsxRuntime(),h=J.jsx,hs=J.jsxs;
  const [busy,setBusy]=R.useState(false),[error,setError]=R.useState("");
  R.useEffect(()=>{setBusy(false);setError("")},[approval?.token]);
  if(!approval)return null;
  const decide=async approved=>{if(busy)return;setBusy(true);setError("");try{await api.respondToolApproval({token:approval.token,approved});onResolved(approval.token)}catch(e){setError(e.message??"操作确认已结束");onResolved(approval.token)}finally{setBusy(false)}};
  return h(Dialog,{open:true,onOpenChange:value=>{if(!value&&!busy)void decide(false)},size:"wide",children:hs(DialogBody,{className:"gap-4",children:[
    h(DialogHeader,{title:h(DialogTitle,{children:"允许这次插件操作？"}),subtitle:"此工具可能读取私有数据或修改外部服务。请核对工具和参数；只有本次操作会获得许可。"}),
    hs("div",{className:"flex flex-col gap-1",children:[h("p",{className:"font-medium text-default",children:approval.serverName}),h("p",{className:"text-sm text-secondary break-words",children:approval.toolName})]}),
    h("pre",{className:"max-h-80 overflow-auto rounded-lg border border-default p-3 text-sm whitespace-pre-wrap break-words",children:JSON.stringify(approval.arguments,null,2)}),
    error?h("p",{role:"alert",className:"text-sm text-danger",children:error}):null,
    hs(DialogFooter,{className:"gap-2",children:[h(Button,{color:"secondary",disabled:busy,onClick:()=>decide(false),children:"拒绝"}),h(Button,{disabled:busy||disabled,onClick:()=>decide(true),children:"允许这次"})]})
  ]})});
}
