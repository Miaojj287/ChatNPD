"use strict";
const { createHash } = require("node:crypto");
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
function researchRequirements(prompt) {
  const text=String(prompt??"");
  const chart=/(?:图表|数值图|柱状图|折线图)|\b(?:charts?|bar graph|line graph)\b/i.test(text)&&!/(?:不要|无需|不必)(?:生成|制作|展示)?图表|\b(?:no|without) charts?\b/i.test(text);
  // A prohibition of a whole-report Markdown table does not request a table
  // tool. Require a positive table instruction, not a mention in a negative
  // formatting clause; an independently requested source table still counts.
  const table=text.split(/[。！？!?；;\r\n]/u).some(clause => {
    if (!/表格|来源表|原记录表|数据表|\btables?\b/i.test(clause)) return false;
    if (/(?:不要|不用|无需|不必|禁止|别).{0,36}(?:表格|来源表|原记录表|数据表)|\b(?:no|without|do not|don't)\b.{0,36}\btables?\b/i.test(clause)) return false;
    return /(?:使用|提供|展示|生成|制作|输出|给出|附上).{0,24}(?:表格|来源表|原记录表|数据表)|(?:来源表|原记录表|数据表)|\b(?:show|provide|create|include|render|output)\b.{0,24}\btables?\b/i.test(clause);
  });
  const facts=chart||table||/逐(?:条|事实)|精确(?:型号|版本)|对比|比较|\b(?:compare|exact version|per-fact)\b/i.test(text);
  return { facts, views:[...(chart?["chart"]:[]),...(table?["table"]:[])] };
}
function assessResearchWorkflow(scope, observations=[], assessment) {
  const requirements=researchRequirements(scope?.prompt),facts=assessment?.facts?.facts??[],supported=facts.filter(fact=>fact.status==="supported");
  const actual=observations.filter(item=>!item.isError&&item.result?.status==="complete"),read=actual.filter(item=>item.tool==="read_webpage");
  const readRows=(assessment?.sources??[]).map(source=>({url:source.url,requestedUrl:source.requestedUrl,toolCallId:source.toolCallId??null,retrievedAt:source.retrievedAt,contentSha256:source.contentSha256,
    eligible:source.eligible===true,dateStatus:source.dateStatus,temporal:source.temporal,identity:source.explicitModelIdentity??null}));
  const ids=new Set(supported.map(fact=>fact.id));
  const factReads=new Set(supported.map(fact=>JSON.stringify([fact.source.url,fact.source.contentSha256,fact.source.retrievedAt])));
  const requiredSources=scope?.sourceContract?.sources??[];
  const missingFactSources=requirements.facts&&requiredSources.length>1?requiredSources.filter(required=>!readRows.some(source=>(source.requestedUrl===required.url||source.url===required.url)&&factReads.has(JSON.stringify([source.url,source.contentSha256,source.retrievedAt])))).map(source=>source.url):[];
  const missingFactSubjects=requirements.facts?(scope?.subjects??[]).filter(subject=>!supported.some(fact=>fact.subject===subject||fact.modelVersion===subject)):[];
  const factRows=facts.map(fact=>({factId:fact.id,factToolCallIds:actual.filter(item=>item.tool==="record_research_facts"&&item.result.requestedAt===scope.requestedAt&&item.result.facts?.some(saved=>saved.id===fact.id&&saved.source?.quoteSha256===fact.source.quoteSha256)).map(item=>item.toolCallId).filter(id=>typeof id==="string"),subject:fact.subject,modelVersion:fact.modelVersion,sourceRevision:fact.sourceRevision??null,property:fact.property,valueType:typeof fact.value,
    status:fact.status,sourceUrl:fact.source.url,sourceSha256:fact.source.contentSha256,retrievedAt:fact.source.retrievedAt,readToolCallId:fact.source.toolCallId??null,
    quoteStart:fact.source.quoteStart,quoteEnd:fact.source.quoteEnd,quoteSha256:fact.source.quoteSha256,coordinateUnit:fact.source.coordinateUnit,
    ...(fact.source.jsonRecord?{jsonRecord:{recordPointer:fact.source.jsonRecord.recordPointer,recordStart:fact.source.jsonRecord.recordStart,recordEnd:fact.source.jsonRecord.recordEnd,recordSha256:fact.source.jsonRecord.recordSha256,
      fragments:fact.source.fragments.map(fragment=>({role:fragment.role,pointer:fragment.pointer,quoteStart:fragment.quoteStart,quoteEnd:fragment.quoteEnd,quoteSha256:fragment.quoteSha256}))}}:{})}));
  const prepared=[];
  for(const observation of actual){
    if(observation.tool!=="native_research_view")continue;
    const result=observation.result,view=result.carrier?.model_dil_v2?.constants?.researchView;
    if(result.source!=="source_bound_research_facts"||result.compiler?.valid!==true||result.compiler?.executed!==false||!Array.isArray(result.factIds)||!result.factIds.length
      ||result.factIds.some(id=>!ids.has(id))||!view||!Array.isArray(view.rows)||!Array.isArray(view.metrics)||!Array.isArray(result.carrier?.model_dil_v2?.requiredComponents)
      ||createHash("sha256").update(JSON.stringify(result.carrier)).digest("hex")!==result.carrierSha256||new Set(view.rows.map(row=>row.factId)).size!==result.factIds.length
      ||view.rows.some(row=>!result.factIds.includes(row.factId))||!["bar","line","table"].includes(view.chartType))continue;
    prepared.push({kind:view.chartType==="table"?"table":"chart",chartType:view.chartType,toolCallId:typeof observation.toolCallId==="string"?observation.toolCallId:null,factIds:[...result.factIds],carrierSha256:result.carrierSha256,
      status:"source-bound-tool-prepared",renderingVerified:false});
  }
  const missingViews=requirements.views.filter(kind=>!prepared.some(view=>view.kind===kind));
  const missingReadOwnership=requirements.facts?readRows.filter(source=>source.eligible&&!source.toolCallId).length:0;
  const missingViewOwnership=prepared.filter(view=>!view.toolCallId).length;
  const missingFactOwnership=requirements.facts?factRows.filter(fact=>fact.status==="supported"&&!fact.factToolCallIds.length).length:0;
  const sourceReady=assessment?.ready===true;
  const factsReady=!requirements.facts||supported.length>0&&missingFactSources.length===0&&missingFactSubjects.length===0;
  const viewsReady=missingViews.length===0;
  const complete=sourceReady&&factsReady&&viewsReady&&!missingReadOwnership&&!missingViewOwnership&&!missingFactOwnership;
  const blockedByConflict=requirements.facts&&(assessment?.facts?.conflictingCount??0)>0;
  const nextTool=!sourceReady?"read_webpage":!factsReady?"record_research_facts":!viewsReady?"native_research_view":null;
  return {version:1,requestedAt:scope?.requestedAt??null,requirements,status:complete?"client-tool-chain-complete":"partial-client-tool-chain",complete,
    sources:{ready:sourceReady,reads:readRows,actualReadCount:read.length,explicit:assessment?.explicitSources??null},
    facts:{ready:factsReady,supportedCount:supported.length,conflictingCount:assessment?.facts?.conflictingCount??0,missingFactSources,missingFactSubjects,records:factRows},
    views:{prepared,missing:missingViews,ready:viewsReady,renderingVerified:false},ownership:{missingReadOwnership,missingViewOwnership,missingFactOwnership},
    nextTool,blockedByConflict,sourceReadsMustNotRepeat:true,receiptSha256:hash([scope?.requestedAt,readRows,factRows,prepared]),globalLatestVerified:false,semanticVerification:"not-performed",
    note:"来源读取、逐事实锚定和所要求原图表/表格的工具准备分别核对；工具准备不等于实际呈现、语义真值或全网最新。原父回合终态由真实runner决定，缺阶段、错误及未知结果仍保留。"};
}
function researchWorkflowAdvice(workflow) {
  if(!workflow||workflow.complete)return "";
  const parts=[workflow.note,"Continue this same reply from its actual successful tool outputs. Never repeat completed source reads, fact batches or view tools."];
  if(workflow.facts?.missingFactSources?.length)parts.push(`Record exact source-bound facts for these already requested sources if their actual read supports the required value: ${workflow.facts.missingFactSources.join(", ")}.`);
  if(workflow.facts?.missingFactSubjects?.length)parts.push(`Required subject facts are still missing: ${workflow.facts.missingFactSubjects.join(", ")}. Do not map aliases or invent a model version.`);
  if(workflow.views?.missing?.length)parts.push(`The original request still needs source-bound native_research_view preparation for: ${workflow.views.missing.join(", ")}. Select supported fact IDs only; conflicts and unavailable fields must stay explicit.`);
  if(workflow.blockedByConflict)parts.push("Keep source conflicts readable; do not choose a winner or feed conflicting facts into definite charts.");
  if(workflow.ownership?.missingReadOwnership||workflow.ownership?.missingViewOwnership||workflow.ownership?.missingFactOwnership)parts.push("Some original tool call ownership was not recorded. Preserve the original observations and report the unavailable stage; do not replay completed requests to fabricate ownership.");
  return parts.join(" ");
}
module.exports={researchRequirements,assessResearchWorkflow,researchWorkflowAdvice};
