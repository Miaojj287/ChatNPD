import {channelReceiptText} from "./rea-channel-receipts-readable.js";
import {channelTextPartsReceiptText} from "./rea-channel-receipt-parts-readable.js";
import {channelReceiptQueryText} from "./rea-channel-receipt-query-readable.js";
import {YNt as jsxRuntime, XVt as reactRuntime} from "./app-shared-2cae01273bae.js";
const messageOf=error=>String(error?.message||"消息内容暂时无法读取，请打开桌面聊天查看。").replace(/^Error invoking remote method '[^']+': (?:Error: )?/,"").slice(0,2000);

export function ChannelMessageContents({channelId,receipt,request,button,openDesktop,onSaved,onSent}){
 const R=reactRuntime(),J=jsxRuntime(),h=J.jsx,hs=J.jsxs;
 const [expanded,setExpanded]=R.useState(false),[content,setContent]=R.useState(null),[loading,setLoading]=R.useState(false),[error,setError]=R.useState("");
 const epoch=R.useRef(0),requestRef=R.useRef(request),pending=R.useRef(false);requestRef.current=request;
 R.useEffect(()=>{
  const version=++epoch.current;pending.current=false;
  if(!expanded)return;
  setLoading(true);setError("");setContent(null);
  Promise.resolve().then(()=>requestRef.current({type:"read-message",channelId,receiptId:receipt.id})).then(result=>{
   if(epoch.current!==version)return;
   if(result.receiptId!==receipt.id)throw Error("消息记录已变化，请重新打开。");
   setContent(result);
  }).catch(cause=>{if(epoch.current===version)setError(messageOf(cause));}).finally(()=>{if(epoch.current===version)setLoading(false);});
  return()=>{epoch.current++;};
 },[expanded,channelId,receipt.id,receipt.updatedAt]);
 const more=async()=>{
  if(pending.current||loading||content?.pagination?.nextCursor==null)return;
  const version=epoch.current,cursor=content.pagination.nextCursor;pending.current=true;setLoading(true);setError("");
  try{
   const result=await requestRef.current({type:"read-message",channelId,receiptId:receipt.id,cursor});
   if(epoch.current!==version)return;
   if(result.receiptId!==receipt.id||result.replyError||result.pagination?.cursor!==cursor||result.pagination.totalCharacters!==content.pagination.totalCharacters)throw Error(result.replyError?.message||"回复内容已变化，请重新打开。");
   setContent(current=>current?.pagination?.nextCursor===cursor?{...result,text:current.text+result.text}:current);
  }catch(cause){if(epoch.current===version)setError(messageOf(cause));}
  finally{if(epoch.current===version){pending.current=false;setLoading(false);}}
 };
 const queryFile=async(file)=>{
  const query=file.receiptStatusQuery;if(!query?.available||pending.current)return;
  const version=epoch.current,operationId=crypto.randomUUID();pending.current=true;setError("");
  try{
   const result=await requestRef.current({type:"query-output-receipt",channelId,receiptId:receipt.id,outputId:file.id,operationId,expectedRevision:query.revision});
   if(epoch.current!==version)return;
   if(result?.handled!==true||result.operationId!==operationId||result.receiptId!==receipt.id||result.outputId!==file.id||!Number.isSafeInteger(result.query?.revision))throw Error("本次回执查询结果未确认，请查看原平台；不会自动重试。");
   setContent(current=>current?{...current,outputFiles:current.outputFiles.map(row=>row.id===file.id?{...row,receiptStatusQuery:result.query}:row)}:current);
  }catch(cause){if(epoch.current===version)setError(messageOf(cause));}
  finally{if(epoch.current===version)pending.current=false;}
 };
 const section=(title,text)=>hs("section",{className:"rea-message-channels-record-section",children:[h("h3",{className:"rea-message-channels-section-label",children:title}),h("pre",{className:"rea-message-channels-record-text",children:text})]});
 const userInput=(content?.userInputRequests??receipt.userInputRequests??[]).find(row=>row.expiresAt>Date.now());
 const desktopInputNotice=content?.desktopInputNotice??receipt.desktopInputNotice;
 const replyMessage=content?.replyError?.message||content?.notice?.text||content?.error||desktopInputNotice||(userInput?.status==="unconfirmed"?"回答结果未确认，请打开对应桌面聊天查看；不会自动重复提交。":userInput?.notificationStatus==="failed"?"问题提示送达原平台的结果未确认，请在桌面查看当前问题；此处不会自动重发。":userInput?"任务正在等待你的回答。可在原消息平台按题回复，或打开桌面聊天使用原提问表单。":(["queued","running"].includes(receipt.status)?"回复完成后可在这里查看。":receipt.status==="stopped"?"回复已停止，可打开桌面聊天查看已生成的内容。":"此记录没有保存的文本回复。"));
 return hs("div",{className:"rea-message-channels-record",children:[
  hs("div",{className:"rea-message-channels-inline-actions",children:[button(expanded?"收起内容":"查看消息与回复",async()=>setExpanded(value=>!value),{color:"secondary"}),receipt.sessionId?button("打开桌面聊天",openDesktop,{color:"secondary"}):null]}),
  expanded?hs("div",{className:"rea-message-channels-record-content",children:[
   content?.outputFiles?.length?hs("section",{className:"rea-message-channels-record-section",children:[h("h3",{className:"rea-message-channels-section-label",children:"结果文件"}),...content.outputFiles.map(file=>hs("div",{className:"rea-message-channels-output-file",children:[
    hs("div",{children:[h("p",{className:"rea-message-channels-label",children:file.name}),h("p",{className:"rea-message-channels-hint",children:(file.bytes<1024?file.bytes+" B":(file.bytes/1024).toFixed(1)+" KB")+(file.source.server?" · "+file.source.server:"")})]}),
    hs("div",{className:"rea-message-channels-inline-actions",children:[button("保存文件",async()=>{const result=await requestRef.current({type:"save-output",channelId,receiptId:receipt.id,outputId:file.id});if(result.saved)onSaved?.();},{color:"secondary"}),receipt.canSendOutput?button((receipt.outputDeliveries??content.outputDeliveries)?.[file.id]?.status==="sent"?((receipt.outputDeliveries??content.outputDeliveries)?.[file.id]?.platformAccepted?"已提交到平台":"文件已发送"):(receipt.outputDeliveries??content.outputDeliveries)?.[file.id]?.status==="sending"?"正在发送":"发回原平台",async()=>{const result=await requestRef.current({type:"send-output",channelId,receiptId:receipt.id,outputId:file.id});if(result.sent)onSent?.(result);},{color:"ghost",disabled:file.outputAvailability?.available===false||(receipt.outputDeliveries??content.outputDeliveries)?.[file.id]!=null}):null]}),
    receipt.canSendOutput&&file.outputAvailability?.available===false&&!(receipt.outputDeliveries??content.outputDeliveries)?.[file.id]?h("p",{className:"rea-message-channels-hint",children:file.outputAvailability.reason}):null,
    (receipt.outputDeliveries??content.outputDeliveries)?.[file.id]?.status==="unconfirmed"?h("p",{className:"rea-message-channels-hint",children:"文件发送结果未确认，请检查原平台；不会重复上传。"}):null,
    (()=>{const ack=(content?.platformReceipts??receipt.platformReceipts)?.outputs?.find(row=>row.outputId===file.id)?.receipt;const text=channelReceiptText(ack);return text?section("平台文件回执",text):null;})(),
    file.receiptStatusQuery?hs("div",{className:"rea-message-channels-record-section",children:[channelReceiptQueryText(file.receiptStatusQuery)?section("文件消息状态查询",channelReceiptQueryText(file.receiptStatusQuery)):null,
      file.receiptStatusQuery.available?button("查询回执状态",()=>queryFile(file),{color:"ghost"}):null]}):null
   ]},file.id))]}):null,
   content?.outputFileWarnings?.length?h("p",{className:"rea-message-channels-hint",children:content.outputFileWarnings.join(" ")}):null,
   content?hs(R.Fragment,{children:[content.input?.available?section("收到的消息",content.input.text||"此消息只有附件，没有文字。"):h("p",{className:"rea-message-channels-hint",children:content.input?.message||"这条记录未保存提问原文。"}),
    userInput?.question?section(`待回答问题（${userInput.questionIndex+1}/${userInput.questionCount}）`,userInput.question.question+(userInput.question.options?.length?"\n\n"+userInput.question.options.map((option,index)=>`${index+1}. ${option.label}${option.description?" — "+option.description:""}`).join("\n"):"")):null,
    userInput?.answerMode==="single-or-other"?h("p",{className:"rea-message-channels-hint",children:"工作会话每题选择一个选项，或填写允许的“其他”答案；不会同时提交选项和额外文字。保密问题在桌面处理。"}):null,
    userInput?.expirySource==="channel-lease"?h("p",{className:"rea-message-channels-hint",children:"此处期限仅限制频道回答入口。入口过期后可在对应桌面聊天处理，不会自动取消或回答原问题。"}):null,
    (()=>{const receipts=content?.platformReceipts??receipt.platformReceipts;const text=channelTextPartsReceiptText(receipts?.textParts)||channelReceiptText(receipts?.text);return text?section("平台回复回执",text):null;})(),
    typeof content.text==="string"&&content.text.length?section("桌面回复",content.text):h("p",{role:"status",className:"rea-message-channels-hint",children:replyMessage}),
    hs("div",{className:"rea-message-channels-inline-actions",children:[content.pagination?.nextCursor!=null?button("继续读取回复",more,{disabled:loading,loading,color:"secondary"}):content.pagination?.complete&&content.text?button("复制回复",async()=>navigator.clipboard.writeText(content.text),{color:"ghost"}):null]}),
    content.pagination?.nextCursor!=null?h("p",{className:"rea-message-channels-hint",children:"较长回复分段读取；当前尚未显示全部内容。"}):null]}) :null,
   loading?h("p",{role:"status",className:"rea-message-channels-hint",children:"正在读取消息内容…"}):null,
   error?hs("div",{role:"alert",className:"rea-message-channels-feedback text-danger",children:[error,h("p",{className:"rea-message-channels-hint",children:"可以收起后重新打开，或查看对应桌面聊天。"})]}):null
  ]}):null
 ]});
}
