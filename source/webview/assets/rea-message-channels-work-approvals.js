const methods={"item/commandExecution/requestApproval":{kind:"command",reply:"replyWithCommandExecutionApprovalDecision"},"item/fileChange/requestApproval":{kind:"file-change",reply:"replyWithFileChangeApprovalDecision"}};
const aliases=new Map();
const fail=message=>Object.assign(Error(message),{code:"channel_approval_unavailable"});
const activeTurn=turn=>["inProgress","in_progress","running"].includes(turn?.status);
const key=raw=>typeof raw+":"+String(raw);
const validRaw=value=>typeof value==="string"&&value.length>0&&value.length<=200||Number.isSafeInteger(value);
function prune(){for(const [alias,row]of aliases)if(row.expiresAt<=Date.now())aliases.delete(alias);while(aliases.size>512)aliases.delete(aliases.keys().next().value);}
async function currentRequests(manager,sessionId,turnId,current){
 const state=await manager.getConversation(sessionId),turn=await manager.getTurnById(sessionId,turnId);current();
 if(state?.id!==sessionId||!Array.isArray(state.requests)||!turn||turn.turnId!==turnId)return {requests:[],turn:null};
 return {requests:state.requests.filter(row=>methods[row?.method]&&validRaw(row.id)&&row.params?.threadId===sessionId&&row.params.turnId===turnId&&row.completed!==true),turn};
}
function details(request,turn){
 const params=request.params,item=(turn.items??[]).find(row=>row.id===params.itemId),args={};
 for(const field of ["reason","cwd","grantRoot","networkApprovalContext"])if(params[field]!=null)args[field]=params[field];
 if(request.method==="item/commandExecution/requestApproval")args.command=params.command??(item?.type==="commandExecution"?item.command:undefined);
 else if(item?.type==="fileChange")args.changes=item.changes;
 const actionable=request.method==="item/commandExecution/requestApproval"?args.command!=null:args.changes!=null;
 const text=JSON.stringify(args);return text.length<=32768?{arguments:args,actionable}:{arguments:{message:"完整审批内容超过频道显示范围，请到对应桌面聊天处理。"},actionable:false};
}
export async function workChannelApprovals({manager,request,current}){
 prune();const {requests,turn}=await currentRequests(manager,request.sessionId,request.turnId,current),rows=[];
 if(!activeTurn(turn))return rows;
 for(const original of requests){
  const kind=methods[original.method].kind,fingerprint=JSON.stringify([original.params,details(original,turn)]);
  let entry=[...aliases.values()].find(row=>row.sessionId===request.sessionId&&row.turnId===request.turnId&&row.clientMessageId===request.clientMessageId&&row.method===original.method&&row.rawKey===key(original.id)&&row.fingerprint===fingerprint);
  if(!entry){entry={alias:crypto.randomUUID(),sessionId:request.sessionId,turnId:request.turnId,clientMessageId:request.clientMessageId,method:original.method,rawId:original.id,rawKey:key(original.id),fingerprint,expiresAt:Date.now()+5*60*1000,submitted:false};aliases.set(entry.alias,entry);}
  if(entry.submitted)continue;
  const info=details(original,turn);rows.push({approvalId:entry.alias,turnId:request.turnId,kind,title:kind==="command"?"执行命令":"修改文件",...info,expiresAt:entry.expiresAt});
 }
 return rows;
}
export async function decideWorkChannelApproval({manager,request,current}){
 prune();const entry=aliases.get(request.approvalId);
 if(!entry||entry.sessionId!==request.sessionId||entry.turnId!==request.turnId||entry.clientMessageId!==request.clientMessageId||typeof request.approved!=="boolean"||entry.submitted)throw fail("这条审批已结束、变化或已经提交，请到对应桌面聊天查看。");
 const {requests,turn}=await currentRequests(manager,entry.sessionId,entry.turnId,current),original=requests.find(row=>row.method===entry.method&&key(row.id)===entry.rawKey);
 if(!activeTurn(turn)||!original||!details(original,turn).actionable||JSON.stringify([original.params,details(original,turn)])!==entry.fingerprint)throw fail("原审批内容已变化或尚未加载，本次没有批准。");
 const reply=methods[entry.method].reply;if(typeof manager[reply]!=="function")throw fail("原桌面审批入口尚未就绪。");
 current();entry.submitted=true;await manager[reply](entry.sessionId,entry.rawId,request.approved?"accept":"decline");current();
 const end=Date.now()+4000;
 while(Date.now()<end){const next=await currentRequests(manager,entry.sessionId,entry.turnId,current);if(!next.requests.some(row=>row.method===entry.method&&key(row.id)===entry.rawKey)){return {status:"approval-handled",sessionId:entry.sessionId,turnId:entry.turnId,approved:request.approved};}await new Promise(resolve=>setTimeout(resolve,100));current();}
 throw fail("审批已提交，桌面处理结果尚未确认。请到对应聊天查看，频道不会自动重复提交。");
}
