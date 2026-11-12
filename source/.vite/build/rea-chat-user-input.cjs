"use strict";
const {randomUUID}=require("node:crypto");
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const label=(value,max)=>typeof value==="string"&&value.trim()&&value.length<=max&&!value.includes("\0");
const definition={name:"request_user_input",label:"收集你的回答",description:"在当前回复中向用户收集1至3个具体问题，使用原版逐题表单；选项为label/description，选项可为空用于文字回答，可启用补充文字或多选。工具等待用户实际回答后把按原question id绑定的answers交回当前回合；不另发用户消息、不把默认选项当用户决定、不创建Goal或授予外部操作权限。只问完成当前任务必需的信息，不收集密码或连接凭据。",parameters:{type:"object",properties:{questions:{type:"array",minItems:1,maxItems:3,items:{type:"object",properties:{id:{type:"string",maxLength:100},header:{type:"string",maxLength:80},question:{type:"string",maxLength:2000},isOther:{type:"boolean"},isMultiSelect:{type:"boolean"},options:{type:"array",maxItems:8,items:{type:"object",properties:{label:{type:"string",maxLength:500},description:{type:"string",maxLength:2000}},required:["label","description"],additionalProperties:false}}},required:["id","question"],additionalProperties:false}}},required:["questions"],additionalProperties:false}};
function questionsOf(input){
  if(!object(input)||Object.keys(input).some(key=>key!=="questions")||!Array.isArray(input.questions)||input.questions.length<1||input.questions.length>3)throw Error("提问须包含1至3个有效问题");
  const ids=new Set();return input.questions.map(question=>{
    if(!object(question)||Object.keys(question).some(key=>!["id","header","question","options","isOther","isMultiSelect"].includes(key))
      ||!label(question.id,100)||ids.has(question.id)||!label(question.question,2000)||question.header!=null&&!label(question.header,80)
      ||question.isOther!=null&&typeof question.isOther!=="boolean"||question.isMultiSelect!=null&&typeof question.isMultiSelect!=="boolean")throw Error("问题标识或内容无效");
    ids.add(question.id);const names=new Set(),options=question.options??[];
    if(!Array.isArray(options)||options.length>8)throw Error("每个问题最多8个选项");
    const checked=options.map(option=>{
      if(!object(option)||Object.keys(option).some(key=>!["label","description"].includes(key))||!label(option.label,500)||names.has(option.label)
        ||typeof option.description!=="string"||option.description.length>2000||option.description.includes("\0"))throw Error("问题选项无效");
      names.add(option.label);return{label:option.label,description:option.description};
    });
    return{id:question.id,question:question.question.trim(),...(question.header?{header:question.header.trim()}:{}),options:checked,
      isOther:!checked.length||question.isOther!==false,isMultiSelect:question.isMultiSelect===true};
  });
}
function checkedDraft(questions,input){
  if(!object(input)||Object.keys(input).some(key=>!["answers","questionIndex"].includes(key))||!Array.isArray(input.answers)||input.answers.length!==questions.length
    ||!Number.isInteger(input.questionIndex)||input.questionIndex<0||input.questionIndex>=questions.length)throw Error("回答草稿标识无效");
  return{questionIndex:input.questionIndex,answers:questions.map((question,index)=>{
    const value=input.answers[index];if(!object(value)||Object.keys(value).some(key=>!["selectedOptionId","selectedOptionIds","freeformText"].includes(key)))throw Error("回答草稿无效");
    const selectedOptionId=value.selectedOptionId??null,freeformText=value.freeformText??null;
    if(selectedOptionId!==null&&!question.options.some(option=>option.label===selectedOptionId)||freeformText!==null&&(!question.isOther||typeof freeformText!=="string"||freeformText.length>4000||freeformText.includes("\0")))throw Error("回答不属于当前问题");
    const selectedOptionIds=question.isMultiSelect?(value.selectedOptionIds??(selectedOptionId===null?[]:[selectedOptionId])):undefined;
    if(question.isMultiSelect&&(!Array.isArray(selectedOptionIds)||selectedOptionIds.length>8||new Set(selectedOptionIds).size!==selectedOptionIds.length
      ||selectedOptionIds.some(id=>!question.options.some(option=>option.label===id))))throw Error("多选回答无效");
    return{selectedOptionId,freeformText,...(selectedOptionIds?{selectedOptionIds:[...selectedOptionIds]}:{})};
  })};
}
function answersOf(questions,draft){
  const checked=checkedDraft(questions,draft);
  return Object.fromEntries(questions.map((question,index)=>{
    const value=checked.answers[index],selected=question.isMultiSelect?value.selectedOptionIds:value.selectedOptionId?[value.selectedOptionId]:[];
    const custom=value.freeformText?.trim();return[question.id,{answers:[...selected,...(custom?[custom]:[])]}];
  }));
}
function createChatUserInput({ipcMain,trusted,store,running,events,emit}){
  const pending=new Map();
  function messageOf(row){const thread=store.read(row.threadId),message=thread.messages.find(message=>message.id===row.messageId&&message.requestId===row.requestId);if(!message)throw Error("提问已不属于当前回复");return{thread,message};}
  function publish(row,mutate){
    const thread=store.update(row.threadId,thread=>{const message=thread.messages.find(message=>message.id===row.messageId&&message.requestId===row.requestId);if(!message)throw Error("提问已不属于当前回复");mutate(message);});
    const message=thread.messages.find(message=>message.id===row.messageId);emit(row.sender,{type:"user-input",threadId:row.threadId,requestId:row.requestId,assistantId:row.messageId,userInputRequests:message.userInputRequests});
    return message.userInputRequests.find(item=>item.id===row.id);
  }
  function checkedRow(event,input){
    trusted(event);
    if(!object(input)||typeof input.id!=="string"||typeof input.inputId!=="string")throw Error("提问回答标识无效");
    const row=pending.get(input.inputId),task=running.get(input.id);
    if(!row||row.threadId!==input.id||row.sender!==event.sender||!events.isReader(event.sender,input.id)||task?.requestId!==row.requestId
      ||row.expiresAt<=Date.now()||row.sender.isDestroyed()||messageOf(row).thread.archived)throw Error("这份提问已结束或不属于当前聊天窗口");
    return row;
  }
  ipcMain.handle("rea:chat:user-input:draft",(event,input)=>{
    const row=checkedRow(event,input);if(Object.keys(input).some(key=>!["id","inputId","draft"].includes(key)))throw Error("提问草稿参数无效");
    const value=checkedDraft(row.questions,input.draft);return publish(row,message=>{const item=message.userInputRequests.find(item=>item.id===row.id);item.draft=value;item.draftUpdatedAt=Date.now();});
  });
  ipcMain.handle("rea:chat:user-input:answer",(event,input)=>{
    const row=checkedRow(event,input);if(Object.keys(input).some(key=>!["id","inputId","draft"].includes(key)))throw Error("提问回答参数无效");
    const draft=checkedDraft(row.questions,input.draft),answers=answersOf(row.questions,draft);
    row.finish("answered",{answers,draft});return{handled:true,inputId:row.id};
  });
  // The channel bridge uses the same pending row, saved draft and finish as
  // the desktop form. Its ownership proof never substitutes a renderer event.
  function channelSaved(row,message){
    const items=(message.userInputRequests??[]).filter(item=>item.id===row.id),item=items.length===1?items[0]:null;
    if(!item||message.role!=="assistant"||message.status!=="streaming"||item.threadId!==row.threadId||item.requestId!==row.requestId
      ||item.localMessageId!==row.messageId||item.toolCallId!==row.toolCallId||item.status!=="pending"||item.expiresAt!==row.expiresAt
      ||item.expiresAt<=Date.now()||JSON.stringify(item.questions)!==JSON.stringify(row.questions))throw Error("这份提问已结束或原问题已变化");
    const draft=checkedDraft(row.questions,item.draft),draftToken=require("node:crypto").createHash("sha256")
      .update(JSON.stringify([row.id,draft,item.draftUpdatedAt??null])).digest("hex");
    return{item,draft,draftToken};
  }
  function channelRow(proof,inputId){
    const row=pending.get(inputId),task=running.get(proof.threadId);
    if(!row||row.threadId!==proof.threadId||row.requestId!==proof.requestId||row.messageId!==proof.messageId||row.sender!==proof.sender
      ||!task||task!==proof.task||task.requestId!==row.requestId||task.sender!==row.sender||!task.controller?.signal
      ||task.controller.signal.aborted||row.sender.isDestroyed()||row.expiresAt<=Date.now())throw Error("这份提问已结束或不属于原频道回合");
    const {thread,message}=messageOf(row);if(thread.archived)throw Error("原聊天已归档，回答未提交");
    return{row,...channelSaved(row,message)};
  }
  const checkDraftToken=(saved,expected)=>{if(saved.draftToken!==expected)throw Error("桌面回答草稿已变化，请重新读取当前问题后再回答");};
  require("./rea-channel-chat-user-input.cjs").registerChannelChatUserInputs({store,running,
    readPending(proof){
      return [...pending.values()].filter(row=>row.threadId===proof.threadId&&row.requestId===proof.requestId&&row.messageId===proof.messageId)
        .map(row=>{const saved=channelRow(proof,row.id);return{inputId:row.id,turnId:row.requestId,questions:structuredClone(row.questions),
          expiresAt:row.expiresAt,draft:saved.draft,draftToken:saved.draftToken};});
    },
    draftOwned(proof,input){
      const saved=channelRow(proof,input.inputId);checkDraftToken(saved,input.expectedDraftToken);
      const draft=checkedDraft(saved.row.questions,input.draft);
      publish(saved.row,message=>{const current=channelSaved(saved.row,message);checkDraftToken(current,input.expectedDraftToken);
        current.item.draft=draft;current.item.draftUpdatedAt=Date.now();});
      const next=channelRow(proof,input.inputId);return{handled:true,inputId:saved.row.id,turnId:saved.row.requestId,draft:next.draft,draftToken:next.draftToken};
    },
    answerOwned(proof,input){
      const saved=channelRow(proof,input.inputId);checkDraftToken(saved,input.expectedDraftToken);
      const draft=checkedDraft(saved.row.questions,input.draft),answers=answersOf(saved.row.questions,draft);
      if(saved.row.questions.some(question=>!answers[question.id].answers.length))throw Error("请先明确回答每个问题，再提交这份表单");
      saved.row.finish("answered",{answers,draft});
      const item=messageOf(saved.row).message.userInputRequests?.find(item=>item.id===saved.row.id);
      if(pending.has(saved.row.id)||item?.status!=="answered"||JSON.stringify(item.answers)!==JSON.stringify(answers)
        ||JSON.stringify(item.draft)!==JSON.stringify(draft))throw Error("原回合的回答结果未确认，请在桌面查看");
      return{handled:true,inputId:saved.row.id,turnId:saved.row.requestId};
    }
  });
  return{definition,request(input,{threadId,requestId,assistantId,toolCallId,signal}){
    const questions=questionsOf(input),task=running.get(threadId),sender=task?.sender;
    if(!task||task.requestId!==requestId||!sender||sender.isDestroyed()||signal?.aborted)throw Error("当前回复已结束，提问未发出");
    const {thread,message}=messageOf({threadId,messageId:assistantId,requestId});
    if(thread.archived||message.status!=="streaming"||[...pending.values()].some(row=>row.threadId===threadId)
      ||(message.userInputRequests??[]).length>=16)throw Error("当前回复不能添加这份提问");
    const id=randomUUID(),createdAt=Date.now(),row={id,threadId,requestId,messageId:assistantId,toolCallId,questions,sender,expiresAt:createdAt+5*60*1000};
    return new Promise((resolve,reject)=>{
      const finish=(status,value={})=>{
        if(!pending.has(id))return;
        pending.delete(id);clearTimeout(timer);signal?.removeEventListener("abort",abort);sender.removeListener("destroyed",abort);
        try{publish(row,message=>{const item=message.userInputRequests.find(item=>item.id===id);item.status=status;item.completedAt=Date.now();if(value.answers)item.answers=value.answers;if(value.draft)item.draft=value.draft;});}
        catch(error){reject(error);return;}
        resolve({status:status==="answered"?"complete":"unavailable",source:"user-input",inputId:id,assistantId,toolCallId,
          ...(value.answers?{answers:value.answers}:{}),...(status!=="answered"?{reason:status}:{}),questions});
      };
      const abort=()=>finish(signal?.reason?.code==="USER_STOP"?"stopped":"interrupted"),timer=setTimeout(()=>finish("expired"),5*60*1000);timer.unref();row.finish=finish;pending.set(id,row);
      signal?.addEventListener("abort",abort,{once:true});sender.once("destroyed",abort);
      try{publish(row,message=>{message.userInputRequests=[...(message.userInputRequests??[]),{id,threadId,requestId,localMessageId:assistantId,toolCallId,questions,status:"pending",createdAt,expiresAt:row.expiresAt,
        draft:{questionIndex:0,answers:questions.map(()=>({selectedOptionId:null,freeformText:null}))}}];});}
      catch(error){pending.delete(id);clearTimeout(timer);signal?.removeEventListener("abort",abort);sender.removeListener("destroyed",abort);reject(error);}
      if(signal?.aborted||sender.isDestroyed())abort();
    });
  }};
}
module.exports={definition,questionsOf,checkedDraft,answersOf,createChatUserInput};
