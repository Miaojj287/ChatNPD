"use strict";

// A narrow, request-bound coordinate snapshot permission. This never changes
// general research relevance/freshness, proves a company location, performs a
// lookup, or treats a stored permission flag as source authority.
const { createHash } = require("node:crypto");
const { parseJsonTokenTree, associateJsonRecord } = require("./rea-chat-json-record-spans.cjs");
const hash=value=>createHash("sha256").update(value,"utf8").digest("hex");
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const instant=value=>typeof value==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)?Date.parse(value):NaN;
const GEOGRAPHY_MODULE=/生态.*地图|地理|地图|\b(?:geographic|geography|map)\b/i;
const note="仅原请求明确城市的已读坐标快照；不证明最新AI事实、企业位置或企业到城市关系。原读取时间不是发布日期。";
function denied(reason){return{version:1,kind:"auxiliary-geography-coordinate-snapshot",status:"unavailable",reason,latestClaimSupported:false,companyLocationSupported:false};}
function geocoderUrl(value){
 try{
  const url=new URL(value);
  if(url.protocol!=="https:"||url.hostname!=="geocoding-api.open-meteo.com"||url.port||url.username||url.password||url.pathname!=="/v1/search"||url.hash)return null;
  const keys=[...url.searchParams.keys()],allowed=new Set(["name","count","language","format","countryCode"]);
  if(keys.some(key=>!allowed.has(key))||new Set(keys).size!==keys.length||url.searchParams.get("format")!=="json")return null;
  const city=url.searchParams.get("name");
  if(typeof city!=="string"||city.length<2||city.length>120||city!==city.trim()||/[\x00-\x1f]/.test(city))return null;
  return{url,city};
 }catch{return null;}
}
function dateConflict(result,today){
 if(["conflicting","incomplete"].includes(result.dateStatus)||result.dateCoverage?.status==="partial")return true;
 return[result.publishedDate,result.modifiedDate,...(Array.isArray(result.dateCandidates)?result.dateCandidates.map(row=>row?.value):[])]
  .some(value=>typeof value==="string"&&/^\d{4}-\d\d-\d\d/.test(value)&&value.slice(0,10)>today);
}
function nodeAt(root,pointer){
 let node=root;
 for(const token of pointer.slice(1).split("/")){
  if(node?.type==="object")node=node.index.get(token)?.value;
  else if(node?.type==="array"&&/^(?:0|[1-9]\d*)$/.test(token))node=node.items[Number(token)];
  else return null;
 }
 return node;
}
function assessAuxiliaryGeographyFact({scope,observations,source,input,now=new Date()}={}){
 if(!object(scope)||!Array.isArray(scope.modules)||typeof scope.prompt!=="string"||!Number.isFinite(instant(scope.requestedAt))
  ||!/^\d{4}-\d\d-\d\d$/.test(scope.today??"")||!Array.isArray(observations)||observations.length>128||!(now instanceof Date)||!Number.isFinite(now.getTime()))return denied("request-scope-unconfirmed");
 if(!object(input)||!["latitude","longitude"].includes(input.property))return{version:1,status:"not-applicable"};
 if(typeof input.module!=="string"||!GEOGRAPHY_MODULE.test(input.module)||!scope.modules.includes(input.module))return denied("coordinate-module-outside-request");
 if(typeof input.subject!=="string"||typeof input.value!=="number"||!Number.isFinite(input.value)||Object.is(input.value,-0)
  ||input.version!=null||input.source_revision!=null||input.unit!=null||input.as_of!=null||input.claim!=null)return denied("coordinate-field-contract");
 if(!object(source)||typeof source.toolCallId!=="string"||!source.toolCallId||source.toolCallId.length>2048
  ||source.url!==input.source_url||source.contentSha256!==input.source_sha256||source.retrievedAt!==input.retrieved_at)return denied("coordinate-source-identity");
 const selected=observations.filter(row=>row?.tool==="read_webpage"&&row.isError===false&&row.toolCallId===source.toolCallId&&row.result?.status==="complete");
 if(selected.length!==1)return denied("coordinate-read-owner-ambiguous");
 const read=selected[0],result=read.result,action=geocoderUrl(read.arguments?.url),returned=geocoderUrl(result.url);
 if(!action||!returned||action.url.href!==returned.url.href||returned.url.href!==source.url)return denied("coordinate-original-read-action");
 if(input.subject!==action.city)return denied("coordinate-city-mismatch");
 if(result.contentFormat!=="json"||typeof result.content!=="string"||!result.content.length||result.content.length>60000
  ||result.contentCharacters!==result.content.length||result.excerpt!==false||result.previousAccessFailure!=null)return denied("coordinate-complete-json-required");
 const retrieved=instant(result.retrievedAt),requested=instant(scope.requestedAt);
 if(result.retrievedAt!==source.retrievedAt||!Number.isFinite(retrieved)||retrieved<requested||retrieved>now.getTime())return denied("coordinate-read-outside-original-request");
 const receipt=result.sourceSnapshot;
 if(!object(receipt)||receipt.version!==1||receipt.requestedAt!==scope.requestedAt||receipt.read_tool_call_id!==read.toolCallId
  ||receipt.source_url!==source.url||receipt.source_sha256!==source.contentSha256||receipt.retrieved_at!==source.retrievedAt
  ||receipt.returnedCharacters!==result.content.length||receipt.coordinateUnit!=="utf16-code-units"||receipt.excerpt!==false
  ||!/^[a-f0-9]{64}$/.test(source.contentSha256??"")||hash(result.content)!==source.contentSha256)return denied("coordinate-source-snapshot-changed");
 if(dateConflict(result,scope.today))return denied("coordinate-source-date-conflict");
 const selector=input.json_record;
 if(!object(selector)||Object.keys(selector).length!==3||!["record_pointer","subject_pointer","value_pointer"].every(key=>typeof selector[key]==="string")
  ||!/^\/results\/(?:0|[1-9]\d*)$/.test(selector.record_pointer)||selector.subject_pointer!==selector.record_pointer+"/name"
  ||selector.value_pointer!==selector.record_pointer+"/"+input.property)return denied("coordinate-exact-record-selector");
 try{
  const tree=parseJsonTokenTree(result.content),results=tree.root?.type==="object"?tree.root.index.get("results")?.value:null;
  if(results?.type!=="array"||!results.items.length||results.items.length>100)return denied("coordinate-results-contract");
  const matches=results.items.filter(row=>row.type==="object"&&row.index.get("name")?.value?.type==="scalar"&&row.index.get("name").value.value===action.city);
  const record=nodeAt(tree.root,selector.record_pointer);
  if(matches.length!==1||record!==matches[0])return denied("coordinate-city-record-ambiguous");
  const name=record.index.get("name")?.value,lat=record.index.get("latitude")?.value,lon=record.index.get("longitude")?.value;
  if(name?.type!=="scalar"||name.value!==action.city||lat?.type!=="scalar"||lon?.type!=="scalar"
   ||typeof lat.value!=="number"||typeof lon.value!=="number"||!Number.isFinite(lat.value)||!Number.isFinite(lon.value)
   ||lat.value<-90||lat.value>90||lon.value<-180||lon.value>180||Object.is(lat.value,-0)||Object.is(lon.value,-0))return denied("coordinate-pair-invalid");
  const country=action.url.searchParams.get("countryCode");
  if(country!=null&&record.index.get("country_code")?.value?.value!==country)return denied("coordinate-country-mismatch");
  const association=associateJsonRecord({content:result.content,contentFormat:result.contentFormat,contentCharacters:result.contentCharacters,
   excerpt:result.excerpt,selector,subject:input.subject,property:input.property,value:input.value,unit:null,asOf:null,modelVersion:null,
   quote:input.quote,quoteStart:input.quote_start,quoteEnd:input.quote_end});
  if(association.status!=="direct")return denied("coordinate-association-unconfirmed");
  return{version:1,kind:"auxiliary-geography-coordinate-snapshot",status:"eligible-coordinate-snapshot",requestedAt:scope.requestedAt,
   scopeSha256:hash(JSON.stringify(scope)),module:input.module,city:action.city,property:input.property,value:input.value,valueType:"number",
   readToolCallId:read.toolCallId,sourceUrl:source.url,sourceSha256:source.contentSha256,retrievedAt:source.retrievedAt,
   recordPointer:selector.record_pointer,recordSha256:association.jsonRecord.recordSha256,
   latitude:lat.value,longitude:lon.value,quoteStart:input.quote_start,quoteEnd:input.quote_end,quoteSha256:hash(input.quote),
   associationStatus:"direct",associationKind:association.kind,coordinateUnit:"utf16-code-units",sourceEligibility:"auxiliary-coordinate-snapshot",
   releaseDateKnown:false,latestClaimSupported:false,companyLocationSupported:false,companyCityBinding:{status:"unknown",reason:"independent-company-to-city-source-required"},
   semanticVerification:"not-performed",note};
 }catch(error){return denied(/^FACT_JSON_[A-Z_]+$/.test(error?.code??"")?error.code:"coordinate-json-unconfirmed");}
}
function isAuxiliaryGeographyFact(fact,{scope,observations,now=new Date()}={}){
 if(!object(fact)||!object(fact.auxiliaryGeography)||!object(fact.source)||fact.association?.status!=="direct"
  ||fact.source.coordinateUnit!=="utf16-code-units"||fact.source.directRead!==true)return false;
 const input={subject:fact.subject,version:fact.modelVersion,source_revision:fact.sourceRevision,property:fact.property,value:fact.value,
  unit:fact.unit,as_of:fact.asOf,claim:fact.claim,module:fact.module,source_url:fact.source.url,source_sha256:fact.source.contentSha256,retrieved_at:fact.source.retrievedAt,
  quote:fact.source.quote,quote_start:fact.source.quoteStart,quote_end:fact.source.quoteEnd,json_record:fact.source.jsonRecord?.selector};
 const proof=assessAuxiliaryGeographyFact({scope,observations,source:{toolCallId:fact.source.toolCallId,url:fact.source.url,contentSha256:fact.source.contentSha256,retrievedAt:fact.source.retrievedAt},input,now});
 return proof.status==="eligible-coordinate-snapshot"&&same(proof,fact.auxiliaryGeography)&&fact.source.quoteSha256===proof.quoteSha256
  &&fact.source.jsonRecord?.recordPointer===proof.recordPointer&&fact.source.jsonRecord?.recordSha256===proof.recordSha256;
}
module.exports={assessAuxiliaryGeographyFact,isAuxiliaryGeographyFact};
