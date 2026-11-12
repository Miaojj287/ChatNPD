'use strict';
const MODULE_TYPES=Object.freeze({'AI 产业 Dashboard':'cards','模型竞争格局':'models','产业生态地图':'locations','技术演进时间轴':'timeline','多模态能力展示':'media','交互式投资模拟器':'simulator','AI 未来预测投票':'poll'});
// A canonical module keeps its established type and may also be delivered by
// the KPI (metrics) or chart (series) module where that fits its content.
const MODULE_ALTERNATE_TYPES=Object.freeze({'AI 产业 Dashboard':['metrics','series'],'模型竞争格局':['series','metrics','cards']});
const moduleTypes=module=>[MODULE_TYPES[module],...(MODULE_ALTERNATE_TYPES[module]??[])];
const SECTION_TYPES=new Set([...Object.values(MODULE_TYPES),'metrics','series']);
// Shared structured field lists for the report tool and saved report drafts.
const REPORT_FIELDS=Object.freeze(['title','note','sections']);
const REPORT_SECTION_FIELDS=Object.freeze(['type','title','note','fact_ids','quotes','media','assumptions','options','metrics','series','places']);
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const label=value=>typeof value==='string'&&value.trim().length>0&&value.length<=160&&!/[\0\r\n]/.test(value);
const fail=message=>{throw Object.assign(Error(message),{code:'NATIVE_REPORT_DATA'});};
function assertRequestedReportModules(scope,sections){
 if(!record(scope)||!Array.isArray(scope.modules)||scope.modules.length>256||scope.modules.some(module=>!label(module)))fail('报告原请求模块须为完整、非空的标题列表，不能省略作用域后判定完整。');
 const required=scope.modules.map(module=>module.trim());
 if(new Set(required).size!==required.length)fail('报告原请求模块标题重复，无法核对独立模块覆盖。');
 if(!Array.isArray(sections)||!sections.length||sections.length>7||sections.some(section=>!record(section)||!SECTION_TYPES.has(section.type)||!label(section.title)))fail('报告模块参数须有1至7个有效类型和标题，未知类型不能静默忽略。');
 const count=scope.requestedModuleCount;
 if(count!=null&&(!Number.isSafeInteger(count)||count<1))fail('报告原请求模块数量无效，不能忽略数量约束。');
 // Canonical modules retain their established type contract. Other actual
 // scope titles must match an existing section title exactly; this supplies
 // neither a guessed new type nor permission to drop an unfamiliar module.
 const candidates=required.map(module=>sections.flatMap((section,index)=>
  (Object.hasOwn(MODULE_TYPES,module)?moduleTypes(module).includes(section.type):section.title.trim()===module)?[index]:[]));
 const owners=new Map();
 function assign(moduleIndex,visited){
  for(const sectionIndex of candidates[moduleIndex]){
   if(visited.has(sectionIndex))continue;visited.add(sectionIndex);
   const prior=owners.get(sectionIndex);
   if(prior===undefined||assign(prior,visited)){owners.set(sectionIndex,moduleIndex);return true;}
  }
  return false;
 }
 const missing=[];
 for(const [moduleIndex,module]of required.entries())if(!assign(moduleIndex,new Set()))missing.push(module);
 if(missing.length)fail('报告未覆盖原请求模块：'+missing.join('、')+'。请在同一次报告中包含这些模块；没有来源或运行条件时仍明确未知，不能省略。原类型未列出的模块须使用原请求的准确标题。');
 if(count!=null&&sections.length<count)fail('报告原请求要求'+count+'个模块，当前仅提供'+sections.length+'个；未知或缺来源模块也须单独保留。');
 const moduleMatches=[...owners].map(([sectionIndex,moduleIndex])=>({module:required[moduleIndex],sectionIndex,type:sections[sectionIndex].type,
  match:Object.hasOwn(MODULE_TYPES,required[moduleIndex])?'canonical-type':'exact-title'})).sort((a,b)=>required.indexOf(a.module)-required.indexOf(b.module));
 return {requestedModules:required,coveredModules:moduleMatches.map(value=>value.module),unknownModules:required.filter(module=>!Object.hasOwn(MODULE_TYPES,module)),moduleMatches,complete:true};
}
module.exports={assertRequestedReportModules,MODULE_TYPES,MODULE_ALTERNATE_TYPES,REPORT_FIELDS,REPORT_SECTION_FIELDS};
