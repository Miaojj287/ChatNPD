import { Sr as QuestionCard, Cr as initializeQuestionCard } from "./app-primary-7d7313419f84.js";
import { reaOriginalPlanSummary as PlanSummary, initializeOriginalPlanSummary } from "./plan-summary-item-content-cb9812456f68.js";
import { PlanSidePanelTabContent } from "./plan-tab-content-4d0878b5b840.js";
import { t as MarkdownEditor, n as initializeMarkdownEditor } from "./writing-block-markdown-editor-bebfb6d252e5.js";
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles } from "./app-shared-2cae01273bae.js";
import { saveChatBeforeNavigation } from "./rea-chat-navigation.js";
import { applyChatPlanUpdate } from "./rea-chat-reply-state.js";

export function readProposedPlan(message,threadId){
 const plan=message?.proposedPlan;
 return message?.role==="assistant"&&plan?.version===1&&plan.threadId===threadId&&plan.localMessageId===message.id
  &&plan.requestId===message.requestId&&typeof plan.content==="string"&&Number.isSafeInteger(plan.revision)?plan:null;
}
export function pendingProposedPlan(thread){const message=thread?.messages?.at(-1),plan=readProposedPlan(message,thread?.id);return message?.status==="complete"&&plan?.status==="pending"?plan:null;}
export const planRequest=plan=>({id:plan.threadId,messageId:plan.localMessageId,planId:plan.id,expectedRevision:plan.revision});
export function mergePlanResult(thread,plan){return applyChatPlanUpdate(thread,{type:"plan-updated",threadId:plan.threadId,messageId:plan.localMessageId,requestId:plan.requestId,operationId:plan.id,plan,updatedAt:plan.updatedAt});}

export function ChatPlanSummary({React,message,threadId,onOpen}){
 const plan=readProposedPlan(message,threadId);if(!plan)return null;initializeOriginalPlanSummary();const h=React.createElement;
 const state={implemented:"已选择实施",feedback:"已提交反馈",dismissed:"已关闭实施请求",superseded:"已继续下一回合",interrupted:"方案回合已中断，保留收到内容"}[plan.status];
 return h("div",{"data-chatnpd-proposed-plan":plan.id,className:"min-w-0 py-2"},h(PlanSummary,{item:{content:plan.content,completed:plan.status!=="drafting"},conversationId:threadId,showOpenButton:false,isThreadPreview:true,
  onOpenInSidePanel:()=>onOpen(plan)}),state?h("p",{className:"pt-1 text-xs text-tertiary"},state):null);
}

export function ChatPlanDecision({React,plan,api,isCurrent,onDecision,disabled=false}){
 initializeQuestionCard();const h=React.createElement,[busy,setBusy]=React.useState(false),[error,setError]=React.useState("");
 const current=React.useRef(plan);current.current=plan;const draft=React.useRef(plan.answerDraft??{questionIndex:0,answers:[{selectedOptionId:null,freeformText:null}]});
 const pending=React.useRef(Promise.resolve()),lastSaved=React.useRef(JSON.stringify(draft.current)),timer=React.useRef(null),alive=React.useRef(true);
 const active=()=>alive.current&&isCurrent()&&current.current.id===plan.id;
 function persist(){if(timer.current!=null){clearTimeout(timer.current);timer.current=null;}if(!active())return pending.current;
  const value=structuredClone(draft.current),key=JSON.stringify(value);if(key===lastSaved.current)return pending.current;
  const operation=pending.current.catch(()=>{}).then(async()=>{if(!active())return;await api.planDraft({...planRequest(current.current),draft:value});lastSaved.current=key;});pending.current=operation;return operation;
 }
 React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;if(timer.current!=null)clearTimeout(timer.current);};},[]);
 React.useLayoutEffect(()=>saveChatBeforeNavigation(()=>persist()),[plan.id]);
 async function decide(action,answers){if(!active()||busy||disabled)return;setBusy(true);setError("");
  try{if(answers){draft.current={questionIndex:0,answers};await persist();}if(active())await onDecision(current.current,action,answers?.[0]?.freeformText?.trim());}
  catch(e){if(active())setError(e.message??"计划操作尚未完成，请重试");}finally{if(active())setBusy(false);}
 }
 return h("div",{"data-chatnpd-plan-decision":plan.id,className:"min-w-0",inert:busy||disabled||undefined},h(QuestionCard,{productSurface:"work",isImmediateResponse:true,isPlanMode:true,mentionContext:null,
  questionAndOptions:[{question:"实施这个计划？",isOther:true,options:[{id:"implement-plan",value:"是，实施这个计划"}]}],
  initialDraft:plan.answerDraft??draft.current,onDraftChange:value=>{draft.current=value;if(timer.current!=null)clearTimeout(timer.current);timer.current=setTimeout(()=>void persist().catch(e=>{if(active())setError(e.message);}),250);},
  otherPlaceholder:"补充修改意见",freeformPlaceholder:"告诉我计划还需要怎样调整",freeformMaxLength:4000,submissionDisabled:busy||disabled,
  onSubmit:answers=>void decide(answers[0]?.selectedOptionId==="implement-plan"?"implement":answers[0]?.freeformText?.trim()?"feedback":"dismiss",answers),
  onEscapeDismiss:()=>void decide("dismiss"),
 }),error?h("p",{role:"alert",className:"px-4 pb-2 text-sm text-danger"},error):null);
}

