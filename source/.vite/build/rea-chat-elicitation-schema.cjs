"use strict";
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value),own=(o,k)=>Object.hasOwn(o,k);
const text=(value,max)=>typeof value==="string"&&value.length<=max&&!value.includes("\0");
const fail=()=>Error("插件补充表单格式不受支持");
function choices(field){
 if(Array.isArray(field.enum))return field.enum;
 const options=field.oneOf??field.anyOf;if(Array.isArray(options))return options.map(o=>o?.const);
 return null;
}
function schemaOf(input){
 if(!object(input)||input.type!=="object"||!object(input.properties)||Object.keys(input.properties).length>32||Object.keys(input.properties).length<1
  ||Buffer.byteLength(JSON.stringify(input))>65536)throw fail();
 const required=input.required??[];if(!Array.isArray(required)||required.length>32||new Set(required).size!==required.length||required.some(k=>!own(input.properties,k)))throw fail();
 const properties=Object.fromEntries(Object.entries(input.properties).map(([name,f])=>{
  if(!name||!text(name,200)||!object(f)||!['string','boolean','number','integer','array'].includes(f.type)
   ||f.title!=null&&!text(f.title,500)||f.description!=null&&!text(f.description,4000))throw fail();
  const allowed=new Set(['type','title','description','default','minLength','maxLength','format','enum','enumNames','oneOf','minimum','maximum','minItems','maxItems','items']);
  if(Object.keys(f).some(k=>!allowed.has(k)))throw fail();
  const value=JSON.parse(JSON.stringify(f));
  if(f.type==='array'){
   if(!object(f.items)||f.items.type!=='string'||Object.keys(f.items).some(k=>!['type','enum','anyOf'].includes(k)))throw fail();
   const values=choices(f.items);if(!values||values.length<1||values.length>128||values.some(v=>!text(v,1000))||new Set(values).size!==values.length)throw fail();
  }else if(f.type==='string'){
   if(f.format!=null&&!['email','uri','date','date-time'].includes(f.format))throw fail();
   const values=choices(f);if(values&&(values.length<1||values.length>128||values.some(v=>!text(v,1000))||new Set(values).size!==values.length))throw fail();
   if(f.oneOf!=null&&(!Array.isArray(f.oneOf)||f.oneOf.some(v=>!object(v)||Object.keys(v).some(k=>!['const','title'].includes(k))||v.title!=null&&!text(v.title,500))))throw fail();
   if(f.enumNames!=null&&(!Array.isArray(f.enumNames)||!Array.isArray(f.enum)||f.enumNames.length!==f.enum.length||f.enumNames.some(v=>!text(v,500))))throw fail();
  }
  for(const key of ['minLength','maxLength','minItems','maxItems'])if(f[key]!=null&&(!Number.isSafeInteger(f[key])||f[key]<0||f[key]>16384))throw fail();
  for(const key of ['minimum','maximum'])if(f[key]!=null&&!Number.isFinite(f[key]))throw fail();
  return[name,value];
 }));
 const schema={type:'object',properties,required};
 for(const [name,f] of Object.entries(properties))if(own(f,'default'))checkField(f,f.default,name);
 return schema;
}
function checkField(field,value,name){
 const error=()=>{throw Error(`“${field.title??name}”的回答不符合插件要求`);};
 if(field.type==='string'){
  if(!text(value,16384)||field.minLength!=null&&value.length<field.minLength||field.maxLength!=null&&value.length>field.maxLength)error();
  const values=choices(field);if(values&&!values.includes(value))error();
  if(field.format==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))error();
  if(field.format==='uri')try{new URL(value);}catch{error();}
  if(['date','date-time'].includes(field.format)&&!Number.isFinite(Date.parse(value)))error();
 }else if(field.type==='boolean'){if(typeof value!=='boolean')error();}
 else if(['number','integer'].includes(field.type)){
  if(typeof value!=='number'||!Number.isFinite(value)||field.type==='integer'&&!Number.isSafeInteger(value)||field.minimum!=null&&value<field.minimum||field.maximum!=null&&value>field.maximum)error();
 }else if(field.type==='array'){
  const values=choices(field.items);if(!Array.isArray(value)||value.length>128||new Set(value).size!==value.length||value.some(v=>typeof v!=='string'||!values.includes(v))
   ||field.minItems!=null&&value.length<field.minItems||field.maxItems!=null&&value.length>field.maxItems)error();
 }
}
function contentOf(schema,input){
 if(!object(input)||Buffer.byteLength(JSON.stringify(input))>65536||Object.keys(input).some(name=>!own(schema.properties,name)))throw Error("插件表单回答格式无效");
 for(const name of schema.required)if(!own(input,name))throw Error("请完成插件要求的字段");
 for(const [name,value] of Object.entries(input))checkField(schema.properties[name],value,name);
 return Object.fromEntries(Object.entries(input));
}
function requestOf(params){
 if(!object(params)||(params.mode??'form')!=='form'||!text(params.message,8000)||!params.message.trim())throw fail();
 if(Object.keys(params).some(k=>!['mode','message','requestedSchema','_meta'].includes(k)))throw fail();
 return{message:params.message,schema:schemaOf(params.requestedSchema)};
}
module.exports={requestOf,schemaOf,contentOf};
