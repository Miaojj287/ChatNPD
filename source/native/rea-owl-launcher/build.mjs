import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const source = path.join(directory, 'main.c');
const helper = path.join(directory, 'retire-profiles.m');
const binary = path.join(directory, 'ChatNPD');
const stage = await mkdtemp(path.join(os.tmpdir(), 'chatnpd-launcher-build-'));
try {
  const flags = ['-Wall', '-Wextra', '-Werror', '-O2', '-mmacosx-version-min=12.0'];
  await run('/usr/bin/clang', ['-std=c11', ...flags, '-c', source, '-o', path.join(stage,'main.o')]);
  await run('/usr/bin/clang', ['-fobjc-arc', ...flags, '-c', helper, '-o', path.join(stage,'retire-profiles.o')]);
  await run('/usr/bin/clang', [...flags, path.join(stage,'main.o'), path.join(stage,'retire-profiles.o'),
    '-framework', 'Foundation', '-lproc', '-o', binary]);
} finally { await rm(stage,{recursive:true,force:true}); }
await run('/usr/bin/codesign', ['--force', '--sign', '-', binary]);
await run('/usr/bin/codesign', ['--verify', '--strict', binary]);
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const manifest = { version: 1, binary: 'ChatNPD', source: 'main.c',
  sourceSha256: await hash(source), helper: 'retire-profiles.m', helperSha256: await hash(helper), binarySha256: await hash(binary),
  builtAtUTC: new Date().toISOString(), status: 'built-not-installed',
  target: 'Contents/MacOS/ChatNPD', runtime: 'Contents/MacOS/ChatGPT',
  purpose: 'Retire exact deleted browser profile registrations before Chromium; pass the existing profile and exec without shell',
  launchPerformed: false, nativeRuntimeIntegrated: false };
await writeFile(path.join(directory, 'native-build.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest));
