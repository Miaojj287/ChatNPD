"use strict";
// Finite literal association only. No model call, unit conversion, name alias,
// table interpretation, JavaScript evaluation or semantic truth inference.
const record=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const escape=value=>String(value).replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const scalarEqual=(left,right)=>typeof left===typeof right&&Object.is(left,right);
const numeric=/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const identityKeys=new Set(["id","name","model","subject","version","modelVersion"]);
const versionKeys=new Set(["version","modelVersion"]);
function memberIdentity(tree,node,term){
 if(term==null)return null;
 const explicit=node.members.filter(member=>identityKeys.has(member.key.value)&&member.value.type==="scalar"&&member.value.value===term);
 const member=explicit.find(member=>versionKeys.has(member.key.value))??explicit[0];
 if(member)return{kind:versionKeys.has(member.key.value)?"explicit-version-field":"source-record-id",field:member.key.value,value:term,valueType:"string",start:member.value.start,end:member.value.end,recordStart:node.start,recordEnd:node.end};
 for(const parent of tree.objects)for(const key of parent.members){const path=[...parent.path,key.key.value];if(key.key.value===term&&path.length<=node.path.length&&path.every((part,index)=>part===node.path[index]))return{kind:"source-record-key",field:term,value:term,valueType:"string",start:key.key.start,end:key.key.end,recordStart:node.start,recordEnd:node.end};}
 return null;
}
function result(status,reason,message,details={}){return{version:1,status,reason,message,...details};}
function parseStructure(source){
 let at=0,nodes=0;const objects=[],ws=()=>{while(/\s/.test(source[at]??"")&&at<source.length)at++;};
 function string(){const start=at,q=source[at++];if(q!=="\""&&q!=="'")throw Error("string");let out="";
  while(at<source.length){let char=source[at++];if(char===q)return{value:out,start,end:at};if(char==="\\"){
    const next=source[at++],simple={"\"":"\"","'":"'","\\":"\\","/":"/",b:"\b",f:"\f",n:"\n",r:"\r",t:"\t"};
    if(next==="u"){const hex=source.slice(at,at+4);if(!/^[a-f0-9]{4}$/i.test(hex))throw Error("escape");out+=String.fromCharCode(parseInt(hex,16));at+=4;}
    else if(Object.hasOwn(simple,next))out+=simple[next];else throw Error("escape");
   }else{if(char.charCodeAt(0)<32)throw Error("control");out+=char;}}
  throw Error("unterminated");
 }
 function key(){ws();if(source[at]==="\""||source[at]==="'")return string();const start=at,m=/^[A-Za-z_$][A-Za-z0-9_$]*/.exec(source.slice(at));if(!m)throw Error("key");at+=m[0].length;return{value:m[0],start,end:at};}
 function value(depth=0,path=[]){ws();if(depth>24||++nodes>512)throw Error("limit");const start=at,c=source[at];
  if(c==="{"){at++;const node={type:"object",start,end:null,path,members:[]},seen=new Set();objects.push(node);ws();if(source[at]!=="}")for(;;){const k=key();ws();if(source[at++]!==":"||seen.has(k.value))throw Error("duplicate-or-colon");seen.add(k.value);const v=value(depth+1,[...path,k.value]);node.members.push({key:k,value:v});ws();if(source[at]===","){at++;ws();if(source[at]==="}")throw Error("trailing-comma");continue;}break;}if(source[at++]!=="}")throw Error("close");node.end=at;return node;}
  if(c==="["){at++;const node={type:"array",start,end:null,path,items:[]};ws();if(source[at]!=="]")for(;;){node.items.push(value(depth+1,[...path,node.items.length]));ws();if(source[at]===","){at++;continue;}break;}if(source[at++]!=="]")throw Error("close");node.end=at;return node;}
  if(c==="\""||c==="'"){const s=string();return{type:"scalar",...s,path};}
  const literal=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=$|[\s,}\]])/.exec(source.slice(at));if(!literal)throw Error("scalar");at+=literal[0].length;return{type:"scalar",value:JSON.parse(literal[0]),start,end:at,path};
 }
 try{ws();let root;if(source[at]==="{"||source[at]==="[")root=value();else{const k=key();ws();if(source[at++]!==":")return null;const v=value(0,[k.value]);root={type:"object",start:k.start,end:at,path:[],members:[{key:k,value:v}]};objects.unshift(root);}ws();if(at!==source.length)return null;return{root,objects};}catch{return null;}
}
function structuredAssociation(tree,{subject,modelVersion,property,value,unit}){
 const table=declaredTableAssociation(tree,{subject,modelVersion,property,value,unit});if(table)return table;
 const candidates=[];
 const containsIdentity=(node,term)=>node.path.includes(term)||node.members.some(member=>identityKeys.has(member.key.value)&&member.value.type==="scalar"&&member.value.value===term);
 for(const node of tree.objects){
  const named=node.path.at(-1)===subject||node.members.some(member=>identityKeys.has(member.key.value)&&member.value.type==="scalar"&&member.value.value===subject);
  if(!named||modelVersion&&!containsIdentity(node,modelVersion))continue;
  for(const member of node.members){if(member.key.value!==property)continue;
   let scalar=member.value,unitProved=unit==null;
   if(scalar.type==="object"){
    const v=scalar.members.find(m=>m.key.value==="value"),u=scalar.members.find(m=>m.key.value==="unit");
    if(v?.value.type!=="scalar")continue;unitProved=unit==null||u?.value.type==="scalar"&&u.value.value===unit;scalar=v.value;
   }
   if(scalar.type!=="scalar")continue;
   candidates.push({actual:scalar.value,unitProved,kind:"structured-member",propertyStart:member.key.start,propertyEnd:member.key.end,valueStart:scalar.start,valueEnd:scalar.end,
    subjectEvidence:memberIdentity(tree,node,subject),versionEvidence:memberIdentity(tree,node,modelVersion)});
  }
 }
 if(!candidates.length)return result("unverified","fact-association-structure-scope","原文字段未在准确主体的同一结构对象中直接关联到该值，未作确定图表数据。",{kind:"structured-member"});
 if(candidates.some(c=>!scalarEqual(c.actual,candidates[0].actual))||candidates.length!==1)return result("unverified","fact-association-ambiguous","该主体字段有多处或不同结构值，未选择其中一个作为确定数据。",{kind:"structured-member"});
 const found=candidates[0];if(!scalarEqual(found.actual,value))return result("unverified","fact-association-value-mismatch","所选原文中的该字段直接对应另一实际值；当前字段和值的配对未核验，不能用于确定图表。",{kind:found.kind});
 if(!found.unitProved)return result("unverified","fact-association-unit-unbound","原文单位没有在该字段的直接值结构中绑定，未推断或换算单位。",{kind:found.kind});
 const{actual,unitProved,...coordinates}=found;return result("direct","literal-property-value","准确主体的结构字段与原标量值直接对应；语义正确性仍未独立核验。",coordinates);
}
function declaredTableAssociation(tree,{subject,modelVersion,property,value,unit}){
 const candidates=[];let invalidColumns=false,invalidRows=false;
 for(const table of tree.objects){
  const columns=table.members.find(member=>member.key.value==="columns")?.value;
  const rows=table.members.find(member=>member.key.value==="rows")?.value;
  if(columns?.type!=="array"||rows?.type!=="array")continue;
  // Existing object-row records retain the ordinary same-object contract.
  // This additional table path applies only to declared array-row cells.
  if(rows.items.every(row=>row.type==="object"))continue;
  const definitions=columns.items.map(column=>{
   if(column.type==="scalar"&&typeof column.value==="string")return{key:column.value,start:column.start,end:column.end,unit:null};
   if(column.type!=="object")return null;
   const key=column.members.find(member=>member.key.value==="key")?.value;
   const declaredUnit=column.members.find(member=>member.key.value==="unit")?.value;
   return key?.type==="scalar"&&typeof key.value==="string"?{key:key.value,start:key.start,end:key.end,unit:declaredUnit?.type==="scalar"&&typeof declaredUnit.value==="string"?declaredUnit.value:null}:null;
  });
  // Only explicit field keys are usable. Labels such as title/display names
  // never become identity aliases or silently rename a source property.
  if(!definitions.length||definitions.some(column=>column==null)||new Set(definitions.map(column=>column.key)).size!==definitions.length){invalidColumns=true;continue;}
  const columnIndex=definitions.findIndex(column=>column.key===property);if(columnIndex<0)continue;
  for(const [rowIndex,row]of rows.items.entries()){
   if(row.type!=="array"||row.items.length!==definitions.length){invalidRows=true;continue;}
   const identities=definitions.flatMap((column,index)=>identityKeys.has(column.key)&&row.items[index].type==="scalar"?[row.items[index].value]:[]);
   if(!identities.includes(subject)||modelVersion&&!identities.includes(modelVersion))continue;
   let scalar=row.items[columnIndex],unitProved=unit==null||definitions[columnIndex].unit===unit;
   if(scalar.type==="object"){
    const field=scalar.members.find(member=>member.key.value==="value")?.value;
    const boundUnit=scalar.members.find(member=>member.key.value==="unit")?.value;
    unitProved=unit==null||boundUnit?.type==="scalar"&&boundUnit.value===unit;
    scalar=field;
   }
   if(scalar?.type!=="scalar")continue;
   const identityEvidence=term=>{if(term==null)return null;const found=definitions.map((column,index)=>({column,index,cell:row.items[index]})).filter(item=>identityKeys.has(item.column.key)&&item.cell.type==="scalar"&&item.cell.value===term);
    const item=found.find(item=>versionKeys.has(item.column.key))??found[0];return item?{kind:versionKeys.has(item.column.key)?"explicit-version-field":"source-record-id",field:item.column.key,value:term,valueType:"string",start:item.cell.start,end:item.cell.end,recordStart:row.start,recordEnd:row.end}:null;};
   candidates.push({actual:scalar.value,unitProved,kind:"declared-table-cell",propertyStart:definitions[columnIndex].start,propertyEnd:definitions[columnIndex].end,
    valueStart:scalar.start,valueEnd:scalar.end,rowStart:row.start,rowEnd:row.end,columnIndex,rowIndex,subjectEvidence:identityEvidence(subject),versionEvidence:identityEvidence(modelVersion)});
  }
 }
 if(invalidColumns)return result("unverified","fact-association-table-columns","表格字段定义缺失、重复或不受支持，未按标签猜测主体或属性。",{kind:"declared-table-cell"});
 if(invalidRows)return result("unverified","fact-association-table-rows","表格行未完整对应明确字段定义，未用错位或不完整行建立确定数据关联。",{kind:"declared-table-cell"});
 if(!candidates.length)return null;
 if(candidates.length!==1)return result("unverified","fact-association-ambiguous","明确表格中有多个同主体字段，未选择其中一行作为确定数据。",{kind:"declared-table-cell"});
 const found=candidates[0];
 if(!scalarEqual(found.actual,value))return result("unverified","fact-association-value-mismatch","该表格行中的准确字段对应另一原值，当前配对不能用于确定图表。",{kind:found.kind});
 if(!found.unitProved)return result("unverified","fact-association-unit-unbound","该表格单元格或准确字段定义没有显式绑定此单位，未解释标签或换算单位。",{kind:found.kind});
 const{actual,unitProved,...coordinates}=found;
 return result("direct","literal-table-cell","明确字段定义与同一行的准确主体、版本和原标量值直接对应；表格释义与语义正确性仍未独立核验。",coordinates);
}
function literalAssociation(quote,{subject,modelVersion,property,value,unit}){
 // Only two existing literal clause shapes. The property and unit are matched
 // as written, never translated or normalized to a different field name.
 const prefix=escape(subject)+(modelVersion&&modelVersion!==subject?"\\s+"+escape(modelVersion):"");
 const token=String.raw`(?:[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')`;
 const unitSuffix=unit?"\\s+"+escape(unit):"",ending="(?=\\s*(?:[.;!?\\r\\n]|$))",candidates=[];
 const patterns=[new RegExp("(?:^|[^\\p{L}\\p{N}_])("+prefix+"\\s+("+escape(property)+")\\s*(?:is|equals|:|=)\\s*("+token+")"+unitSuffix+")"+ending,"dgu")];
 if(unit)patterns.push(new RegExp("(?:^|[^\\p{L}\\p{N}_])("+prefix+"\\s+supports\\s*("+token+")\\s+"+escape(unit)+"\\s+of\\s+("+escape(property)+"))"+ending,"dgu"));
 for(const [index,pattern]of patterns.entries())for(const match of quote.matchAll(pattern)){
  const raw=index===0?match[3]:match[2];let actual;
  if(numeric.test(raw))actual=Number(raw.replace(/,/g,""));else if(raw==="true"||raw==="false")actual=raw==="true";
  else if(raw.startsWith('"'))try{actual=JSON.parse(raw);}catch{continue;}else if(raw.startsWith("'")&&!raw.slice(1,-1).includes("\\"))actual=raw.slice(1,-1);else continue;
  const propertyRange=match.indices[index===0?2:3],valueRange=match.indices[index===0?3:2];
  candidates.push({actual,kind:"literal-clause",propertyStart:propertyRange[0],propertyEnd:propertyRange[1],valueStart:valueRange[0],valueEnd:valueRange[1]});
 }
 if(candidates.length!==1)return result("unverified",candidates.length?"fact-association-ambiguous":"fact-association-no-direct-pair",candidates.length?"原文有多个字段和值配对，未选择一个作为确定数据。":"原文未满足可直接核对的字段和值文字合同；自然语言、多值或复杂表格的语义关联仍未核验。",{kind:"literal-clause"});
 const{actual,...coordinates}=candidates[0];if(!scalarEqual(actual,value))return result("unverified","fact-association-value-mismatch","原文该字段直接对应另一实际值，当前配对未核验，不能用于确定图表。",{kind:"literal-clause"});
 return result("direct","literal-property-value","原文同一简明句式明确给出该字段及其原标量值；语义正确性仍未独立核验。",coordinates);
}
function associateFactValue({quote,subject,modelVersion=null,property,value,unit=null}={}){
 if(typeof quote!=="string"||quote.length>2400||typeof subject!=="string"||typeof property!=="string")return result("unverified","fact-association-invalid","字段和值的原文关联输入不可核对。");
 const tree=parseStructure(quote);if(tree)return structuredAssociation(tree,{subject,modelVersion,property,value,unit});
 const present=new RegExp("(?:^|[^\\p{L}\\p{N}_])"+escape(property)+"(?:$|[^\\p{L}\\p{N}_])","u").test(quote);
 if(!present)return result("unverified","fact-association-property-missing","所选原文没有这个准确属性名称；未映射其它字段或采用模型释义。");
 return literalAssociation(quote,{subject,modelVersion,property,value,unit});
}
// Complete JSON records use a separate strict token/parser contract. Existing
// excerpt association and historical coordinate/identity behavior stay intact.
const { associateJsonRecord } = require("./rea-chat-json-record-spans.cjs");
module.exports={associateFactValue,associateJsonRecord};
