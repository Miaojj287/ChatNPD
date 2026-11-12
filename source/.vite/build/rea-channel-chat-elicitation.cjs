"use strict";
const {randomUUID,randomBytes,createHmac}=require("node:crypto");
const {schemaOf,contentOf}=require("./rea-chat-elicitation-schema.cjs");
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX=/^[a-f0-9]{64}$/;
const NOTICE="这份插件表单请在桌面处理。频道会继续等待同一任务的最终结果。";
const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const own=(v,k)=>Object.hasOwn(v,k);
const clone=v=>JSON.parse(JSON.stringify(v));
const sensitive=/(?:password|passwd|passcode|secret|token|api[ _-]?key|credential|authorization|authentication|cookie|\botp\b|private[ _-]?key|密码|口令|密钥|凭据|验证码|身份证|银行卡|私钥|令牌|\/Users\/[^\s/]+|\bBearer\s+\S+|\bsk[-_][A-Za-z0-9_-]{12,}|https?:\/\/[^/\s]*@)/i;
function fail(message,code="channel_form_invalid",definitelyNotSubmitted=true){return Object.assign(Error(message),{code,status:409,definitelyNotSubmitted,operationRejected:definitelyNotSubmitted,submitted:!definitelyNotSubmitted});}
function text(value,max){return typeof value==="string"&&value.length<=max&&!value.includes("\0");}
function stable(value){if(Array.isArray(value))return value.map(stable);if(object(value))return Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])]));return value;}
const same=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
function choices(field){
 if(Array.isArray(field.enum))return field.enum.map((value,index)=>({value,title:field.enumNames?.[index]??String(value)}));
 const rows=field.oneOf??field.anyOf;
 return Array.isArray(rows)?rows.map(row=>({value:row.const,title:row.title??String(row.const)})):null;
}
function safeSchema(raw){
 let schema;try{schema=schemaOf(raw);}catch{throw fail(NOTICE,"channel_form_desktop_only");}
 const entries=Object.entries(schema.properties);
 if(entries.length>16)throw fail(NOTICE,"channel_form_desktop_only");
 for(const [name,field] of entries){
  if(sensitive.test(name)||[field.title,field.description].some(v=>typeof v==="string"&&sensitive.test(v)))throw fail(NOTICE,"channel_form_desktop_only");
  if(field.title!=null&&!text(field.title,120)||field.description!=null&&!text(field.description,600))throw fail(NOTICE,"channel_form_desktop_only");
  if(typeof field.default==="string"&&sensitive.test(field.default))throw fail(NOTICE,"channel_form_desktop_only");
  const options=choices(field.type==="array"?field.items:field);
  if(options&&(options.length>32||options.some(o=>!text(o.title,160)||sensitive.test(o.title)||sensitive.test(String(o.value)))))throw fail(NOTICE,"channel_form_desktop_only");
 }
 return schema;
}
function channelFormEligibility(params){
 try{
  if(!object(params)||(params.mode??"form")!=="form"||Object.keys(params).some(k=>!["mode","message","requestedSchema","_meta"].includes(k))
   ||!text(params.message,8000)||!params.message.trim()||sensitive.test(params.message)
   ||params._meta!=null&&(!object(params._meta)||Object.keys(params._meta).length))return{eligible:false};
  const raw=params.requestedSchema;
  if(!object(raw)||Object.keys(raw).some(k=>!["type","properties","required","additionalProperties"].includes(k))
   ||raw.additionalProperties!=null&&raw.additionalProperties!==false)return{eligible:false};
  for(const field of Object.values(raw.properties??{})){
   const rows=field?.type==="array"?field.items?.anyOf:field?.oneOf;
   if(rows&&(!Array.isArray(rows)||rows.some(v=>!object(v)||Object.keys(v).some(k=>!["const","title"].includes(k)))))return{eligible:false};
  }
  safeSchema(raw);return{eligible:true};
 }catch{return{eligible:false};}
}
function parseChannelFormReply(form,body){
 if(!object(form)||!Array.isArray(form.fields)||!text(body,24000))throw fail("请重新读取当前表单。");
 const command=body.trim();
 if(command==="/表单")return{kind:"read"};
 const actions={"/提交":"accept","/拒绝":"decline","/取消":"cancel"};
 if(own(actions,command))return{kind:"action",action:actions[command]};
 if(sensitive.test(body))throw fail(NOTICE,"channel_form_desktop_only");
 const match=command.match(/^([1-9]\d*)\s*=\s*([\s\S]+)$/);
 if(!match)throw fail('请按“字段序号 = JSON值”回答，全部保存后发送 /提交；/表单可重新读取。');
 const field=form.fields.find(v=>v.index===Number(match[1]));
 if(!field)throw fail("这个字段序号不属于当前表单。");
 let value;try{value=JSON.parse(match[2]);}catch{throw fail("字段值须为有效JSON；文字请使用双引号。");}
 const option=v=>{
  if(typeof v==="number"&&Number.isInteger(v))return field.options?.find(o=>o.index===v)?.optionId;
  if(typeof v==="string"&&field.options?.some(o=>o.optionId===v))return v;
  return undefined;
 };
 if(value===null){if(field.required)throw fail("必填字段不能留空。");}
 else if(field.type==="single"){value=option(value);if(!value)throw fail("请选择该字段明确的选项序号。");}
 else if(field.type==="multi"){
  if(!Array.isArray(value)||value.length>32)throw fail("多选字段须为选项序号数组。");
  value=value.map(option);if(value.some(v=>!v)||new Set(value).size!==value.length)throw fail("多选序号无效或重复。");
 }else if(field.type==="text"){
  if(!text(value,16384)||sensitive.test(value))throw fail(NOTICE,"channel_form_desktop_only");
 }else if(field.type==="boolean"){if(typeof value!=="boolean")throw fail("这个字段须回答true或false。");}
 else if(field.type==="number"||field.type==="integer"){
  if(typeof value!=="number"||!Number.isFinite(value)||Object.is(value,-0)||field.type==="integer"&&!Number.isSafeInteger(value)
   ||match[2].trim()!==JSON.stringify(value))throw fail("数字须采用精确的规范JSON形式。");
 }else throw fail(NOTICE,"channel_form_desktop_only");
 return{kind:"field",fieldId:field.fieldId,value};
}
function createChannelChatElicitation({store,running,readChannelOwned,readDraftOwned,saveDraftOwned,answerDraftOwned,now=Date.now}){
 if(!store||!running||[readChannelOwned,readDraftOwned,saveDraftOwned,answerDraftOwned].some(v=>typeof v!=="function"))throw fail("原插件表单共同桥尚未就绪。");
 const secret=randomBytes(32),forms=new Map(),byOriginal=new Map(),replyPermits=new Map();
 const token=v=>createHmac("sha256",secret).update(JSON.stringify(stable(v))).digest("hex");
 function reference(input){
  if(!object(input)||Object.keys(input).some(k=>!["sessionId","turnId","clientMessageId"].includes(k))
   ||typeof input.sessionId!=="string"||!input.sessionId.startsWith("chat:")||!UUID.test(input.sessionId.slice(5))||!UUID.test(input.turnId??"")
   ||typeof input.clientMessageId!=="string"||!/^channel:[0-9a-f-]{36}$/i.test(input.clientMessageId)||!UUID.test(input.clientMessageId.slice(8)))throw fail("频道表单的原任务标识无效。");
  return input;
 }
 function owned(input){
  reference(input);const threadId=input.sessionId.slice(5),thread=store.read(threadId),task=running.get(threadId);
  if(thread.id!==threadId||thread.archived||!task||task.requestId!==input.turnId||!task.controller?.signal||task.controller.signal.aborted
   ||!task.sender||typeof task.sender.isDestroyed!=="function"||task.sender.isDestroyed())throw fail("原频道任务已结束。");
  const users=thread.messages.map((m,i)=>({m,i})).filter(v=>v.m.role==="user"&&v.m.channelClientMessageId===input.clientMessageId);
  const assistant=users.length===1?thread.messages[users[0].i+1]:null;
  if(!assistant||assistant.role!=="assistant"||assistant.requestId!==input.turnId||assistant.status!=="streaming")throw fail("表单不属于原频道消息。");
  return{threadId,requestId:input.turnId,messageId:assistant.id,clientMessageId:input.clientMessageId,sender:task.sender,task};
 }
 function live(proof,inputId){
  const row=readChannelOwned(proof,inputId);
  if(row==null)return null;
  const task=running.get(proof.threadId),thread=store.read(proof.threadId),assistant=thread.messages.find(m=>m.id===proof.messageId&&m.requestId===proof.requestId);
  const item=assistant?.mcpElicitations?.find(r=>r.id===row.id);
  if(task!==proof.task||task.sender!==proof.sender||task.controller.signal.aborted||thread.archived||proof.sender.isDestroyed()
   ||!UUID.test(row.id??"")||row.threadId!==proof.threadId||row.assistantId!==proof.messageId||row.turnRequestId!==proof.requestId||row.sender!==proof.sender
   ||!text(row.toolCallId,256)||!row.toolCallId||!Number.isSafeInteger(row.createdAt)||row.createdAt>now()||!Number.isSafeInteger(row.expiresAt)||row.expiresAt<=now()
   ||!item||item.status!=="pending"||item.threadId!==row.threadId||item.localMessageId!==row.assistantId||item.requestId!==row.turnRequestId
   ||item.toolCallId!==row.toolCallId||item.createdAt!==row.createdAt||item.expiresAt!==row.expiresAt)throw fail("原插件表单已变化或到期。");
  if(row.standardChannelEligible!==true)throw fail(NOTICE,"channel_form_desktop_only");
  const schema=safeSchema(row.rawSchema),safe=safeSchema(row.schema);
  if(!same(schema,safe)||!same(item.schema,safe)||!same(Object.keys(schema.properties),Object.keys(safe.properties)))throw fail(NOTICE,"channel_form_desktop_only");
  return{...row,schema};
 }
 function descriptor(row,formToken){return{id:row.id,threadId:row.threadId,assistantId:row.assistantId,turnRequestId:row.turnRequestId,toolCallId:row.toolCallId,schema:clone(row.schema),createdAt:row.createdAt,expiresAt:row.expiresAt,standardChannelEligible:true,formToken};}
 const originalKey=(p,r)=>JSON.stringify([p.threadId,p.requestId,p.messageId,p.clientMessageId,r.id]);
 function deleteForm(entry){forms.delete(entry.formId);byOriginal.delete(entry.key);for(const[p,v]of replyPermits)if(v.entry===entry)replyPermits.delete(p);}
 function entryFor(proof,row){
  const key=originalKey(proof,row),formToken=token({key,toolCallId:row.toolCallId,schema:row.schema,fieldOrder:Object.keys(row.schema.properties),createdAt:row.createdAt,expiresAt:row.expiresAt});
  let entry=forms.get(byOriginal.get(key));
  if(entry&&entry.formToken!==formToken){deleteForm(entry);entry=null;}
  if(!entry){
   if(forms.size>=512)throw fail(NOTICE,"channel_form_desktop_only");
   entry={key,formId:randomUUID(),formToken,reference:{sessionId:"chat:"+proof.threadId,turnId:proof.requestId,clientMessageId:proof.clientMessageId},rowId:row.id,originalRow:{toolCallId:row.toolCallId,createdAt:row.createdAt,expiresAt:row.expiresAt},sender:proof.sender,saved:new Map(),fields:[]};
   for(const[name,field]of Object.entries(row.schema.properties)){
    const options=choices(field.type==="array"?field.items:field);
    entry.fields.push({fieldId:randomUUID(),name,schema:field,index:entry.fields.length+1,type:options?(field.type==="array"?"multi":"single"):field.type==="string"?"text":field.type,
     title:field.title??name,description:field.description??"",required:row.schema.required.includes(name),options:options?.map((v,i)=>({optionId:randomUUID(),index:i+1,title:v.title,value:v.value}))});
   }
   forms.set(entry.formId,entry);byOriginal.set(key,entry.formId);
  }
  return entry;
 }
 function draftResult(entry,row,result){
  if(result?.handled!==true||result.inputId!==row.id||result.turnId!==row.turnRequestId||!HEX.test(result.draftToken??"")||!object(result.draft)||result.draft.kind!=="formElicitation"
   ||!object(result.draft.values)||!object(result.draft.customDrafts)||Object.keys(result.draft.customDrafts).length||!object(result.draft.fileOptions)||Object.keys(result.draft.fileOptions).length)
   throw fail(NOTICE,"channel_form_desktop_only");
  if(Object.keys(result.draft.values).some(k=>!own(row.schema.properties,k)))throw fail(NOTICE,"channel_form_desktop_only");
  for(const value of Object.values(result.draft.values))if(typeof value==="string"&&sensitive.test(value))throw fail(NOTICE,"channel_form_desktop_only");
  for(const[fieldId,value]of entry.saved){const field=entry.fields.find(v=>v.fieldId===fieldId),current=own(result.draft.values,field.name)?result.draft.values[field.name]:null;if(!same(current,value))entry.saved.delete(fieldId);}
  return result;
 }
 function publicForm(entry,row,result){return{formId:entry.formId,kind:"mcp-form",mode:"chat",fieldCount:entry.fields.length,expiresAt:row.expiresAt,formToken:entry.formToken,draftToken:result.draftToken,
  fields:entry.fields.map(field=>({fieldId:field.fieldId,index:field.index,title:field.title,description:field.description,type:field.type,required:field.required,saved:entry.saved.has(field.fieldId),
   ...Object.fromEntries(["minLength","maxLength","minimum","maximum","minItems","maxItems","format"].filter(k=>field.schema[k]!=null).map(k=>[k,field.schema[k]])),
   ...(field.options?{options:field.options.map(({optionId,index,title})=>({optionId,index,title}))}:{})}))};}
 function checkedEntry(ref,input){
  if(!object(input)||!UUID.test(input.formId??"")||!HEX.test(input.expectedFormToken??"")||!HEX.test(input.expectedDraftToken??""))throw fail("请重新读取当前表单。");
  const entry=forms.get(input.formId);if(!entry||!same(entry.reference,ref)||entry.formToken!==input.expectedFormToken)throw fail("这份表单标识已变化，请发送 /表单 重新读取。");
  if(entry.saving||entry.submitting||entry.outcomeUnknown)throw fail("这份表单正在处理或结果待确认，不会重复提交。","channel_form_outcome_unknown",false);
  const proof=owned(ref),row=live(proof,entry.rowId);if(!row||entryFor(proof,row)!==entry)throw fail("这份原表单已经结束或变化。");
  return{entry,proof,row};
 }
 function valueOf(field,value){
  if(value===null){if(field.required)throw fail("必填字段不能留空。");return null;}
  let raw=value;
  if(field.options){
   const find=id=>field.options.find(v=>v.optionId===id)?.value;
   if(field.type==="single"){raw=find(value);if(raw===undefined)throw fail("选项不属于原字段。");}
   else{if(!Array.isArray(value)||new Set(value).size!==value.length)throw fail("多选值无效。");raw=value.map(find);if(raw.some(v=>v===undefined))throw fail("多选值不属于原字段。");}
  }
  if(typeof raw==="string"&&sensitive.test(raw))throw fail(NOTICE,"channel_form_desktop_only");
  if(["number","integer"].includes(field.schema.type)&&Object.is(raw,-0))throw fail("数字须采用规范形式。");
  contentOf({type:"object",properties:Object.fromEntries([[field.name,field.schema]]),required:field.required?[field.name]:[]},Object.fromEntries([[field.name,raw]]));return clone(raw);
 }
 function expectedContent(entry,row,draft){
  if(entry.fields.some(f=>!entry.saved.has(f.fieldId)))throw fail("请明确保存所有字段；可选字段用null留空，然后发送 /提交。");
  const values=[];
  for(const field of entry.fields){const value=entry.saved.get(field.fieldId);if(value===null)continue;
   if(!field.required&&["string","array"].includes(field.schema.type)&&!(field.schema.default?.length>0)&&(value===""||Array.isArray(value)&&value.length===0))continue;
   values.push([field.name,value]);}
  return contentOf(row.rawSchema,Object.fromEntries(values));
 }
 function settledForms(proof){
  const thread=store.read(proof.threadId),assistant=thread.messages.find(m=>m.id===proof.messageId&&m.requestId===proof.requestId),settled=[];
  for(const entry of [...forms.values()]){
   if(!same(entry.reference,{sessionId:"chat:"+proof.threadId,turnId:proof.requestId,clientMessageId:proof.clientMessageId}))continue;
   const row=assistant?.mcpElicitations?.find(item=>item.id===entry.rowId);
   if(!row||!["accept","decline","cancel","stopped","interrupted"].includes(row.status)||row.threadId!==proof.threadId||row.localMessageId!==proof.messageId||row.requestId!==proof.requestId
    ||row.toolCallId!==entry.originalRow.toolCallId||row.createdAt!==entry.originalRow.createdAt||row.expiresAt!==entry.originalRow.expiresAt
    ||!Number.isSafeInteger(row.completedAt)||row.completedAt<row.createdAt||row.completedAt>now())continue;
   let liveOld;try{liveOld=readChannelOwned(proof,entry.rowId);}catch{continue;}
   if(liveOld!==null)continue;
   settled.push(entry.formId);deleteForm(entry);
  }
  return settled;
 }
 async function read(ref){
  const proof=owned(ref),settledFormIds=settledForms(proof),settlements=settledFormIds.length?{settledFormIds}:{};let row;
  try{row=live(proof);}catch(error){if(error.code==="channel_form_desktop_only")return{forms:[],desktopOnlyNotice:NOTICE,...settlements};throw error;}
  if(!row)return{forms:[],...settlements};
  const entry=entryFor(proof,row);
  try{const result=draftResult(entry,row,await readDraftOwned(proof,descriptor(row,entry.formToken)));live(owned(ref),row.id);return{forms:[publicForm(entry,row,result)],...settlements};}
  catch(error){if(error.code==="channel_form_desktop_only")return{forms:[],desktopOnlyNotice:NOTICE,...settlements};throw error;}
 }
 async function save(ref,input){
  if(Object.keys(input??{}).some(k=>!["formId","fieldId","value","expectedFormToken","expectedDraftToken"].includes(k)))throw fail("表单字段参数无效。");
  const {entry,proof,row}=checkedEntry(ref,input),field=entry.fields.find(v=>v.fieldId===input.fieldId);if(!field||!own(input,"value"))throw fail("字段不属于当前表单。");
  const value=valueOf(field,input.value);entry.saving=true;
  try{const result=draftResult(entry,row,await saveDraftOwned(proof,descriptor(row,entry.formToken),{inputId:row.id,fieldName:field.name,value,expectedDraftToken:input.expectedDraftToken}));
   live(owned(ref),row.id);entry.saved.set(field.fieldId,value);draftResult(entry,row,result);return{handled:true,formId:entry.formId,turnId:row.turnRequestId,form:publicForm(entry,row,result)};
  }finally{entry.saving=false;}
 }
 async function answer(ref,input){
  if(Object.keys(input??{}).some(k=>!["formId","action","expectedFormToken","expectedDraftToken"].includes(k))||!["accept","decline","cancel"].includes(input?.action))throw fail("表单决定参数无效。");
  const {entry,proof,row}=checkedEntry(ref,input);entry.submitting=true;let dispatched=false;
  try{
   const result=draftResult(entry,row,await readDraftOwned(proof,descriptor(row,entry.formToken)));
   if(result.draftToken!==input.expectedDraftToken)throw fail("桌面草稿已变化，请发送 /表单 重新读取。","channel_form_draft_changed");
   live(owned(ref),row.id);const content=input.action==="accept"?expectedContent(entry,row,result.draft):undefined;
   const permit=randomUUID();replyPermits.set(permit,{entry,proof,inputId:row.id,action:input.action,content,expectedDraftToken:input.expectedDraftToken,expiresAt:Math.min(now()+15000,row.expiresAt)});
   dispatched=true;
   const decided=await answerDraftOwned(proof,descriptor(row,entry.formToken),{inputId:row.id,action:input.action,expectedDraftToken:input.expectedDraftToken,...(content?{expectedContent:clone(content)}:{}),scopeReplyPermit:permit});
   if(decided?.handled!==true||decided.inputId!==row.id||decided.turnId!==row.turnRequestId||decided.action!==input.action||replyPermits.has(permit))throw fail("原表单决定结果未确认，不会重复提交。","channel_form_outcome_unknown",false);
   deleteForm(entry);return{handled:true,formId:entry.formId,turnId:row.turnRequestId,action:input.action};
  }catch(error){
   if(dispatched&&error?.definitelyNotSubmitted!==true&&error?.operationRejected!==true){entry.outcomeUnknown=true;Object.assign(error,{operationRejected:false,submitted:true});}
   else Object.assign(error,{definitelyNotSubmitted:true,operationRejected:true,submitted:false});
   throw error;
  }
  finally{entry.submitting=false;for(const[p,v]of replyPermits)if(v.entry===entry)replyPermits.delete(p);}
 }
 function claimReply(sender,input){
  if(!object(input)||Object.keys(input).some(k=>!["id","inputId","turnId","clientMessageId","action","content","expectedDraftToken","scopeReplyPermit"].includes(k)))throw fail("原表单决定许可无效。");
  const permit=replyPermits.get(input.scopeReplyPermit);
  if(!permit||permit.expiresAt<=now()||sender!==permit.proof.sender||input.id!==permit.proof.threadId||input.turnId!==permit.proof.requestId||input.clientMessageId!==permit.proof.clientMessageId
   ||input.inputId!==permit.inputId||input.action!==permit.action||input.expectedDraftToken!==permit.expectedDraftToken
   ||input.action==="accept"&&!same(input.content,permit.content)||input.action!=="accept"&&input.content!=null)throw fail("这份原表单决定没有当前频道的单次许可。");
  const proof=owned(permit.entry.reference),row=live(proof,permit.inputId);
  if(!row||entryFor(proof,row)!==permit.entry)throw fail("原表单已经变化。");
  replyPermits.delete(input.scopeReplyPermit);
  return{proof,answer:{inputId:permit.inputId,action:permit.action,...(permit.content?{content:clone(permit.content)}:{})}};
 }
 function clear(ref){reference(ref);for(const entry of [...forms.values()])if(same(entry.reference,ref))deleteForm(entry);}
 return{read,save,answer,claimReply,clear};
}
module.exports={channelFormEligibility,parseChannelFormReply,createChannelChatElicitation};
