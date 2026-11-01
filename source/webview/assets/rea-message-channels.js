import { YNt as jsxRuntime, XVt as reactRuntime, T6 as Button, D6 as initializeButton, GN as Menu, UN as Dropdown, XN as initializeMenu, ZN as Switch, QN as initializeSwitch, NC as ListRow, zC as initializeListRow, hU as Chevron, qSt as useNavigate } from "./app-shared-2cae01273bae.js";
import { ChannelMessageContents } from "./rea-message-channels-history.js";
import { ChannelApprovals } from "./rea-message-channels-approvals.js";
import { R2t as Input, B2t as Textarea, V2t as initializeInputs,
  Uu as SegmentedControl, Wu as initializeSegments } from "./app-initial-feb30b196d11.js";
import { t as SettingsContentLayout, r as initializeSettingsLayout } from "./settings-content-layout-5b11fcf439d5.js";
import { t as PluginRow, n as initializePluginRow } from "./plugin-settings-row-1532f8e8f714.js";
import { t as DialogShell, n as initializeDialog } from "./dialog-shell-54895648cec3.js";
import { saveChannelConfiguration } from "./rea-message-channels-save.js";
import { channelFormRequirements, qrConnectionMessage, qrPollDelay } from "./rea-message-channels-form.js";
import { createChannelQrRequest } from "./rea-message-channels-qr-request.js";
import { openChannelDesktopChat } from "./rea-message-channels-open.js";

