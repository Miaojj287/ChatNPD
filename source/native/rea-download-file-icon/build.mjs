import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const root=path.dirname(fileURLToPath(import.meta.url)),run=promisify(execFile);
const compiler="/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc";
const sdk="/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk";
const target="arm64-apple-macosx13.3",binary="REA Download File Icon";
const args=["-parse-as-library","-swift-version","6","-strict-concurrency=complete","-O","-sdk",sdk,"-target",target,path.join(root,"main.swift"),"-o",path.join(root,binary)];
const sha=file=>crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
await run(compiler,args,{timeout:60000,maxBuffer:1024*1024});
await run("/usr/bin/codesign",["--force","--sign","-","--identifier","com.miaoyijun.chatnpd.download-file-icon",path.join(root,binary)],{timeout:15000});
await run("/usr/bin/codesign",["--verify","--strict",path.join(root,binary)],{timeout:10000});
const {stdout:version}=await run(compiler,["--version"]);
const receipt={version:1,component:"chatnpd-download-file-icon",source:"main.swift",binary,target,
 sourceSha256:sha(path.join(root,"main.swift")),buildScriptSha256:sha(fileURLToPath(import.meta.url)),binarySha256:sha(path.join(root,binary)),binaryBytes:fs.statSync(path.join(root,binary)).size,
 compilerPath:compiler,compilerSha256:sha(compiler),compilerVersion:version.trim(),compilerArguments:args,
 signingIdentifier:"com.miaoyijun.chatnpd.download-file-icon",preparedAt:new Date().toISOString(),installed:false,windowCreated:false,filesOpened:false};
fs.writeFileSync(path.join(root,"native-build.json"),JSON.stringify(receipt,null,2)+"\n");console.log(JSON.stringify(receipt));