export function ChatPlanPanel({React,plan,api,isCurrent,onSaved,registerEditor,onClose,editable=false}){
 initializeButton();initializeButtonStyles();initializeMarkdownEditor();const h=React.createElement;
 const [loaded,setLoaded]=React.useState(null),[editing,setEditing]=React.useState(false),[saving,setSaving]=React.useState(false),[error,setError]=React.useState("");
 const [tabState,setTabState]=React.useState({planKey:plan.id,scrollTop:0}),editor=React.useRef(null),draft=React.useRef(null),saved=React.useRef(plan),current=React.useRef(null),pending=React.useRef(Promise.resolve()),alive=React.useRef(true),load=React.useRef(null);
 current.current={plan,isCurrent,onSaved,editable};if(plan.revision>saved.current.revision)saved.current=plan;
 const active=()=>alive.current&&current.current.isCurrent()&&current.current.plan.id===plan.id;
 React.useEffect(()=>{alive.current=true;load.current=api.planRead(planRequest(saved.current)).then(value=>{if(active()){saved.current=value;draft.current=value.content;setLoaded(value);}}).catch(e=>{if(active())setError(e.message);throw e;});void load.current.catch(()=>{});return()=>{alive.current=false;};},[plan.id]);
 function save(){
  const operation=pending.current.catch(()=>{}).then(async()=>{await load.current;if(!active())throw Error("计划已离开当前窗口");
   const content=editor.current?.getMarkdown()??draft.current;if(content===saved.current.content)return saved.current;if(!current.current.editable)throw Error("当前计划不能编辑");
   setSaving(true);setError("");try{const result=await api.planSave({...planRequest(saved.current),content});saved.current=result;draft.current=content;if(active()){setLoaded(result);current.current.onSaved(result);}return result;}
   catch(e){if(active())setError(e.message??"计划尚未保存，请重试");throw e;}finally{if(active())setSaving(false);}
  });pending.current=operation;return operation;
 }
 React.useLayoutEffect(()=>registerEditor(plan.id,save),[plan.id]);
 React.useLayoutEffect(()=>saveChatBeforeNavigation(()=>save()),[plan.id]);
 async function close(){try{await save();if(active())onClose();}catch{}}
 const body=loaded?editing?h(MarkdownEditor,{ref:editor,editorKey:plan.id,markdown:draft.current,ariaLabel:"编辑待实施计划",editable:editable&&!saving,placeholder:"编写计划",className:"min-h-full",editorClassName:"text-size-chat",
  onChange:value=>{draft.current=value;},onBlur:()=>void save().catch(()=>{})}):h(PlanSidePanelTabContent,{content:loaded.content,conversationId:plan.threadId,planKey:plan.id,tabState,setTabState,renderSlots:({content})=>content}):h("p",{role:"status",className:"px-4 py-2 text-sm text-tertiary"},error?"计划暂时无法读取":"正在读取计划…");
 return h("div",{"data-chatnpd-plan-panel":plan.id,className:"flex h-full min-h-0 flex-col"},h("div",{className:"flex shrink-0 items-center gap-2 border-b border-default px-4 py-2"},
  editable?h(Button,{color:"ghost",disabled:!loaded||saving,onClick:()=>{if(editing)void save().then(()=>{if(active())setEditing(false);}).catch(()=>{});else setEditing(true);}},editing?"查看":"编辑计划"):null,
  editing?h(Button,{color:"ghost",disabled:saving,onClick:()=>void save().catch(()=>{})},saving?"正在保存…":"保存计划"):null,
  h(Button,{color:"ghost",onClick:()=>void close(),disabled:saving},"关闭")),
  error?h("p",{role:"alert",className:"shrink-0 px-4 py-2 text-sm text-danger"},error):null,
  h("div",{className:editing?"min-h-0 flex-1 overflow-y-auto px-4 py-3":"min-h-0 flex-1 px-3 py-2"},body));
}
