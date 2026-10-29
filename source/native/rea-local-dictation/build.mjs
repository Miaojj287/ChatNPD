import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
const directory=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(directory,"../../..");
const sourceOutput=path.join(directory,"REA Local Dictation");
const output=process.argv[2]??sourceOutput;
fs.mkdirSync(path.dirname(output),{recursive:true});
const sdk=execFileSync("/usr/bin/xcrun",["--show-sdk-path"],{encoding:"utf8"}).trim();
const version=execFileSync("/usr/bin/xcrun",["swift","--version"],{encoding:"utf8"}).trim();
const target=(process.arch==="arm64"?"arm64":"x86_64")+"-apple-macosx13.3";
const source=path.join(directory,"main.swift");
execFileSync("/usr/bin/xcrun",["swiftc","-parse-as-library","-swift-version","6","-strict-concurrency=complete",
  "-sdk",sdk,"-target",target,source,"-o",output],{stdio:"inherit"});
fs.chmodSync(output,0o755);
const hash=file=>createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const receipt={at:new Date().toISOString(),compiler:version,target,source,sourceSha256:hash(source),output,outputSha256:hash(output),
  installed:false,recordingExecuted:false,authorizationRequested:false};
if(path.resolve(output)===sourceOutput)fs.writeFileSync(path.join(directory,"native-build.json"),JSON.stringify({
  sourceSha256:receipt.sourceSha256,binarySha256:receipt.outputSha256,preparedAt:receipt.at,
  source:"main.swift",binary:"REA Local Dictation"
},null,2)+"\n");
else fs.writeFileSync(path.join(path.dirname(output),"build.json"),JSON.stringify(receipt,null,2)+"\n");
console.log(JSON.stringify(receipt));