const names={api:"通用 API",wechat:"微信",feishu:"飞书",dingtalk:"钉钉",qq:"QQ",wecom:"企业微信",telegram:"Telegram",discord:"Discord"};
const platforms=["wechat","feishu","qq","wecom","dingtalk","telegram","discord","api"];
const qrKinds=new Set(["wechat","feishu","qq","wecom","dingtalk"]);
const platformIconFiles={wechat:"wechat.png",feishu:"feishu.ico",qq:"qq.png",wecom:"wecom.png",dingtalk:"dingtalk.png",telegram:"telegram.svg",discord:"discord.svg"};
const platformIcons=Object.fromEntries(platforms.map(kind=>[kind,new URL(kind==="api"?"./api_keys-61b201fe947e.svg":"./rea-channel-icons/"+platformIconFiles[kind],import.meta.url).href]));
const descriptions={wechat:"接收微信消息到聊天或工作，经确认发回结果图片与文件",telegram:"接收 Telegram 文字、引用、图片与文件到聊天或工作",discord:"接收 Discord 消息到聊天或工作，经确认发回结果图片与文件",api:"连接本机服务，接收文字或附件任务并读取回复",feishu:"接收飞书消息到聊天或工作，经确认发回结果图片与文件",dingtalk:"接收钉钉消息到聊天或工作，经确认回传结果图片与文件",qq:"接收 QQ 消息到聊天或工作，经确认发回结果图片与文件",wecom:"接收企业微信消息到聊天或工作，经确认发回结果图片与文件"};
const labels={disconnected:"未连接",connecting:"连接中",connected:"已连接",reconnecting:"重新连接中",failed:"连接失败",queued:"等待发送",running:"桌面执行中",completed:"已完成",stopped:"回复已停止",canceled:"已取消",unconfirmed:"结果待确认",pending:"待回复",available:"回复可读取",sent:"已回复",accepted:"已接收","not-requested":"未请求首回合","not-started":"首回合未启动",rejected:"未接收"};
const fresh=kind=>({kind,name:names[kind],appId:"",appSecret:"",allowFrom:[],cwd:"",allowNewSessions:true,sessionMode:"chat",requireMention:true,filterTools:true,filterThinking:true,enabled:false});
const cssUrl=new URL("./rea-message-channels.css",import.meta.url).href;
const files={api:"api_keys-61b201fe947e.svg",feishu:"message_circle-a22d189ee87a.svg",dingtalk:"message_square_text-d6c32d79b755.svg",qq:"message_circle-a22d189ee87a.svg",wecom:"message_square_text-d6c32d79b755.svg",edit:"pencil-5754cfc8d615.svg",more:"ellipsis-9e39f0de3171.svg",add:"plus_sm_12px-2e4ab135e324.svg",copy:"copy-fca5b461d233.svg",back:"arrow_left-40991fb9b16f.svg"};
const iconUrls=Object.fromEntries(Object.entries(files).map(([name,file])=>[name,new URL("./"+file,import.meta.url).href]));
const short=value=>{const text=String(value??"");return text.length>24?text.slice(0,14)+"…"+text.slice(-6):text;};
const messageOf=error=>String(error?.message||"频道操作失败，请稍后重试。").replace(/^Error invoking remote method '[^']+': (?:Error: )?/,"").slice(0,2000);
const connectionInstructions=kind=>kind==="wechat"?["点击获取二维码，用微信确认 iLink 机器人授权；凭据在后台加密保存。","允许名单填写微信实际用户标识；扫码返回授权用户时，空名单保存将使用该身份。","支持私聊文字、图片、文件、消息中已提供的直接引用附件，以及微信已有的语音转写。图片和文件可进入同一聊天或工作会话；原件按桌面附件限制读取，缺少下载或解密信息时明确提示。没有转写的原始语音、视频及群消息尚未接入。"]:kind==="telegram"?["通过 BotFather 创建机器人，将 Bot Token 填入本应用。","允许名单使用 Telegram 用户 ID；群聊按设置要求提及机器人。","此入口使用 getUpdates 长轮询，已有 Webhook 必须先在自己的机器人配置中停用；本应用不替你清除 Webhook。","支持文字与消息引用；图片和文件可进入普通聊天或工作会话。聊天使用桌面原附件读取器，工作会话保留文件原件路径并以原版图片输入提交。群话题分别绑定并回复到原话题；图片单张5 MiB、文件单个10 MiB。音视频和相册分组尚未合并。代理、网络及 Bot 权限需自己的环境支持。"]:kind==="discord"?["在 Discord 开发者门户创建 Bot 并填写 Token，通过平台安装流程把机器人加入目标服务器。","开启 Message Content Intent，授予查看频道和发送文本的权限；允许名单填写实际用户 ID。","服务器群聊按设置要求 @机器人或直接回复机器人；角色和全员提及不代替这一规则。没有平台权限或 Intent 时明确连接失败。","支持文字、图片、文件和同频道直接引用中已提供的附件，可进入聊天或工作会话。处理时重新读取原消息取得有效下载地址；图片单张5 MiB、文件单个10 MiB，数量和总大小沿桌面限制。卡片和未提供的引用原文仍未读取，语音视频内容理解尚未接入。","桌面暂时无法接收时，已取消息保留并重试；临时断线按平台支持恢复遗漏消息。应用关闭或平台会话失效后不保证补回此前未接纳消息。","任务生成的已保存图片和文件可经确认发回原消息；机器人需要附件发送权限，未确认送达时不会自动重复上传。"]:kind==="feishu"?[
  "在飞书开发者后台创建企业自建应用，启用机器人并发布。",
  "填写 App ID 与 App Secret，订阅 im.message.receive_v1，并选择“使用长连接接收事件”。",
  "授予接收机器人私聊、接收群聊中提及机器人，以及发送消息的权限。",
  "将获准用户的 open_id 加入允许名单；群聊默认需要 @机器人。支持文字、富文本、图片和文件，包括富文本附件。需要机器人具有消息资源下载权限；图片单张5 MiB、文件单个10 MiB，数量和总大小沿桌面限制。引用消息在当前授权下读取直接原文及附件，失败时保留提问并说明未读取；语音视频识别和卡片仍未接入。",
  "任务生成的已保存图片和文件可经确认回复原消息；机器人需要资源上传和发送消息权限，上传或送达未确认时不会自动重复发送。"
]:kind==="wecom"?[
  "在企业微信创建智能机器人，开启 API 模式并选择长连接，取得 Bot ID 与 Secret。",
  "同一个 Bot ID 同时只能维持一个长连接；在本机或其他服务已连接时，请先断开旧连接。",
  "允许名单填写回调 from.userid，群聊会话使用 chatid；获准用户的文本消息进入同一桌面 Session。",
  "支持私聊和群聊提及中的文字、图片、文件、图文混排及平台提供的直接引用；已有语音转写可读。图片和文件可进入同一聊天或工作会话，下载地址通常只有五分钟有效；图片单张5 MiB、文件单个10 MiB。原始音视频内容理解、欢迎语、卡片和 Webhook 回调暂未接入。",
  "收到订阅确认后才显示已连接；回复窗口已过期或发送未确认时，请查看消息记录，任务不会自动重发。",
  "任务生成的已保存图片和文件可经确认上传并回复原消息。PNG、JPEG与GIF以图片发送，其它图片格式保留原件作为文件发送；每件沿本地十MiB上限，文件名最多256字节。上传和发送逐步确认，未确认送达时不会自动重传。"
]:kind==="qq"?[
  "在 QQ 机器人开放平台创建官方机器人，取得 App ID 与 App Secret。",
  "将事件接收方式设为 WebSocket，开启私聊与群聊 @机器人消息事件；若平台账号未开放长连接，则当前入口不能接收消息。",
  "配置出站 IP 白名单、沙箱成员或已发布机器人的使用范围，授予文本回复所需权限。",
  "允许名单填写事件中的 user_openid（私聊）或 member_openid（群聊），不是 QQ 号码；不同场景的标识可能不同。",
  "支持私聊和群聊提及中的文字、图片、文件，以及平台已提供并匹配到的直接引用。图片和文件可进入同一聊天或工作会话，图片单张5 MiB、文件单个10 MiB，数量和总大小沿桌面限制；已有语音转写可读，原始语音与视频理解、频道消息和 Webhook 接入尚未支持。",
  "任务生成的已保存图片和文件可经确认回复原消息。QQ直接上传的原件最多5,000,000字节，发送须处在原消息有效回复窗口且仍有回复次数；超过限制的原件可保存在桌面，不会改为主动推送。"
]:kind==="dingtalk"?[
  "在钉钉开发者后台创建企业内部应用，添加机器人能力并发布。",
  "将消息接收模式设为 Stream，填写 Client ID（AppKey）与 Client Secret。",
  "将获准用户的 senderStaffId（无员工 ID 时使用 senderId）加入允许名单。",
  "支持文字、富文本图片和文件，以及平台提供的直接引用附件与已有语音转写。消息原件通过机器人资源下载权限取得，可进入同一聊天或工作会话；图片单张5 MiB、文件单个10 MiB。未提供原文的卡片、原始语音和视频内容理解仍未接入。",
  "回复地址存在有效期；回复失败时可查看消息记录，桌面任务不会自动重复提交。",
  "完成任务的PNG、JPEG、GIF图片，以及DOC、DOCX、XLSX、PDF、ZIP、RAR文件可经确认上传，并通过机器人接口提交到原单聊或群聊；每件沿本地十MiB上限。需要机器人发送和素材上传权限，特殊群安装方式可能还需要额外配置。平台接纳后显示已提交，实际接收请在原会话查看，不自动重复上传。"
]:[
  "连接后，本机服务可以通过专用 API 密钥提交消息并读取回复。",
  "请求头包含 Authorization: Bearer <API密钥> 与 X-ChatNPD-Actor: <获准用户标识>。",
  "POST /v1/messages，正文为 {messageId, conversationId, text, attachments?}；附件为 {name, data} 数组，data为原件Base64，可接聊天或工作会话。最多4张图片和4个文件，大小沿桌面限制，请求体最多42 MiB；messageId由调用方生成。",
  "GET /v1/messages/<messageId> 查询执行状态、桌面聊天与最终文本回复。",
  "POST /v1/messages/<messageId>/stop 停止自己的运行中消息，无需正文；仍用同一授权请求头。已排队但未取得回合标识的消息暂不能停止。",
  "接续已有聊天前，先绑定平台用户与会话；接口只允许使用该绑定。"
];
function initialize(){initializeButton();initializeMenu();initializeSwitch();initializeInputs();initializeSettingsLayout();initializeDialog();initializePluginRow();initializeListRow();initializeSegments();}
function Icon({name,className=""}){return jsxRuntime().jsx("span",{"aria-hidden":true,className:"rea-message-channels-icon "+className,style:{"--rea-channel-icon":`url("${iconUrls[name]}")`}});}
function Badge({channel}){const active=channel?.enabled===true,connected=channel?.status==="connected",failed=active&&channel?.status==="failed";const text=!channel?"未配置":failed?(channel.recoveryAction==="reauthorize"?"授权已失效":"连接失败"):connected?"已连接":active&&["connecting","reconnecting"].includes(channel.status)?labels[channel.status]:active?"已启用 · 未连接":"未启用";return jsxRuntime().jsxs("span",{className:"rea-message-channels-badge "+(failed?"text-danger":connected?"text-success":"text-secondary"),children:[jsxRuntime().jsx("span",{className:"rea-message-channels-dot"}),text]});}

