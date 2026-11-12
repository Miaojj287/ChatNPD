"use strict";
const {createHash}=require('node:crypto');
const {normalizeModelReasoning}=require('./rea-model-reasoning.cjs');
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x),clone=x=>JSON.parse(JSON.stringify(x)),sha=x=>createHash('sha256').update(JSON.stringify(x??null)).digest('hex');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x),same=(a,b)=>a?.providerId===b?.providerId&&a?.modelId===b?.modelId;
const fail=message=>Object.assign(Error(message),{code:'WORK_MODEL_CAPABILITIES_CHANGED'});
function checkedSelection(x){if(!object(x)||Object.keys(x).some(k=>!['providerId','modelId'].includes(k))||!(x.providerId==='default'&&x.modelId==='default')&&(!uuid(x.providerId)||!uuid(x.modelId)))throw fail('工作模型的公开身份无法核对');return{providerId:x.providerId,modelId:x.modelId};}
function capabilities(row){
 const selection=checkedSelection(row.selection),expected=selection.providerId==='default'?'chatnpd_default':`chatnpd_${selection.providerId}_${selection.modelId}`;
 if(row.workModelId!==expected||typeof row.model!=='string'||!row.model||row.model.length>120||/[\r\n\0]/.test(row.model)||!['responses','openai-chat-completions','anthropic-messages'].includes(row.wireApi)||!Number.isSafeInteger(row.contextWindow)||row.contextWindow<8192||row.contextWindow>2000000)throw fail('工作模型slug、协议或上下文能力无法核对');
 for(const key of ['supportsImages','supportsFileEdits','multiAgentV2'])if(typeof row[key]!=='boolean')throw fail('工作模型能力必须来自当前已启用目录');
 const reasoning=normalizeModelReasoning(row,null,row.wireApi);
 return{selection,workModelId:expected,model:row.model,wireApi:row.wireApi,contextWindow:row.contextWindow,supportsImages:row.supportsImages,supportsFileEdits:row.supportsFileEdits,multiAgentV2:row.multiAgentV2,...reasoning};
}
/** Native infrastructure follows the enabled model catalog. This projection
 * does not create a Work parent, approve a write, alter cwd or copy a workspace.
 * Model file-edit metadata stays separate from the existing policy inputs. */
function createWorkModelCapabilities({catalog,loadDefaultSettings=()=>({})}={}){
 if(typeof catalog?.publicSnapshot!=='function'||typeof catalog?.resolveWorkModel!=='function'||typeof loadDefaultSettings!=='function')throw TypeError('Current Work model catalog callbacks required');
 function snapshot(){const value=catalog.publicSnapshot();if(!object(value)||value.version!==1||!Number.isSafeInteger(value.revision)||value.revision<0||!Array.isArray(value.enabledModels)||value.enabledModels.length>1024)throw fail('当前工作模型目录无法读取');const rows=value.enabledModels.filter(x=>x?.enabled!==false&&x?.providerEnabled!==false).map(capabilities),seen=new Set();for(const row of rows){if(seen.has(row.workModelId))throw fail('工作模型目录出现重复slug');seen.add(row.workModelId);}return{version:1,revision:value.revision,rows,defaultSelection:value.defaultSelection==null?null:checkedSelection(value.defaultSelection)};}
 function checkedResolved(selected){const resolved=catalog.resolveWorkModel(selected.workModelId);if(!object(resolved)||!same(resolved.selection,selected.selection)||!object(resolved.settings))throw fail('所选工作模型解析为不同连接');const current=capabilities({...resolved.settings,selection:resolved.selection,workModelId:selected.workModelId});if(sha(current)!==sha(selected))throw fail('所选工作模型的能力目录与私有解析不一致');return{capabilities:current,revision:resolved.settings.configurationRevision??null};}
 return Object.freeze({
  project(){const first=snapshot();if(!first.rows.length)return null;const selected=first.rows.find(row=>same(row.selection,first.defaultSelection));if(!selected)throw fail('首选工作模型已经停用或不在当前目录');const resolved=checkedResolved(selected),old=loadDefaultSettings();if(!object(old))throw fail('原工作权限配置输入无法读取');
   const infrastructureV2=first.rows.some(row=>row.multiAgentV2===true),identity=sha(first),resolvedIdentity=sha(resolved),legacyIdentity=sha(old);
   const projection={version:1,catalogRevision:first.revision,selectedModel:clone(selected),infrastructure:{multiAgentV2:infrastructureV2,enabledV2Models:first.rows.filter(row=>row.multiAgentV2).map(row=>row.workModelId)},
    configuration:{...old,model:selected.workModelId,contextWindow:selected.contextWindow,name:old.name||'ChatNPD',multiAgentV2:infrastructureV2},
    // supportsFileEdits and all approval/cwd/sandbox policy inputs remain the
    // original configuration's values; the selected model has its own metadata.
    assertCurrent(){if(sha(snapshot())!==identity||sha(checkedResolved(selected))!==resolvedIdentity||sha(loadDefaultSettings())!==legacyIdentity)throw fail('工作模型目录或所选连接已变化，配置未写入');}};
   projection.assertCurrent();return Object.freeze(projection);
  },
 });
}
module.exports={createWorkModelCapabilities};
