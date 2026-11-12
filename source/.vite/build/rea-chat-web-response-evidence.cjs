"use strict";
// Observed HTTP response fields are transport facts. They never establish a
// publication date, origin revalidation, global freshness, or a new fact value.
const {createHash}=require("node:crypto");
const fields=["date","age","cache-control","warning","etag","last-modified"];
const hash=value=>createHash("sha256").update(value).digest("hex");
function captureWebResponseEvidence(headers,{transport="unknown",headerCoverage="provider-field-values",status=null}={}){
 const values=new Map(fields.map(field=>[field,[]]));let omitted=0;
 const append=(key,value)=>{key=String(key).toLowerCase();if(!values.has(key))return;
  const list=Array.isArray(value)?value:[value];for(const item of list){if(typeof item!=="string"||item.length>4096||/[\x00-\x08\x0a-\x1f\x7f]/.test(item)||values.get(key).length>=8){omitted++;continue;}values.get(key).push(item);}};
 if(Array.isArray(headers)){for(let i=0;i+1<headers.length;i+=2)append(headers[i],headers[i+1]);}
 else if(headers&&typeof headers.entries==="function"){for(const [key,value]of headers.entries())append(key,value);headerCoverage="combined-header-values";}
 else if(headers&&typeof headers==="object")for(const [key,value]of Object.entries(headers))append(key,value);
 const age=values.get("age"),rawAge=age.length===1?age[0]:null,number=rawAge!=null&&/^\d+$/.test(rawAge)?Number(rawAge):null;
 const ageSeconds=Number.isSafeInteger(number)&&number>=0?number:null;
 const ageStatus=age.length===0?"not-declared":ageSeconds!=null?"declared":age.length>1?"multiple-fields":"invalid-or-combined";
 const safeFields=Object.fromEntries([...values].filter(([,rows])=>rows.length).map(([key,rows])=>[key,key==="etag"?rows.map(value=>({sha256:hash(value),characters:value.length})):rows]));
 return{version:1,transport,headerCoverage,status:Number.isSafeInteger(status)?status:null,fields:safeFields,ageStatus,ageSeconds,
  coverage:omitted?"partial":"complete-within-selected-provider-fields",omittedFields:omitted,
  responseDateIsPublicationDate:false,originFreshness:"not-established",originRevalidation:"not-established",globalLatestVerified:false,
  note:ageSeconds!=null?`响应声明的缓存年龄为${ageSeconds}秒；这不是文章发布日期，也不能单独证明正文已经过期或为最新。`:"响应未提供唯一有效缓存年龄；取回时点不证明源站最新，HTTP响应日期和修改头不作为文章发布日期。"};
}
function publicTransportNote(value){return value?.version===1&&typeof value.note==="string"&&value.originFreshness==="not-established"&&value.globalLatestVerified===false?value.note:null;}
module.exports={captureWebResponseEvidence,publicTransportNote};
