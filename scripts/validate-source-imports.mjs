/** Check changed renderer modules before installing another signed package. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {parse} from '@babel/parser';
import {extractFile} from '@electron/asar';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=path.join(root,'source');
const archive=path.join(root,'ChatNPD.app/Contents/Resources/app.asar');
const cache=new Map();
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const nameOf=node=>node?.name??node?.value;
const errors=[];
let declarations=0, checkedNames=0;

function localFile(importer,specifier){
 if(!specifier.startsWith('.'))return null;
 const file=path.resolve(path.dirname(importer),specifier);
 if(!file.startsWith(source+path.sep))throw Error('Import escapes source: '+path.relative(root,importer));
 return file;
}
function moduleInfo(file){
 let info=cache.get(file);if(info)return info;
 const bytes=fs.readFileSync(file),ast=parse(bytes.toString('utf8'),{sourceType:'module'});
 // Keep only the import/export surface. Large locale catalogs do not need their
 // entire parsed body retained while validating hundreds of changed modules.
 info={imports:[],exports:new Map(),stars:[]};cache.set(file,info);
 const bindingNames=pattern=>{
  if(!pattern)return[];
  if(pattern.type==='Identifier')return[pattern.name];
  if(pattern.type==='RestElement')return bindingNames(pattern.argument);
  if(pattern.type==='AssignmentPattern')return bindingNames(pattern.left);
  if(pattern.type==='ArrayPattern')return pattern.elements.flatMap(bindingNames);
  if(pattern.type==='ObjectPattern')return pattern.properties.flatMap(p=>bindingNames(p.type==='RestElement'?p.argument:p.value));
  return[];
 };
 for(const node of ast.program.body){
  if(node.type==='ImportDeclaration')info.imports.push({source:node.source.value,specifiers:node.specifiers.map(spec=>({type:spec.type,name:spec.type==='ImportDefaultSpecifier'?'default':nameOf(spec.imported)}))});
  if(node.type==='ExportDefaultDeclaration')info.exports.set('default',{local:true});
  if(node.type==='ExportAllDeclaration')info.stars.push(localFile(file,node.source.value));
  if(node.type!=='ExportNamedDeclaration')continue;
  if(node.declaration){
   const d=node.declaration;
   const names=d.type==='VariableDeclaration'?d.declarations.flatMap(decl=>bindingNames(decl.id)):bindingNames(d.id);
   for(const name of names)info.exports.set(name,{local:true});
  }
  for(const spec of node.specifiers??[]){
   const name=nameOf(spec.exported);
   if(spec.type==='ExportNamespaceSpecifier')info.exports.set(name,{local:true});
   else info.exports.set(name,node.source?{file:localFile(file,node.source.value),name:nameOf(spec.local)}:{local:true});
  }
 }
 return info;
}
function hasExport(file,name,seen=new Set()){
 const key=file+'\0'+name;if(seen.has(key))return false;seen.add(key);
 const info=moduleInfo(file),binding=info.exports.get(name);
 if(binding)return binding.local||binding.file==null||hasExport(binding.file,binding.name,seen);
 return name!=='default'&&info.stars.some(file=>file!=null&&hasExport(file,name,new Set(seen)));
}
const changed=[];
for(const name of fs.readdirSync(path.join(source,'webview/assets'))){
 if(!name.endsWith('.js'))continue;
 const file=path.join(source,'webview/assets',name),bytes=fs.readFileSync(file);
 let installed;try{installed=extractFile(archive,'webview/assets/'+name);}catch{}
 if(installed&&digest(installed)===digest(bytes))continue;
 changed.push(file);
}
for(const file of changed){
 const info=moduleInfo(file);
 for(const node of info.imports){
  const target=localFile(file,node.source);if(target==null)continue;
  declarations++;
  if(!fs.existsSync(target)){errors.push({file:path.relative(source,file),specifier:node.source,reason:'missing-module'});continue;}
  if(!/\.(?:m?js|cjs)$/.test(target))continue;
  for(const spec of node.specifiers){
   if(spec.type==='ImportNamespaceSpecifier')continue;
   const name=spec.name;checkedNames++;
   if(!hasExport(target,name))errors.push({file:path.relative(source,file),specifier:node.source,name,reason:'missing-export'});
  }
 }
}
const result={status:errors.length?'invalid-renderer-imports':'renderer-imports-valid',changedModules:changed.length,parsedDependencies:cache.size,relativeImportDeclarations:declarations,checkedNames,errors,executedSource:false};
console.log(JSON.stringify(result));if(errors.length)process.exitCode=1;
