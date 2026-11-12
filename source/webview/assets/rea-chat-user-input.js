import { Sr as OriginalQuestionCard, Cr as initializeOriginalQuestionCard } from "./app-primary-7d7313419f84.js";
import { reaOriginalUserInputSummary as OriginalInputSummary, initializeOriginalUserInputSummary } from "./subagent-activity-chip-group-a0fc2223efe0.js";
import { saveChatBeforeNavigation } from "./rea-chat-navigation.js";

export function pendingChatUserInput(message,threadId){
  if(message?.role!=="assistant"||message.status!=="streaming")return null;
  return (message.userInputRequests??[]).find(input=>input.status==="pending"&&input.threadId===threadId
    &&input.localMessageId===message.id&&input.requestId===message.requestId&&Array.isArray(input.questions)&&input.questions.length>0)??null;
}

export function ChatUserInput({React,request,api,isCurrent,disabled=false,onStop}){
  initializeOriginalQuestionCard();const h=React.createElement;
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState("");
  const draft=React.useRef(request.draft),lastSaved=React.useRef(JSON.stringify(request.draft)),timer=React.useRef(null),pending=React.useRef(Promise.resolve()),mounted=React.useRef(false);
  const current=React.useRef(null);current.current={request,isCurrent,disabled};
  const active=()=>mounted.current&&current.current.isCurrent?.()===true&&current.current.request.id===request.id;
  function persist(){
    if(timer.current!=null){clearTimeout(timer.current);timer.current=null;}
    if(!active())return pending.current;
    const value=structuredClone(draft.current),key=JSON.stringify(value);
    if(key===lastSaved.current)return pending.current;
    const operation=pending.current.catch(()=>{}).then(async()=>{
      if(!active())return;
      await api.userInputDraft({id:request.threadId,inputId:request.id,draft:value});lastSaved.current=key;
    });
    pending.current=operation;return operation;
  }
  React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;if(timer.current!=null)clearTimeout(timer.current);};},[]);
  React.useLayoutEffect(()=>saveChatBeforeNavigation(()=>persist()),[request.id]);
  const changed=value=>{
    draft.current=value;if(timer.current!=null)clearTimeout(timer.current);
    timer.current=setTimeout(()=>{timer.current=null;void persist().catch(e=>{if(active())setError(e.message??"回答草稿暂未保存，请重试");});},250);
  };
  async function submit(answers){
    if(busy||disabled||!active())return;setBusy(true);setError("");
    draft.current={answers,questionIndex:request.questions.length-1};
    try{await persist();if(active())await api.userInputAnswer({id:request.threadId,inputId:request.id,draft:draft.current});}
    catch(e){if(active())setError(e.message??"回答尚未送达，请重试");}
    finally{if(active())setBusy(false);}
  }
  const questions=request.questions.map(question=>({question:question.question,isOther:question.isOther,isMultiSelect:question.isMultiSelect,
    isSecret:false,options:question.options.map(option=>({id:option.label,value:option.label,description:option.description||null}))}));
  return h("div",{"data-chatnpd-user-input":request.id,className:"min-w-0",inert:busy||disabled||undefined},
    h(OriginalQuestionCard,{productSurface:"work",isImmediateResponse:true,mentionContext:null,questionAndOptions:questions,
      initialDraft:request.draft,onDraftChange:changed,onSubmit:answers=>void submit(answers),submissionDisabled:busy||disabled,
      otherPlaceholder:"补充你的回答",freeformPlaceholder:"输入你的回答",freeformMaxLength:4000,submitLabel:"提交回答",
      onEscapeDismiss:()=>{if(active()&&!busy&&!disabled)onStop?.();},
    }),error?h("p",{role:"alert",className:"px-4 pb-2 text-sm text-danger"},error):null,
  );
}

export function ChatUserInputHistory({React,message,threadId}){
  const records=(message.userInputRequests??[]).filter(input=>input.threadId===threadId&&input.localMessageId===message.id&&input.requestId===message.requestId);
  if(!records.length)return null;initializeOriginalUserInputSummary();const h=React.createElement;
  return h("div",{className:"min-w-0","data-chatnpd-user-input-history":message.id},...records.map(input=>h("div",{key:input.id,className:"py-1"},
    h(OriginalInputSummary,{item:{type:"user-input-response",requestId:input.id,completed:input.status!=="pending",
      questionsAndAnswers:input.questions.map(question=>({id:question.id,header:question.header,question:question.question,
        answers:input.answers?.[question.id]?.answers??[]}))}}),
    ["stopped","interrupted","expired"].includes(input.status)?h("span",{className:"text-xs text-tertiary"},
      input.status==="expired"?"提问已过期，未收到新的回答":input.status==="stopped"?"回复已停止，保留提问与草稿":"回复已中断，保留提问与草稿"):null,
  )));
}
