import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const directory = path.dirname(fileURLToPath(import.meta.url)), source = path.join(directory, 'main.swift');
const binary = path.join(directory, 'REA System Proxy'), manifest = path.join(directory, 'native-build.json');
const identifier = 'com.miaoyijun.chatnpd.system-proxy', target = 'arm64-apple-macosx13.3';
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
assert.equal(process.platform, 'darwin'); assert.equal(process.arch, 'arm64'); assert.equal(process.argv.length, 2);
const compilerPath = execFileSync('/usr/bin/xcrun', ['--find', 'swiftc'], { encoding: 'utf8', timeout: 10000 }).trim();
const compiler = execFileSync(compilerPath, ['--version'], { encoding: 'utf8', timeout: 10000 }).trim();
const sdk = execFileSync('/usr/bin/xcrun', ['--show-sdk-path'], { encoding: 'utf8', timeout: 10000 }).trim();
const sourceSha256 = sha(source), buildScriptSha256 = sha(fileURLToPath(import.meta.url));
let previous; try { previous = JSON.parse(fs.readFileSync(manifest, 'utf8')); } catch {}
const cached = previous?.sourceSha256 === sourceSha256 && previous?.buildScriptSha256 === buildScriptSha256 && previous?.compiler === compiler
  && previous?.target === target && fs.existsSync(binary) && previous.binarySha256 === sha(binary);
if (!cached) {
  execFileSync(compilerPath, ['-parse-as-library', '-swift-version', '6', '-strict-concurrency=complete', '-O', '-whole-module-optimization', '-sdk', sdk, '-target', target, source, '-o', binary], { stdio: 'inherit', timeout: 120000 });
  fs.chmodSync(binary, 0o755);
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', identifier, '--timestamp=none', binary], { stdio: 'ignore', timeout: 15000 });
}
execFileSync('/usr/bin/codesign', ['--verify', '--strict', binary], { stdio: 'pipe', timeout: 10000 });
const stat = fs.lstatSync(binary); assert(stat.isFile() && !stat.isSymbolicLink() && stat.uid === process.getuid() && stat.nlink === 1);
const receipt = { version: 1, component: 'chatnpd-system-proxy', preparedAt: previous?.preparedAt ?? new Date().toISOString(),
  source: 'main.swift', binary: path.basename(binary), sourceSha256, buildScriptSha256, binarySha256: sha(binary), binaryBytes: stat.size,
  compilerPath, compiler, target, sdk, signingIdentifier: identifier, readOnly: true, authenticationAccess: false,
  automaticProxyConfiguration: 'explicitly unsupported', networkRequests: false };
fs.writeFileSync(manifest, JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify({ compiled: !cached, signed: true, binarySha256: receipt.binarySha256 }));
