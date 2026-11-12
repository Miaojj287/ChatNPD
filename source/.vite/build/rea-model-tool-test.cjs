"use strict";
// One explicit diagnostic owns two model rounds and one local JSON echo.
// It does not access external tools, save conversation data, or change a model.
const { streamModelRound, appendToolResults } = require('./rea-chat-stream.cjs');
const { protocolFunctionTools, adaptModelProtocolRequest } = require('./rea-chat-model-protocol-capabilities.cjs');
const { modelErrorMessage } = require('./rea-chat-model-errors.cjs');
async function testModelTools(settings, { apiKey = '', assertCurrent = () => {}, fetchImpl = fetch, signal } = {}) {
  const started=Date.now(),controller=new AbortController();let stage='request',requests=0,callCount=0,accepted=false;
  const abort=()=>controller.abort(signal?.reason??Object.assign(Error('模型测试已取消'),{code:'ABORTED'}));
  if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>controller.abort(Object.assign(Error('工具测试等待超时，结果尚未确认'),{code:'STREAM_TIMEOUT'})),120000);
  const finish=value=>({success:false,requestAccepted:accepted,limited:false,protocol:settings.wireApi,model:settings.model,testKind:'tools',stage,requests,localProbeExecutions:callCount,elapsedMs:Date.now()-started,checkedAt:new Date().toISOString(),...value});
  try {
    assertCurrent();
    const definitions=[{name:'client_probe',description:'Return the value from a local JSON echo for this connection test.',parameters:{type:'object',properties:{value:{type:'integer',enum:[42]}},required:['value'],additionalProperties:false}}];
    const tools=protocolFunctionTools(definitions,settings),prompt='Call client_probe with value 42 exactly once. After receiving its result, reply exactly PROBE_OK 42. Do not guess or use other tools.';
    let body=settings.wireApi==='responses'?{model:settings.model,stream:true,store:false,input:[{role:'user',content:prompt}],max_output_tokens:2048}:settings.wireApi==='anthropic-messages'?{model:settings.model,stream:true,messages:[{role:'user',content:prompt}],max_tokens:2048}:{model:settings.model,stream:true,messages:[{role:'user',content:prompt}],max_tokens:2048};
    body.tools=tools;body.tool_choice=settings.wireApi==='anthropic-messages'?{type:'auto'}:'auto';
    if(settings.reasoningEffort){if(settings.wireApi==='responses')body.reasoning={effort:settings.reasoningEffort};else if(settings.wireApi==='openai-chat-completions')body.reasoning_effort=settings.reasoningEffort;else body.output_config={effort:settings.reasoningEffort};}
    body=adaptModelProtocolRequest(settings,body).body;
    const transport=async(url,init)=>{assertCurrent();requests++;const response=await fetchImpl(url,init);if(response.ok)accepted=true;return response;};
    stage='first-model-round';
    const first=await streamModelRound({settings,key:apiKey,body,fetchImpl:transport,signal:controller.signal,totalTimeoutMs:60000,idleTimeoutMs:45000});
    assertCurrent();
    if(!first.complete||first.toolCalls.length!==1||first.toolCalls[0].name!=='client_probe'||first.toolCalls[0].arguments?.value!==42||Object.keys(first.toolCalls[0].arguments).length!==1)return finish({message:'模型未确认返回标准工具调用；未执行工具，当前工具能力待确认'});
    stage='local-probe';const call=first.toolCalls[0];callCount=1;
    body=appendToolResults(body,first,[{id:call.id,output:JSON.stringify({value:42,marker:'PROBE_OK'}),isError:false}]);
    assertCurrent();stage='tool-result-round';
    const second=await streamModelRound({settings,key:apiKey,body,fetchImpl:transport,signal:controller.signal,totalTimeoutMs:60000,idleTimeoutMs:45000});
    assertCurrent();
    if(!second.complete||second.toolCalls.length||second.text.trim()!=='PROBE_OK 42')return finish({message:'工具调用和结果回传已完成，但最终答复未通过短测试；当前结果待确认'});
    stage='complete';return finish({success:true,functionCallingConfirmed:true,message:'工具测试通过：标准调用、同编号结果回传和最终答复均已确认。此短测试不代表全部工具或长任务已验证'});
  } catch(error) {
    return finish({code:typeof error?.code==='string'?error.code:'MODEL_TEST',...(Number.isInteger(error?.httpStatus)?{httpStatus:error.httpStatus}:{}),message:`工具测试在${stage==='tool-result-round'?'结果回传':stage==='local-probe'?'本地结果':'模型请求'}阶段未完成：${modelErrorMessage(error,{key:apiKey,baseUrl:settings.baseUrl})}`});
  } finally { clearTimeout(timer);signal?.removeEventListener('abort',abort);controller.abort(); }
}
module.exports={testModelTools};