export function MessageChannels(){
  initialize();const R=reactRuntime(),J=jsxRuntime(),h=J.jsx,hs=J.jsxs,navigate=useNavigate();
  const [state,setState]=R.useState({channels:[],bindings:[],receipts:[],desktopReady:false}),[loading,setLoading]=R.useState(true),[busy,setBusy]=R.useState(false),[error,setError]=R.useState(""),[notice,setNotice]=R.useState("");
  const [selectedId,setSelectedId]=R.useState(null),[modal,setModal]=R.useState(null),[draft,setDraft]=R.useState(null),[tab,setTab]=R.useState("overview"),[sessions,setSessions]=R.useState([]),[sessionQuery,setSessionQuery]=R.useState("");
  const [binding,setBinding]=R.useState({actorId:"",conversationId:"",sessionId:""}),[apiKey,setApiKey]=R.useState(""),[showKey,setShowKey]=R.useState(false);
  const [qr,setQr]=R.useState(null),[qrLoading,setQrLoading]=R.useState(false),[connectionMethod,setConnectionMethod]=R.useState("credentials"),qrRef=R.useRef(null),qrControl=R.useRef(null);
  const [accessExpanded,setAccessExpanded]=R.useState(false);
  const busyRef=R.useRef(false),epoch=R.useRef(0),fieldId=R.useId();
  const bridge=()=>{const value=window.electronBridge?.reaMessageChannels;if(!value)throw Error("当前应用版本尚未接入消息频道");return value;};
  if(!qrControl.current)qrControl.current=createChannelQrRequest({request:input=>bridge().request(input),onState:value=>{qrRef.current=value;setQr(value);},onLoading:setQrLoading,messageOf});
  const channelDialog=props=>h(DialogShell,props);
  const channelTitle=(kind,title)=>hs("span",{className:"rea-message-channels-heading-line",children:[h("span",{className:"flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md border border-default bg-surface",children:kind==="api"?h(Icon,{name:"api"}):h("img",{src:platformIcons[kind],alt:"",className:"h-full w-full object-contain","aria-hidden":true})}),title]});
  R.useEffect(()=>{let active=true,timer;const poll=async()=>{const version=epoch.current;try{const next=await bridge().request({type:"status"});if(active&&version===epoch.current&&!busyRef.current){setState(next);setLoading(false);}}catch(cause){if(active){setLoading(false);setError(messageOf(cause));}}finally{if(active)timer=setTimeout(poll,2000);}};poll();return()=>{active=false;clearTimeout(timer);};},[]);
  const perform=async fn=>{if(busyRef.current)return false;busyRef.current=true;epoch.current++;setBusy(true);setError("");setNotice("");try{await fn();return true;}catch(cause){setError(messageOf(cause));return false;}finally{busyRef.current=false;setBusy(false);}};
  const cancelQr=()=>qrControl.current.cancel();
  R.useEffect(()=>{
    if(modal!=="config"||!qr?.sessionId)return;
    let active=true,timer;const sessionId=qr.sessionId;
    const current=()=>active&&qrRef.current?.sessionId===sessionId;
    const poll=async()=>{
      try{
        const result=await bridge().request({type:"qr-status",sessionId});
        if(!current())return;
        if(!qrControl.current.update(sessionId,result))return;
        if(["pending","scanned"].includes(result.status))timer=setTimeout(poll,qrPollDelay(result));
        else if(result.status==="confirmed")setNotice("扫码已确认，保存后使用本次授权。");
      }catch(cause){
        if(!current())return;
        const failure={sessionId,status:"failed",message:messageOf(cause)};
        if(qrControl.current.update(sessionId,failure))setError(failure.message);
      }
    };
    if(["pending","scanned"].includes(qr.status))timer=setTimeout(poll,qrPollDelay(qr,1200));
    return()=>{active=false;clearTimeout(timer);};
  },[modal,qr?.sessionId]);
  R.useEffect(()=>()=>{qrControl.current.dispose();},[]);
  const startQr=()=>{setError("");setNotice("");return qrControl.current.start({kind:draft.kind,channelId:draft.id??null});};
  const selected=state.channels.find(channel=>channel.id===selectedId),bound=state.bindings.filter(item=>item.channelId===selectedId),receipts=state.receipts.filter(item=>item.channelId===selectedId);
  const liveDraftChannel=draft?.id?state.channels.find(channel=>channel.id===draft.id):null;
  const currentDraft=draft?{...draft,recoveryAction:liveDraftChannel?liveDraftChannel.recoveryAction:draft.recoveryAction}:null;
  const open=(kind,channel)=>{setSelectedId(channel?.id??null);setModal(kind);setError("");setNotice("");setApiKey("");setShowKey(false);};
  const edit=(kind,channel,method)=>{cancelQr();setConnectionMethod(method??(channel?.id&&channel.hasSecret&&channel.recoveryAction!=="reauthorize"?"saved":qrKinds.has(kind)?"qr":"credentials"));setAccessExpanded(!channel?.id);setDraft(channel?{...channel,allowFrom:[...(channel.allowFrom??[])],appSecret:""}:fresh(kind));open("config",channel);};
  const close=()=>{if(busyRef.current)return;cancelQr();setModal(null);setDraft(null);setApiKey("");setShowKey(false);setError("");};
  const details=channel=>{setTab("overview");open("details",channel);};
  const update=(key,value)=>setDraft(current=>({...current,[key]:value}));
  const formRequirements=currentDraft?channelFormRequirements(currentDraft,qr):[];
  const requirementFor=key=>formRequirements.find(item=>item.field===key)?.message;
  const accessMissing=formRequirements.some(item=>item.field==="allowFrom");
  R.useEffect(()=>{if(modal==="config"&&accessMissing)setAccessExpanded(true);},[modal,accessMissing]);
  const button=(text,fn,{disabled=false,color="secondary",size="compact",className="",icon,iconOnly=false,loading=false}={})=>h(Button,{type:"button",color,size,uniform:iconOnly,loading,disabled:busy||disabled,onClick:()=>perform(fn),className,"aria-label":iconOnly?text:undefined,title:iconOnly?text:undefined,children:iconOnly?h(Icon,{name:icon}):icon?hs(R.Fragment,{children:[h(Icon,{name:icon}),text]}):text});
  const more=(channel)=>h(Dropdown,{align:"end",triggerButton:h(Button,{type:"button",color:"ghost",size:"compact",uniform:true,disabled:busy,"aria-label":channel.name+"的更多操作",children:h(Icon,{name:"more"})}),children:[h(Menu.Item,{disabled:busy,onSelect:()=>edit(channel.kind),children:"添加另一配置"}),h(Menu.Separator,{}),h(Menu.Item,{disabled:busy,onSelect:()=>open("delete",channel),className:"text-danger",children:"删除频道"})]});
  const field=(label,key,props={},help)=>{const id=fieldId+"-"+key,missing=requirementFor(key);return hs("div",{className:"rea-message-channels-field",children:[h("label",{htmlFor:id,className:"rea-message-channels-label",children:label}),h(Input,{variant:"outlined",id,value:draft?.[key]??"",onChange:event=>update(key,event.target.value),disabled:busy,...props,"aria-invalid":missing?true:undefined,"aria-describedby":missing?id+"-error":help?id+"-help":undefined}),missing?h("p",{id:id+"-error",className:"m-0 text-xs text-danger",children:missing}):help?h("p",{id:id+"-help",className:"rea-message-channels-hint",children:help}):null]},key);};
  const toggle=(label,key,help)=>hs("div",{className:"rea-message-channels-toggle-row",children:[hs("div",{className:"rea-message-channels-toggle-copy",children:[h("label",{htmlFor:fieldId+"-"+key,className:"rea-message-channels-label",children:label}),help?h("p",{className:"rea-message-channels-hint",children:help}):null]}),h(Switch,{id:fieldId+"-"+key,ariaLabel:label,tone:"neutral",checked:draft?.[key]===true,disabled:busy,onChange:value=>update(key,value)})]},key);
  const copy=async(value,text="已复制。")=>{await navigator.clipboard.writeText(value);setNotice(text);};
  const save=async()=>{
    if(qrControl.current.isLoading())throw Error("正在获取二维码，请等待结果或取消获取后保存。");
    const missing=channelFormRequirements(currentDraft,qr);if(missing.length)throw Error(missing.map(item=>item.message).join(" "));
    const result=await saveChannelConfiguration({request:input=>bridge().request(input),draft,channels:state.channels,qrSessionId:qr?.status==="confirmed"?qr.sessionId:null,
      onSaved:(next,channel)=>{setState(next);setSelectedId(channel.id);cancelQr();setDraft(null);setTab("overview");setModal("details");setNotice(channel.enabled&&next.desktopReady?"配置已保存，正在连接频道。":"配置已保存。");},
      onConnectionState:next=>setState(next)});
    const channel=result.state.channels.find(item=>item.id===result.channel.id);
    setNotice(!channel.enabled?"配置已保存。开启频道后会连接平台。":!result.state.desktopReady?"配置已保存。桌面会话服务准备好后，可在频道详情中连接。":channel.status==="connected"?"频道已连接。点击频道名称可绑定聊天和查看消息。":"配置已保存，连接已发起，请查看频道的实际状态。");
  };
  const setEnabled=async(channel,enabled)=>{if(enabled){const missing=channelFormRequirements({...channel,enabled:true},null);if(missing.length){edit(channel.kind,channel);setDraft(current=>({...current,enabled:true}));setError("请补齐连接信息后保存。" );return;}}setState(await bridge().request({type:"set-enabled",channelId:channel.id,enabled}));setNotice(enabled?"已请求连接，请查看真实连接状态；凭据或权限不足时会显示失败。":"频道已停用并断开连接。");};
  const readSessions=async()=>{const list=await bridge().request({type:"sessions"});setSessions(list);};
  const openBinding=async (channel,target)=>{open("bind",channel);setSessions([]);setBinding({actorId:target?.actorId??(channel.allowFrom?.length===1?channel.allowFrom[0]:""),conversationId:target?.conversationId??"",sessionId:target?.sessionId??""});setSessionQuery("");await readSessions();};
  const chooseTab=next=>{setTab(next);setError("");setNotice("");if(next==="bindings"&&bound.length)perform(readSessions);};
  const stopMessage=async item=>{const result=await bridge().request({type:"stop",channelId:selected.id,receiptId:item.id});setState(result.state);setNotice(result.status==="not-running"?"该回合已结束。":"停止请求已发送，回合结束后会显示停止结果。");};
  const openDesktop=async reference=>{await openChannelDesktopChat({request:input=>bridge().request(input),channelId:selected.id,reference,navigate});};
  const sessionTitle=id=>sessions.find(item=>item.sessionId===id)?.title||"桌面聊天";
  const sessionLabel=item=>item.title+" · "+(item.mode==="chat"?"聊天":"工作")+(item.loaded?"":" · 尚未加载");
  const feedback=()=>hs(R.Fragment,{children:[error?h("div",{role:"alert",className:"rea-message-channels-feedback text-danger",children:error}):null,notice?h("div",{role:"status",className:"rea-message-channels-feedback text-secondary",children:notice}):null]});
  const instance=(channel)=>hs("div",{className:"rea-message-channels-instance",children:[h(Button,{type:"button",color:"ghost",size:"inline",className:"rea-message-channels-instance-name",allowShrink:true,disabled:busy,onClick:()=>details(channel),children:channel.name}),h(Badge,{channel}),hs("div",{className:"rea-message-channels-row-actions",children:[button("编辑"+channel.name,async()=>edit(channel.kind,channel),{color:"ghost",icon:"edit",iconOnly:true}),h(Switch,{ariaLabel:"启用"+channel.name,tone:"neutral",checked:channel.enabled===true,disabled:busy,onChange:value=>perform(()=>setEnabled(channel,value))})]})]},channel.id);
  const platformRows=platforms.map(kind=>{const configured=state.channels.filter(channel=>channel.kind===kind),single=configured.length===1?configured[0]:null;
    const actions=hs("div",{className:"rea-message-channels-row-actions",children:single?[button("编辑"+names[kind],async()=>edit(kind,single),{color:"ghost",icon:"edit",iconOnly:true}),h(Switch,{ariaLabel:"启停"+single.name,tone:"neutral",checked:single.enabled===true,disabled:busy||loading,onChange:value=>perform(()=>setEnabled(single,value))})]:[button(configured.length?"添加配置":"配置",async()=>edit(kind),{disabled:loading})]});
    const row=kind==="api"?ListRow:PluginRow;
    const iconProps=kind==="api"?{actionsPlacement:"before-trailing",edgeRounding:"surface",icon:h("span",{className:"flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-default bg-surface text-secondary",children:h(Icon,{name:"api"})}),trailing:h(Chevron,{className:"text-tertiary"})}:{logoUrl:platformIcons[kind],logoDarkUrl:platformIcons[kind]};
    return hs("section",{"data-channel-kind":kind,className:"rea-message-channels-platform",children:[h(row,{...iconProps,className:"rea-message-channels-native-row",label:hs("span",{className:"rea-message-channels-heading-line",children:[names[kind],single?h(Badge,{channel:single}):configured.length?h("span",{className:"rea-message-channels-badge",children:configured.length+" 个配置"}):h(Badge,{})]}),description:single&&single.name!==names[kind]?single.name+" · "+descriptions[kind]:descriptions[kind],actions,onClick:()=>single?details(single):edit(kind),disabled:busy||loading}),configured.length>1?h("div",{className:"rea-message-channels-instances",children:configured.map(instance)}):null]},kind);});

  let dialog=null;
  if(modal==="config"&&draft){
    const confirmed=qr?.status==="confirmed";
    const savedAuthorization=!!draft.id&&draft.hasSecret&&currentDraft.recoveryAction!=="reauthorize";
    const displayedMethod=connectionMethod==="saved"&&!savedAuthorization?(qrKinds.has(draft.kind)?"qr":"credentials"):connectionMethod;
    const allowedUsers=new Set(draft.allowFrom.map(value=>value.trim()).filter(Boolean)).size;
    const selectMethod=value=>{
      if(busyRef.current)return;
      if(qrRef.current?.status!=="confirmed")cancelQr();
      setConnectionMethod(value);setError("");
      setNotice(confirmed?"扫码授权已确认，保存时会使用这次授权。":"");
    };
    const useSavedAuthorization=()=>{if(busyRef.current)return;cancelQr();const channel=state.channels.find(item=>item.id===draft.id);setDraft(current=>({...current,appId:channel?.appId??current.appId,baseUrl:channel?.baseUrl??current.baseUrl,appSecret:""}));setConnectionMethod("saved");setError("");setNotice("");};
    const savedConnection=hs("div",{className:"rea-message-channels-saved-authorization rounded-2xl bg-surface-elevated-secondary",children:[
      hs("div",{className:"rea-message-channels-heading-line",children:[h("span",{className:"rea-message-channels-label",children:"已保存授权"}),h(Badge,{channel:state.channels.find(item=>item.id===draft.id)??draft})]}),
      h("p",{className:"rea-message-channels-hint",children:liveDraftChannel?.detail||"接入凭据已加密保存，可直接调整下方设置。"}),
      hs("div",{className:"rea-message-channels-inline-actions",children:[qrKinds.has(draft.kind)?h(Button,{type:"button",color:"secondary",size:"compact",disabled:busy,onClick:()=>selectMethod("qr"),children:"重新扫码授权"}):null,h(Button,{type:"button",color:"ghost",size:"compact",disabled:busy,onClick:()=>selectMethod("credentials"),children:"填写凭据"})]})
    ]});
    const manualCredentials=hs("div",{className:"rea-message-channels-fields",children:[
      !["telegram","discord"].includes(draft.kind)?field(draft.kind==="dingtalk"?"Client ID（AppKey）":["wechat","wecom"].includes(draft.kind)?"Bot ID":"App ID","appId",{autoComplete:"off",maxLength:256,disabled:busy||confirmed}):null,
      field(["wechat","telegram","discord"].includes(draft.kind)?"Bot Token":draft.kind==="dingtalk"?"Client Secret":draft.kind==="wecom"?"Secret":"App Secret","appSecret",{type:"password",autoComplete:"new-password",disabled:busy||confirmed,placeholder:confirmed?"已通过扫码确认":draft.hasSecret?"已保存；留空保留原凭据":"填写应用凭据"}),
      confirmed?hs("div",{className:"rea-message-channels-confirmed",children:[h("p",{role:"status",className:"rea-message-channels-hint",children:"扫码授权已确认，保存时使用扫码凭据。取消这次授权后可手动填写。"}),button("取消扫码授权",async()=>cancelQr(),{color:"ghost"})]}):null
    ]});
    const qrConnection=hs("div",{className:"rea-message-channels-qr-section rounded-2xl bg-surface-elevated-secondary",children:[
      qr?.qrcodeImage&&["pending","scanned"].includes(qr.status)?h("img",{src:qr.qrcodeImage,alt:names[draft.kind]+"本次授权二维码",className:"rea-message-channels-qr-image"}):null,
      h("p",{role:"status",className:"rea-message-channels-detail-copy",children:qrLoading?"正在获取二维码，可随时取消。":!qr&&currentDraft.recoveryAction==="reauthorize"?"授权已失效，请重新扫码。已有聊天绑定和消息记录会保留。":qrConnectionMessage(qr,names[draft.kind],draft.hasSecret)}),
      formRequirements.some(item=>["appId","appSecret"].includes(item.field))?h("p",{className:"text-xs text-danger",children:"请先完成扫码授权，或切换到填写凭据。"}):null,
      hs("div",{className:"rea-message-channels-inline-actions",children:[
        h(Button,{type:"button",color:"secondary",size:"compact",disabled:busy||qrLoading,loading:qrLoading,onClick:startQr,children:qr?"重新获取二维码":"获取二维码"}),
        qrLoading?h(Button,{type:"button",color:"ghost",size:"compact",disabled:busy,onClick:cancelQr,children:"取消获取"}):qr?.sessionId?button(confirmed?"取消扫码授权":"取消扫码",cancelQr,{color:"ghost"}):null
      ]})
    ]});
    dialog=channelDialog({size:"share",title:channelTitle(draft.kind,names[draft.kind]+"配置"),subtitle:draft.kind==="api"?"通过专用密钥连接本机服务。":undefined,onClose:close,isDismissalDisabled:busy,onSubmit:()=>perform(save),headerContent:error?h("p",{role:"alert",className:"rea-message-channels-feedback text-danger",children:error}):null,
      footer:hs("div",{className:"rea-message-channels-dialog-actions",children:[button("取消",async()=>{cancelQr();setModal(null);setDraft(null);},{size:"medium"}),button(draft.enabled?"保存并连接":"保存",save,{color:"primary",size:"medium",loading:busy,disabled:qrLoading||formRequirements.length>0})]}),
      children:hs("div",{className:"rea-message-channels-form rea-message-channels-config-form",children:[
        draft.kind!=="api"?hs("section",{className:"rea-message-channels-form-section",children:[
          displayedMethod!=="saved"?h("h3",{className:"rea-message-channels-section-label",children:"连接方式"}):null,
          displayedMethod!=="saved"&&qrKinds.has(draft.kind)?h(SegmentedControl,{variant:"field",ariaLabel:"机器人连接方式",selectedId:displayedMethod,onSelect:selectMethod,options:[{id:"qr",label:"扫码授权",disabled:busy},{id:"credentials",label:"填写凭据",disabled:busy}]}):null,
          displayedMethod==="saved"?savedConnection:qrKinds.has(draft.kind)&&displayedMethod==="qr"?qrConnection:manualCredentials,
          displayedMethod!=="saved"&&savedAuthorization?h(Button,{type:"button",color:"ghost",size:"compact",disabled:busy,onClick:useSavedAuthorization,className:"self-start",children:"继续使用已保存授权"}):null
        ]}):h("p",{className:"rea-message-channels-detail-copy",children:"保存后，在频道详情中取得 API 密钥与本机接口地址。"}),
        hs("section",{className:"rea-message-channels-form-section",children:[h("h3",{className:"rea-message-channels-section-label",children:"频道设置"}),field("频道名称","name",{maxLength:256,autoComplete:"off"}),toggle("开启频道","enabled","保存后连接；应用重启后自动恢复已开启的频道。关闭后不再接收平台消息。")]}),
        hs("section",{className:"rea-message-channels-form-section",children:[
          h("h3",{className:"rea-message-channels-section-label",children:"消息与会话"}),
          hs("details",{className:"rea-message-channels-access",open:accessExpanded,onToggle:event=>setAccessExpanded(event.currentTarget.open),children:[hs("summary",{children:[h(Chevron,{className:"rea-message-channels-access-chevron","aria-hidden":true}),h("span",{children:"允许使用的用户"}),h("span",{className:"text-tertiary",children:allowedUsers+" 人"})]}),
            hs("div",{className:"rea-message-channels-disclosure-body",children:[hs("div",{className:"rea-message-channels-field",children:[h("label",{htmlFor:fieldId+"-allowFrom",className:"rea-message-channels-label",children:"用户标识"}),h(Textarea,{id:fieldId+"-allowFrom",variant:"settings",rows:3,placeholder:draft.kind==="api"?"例如：my-service-user；每行一个":draft.kind==="qq"?"每行一个 user_openid 或 member_openid":draft.kind==="wecom"?"每行一个 from.userid":"每行一个平台用户 ID",value:draft.allowFrom.join("\n"),disabled:busy,"aria-invalid":requirementFor("allowFrom")?true:undefined,"aria-describedby":fieldId+"-allowFrom-help",onChange:event=>update("allowFrom",event.target.value.split(/[\n,]/))}),h("p",{id:fieldId+"-allowFrom-help",className:requirementFor("allowFrom")?"m-0 text-xs text-danger":"rea-message-channels-hint",children:requirementFor("allowFrom")??(confirmed&&!draft.id&&qr.allowActorAvailable===true?"保存时，空名单可使用本次扫码确认的用户标识。":confirmed&&!draft.id?"本次扫码未返回使用者身份，请填写允许使用的用户标识。":"只接收名单中用户的消息；空名单不会接收消息。")})]})]})]}),
          toggle("允许创建新的桌面聊天","allowNewSessions","关闭后只能接续已绑定的聊天。"),
          hs("div",{className:"rea-message-channels-field",children:[h("label",{className:"rea-message-channels-label",children:"新会话类型"}),h(SegmentedControl,{variant:"field",ariaLabel:"频道新会话类型",selectedId:draft.sessionMode??"work",onSelect:value=>update("sessionMode",value),options:[{id:"chat",label:"聊天",disabled:busy||!draft.allowNewSessions},{id:"work",label:"工作",disabled:busy||!draft.allowNewSessions}]}),h("p",{className:"rea-message-channels-hint",children:"只影响新建会话，已有绑定保持原聊天。"})]}),
          ["feishu","dingtalk","telegram","discord"].includes(draft.kind)?toggle("群聊需要 @机器人","requireMention"):["qq","wecom"].includes(draft.kind)?h("p",{className:"rea-message-channels-hint",children:"群聊由平台推送 @机器人的消息，不接收群内全部消息。"}):null
        ]}),
        h("details",{className:"rea-message-channels-disclosure",children:[h("summary",{children:"高级设置与连接说明"}),hs("div",{className:"rea-message-channels-disclosure-body",children:[(draft.sessionMode??"work")==="work"?field("新工作会话的本机工作目录","cwd",{placeholder:"留空使用用户主目录"}):null,h("p",{className:"rea-message-channels-hint",children:"只转发最终回复，工具消息与思考过程不发送到平台。"}),draft.kind!=="api"?h("p",{className:"rea-message-channels-hint",children:"在平台单独发送 /stop，可请求停止自己在当前会话的回复，并取消尚未开始的排队消息。Telegram 群可用 /stop@机器人用户名。"}):null,h("ol",{className:"rea-message-channels-instructions",children:connectionInstructions(draft.kind).map((text,index)=>h("li",{children:text},index))})]})]}),
        notice?h("p",{role:"status",className:"rea-message-channels-hint",children:notice}):null
      ]})
    });
  }else if(modal==="details"&&selected){
    const needsAuthorization=selected.kind==="wechat"&&selected.recoveryAction==="reauthorize",recovering=selected.status==="reconnecting";
    const overview=hs("div",{className:"rea-message-channels-detail-section",children:[
      hs("div",{className:"rea-message-channels-connection",children:[h(Badge,{channel:selected})]}),h("p",{className:"rea-message-channels-detail-copy",children:selected.detail}),
      hs("div",{className:"rea-message-channels-inline-actions",children:[needsAuthorization?button("重新扫码授权",async()=>edit(selected.kind,selected,"qr"),{color:"primary"}):!["connected","connecting","reconnecting"].includes(selected.status)?button(selected.status==="failed"?"重新连接":"连接",async()=>{setState(await bridge().request({type:"connect",channelId:selected.id}));setNotice("连接已发起，请查看连接状态。");},{color:"primary",disabled:!selected.enabled||!state.desktopReady}):null,selected.kind==="wechat"&&!needsAuthorization?button("重新扫码授权",async()=>edit(selected.kind,selected,"qr"),{color:"secondary"}):null,selected.status!=="disconnected"?button("断开连接",async()=>{setState(await bridge().request({type:"disconnect",channelId:selected.id}));setNotice("频道已断开连接。");}):null]}),
      needsAuthorization?h("p",{className:"rea-message-channels-hint",children:"重新扫码并保存后恢复连接；已有聊天绑定和消息记录会保留。"}):recovering?h("p",{role:"status",className:"rea-message-channels-hint",children:"正在自动重连，无需重新扫码。也可以断开连接以停止重试。"}):null,
      !selected.enabled?h("p",{className:"rea-message-channels-hint",children:"请先启用频道，再连接。"}):!state.desktopReady?h("p",{className:"rea-message-channels-hint",children:"桌面会话服务尚未就绪，准备好主聊天后可连接。"}):null,
      selected.endpoint?hs("div",{className:"rea-message-channels-endpoint",children:[h("span",{className:"rea-message-channels-label",children:"本机接口地址"}),h("code",{children:selected.endpoint}),button("复制接口地址",()=>copy(selected.endpoint),{color:"ghost",icon:"copy",iconOnly:true})]}):null,
      hs("div",{className:"rea-message-channels-summary-list",children:[hs("div",{children:[h("span",{children:"获准用户"}),h("span",{children:(selected.allowFrom?.length??0)+" 人"})]}),hs("div",{children:[h("span",{children:"新桌面聊天"}),h("span",{children:selected.allowNewSessions?((selected.sessionMode??"work")==="chat"?"允许创建聊天":"允许创建工作会话"):"仅接续已绑定聊天"})]}),hs("div",{children:[h("span",{children:"聊天绑定"}),h("span",{children:bound.length+" 个"})]})]}),
      hs("div",{className:"rea-message-channels-inline-actions",children:[button("修改配置",async()=>edit(selected.kind,selected)),selected.kind==="api"?button("API 密钥",async()=>open("key",selected)):null]}),
      hs("details",{className:"rea-message-channels-disclosure",children:[h("summary",{children:"连接步骤"}),h("ol",{className:"rea-message-channels-instructions",children:connectionInstructions(selected.kind).map((text,index)=>h("li",{children:text},index))})]})
    ]});
    const bindingList=hs("div",{className:"rea-message-channels-detail-section",children:[h("p",{className:"rea-message-channels-detail-copy",children:"指定获准用户与平台会话接续哪个桌面聊天。"}),button("绑定桌面聊天",async()=>openBinding(selected),{icon:"add"}),bound.length?h("div",{className:"rea-message-channels-binding-list",children:bound.map(item=>hs("div",{className:"rea-message-channels-binding-row",children:[hs("div",{className:"rea-message-channels-binding-copy",children:[h("span",{className:"rea-message-channels-label",children:sessionTitle(item.sessionId)}),h("span",{className:"rea-message-channels-hint",children:short(item.actorId)+" · "+short(item.conversationId)})]}),h(Dropdown,{align:"end",triggerButton:h(Button,{type:"button",color:"ghost",size:"compact",uniform:true,disabled:busy,"aria-label":"绑定的更多操作",children:h(Icon,{name:"more"})}),children:[h(Menu.Item,{onSelect:()=>perform(()=>openDesktop({bindingKey:item.key})),children:"打开桌面聊天"}),h(Menu.Item,{onSelect:()=>perform(()=>openBinding(selected,item)),children:"修改绑定"}),h(Menu.Separator,{}),h(Menu.Item,{onSelect:()=>perform(()=>copy(item.actorId,"用户 ID 已复制。")),children:"复制用户 ID"}),h(Menu.Item,{onSelect:()=>perform(()=>copy(item.conversationId,"平台会话 ID 已复制。")),children:"复制平台会话 ID"}),h(Menu.Item,{onSelect:()=>perform(()=>copy(item.sessionId,"桌面 Session ID 已复制。")),children:"复制桌面 Session ID"}),h(Menu.Separator,{}),h(Menu.Item,{onSelect:()=>perform(async()=>setState(await bridge().request({type:"unbind",key:item.key}))),children:"解除绑定"})]})]},item.key))}):h("p",{className:"rea-message-channels-empty",children:"还没有聊天绑定。"})]});
    const activity=receipts.length?h("div",{className:"rea-message-channels-activity",children:receipts.slice(0,12).map(item=>hs("article",{className:"rea-message-channels-message",children:[hs("div",{className:"rea-message-channels-message-heading",children:[h("span",{className:"rea-message-channels-label",children:item.controlCommand==="approval"?(item.status==="completed"?"审批决定已处理":item.status==="failed"?"审批结果待检查":"审批决定处理中"):item.approvals?.length?"等待批准":item.controlCommand==="stop"?(item.status==="completed"?"停止指令已处理":item.status==="failed"?"停止结果待检查":"停止指令处理中"):item.status==="failed"?"执行失败":labels[item.status]??item.status}),h("time",{className:"rea-message-channels-hint",dateTime:new Date(item.createdAt).toISOString(),children:new Date(item.createdAt).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"})})]}),item.inputPreview?h("p",{className:"rea-message-channels-input-preview",children:item.inputPreview+(item.inputCharacters>item.inputPreview.length?"…":"")}):null,item.inputAttachments?h("p",{className:"rea-message-channels-hint",children:"附件："+item.inputAttachments+" 个"}):null,h("p",{className:"rea-message-channels-hint",children:short(item.actorId)+" · 回复："+(item.deliveryStatus==="failed"?"回复失败":labels[item.deliveryStatus]??item.deliveryStatus)}),item.error?h("p",{className:"rea-message-channels-message-error text-danger",children:item.error}):null,h(ChannelApprovals,{channelId:selected.id,receipt:item,request:input=>bridge().request(input),button,onDecision:approved=>{setNotice(approved?"已仅允许这次操作，原任务继续。":"已拒绝这次操作。");epoch.current++;bridge().request({type:"status"}).then(setState).catch(()=>{});}}),h(ChannelMessageContents,{key:selected.id+":"+item.id,channelId:selected.id,receipt:item,request:input=>bridge().request(input),button,openDesktop:()=>openDesktop({receiptId:item.id}),onSaved:()=>setNotice("结果文件已保存。"),onSent:result=>setNotice(result.platformAccepted?"文件已提交到原平台，实际接收请在原会话查看。":"结果文件已发送到原消息平台。") }),item.notice?hs("div",{className:"rea-message-channels-message-notice",children:[h("p",{className:"rea-message-channels-hint",children:item.notice.deliveryStatus==="sent"?"失败提醒已送达平台":item.notice.deliveryStatus==="available"?"调用方可读取失败提醒":item.notice.deliveryStatus==="pending"?"正在发送失败提醒":"失败提醒送达未确认"}),h("p",{className:"rea-message-channels-hint",children:item.notice.text}),item.notice.error?h("p",{className:"rea-message-channels-message-error text-danger",children:item.notice.error}):null]}):null,item.deliveryError?h("p",{className:"rea-message-channels-message-error text-danger",children:item.deliveryError}):null,item.stopError?h("p",{className:"rea-message-channels-message-error text-danger",children:item.stopError}):null,item.canStop?button("停止回复",()=>stopMessage(item),{color:"secondary"}):item.stopStatus==="requesting"||item.stopStatus==="requested"?h("p",{role:"status",className:"rea-message-channels-hint",children:item.stopStatus==="requesting"?"正在请求停止…":"已请求停止，等待回合结束。"}):null,hs("details",{className:"rea-message-channels-message-details",children:[h("summary",{children:"消息详情"}),hs("dl",{children:[h("dt",{children:"平台用户"}),h("dd",{children:item.actorId}),h("dt",{children:"平台会话"}),h("dd",{children:item.conversationId}),item.sessionId?h("dt",{children:"桌面 Session ID"}):null,item.sessionId?h("dd",{children:item.sessionId}):null,item.turnId?h("dt",{children:"桌面回合 ID"}):null,item.turnId?h("dd",{children:item.turnId}):null,item.firstTurnStatus?h("dt",{children:"首回合状态"}):null,item.firstTurnStatus?h("dd",{children:labels[item.firstTurnStatus]??item.firstTurnStatus}):null,item.firstTurnMessage?h("dd",{children:item.firstTurnMessage}):null]}),hs("div",{className:"rea-message-channels-inline-actions",children:[button("绑定此平台会话",()=>openBinding(selected,{actorId:item.actorId,conversationId:item.conversationId,sessionId:bound.find(value=>value.actorId===item.actorId&&value.conversationId===item.conversationId)?.sessionId??""}),{icon:"edit",disabled:!selected.allowFrom?.includes(item.actorId)}),item.sessionId?button("复制桌面 Session ID",()=>copy(item.sessionId),{icon:"copy",color:"ghost"}):null]})]})]},item.id))}):h("p",{className:"rea-message-channels-empty",children:"还没有接收到消息。连接后，执行与回复状态会显示在这里。"});
    dialog=channelDialog({title:channelTitle(selected.kind,selected.name),subtitle:selected.name===names[selected.kind]?"机器人连接、聊天绑定与最近消息。":names[selected.kind],onClose:close,isDismissalDisabled:busy,headerActions:more(selected),footer:button("完成",async()=>setModal(null)),children:hs("div",{className:"rea-message-channels-detail",children:[hs("nav",{className:"rea-message-channels-tabs","aria-label":"频道详情",children:[["overview","连接"],["bindings","聊天绑定"],["activity","最近消息"]].map(([value,text])=>h(Button,{type:"button",color:tab===value?"secondary":"ghost",size:"compact",disabled:busy,"aria-pressed":tab===value,onClick:()=>chooseTab(value),children:text},value))}),h("div",{className:"rea-message-channels-detail-body",children:tab==="overview"?overview:tab==="bindings"?bindingList:activity}),feedback()]})});
  }else if(modal==="bind"&&selected){
    const filtered=sessions.filter(item=>!sessionQuery||item.title?.toLocaleLowerCase().includes(sessionQuery.toLocaleLowerCase()));
    const input=(label,key)=>hs("div",{className:"rea-message-channels-field",children:[h("label",{htmlFor:fieldId+"-binding-"+key,className:"rea-message-channels-label",children:label}),h(Input,{id:fieldId+"-binding-"+key,variant:"outlined",value:binding[key],disabled:busy,autoComplete:"off",onChange:event=>setBinding(current=>({...current,[key]:event.target.value}))})]},key);
    dialog=channelDialog({title:channelTitle(selected.kind,bound.some(item=>item.actorId===binding.actorId&&item.conversationId===binding.conversationId)?"修改聊天绑定":"绑定桌面聊天"),subtitle:binding.actorId&&binding.conversationId?"平台用户和会话已带入；选择要接续的桌面聊天。":"指定平台用户、会话和要接续的桌面聊天。",onClose:()=>{if(!busyRef.current){setModal("details");setTab("bindings");setError("");}},isDismissalDisabled:busy,footer:hs("div",{className:"rea-message-channels-dialog-actions",children:[button("取消",async()=>{setModal("details");setTab("bindings");}),button("保存绑定",async()=>{setState(await bridge().request({type:"bind",binding:{...binding,channelId:selected.id}}));setTab("bindings");setModal("details");setNotice("已绑定所选桌面聊天。");},{color:"primary",disabled:!binding.actorId.trim()||!binding.conversationId.trim()||!binding.sessionId})]}),children:hs("div",{className:"rea-message-channels-form",children:[input("平台用户 ID","actorId"),input("平台会话 ID","conversationId"),hs("div",{className:"rea-message-channels-field",children:[h("span",{className:"rea-message-channels-label",children:"桌面聊天"}),h(Input,{variant:"outlined",value:sessionQuery,placeholder:"搜索聊天名称",disabled:busy,"aria-label":"搜索桌面聊天",onChange:event=>setSessionQuery(event.target.value)}),h(Dropdown,{contentWidth:"menuBounded",triggerButton:h(Button,{type:"button",color:"outline",size:"formField",disabled:busy,className:"rea-message-channels-session-select",children:binding.sessionId?sessionTitle(binding.sessionId):"选择桌面聊天"}),children:filtered.length?h(Menu.RadioGroup,{value:binding.sessionId,children:filtered.map(item=>h(Menu.RadioItem,{value:item.sessionId,onSelect:()=>setBinding(current=>({...current,sessionId:item.sessionId})),children:sessionLabel(item)},item.sessionId))}):h(Menu.Message,{children:"暂无匹配的桌面聊天"})}),button("刷新聊天列表",readSessions,{color:"ghost"}),h("p",{className:"rea-message-channels-hint",children:"未加载的聊天会尝试恢复；确认可用后才保存绑定。"})]}),feedback()]})});
  }else if(modal==="key"&&selected?.kind==="api"){
    dialog=channelDialog({title:"API 密钥",subtitle:selected.name,onClose:close,isDismissalDisabled:busy,footer:button("完成",async()=>{setModal(null);setApiKey("");setShowKey(false);}),children:hs("div",{className:"rea-message-channels-form",children:[h("p",{className:"rea-message-channels-detail-copy",children:"已保存的密钥不显示。生成新密钥后旧密钥失效，频道会断开，需要重新连接。"}),button("生成新 API 密钥",async()=>{const result=await bridge().request({type:"rotate-key",channelId:selected.id});setState(result.state);setApiKey(result.apiKey);setShowKey(false);setNotice("新密钥仅在本次显示，复制后请保存到调用服务。");}),apiKey?hs("div",{className:"rea-message-channels-field",children:[h("label",{htmlFor:fieldId+"-apiKey",className:"rea-message-channels-label",children:"新 API 密钥"}),h(Input,{id:fieldId+"-apiKey",variant:"outlined",type:showKey?"text":"password",value:apiKey,readOnly:true,autoComplete:"off"}),hs("div",{className:"rea-message-channels-inline-actions",children:[button(showKey?"隐藏密钥":"显示密钥",async()=>setShowKey(value=>!value),{color:"ghost"}),button("复制密钥",()=>copy(apiKey,"密钥已复制。"),{icon:"copy"})]})]}):null,feedback()]})});
  }else if(modal==="delete"&&selected){
    dialog=channelDialog({title:channelTitle(selected.kind,"删除频道？"),subtitle:selected.name,onClose:close,isDismissalDisabled:busy,footer:hs("div",{className:"rea-message-channels-dialog-actions",children:[button("取消",async()=>setModal(null)),button("删除频道",async()=>{setState(await bridge().request({type:"remove",channelId:selected.id}));setModal(null);setSelectedId(null);setNotice("频道已删除。");},{color:"dangerSolid"})]}),children:hs("div",{className:"rea-message-channels-form",children:[h("p",{className:"rea-message-channels-detail-copy",children:"频道将断开连接，本机的频道配置、绑定和消息记录会被移除。桌面聊天保留。"}),feedback()]})});
  }
  return hs(R.Fragment,{children:[h("link",{rel:"stylesheet",href:cssUrl,precedence:"default"}),h(SettingsContentLayout,{title:"消息频道",subtitle:"连接常用平台，让 ChatNPD 接收消息并回复。",className:"rea-message-channels-panel",contentClassName:"rea-message-channels-content",children:hs("div",{"data-chatnpd-message-channels":"",className:"rea-message-channels",children:[h("div",{className:"rea-message-channels-platforms",children:platformRows}),!loading&&!state.desktopReady?h("p",{role:"status",className:"rea-message-channels-page-hint",children:"桌面会话服务尚未就绪。配置可先保存，主聊天准备好后再连接。"}):null,!dialog?feedback():null]})}),dialog]});
}
